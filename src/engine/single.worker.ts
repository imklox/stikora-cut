import { cutSingleImage, type SingleCutOptions } from "./sticker-matting"

export type SingleWorkerRequest = {
  id: number
  buffer: ArrayBuffer
  width: number
  height: number
  options: SingleCutOptions
}

export type SingleWorkerResponse =
  | {
      id: number
      ok: true
      buffer: ArrayBuffer
      width: number
      height: number
      bounds: { x: number; y: number; w: number; h: number } | null
      originOffset: { x: number; y: number }
    }
  | { id: number; ok: false; error: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SingleWorkerRequest>) => void) | null
  postMessage(message: SingleWorkerResponse, transfer?: Transferable[]): void
}

scope.onmessage = (event: MessageEvent<SingleWorkerRequest>) => {
  const { id, buffer, width, height, options } = event.data
  try {
    const data = new Uint8ClampedArray(buffer)
    const result = cutSingleImage(data, width, height, options)
    const response: SingleWorkerResponse = {
      id,
      ok: true,
      buffer: result.data.buffer as ArrayBuffer,
      width: result.width,
      height: result.height,
      bounds: result.bounds,
      originOffset: result.originOffset,
    }
    scope.postMessage(response, [response.buffer])
  } catch (err) {
    const response: SingleWorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
    scope.postMessage(response)
  }
}
