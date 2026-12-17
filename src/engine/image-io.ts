/** Image loading / exporting / clipboard helpers (browser only). */

/** iOS Safari's canvas limit is ~16.7 MP; stay under it so phones never get a blank canvas. */
export const MAX_PIXELS = 16_000_000

export type LoadedImage = {
  canvas: HTMLCanvasElement
  width: number
  height: number
  originalWidth: number
  originalHeight: number
  downscaled: boolean
  name: string
}

export const ACCEPTED_TYPES =
  "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,image/heic,image/heif"

function decodeWithImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.decoding = "async"
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error("تعذّر فتح الصورة — جرّب PNG أو JPG أو WEBP"))
    }
    img.src = url
  })
}

export function baseName(fileName: string): string {
  const cleaned = fileName
    .replace(/\.[^.]+$/, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
  return cleaned.replace(/^-|-$/g, "").slice(0, 60) || "stikora"
}

export async function loadFileToCanvas(file: Blob, name = "image"): Promise<LoadedImage> {
  if (file.type && !file.type.startsWith("image/")) {
    throw new Error("هذا الملف ليس صورة")
  }
  const img = await decodeWithImageElement(file)
  const ow = img.naturalWidth || img.width
  const oh = img.naturalHeight || img.height
  if (!ow || !oh) throw new Error("الصورة فارغة أو تالفة")
  const scale = ow * oh > MAX_PIXELS ? Math.sqrt(MAX_PIXELS / (ow * oh)) : 1
  const width = Math.max(1, Math.floor(ow * scale))
  const height = Math.max(1, Math.floor(oh * scale))
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) throw new Error("لوحة الرسم غير متاحة في هذا المتصفح")
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(img, 0, 0, width, height)
  return {
    canvas,
    width,
    height,
    originalWidth: ow,
    originalHeight: oh,
    downscaled: scale < 1,
    name,
  }
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("تعذّر إنشاء ملف PNG"))),
      "image/png",
    )
  })
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = fileName
  a.rel = "noopener"
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function canCopyPngToClipboard(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  )
}

export async function copyCanvasPngToClipboard(canvas: HTMLCanvasElement): Promise<void> {
  if (!canCopyPngToClipboard()) {
    throw new Error("نسخ الصور غير مدعوم في هذا المتصفح")
  }
  const blobPromise = canvasToPngBlob(canvas)
  try {
    // Pass Promise<Blob> directly so Safari/iOS WebKit preserves transient user activation
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })])
  } catch {
    const resolvedBlob = await blobPromise
    await navigator.clipboard.write([new ClipboardItem({ "image/png": resolvedBlob })])
  }
}

export function canShareFiles(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false
  if (typeof navigator.canShare !== "function") return false
  try {
    const probe = new File([new Uint8Array([0])], "probe.png", { type: "image/png" })
    return navigator.canShare({ files: [probe] })
  } catch {
    return false
  }
}

export async function shareFiles(files: File[], title: string): Promise<boolean> {
  if (!canShareFiles() || !navigator.canShare({ files })) return false
  try {
    await navigator.share({ files, title })
    return true
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return true
    return false
  }
}

export function imageFromDataTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null
  for (const file of Array.from(dt.files)) {
    if (file.type.startsWith("image/")) return file
  }
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile()
      if (f) return f
    }
  }
  return null
}
