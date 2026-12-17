/**
 * Multi-element sheet splitter (100% client-side).
 *
 * Detects distinct stickers/icons/elements on a sheet using a fast 320 px detection proxy
 * (connected components, morphological seed grouping, valley splitting, and NMS), then
 * crops each element at FULL native resolution and runs the Pro-Grade Edge Matting,
 * Sub-Pixel Edge Choke, and Color Decontamination Web Worker (`processSingleCanvas`).
 *
 * Also retains each item's `rawCropCanvas` and `sheetBg` so the Inspect & Touch-up Modal
 * can interactively tap enclosed holes (with Undo), hold-to-compare against the original,
 * and fine-tune edges non-destructively.
 */

import { processSingleCanvas } from "./run-single-cut"
import {
  analyseBorderBackground,
  perceptualRgbDist,
  type HoleSeed,
  type OutlineColorId,
  type RGB,
} from "./sticker-matting"

export type { OutlineColorId, RGB }

export type SplitOptions = {
  /** Background tolerance (default 32). */
  tolerance?: number
  /** Sub-pixel edge choke in pixels (`0.0` to `2.0`, default `0.5`). */
  edgeChoke?: number
  /** Color decontamination on semi-transparent edges + 1px rim (default `true`). */
  defringe?: boolean
  /** Merge gap in proxy pixels (default 6, range 0–25). */
  mergeGapPx?: number
  /** Erase neighbor fragments inside each crop (default `true`). */
  isolateArtifacts?: boolean
}

export type SplitItem = {
  id: string
  /** Trimmed, matted, defringed full-resolution transparent PNG canvas. */
  canvas: HTMLCanvasElement
  /** Un-matted padded crop from the source sheet (for non-destructive modal touch-up & compare). */
  rawCropCanvas: HTMLCanvasElement
  /** Offset of `canvas` inside `rawCropCanvas`. */
  cropOffset: { x: number; y: number }
  /** Detected sheet background color. */
  sheetBg: RGB
  /** Source-scale merge gap used for primary-component isolation. */
  mergeGapSourcePx: number
  box: { minX: number; minY: number; maxX: number; maxY: number }
}

type BBox = { minX: number; minY: number; maxX: number; maxY: number; count: number; label: number }

export const UNPACKER_MAX_DETECT_DIM = 320

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) throw new Error("لوحة الرسم غير متاحة في هذا المتصفح")
  return ctx
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas")
  c.width = Math.max(1, w)
  c.height = Math.max(1, h)
  return c
}

/* ------------------------------------------------------------------ background */

function analyseSheetBackground(
  data: Uint8ClampedArray,
  w: number,
  h: number,
): { bg: RGB; light: boolean; hasOpaqueBg: boolean } {
  const border = analyseBorderBackground(data, w, h)
  if (border.opaqueBorderRatio < 0.05) {
    return { bg: [255, 255, 255], light: true, hasOpaqueBg: false }
  }
  const bg = border.bg
  const lum = (bg[0] + bg[1] + bg[2]) / 3
  const sat = Math.max(...bg) - Math.min(...bg)
  return { bg, light: lum > 195 && sat < 28, hasOpaqueBg: true }
}

function isInkArtworkPixel(rgb: RGB, alpha: number, bg: RGB, tolerance: number): boolean {
  if (alpha < 18) return false
  const pdist = perceptualRgbDist(rgb[0], rgb[1], rgb[2], bg)
  if (pdist > tolerance) return true

  const maxC = Math.max(rgb[0], rgb[1], rgb[2])
  const minC = Math.min(rgb[0], rgb[1], rgb[2])
  const sat = maxC - minC
  const lum = (rgb[0] + rgb[1] + rgb[2]) / 3
  const bgLum = (bg[0] + bg[1] + bg[2]) / 3

  if (lum < bgLum - 35 && sat < 42) return true
  if (sat > 24 && pdist > tolerance * 0.42) return true
  const contrast = Math.max(
    Math.abs(rgb[0] - bg[0]),
    Math.abs(rgb[1] - bg[1]),
    Math.abs(rgb[2] - bg[2]),
  )
  if (contrast > tolerance * 0.65 && sat > 12) return true
  return false
}

/* ------------------------------------------------------------------ morphology */

function dilateMask(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(w * h)
  const r = Math.max(1, Math.round(radius))
  const r2 = r * r
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue
      for (let dy = -r; dy <= r; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r2) continue
          const nx = x + dx
          if (nx >= 0 && nx < w) out[ny * w + nx] = 1
        }
      }
    }
  }
  return out
}

function erodeMask(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(w * h)
  const r = Math.max(1, Math.round(radius))
  const r2 = r * r
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue
      let keep = true
      for (let dy = -r; dy <= r && keep; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r2) continue
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || !mask[ny * w + nx]) {
            keep = false
            break
          }
        }
      }
      if (keep) out[y * w + x] = 1
    }
  }
  return out
}

function fillInteriorHoles(mask: Uint8Array, w: number, h: number): void {
  const total = w * h
  const outside = new Uint8Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  const enqueue = (p: number) => {
    if (outside[p] || mask[p]) return
    outside[p] = 1
    queue[tail++] = p
  }
  for (let x = 0; x < w; x++) {
    enqueue(x)
    enqueue((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    enqueue(y * w)
    enqueue(y * w + (w - 1))
  }
  while (head < tail) {
    const p = queue[head++]
    const x = p % w
    const y = (p / w) | 0
    if (x > 0) enqueue(p - 1)
    if (x < w - 1) enqueue(p + 1)
    if (y > 0) enqueue(p - w)
    if (y < h - 1) enqueue(p + w)
  }
  for (let p = 0; p < total; p++) {
    if (!mask[p] && !outside[p]) mask[p] = 1
  }
}

function morphologicalClose(mask: Uint8Array, w: number, h: number, closeRadius: number): Uint8Array {
  const dilated = dilateMask(mask, w, h, closeRadius)
  fillInteriorHoles(dilated, w, h)
  const erodeR = Math.max(2, closeRadius - 2)
  return erodeMask(dilated, w, h, erodeR)
}

/* ------------------------------------------------------------------ components */

function connectedComponents8(
  fg: Uint8Array,
  w: number,
  h: number,
): { labels: Int32Array; boxes: Map<number, BBox> } {
  const labels = new Int32Array(w * h)
  let nextLabel = 1
  const parent: number[] = [0]
  const find = (l: number): number => {
    while (parent[l] !== l) {
      parent[l] = parent[parent[l]]
      l = parent[l]
    }
    return l
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x
      if (!fg[idx]) continue
      let anchor = 0
      const n1 = x > 0 ? labels[idx - 1] : 0
      const n2 = y > 0 ? labels[idx - w] : 0
      const n3 = x > 0 && y > 0 ? labels[idx - w - 1] : 0
      const n4 = x < w - 1 && y > 0 ? labels[idx - w + 1] : 0
      for (const n of [n1, n2, n3, n4]) {
        if (!n) continue
        if (!anchor) anchor = find(n)
        else union(anchor, n)
      }
      if (anchor) labels[idx] = anchor
      else {
        labels[idx] = nextLabel
        parent[nextLabel] = nextLabel
        nextLabel++
      }
    }
  }

  const boxes = new Map<number, BBox>()
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x
      if (!fg[idx]) continue
      const root = find(labels[idx])
      labels[idx] = root
      let box = boxes.get(root)
      if (!box) {
        box = { minX: x, minY: y, maxX: x, maxY: y, count: 0, label: root }
        boxes.set(root, box)
      }
      if (x < box.minX) box.minX = x
      if (y < box.minY) box.minY = y
      if (x > box.maxX) box.maxX = x
      if (y > box.maxY) box.maxY = y
      box.count++
    }
  }
  return { labels, boxes }
}

const bboxWidth = (b: BBox) => b.maxX - b.minX + 1
const bboxHeight = (b: BBox) => b.maxY - b.minY + 1
const bboxArea = (b: BBox) => bboxWidth(b) * bboxHeight(b)

function tightenBoxToMask(box: BBox, mask: Uint8Array, w: number, h: number): BBox {
  let minX = w
  let minY = h
  let maxX = 0
  let maxY = 0
  let count = 0
  const x0 = Math.max(0, box.minX)
  const y0 = Math.max(0, box.minY)
  const x1 = Math.min(w - 1, box.maxX)
  const y1 = Math.min(h - 1, box.maxY)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!mask[y * w + x]) continue
      count++
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  if (count === 0) return { ...box }
  return { ...box, minX, minY, maxX, maxY, count }
}

function unionBBox(a: BBox, b: BBox): BBox {
  return {
    label: a.label,
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    count: a.count + b.count,
  }
}

function intersectionArea(a: BBox, b: BBox): number {
  const x0 = Math.max(a.minX, b.minX)
  const y0 = Math.max(a.minY, b.minY)
  const x1 = Math.min(a.maxX, b.maxX)
  const y1 = Math.min(a.maxY, b.maxY)
  if (x1 < x0 || y1 < y0) return 0
  return (x1 - x0 + 1) * (y1 - y0 + 1)
}

/* ------------------------------------------------------------------ detection */

function createDetectionProxy(source: HTMLCanvasElement, maxDim = UNPACKER_MAX_DETECT_DIM) {
  const sw = source.width
  const sh = source.height
  const scale = Math.min(1, maxDim / Math.max(sw, sh))
  const dw = Math.max(1, Math.round(sw * scale))
  const dh = Math.max(1, Math.round(sh * scale))
  const canvas = makeCanvas(dw, dh)
  const ctx = get2d(canvas)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(source, 0, 0, dw, dh)
  return { canvas, dw, dh, scaleX: sw / dw, scaleY: sh / dh }
}

function buildRawCoreInkMask(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  tolerance: number,
  bg: RGB,
  light: boolean,
  hasOpaqueBg: boolean,
): Uint8Array {
  const core = new Uint8Array(w * h)
  if (!hasOpaqueBg) {
    for (let p = 0; p < w * h; p++) {
      if (data[p * 4 + 3] > 24) core[p] = 1
    }
    return core
  }
  if (!light) {
    for (let p = 0; p < w * h; p++) {
      const i = p * 4
      if (isInkArtworkPixel([data[i], data[i + 1], data[i + 2]], data[i + 3], bg, tolerance)) core[p] = 1
    }
    return core
  }

  const lumInkCutoff = 195 - (85 - Math.min(85, tolerance))
  for (let p = 0; p < w * h; p++) {
    const i = p * 4
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const alpha = data[i + 3]
    if (alpha < 24) continue
    const minC = Math.min(r, g, b)
    const maxC = Math.max(r, g, b)
    const sat = maxC - minC
    const lum = (r + g + b) / 3

    const darkInk = lum < lumInkCutoff
    const strongSat = sat > 22
    const pdist = perceptualRgbDist(r, g, b, bg)
    const strongContrast = pdist > tolerance
    if (darkInk || strongSat || strongContrast) core[p] = 1
  }
  return core
}

function isMainStickerSeed(box: BBox, w: number, h: number): boolean {
  return bboxWidth(box) >= 0.035 * w || bboxHeight(box) >= 0.035 * h || bboxArea(box) >= 0.0012 * w * h
}

function isTinyGutterConfetti(box: BBox, w: number, h: number): boolean {
  return bboxWidth(box) < 0.035 * w && bboxHeight(box) < 0.035 * h
}

function isHollowPaperFrameBox(box: BBox, w: number, h: number): boolean {
  const bw = bboxWidth(box)
  const bh = bboxHeight(box)
  if (bw <= 0.88 * w || bh <= 0.88 * h) return false
  return box.count / Math.max(1, bw * bh) < 0.12
}

function eraseBoxFromMask(mask: Uint8Array, box: BBox, w: number, h: number): void {
  for (let y = Math.max(0, box.minY); y <= Math.min(h - 1, box.maxY); y++) {
    for (let x = Math.max(0, box.minX); x <= Math.min(w - 1, box.maxX); x++) mask[y * w + x] = 0
  }
}

function shouldGroupAsSeed(box: BBox, w: number, h: number): boolean {
  if (isHollowPaperFrameBox(box, w, h)) return false
  if (isTinyGutterConfetti(box, w, h)) return false
  return isMainStickerSeed(box, w, h) || bboxArea(box) >= 0.0012 * w * h
}

function buildGroupedSeedMask(raw: Uint8Array, w: number, h: number, mergeGap: number): Uint8Array {
  const { boxes: compMap } = connectedComponents8(raw, w, h)
  const grouped = new Uint8Array(w * h)
  const closeR = Math.min(2, Math.max(1, Math.round(mergeGap * 0.25)))

  for (const box of compMap.values()) {
    if (!shouldGroupAsSeed(box, w, h)) continue
    const pad = 2
    const x0 = Math.max(0, box.minX - pad)
    const y0 = Math.max(0, box.minY - pad)
    const x1 = Math.min(w - 1, box.maxX + pad)
    const y1 = Math.min(h - 1, box.maxY + pad)
    const subW = x1 - x0 + 1
    const subH = y1 - y0 + 1
    const local = new Uint8Array(subW * subH)
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (raw[y * w + x]) local[(y - y0) * subW + (x - x0)] = 1
      }
    }
    const closed = morphologicalClose(local, subW, subH, closeR)
    for (let ly = 0; ly < subH; ly++) {
      for (let lx = 0; lx < subW; lx++) {
        if (closed[ly * subW + lx]) grouped[(y0 + ly) * w + (x0 + lx)] = 1
      }
    }
  }
  return grouped
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function medianStickerDimensions(boxes: BBox[], w: number, h: number) {
  if (boxes.length === 0) return { medW: w * 0.22, medH: h * 0.18 }
  return {
    medW: Math.max(8, medianOf(boxes.map(bboxWidth))),
    medH: Math.max(8, medianOf(boxes.map(bboxHeight))),
  }
}

const oversizedForValleyCandidate = (box: BBox, medW: number, medH: number) =>
  bboxWidth(box) > medW * 1.45 || bboxHeight(box) > medH * 1.45

const subBoxMeetsValleyMinimums = (sub: BBox, medW: number, medH: number) =>
  bboxWidth(sub) >= medW * 0.42 && bboxHeight(sub) >= medH * 0.42

function bboxUnionIoU(a: BBox, b: BBox): number {
  const inter = intersectionArea(a, b)
  const union = bboxArea(a) + bboxArea(b) - inter
  return union > 0 ? inter / union : 0
}

function dedupeStickerBoxesNms(boxes: BBox[]): BBox[] {
  const list = boxes.map((b) => ({ ...b }))
  let changed = true
  while (changed) {
    changed = false
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]
        const b = list[j]
        const iou = bboxUnionIoU(a, b)
        const smaller = bboxArea(a) < bboxArea(b) ? a : b
        const larger = bboxArea(a) < bboxArea(b) ? b : a
        const cover = intersectionArea(smaller, larger) / Math.max(1, bboxArea(smaller))
        if (iou > 0.35 || cover > 0.6) {
          list[i] = unionBBox(a, b)
          list.splice(j, 1)
          changed = true
          break outer
        }
      }
    }
  }
  return list
}

function valleySplitBoxMedian(
  box: BBox,
  inkMask: Uint8Array,
  w: number,
  h: number,
  medW: number,
  medH: number,
  depth: number,
): BBox[] {
  const tight = tightenBoxToMask(box, inkMask, w, h)
  if (depth > 4 || !oversizedForValleyCandidate(tight, medW, medH)) return [tight]

  const bw = bboxWidth(tight)
  const bh = bboxHeight(tight)
  const splitHorizontal = bh / Math.max(1, medH) > bw / Math.max(1, medW)

  if (splitHorizontal) {
    const y0 = tight.minY + Math.floor(bh * 0.2)
    const y1 = tight.minY + Math.floor(bh * 0.8)
    if (y1 <= y0) return [tight]
    const rowSums = new Int32Array(y1 - y0 + 1)
    for (let y = y0; y <= y1; y++) {
      for (let x = tight.minX; x <= tight.maxX; x++) if (inkMask[y * w + x]) rowSums[y - y0]++
    }
    let bestI = Math.floor(rowSums.length / 2)
    let bestVal = Infinity
    for (let i = 1; i < rowSums.length - 1; i++) {
      if (rowSums[i] < bestVal) {
        bestVal = rowSums[i]
        bestI = i
      }
    }
    let peak = 1
    for (const v of rowSums) if (v > peak) peak = v
    if (rowSums[bestI] >= peak * 0.08) return [tight]
    const splitY = y0 + bestI
    const top: BBox = { ...tight, maxY: splitY }
    const bottom: BBox = { ...tight, minY: splitY + 1, label: tight.label + 1000 }
    if (
      bboxHeight(top) < 4 ||
      bboxHeight(bottom) < 4 ||
      !subBoxMeetsValleyMinimums(top, medW, medH) ||
      !subBoxMeetsValleyMinimums(bottom, medW, medH)
    ) {
      return [tight]
    }
    return [
      ...valleySplitBoxMedian(tightenBoxToMask(top, inkMask, w, h), inkMask, w, h, medW, medH, depth + 1),
      ...valleySplitBoxMedian(tightenBoxToMask(bottom, inkMask, w, h), inkMask, w, h, medW, medH, depth + 1),
    ]
  }

  const x0 = tight.minX + Math.floor(bw * 0.2)
  const x1 = tight.minX + Math.floor(bw * 0.8)
  if (x1 <= x0) return [tight]
  const colSums = new Int32Array(x1 - x0 + 1)
  for (let y = tight.minY; y <= tight.maxY; y++) {
    for (let x = x0; x <= x1; x++) if (inkMask[y * w + x]) colSums[x - x0]++
  }
  let bestI = Math.floor(colSums.length / 2)
  let bestVal = Infinity
  for (let i = 1; i < colSums.length - 1; i++) {
    if (colSums[i] < bestVal) {
      bestVal = colSums[i]
      bestI = i
    }
  }
  let peak = 1
  for (const v of colSums) if (v > peak) peak = v
  if (colSums[bestI] >= peak * 0.08) return [tight]
  const splitX = x0 + bestI
  const left: BBox = { ...tight, maxX: splitX }
  const right: BBox = { ...tight, minX: splitX + 1, label: tight.label + 1000 }
  if (
    bboxWidth(left) < 4 ||
    bboxWidth(right) < 4 ||
    !subBoxMeetsValleyMinimums(left, medW, medH) ||
    !subBoxMeetsValleyMinimums(right, medW, medH)
  ) {
    return [tight]
  }
  return [
    ...valleySplitBoxMedian(tightenBoxToMask(left, inkMask, w, h), inkMask, w, h, medW, medH, depth + 1),
    ...valleySplitBoxMedian(tightenBoxToMask(right, inkMask, w, h), inkMask, w, h, medW, medH, depth + 1),
  ]
}

function applyMedianValleySplits(boxes: BBox[], inkMask: Uint8Array, w: number, h: number): BBox[] {
  const { medW, medH } = medianStickerDimensions(boxes, w, h)
  const out: BBox[] = []
  for (const box of boxes) out.push(...valleySplitBoxMedian(box, inkMask, w, h, medW, medH, 0))
  return out
}

function absorbNestedBoxesFifty(boxes: BBox[]): BBox[] {
  const list = boxes.map((b) => ({ ...b }))
  list.sort((a, b) => bboxArea(b) - bboxArea(a))
  let changed = true
  while (changed) {
    changed = false
    for (let i = 0; i < list.length; i++) {
      for (let j = list.length - 1; j > i; j--) {
        const parent = list[i]
        const child = list[j]
        const childArea = bboxArea(child)
        if (childArea <= 0) continue
        if (intersectionArea(child, parent) / childArea >= 0.5) {
          list[i] = unionBBox(parent, child)
          list.splice(j, 1)
          changed = true
        }
      }
    }
  }
  return list
}

function expandBoxPercent(box: BBox, w: number, h: number, pct: number): BBox {
  const padX = Math.max(1, Math.ceil(bboxWidth(box) * pct))
  const padY = Math.max(1, Math.ceil(bboxHeight(box) * pct))
  return {
    ...box,
    minX: Math.max(0, box.minX - padX),
    minY: Math.max(0, box.minY - padY),
    maxX: Math.min(w - 1, box.maxX + padX),
    maxY: Math.min(h - 1, box.maxY + padY),
  }
}

function runCoreInkPipeline(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  tol: number,
  mergeGap: number,
  bg: RGB,
  light: boolean,
  hasOpaqueBg: boolean,
): BBox[] {
  const minW = Math.max(3, Math.round(20 * (w / 1792)))
  const minH = Math.max(3, Math.round(20 * (w / 1792)))

  const raw = buildRawCoreInkMask(data, w, h, tol, bg, light, hasOpaqueBg)
  const { boxes: rawComps } = connectedComponents8(raw, w, h)
  for (const box of rawComps.values()) {
    if (isHollowPaperFrameBox(box, w, h)) eraseBoxFromMask(raw, box, w, h)
  }

  const grouped = buildGroupedSeedMask(raw, w, h, mergeGap)
  const { boxes: compMap } = connectedComponents8(grouped, w, h)
  let boxes = [...compMap.values()]
    .filter((b) => !isHollowPaperFrameBox(b, w, h))
    .map((b) => tightenBoxToMask(b, grouped, w, h))

  boxes = applyMedianValleySplits(boxes, grouped, w, h)
  boxes = dedupeStickerBoxesNms(boxes)
  boxes = absorbNestedBoxesFifty(boxes)
  boxes = boxes.filter((b) => !isTinyGutterConfetti(b, w, h))
  boxes = boxes.map((b) => expandBoxPercent(b, w, h, 0.025))
  return boxes.filter((box) => bboxWidth(box) >= minW && bboxHeight(box) >= minH)
}

function mapProxyBoxesToSource(boxes: BBox[], scaleX: number, scaleY: number, sw: number, sh: number): BBox[] {
  return boxes.map((box) => ({
    ...box,
    minX: Math.max(0, Math.floor(box.minX * scaleX)),
    minY: Math.max(0, Math.floor(box.minY * scaleY)),
    maxX: Math.min(sw - 1, Math.ceil((box.maxX + 1) * scaleX) - 1),
    maxY: Math.min(sh - 1, Math.ceil((box.maxY + 1) * scaleY) - 1),
  }))
}

function sortReadingOrder(boxes: BBox[]): BBox[] {
  if (boxes.length < 2) return boxes
  const medH = Math.max(1, medianOf(boxes.map(bboxHeight)))
  const sorted = [...boxes].sort((a, b) => a.minY + a.maxY - (b.minY + b.maxY))
  const rows: BBox[][] = []
  for (const box of sorted) {
    const cy = (box.minY + box.maxY) / 2
    const row = rows.find((r) => Math.abs((r[0].minY + r[0].maxY) / 2 - cy) < medH * 0.5)
    if (row) row.push(box)
    else rows.push([box])
  }
  return rows.flatMap((r) => r.sort((a, b) => a.minX - b.minX))
}

/* ------------------------------------------------------------------ per-crop pro worker matting */

export async function matteStickerCrop(
  rawCrop: HTMLCanvasElement,
  options: {
    tolerance: number
    edgeChoke: number
    defringe: boolean
    outlineWidth?: number
    outlineColor?: OutlineColorId
    sheetBg?: RGB
    isolateArtifacts: boolean
    mergeGapSourcePx: number
    holeSeeds?: HoleSeed[]
  },
): Promise<{ canvas: HTMLCanvasElement; cropOffset: { x: number; y: number } } | null> {
  const res = await processSingleCanvas(rawCrop, {
    tolerance: options.tolerance,
    edgeChoke: options.edgeChoke,
    defringe: options.defringe,
    outlineWidth: options.outlineWidth,
    outlineColor: options.outlineColor,
    holeSeeds: options.holeSeeds,
    backgroundHint: options.sheetBg,
    isolatePrimary: options.isolateArtifacts,
    mergeGapPx: options.mergeGapSourcePx,
    autoCrop: true,
  })
  if (!res.bounds || res.width < 4 || res.height < 4) return null
  return { canvas: res.canvas, cropOffset: res.cropOffset }
}

/**
 * Detect every element on the sheet and return full-resolution transparent cut-outs
 * processed through the pro-grade anti-aliased matting & defringing worker.
 */
export async function splitSheet(
  source: HTMLCanvasElement,
  options: SplitOptions = {},
  onProgress?: (done: number, total: number) => void,
  shouldAbort?: () => boolean,
): Promise<SplitItem[]> {
  const tol = options.tolerance ?? 32
  const edgeChoke = options.edgeChoke ?? 0.5
  const defringe = options.defringe !== false
  const mergeGap = Math.max(0, Math.min(25, options.mergeGapPx ?? 6))
  const isolate = options.isolateArtifacts !== false

  const proxy = createDetectionProxy(source)
  const proxyData = get2d(proxy.canvas).getImageData(0, 0, proxy.dw, proxy.dh).data
  const { bg, light, hasOpaqueBg } = analyseSheetBackground(proxyData, proxy.dw, proxy.dh)

  const proxyBoxes = runCoreInkPipeline(proxyData, proxy.dw, proxy.dh, tol, mergeGap, bg, light, hasOpaqueBg)
  const boxes = sortReadingOrder(
    mapProxyBoxesToSource(proxyBoxes, proxy.scaleX, proxy.scaleY, source.width, source.height),
  )

  const mergeGapSourcePx = mergeGap * Math.max(proxy.scaleX, proxy.scaleY)
  const out: SplitItem[] = []
  const stamp = Date.now().toString(36)
  const pad = 8
  const sw = source.width
  const sh = source.height

  onProgress?.(0, boxes.length)

  for (let i = 0; i < boxes.length; i++) {
    if (shouldAbort?.()) return out
    const box = boxes[i]
    const x0 = Math.max(0, box.minX - pad)
    const y0 = Math.max(0, box.minY - pad)
    const x1 = Math.min(sw - 1, box.maxX + pad)
    const y1 = Math.min(sh - 1, box.maxY + pad)
    const cw = x1 - x0 + 1
    const ch = y1 - y0 + 1

    const rawCrop = makeCanvas(cw, ch)
    get2d(rawCrop).drawImage(source, x0, y0, cw, ch, 0, 0, cw, ch)

    const matted = await matteStickerCrop(rawCrop, {
      tolerance: tol,
      edgeChoke,
      defringe,
      sheetBg: hasOpaqueBg ? bg : undefined,
      isolateArtifacts: isolate,
      mergeGapSourcePx,
    })

    if (shouldAbort?.()) return out

    if (matted) {
      out.push({
        id: `item-${i + 1}-${stamp}`,
        canvas: matted.canvas,
        rawCropCanvas: rawCrop,
        cropOffset: matted.cropOffset,
        sheetBg: bg,
        mergeGapSourcePx,
        box: { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY },
      })
    }
    onProgress?.(i + 1, boxes.length)
  }
  return out
}
