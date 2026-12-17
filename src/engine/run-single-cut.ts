import { cutSingleImage, type SingleCutOptions } from "./sticker-matting"
import type { SingleWorkerRequest, SingleWorkerResponse } from "./single.worker"

export type SingleCutCanvasResult = {
  canvas: HTMLCanvasElement
  width: number
  height: number
  bounds: { x: number; y: number; w: number; h: number } | null
  /** Top-left offset of `canvas` inside `source` (may be negative when outline expands padding). */
  cropOffset: { x: number; y: number }
}

let workerInstance: Worker | null = null
let workerBroken = false
let nextJobId = 1

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === "undefined") return null
  if (!workerInstance) {
    try {
      workerInstance = new Worker(new URL("./single.worker.ts", import.meta.url), {
        type: "module",
      })
    } catch {
      workerBroken = true
      return null
    }
  }
  return workerInstance
}

function buildOutputCanvas(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bounds: { x: number; y: number; w: number; h: number } | null,
  originOffset: { x: number; y: number },
  autoCrop: boolean,
): { canvas: HTMLCanvasElement; cropOffset: { x: number; y: number } } {
  const full = document.createElement("canvas")
  full.width = width
  full.height = height
  const fctx = full.getContext("2d")
  if (!fctx) throw new Error("لوحة الرسم غير متاحة")
  const imgData = new ImageData(new Uint8ClampedArray(data), width, height)
  fctx.putImageData(imgData, 0, 0)

  if (!autoCrop || !bounds) {
    return { canvas: full, cropOffset: { x: originOffset.x, y: originOffset.y } }
  }

  const cropped = document.createElement("canvas")
  cropped.width = bounds.w
  cropped.height = bounds.h
  const cctx = cropped.getContext("2d")
  if (!cctx) return { canvas: full, cropOffset: { x: originOffset.x, y: originOffset.y } }
  cctx.drawImage(full, bounds.x, bounds.y, bounds.w, bounds.h, 0, 0, bounds.w, bounds.h)
  return {
    canvas: cropped,
    cropOffset: { x: originOffset.x + bounds.x, y: originOffset.y + bounds.y },
  }
}

/**
 * Build a matching original-image crop aligned 1:1 with the cutout canvas for Hold-to-Compare.
 * Uses destination-space offset `-cropOffset` so negative offsets (from expanded sticker outlines)
 * align cleanly without out-of-bounds source rect errors.
 */
export function buildAlignedOriginalCanvas(
  source: HTMLCanvasElement,
  cropOffset: { x: number; y: number },
  width: number,
  height: number,
): HTMLCanvasElement {
  if (cropOffset.x === 0 && cropOffset.y === 0 && width === source.width && height === source.height) {
    return source
  }
  const out = document.createElement("canvas")
  out.width = width
  out.height = height
  const ctx = out.getContext("2d")
  if (!ctx) return source
  ctx.drawImage(source, -cropOffset.x, -cropOffset.y)
  return out
}

export async function processSingleCanvas(
  source: HTMLCanvasElement,
  options: SingleCutOptions & { autoCrop: boolean },
): Promise<SingleCutCanvasResult> {
  const ctx = source.getContext("2d", { willReadFrequently: true })
  if (!ctx) throw new Error("لوحة الرسم غير متاحة")
  const width = source.width
  const height = source.height
  const raw = ctx.getImageData(0, 0, width, height).data
  const copy = new Uint8ClampedArray(raw)

  const cutOptions: SingleCutOptions = {
    tolerance: options.tolerance,
    edgeChoke: options.edgeChoke,
    defringe: options.defringe,
    edgeCleanup: options.edgeCleanup,
    outlineWidth: options.outlineWidth,
    outlineColor: options.outlineColor,
    holeSeeds: options.holeSeeds,
    backgroundHint: options.backgroundHint,
    isolatePrimary: options.isolatePrimary,
    mergeGapPx: options.mergeGapPx,
  }

  const worker = getWorker()
  if (worker) {
    try {
      const id = nextJobId++
      const res = await new Promise<SingleWorkerResponse>((resolve, reject) => {
        const onMessage = (e: MessageEvent<SingleWorkerResponse>) => {
          if (e.data.id !== id) return
          cleanup()
          resolve(e.data)
        }
        const onError = (e: ErrorEvent) => {
          cleanup()
          workerBroken = true
          workerInstance?.terminate()
          workerInstance = null
          reject(new Error(e.message || "Worker error"))
        }
        const cleanup = () => {
          worker.removeEventListener("message", onMessage)
          worker.removeEventListener("error", onError)
        }
        worker.addEventListener("message", onMessage)
        worker.addEventListener("error", onError)

        const req: SingleWorkerRequest = {
          id,
          buffer: copy.buffer as ArrayBuffer,
          width,
          height,
          options: cutOptions,
        }
        worker.postMessage(req, [req.buffer])
      })

      if (res.ok) {
        const outData = new Uint8ClampedArray(res.buffer)
        const { canvas, cropOffset } = buildOutputCanvas(
          outData,
          res.width,
          res.height,
          res.bounds,
          res.originOffset,
          options.autoCrop,
        )
        return { canvas, width: canvas.width, height: canvas.height, bounds: res.bounds, cropOffset }
      }
      throw new Error(res.error)
    } catch {
      // Fallback to main thread below
    }
  }

  const fallbackCopy = new Uint8ClampedArray(raw)
  const result = cutSingleImage(fallbackCopy, width, height, cutOptions)
  const { canvas, cropOffset } = buildOutputCanvas(
    result.data,
    result.width,
    result.height,
    result.bounds,
    result.originOffset,
    options.autoCrop,
  )
  return { canvas, width: canvas.width, height: canvas.height, bounds: result.bounds, cropOffset }
}
