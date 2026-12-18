import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import {
  ACCEPTED_TYPES,
  baseName,
  canCopyPngToClipboard,
  canShareFiles,
  canvasToPngBlob,
  copyCanvasPngToClipboard,
  downloadBlob,
  imageFromDataTransfer,
  loadFileToCanvas,
  shareFiles,
  type LoadedImage,
} from "../engine/image-io"
import { buildAlignedOriginalCanvas, processSingleCanvas } from "../engine/run-single-cut"
import type { HoleSeed, OutlineColorId } from "../engine/sticker-matting"
import { DropZone } from "./DropZone"
import {
  IconCopy,
  IconDownload,
  IconImage,
  IconPlus,
  IconReset,
  IconShare,
  IconUndo,
  IconWand,
} from "./Icons"
import { PreviewViewport, type PreviewBg } from "./PreviewViewport"

const DEFAULT_TOLERANCE = 36
const DEFAULT_EDGE_CHOKE = 0.5
const DEFAULT_DEFRINGE = true
const DEFAULT_AUTO_CROP = true
const DEFAULT_OUTLINE_WIDTH = 0
const DEFAULT_OUTLINE_COLOR: OutlineColorId = "white"

function canvasToFastPreviewBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b)
        else canvasToPngBlob(canvas).then(resolve, reject)
      },
      "image/webp",
      0.94,
    )
  })
}

type SingleCutTabProps = {
  active: boolean
  onToast: (msg: string) => void
  onAddToSheet: (canvas: HTMLCanvasElement, name: string) => Promise<void> | void
}

export function SingleCutTab({ active, onToast, onAddToSheet }: SingleCutTabProps) {
  const [source, setSource] = useState<LoadedImage | null>(null)
  const [sourceKey, setSourceKey] = useState(0)

  const [tolerance, setTolerance] = useState(DEFAULT_TOLERANCE)
  const [edgeChoke, setEdgeChoke] = useState(DEFAULT_EDGE_CHOKE)
  const [defringe, setDefringe] = useState(DEFAULT_DEFRINGE)
  const [autoCrop, setAutoCrop] = useState(DEFAULT_AUTO_CROP)
  const [outlineWidth, setOutlineWidth] = useState(DEFAULT_OUTLINE_WIDTH)
  const [outlineColor, setOutlineColor] = useState<OutlineColorId>(DEFAULT_OUTLINE_COLOR)
  const [holeMode, setHoleMode] = useState(false)
  const [holeSeeds, setHoleSeeds] = useState<HoleSeed[]>([])
  const [previewBg, setPreviewBg] = useState<PreviewBg>("checker")
  const [expanded, setExpanded] = useState(false)

  const [processing, setProcessing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [copying, setCopying] = useState(false)
  const [addingToSheet, setAddingToSheet] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [originalUrl, setOriginalUrl] = useState<string | null>(null)
  const [outSize, setOutSize] = useState<{ w: number; h: number } | null>(null)
  const [draggingOver, setDraggingOver] = useState(false)

  const outputCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const cropOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const lastOrigKeyRef = useRef("")
  const fileInputRef = useRef<HTMLInputElement>(null)
  const jobGenRef = useRef(0)

  const shareSupported = useMemo(() => canShareFiles(), [])
  const copySupported = useMemo(() => canCopyPngToClipboard(), [])

  const handleFile = useCallback(async (file: File) => {
    setError(null)
    setProcessing(true)
    try {
      const loaded = await loadFileToCanvas(file, file.name || "image")
      lastOrigKeyRef.current = ""
      setHoleSeeds([])
      setHoleMode(false)
      setSource(loaded)
      setSourceKey((k) => k + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر قراءة الصورة")
      setProcessing(false)
    }
  }, [])

  // Paste support (Ctrl+V) when this tab is active
  useEffect(() => {
    if (!active) return
    const onPaste = (e: ClipboardEvent) => {
      const file = imageFromDataTransfer(e.clipboardData)
      if (file) {
        e.preventDefault()
        void handleFile(file)
      }
    }
    window.addEventListener("paste", onPaste)
    return () => window.removeEventListener("paste", onPaste)
  }, [active, handleFile])

  // Run pro background removal + dust cleanup + optional SDF outline
  useEffect(() => {
    if (!source) {
      outputCanvasRef.current = null
      setOutSize(null)
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return null
      })
      setOriginalUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return null
      })
      return
    }

    const gen = ++jobGenRef.current
    setProcessing(true)
    setError(null)

    const timer = window.setTimeout(async () => {
      try {
        const res = await processSingleCanvas(source.canvas, {
          tolerance,
          edgeChoke,
          defringe,
          outlineWidth,
          outlineColor,
          holeSeeds,
          autoCrop,
        })
        if (gen !== jobGenRef.current) return

        outputCanvasRef.current = res.canvas
        cropOffsetRef.current = res.cropOffset
        setOutSize({ w: res.width, h: res.height })

        const blob = await canvasToPngBlob(res.canvas)
        if (gen !== jobGenRef.current) return
        const url = URL.createObjectURL(blob)
        setPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev)
          return url
        })

        const origKey = `${sourceKey}:${res.cropOffset.x},${res.cropOffset.y},${res.width},${res.height}`
        if (origKey !== lastOrigKeyRef.current) {
          const alignedOrig = buildAlignedOriginalCanvas(
            source.canvas,
            res.cropOffset,
            res.width,
            res.height,
          )
          const origBlob =
            res.cropOffset.x < 0 || res.cropOffset.y < 0
              ? await canvasToPngBlob(alignedOrig)
              : await canvasToFastPreviewBlob(alignedOrig)
          if (gen !== jobGenRef.current) return
          lastOrigKeyRef.current = origKey
          const oUrl = URL.createObjectURL(origBlob)
          setOriginalUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev)
            return oUrl
          })
        }
      } catch (err) {
        if (gen !== jobGenRef.current) return
        setError(err instanceof Error ? err.message : "حدث خطأ أثناء تفريغ الصورة")
      } finally {
        if (gen === jobGenRef.current) setProcessing(false)
      }
    }, 45)

    return () => window.clearTimeout(timer)
  }, [
    source,
    sourceKey,
    tolerance,
    edgeChoke,
    defringe,
    outlineWidth,
    outlineColor,
    holeSeeds,
    autoCrop,
  ])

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

  const handleTapHole = useCallback((dispX: number, dispY: number) => {
    const out = outputCanvasRef.current
    if (!out || !source) return
    const ctx = out.getContext("2d", { willReadFrequently: true })
    if (ctx) {
      const alpha = ctx.getImageData(dispX, dispY, 1, 1).data[3]
      if (alpha <= 16) return
    }
    const srcX = dispX + cropOffsetRef.current.x
    const srcY = dispY + cropOffsetRef.current.y
    if (srcX < 0 || srcY < 0 || srcX >= source.width || srcY >= source.height) return
    setHoleSeeds((prev) => [...prev, { x: srcX, y: srcY }])
  }, [source])

  const handleUndoHole = () => {
    setHoleSeeds((prev) => prev.slice(0, -1))
  }

  const handleReset = () => {
    setTolerance(DEFAULT_TOLERANCE)
    setEdgeChoke(DEFAULT_EDGE_CHOKE)
    setDefringe(DEFAULT_DEFRINGE)
    setAutoCrop(DEFAULT_AUTO_CROP)
    setOutlineWidth(DEFAULT_OUTLINE_WIDTH)
    setOutlineColor(DEFAULT_OUTLINE_COLOR)
    setHoleSeeds([])
    setHoleMode(false)
  }

  const handleDownload = async () => {
    const canvas = outputCanvasRef.current
    if (!canvas || !source) return
    setExporting(true)
    try {
      const blob = await canvasToPngBlob(canvas)
      downloadBlob(blob, `${baseName(source.name)}-stikora-cut.png`)
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر حفظ الصورة")
    } finally {
      setExporting(false)
    }
  }

  const handleCopy = async () => {
    const canvas = outputCanvasRef.current
    if (!canvas) return
    setCopying(true)
    setError(null)
    try {
      await copyCanvasPngToClipboard(canvas)
      onToast("تم النسخ للحافظة ✓")
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر نسخ الصورة للحافظة")
    } finally {
      setCopying(false)
    }
  }

  const handleAddToSheet = async () => {
    const canvas = outputCanvasRef.current
    if (!canvas || !source) return
    setAddingToSheet(true)
    try {
      await onAddToSheet(canvas, baseName(source.name))
    } finally {
      setAddingToSheet(false)
    }
  }

  const handleShare = async () => {
    const canvas = outputCanvasRef.current
    if (!canvas || !source) return
    setExporting(true)
    try {
      const blob = await canvasToPngBlob(canvas)
      const fileName = `${baseName(source.name)}-stikora-cut.png`
      const file = new File([blob], fileName, { type: "image/png" })
      const ok = await shareFiles([file], "صورة مفرّغة — STIKORA")
      if (!ok) {
        downloadBlob(blob, fileName)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّرت المشاركة")
    } finally {
      setExporting(false)
    }
  }

  const onStageDragOver = (e: DragEvent) => {
    e.preventDefault()
    if (!draggingOver) setDraggingOver(true)
  }
  const onStageDragLeave = (e: DragEvent) => {
    e.preventDefault()
    setDraggingOver(false)
  }
  const onStageDrop = (e: DragEvent) => {
    e.preventDefault()
    setDraggingOver(false)
    const file = imageFromDataTransfer(e.dataTransfer)
    if (file) void handleFile(file)
  }

  if (!source) {
    return (
      <section className="panel">
        {error && <div className="alert alert--error">{error}</div>}
        <DropZone
          title="ارفع صورة لتفريغ خلفيتها تلقائياً"
          subtitle="حواف فائقة النعومة بدون هالة بيضاء — مثالي للستيكرات والشعارات والرسومات"
          onFile={handleFile}
          loading={processing}
        />
      </section>
    )
  }

  return (
    <section className="panel">
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_TYPES}
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void handleFile(f)
          e.target.value = ""
        }}
      />

      {error && <div className="alert alert--error">{error}</div>}

      <div
        className={`stage-card${draggingOver ? " stage-card--drag" : ""}${expanded ? " stage-card--expanded" : ""}`}
        onDragOver={onStageDragOver}
        onDragLeave={onStageDragLeave}
        onDrop={onStageDrop}
      >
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
                onClick={handleUndoHole}
                title="التراجع عن آخر فراغ تم مسحه"
              >
                <IconUndo width={15} height={15} />
                <span>تراجع ({holeSeeds.length})</span>
              </button>
            )}
          </div>

          <div className="stage-bar__meta">
            {outSize && (
              <span className="pill" dir="ltr">
                {outSize.w} × {outSize.h} px
              </span>
            )}
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <IconImage width={16} height={16} />
              <span>صورة جديدة</span>
            </button>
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
          resetKey={sourceKey}
          expanded={expanded}
          onToggleExpand={() => setExpanded((v) => !v)}
        />
      </div>

      {/* Controls */}
      <div className="controls-card">
        <div className="controls-grid controls-grid--three">
          <div className="control-row">
            <div className="control-label-row">
              <label htmlFor="single-tol" className="control-label">
                حساسية إزالة الخلفية
              </label>
              <span className="control-val" dir="ltr">
                {tolerance}
              </span>
            </div>
            <input
              id="single-tol"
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
              <label htmlFor="single-choke" className="control-label">
                تنظيف/تضييق الحواف
              </label>
              <span className="control-val" dir="ltr">
                {edgeChoke.toFixed(1)} px
              </span>
            </div>
            <input
              id="single-choke"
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
              <label htmlFor="single-outline" className="control-label">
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
              id="single-outline"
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

          <label className="toggle">
            <input
              type="checkbox"
              checked={autoCrop}
              onChange={(e) => setAutoCrop(e.target.checked)}
            />
            <span className="toggle__track" />
            <span className="toggle__text">قص الفراغ الشفاف</span>
          </label>

          <button type="button" className="btn btn--ghost btn--sm reset-btn" onClick={handleReset}>
            <IconReset width={15} height={15} />
            <span>إعادة ضبط</span>
          </button>
        </div>
      </div>

      {/* Primary Actions */}
      <div className="actions-row">
        <button
          type="button"
          className="btn btn--primary btn--lg"
          disabled={processing || exporting || !previewUrl}
          onClick={() => void handleDownload()}
        >
          <IconDownload width={20} height={20} />
          <span>{exporting ? "جاري التجهيز..." : "تحميل PNG"}</span>
        </button>

        <button
          type="button"
          className="btn btn--accent-outline btn--lg-compact"
          disabled={processing || addingToSheet || !previewUrl}
          onClick={() => void handleAddToSheet()}
        >
          <IconPlus width={18} height={18} />
          <span>{addingToSheet ? "جاري الإضافة..." : "أضف للشيت"}</span>
        </button>

        {copySupported && (
          <button
            type="button"
            className="btn btn--secondary btn--lg-compact"
            disabled={processing || copying || !previewUrl}
            onClick={() => void handleCopy()}
          >
            <IconCopy width={18} height={18} />
            <span>{copying ? "جاري النسخ..." : "نسخ"}</span>
          </button>
        )}

        {shareSupported && (
          <button
            type="button"
            className="btn btn--secondary btn--lg-compact"
            disabled={processing || exporting || !previewUrl}
            onClick={() => void handleShare()}
          >
            <IconShare width={18} height={18} />
            <span>مشاركة / حفظ</span>
          </button>
        )}
      </div>
    </section>
  )
}
