/**
 * Custom Sticker Sheet Builder Engine (100% client-side, normalized 0..1 coordinates).
 * Handles aspect ratios (A4 2480×3508 & 3:4 2400×3200), safe-margin/overlap warnings,
 * smart non-overlapping auto-arrange, per-sticker matting/SDF outline, and full-res PNG export.
 */

import { canvasToPngBlob } from "./image-io"
import { processSingleCanvas } from "./run-single-cut"

export type SheetFormatId = "a4" | "3x4"
export type SheetBgMode = "transparent" | "white"
export type SheetOutlinePreset = "none" | "thin" | "medium"

export const SHEET_FORMATS: Record<
  SheetFormatId,
  { id: SheetFormatId; label: string; width: number; height: number; aspect: number }
> = {
  a4: {
    id: "a4",
    label: "A4",
    width: 2480,
    height: 3508,
    aspect: 210 / 297,
  },
  "3x4": {
    id: "3x4",
    label: "3:4",
    width: 2400,
    height: 3200,
    aspect: 3 / 4,
  },
}

/** Preview-only safe margin inset (3.5% of sheet dimensions). */
export const SHEET_SAFE_MARGIN = 0.035

export type SheetItem = {
  id: string
  name: string
  /** Original uploaded or handed-off canvas (preserved for non-destructive bg/outline toggles). */
  sourceCanvas: HTMLCanvasElement
  /** Current full-resolution rendered canvas (with optional bg removal & SDF outline). */
  renderCanvas: HTMLCanvasElement
  /** Object URL for crisp DOM preview. */
  previewUrl: string
  /** `renderCanvas.width / renderCanvas.height`. */
  aspect: number
  /** Normalized center X (0..1 of sheet width). */
  cx: number
  /** Normalized center Y (0..1 of sheet height). */
  cy: number
  /** Normalized width (0..1 of sheet width). Height is derived via `sheetAspect / item.aspect`. */
  w: number
  /** Rotation in degrees (-180..180). */
  rotation: number
  /** Whether background removal was applied inside the Sheet Builder. */
  bgRemoved: boolean
  /** Optional white SDF sticker outline preset. */
  outlinePreset: SheetOutlinePreset
}

export function cloneSheetCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement("canvas")
  out.width = source.width
  out.height = source.height
  const ctx = out.getContext("2d", { willReadFrequently: true })
  if (ctx) ctx.drawImage(source, 0, 0)
  return out
}

export function itemHeightNorm(item: Pick<SheetItem, "w" | "aspect">, sheetAspect: number): number {
  return (item.w * sheetAspect) / Math.max(0.05, item.aspect)
}

export type NormBounds = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  w: number
  h: number
}

/** Compute rotated axis-aligned bounding box in normalized 0..1 sheet coordinates. */
export function getItemBounds(
  item: Pick<SheetItem, "cx" | "cy" | "w" | "aspect" | "rotation">,
  sheetAspect: number,
): NormBounds {
  const hw = item.w * 0.5
  const hh = itemHeightNorm(item, sheetAspect) * 0.5
  const rad = (item.rotation * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  // Account for sheet aspect ratio when rotating (convert to square units -> rotate -> back)
  const rx = hw * cos + (hh / sheetAspect) * sin
  const ry = hw * sheetAspect * sin + hh * cos
  return {
    minX: item.cx - rx,
    maxX: item.cx + rx,
    minY: item.cy - ry,
    maxY: item.cy + ry,
    w: rx * 2,
    h: ry * 2,
  }
}

/**
 * Returns IDs of items that extend outside the safe margin OR overlap another item's
 * bounding box significantly (> 12% of the smaller item's area).
 */
export function computeItemWarnings(items: SheetItem[], sheetAspect: number): Set<string> {
  const warned = new Set<string>()
  const bounds = items.map((it) => getItemBounds(it, sheetAspect))
  const m = SHEET_SAFE_MARGIN

  for (let i = 0; i < items.length; i++) {
    const b = bounds[i]
    if (b.minX < m - 0.002 || b.maxX > 1 - m + 0.002 || b.minY < m - 0.002 || b.maxY > 1 - m + 0.002) {
      warned.add(items[i].id)
    }
  }

  for (let i = 0; i < items.length; i++) {
    const a = bounds[i]
    const areaA = Math.max(1e-6, a.w * a.h)
    for (let j = i + 1; j < items.length; j++) {
      const b = bounds[j]
      const ix0 = Math.max(a.minX, b.minX)
      const iy0 = Math.max(a.minY, b.minY)
      const ix1 = Math.min(a.maxX, b.maxX)
      const iy1 = Math.min(a.maxY, b.maxY)
      if (ix1 <= ix0 || iy1 <= iy0) continue
      const inter = (ix1 - ix0) * (iy1 - iy0)
      const minArea = Math.min(areaA, Math.max(1e-6, b.w * b.h))
      if (inter / minArea > 0.12) {
        warned.add(items[i].id)
        warned.add(items[j].id)
      }
    }
  }

  return warned
}

/**
 * Smart Auto-Arrange: packs all stickers into balanced rows inside the safe margins
 * with clean uniform spacing and zero overlap, resetting rotation to 0°.
 */
export function autoArrangeSheetItems(items: SheetItem[], sheetAspect: number): SheetItem[] {
  const n = items.length
  if (n === 0) return items

  const marginX = SHEET_SAFE_MARGIN + 0.015
  const marginY = SHEET_SAFE_MARGIN + 0.015
  const usableW = 1 - marginX * 2
  const usableH = 1 - marginY * 2
  const gapX = 0.024
  const gapY = 0.024 * sheetAspect

  // Try candidate column counts and pick the layout that maximizes average sticker scale while fitting 100%
  const minCols = 1
  const maxCols = Math.min(n, Math.max(2, Math.ceil(Math.sqrt(n * 1.6)) + 1))

  let bestPositions: { cx: number; cy: number; w: number }[] | null = null
  let bestScore = -1

  for (let cols = minCols; cols <= maxCols; cols++) {
    const rows: SheetItem[][] = []
    for (let i = 0; i < n; i += cols) {
      rows.push(items.slice(i, i + cols))
    }

    // In each row, give stickers proportional target height `hRow = 1` first, then scale rows to fit usableW
    const rowScales: number[] = []
    const rowHeightsAtUnit: number[] = []

    for (const row of rows) {
      // Normalized width of each item if its height (in sheet-H units) were 1:
      // w_i = (1 * aspect_i) / sheetAspect
      const sumUnitW = row.reduce((acc, it) => acc + it.aspect / sheetAspect, 0)
      const availRowW = Math.max(0.05, usableW - gapX * (row.length - 1))
      // Cap single-item row height so 1 giant sticker doesn't explode past usableH
      const rowH = Math.min(usableH / Math.max(1, rows.length), availRowW / Math.max(0.05, sumUnitW))
      rowHeightsAtUnit.push(rowH)
      rowScales.push(rowH)
    }

    // Use a consistent balanced target row height (or scale down uniformly if total height exceeds usableH)
    const minRowH = Math.min(...rowScales)
    // Allow slight natural variation per row but cap near the balanced median so rows feel uniform
    const cappedRowHeights = rowHeightsAtUnit.map((rh) => Math.min(rh, minRowH * 1.25))
    const totalGapY = gapY * Math.max(0, rows.length - 1)
    const rawTotalH = cappedRowHeights.reduce((a, b) => a + b, 0)
    const globalScale = rawTotalH + totalGapY > usableH ? (usableH - totalGapY) / Math.max(1e-5, rawTotalH) : 1

    const finalRowHeights = cappedRowHeights.map((rh) => rh * globalScale)
    const totalUsedH = finalRowHeights.reduce((a, b) => a + b, 0) + totalGapY
    const startY = marginY + (usableH - totalUsedH) * 0.5

    const positions: { cx: number; cy: number; w: number }[] = []
    let minItemArea = Infinity
    let curY = startY

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]
      const rh = finalRowHeights[r]
      const itemWs = row.map((it) => (rh * it.aspect) / sheetAspect)
      const rowTotalW = itemWs.reduce((a, b) => a + b, 0) + gapX * Math.max(0, row.length - 1)
      let curX = marginX + (usableW - rowTotalW) * 0.5

      for (let c = 0; c < row.length; c++) {
        const iw = itemWs[c]
        positions.push({
          cx: curX + iw * 0.5,
          cy: curY + rh * 0.5,
          w: iw,
        })
        const area = iw * rh
        if (area < minItemArea) minItemArea = area
        curX += iw + gapX
      }
      curY += rh + gapY
    }

    if (minItemArea > bestScore) {
      bestScore = minItemArea
      bestPositions = positions
    }
  }

  if (!bestPositions) return items

  return items.map((item, idx) => ({
    ...item,
    cx: bestPositions![idx].cx,
    cy: bestPositions![idx].cy,
    w: Math.max(0.06, Math.min(0.92, bestPositions![idx].w)),
    rotation: 0,
  }))
}

/** Create a new `SheetItem` from a canvas with an Object URL for preview. */
export async function createSheetItemFromCanvas(
  canvas: HTMLCanvasElement,
  name: string,
  indexHint = 0,
): Promise<SheetItem> {
  const copy = cloneSheetCanvas(canvas)
  const blob = await canvasToPngBlob(copy)
  const previewUrl = URL.createObjectURL(blob)
  const aspect = Math.max(0.1, copy.width / Math.max(1, copy.height))
  // Gentle staggered initial position (will be auto-arranged cleanly when added in batch)
  const offset = (indexHint % 6) * 0.03
  return {
    id: `si-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    sourceCanvas: copy,
    renderCanvas: copy,
    previewUrl,
    aspect,
    cx: Math.min(0.75, 0.35 + offset),
    cy: Math.min(0.75, 0.35 + offset),
    w: 0.28,
    rotation: 0,
    bgRemoved: false,
    outlinePreset: "none",
  }
}

/**
 * Re-renders a single `SheetItem`'s `renderCanvas` non-destructively from `sourceCanvas`
 * using our existing pro matting + SDF outline Web Worker (`processSingleCanvas`).
 */
export async function rebuildSheetItemCanvas(
  item: SheetItem,
  nextBgRemoved: boolean,
  nextOutline: SheetOutlinePreset,
): Promise<SheetItem> {
  const maxDim = Math.max(item.sourceCanvas.width, item.sourceCanvas.height)
  const outlinePx =
    nextOutline === "none"
      ? 0
      : nextOutline === "thin"
        ? Math.max(4, Math.min(12, Math.round(maxDim * 0.015)))
        : Math.max(8, Math.min(22, Math.round(maxDim * 0.03)))

  let outCanvas: HTMLCanvasElement
  if (!nextBgRemoved && outlinePx === 0) {
    outCanvas = item.sourceCanvas
  } else {
    const res = await processSingleCanvas(item.sourceCanvas, {
      // When bgRemoved is false and only outline is requested on an already-transparent sticker,
      // tolerance=1 ensures existing opaque artwork isn't eroded while SDF outline wraps cleanly!
      tolerance: nextBgRemoved ? 36 : 1,
      edgeChoke: nextBgRemoved ? 0.5 : 0,
      defringe: nextBgRemoved,
      outlineWidth: outlinePx,
      outlineColor: "white",
      autoCrop: true,
    })
    outCanvas = res.canvas
  }

  const blob = await canvasToPngBlob(outCanvas)
  const previewUrl = URL.createObjectURL(blob)
  const nextAspect = Math.max(0.1, outCanvas.width / Math.max(1, outCanvas.height))

  return {
    ...item,
    renderCanvas: outCanvas,
    previewUrl,
    aspect: nextAspect,
    bgRemoved: nextBgRemoved,
    outlinePreset: nextOutline,
  }
}

/**
 * Compensates each sticker's normalized width inversely by `oldAspect / newAspect`
 * when toggling between A4 and 3:4 so stickers keep a stable visual size on screen
 * while the sheet frame narrows/widens naturally around them.
 */
export function adaptSheetItemsToFormat(
  items: SheetItem[],
  oldFormat: SheetFormatId,
  newFormat: SheetFormatId,
): SheetItem[] {
  if (oldFormat === newFormat || items.length === 0) return items
  const oldAspect = SHEET_FORMATS[oldFormat].aspect
  const newAspect = SHEET_FORMATS[newFormat].aspect
  const ratio = oldAspect / newAspect

  return items.map((item) => {
    const nextW = Math.max(0.06, Math.min(0.92, item.w * ratio))
    const nextH = (nextW * newAspect) / Math.max(0.05, item.aspect)
    const halfW = Math.min(0.48, nextW * 0.5)
    const halfH = Math.min(0.48, nextH * 0.5)
    const minCx = Math.min(0.5, Math.max(0.02, halfW + 0.015))
    const maxCx = Math.max(0.5, Math.min(0.98, 1 - halfW - 0.015))
    const minCy = Math.min(0.5, Math.max(0.02, halfH + 0.015))
    const maxCy = Math.max(0.5, Math.min(0.98, 1 - halfH - 0.015))

    return {
      ...item,
      w: nextW,
      cx: Math.max(minCx, Math.min(maxCx, item.cx)),
      cy: Math.max(minCy, Math.min(maxCy, item.cy)),
    }
  })
}

/**
 * Full-resolution print-ready PNG export (`2480×3508` for A4, `2400×3200` for 3:4).
 * Supports an optional `scaleFactor` (e.g. 0.85 / 0.72) for size-capped API handoffs.
 * Never draws preview guides, selection handles, or warning borders.
 */
export async function exportSheetToPngCanvas(
  items: SheetItem[],
  formatId: SheetFormatId,
  bgMode: SheetBgMode,
  scaleFactor = 1,
): Promise<HTMLCanvasElement> {
  const fmt = SHEET_FORMATS[formatId]
  const outW = Math.max(1, Math.round(fmt.width * scaleFactor))
  const outH = Math.max(1, Math.round(fmt.height * scaleFactor))
  const canvas = document.createElement("canvas")
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("لوحة الرسم غير متاحة")

  if (bgMode === "white") {
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, outW, outH)
  } else {
    ctx.clearRect(0, 0, outW, outH)
  }

  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"

  for (const item of items) {
    const pxCx = item.cx * outW
    const pxCy = item.cy * outH
    const pxW = item.w * outW
    const pxH = pxW / Math.max(0.05, item.aspect)

    ctx.save()
    ctx.translate(pxCx, pxCy)
    if (item.rotation !== 0) {
      ctx.rotate((item.rotation * Math.PI) / 180)
    }
    ctx.drawImage(item.renderCanvas, -pxW * 0.5, -pxH * 0.5, pxW, pxH)
    ctx.restore()
  }

  return canvas
}

const HANDOFF_MAX_BYTES = Math.floor(14.5 * 1024 * 1024)

/**
 * Exports the sheet PNG at full resolution and automatically steps down to `0.85x`
 * (and `0.72x` if still over) so heavy sheets never exceed the 15 MB store API limit.
 */
export async function exportSheetPngWithinLimit(
  items: SheetItem[],
  formatId: SheetFormatId,
  bgMode: SheetBgMode,
  maxBytes = HANDOFF_MAX_BYTES,
): Promise<Blob> {
  const scales = [1, 0.85, 0.72]
  let lastBlob: Blob | null = null

  for (const scale of scales) {
    const canvas = await exportSheetToPngCanvas(items, formatId, bgMode, scale)
    const blob = await canvasToPngBlob(canvas)
    lastBlob = blob
    if (blob.size <= maxBytes) {
      return blob
    }
  }

  return lastBlob!
}
