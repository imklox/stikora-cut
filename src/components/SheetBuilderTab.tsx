import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import {
  ACCEPTED_TYPES,
  canCopyPngToClipboard,
  canShareFiles,
  canvasToPngBlob,
  copyCanvasPngToClipboard,
  downloadBlob,
  loadFileToCanvas,
  shareFiles,
} from "../engine/image-io"
import {
  autoArrangeSheetItems,
  computeItemWarnings,
  createSheetItemFromCanvas,
  exportSheetPngWithinLimit,
  exportSheetToPngCanvas,
  itemHeightNorm,
  rebuildSheetItemCanvas,
  SHEET_FORMATS,
  type SheetBgMode,
  type SheetFormatId,
  type SheetItem,
  type SheetOutlinePreset,
} from "../engine/sheet-builder"
import {
  IconCopy,
  IconDownload,
  IconExternalLink,
  IconLayers,
  IconPlus,
  IconRotate,
  IconShare,
  IconSparkles,
  IconTrash,
  IconUndo,
  IconWand,
} from "./Icons"

type SheetBuilderTabProps = {
  active: boolean
  items: SheetItem[]
  format: SheetFormatId
  onChangeFormat: (fmt: SheetFormatId) => void
  onCommitItems: (next: SheetItem[], pushHistory?: boolean) => void
  canUndo: boolean
  onUndo: () => void
  onNavigateTab: (tab: "single" | "sheet") => void
  onToast: (msg: string) => void
}

type DragState =
  | {
      mode: "move"
      itemId: string
      pointerId: number
      startClientX: number
      startClientY: number
      startCx: number
      startCy: number
      snapshot: SheetItem[]
      moved: boolean
    }
  | {
      mode: "resize"
      itemId: string
      pointerId: number
      centerX: number
      centerY: number
      startDist: number
      startW: number
      snapshot: SheetItem[]
      moved: boolean
    }
  | {
      mode: "rotate"
      itemId: string
      pointerId: number
      centerX: number
      centerY: number
      startAngleDeg: number
      startRotation: number
      snapshot: SheetItem[]
      moved: boolean
    }

const OUTLINE_LABELS: Record<SheetOutlinePreset, string> = {
  none: "بدون",
  thin: "رفيع",
  medium: "متوسط",
}

const NEXT_OUTLINE: Record<SheetOutlinePreset, SheetOutlinePreset> = {
  none: "thin",
  thin: "medium",
  medium: "none",
}

function snapAngle(deg: number): number {
  let norm = ((deg + 180) % 360 + 360) % 360 - 180
  const targets = [0, 90, -90, 180, -180]
  for (const t of targets) {
    if (Math.abs(norm - t) <= 5) {
      norm = t === -180 ? 180 : t
      break
    }
  }
  return Math.round(norm)
}

export function SheetBuilderTab({
  active,
  items,
  format,
  onChangeFormat,
  onCommitItems,
  canUndo,
  onUndo,
  onNavigateTab,
  onToast,
}: SheetBuilderTabProps) {
  const [bgMode, setBgMode] = useState<SheetBgMode>("transparent")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busyItemId, setBusyItemId] = useState<string | null>(null)
  const [loadingFiles, setLoadingFiles] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [sendingToStore, setSendingToStore] = useState(false)
  const [draggingOver, setDraggingOver] = useState(false)
  const [rotatingAngle, setRotatingAngle] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const sheetRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const itemsRef = useRef(items)
  itemsRef.current = items

  const sheetSpec = SHEET_FORMATS[format]
  const shareSupported = useMemo(() => canShareFiles(), [])
  const copySupported = useMemo(() => canCopyPngToClipboard(), [])

  const selectedItem = useMemo(
    () => items.find((x) => x.id === selectedId) ?? null,
    [items, selectedId],
  )

  // Clear selection if selected item was removed via undo/clear
  useEffect(() => {
    if (selectedId && !items.some((x) => x.id === selectedId)) {
      setSelectedId(null)
    }
  }, [items, selectedId])

  const warningIds = useMemo(
    () => computeItemWarnings(items, sheetSpec.aspect),
    [items, sheetSpec.aspect],
  )

  const ingestImageFiles = useCallback(
    async (fileList: File[]) => {
      const valid = fileList.filter((f) => !f.type || f.type.startsWith("image/"))
      if (valid.length === 0) return
      setError(null)
      setLoadingFiles(true)
      try {
        const created: SheetItem[] = []
        const startCount = itemsRef.current.length
        for (let i = 0; i < valid.length; i++) {
          const loaded = await loadFileToCanvas(valid[i], valid[i].name || `sticker-${i + 1}`)
          const item = await createSheetItemFromCanvas(loaded.canvas, loaded.name, startCount + i)
          created.push(item)
        }
        const merged = [...itemsRef.current, ...created]
        // Auto-arrange cleanly when starting from empty or adding a multi-file batch
        const arranged =
          startCount === 0 || created.length > 1
            ? autoArrangeSheetItems(merged, SHEET_FORMATS[format].aspect)
            : merged
        onCommitItems(arranged, true)
        setSelectedId(created[created.length - 1]?.id ?? null)
      } catch (err) {
        setError(err instanceof Error ? err.message : "تعذّر إضافة الصور للشيت")
      } finally {
        setLoadingFiles(false)
      }
    },
    [format, onCommitItems],
  )

  // Paste support (Ctrl+V) & keyboard shortcuts (Delete / Ctrl+Z) when active
  useEffect(() => {
    if (!active) return
    const onPaste = (e: ClipboardEvent) => {
      const files: File[] = []
      if (e.clipboardData) {
        for (const f of Array.from(e.clipboardData.files)) {
          if (f.type.startsWith("image/")) files.push(f)
        }
        if (files.length === 0) {
          for (const it of Array.from(e.clipboardData.items ?? [])) {
            if (it.kind === "file" && it.type.startsWith("image/")) {
              const f = it.getAsFile()
              if (f) files.push(f)
            }
          }
        }
      }
      if (files.length > 0) {
        e.preventDefault()
        void ingestImageFiles(files)
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA") return

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        if (canUndo) {
          e.preventDefault()
          onUndo()
        }
        return
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault()
        onCommitItems(
          itemsRef.current.filter((x) => x.id !== selectedId),
          true,
        )
        setSelectedId(null)
      }
    }

    window.addEventListener("paste", onPaste)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("paste", onPaste)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [active, canUndo, onUndo, selectedId, onCommitItems, ingestImageFiles])

  /* ------------------------------------------------------------------ pointer drag / resize / rotate */

  const startMove = (e: ReactPointerEvent, item: SheetItem) => {
    e.stopPropagation()
    setSelectedId(item.id)
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dragRef.current = {
      mode: "move",
      itemId: item.id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCx: item.cx,
      startCy: item.cy,
      snapshot: itemsRef.current,
      moved: false,
    }
  }

  const startResize = (e: ReactPointerEvent, item: SheetItem) => {
    e.stopPropagation()
    const sheetEl = sheetRef.current
    if (!sheetEl) return
    const rect = sheetEl.getBoundingClientRect()
    const centerX = rect.left + item.cx * rect.width
    const centerY = rect.top + item.cy * rect.height
    const startDist = Math.max(12, Math.hypot(e.clientX - centerX, e.clientY - centerY))
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dragRef.current = {
      mode: "resize",
      itemId: item.id,
      pointerId: e.pointerId,
      centerX,
      centerY,
      startDist,
      startW: item.w,
      snapshot: itemsRef.current,
      moved: false,
    }
  }

  const startRotate = (e: ReactPointerEvent, item: SheetItem) => {
    e.stopPropagation()
    const sheetEl = sheetRef.current
    if (!sheetEl) return
    const rect = sheetEl.getBoundingClientRect()
    const centerX = rect.left + item.cx * rect.width
    const centerY = rect.top + item.cy * rect.height
    const startAngleDeg = (Math.atan2(e.clientY - centerY, e.clientX - centerX) * 180) / Math.PI
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dragRef.current = {
      mode: "rotate",
      itemId: item.id,
      pointerId: e.pointerId,
      centerX,
      centerY,
      startAngleDeg,
      startRotation: item.rotation,
      snapshot: itemsRef.current,
      moved: false,
    }
    setRotatingAngle(item.rotation)
  }

  const onSheetPointerMove = (e: ReactPointerEvent) => {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    const sheetEl = sheetRef.current
    if (!sheetEl) return
    const rect = sheetEl.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    if (d.mode === "move") {
      const dx = e.clientX - d.startClientX
      const dy = e.clientY - d.startClientY
      if (!d.moved && Math.hypot(dx, dy) < 2) return
      d.moved = true
      const nextCx = Math.max(0.02, Math.min(0.98, d.startCx + dx / rect.width))
      const nextCy = Math.max(0.02, Math.min(0.98, d.startCy + dy / rect.height))
      onCommitItems(
        itemsRef.current.map((it) => (it.id === d.itemId ? { ...it, cx: nextCx, cy: nextCy } : it)),
        false,
      )
      return
    }

    if (d.mode === "resize") {
      const curDist = Math.max(10, Math.hypot(e.clientX - d.centerX, e.clientY - d.centerY))
      const ratio = curDist / d.startDist
      const nextW = Math.max(0.06, Math.min(0.92, d.startW * ratio))
      d.moved = true
      onCommitItems(
        itemsRef.current.map((it) => (it.id === d.itemId ? { ...it, w: nextW } : it)),
        false,
      )
      return
    }

    if (d.mode === "rotate") {
      const curAngleDeg = (Math.atan2(e.clientY - d.centerY, e.clientX - d.centerX) * 180) / Math.PI
      const delta = curAngleDeg - d.startAngleDeg
      const nextRot = snapAngle(d.startRotation + delta)
      d.moved = true
      setRotatingAngle(nextRot)
      onCommitItems(
        itemsRef.current.map((it) => (it.id === d.itemId ? { ...it, rotation: nextRot } : it)),
        false,
      )
    }
  }

  const endPointerGesture = (e: ReactPointerEvent) => {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    dragRef.current = null
    setRotatingAngle(null)
    if (d.moved) {
      // Commit pre-drag snapshot into Undo history while keeping latest positions
      const latest = itemsRef.current
      onCommitItems(d.snapshot, false)
      onCommitItems(latest, true)
    }
  }

  /* ------------------------------------------------------------------ toolbar & item actions */

  const handleAutoArrange = () => {
    if (items.length === 0) return
    onCommitItems(autoArrangeSheetItems(items, sheetSpec.aspect), true)
    onToast("تم ترتيب الستيكرات تلقائياً ✓")
  }

  const handleClearAll = () => {
    if (items.length === 0) return
    if (items.length > 1 && !window.confirm(`هل تريد مسح جميع الستيكرات (${items.length}) من الشيت؟`)) {
      return
    }
    setSelectedId(null)
    onCommitItems([], true)
  }

  const handleToggleItemBg = async () => {
    if (!selectedItem || busyItemId) return
    setBusyItemId(selectedItem.id)
    setError(null)
    try {
      const updated = await rebuildSheetItemCanvas(
        selectedItem,
        !selectedItem.bgRemoved,
        selectedItem.outlinePreset,
      )
      onCommitItems(
        itemsRef.current.map((it) => (it.id === selectedItem.id ? updated : it)),
        true,
      )
      onToast(updated.bgRemoved ? "تم تفريغ خلفية الستيكر ✓" : "تمت استعادة الصورة الأصلية")
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تفريغ خلفية الستيكر")
    } finally {
      setBusyItemId(null)
    }
  }

  const handleCycleOutline = async () => {
    if (!selectedItem || busyItemId) return
    const nextPreset = NEXT_OUTLINE[selectedItem.outlinePreset]
    setBusyItemId(selectedItem.id)
    setError(null)
    try {
      const updated = await rebuildSheetItemCanvas(
        selectedItem,
        selectedItem.bgRemoved,
        nextPreset,
      )
      onCommitItems(
        itemsRef.current.map((it) => (it.id === selectedItem.id ? updated : it)),
        true,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تطبيق الإطار الأبيض")
    } finally {
      setBusyItemId(null)
    }
  }

  const handleDuplicate = async () => {
    if (!selectedItem) return
    const blob = await canvasToPngBlob(selectedItem.renderCanvas)
    const previewUrl = URL.createObjectURL(blob)
    const copy: SheetItem = {
      ...selectedItem,
      id: `si-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      previewUrl,
      cx: Math.min(0.9, selectedItem.cx + 0.04),
      cy: Math.min(0.9, selectedItem.cy + 0.04),
    }
    onCommitItems([...itemsRef.current, copy], true)
    setSelectedId(copy.id)
  }

  const handleBringToFront = () => {
    if (!selectedItem) return
    const rest = items.filter((it) => it.id !== selectedItem.id)
    if (rest.length === items.length) return
    onCommitItems([...rest, selectedItem], true)
  }

  const handleDeleteSelected = () => {
    if (!selectedItem) return
    onCommitItems(
      items.filter((it) => it.id !== selectedItem.id),
      true,
    )
    setSelectedId(null)
  }

  /* ------------------------------------------------------------------ full-res export & share */

  const handleSaveSheet = async () => {
    if (items.length === 0) return
    setExporting(true)
    setError(null)
    try {
      const canvas = await exportSheetToPngCanvas(items, format, bgMode)
      const blob = await canvasToPngBlob(canvas)
      const fileName = `stikora-sheet-${sheetSpec.label.replace(":", "x")}.png`
      downloadBlob(blob, fileName)
      onToast("تم حفظ الشيت بجودة عالية — جاهز للإرسال للطباعة ✓")
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تصدير الشيت")
    } finally {
      setExporting(false)
    }
  }

  const handleShareSheet = async () => {
    if (items.length === 0) return
    setExporting(true)
    setError(null)
    try {
      const canvas = await exportSheetToPngCanvas(items, format, bgMode)
      const fileName = `stikora-sheet-${sheetSpec.label.replace(":", "x")}.png`
      if (shareSupported) {
        const blob = await canvasToPngBlob(canvas)
        const file = new File([blob], fileName, { type: "image/png" })
        const ok = await shareFiles([file], "شيت ستيكرات مخصص — STIKORA CUT")
        if (!ok) {
          downloadBlob(blob, fileName)
          onToast("تم حفظ الشيت بجودة عالية ✓")
        }
      } else if (copySupported) {
        await copyCanvasPngToClipboard(canvas)
        onToast("تم نسخ الشيت للحافظة ✓")
      } else {
        const blob = await canvasToPngBlob(canvas)
        downloadBlob(blob, fileName)
        onToast("تم حفظ الشيت بجودة عالية ✓")
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّرت مشاركة الشيت")
    } finally {
      setExporting(false)
    }
  }

  const handleSendToStore = async () => {
    if (items.length === 0 || sendingToStore) return
    setSendingToStore(true)
    setError(null)
    const fallbackError = "تعذّر إرسال الشيت حالياً — يمكنك حفظ الصورة وإرسالها يدوياً"
    try {
      const blob = await exportSheetPngWithinLimit(items, format, bgMode)
      const formData = new FormData()
      formData.append("file", blob, "stikora-cut-sheet.png")
      formData.append("ratio", format === "a4" ? "a4" : "3:4")

      const res = await fetch("https://stikora.cc/api/cut-handoff", {
        method: "POST",
        body: formData,
      })

      let data: { ok?: boolean; redirectUrl?: string; error?: string } | null = null
      try {
        data = (await res.json()) as { ok?: boolean; redirectUrl?: string; error?: string }
      } catch {
        data = null
      }

      if (res.ok && data?.ok && typeof data.redirectUrl === "string" && data.redirectUrl) {
        window.location.assign(data.redirectUrl)
        return
      }

      onToast(data?.error || fallbackError)
    } catch {
      onToast(fallbackError)
    } finally {
      setSendingToStore(false)
    }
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
    const dropped = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/"))
    if (dropped.length > 0) void ingestImageFiles(dropped)
  }

  return (
    <section className="panel">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPTED_TYPES}
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          if (files.length > 0) void ingestImageFiles(files)
          e.target.value = ""
        }}
      />

      {error && <div className="alert alert--error">{error}</div>}

      {/* Sheet Top Toolbar */}
      <div className="sheet-builder-bar">
        <div className="sheet-builder-bar__group">
          <div className="bg-switch" role="group" aria-label="مقاس الشيت">
            <button
              type="button"
              className={`bg-switch__btn${format === "a4" ? " is-active" : ""}`}
              onClick={() => onChangeFormat("a4")}
            >
              A4
            </button>
            <button
              type="button"
              className={`bg-switch__btn${format === "3x4" ? " is-active" : ""}`}
              onClick={() => onChangeFormat("3x4")}
            >
              3:4
            </button>
          </div>

          <div className="bg-switch" role="group" aria-label="خلفية الشيت">
            <button
              type="button"
              className={`bg-switch__btn${bgMode === "transparent" ? " is-active" : ""}`}
              onClick={() => setBgMode("transparent")}
            >
              شفاف (PNG)
            </button>
            <button
              type="button"
              className={`bg-switch__btn${bgMode === "white" ? " is-active" : ""}`}
              onClick={() => setBgMode("white")}
            >
              خلفية بيضاء
            </button>
          </div>
        </div>

        <div className="sheet-builder-bar__group">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={loadingFiles}
            onClick={() => fileInputRef.current?.click()}
          >
            <IconPlus width={16} height={16} />
            <span>{loadingFiles ? "جاري الإضافة..." : "إضافة صور"}</span>
          </button>

          {items.length > 0 && (
            <>
              <button
                type="button"
                className="tool-chip"
                onClick={handleAutoArrange}
                title="ترتيب تلقائي متناسق بدون تداخل"
              >
                <IconSparkles width={15} height={15} />
                <span>ترتيب تلقائي</span>
              </button>

              <button
                type="button"
                className="tool-chip"
                disabled={!canUndo}
                onClick={onUndo}
                title="تراجع (Ctrl+Z)"
              >
                <IconUndo width={15} height={15} />
                <span>تراجع</span>
              </button>

              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={handleClearAll}
                title="مسح جميع الستيكرات من الشيت"
              >
                <IconTrash width={15} height={15} />
                <span>مسح الكل</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Interactive Sheet Canvas Stage */}
      <div
        className={`sheet-stage-wrap${draggingOver ? " is-drag" : ""}`}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) setSelectedId(null)
        }}
      >
        <div
          className="sheet-frame-shell"
          style={{ "--sheet-aspect": sheetSpec.aspect } as CSSProperties}
        >
          <div className="sheet-frame-meta">
            <span className="sheet-format-badge" dir="ltr">
              {sheetSpec.label} • {sheetSpec.width}×{sheetSpec.height} px
            </span>
          </div>

          <div
            ref={sheetRef}
            className={`sheet-canvas sheet-canvas--${bgMode}`}
            style={{ aspectRatio: `${sheetSpec.width} / ${sheetSpec.height}` }}
            onPointerMove={onSheetPointerMove}
            onPointerUp={endPointerGesture}
            onPointerCancel={endPointerGesture}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) setSelectedId(null)
            }}
          >
          {/* Preview-only safe-margin guide (never exported) */}
          <div className="sheet-safe-guide" aria-hidden="true" />

          {items.length === 0 ? (
            <div className="sheet-empty">
              <div className="dropzone__icon sheet-empty__icon">
                <IconPlus width={28} height={28} />
              </div>
              <p className="sheet-empty__title">أضف ستيكراتك لبناء شيت مخصص</p>
              <p className="sheet-empty__sub">
                اسحب صورك هنا أو اختر عدة صور دفعة واحدة، ورتّبها بحرية على الشيت
              </p>
              <button
                type="button"
                className="btn btn--primary sheet-empty__cta"
                onClick={() => fileInputRef.current?.click()}
              >
                <IconPlus width={18} height={18} />
                <span>إضافة صور</span>
              </button>
              <div className="sheet-empty__links">
                <span>أو ابدأ من:</span>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => onNavigateTab("single")}
                >
                  تفريغ صورة
                </button>
                <span aria-hidden="true">•</span>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => onNavigateTab("sheet")}
                >
                  تقطيع شيت جاهز
                </button>
              </div>
            </div>
          ) : (
            items.map((item) => {
              const isSelected = item.id === selectedId
              const isWarned = warningIds.has(item.id)
              const isBusy = busyItemId === item.id
              const hPct = itemHeightNorm(item, sheetSpec.aspect) * 100

              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  aria-label={item.name}
                  className={`sheet-item${isSelected ? " is-selected" : ""}${isWarned ? " is-warned" : ""}${isBusy ? " is-busy" : ""}`}
                  style={{
                    left: `${item.cx * 100}%`,
                    top: `${item.cy * 100}%`,
                    width: `${item.w * 100}%`,
                    height: `${hPct}%`,
                    transform: `translate(-50%, -50%) rotate(${item.rotation}deg)`,
                  }}
                  onPointerDown={(e) => startMove(e, item)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      setSelectedId(item.id)
                    }
                  }}
                >
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    draggable={false}
                    className="sheet-item__img"
                  />

                  {isBusy && (
                    <div className="sheet-item__loader">
                      <span className="spinner" />
                    </div>
                  )}

                  {isSelected && (
                    <>
                      {/* Top Rotation Handle */}
                      <button
                        type="button"
                        className="sheet-handle sheet-handle--rotate"
                        aria-label="تدوير الستيكر"
                        title="اسحب للتدوير"
                        onPointerDown={(e) => startRotate(e, item)}
                      >
                        <IconRotate width={13} height={13} />
                      </button>

                      {rotatingAngle !== null && (
                        <span className="sheet-angle-badge" dir="ltr">
                          {rotatingAngle}°
                        </span>
                      )}

                      {/* Bottom-Left Proportional Corner Resize Handle */}
                      <button
                        type="button"
                        className="sheet-handle sheet-handle--resize"
                        aria-label="تغيير حجم الستيكر"
                        title="اسحب لتغيير الحجم"
                        onPointerDown={(e) => startResize(e, item)}
                      />
                    </>
                  )}
                </div>
              )
            })
          )}
          </div>
        </div>

        {warningIds.size > 0 && (
          <p className="sheet-warn-hint">
            بعض الستيكرات قريبة جداً من الحافة أو متداخلة — اضغط «ترتيب تلقائي» لتوزيعها بمسافات نظيفة.
          </p>
        )}
      </div>

      {/* Selected-Sticker Quick Action Bar */}
      {selectedItem && (
        <div className="selected-bar" role="toolbar" aria-label="خيارات الستيكر المحدد">
          <button
            type="button"
            className={`tool-chip${selectedItem.bgRemoved ? " is-active" : ""}`}
            disabled={busyItemId !== null}
            onClick={() => void handleToggleItemBg()}
          >
            <IconWand width={15} height={15} />
            <span>
              {busyItemId === selectedItem.id
                ? "جاري المعالجة..."
                : selectedItem.bgRemoved
                  ? "استعادة الخلفية"
                  : "تفريغ الخلفية"}
            </span>
          </button>

          <button
            type="button"
            className={`tool-chip${selectedItem.outlinePreset !== "none" ? " is-active" : ""}`}
            disabled={busyItemId !== null}
            onClick={() => void handleCycleOutline()}
            title="تبديل عرض الإطار الأبيض حول الستيكر"
          >
            <span>إطار أبيض: {OUTLINE_LABELS[selectedItem.outlinePreset]}</span>
          </button>

          <button
            type="button"
            className="tool-chip"
            onClick={() => void handleDuplicate()}
            title="تكرار الستيكر"
          >
            <IconCopy width={14} height={14} />
            <span>تكرار</span>
          </button>

          <button
            type="button"
            className="tool-chip"
            onClick={handleBringToFront}
            title="إحضار الستيكر للأمام"
          >
            <IconLayers width={14} height={14} />
            <span>للأمام</span>
          </button>

          <button
            type="button"
            className="tool-chip tool-chip--danger"
            onClick={handleDeleteSelected}
            title="حذف الستيكر"
          >
            <IconTrash width={14} height={14} />
            <span>حذف</span>
          </button>
        </div>
      )}

      {/* Bottom Export & STIKORA Order CTA Bar */}
      <div className="actions-row sheet-export-row">
        <button
          type="button"
          className="btn btn--primary btn--lg"
          disabled={exporting || items.length === 0}
          onClick={() => void handleSaveSheet()}
        >
          <IconDownload width={20} height={20} />
          <span>{exporting ? "جاري التصدير بدقة عالية..." : "حفظ الشيت PNG"}</span>
        </button>

        <button
          type="button"
          className="btn btn--secondary btn--lg-compact"
          disabled={exporting || items.length === 0}
          onClick={() => void handleShareSheet()}
        >
          {shareSupported ? <IconShare width={18} height={18} /> : <IconCopy width={18} height={18} />}
          <span>{shareSupported ? "مشاركة" : "نسخ الشيت"}</span>
        </button>

        {items.length > 0 ? (
          <button
            type="button"
            className="btn btn--order btn--lg-compact"
            disabled={sendingToStore || exporting}
            onClick={() => void handleSendToStore()}
          >
            {sendingToStore ? (
              <span className="spinner spinner--sm" aria-hidden="true" />
            ) : (
              <IconExternalLink width={17} height={17} />
            )}
            <span>
              {sendingToStore ? "جاري تجهيز وإرسال الشيت..." : "اطلب طباعة الشيت من STIKORA"}
            </span>
          </button>
        ) : (
          <a
            href="https://stikora.cc/?view=custom"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn--order btn--lg-compact"
          >
            <span>اطلب طباعة الشيت من STIKORA</span>
            <IconExternalLink width={17} height={17} />
          </a>
        )}
      </div>
    </section>
  )
}
