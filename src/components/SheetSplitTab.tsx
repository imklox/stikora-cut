import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import { matteStickerCrop, splitSheet } from "../engine/composite-splitter"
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
import type { HoleSeed, OutlineColorId, RGB } from "../engine/sticker-matting"
import { buildZip } from "../engine/zip"
import { DropZone } from "./DropZone"
import {
  IconArchive,
  IconCopy,
  IconDownload,
  IconImage,
  IconPlus,
  IconReset,
  IconShare,
  IconWand,
  IconX,
} from "./Icons"
import { ItemInspectModal, type SavedItemPatch } from "./ItemInspectModal"
import type { PreviewBg } from "./PreviewViewport"

type ExtractedCard = {
  id: string
  canvas: HTMLCanvasElement
  rawCropCanvas: HTMLCanvasElement
  cropOffset: { x: number; y: number }
  sheetBg: RGB
  mergeGapSourcePx: number
  holeSeeds: HoleSeed[]
  itemTolerance: number
  itemChoke: number
  itemDefringe: boolean
  itemOutlineWidth: number
  itemOutlineColor: OutlineColorId
  previewUrl: string
  width: number
  height: number
}

const DEFAULT_TOLERANCE = 32
const DEFAULT_EDGE_CHOKE = 0.5
const DEFAULT_DEFRINGE = true
const DEFAULT_MERGE_GAP = 6
const DEFAULT_ISOLATE = true

type SheetSplitTabProps = {
  active: boolean
  onToast: (msg: string) => void
  onAddToSheet: (canvas: HTMLCanvasElement, name: string) => Promise<void> | void
  onAddManyToSheet: (entries: { canvas: HTMLCanvasElement; name: string }[]) => Promise<void> | void
}

export function SheetSplitTab({
  active,
  onToast,
  onAddToSheet,
  onAddManyToSheet,
}: SheetSplitTabProps) {
  const [source, setSource] = useState<LoadedImage | null>(null)
  const [tolerance, setTolerance] = useState(DEFAULT_TOLERANCE)
  const [edgeChoke, setEdgeChoke] = useState(DEFAULT_EDGE_CHOKE)
  const [defringe, setDefringe] = useState(DEFAULT_DEFRINGE)
  const [mergeGap, setMergeGap] = useState(DEFAULT_MERGE_GAP)
  const [isolateArtifacts, setIsolateArtifacts] = useState(DEFAULT_ISOLATE)
  const [previewBg, setPreviewBg] = useState<PreviewBg>("checker")

  const [items, setItems] = useState<ExtractedCard[]>([])
  const [inspectingId, setInspectingId] = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [zipping, setZipping] = useState(false)
  const [addingAll, setAddingAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draggingOver, setDraggingOver] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const jobGenRef = useRef(0)
  const urlsRef = useRef<string[]>([])
  const itemsRef = useRef<ExtractedCard[]>([])
  itemsRef.current = items

  const chokeRef = useRef(edgeChoke)
  chokeRef.current = edgeChoke
  const defringeRef = useRef(defringe)
  defringeRef.current = defringe
  const appliedEdgeSpecRef = useRef(`${DEFAULT_EDGE_CHOKE}:${DEFAULT_DEFRINGE}`)

  const shareSupported = useMemo(() => canShareFiles(), [])
  const copySupported = useMemo(() => canCopyPngToClipboard(), [])

  const revokeAll = useCallback(() => {
    for (const u of urlsRef.current) URL.revokeObjectURL(u)
    urlsRef.current = []
  }, [])

  useEffect(() => revokeAll, [revokeAll])

  const handleFile = useCallback(async (file: File) => {
    setError(null)
    setProcessing(true)
    setInspectingId(null)
    try {
      const loaded = await loadFileToCanvas(file, file.name || "sheet")
      setSource(loaded)
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر قراءة الصورة")
      setProcessing(false)
    }
  }, [])

  useEffect(() => {
    if (!active || inspectingId) return
    const onPaste = (e: ClipboardEvent) => {
      const file = imageFromDataTransfer(e.clipboardData)
      if (file) {
        e.preventDefault()
        void handleFile(file)
      }
    }
    window.addEventListener("paste", onPaste)
    return () => window.removeEventListener("paste", onPaste)
  }, [active, inspectingId, handleFile])

  // Effect A: Full sheet detection + extraction
  useEffect(() => {
    if (!source) {
      revokeAll()
      setItems([])
      setProgress(null)
      return
    }

    const gen = ++jobGenRef.current
    setProcessing(true)
    setError(null)
    setProgress(null)

    const curChoke = chokeRef.current
    const curDefringe = defringeRef.current
    appliedEdgeSpecRef.current = `${curChoke}:${curDefringe}`

    const timer = window.setTimeout(async () => {
      try {
        const extracted = await splitSheet(
          source.canvas,
          {
            tolerance,
            edgeChoke: curChoke,
            defringe: curDefringe,
            mergeGapPx: mergeGap,
            isolateArtifacts,
          },
          (done, total) => {
            if (gen === jobGenRef.current) setProgress({ done, total })
          },
          () => gen !== jobGenRef.current,
        )
        if (gen !== jobGenRef.current) return

        const cards: ExtractedCard[] = []
        const newUrls: string[] = []
        for (let i = 0; i < extracted.length; i++) {
          const item = extracted[i]
          const blob = await canvasToPngBlob(item.canvas)
          if (gen !== jobGenRef.current) {
            for (const u of newUrls) URL.revokeObjectURL(u)
            return
          }
          const url = URL.createObjectURL(blob)
          newUrls.push(url)
          cards.push({
            id: item.id,
            canvas: item.canvas,
            rawCropCanvas: item.rawCropCanvas,
            cropOffset: item.cropOffset,
            sheetBg: item.sheetBg,
            mergeGapSourcePx: item.mergeGapSourcePx,
            holeSeeds: [],
            itemTolerance: tolerance,
            itemChoke: curChoke,
            itemDefringe: curDefringe,
            itemOutlineWidth: 0,
            itemOutlineColor: "white",
            previewUrl: url,
            width: item.canvas.width,
            height: item.canvas.height,
          })
        }

        revokeAll()
        urlsRef.current = newUrls
        setItems(cards)
      } catch (err) {
        if (gen !== jobGenRef.current) return
        setError(err instanceof Error ? err.message : "حدث خطأ أثناء تقطيع العناصر")
      } finally {
        if (gen === jobGenRef.current) {
          setProcessing(false)
          setProgress(null)
        }
      }
    }, 90)

    return () => window.clearTimeout(timer)
  }, [source, tolerance, mergeGap, isolateArtifacts, revokeAll])

  // Effect B: Fast in-place re-matte when only edgeChoke / defringe change
  useEffect(() => {
    const spec = `${edgeChoke}:${defringe}`
    if (!source || spec === appliedEdgeSpecRef.current || itemsRef.current.length === 0) return

    const gen = ++jobGenRef.current
    appliedEdgeSpecRef.current = spec
    setProcessing(true)

    const timer = window.setTimeout(async () => {
      try {
        const snapshot = itemsRef.current
        const updated: ExtractedCard[] = []
        const newUrls: string[] = []

        for (let i = 0; i < snapshot.length; i++) {
          if (gen !== jobGenRef.current) {
            for (const u of newUrls) URL.revokeObjectURL(u)
            return
          }
          const card = snapshot[i]
          const matted = await matteStickerCrop(card.rawCropCanvas, {
            tolerance: card.itemTolerance,
            edgeChoke,
            defringe,
            outlineWidth: card.itemOutlineWidth,
            outlineColor: card.itemOutlineColor,
            sheetBg: card.sheetBg,
            isolateArtifacts,
            mergeGapSourcePx: card.mergeGapSourcePx,
            holeSeeds: card.holeSeeds,
          })
          const outCanvas = matted ? matted.canvas : card.canvas
          const outOffset = matted ? matted.cropOffset : card.cropOffset
          const blob = await canvasToPngBlob(outCanvas)
          if (gen !== jobGenRef.current) {
            for (const u of newUrls) URL.revokeObjectURL(u)
            return
          }
          const url = URL.createObjectURL(blob)
          newUrls.push(url)
          updated.push({
            ...card,
            canvas: outCanvas,
            cropOffset: outOffset,
            itemChoke: edgeChoke,
            itemDefringe: defringe,
            previewUrl: url,
            width: outCanvas.width,
            height: outCanvas.height,
          })
          setProgress({ done: i + 1, total: snapshot.length })
        }

        revokeAll()
        urlsRef.current = newUrls
        setItems(updated)
      } finally {
        if (gen === jobGenRef.current) {
          setProcessing(false)
          setProgress(null)
        }
      }
    }, 75)

    return () => window.clearTimeout(timer)
  }, [source, edgeChoke, defringe, isolateArtifacts, revokeAll])

  const removeItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((x) => x.id === id)
      if (target) {
        URL.revokeObjectURL(target.previewUrl)
        urlsRef.current = urlsRef.current.filter((u) => u !== target.previewUrl)
      }
      return prev.filter((x) => x.id !== id)
    })
  }

  const handleSaveInspectedItem = async (id: string, patch: SavedItemPatch) => {
    const blob = await canvasToPngBlob(patch.canvas)
    const newUrl = URL.createObjectURL(blob)
    urlsRef.current.push(newUrl)

    setItems((prev) =>
      prev.map((card) => {
        if (card.id !== id) return card
        URL.revokeObjectURL(card.previewUrl)
        urlsRef.current = urlsRef.current.filter((u) => u !== card.previewUrl)
        return {
          ...card,
          canvas: patch.canvas,
          cropOffset: patch.cropOffset,
          holeSeeds: patch.holeSeeds,
          itemTolerance: patch.tolerance,
          itemChoke: patch.edgeChoke,
          itemDefringe: patch.defringe,
          itemOutlineWidth: patch.outlineWidth,
          itemOutlineColor: patch.outlineColor,
          previewUrl: newUrl,
          width: patch.canvas.width,
          height: patch.canvas.height,
        }
      }),
    )
  }

  const copyOne = async (card: ExtractedCard) => {
    try {
      await copyCanvasPngToClipboard(card.canvas)
      onToast("تم النسخ للحافظة ✓")
    } catch {
      onToast("تعذّر النسخ في هذا المتصفح")
    }
  }

  const downloadOne = async (card: ExtractedCard, orderIndex: number) => {
    if (!source) return
    const blob = await canvasToPngBlob(card.canvas)
    const num = String(orderIndex + 1).padStart(2, "0")
    downloadBlob(blob, `${baseName(source.name)}-${num}.png`)
  }

  const shareOne = async (card: ExtractedCard, orderIndex: number) => {
    if (!source) return
    const blob = await canvasToPngBlob(card.canvas)
    const num = String(orderIndex + 1).padStart(2, "0")
    const name = `${baseName(source.name)}-${num}.png`
    const file = new File([blob], name, { type: "image/png" })
    const ok = await shareFiles([file], name)
    if (!ok) downloadBlob(blob, name)
  }

  const addAllToSheet = async () => {
    if (!source || items.length === 0) return
    setAddingAll(true)
    try {
      const prefix = baseName(source.name)
      await onAddManyToSheet(
        items.map((card, i) => ({
          canvas: card.canvas,
          name: `${prefix}-${String(i + 1).padStart(2, "0")}`,
        })),
      )
    } finally {
      setAddingAll(false)
    }
  }

  const downloadAllZip = async () => {
    if (!source || items.length === 0) return
    setZipping(true)
    setError(null)
    try {
      const prefix = baseName(source.name)
      const entries = []
      for (let i = 0; i < items.length; i++) {
        const blob = await canvasToPngBlob(items[i].canvas)
        const num = String(i + 1).padStart(2, "0")
        entries.push({ name: `${prefix}-${num}.png`, data: blob })
      }
      const zipBlob = await buildZip(entries)
      downloadBlob(zipBlob, `${prefix}-stikora-cut.zip`)
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر إنشاء ملف ZIP")
    } finally {
      setZipping(false)
    }
  }

  const handleReset = () => {
    setTolerance(DEFAULT_TOLERANCE)
    setEdgeChoke(DEFAULT_EDGE_CHOKE)
    setDefringe(DEFAULT_DEFRINGE)
    setMergeGap(DEFAULT_MERGE_GAP)
    setIsolateArtifacts(DEFAULT_ISOLATE)
  }

  const onDragOver = (e: DragEvent) => {
    e.preventDefault()
    if (!draggingOver) setDraggingOver(true)
  }
  const onDragLeave = (e: DragEvent) => {
    e.preventDefault()
    setDraggingOver(false)
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDraggingOver(false)
    const file = imageFromDataTransfer(e.dataTransfer)
    if (file) void handleFile(file)
  }

  const inspectedIndex = inspectingId ? items.findIndex((x) => x.id === inspectingId) : -1
  const inspectedCard = inspectedIndex >= 0 ? items[inspectedIndex] : null

  if (!source) {
    return (
      <section className="panel">
        {error && <div className="alert alert--error">{error}</div>}
        <DropZone
          title="ارفع شيت أو صورة تحتوي على عدة عناصر"
          subtitle="يفصل كل ستيكر أو أيقونة تلقائياً إلى ملف PNG شفاف بحواف ناعمة وبدون هالة بيضاء"
          onFile={handleFile}
          loading={processing}
        />
      </section>
    )
  }

  return (
    <section
      className={`panel${draggingOver ? " panel--drag" : ""}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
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

      {/* Top toolbar */}
      <div className="sheet-header">
        <div className="sheet-header__info">
          <span className="count-badge">
            {processing
              ? progress && progress.total > 0
                ? `جاري المعالجة (${progress.done}/${progress.total})...`
                : "جاري تحليل الصورة..."
              : `تم استخراج ${items.length} عنصر`}
          </span>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <IconImage width={16} height={16} />
            <span>صورة جديدة</span>
          </button>
        </div>

        <div className="sheet-header__actions">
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
            className="btn btn--accent-outline"
            disabled={processing || addingAll || items.length === 0}
            onClick={() => void addAllToSheet()}
          >
            <IconPlus width={17} height={17} />
            <span>{addingAll ? "جاري الإضافة..." : "أضف الكل للشيت"}</span>
          </button>

          <button
            type="button"
            className="btn btn--primary"
            disabled={processing || zipping || items.length === 0}
            onClick={() => void downloadAllZip()}
          >
            <IconArchive width={18} height={18} />
            <span>{zipping ? "جاري الضغط..." : "تحميل الكل (ZIP)"}</span>
          </button>
        </div>
      </div>

      {/* Compact controls */}
      <div className="controls-card">
        <div className="controls-grid controls-grid--three">
          <div className="control-row">
            <div className="control-label-row">
              <label htmlFor="sheet-tol" className="control-label">
                حساسية الخلفية
              </label>
              <span className="control-val" dir="ltr">
                {tolerance}
              </span>
            </div>
            <input
              id="sheet-tol"
              type="range"
              min={8}
              max={80}
              step={1}
              value={tolerance}
              onChange={(e) => setTolerance(Number(e.target.value))}
              className="slider"
            />
          </div>

          <div className="control-row">
            <div className="control-label-row">
              <label htmlFor="sheet-choke" className="control-label">
                تنظيف/تضييق الحواف
              </label>
              <span className="control-val" dir="ltr">
                {edgeChoke.toFixed(1)} px
              </span>
            </div>
            <input
              id="sheet-choke"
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
              <label htmlFor="sheet-gap" className="control-label">
                دمج الأجزاء القريبة
              </label>
              <span className="control-val" dir="ltr">
                {mergeGap}
              </span>
            </div>
            <input
              id="sheet-gap"
              type="range"
              min={0}
              max={20}
              step={1}
              value={mergeGap}
              onChange={(e) => setMergeGap(Number(e.target.value))}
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
              checked={isolateArtifacts}
              onChange={(e) => setIsolateArtifacts(e.target.checked)}
            />
            <span className="toggle__track" />
            <span className="toggle__text">تنظيف بقايا الحواف</span>
          </label>

          <button type="button" className="btn btn--ghost btn--sm reset-btn" onClick={handleReset}>
            <IconReset width={15} height={15} />
            <span>إعادة ضبط</span>
          </button>
        </div>
      </div>

      {items.length > 0 && (
        <p className="sheet-tip">
          انقر على أي عنصر لتكبيره حتى 800%، إضافة إطار ستيكر، أو مسح الفراغات الداخلية بنقرة واحدة.
        </p>
      )}

      {/* Results grid */}
      {processing && items.length === 0 ? (
        <div className="empty-state">
          <span className="spinner spinner--lg" />
          <p>جاري فصل العناصر وتفريغ الخلفية...</p>
        </div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p>لم يتم العثور على عناصر منفصلة — جرّب تعديل الحساسية أو رفع صورة أوضح.</p>
        </div>
      ) : (
        <div className={`items-grid${processing ? " is-dimmed" : ""}`}>
          {items.map((card, idx) => (
            <article key={card.id} className="item-card">
              <button
                type="button"
                className="item-card__remove"
                aria-label={`حذف العنصر ${idx + 1}`}
                title="حذف هذا العنصر"
                onClick={() => removeItem(card.id)}
              >
                <IconX width={15} height={15} />
              </button>

              {(card.holeSeeds.length > 0 || card.itemOutlineWidth > 0) && (
                <span className="item-card__edited" title="تم تعديل هذا العنصر">
                  معدّل
                </span>
              )}

              <button
                type="button"
                className={`item-card__thumb preview-canvas--${previewBg}`}
                title="انقر لفحص الحواف وتعديل العنصر"
                onClick={() => setInspectingId(card.id)}
              >
                <img src={card.previewUrl} alt={`عنصر ${idx + 1}`} loading="lazy" />
              </button>

              <div className="item-card__foot">
                <span className="item-card__dims" dir="ltr">
                  {card.width}×{card.height}
                </span>
                <div className="item-card__btns">
                  <button
                    type="button"
                    className="icon-btn icon-btn--accent"
                    aria-label={`أضف العنصر ${idx + 1} للشيت`}
                    title="أضف للشيت"
                    onClick={() =>
                      void onAddToSheet(
                        card.canvas,
                        `${baseName(source.name)}-${String(idx + 1).padStart(2, "0")}`,
                      )
                    }
                  >
                    <IconPlus width={15} height={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`فحص وتعديل العنصر ${idx + 1}`}
                    title="فحص وتعديل"
                    onClick={() => setInspectingId(card.id)}
                  >
                    <IconWand width={15} height={15} />
                  </button>
                  {copySupported && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`نسخ العنصر ${idx + 1}`}
                      title="نسخ للحافظة"
                      onClick={() => void copyOne(card)}
                    >
                      <IconCopy width={14} height={14} />
                    </button>
                  )}
                  {shareSupported && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`مشاركة العنصر ${idx + 1}`}
                      title="مشاركة / حفظ"
                      onClick={() => void shareOne(card, idx)}
                    >
                      <IconShare width={15} height={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn icon-btn--primary"
                    aria-label={`تحميل العنصر ${idx + 1}`}
                    title="تحميل PNG"
                    onClick={() => void downloadOne(card, idx)}
                  >
                    <IconDownload width={15} height={15} />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {items.length > 0 && (
        <div className="actions-row actions-row--center">
          <button
            type="button"
            className="btn btn--primary btn--lg"
            disabled={processing || zipping}
            onClick={() => void downloadAllZip()}
          >
            <IconArchive width={20} height={20} />
            <span>
              {zipping ? "جاري إنشاء ZIP..." : `تحميل الكل (${items.length}) في ملف ZIP`}
            </span>
          </button>
        </div>
      )}

      {inspectedCard && (
        <ItemInspectModal
          item={{
            id: inspectedCard.id,
            displayNumber: inspectedIndex + 1,
            canvas: inspectedCard.canvas,
            rawCropCanvas: inspectedCard.rawCropCanvas,
            cropOffset: inspectedCard.cropOffset,
            sheetBg: inspectedCard.sheetBg,
            mergeGapSourcePx: inspectedCard.mergeGapSourcePx,
            holeSeeds: inspectedCard.holeSeeds,
            tolerance: inspectedCard.itemTolerance,
            edgeChoke: inspectedCard.itemChoke,
            defringe: inspectedCard.itemDefringe,
            outlineWidth: inspectedCard.itemOutlineWidth,
            outlineColor: inspectedCard.itemOutlineColor,
            isolateArtifacts,
          }}
          initialBg={previewBg}
          onClose={() => setInspectingId(null)}
          onSave={handleSaveInspectedItem}
          onAddToSheet={onAddToSheet}
          onToast={onToast}
        />
      )}
    </section>
  )
}
