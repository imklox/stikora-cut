/**
 * Dependency-free PNG icon generator for PWA:
 *   - icon-192.png (192x192, any)
 *   - icon-512.png (512x512, any)
 *   - icon-maskable-512.png (512x512, full-bleed safe-zone padded for Android adaptive icons)
 *   - apple-touch-icon.png (180x180, full-bleed for iOS home screen)
 */
import { writeFileSync } from "node:fs"
import { deflateSync } from "node:zlib"
import { resolve } from "node:path"

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, "ascii")
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4)
  }
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

function sdRoundRect(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r
  const qy = Math.abs(py) - by + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax
  const pay = py - ay
  const bax = bx - ax
  const bay = by - ay
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)))
  return Math.hypot(pax - bax * h, pay - bay * h)
}

function sdCircleRing(px, py, cx, cy, r, halfStroke) {
  return Math.abs(Math.hypot(px - cx, py - cy) - r) - halfStroke
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function blend(dst, idx, r, g, b, a) {
  const alpha = clamp01(a)
  const inv = 1 - alpha
  dst[idx] = Math.round(dst[idx] * inv + r * alpha)
  dst[idx + 1] = Math.round(dst[idx + 1] * inv + g * alpha)
  dst[idx + 2] = Math.round(dst[idx + 2] * inv + b * alpha)
  dst[idx + 3] = 255
}

function renderIcon(size, { maskable = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4)
  const aa = 1.5 / size
  // Maskable icons keep the emblem inside the central 64% safe zone
  const cardHalf = maskable ? 0.34 : 0.43
  const cardRadius = maskable ? 0.13 : 0.17
  const borderHalf = maskable ? 0.014 : 0.018
  const glyphSpan = maskable ? 0.46 : 0.60
  const glyphOffset = (1 - glyphSpan) * 0.5

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4
      // Base dark background #0b0d12
      rgba[idx] = 0x0b
      rgba[idx + 1] = 0x0d
      rgba[idx + 2] = 0x12
      rgba[idx + 3] = 255

      const nx = (x + 0.5) / size - 0.5
      const ny = (y + 0.5) / size - 0.5

      // Inner dark card #161b22
      const dCard = sdRoundRect(nx, ny, cardHalf, cardHalf, cardRadius)
      if (dCard < aa) {
        blend(rgba, idx, 0x16, 0x1b, 0x22, clamp01(0.5 - dCard / aa))
      }

      // Crisp yellow border stroke #ffd400
      const dBorder = Math.abs(dCard) - borderHalf
      if (dBorder < aa) {
        blend(rgba, idx, 0xff, 0xd4, 0x00, clamp01(0.5 - dBorder / aa))
      }

      // Scissors emblem in SVG 0..24 coordinate space
      const sx = ((x + 0.5) / size - glyphOffset) / glyphSpan * 24
      const sy = ((y + 0.5) / size - glyphOffset) / glyphSpan * 24
      const stroke = 1.18
      const d1 = sdCircleRing(sx, sy, 6, 6, 3, stroke)
      const d2 = sdCircleRing(sx, sy, 6, 18, 3, stroke)
      const d3 = sdSegment(sx, sy, 20, 4, 8.12, 15.88) - stroke
      const d4 = sdSegment(sx, sy, 14.47, 14.48, 20, 20) - stroke
      const d5 = sdSegment(sx, sy, 8.12, 8.12, 12, 12) - stroke
      const dScis = Math.min(d1, d2, d3, d4, d5)
      const scisAa = (24 / (size * glyphSpan)) * 1.1
      if (dScis < scisAa) {
        blend(rgba, idx, 0xff, 0xd4, 0x00, clamp01(0.5 - dScis / scisAa))
      }
    }
  }
  return encodePng(size, size, rgba)
}

const targets = [
  { name: "icon-192.png", size: 192, maskable: false },
  { name: "icon-512.png", size: 512, maskable: false },
  { name: "icon-maskable-512.png", size: 512, maskable: true },
  { name: "apple-touch-icon.png", size: 180, maskable: false },
]

for (const t of targets) {
  const out = resolve("public", t.name)
  writeFileSync(out, renderIcon(t.size, { maskable: t.maskable }))
  console.log(`Generated ${out} (${t.size}x${t.size}${t.maskable ? ", maskable" : ""})`)
}
