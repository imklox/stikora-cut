/**
 * Pro-Grade Edge Matting, Sub-Pixel Choke, Color Decontamination & SDF Sticker Outline Engine.
 * Pure TypeScript / TypedArrays (zero DOM dependencies → runs inside a Web Worker).
 */

export type RGB = [number, number, number]

export type HoleSeed = {
  /** Pixel X in source image coordinates (0 .. width - 1). */
  x: number
  /** Pixel Y in source image coordinates (0 .. height - 1). */
  y: number
}

export type OutlineColorId = "white" | "black"

export type SingleCutOptions = {
  /** Perceptual color distance tolerance (default 36 single / 32 sheet). */
  tolerance: number
  /** Sub-pixel edge choke in pixels (`0.0` to `2.0`, default `0.5`). */
  edgeChoke?: number
  /** Eliminate background color halos on semi-transparent edges + 1px rim (default `true`). */
  defringe?: boolean
  /** Legacy alias for defringe + speck cleanup. */
  edgeCleanup?: boolean
  /** Optional die-cut sticker outline width in pixels (`0` to `24`, default `0` = off). */
  outlineWidth?: number
  /** Optional die-cut sticker outline color (`"white"` or `"black"`, default `"white"`). */
  outlineColor?: OutlineColorId
  /** Interactive enclosed-hole flood-fill seeds in source coordinates. */
  holeSeeds?: HoleSeed[]
  /** Optional pre-detected sheet background hint (used for multi-element crops). */
  backgroundHint?: RGB
  /** Isolate central primary component and erase neighbor fragments in sheet crops. */
  isolatePrimary?: boolean
  /** Merge gap in source pixels when `isolatePrimary` is enabled. */
  mergeGapPx?: number
}

export type SingleCutResult = {
  /** RGBA buffer (expanded by padding when `outlineWidth > 0`). */
  data: Uint8ClampedArray
  width: number
  height: number
  /** Tight opaque bounds (`alpha > 8`) padded by 2 px inside `data`. */
  bounds: { x: number; y: number; w: number; h: number } | null
  /** Top-left coordinate of `data` in original `source` space (`{0,0}` or `{-pad,-pad}`). */
  originOffset: { x: number; y: number }
  background: RGB
}

/* ------------------------------------------------------------------ math helpers */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * Perceptual Redmean color distance (fast CIE Lab ΔE approximation).
 * Normalized by 1/3 so its scale matches standard RGB Euclidean distance (0 .. ~441.67).
 */
export function perceptualRgbDist(r1: number, g1: number, b1: number, bg: RGB): number {
  const rmean = (r1 + bg[0]) * 0.5
  const dr = r1 - bg[0]
  const dg = g1 - bg[1]
  const db = b1 - bg[2]
  const wR = 2 + rmean * (1 / 256)
  const wG = 4
  const wB = 2 + (255 - rmean) * (1 / 256)
  return Math.sqrt((wR * dr * dr + wG * dg * dg + wB * db * db) / 3)
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length & 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) * 0.5)
}

/* ------------------------------------------------------------------ stage 1a: background sampling */

export type DetectedBackground = {
  bg: RGB
  opaqueBorderRatio: number
}

export function analyseBorderBackground(
  data: Uint8ClampedArray,
  w: number,
  h: number,
): DetectedBackground {
  const step = Math.max(1, Math.floor(Math.max(w, h) / 1200))
  const sampleIdx: number[] = []
  let totalBorder = 0

  const record = (x: number, y: number) => {
    totalBorder++
    const i = (y * w + x) * 4
    if (data[i + 3] >= 16) sampleIdx.push(i)
  }

  for (let x = 0; x < w; x += step) {
    record(x, 0)
    if (h > 1) record(x, h - 1)
    if (h > 6) {
      record(x, 1)
      record(x, h - 2)
    }
  }
  for (let y = 1; y < h - 1; y += step) {
    record(0, y)
    if (w > 1) record(w - 1, y)
    if (w > 6) {
      record(1, y)
      record(w - 2, y)
    }
  }

  const opaqueBorderRatio = totalBorder > 0 ? sampleIdx.length / totalBorder : 0
  if (sampleIdx.length === 0) {
    return { bg: [255, 255, 255], opaqueBorderRatio: 0 }
  }

  const bins = new Int32Array(4096)
  for (let k = 0; k < sampleIdx.length; k++) {
    const i = sampleIdx[k]
    const b = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4)
    bins[b]++
  }

  let bestBr = 15
  let bestBg = 15
  let bestBb = 15
  let bestCount = -1

  for (let b = 0; b < 4096; b++) {
    if (bins[b] === 0) continue
    const br = (b >> 8) & 15
    const bg = (b >> 4) & 15
    const bb = b & 15
    let sum = 0
    for (let dr = -1; dr <= 1; dr++) {
      const nr = br + dr
      if (nr < 0 || nr > 15) continue
      for (let dg = -1; dg <= 1; dg++) {
        const ng = bg + dg
        if (ng < 0 || ng > 15) continue
        for (let db = -1; db <= 1; db++) {
          const nb = bb + db
          if (nb < 0 || nb > 15) continue
          sum += bins[(nr << 8) | (ng << 4) | nb]
        }
      }
    }
    if (sum > bestCount) {
      bestCount = sum
      bestBr = br
      bestBg = bg
      bestBb = bb
    }
  }

  const rs: number[] = []
  const gs: number[] = []
  const bs: number[] = []
  for (let k = 0; k < sampleIdx.length; k++) {
    const i = sampleIdx[k]
    const br = data[i] >> 4
    const bg = data[i + 1] >> 4
    const bb = data[i + 2] >> 4
    if (Math.abs(br - bestBr) <= 1 && Math.abs(bg - bestBg) <= 1 && Math.abs(bb - bestBb) <= 1) {
      rs.push(data[i])
      gs.push(data[i + 1])
      bs.push(data[i + 2])
    }
  }

  if (rs.length === 0) {
    for (let k = 0; k < sampleIdx.length; k++) {
      const i = sampleIdx[k]
      rs.push(data[i])
      gs.push(data[i + 1])
      bs.push(data[i + 2])
    }
  }

  return {
    bg: [medianOf(rs), medianOf(gs), medianOf(bs)],
    opaqueBorderRatio,
  }
}

export function detectBackground(data: Uint8ClampedArray, w: number, h: number): RGB {
  return analyseBorderBackground(data, w, h).bg
}

function sampleLocalSeedColor(data: Uint8ClampedArray, w: number, h: number, sx: number, sy: number): RGB {
  const rs: number[] = []
  const gs: number[] = []
  const bs: number[] = []
  for (let dy = -1; dy <= 1; dy++) {
    const ny = sy + dy
    if (ny < 0 || ny >= h) continue
    for (let dx = -1; dx <= 1; dx++) {
      const nx = sx + dx
      if (nx < 0 || nx >= w) continue
      const i = (ny * w + nx) * 4
      if (data[i + 3] >= 16) {
        rs.push(data[i])
        gs.push(data[i + 1])
        bs.push(data[i + 2])
      }
    }
  }
  if (rs.length === 0) {
    const i = (sy * w + sx) * 4
    return [data[i], data[i + 1], data[i + 2]]
  }
  return [medianOf(rs), medianOf(gs), medianOf(bs)]
}

/* ------------------------------------------------------------------ stage 1b: flood-fill */

type FloodResult = {
  bgMask: Uint16Array
  regionBgs: RGB[]
  regionOpaque: Uint8Array
}

function floodBackgroundRegions(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  outerBg: RGB,
  hasOpaqueOuterBg: boolean,
  tolerance: number,
  holeSeeds: HoleSeed[],
): FloodResult {
  const total = w * h
  const bgMask = new Uint16Array(total)
  const queue = new Int32Array(total)
  const regionBgs: RGB[] = [[255, 255, 255], outerBg]
  const regionOpaqueList: number[] = [0, hasOpaqueOuterBg ? 1 : 0]

  let head = 0
  let tail = 0
  const tryEnqueueOuter = (p: number) => {
    if (bgMask[p] !== 0) return
    const idx = p * 4
    const a = data[idx + 3]
    if (a < 16) {
      bgMask[p] = 1
      queue[tail++] = p
      return
    }
    if (!hasOpaqueOuterBg) return
    if (perceptualRgbDist(data[idx], data[idx + 1], data[idx + 2], outerBg) <= tolerance) {
      bgMask[p] = 1
      queue[tail++] = p
    }
  }

  for (let x = 0; x < w; x++) {
    tryEnqueueOuter(x)
    if (h > 1) tryEnqueueOuter((h - 1) * w + x)
  }
  for (let y = 1; y < h - 1; y++) {
    tryEnqueueOuter(y * w)
    if (w > 1) tryEnqueueOuter(y * w + w - 1)
  }

  while (head < tail) {
    const p = queue[head++]
    const x = p % w
    const y = (p - x) / w
    if (x < w - 1) tryEnqueueOuter(p + 1)
    if (x > 0) tryEnqueueOuter(p - 1)
    if (y < h - 1) tryEnqueueOuter(p + w)
    if (y > 0) tryEnqueueOuter(p - w)
  }

  for (let s = 0; s < holeSeeds.length; s++) {
    const sx = clamp(Math.round(holeSeeds[s].x), 0, w - 1)
    const sy = clamp(Math.round(holeSeeds[s].y), 0, h - 1)
    const start = sy * w + sx
    if (bgMask[start] !== 0) continue
    if (data[start * 4 + 3] < 16) continue

    const seedBg = sampleLocalSeedColor(data, w, h, sx, sy)
    const useBg: RGB =
      hasOpaqueOuterBg && perceptualRgbDist(seedBg[0], seedBg[1], seedBg[2], outerBg) <= tolerance * 0.65
        ? outerBg
        : seedBg

    const regionId = regionBgs.length
    if (regionId >= 65534) break
    regionBgs.push(useBg)
    regionOpaqueList.push(1)

    head = 0
    tail = 0
    bgMask[start] = regionId
    queue[tail++] = start

    while (head < tail) {
      const p = queue[head++]
      const x = p % w
      const y = (p - x) / w

      const n0 = x < w - 1 ? p + 1 : -1
      const n1 = x > 0 ? p - 1 : -1
      const n2 = y < h - 1 ? p + w : -1
      const n3 = y > 0 ? p - w : -1

      if (n0 >= 0 && bgMask[n0] === 0) {
        const i = n0 * 4
        if (
          data[i + 3] < 16 ||
          perceptualRgbDist(data[i], data[i + 1], data[i + 2], useBg) <= tolerance
        ) {
          bgMask[n0] = regionId
          queue[tail++] = n0
        }
      }
      if (n1 >= 0 && bgMask[n1] === 0) {
        const i = n1 * 4
        if (
          data[i + 3] < 16 ||
          perceptualRgbDist(data[i], data[i + 1], data[i + 2], useBg) <= tolerance
        ) {
          bgMask[n1] = regionId
          queue[tail++] = n1
        }
      }
      if (n2 >= 0 && bgMask[n2] === 0) {
        const i = n2 * 4
        if (
          data[i + 3] < 16 ||
          perceptualRgbDist(data[i], data[i + 1], data[i + 2], useBg) <= tolerance
        ) {
          bgMask[n2] = regionId
          queue[tail++] = n2
        }
      }
      if (n3 >= 0 && bgMask[n3] === 0) {
        const i = n3 * 4
        if (
          data[i + 3] < 16 ||
          perceptualRgbDist(data[i], data[i + 1], data[i + 2], useBg) <= tolerance
        ) {
          bgMask[n3] = regionId
          queue[tail++] = n3
        }
      }
    }
  }

  return {
    bgMask,
    regionBgs,
    regionOpaque: new Uint8Array(regionOpaqueList),
  }
}

function isolatePrimaryInBgMask(
  bgMask: Uint16Array,
  data: Uint8ClampedArray,
  cw: number,
  ch: number,
  mergeGapPx: number,
): void {
  const total = cw * ch
  const labels = new Int32Array(total)
  const stack = new Int32Array(total)
  type Comp = {
    id: number
    minX: number
    minY: number
    maxX: number
    maxY: number
    count: number
  }
  const comps: Comp[] = []
  let nextId = 1

  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || bgMask[start] !== 0 || data[start * 4 + 3] <= 20) continue
    const id = nextId++
    let top = 0
    stack[top++] = start
    labels[start] = id
    let minX = cw
    let minY = ch
    let maxX = 0
    let maxY = 0
    let count = 0

    while (top > 0) {
      const cur = stack[--top]
      count++
      const cx = cur % cw
      const cy = (cur - cx) / cw
      if (cx < minX) minX = cx
      if (cy < minY) minY = cy
      if (cx > maxX) maxX = cx
      if (cy > maxY) maxY = cy

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy
        if (ny < 0 || ny >= ch) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= cw) continue
          const np = ny * cw + nx
          if (labels[np] !== 0 || bgMask[np] !== 0 || data[np * 4 + 3] <= 20) continue
          labels[np] = id
          stack[top++] = np
        }
      }
    }
    comps.push({ id, minX, minY, maxX, maxY, count })
  }

  if (comps.length <= 1) return

  const cx = cw * 0.5
  const cy = ch * 0.5
  let main = comps[0]
  let bestRank = -Infinity
  for (const comp of comps) {
    const ccx = (comp.minX + comp.maxX) * 0.5
    const ccy = (comp.minY + comp.maxY) * 0.5
    const rank = comp.count - Math.hypot(ccx - cx, ccy - cy) * 0.35
    if (rank > bestRank) {
      bestRank = rank
      main = comp
    }
  }

  const borderPx = 2
  const outerFrac = 0.18
  const minGap = Math.max(6, mergeGapPx * 0.6)
  const eraseIds = new Uint8Array(nextId)

  for (const comp of comps) {
    if (comp.id === main.id) continue
    const touchesBorder =
      comp.minX <= borderPx || comp.minY <= borderPx || comp.maxX >= cw - 3 || comp.maxY >= ch - 3
    const ccx = (comp.minX + comp.maxX) * 0.5
    const ccy = (comp.minY + comp.maxY) * 0.5
    const inOuterBand =
      ccx < cw * outerFrac ||
      ccx > cw * (1 - outerFrac) ||
      ccy < ch * outerFrac ||
      ccy > ch * (1 - outerFrac)
    const tinyVsMain = comp.count < main.count * 0.04
    const gapX = Math.max(0, Math.max(comp.minX - main.maxX, main.minX - comp.maxX))
    const gapY = Math.max(0, Math.max(comp.minY - main.maxY, main.minY - comp.maxY))
    const gap = Math.hypot(gapX, gapY)
    if (touchesBorder || gap > minGap || (tinyVsMain && inOuterBand)) {
      eraseIds[comp.id] = 1
    }
  }

  for (let p = 0; p < total; p++) {
    const l = labels[p]
    if (l > 0 && eraseIds[l]) bgMask[p] = 1
  }
}

function absorbFloatingSpecksIntoBg(
  bgMask: Uint16Array,
  data: Uint8ClampedArray,
  w: number,
  h: number,
  maxSpeck: number,
): void {
  const total = w * h
  const seen = new Uint8Array(total)
  const stack = new Int32Array(total)
  const component = new Int32Array(maxSpeck + 1)

  for (let start = 0; start < total; start++) {
    if (seen[start]) continue
    seen[start] = 1
    if (bgMask[start] !== 0 || data[start * 4 + 3] <= 20) continue
    let top = 0
    let count = 0
    let overflow = false
    stack[top++] = start
    while (top > 0) {
      const cur = stack[--top]
      if (count <= maxSpeck) component[count] = cur
      count++
      if (count > maxSpeck) overflow = true
      const cx = cur % w
      const cy = (cur - cx) / w
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= w) continue
          const np = ny * w + nx
          if (seen[np]) continue
          seen[np] = 1
          if (bgMask[np] === 0 && data[np * 4 + 3] > 20) stack[top++] = np
        }
      }
    }
    if (!overflow) {
      for (let k = 0; k < count; k++) bgMask[component[k]] = 1
    }
  }
}

/* ------------------------------------------------------------------ stage 2: smooth AA boundary alpha */

function computeSmoothBoundaryAlpha(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  flood: FloodResult,
  tolerance: number,
): Uint8ClampedArray {
  const total = w * h
  const { bgMask, regionBgs, regionOpaque } = flood
  const alphaOut = new Uint8ClampedArray(total)

  for (let p = 0; p < total; p++) {
    alphaOut[p] = bgMask[p] === 0 ? data[p * 4 + 3] : 0
  }

  const fgDist = new Uint8Array(total)
  const nearRegion = new Uint16Array(total)
  const bandPixels: number[] = []

  const layer1: number[] = []
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const p = row + x
      const rId = bgMask[p]
      if (rId !== 0) {
        if (!regionOpaque[rId] || data[p * 4 + 3] < 16) continue
        let touchesFg = false
        for (let dy = -1; dy <= 1 && !touchesFg; dy++) {
          const ny = y + dy
          if (ny < 0 || ny >= h) continue
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            if (nx >= 0 && nx < w && bgMask[ny * w + nx] === 0 && data[(ny * w + nx) * 4 + 3] >= 16) {
              touchesFg = true
              break
            }
          }
        }
        if (touchesFg) {
          nearRegion[p] = rId
          bandPixels.push(p)
        }
        continue
      }

      if (data[p * 4 + 3] < 16) continue
      let adjRegion = 0
      if (x > 0 && bgMask[p - 1] && regionOpaque[bgMask[p - 1]]) adjRegion = bgMask[p - 1]
      else if (x < w - 1 && bgMask[p + 1] && regionOpaque[bgMask[p + 1]]) adjRegion = bgMask[p + 1]
      else if (y > 0 && bgMask[p - w] && regionOpaque[bgMask[p - w]]) adjRegion = bgMask[p - w]
      else if (y < h - 1 && bgMask[p + w] && regionOpaque[bgMask[p + w]]) adjRegion = bgMask[p + w]
      else {
        for (let dy = -1; dy <= 1 && !adjRegion; dy++) {
          const ny = y + dy
          if (ny < 0 || ny >= h) continue
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            if (nx < 0 || nx >= w) continue
            const nr = bgMask[ny * w + nx]
            if (nr && regionOpaque[nr]) {
              adjRegion = nr
              break
            }
          }
        }
      }

      if (adjRegion) {
        fgDist[p] = 1
        nearRegion[p] = adjRegion
        layer1.push(p)
        bandPixels.push(p)
      }
    }
  }

  for (let k = 0; k < layer1.length; k++) {
    const p = layer1[k]
    const rId = nearRegion[p]
    const x = p % w
    const y = (p - x) / w
    const nbs = [
      x > 0 ? p - 1 : -1,
      x < w - 1 ? p + 1 : -1,
      y > 0 ? p - w : -1,
      y < h - 1 ? p + w : -1,
    ]
    for (let j = 0; j < 4; j++) {
      const np = nbs[j]
      if (np >= 0 && bgMask[np] === 0 && fgDist[np] === 0 && data[np * 4 + 3] >= 16) {
        fgDist[np] = 2
        nearRegion[np] = rId
        bandPixels.push(np)
      }
    }
  }

  const noiseFloor = tolerance * 0.55

  for (let k = 0; k < bandPixels.length; k++) {
    const p = bandPixels[k]
    const idx = p * 4
    const origA = data[idx + 3]
    if (origA === 0) continue

    const r = data[idx]
    const g = data[idx + 1]
    const b = data[idx + 2]
    const B = regionBgs[nearRegion[p]]
    const dC = perceptualRgbDist(r, g, b, B)

    if (dC <= noiseFloor) {
      alphaOut[p] = 0
      continue
    }

    const px = p % w
    const py = (p - px) / w

    const w0 = r - B[0]
    const w1 = g - B[1]
    const w2 = b - B[2]
    const wLen = Math.hypot(w0, w1, w2)

    let bestScore = -1
    let bestDQ = dC
    let fR = r
    let fG = g
    let fB = b

    const y0 = Math.max(0, py - 3)
    const y1 = Math.min(h - 1, py + 3)
    const x0 = Math.max(0, px - 3)
    const x1 = Math.min(w - 1, px + 3)

    for (let ny = y0; ny <= y1; ny++) {
      const row = ny * w
      for (let nx = x0; nx <= x1; nx++) {
        const q = row + nx
        if (bgMask[q] !== 0) continue
        const qi = q * 4
        if (data[qi + 3] < 220) continue
        const qr = data[qi]
        const qg = data[qi + 1]
        const qb = data[qi + 2]
        const dQ = perceptualRgbDist(qr, qg, qb, B)
        if (dQ < dC * 0.98 || dQ <= tolerance) continue

        const v0 = qr - B[0]
        const v1 = qg - B[1]
        const v2 = qb - B[2]
        const vLen = Math.hypot(v0, v1, v2)
        const cosSim = wLen > 1 && vLen > 1 ? (w0 * v0 + w1 * v1 + w2 * v2) / (wLen * vLen) : 1
        if (cosSim < 0.55) continue

        const sDist = Math.hypot(nx - px, ny - py)
        const score = (dQ * (0.6 + 0.4 * cosSim)) / (1 + 0.16 * sDist)
        if (score > bestScore) {
          bestScore = score
          bestDQ = dQ
          fR = qr
          fG = qg
          fB = qb
        }
      }
    }

    let matteAlpha = 1
    if (bestScore < 0 || dC >= bestDQ * 0.96) {
      if (bgMask[p] !== 0) {
        matteAlpha = 0
      } else if (dC < tolerance + 16) {
        matteAlpha = smoothstep(noiseFloor, tolerance + 16, dC)
      } else {
        matteAlpha = 1
      }
    } else {
      const v0 = fR - B[0]
      const v1 = fG - B[1]
      const v2 = fB - B[2]
      const vLen2 = v0 * v0 + v1 * v1 + v2 * v2
      const tProj = vLen2 > 1 ? clamp((w0 * v0 + w1 * v1 + w2 * v2) / vLen2, 0, 1) : 1

      const boundR =
        r < B[0] ? (B[0] - r) / Math.max(1, B[0]) : (r - B[0]) / Math.max(1, 255 - B[0])
      const boundG =
        g < B[1] ? (B[1] - g) / Math.max(1, B[1]) : (g - B[1]) / Math.max(1, 255 - B[1])
      const boundB =
        b < B[2] ? (B[2] - b) / Math.max(1, B[2]) : (b - B[2]) / Math.max(1, 255 - B[2])
      const aMin = Math.max(boundR, boundG, boundB)

      let t = Math.max(tProj, aMin)

      const pR = B[0] + tProj * v0
      const pG = B[1] + tProj * v1
      const pB = B[2] + tProj * v2
      const perpErr = perceptualRgbDist(r, g, b, [pR, pG, pB])
      if (perpErr > tolerance * 0.45 + 10) {
        const solidWeight = clamp((perpErr - (tolerance * 0.45 + 10)) / 26, 0, 1)
        t = t + (1 - t) * solidWeight
      }

      const tFloor = Math.min(0.45, noiseFloor / Math.max(1, bestDQ))
      matteAlpha = smoothstep(tFloor, 0.97, t)

      if (fgDist[p] === 2) {
        matteAlpha = Math.max(matteAlpha, 0.55)
      }
    }

    alphaOut[p] = Math.round(origA * matteAlpha)
  }

  return alphaOut
}

/* ------------------------------------------------------------------ stage 3: sub-pixel SDF edge choke */

type OffsetEntry = { dx: number; dy: number; dist: number }

const SDF_KERNEL_R3: OffsetEntry[] = (() => {
  const list: OffsetEntry[] = []
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (dx === 0 && dy === 0) continue
      const dist = Math.hypot(dx, dy)
      if (dist <= 3.2) list.push({ dx, dy, dist })
    }
  }
  list.sort((a, b) => a.dist - b.dist)
  return list
})()

function applySubpixelEdgeChoke(
  alpha: Uint8ClampedArray,
  w: number,
  h: number,
  chokePx: number,
): void {
  const c = clamp(chokePx, 0, 2.5)
  if (c <= 0.005) return

  const total = w * h
  const INF = 1e4
  const s0 = new Float32Array(total)
  s0.fill(INF)
  const isInnerBoundary = new Uint8Array(total)
  const narrowBand: number[] = []

  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const p = row + x
      const a = alpha[p]
      if (a >= 128) {
        let minNb = 255
        if (x > 0 && alpha[p - 1] < minNb) minNb = alpha[p - 1]
        if (x < w - 1 && alpha[p + 1] < minNb) minNb = alpha[p + 1]
        if (y > 0 && alpha[p - w] < minNb) minNb = alpha[p - w]
        if (y < h - 1 && alpha[p + w] < minNb) minNb = alpha[p + w]

        if (minNb < 128) {
          const af = a / 255
          const nf = minNb / 255
          s0[p] = (af - 0.5) / Math.max(0.25, af - nf)
          isInnerBoundary[p] = 1
          narrowBand.push(p)
        } else if (a < 255) {
          s0[p] = a / 255 - 0.5
        }
      } else if (a > 0) {
        let maxNb = 0
        if (x > 0 && alpha[p - 1] > maxNb) maxNb = alpha[p - 1]
        if (x < w - 1 && alpha[p + 1] > maxNb) maxNb = alpha[p + 1]
        if (y > 0 && alpha[p - w] > maxNb) maxNb = alpha[p - w]
        if (y < h - 1 && alpha[p + w] > maxNb) maxNb = alpha[p + w]

        if (maxNb >= 128) {
          const af = a / 255
          const mf = maxNb / 255
          s0[p] = -((0.5 - af) / Math.max(0.25, mf - af))
          narrowBand.push(p)
        } else {
          s0[p] = a / 255 - 1.25
          narrowBand.push(p)
        }
      }
    }
  }

  const inBand = new Uint8Array(total)
  for (let k = 0; k < narrowBand.length; k++) inBand[narrowBand[k]] = 1

  const innerCount = narrowBand.length
  for (let k = 0; k < innerCount; k++) {
    const bp = narrowBand[k]
    if (!isInnerBoundary[bp]) continue
    const bx = bp % w
    const by = (bp - bx) / w
    const baseDist = s0[bp]

    for (let j = 0; j < SDF_KERNEL_R3.length; j++) {
      const off = SDF_KERNEL_R3[j]
      const nx = bx + off.dx
      const ny = by + off.dy
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue
      const np = ny * w + nx
      if (alpha[np] < 128) continue
      const cand = baseDist + off.dist
      if (cand < s0[np]) s0[np] = cand
      if (!inBand[np]) {
        inBand[np] = 1
        narrowBand.push(np)
      }
    }
  }

  const blend = clamp(c / 0.25, 0, 1)

  for (let k = 0; k < narrowBand.length; k++) {
    const p = narrowBand[k]
    const orig = alpha[p]
    if (orig === 0) continue
    const sd = s0[p]
    if (sd >= INF * 0.5) continue
    const shifted = sd - c
    const chokedA = Math.round(255 * smoothstep(-0.55, 0.55, shifted))
    const target = Math.min(orig, chokedA)
    alpha[p] = blend >= 1 ? target : Math.round(orig + (target - orig) * blend)
  }
}

/* ------------------------------------------------------------------ stage 3b: automatic isolated dust cleanup */

/**
 * Removes tiny isolated floating foreground speckles (`< 12..48 px` far from main artwork)
 * right after background removal + hole clearing + edge choke, so stray corner/margin noise
 * never breaks Auto-Crop (`alphaBounds`) or gets ringed by Sticker Outline.
 * Preserves small intentional details (e.g. Arabic letter dots) that sit near main artwork.
 */
function removeIsolatedAlphaSpeckles(alpha: Uint8ClampedArray, w: number, h: number): void {
  const total = w * h
  const labels = new Int32Array(total)
  const stack = new Int32Array(total)

  type SmallComp = {
    id: number
    count: number
    minX: number
    minY: number
    maxX: number
    maxY: number
    pixels: number[]
  }

  const speckLimit = Math.max(13, Math.min(54, Math.round(total * 0.00003)))
  const compCounts: number[] = [0]
  const candidates: SmallComp[] = []
  let maxMainCount = 0
  let nextId = 1

  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || alpha[start] <= 8) continue
    const id = nextId++
    let top = 0
    stack[top++] = start
    labels[start] = id

    let count = 0
    let minX = w
    let minY = h
    let maxX = 0
    let maxY = 0
    const smallPixels: number[] | null = []

    while (top > 0) {
      const cur = stack[--top]
      count++
      if (smallPixels && count <= speckLimit) smallPixels.push(cur)
      const cx = cur % w
      const cy = (cur - cx) / w
      if (cx < minX) minX = cx
      if (cy < minY) minY = cy
      if (cx > maxX) maxX = cx
      if (cy > maxY) maxY = cy

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= w) continue
          const np = ny * w + nx
          if (labels[np] !== 0 || alpha[np] <= 8) continue
          labels[np] = id
          stack[top++] = np
        }
      }
    }

    compCounts[id] = count
    if (count > maxMainCount) maxMainCount = count
    if (count < speckLimit) {
      candidates.push({ id, count, minX, minY, maxX, maxY, pixels: smallPixels })
    }
  }

  if (candidates.length === 0 || maxMainCount < 16) return

  const farRadius = Math.max(12, Math.min(28, Math.round(Math.min(w, h) * 0.02)))

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]
    if (c.count >= maxMainCount * 0.04) continue

    // Microscopic <= 3 px noise is unconditionally removed
    let nearMain = false
    if (c.count > 3) {
      const y0 = Math.max(0, c.minY - farRadius)
      const y1 = Math.min(h - 1, c.maxY + farRadius)
      const x0 = Math.max(0, c.minX - farRadius)
      const x1 = Math.min(w - 1, c.maxX + farRadius)
      for (let y = y0; y <= y1 && !nearMain; y++) {
        const row = y * w
        for (let x = x0; x <= x1; x++) {
          const otherId = labels[row + x]
          if (otherId !== 0 && otherId !== c.id && compCounts[otherId] >= speckLimit) {
            nearMain = true
            break
          }
        }
      }
    }

    if (!nearMain) {
      for (let k = 0; k < c.pixels.length; k++) {
        alpha[c.pixels[k]] = 0
      }
    }
  }
}

/* ------------------------------------------------------------------ stage 4: hybrid defringing */

function defringeEdges(
  data: Uint8ClampedArray,
  alpha: Uint8ClampedArray,
  w: number,
  h: number,
  globalBg: RGB,
  flood: FloodResult,
): void {
  const total = w * h

  const donorIdx = new Int32Array(total)
  donorIdx.fill(-1)
  const needsDefringe = new Uint8Array(total)
  const bfsQueue = new Int32Array(total)
  let head = 0
  let tail = 0

  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const p = row + x
      const a = alpha[p]
      if (a === 0) continue

      if (a < 255) {
        needsDefringe[p] = 1
        continue
      }

      let minCard = 255
      if (x > 0 && alpha[p - 1] < minCard) minCard = alpha[p - 1]
      if (x < w - 1 && alpha[p + 1] < minCard) minCard = alpha[p + 1]
      if (y > 0 && alpha[p - w] < minCard) minCard = alpha[p - w]
      if (y < h - 1 && alpha[p + w] < minCard) minCard = alpha[p + w]

      let minDiag = minCard
      if (minDiag >= 245) {
        if (x > 0 && y > 0 && alpha[p - w - 1] < minDiag) minDiag = alpha[p - w - 1]
        if (x < w - 1 && y > 0 && alpha[p - w + 1] < minDiag) minDiag = alpha[p - w + 1]
        if (x > 0 && y < h - 1 && alpha[p + w - 1] < minDiag) minDiag = alpha[p + w - 1]
        if (x < w - 1 && y < h - 1 && alpha[p + w + 1] < minDiag) minDiag = alpha[p + w + 1]
      }

      if (minDiag < 245) {
        needsDefringe[p] = 1
      }
      if (minCard >= 225) {
        donorIdx[p] = p
        bfsQueue[tail++] = p
      }
    }
  }

  const bfsDist = new Uint8Array(total)
  while (head < tail) {
    const p = bfsQueue[head++]
    const d = bfsDist[p]
    if (d >= 6) continue
    const src = donorIdx[p]
    const x = p % w
    const y = (p - x) / w

    const n0 = x < w - 1 ? p + 1 : -1
    const n1 = x > 0 ? p - 1 : -1
    const n2 = y < h - 1 ? p + w : -1
    const n3 = y > 0 ? p - w : -1

    if (n0 >= 0 && alpha[n0] > 0 && donorIdx[n0] === -1) {
      donorIdx[n0] = src
      bfsDist[n0] = d + 1
      bfsQueue[tail++] = n0
    }
    if (n1 >= 0 && alpha[n1] > 0 && donorIdx[n1] === -1) {
      donorIdx[n1] = src
      bfsDist[n1] = d + 1
      bfsQueue[tail++] = n1
    }
    if (n2 >= 0 && alpha[n2] > 0 && donorIdx[n2] === -1) {
      donorIdx[n2] = src
      bfsDist[n2] = d + 1
      bfsQueue[tail++] = n2
    }
    if (n3 >= 0 && alpha[n3] > 0 && donorIdx[n3] === -1) {
      donorIdx[n3] = src
      bfsDist[n3] = d + 1
      bfsQueue[tail++] = n3
    }
  }

  head = 0
  tail = 0
  for (let p = 0; p < total; p++) {
    if (alpha[p] >= 230 && donorIdx[p] === -1) {
      const px = p % w
      const py = (p - px) / w
      let bestP = p
      let bestD = perceptualRgbDist(data[p * 4], data[p * 4 + 1], data[p * 4 + 2], globalBg)
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx
          if (nx < 0 || nx >= w) continue
          const np = ny * w + nx
          if (alpha[np] < 210) continue
          const d = perceptualRgbDist(data[np * 4], data[np * 4 + 1], data[np * 4 + 2], globalBg)
          if (d > bestD) {
            bestD = d
            bestP = np
          }
        }
      }
      donorIdx[p] = bestP
      bfsDist[p] = 0
      bfsQueue[tail++] = p
    }
  }
  while (head < tail) {
    const p = bfsQueue[head++]
    const d = bfsDist[p]
    if (d >= 4) continue
    const src = donorIdx[p]
    const x = p % w
    const y = (p - x) / w
    const nbs = [
      x < w - 1 ? p + 1 : -1,
      x > 0 ? p - 1 : -1,
      y < h - 1 ? p + w : -1,
      y > 0 ? p - w : -1,
    ]
    for (let j = 0; j < 4; j++) {
      const np = nbs[j]
      if (np >= 0 && alpha[np] > 0 && donorIdx[np] === -1) {
        donorIdx[np] = src
        bfsDist[np] = d + 1
        bfsQueue[tail++] = np
      }
    }
  }

  const { bgMask, regionBgs } = flood

  for (let p = 0; p < total; p++) {
    if (!needsDefringe[p]) continue
    const a8 = alpha[p]
    if (a8 === 0) continue

    const idx = p * 4
    const obsR = data[idx]
    const obsG = data[idx + 1]
    const obsB = data[idx + 2]

    let B = globalBg
    const px = p % w
    const py = (p - px) / w
    for (let dy = -2; dy <= 2; dy++) {
      const ny = py + dy
      if (ny < 0 || ny >= h) continue
      let found = false
      for (let dx = -2; dx <= 2; dx++) {
        const nx = px + dx
        if (nx < 0 || nx >= w) continue
        const rId = bgMask[ny * w + nx]
        if (rId > 0) {
          B = regionBgs[rId]
          found = true
          break
        }
      }
      if (found) break
    }

    const aNorm = clamp(a8 / 255, 0.12, 1)
    const inv = 1 - aNorm
    const unmixR = clamp((obsR - inv * B[0]) / aNorm, 0, 255)
    const unmixG = clamp((obsG - inv * B[1]) / aNorm, 0, 255)
    const unmixB = clamp((obsB - inv * B[2]) / aNorm, 0, 255)

    const donor = donorIdx[p]
    if (donor < 0) {
      data[idx] = Math.round(unmixR)
      data[idx + 1] = Math.round(unmixG)
      data[idx + 2] = Math.round(unmixB)
      continue
    }

    const di = donor * 4
    const fR = data[di]
    const fG = data[di + 1]
    const fB = data[di + 2]

    const fbR = B[0] - fR
    const fbG = B[1] - fG
    const fbB = B[2] - fB
    const fbLen2 = fbR * fbR + fbG * fbG + fbB * fbB

    if (fbLen2 < 16) {
      data[idx] = Math.round(unmixR)
      data[idx + 1] = Math.round(unmixG)
      data[idx + 2] = Math.round(unmixB)
      continue
    }

    const bgShift = ((unmixR - fR) * fbR + (unmixG - fG) * fbG + (unmixB - fB) * fbB) / fbLen2

    if (a8 >= 245) {
      if (bgShift > 0 && bgShift <= 0.85) {
        const projR = fR + bgShift * fbR
        const projG = fG + bgShift * fbG
        const projB = fB + bgShift * fbB
        const perp = perceptualRgbDist(obsR, obsG, obsB, [projR, projG, projB])
        if (perp < 36) {
          const pull = clamp(1 - perp / 36, 0, 1) * 0.92
          data[idx] = Math.round(obsR + (fR - obsR) * pull)
          data[idx + 1] = Math.round(obsG + (fG - obsG) * pull)
          data[idx + 2] = Math.round(obsB + (fB - obsB) * pull)
        }
      }
      continue
    }

    const projR = fR + clamp(bgShift, 0, 1) * fbR
    const projG = fG + clamp(bgShift, 0, 1) * fbG
    const projB = fB + clamp(bgShift, 0, 1) * fbB
    const perp = perceptualRgbDist(unmixR, unmixG, unmixB, [projR, projG, projB])
    const sameHueFamily = clamp(1 - perp / 55, 0, 1)

    let bleedWeight = (1 - (a8 / 255) * 0.45) * sameHueFamily
    if (bgShift > 0) {
      bleedWeight = Math.max(bleedWeight, sameHueFamily * 0.96)
    }

    data[idx] = Math.round(unmixR + (fR - unmixR) * bleedWeight)
    data[idx + 1] = Math.round(unmixG + (fG - unmixG) * bleedWeight)
    data[idx + 2] = Math.round(unmixB + (fB - unmixB) * bleedWeight)
  }
}

/* ------------------------------------------------------------------ stage 5: O(N) Euclidean SDF sticker outline */

/**
 * Felzenszwalb & Huttenlocher (2012) exact 1D parabolic lower-envelope squared EDT.
 * Uses Float64 scratch arrays so `INF = 1e9` never loses mantissa precision.
 */
function edt1d(f: Float64Array, d: Float64Array, v: Int32Array, z: Float64Array, n: number): void {
  let k = 0
  v[0] = 0
  z[0] = -1e20
  z[1] = 1e20
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    while (s <= z[k]) {
      k--
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = 1e20
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const dx = q - v[k]
    d[q] = dx * dx + f[v[k]]
  }
}

/**
 * Expands the canvas by `pad = ceil(outlineWidth) + 4` on all 4 sides so the border is never
 * clipped, computes the exact sub-pixel 2D Euclidean distance field in linear `O(W × H)` time,
 * and composites a smooth anti-aliased die-cut border behind the foreground RGBA.
 */
function applySdfStickerOutline(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  outlineWidth: number,
  outlineColor: OutlineColorId,
): { data: Uint8ClampedArray; width: number; height: number; pad: number } {
  const pad = Math.ceil(outlineWidth) + 4
  const outW = srcW + pad * 2
  const outH = srcH + pad * 2
  const total = outW * outH
  const outData = new Uint8ClampedArray(total * 4)

  // Copy foreground RGBA centered at (pad, pad)
  let hasForeground = false
  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW * 4
    const dstRow = ((y + pad) * outW + pad) * 4
    outData.set(srcData.subarray(srcRow, srcRow + srcW * 4), dstRow)
    if (!hasForeground) {
      for (let x = 0; x < srcW; x++) {
        if (srcData[srcRow + x * 4 + 3] >= 24) {
          hasForeground = true
          break
        }
      }
    }
  }

  if (!hasForeground) {
    return { data: outData, width: outW, height: outH, pad }
  }

  const INF = 1e9
  const grid = new Float32Array(total)
  for (let p = 0; p < total; p++) {
    const a = outData[p * 4 + 3]
    if (a >= 240) {
      grid[p] = 0
    } else if (a >= 24) {
      // Sub-pixel distance offset so smooth AA silhouette yields smooth AA outline
      const sub = (1 - a / 255) * 0.65
      grid[p] = sub * sub
    } else {
      grid[p] = INF
    }
  }

  const maxDim = Math.max(outW, outH)
  const f = new Float64Array(maxDim)
  const d = new Float64Array(maxDim)
  const v = new Int32Array(maxDim)
  const z = new Float64Array(maxDim + 1)

  // Pass 1: 1D squared EDT along columns (Y)
  for (let x = 0; x < outW; x++) {
    for (let y = 0; y < outH; y++) f[y] = grid[y * outW + x]
    edt1d(f, d, v, z, outH)
    for (let y = 0; y < outH; y++) grid[y * outW + x] = d[y]
  }

  // Pass 2: 1D squared EDT along rows (X)
  for (let y = 0; y < outH; y++) {
    const row = y * outW
    for (let x = 0; x < outW; x++) f[x] = grid[row + x]
    edt1d(f, d, v, z, outW)
    for (let x = 0; x < outW; x++) grid[row + x] = d[x]
  }

  const bR = outlineColor === "black" ? 14 : 255
  const bG = outlineColor === "black" ? 16 : 255
  const bB = outlineColor === "black" ? 20 : 255
  const maxDistSq = (outlineWidth + 1) * (outlineWidth + 1)

  for (let p = 0; p < total; p++) {
    const d2 = grid[p]
    if (d2 > maxDistSq) continue
    const idx = p * 4
    const fgA8 = outData[idx + 3]
    if (fgA8 === 255) continue

    const dist = Math.sqrt(d2)
    const outA = 1 - smoothstep(outlineWidth - 0.55, outlineWidth + 0.55, dist)
    if (outA <= 0) continue

    if (fgA8 === 0) {
      outData[idx] = bR
      outData[idx + 1] = bG
      outData[idx + 2] = bB
      outData[idx + 3] = Math.round(outA * 255)
    } else {
      const fgA = fgA8 / 255
      const combA = fgA + outA * (1 - fgA)
      if (combA > 1e-4) {
        const under = outA * (1 - fgA)
        outData[idx] = Math.round((outData[idx] * fgA + bR * under) / combA)
        outData[idx + 1] = Math.round((outData[idx + 1] * fgA + bG * under) / combA)
        outData[idx + 2] = Math.round((outData[idx + 2] * fgA + bB * under) / combA)
        outData[idx + 3] = Math.round(combA * 255)
      }
    }
  }

  return { data: outData, width: outW, height: outH, pad }
}

/* ------------------------------------------------------------------ bounds & public API */

export function alphaBounds(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  padPx = 2,
): { x: number; y: number; w: number; h: number } | null {
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      if (data[(row + x) * 4 + 3] > 8) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < minX || maxY < minY) return null
  const x0 = Math.max(0, minX - padPx)
  const y0 = Math.max(0, minY - padPx)
  const x1 = Math.min(w - 1, maxX + padPx)
  const y1 = Math.min(h - 1, maxY + padPx)
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

export function cutSingleImage(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: SingleCutOptions,
): SingleCutResult {
  const tolerance = clamp(options.tolerance, 1, 160)
  const edgeChoke = clamp(options.edgeChoke ?? 0.5, 0, 2.5)
  const shouldDefringe = options.defringe ?? options.edgeCleanup ?? true
  const outlineWidth = clamp(options.outlineWidth ?? 0, 0, 32)
  const outlineColor: OutlineColorId = options.outlineColor ?? "white"
  const holeSeeds = options.holeSeeds ?? []

  const detected = analyseBorderBackground(data, width, height)
  const bg: RGB = options.backgroundHint ?? detected.bg
  const hasOpaqueOuterBg = options.backgroundHint !== undefined || detected.opaqueBorderRatio >= 0.05

  // 1. Flood outer background + user-tapped enclosed holes
  const flood = floodBackgroundRegions(data, width, height, bg, hasOpaqueOuterBg, tolerance, holeSeeds)

  // 2. Optional primary sticker isolation (for multi-element sheet crops) + raw speck absorption
  if (options.isolatePrimary) {
    isolatePrimaryInBgMask(flood.bgMask, data, width, height, options.mergeGapPx ?? 6)
  }
  const total = width * height
  absorbFloatingSpecksIntoBg(flood.bgMask, data, width, height, 2)

  // 3. Compute smooth anti-aliased boundary alpha (`smoothstep` unmixing)
  const alpha = computeSmoothBoundaryAlpha(data, width, height, flood, tolerance)

  // 4. Sub-pixel Euclidean SDF Edge Choke (`0.0` .. `2.0 px`)
  if (edgeChoke > 0) {
    applySubpixelEdgeChoke(alpha, width, height, edgeChoke)
  }

  // 5. Automatic post-choke isolated dust / speckle cleanup (so stray noise never breaks Auto-Crop)
  removeIsolatedAlphaSpeckles(alpha, width, height)

  // 6. Hybrid Color Decontamination (Defringe) before writing final alpha
  if (shouldDefringe) {
    defringeEdges(data, alpha, width, height, bg, flood)
  }

  for (let p = 0; p < total; p++) {
    data[p * 4 + 3] = alpha[p]
  }

  // 7. Optional Euclidean SDF Sticker Outline (`0..24 px`, expands canvas padding automatically)
  if (outlineWidth > 0) {
    const outlined = applySdfStickerOutline(data, width, height, outlineWidth, outlineColor)
    return {
      data: outlined.data,
      width: outlined.width,
      height: outlined.height,
      bounds: alphaBounds(outlined.data, outlined.width, outlined.height, 2),
      originOffset: { x: -outlined.pad, y: -outlined.pad },
      background: bg,
    }
  }

  return {
    data,
    width,
    height,
    bounds: alphaBounds(data, width, height, 2),
    originOffset: { x: 0, y: 0 },
    background: bg,
  }
}
