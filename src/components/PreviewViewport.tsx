import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { IconExpand, IconEye, IconMinimize } from "./Icons"

export type PreviewBg = "checker" | "dark" | "light"

type PreviewViewportProps = {
  previewUrl: string | null
  originalUrl: string | null
  imageSize: { w: number; h: number } | null
  previewBg: PreviewBg
  processing?: boolean
  processingLabel?: string
  holeMode?: boolean
  onTapPixel?: (dispX: number, dispY: number) => void
  /** Changing this key resets zoom to 100% Fit and centers pan. */
  resetKey?: string | number
  compactHeight?: boolean
  /** Controlled fullscreen expand toggle on parent stage card. */
  expanded?: boolean
  onToggleExpand?: () => void
}

const MIN_ZOOM = 1
const MAX_ZOOM = 8
const FIT_PADDING_PX = 16

function clampZoom(z: number): number {
  return z <= 1.01 ? MIN_ZOOM : z >= MAX_ZOOM ? MAX_ZOOM : z
}

export function PreviewViewport({
  previewUrl,
  originalUrl,
  imageSize,
  previewBg,
  processing = false,
  processingLabel = "جاري التفريغ...",
  holeMode = false,
  onTapPixel,
  resetKey,
  compactHeight = false,
  expanded = false,
  onToggleExpand,
}: PreviewViewportProps) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [comparing, setComparing] = useState(false)
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [draggingPan, setDraggingPan] = useState(false)

  const viewportRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)

  const stateRef = useRef({ zoom: 1, pan: { x: 0, y: 0 } })
  stateRef.current = { zoom, pan }

  // Observe viewport dimensions so we can compute exact mathematical Fit-to-View (`contain`)
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const update = () => {
      setBoxSize({ w: el.clientWidth, h: el.clientHeight })
    }
    update()
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(update)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener("resize", update)
    return () => window.removeEventListener("resize", update)
  }, [expanded])

  // Escape exits fullscreen mode
  useEffect(() => {
    if (!expanded || !onToggleExpand) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation()
        onToggleExpand()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [expanded, onToggleExpand])

  // Exact Fit-to-View (`contain`) CSS dimensions with ~16px breathing room on all 4 sides
  const fittedDims = useMemo(() => {
    if (!imageSize || imageSize.w <= 0 || imageSize.h <= 0 || boxSize.w <= 0 || boxSize.h <= 0) {
      return null
    }
    // Leave extra bottom room for the compact HUD pills so tall portraits never hide behind the zoom pill
    const availW = Math.max(48, boxSize.w - FIT_PADDING_PX * 2)
    const availH = Math.max(48, boxSize.h - FIT_PADDING_PX * 2 - 28)
    const scale = Math.min(availW / imageSize.w, availH / imageSize.h)
    return {
      w: Math.max(1, imageSize.w * scale),
      h: Math.max(1, imageSize.h * scale),
    }
  }, [imageSize, boxSize])

  const canPan = useMemo(() => {
    if (zoom > 1.01) return true
    if (!fittedDims || boxSize.w <= 0 || boxSize.h <= 0) return false
    return fittedDims.w * zoom > boxSize.w - 4 || fittedDims.h * zoom > boxSize.h - 4
  }, [zoom, fittedDims, boxSize])

  const canPanRef = useRef(canPan)
  canPanRef.current = canPan

  // Active pointers for drag-pan & two-finger pinch-zoom
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const gestureRef = useRef<{
    startX: number
    startY: number
    maxMove: number
    wasMultiTouch: boolean
    lastPinchDist: number | null
    lastMidX: number
    lastMidY: number
  }>({
    startX: 0,
    startY: 0,
    maxMove: 0,
    wasMultiTouch: false,
    lastPinchDist: null,
    lastMidX: 0,
    lastMidY: 0,
  })

  const resetToFit = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  useEffect(() => {
    resetToFit()
    setComparing(false)
  }, [resetKey, resetToFit])

  const applyZoomAtOffset = useCallback((nextZoomRaw: number, ox: number, oy: number) => {
    const nextZoom = clampZoom(nextZoomRaw)
    if (nextZoom === 1) {
      setZoom(1)
      setPan({ x: 0, y: 0 })
      return
    }
    const { zoom: curZ, pan: curPan } = stateRef.current
    const newPanX = ox - ((ox - curPan.x) / curZ) * nextZoom
    const newPanY = oy - ((oy - curPan.y) / curZ) * nextZoom
    setZoom(nextZoom)
    setPan({ x: newPanX, y: newPanY })
  }, [])

  // Non-passive mouse wheel zoom inside viewport
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!previewUrl) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const ox = e.clientX - (rect.left + rect.width * 0.5)
      const oy = e.clientY - (rect.top + rect.height * 0.5)
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      applyZoomAtOffset(stateRef.current.zoom * factor, ox, oy)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [applyZoomAtOffset, previewUrl])

  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!previewUrl || holeMode) return
    if ((e.target as HTMLElement).closest(".viewport-hud, .viewport-top-btn")) return
    const el = viewportRef.current
    if (!el) return
    if (stateRef.current.zoom > 1.05) {
      resetToFit()
    } else {
      const rect = el.getBoundingClientRect()
      const ox = e.clientX - (rect.left + rect.width * 0.5)
      const oy = e.clientY - (rect.top + rect.height * 0.5)
      applyZoomAtOffset(2.5, ox, oy)
    }
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".viewport-hud, .viewport-top-btn")) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    const pts = [...pointersRef.current.values()]
    if (pts.length === 1) {
      gestureRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        maxMove: 0,
        wasMultiTouch: false,
        lastPinchDist: null,
        lastMidX: e.clientX,
        lastMidY: e.clientY,
      }
    } else if (pts.length >= 2) {
      const [p1, p2] = pts
      gestureRef.current.wasMultiTouch = true
      gestureRef.current.lastPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
      gestureRef.current.lastMidX = (p1.x + p2.x) * 0.5
      gestureRef.current.lastMidY = (p1.y + p2.y) * 0.5
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return
    const prev = pointersRef.current.get(e.pointerId)!
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    const pts = [...pointersRef.current.values()]
    const g = gestureRef.current

    if (pts.length >= 2) {
      const [p1, p2] = pts
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
      const midX = (p1.x + p2.x) * 0.5
      const midY = (p1.y + p2.y) * 0.5

      const el = viewportRef.current
      if (el && g.lastPinchDist && g.lastPinchDist > 8) {
        const rect = el.getBoundingClientRect()
        const cx = rect.left + rect.width * 0.5
        const cy = rect.top + rect.height * 0.5
        const scaleRatio = dist / g.lastPinchDist
        const targetZoom = clampZoom(stateRef.current.zoom * scaleRatio)
        const { zoom: curZ, pan: curPan } = stateRef.current
        const ox = midX - cx
        const oy = midY - cy
        const dMidX = midX - g.lastMidX
        const dMidY = midY - g.lastMidY
        if (targetZoom === 1) {
          setZoom(1)
          setPan({ x: 0, y: 0 })
        } else {
          const panAfterScaleX = ox - ((ox - curPan.x) / curZ) * targetZoom
          const panAfterScaleY = oy - ((oy - curPan.y) / curZ) * targetZoom
          setZoom(targetZoom)
          setPan({ x: panAfterScaleX + dMidX, y: panAfterScaleY + dMidY })
        }
      }
      g.lastPinchDist = dist
      g.lastMidX = midX
      g.lastMidY = midY
      return
    }

    // Single pointer: distinguish drag (> 5 px) from tap (<= 5 px)
    const moveDist = Math.hypot(e.clientX - g.startX, e.clientY - g.startY)
    if (moveDist > g.maxMove) g.maxMove = moveDist

    if (canPanRef.current && g.maxMove > 5) {
      if (!draggingPan) setDraggingPan(true)
      const dx = e.clientX - prev.x
      const dy = e.clientY - prev.y
      setPan((p) => ({ x: p.x + dx, y: p.y + dy }))
    }
  }

  const finishPointer = (e: ReactPointerEvent<HTMLDivElement>, isCancel: boolean) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.delete(e.pointerId)
    const g = gestureRef.current

    if (pointersRef.current.size === 1) {
      g.lastPinchDist = null
      return
    }

    if (pointersRef.current.size === 0) {
      setDraggingPan(false)
    }

    // Only fire Magic Hole Eraser on a clean tap (movement <= 5 px, never a drag or pinch)
    if (
      !isCancel &&
      pointersRef.current.size === 0 &&
      !g.wasMultiTouch &&
      g.maxMove <= 5 &&
      holeMode &&
      !comparing &&
      onTapPixel &&
      imgRef.current &&
      imageSize
    ) {
      const rect = imgRef.current.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const u = (e.clientX - rect.left) / rect.width
        const v = (e.clientY - rect.top) / rect.height
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          const dispX = Math.min(imageSize.w - 1, Math.max(0, Math.floor(u * imageSize.w)))
          const dispY = Math.min(imageSize.h - 1, Math.max(0, Math.floor(v * imageSize.h)))
          onTapPixel(dispX, dispY)
        }
      }
    }
  }

  const stepZoom = (factor: number) => {
    applyZoomAtOffset(stateRef.current.zoom * factor, 0, 0)
  }

  const displayedUrl = comparing && originalUrl ? originalUrl : previewUrl
  const zoomPct = Math.round(zoom * 100)
  const isNotFitted = zoom > 1.01 || Math.abs(pan.x) > 1 || Math.abs(pan.y) > 1

  const cursorClass = draggingPan
    ? " is-grabbing-cursor"
    : holeMode
      ? " is-hole-cursor"
      : canPan
        ? " is-pan-cursor"
        : ""

  return (
    <div
      ref={viewportRef}
      className={`preview-canvas preview-canvas--${previewBg}${compactHeight && !expanded ? " preview-canvas--modal" : ""}${expanded ? " preview-canvas--expanded" : ""}${cursorClass}`}
      onDoubleClick={onDoubleClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
    >
      {/* Top-corner Fullscreen / Expand button */}
      {onToggleExpand && previewUrl && (
        <button
          type="button"
          className="viewport-top-btn"
          aria-label={expanded ? "تصغير المعاينة" : "توسيع المعاينة لملء الشاشة"}
          title={expanded ? "تصغير (Esc)" : "توسيع لملء الشاشة"}
          onClick={(e) => {
            e.stopPropagation()
            onToggleExpand()
          }}
        >
          {expanded ? <IconMinimize width={15} height={15} /> : <IconExpand width={15} height={15} />}
          <span>{expanded ? "تصغير" : "توسيع"}</span>
        </button>
      )}

      {/* Top helper badge when Magic Hole Eraser or Hold-to-Compare is active */}
      {(holeMode || comparing) && (
        <div className="viewport-banner" aria-live="polite">
          {comparing
            ? "معاينة الصورة الأصلية"
            : "انقر على أي فراغ داخلي لمسحه (اسحب للتحريك عند التكبير)"}
        </div>
      )}

      {displayedUrl && (
        <img
          ref={imgRef}
          src={displayedUrl}
          alt={comparing ? "الصورة الأصلية" : "النتيجة"}
          draggable={false}
          style={{
            width: fittedDims ? `${fittedDims.w}px` : undefined,
            height: fittedDims ? `${fittedDims.h}px` : undefined,
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            imageRendering: zoom >= 3.5 ? "pixelated" : "auto",
          }}
          className={`preview-img${processing && !comparing ? " is-dimmed" : ""}`}
        />
      )}

      {processing && (
        <div className="preview-overlay" role="status" aria-live="polite">
          <span className="spinner" />
          <span>{processingLabel}</span>
        </div>
      )}

      {/* Floating Bottom HUD: Zoom (- / 100% / + / ملاءمة) + Hold-to-Compare (الأصل) */}
      {previewUrl && (
        <div className="viewport-hud" dir="ltr">
          <div className="viewport-hud__left">
            <div className="zoom-pill" role="group" aria-label="التكبير والتصغير">
              <button
                type="button"
                className="zoom-pill__btn"
                aria-label="تصغير"
                disabled={zoom <= MIN_ZOOM}
                onClick={() => stepZoom(1 / 1.4)}
              >
                −
              </button>
              <button
                type="button"
                className="zoom-pill__pct"
                title="إعادة التكبير إلى 100%"
                onClick={resetToFit}
              >
                {zoomPct}%
              </button>
              <button
                type="button"
                className="zoom-pill__btn"
                aria-label="تكبير"
                disabled={zoom >= MAX_ZOOM}
                onClick={() => stepZoom(1.4)}
              >
                +
              </button>
            </div>

            {isNotFitted && (
              <button
                type="button"
                dir="rtl"
                className="fit-pill"
                title="ملاءمة الصورة كاملة داخل الإطار"
                onClick={resetToFit}
              >
                ملاءمة
              </button>
            )}
          </div>

          {originalUrl && (
            <button
              type="button"
              dir="rtl"
              className={`compare-pill${comparing ? " is-active" : ""}`}
              title="اضغط مع الاستمرار لمقارنة الأصل"
              onPointerDown={(e) => {
                e.stopPropagation()
                e.currentTarget.setPointerCapture(e.pointerId)
                setComparing(true)
              }}
              onPointerUp={(e) => {
                e.stopPropagation()
                setComparing(false)
              }}
              onPointerCancel={(e) => {
                e.stopPropagation()
                setComparing(false)
              }}
              onLostPointerCapture={() => setComparing(false)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault()
                  setComparing(true)
                }
              }}
              onKeyUp={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  setComparing(false)
                }
              }}
              onBlur={() => setComparing(false)}
            >
              <IconEye width={15} height={15} />
              <span>الأصل</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
