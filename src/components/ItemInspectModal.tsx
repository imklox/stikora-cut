import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { matteStickerCrop } from "../engine/composite-splitter"
import {
  canCopyPngToClipboard,
  canvasToPngBlob,
  copyCanvasPngToClipboard,
} from "../engine/image-io"
import { buildAlignedOriginalCanvas } from "../engine/run-single-cut"
import type { HoleSeed, OutlineColorId, RGB } from "../engine/sticker-matting"
import {
  IconCheck,
  IconCopy,
  IconPlus,
  IconReset,
  IconUndo,
  IconWand,
  IconX,
} from "./Icons"
import { PreviewViewport, type PreviewBg } from "./PreviewViewport"

export type InspectableCardData = {
  id: string
  displayNumber: number
  canvas: HTMLCanvasElement
  rawCropCanvas: HTMLCanvasElement
  cropOffset: { x: number; y: number }
  sheetBg: RGB
  mergeGapSourcePx: number
  holeSeeds: HoleSeed[]
  tolerance: number
  edgeChoke: number
  defringe: boolean
  outlineWidth: number
  outlineColor: OutlineColorId
  isolateArtifacts: boolean
}

export type SavedItemPatch = {
  canvas: HTMLCanvasElement
  cropOffset: { x: number; y: number }
  holeSeeds: HoleSeed[]
  tolerance: number
  edgeChoke: number
  defringe: boolean
  outlineWidth: number
  outlineColor: OutlineColorId
}

type ItemInspectModalProps = {
  item: InspectableCardData
  initialBg: PreviewBg
  onClose: () => void
  onSave: (id: string, patch: SavedItemPatch) => Promise<void> | void
  onAddToSheet: (canvas: HTMLCanvasElement, name: string) => Promise<void> | void
  onToast: (msg: string) => void
}

export function ItemInspectModal({
  item,
  initialBg,
  onClose,
  onSave,
  onAddToSheet,
  onToast,
}: ItemInspectModalProps) {
  const [previewBg, setPreviewBg] = useState<PreviewBg>(initialBg)
  const [holeMode, setHoleMode] = useState(true)
  const [holeSeeds, setHoleSeeds] = useState<HoleSeed[]>(item.holeSeeds)
  const [tolerance, setTolerance] = useState(item.tolerance)
  const [edgeChoke, setEdgeChoke] = useState(item.edgeChoke)
  const [defringe, setDefringe] = useState(item.defringe)
  const [outlineWidth, setOutlineWidth] = useState(item.outlineWidth)
  const [outlineColor, setOutlineColor] = useState<OutlineColorId>(item.outlineColor)
  const [expanded, setExpanded] = useState(false)

  const [processing, setProcessing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [copying, setCopying] = useState(false)
  const [addingToSheet, setAddingToSheet] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [originalUrl, setOriginalUrl] = useState<string | null>(null)
  const [outSize, setOutSize] = useState<{ w: number; h: number }>({
    w: item.canvas.width,
    h: item.canvas.height,
  })

  const workingCanvasRef = useRef<HTMLCanvasElement>(item.canvas)
  const cropOffsetRef = useRef<{ x: number; y: number }>(item.cropOffset)
  const jobGenRef = useRef(0)

  const copySupported = useMemo(() => canCopyPngToClipboard(), [])

  // Close on Escape key (when not expanded) & lock body scroll
  useEffect(() => {
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !expanded) onClose()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [onClose, expanded])

  // Re-matte this item whenever holeSeeds, outline, or fine-tune controls change
  useEffect(() => {
    const gen = ++jobGenRef.current
    setProcessing(true)

    const timer = window.setTimeout(async () => {
      try {
        const res = await matteStickerCrop(item.rawCropCanvas, {
          tolerance,
          edgeChoke,
          defringe,
          outlineWidth,
          outlineColor,
          sheetBg: item.sheetBg,
          isolateArtifacts: item.isolateArtifacts,
          mergeGapSourcePx: item.mergeGapSourcePx,
          holeSeeds,
        })
        if (gen !== jobGenRef.current || !res) return

        workingCanvasRef.current = res.canvas
        cropOffsetRef.current = res.cropOffset
        setOutSize({ w: res.canvas.width, h: res.canvas.height })

        const blob = await canvasToPngBlob(res.canvas)
        if (gen !== jobGenRef.current) return
        const url = URL.createObjectURL(blob)
        setPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev)
          return url
        })

        const alignedOrig = buildAlignedOriginalCanvas(
          item.rawCropCanvas,
          res.cropOffset,
          res.canvas.width,
          res.canvas.height,
        )
        const origBlob = await canvasToPngBlob(alignedOrig)
        if (gen !== jobGenRef.current) return
        const oUrl = URL.createObjectURL(origBlob)
        setOriginalUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev)
          return oUrl
        })
      } finally {
        if (gen === jobGenRef.current) setProcessing(false)
      }
    }, 35)

    return () => window.clearTimeout(timer)
  }, [item, tolerance, edgeChoke, defringe, outlineWidth, outlineColor, holeSeeds])

  useEffect(() => {
    return () => {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return null
      })
      setOriginalUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return null
      })
    }
  }, [])

  const handleTapHole = useCallback(
    (dispX: number, dispY: number) => {
      const out = workingCanvasRef.current
      const ctx = out.getContext("2d", { willReadFrequently: true })
      if (ctx) {
        const alpha = ctx.getImageData(dispX, dispY, 1, 1).data[3]
        if (alpha <= 16) return
      }
      const srcX = dispX + cropOffsetRef.current.x
      const srcY = dispY + cropOffsetRef.current.y
      if (
        srcX < 0 ||
        srcY < 0 ||
        srcX >= item.rawCropCanvas.width ||
        srcY >= item.rawCropCanvas.height
      ) {
        return
      }
      setHoleSeeds((prev) => [...prev, { x: srcX, y: srcY }])
    },
    [item.rawCropCanvas],
  )

  const handleResetItem = () => {
    setHoleSeeds([])
    setTolerance(item.tolerance)
    setEdgeChoke(item.edgeChoke)
    setDefringe(item.defringe)
    setOutlineWidth(0)
    setOutlineColor("white")
  }

  const handleCopy = async () => {
    setCopying(true)
    try {
      await copyCanvasPngToClipboard(workingCanvasRef.current)
      onToast("تم النسخ للحافظة ✓")
    } catch {
      onToast("تعذّر النسخ في هذا المتصفح")
    } finally {
      setCopying(false)
    }
  }

  const handleAddToSheet = async () => {
    setAddingToSheet(true)
    try {
      await onAddToSheet(workingCanvasRef.current, `sticker-${item.displayNumber}`)
    } finally {
      setAddingToSheet(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await onSave(item.id, {
        canvas: workingCanvasRef.current,
        cropOffset: cropOffsetRef.current,
        holeSeeds,
        tolerance,
        edgeChoke,
        defringe,
        outlineWidth,
        outlineColor,
      })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`فحص وتعديل العنصر ${item.displayNumber}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal-sheet" dir="rtl">
        <div className="modal-head">
          <div className="modal-head__title">
            <strong>فحص وتعديل العنصر #{item.displayNumber}</strong>
            <span className="pill" dir="ltr">
              {outSize.w} × {outSize.h} px
            </span>
          </div>
          <button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}>
            <IconX width={18} height={18} />
          </button>
        </div>

        <div className={`stage-card${expanded ? " stage-card--expanded" : ""}`}>
          <div className="stage-bar">
            <div className="stage-bar__tools">
              <div className="bg-switch" role="group" aria-label="خلفية المعاينة">
                <button
                  type="button"
                  className={`bg-switch__btn${previewBg === "checker" ? " is-active" : ""}`}
                  onClick={() => setPreviewBg("checker")}
                >
                  شفاف
                </button>
                <button
                  type="button"
                  className={`bg-switch__btn${previewBg === "dark" ? " is-active" : ""}`}
                  onClick={() => setPreviewBg("dark")}
                >
                  داكن
                </button>
                <button
                  type="button"
                  className={`bg-switch__btn${previewBg === "light" ? " is-active" : ""}`}
                  onClick={() => setPreviewBg("light")}
                >
                  فاتح
                </button>
              </div>

              <button
                type="button"
                aria-pressed={holeMode}
                className={`tool-chip${holeMode ? " is-active" : ""}`}
                onClick={() => setHoleMode((v) => !v)}
              >
                <IconWand width={15} height={15} />
                <span>مسح فراغ بنقرة</span>
              </button>

              {holeSeeds.length > 0 && (
                <button
                  type="button"
                  className="tool-chip tool-chip--undo"
                  onClick={() => setHoleSeeds((prev) => prev.slice(0, -1))}
                >
                  <IconUndo width={15} height={15} />
                  <span>تراجع ({holeSeeds.length})</span>
                </button>
              )}
            </div>
          </div>

          <PreviewViewport
            previewUrl={previewUrl}
            originalUrl={originalUrl}
            imageSize={outSize}
            previewBg={previewBg}
            processing={processing}
            holeMode={holeMode}
            onTapPixel={handleTapHole}
            resetKey={item.id}
            compactHeight
            expanded={expanded}
            onToggleExpand={() => setExpanded((v) => !v)}
          />
        </div>

        <div className="controls-card controls-card--compact">
          <div className="controls-grid controls-grid--three">
            <div className="control-row">
              <div className="control-label-row">
                <label htmlFor="modal-tol" className="control-label">
                  حساسية الخلفية
                </label>
                <span className="control-val" dir="ltr">
                  {tolerance}
                </span>
              </div>
              <input
                id="modal-tol"
                type="range"
                min={5}
                max={95}
                step={1}
                value={tolerance}
                onChange={(e) => setTolerance(Number(e.target.value))}
                className="slider"
              />
            </div>

            <div className="control-row">
              <div className="control-label-row">
                <label htmlFor="modal-choke" className="control-label">
                  تنظيف/تضييق الحواف
                </label>
                <span className="control-val" dir="ltr">
                  {edgeChoke.toFixed(1)} px
                </span>
              </div>
              <input
                id="modal-choke"
                type="range"
                min={0}
                max={2}
                step={0.1}
                value={edgeChoke}
                onChange={(e) => setEdgeChoke(Number(e.target.value))}
                className="slider"
              />
            </div>

            <div className="control-row">
              <div className="control-label-row">
                <label htmlFor="modal-outline" className="control-label">
                  إطار ستيكر
                </label>
                <div className="control-inline-actions">
                  {outlineWidth > 0 && (
                    <div className="outline-color-pill" role="group" aria-label="لون إطار الستيكر">
                      <button
                        type="button"
                        className={`outline-color-pill__btn${outlineColor === "white" ? " is-active" : ""}`}
                        onClick={() => setOutlineColor("white")}
                      >
                        أبيض
                      </button>
                      <button
                        type="button"
                        className={`outline-color-pill__btn${outlineColor === "black" ? " is-active" : ""}`}
                        onClick={() => setOutlineColor("black")}
                      >
                        أسود
                      </button>
                    </div>
                  )}
                  <span className="control-val" dir={outlineWidth > 0 ? "ltr" : "rtl"}>
                    {outlineWidth > 0 ? `${outlineWidth} px` : "بدون"}
                  </span>
                </div>
              </div>
              <input
                id="modal-outline"
                type="range"
                min={0}
                max={24}
                step={1}
                value={outlineWidth}
                onChange={(e) => setOutlineWidth(Number(e.target.value))}
                className="slider"
              />
            </div>
          </div>

          <div className="toggles-row">
            <label className="toggle">
              <input
                type="checkbox"
                checked={defringe}
                onChange={(e) => setDefringe(e.target.checked)}
              />
              <span className="toggle__track" />
              <span className="toggle__text">إزالة الهالة اللونية</span>
            </label>

            <button
              type="button"
              className="btn btn--ghost btn--sm reset-btn"
              onClick={handleResetItem}
            >
              <IconReset width={15} height={15} />
              <span>إعادة ضبط</span>
            </button>
          </div>
        </div>

        <div className="modal-foot">
          <button
            type="button"
            className="btn btn--primary btn--lg"
            disabled={processing || saving}
            onClick={() => void handleSave()}
          >
            <IconCheck width={19} height={19} />
            <span>{saving ? "جاري الحفظ..." : "حفظ التعديلات"}</span>
          </button>

          <button
            type="button"
            className="btn btn--accent-outline"
            disabled={processing || addingToSheet}
            onClick={() => void handleAddToSheet()}
          >
            <IconPlus width={17} height={17} />
            <span>{addingToSheet ? "جاري الإضافة..." : "أضف للشيت"}</span>
          </button>

          {copySupported && (
            <button
              type="button"
              className="btn btn--secondary"
              disabled={processing || copying}
              onClick={() => void handleCopy()}
              title="نسخ PNG للحافظة"
            >
              <IconCopy width={17} height={17} />
              <span>نسخ</span>
            </button>
          )}

          <button type="button" className="btn btn--ghost" onClick={onClose}>
            إلغاء
          </button>
        </div>
      </div>
    </div>
  )
}
