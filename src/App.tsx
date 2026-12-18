import { useCallback, useEffect, useRef, useState } from "react"
import { IconGrid, IconHelp, IconLayout, IconScissors, IconShield } from "./components/Icons"
import { InstallAppButton } from "./components/InstallAppButton"
import { SheetBuilderTab } from "./components/SheetBuilderTab"
import { SheetSplitTab } from "./components/SheetSplitTab"
import { SingleCutTab } from "./components/SingleCutTab"
import { TabGuideSection } from "./components/TabGuideSection"
import { hasSeenOnboarding, WelcomeOnboardingModal } from "./components/WelcomeOnboardingModal"
import {
  SHEET_FORMATS,
  adaptSheetItemsToFormat,
  autoArrangeSheetItems,
  createSheetItemFromCanvas,
  type SheetFormatId,
  type SheetItem,
} from "./engine/sheet-builder"

type TabId = "builder" | "single" | "sheet"

const MAX_UNDO_STEPS = 25

export function App() {
  const [tab, setTab] = useState<TabId>("builder")
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => !hasSeenOnboarding())
  const [toast, setToast] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  // Shared Custom Sheet Builder state
  const [sheetItems, setSheetItems] = useState<SheetItem[]>([])
  const [sheetFormat, setSheetFormat] = useState<SheetFormatId>("a4")
  const [undoStack, setUndoStack] = useState<SheetItem[][]>([])
  const sheetItemsRef = useRef<SheetItem[]>([])
  const trackedUrlsRef = useRef<Set<string>>(new Set())

  const trackItemUrls = useCallback((list: SheetItem[]) => {
    for (const item of list) {
      if (item.previewUrl) trackedUrlsRef.current.add(item.previewUrl)
    }
  }, [])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null)
    }, 2600)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
      for (const u of trackedUrlsRef.current) {
        URL.revokeObjectURL(u)
      }
      trackedUrlsRef.current.clear()
    }
  }, [])

  const commitSheetItems = useCallback(
    (next: SheetItem[], pushHistory = true) => {
      trackItemUrls(next)
      if (pushHistory) {
        const prev = sheetItemsRef.current
        setUndoStack((stack) => [...stack.slice(-(MAX_UNDO_STEPS - 1)), prev])
      }
      sheetItemsRef.current = next
      setSheetItems(next)
    },
    [trackItemUrls],
  )

  const handleChangeFormat = useCallback(
    (nextFormat: SheetFormatId) => {
      if (nextFormat === sheetFormat) return
      const current = sheetItemsRef.current
      if (current.length > 0) {
        const adapted = adaptSheetItemsToFormat(current, sheetFormat, nextFormat)
        commitSheetItems(adapted, false)
      }
      setSheetFormat(nextFormat)
    },
    [sheetFormat, commitSheetItems],
  )

  const handleUndoSheet = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack
      const prev = stack[stack.length - 1]
      sheetItemsRef.current = prev
      setSheetItems(prev)
      return stack.slice(0, -1)
    })
  }, [])

  const handleAddToSheet = useCallback(
    async (canvas: HTMLCanvasElement, name: string) => {
      const existing = sheetItemsRef.current
      const item = await createSheetItemFromCanvas(canvas, name, existing.length)
      const combined = [...existing, item]
      const next =
        existing.length === 0
          ? autoArrangeSheetItems(combined, SHEET_FORMATS[sheetFormat].aspect)
          : combined
      commitSheetItems(next, true)
      showToast("تمت الإضافة إلى شيتك ✓")
    },
    [sheetFormat, commitSheetItems, showToast],
  )

  const handleAddManyToSheet = useCallback(
    async (entries: { canvas: HTMLCanvasElement; name: string }[]) => {
      if (entries.length === 0) return
      const existing = sheetItemsRef.current
      const created: SheetItem[] = []
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        created.push(
          await createSheetItemFromCanvas(entry.canvas, entry.name, existing.length + i),
        )
      }
      const arranged = autoArrangeSheetItems(
        [...existing, ...created],
        SHEET_FORMATS[sheetFormat].aspect,
      )
      commitSheetItems(arranged, true)
      showToast(
        created.length === 1
          ? "تمت الإضافة إلى شيتك ✓"
          : `تمت إضافة ${created.length} عناصر إلى شيتك ✓`,
      )
    },
    [sheetFormat, commitSheetItems, showToast],
  )

  return (
    <div className="app-shell" dir="rtl">
      <header className="topbar">
        <div className="topbar__head">
          <div className="brand">
            <div className="brand__mark" aria-hidden="true">
              <IconScissors width={20} height={20} />
            </div>
            <div className="brand__text">
              <h1 className="brand__name">
                STIKORA <span className="brand__accent">CUT</span>
              </h1>
              <p className="brand__tag">صمّم شيت ستيكراتك وفرّغ الصور بدقة عالية</p>
            </div>
          </div>

          <div className="topbar__actions">
            <button
              type="button"
              className="help-btn"
              aria-label="دليل سريع"
              title="دليل سريع"
              onClick={() => setShowOnboarding(true)}
            >
              <IconHelp width={18} height={18} />
            </button>
            <InstallAppButton />
          </div>
        </div>

        <nav className="tabs" role="tablist" aria-label="وضع الأداة">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "builder"}
            className={`tab${tab === "builder" ? " is-active" : ""}`}
            onClick={() => setTab("builder")}
          >
            <IconLayout width={18} height={18} />
            <span>صمّم شيتك</span>
            {sheetItems.length > 0 && (
              <span className="tab__badge" dir="ltr">
                {sheetItems.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === "single"}
            className={`tab${tab === "single" ? " is-active" : ""}`}
            onClick={() => setTab("single")}
          >
            <IconScissors width={18} height={18} />
            <span>تفريغ صورة</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === "sheet"}
            className={`tab${tab === "sheet" ? " is-active" : ""}`}
            onClick={() => setTab("sheet")}
          >
            <IconGrid width={18} height={18} />
            <span>تقطيع عدة عناصر</span>
          </button>
        </nav>
      </header>

      <main className="main-content">
        <div className={tab === "builder" ? "" : "is-hidden"}>
          <SheetBuilderTab
            active={tab === "builder"}
            items={sheetItems}
            format={sheetFormat}
            onChangeFormat={handleChangeFormat}
            onCommitItems={commitSheetItems}
            canUndo={undoStack.length > 0}
            onUndo={handleUndoSheet}
            onNavigateTab={(target) => setTab(target)}
            onToast={showToast}
          />
        </div>

        <div className={tab === "single" ? "" : "is-hidden"}>
          <SingleCutTab
            active={tab === "single"}
            onToast={showToast}
            onAddToSheet={handleAddToSheet}
          />
        </div>

        <div className={tab === "sheet" ? "" : "is-hidden"}>
          <SheetSplitTab
            active={tab === "sheet"}
            onToast={showToast}
            onAddToSheet={handleAddToSheet}
            onAddManyToSheet={handleAddManyToSheet}
          />
        </div>
      </main>

      <TabGuideSection activeTab={tab} onSelectTab={setTab} />

      <footer className="footer">
        <div className="footer__privacy">
          <IconShield width={15} height={15} />
          <span>المعالجة تتم على جهازك مباشرة — صورك لا تُرفع لأي سيرفر</span>
        </div>
        <div className="footer__brand">
          <span>أداة مجانية من</span>{" "}
          <a
            href="https://stikora.cc"
            target="_blank"
            rel="noopener noreferrer"
            className="footer__link"
          >
            STIKORA
          </a>
        </div>
      </footer>

      {showOnboarding && (
        <WelcomeOnboardingModal
          onDismiss={() => setShowOnboarding(false)}
          onSelectTab={(target) => setTab(target)}
        />
      )}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  )
}

export default App
