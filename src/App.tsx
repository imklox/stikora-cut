import { useCallback, useEffect, useRef, useState } from "react"
import { IconGrid, IconScissors, IconShield } from "./components/Icons"
import { InstallAppButton } from "./components/InstallAppButton"
import { SheetSplitTab } from "./components/SheetSplitTab"
import { SingleCutTab } from "./components/SingleCutTab"

type TabId = "single" | "sheet"

export function App() {
  const [tab, setTab] = useState<TabId>("single")
  const [toast, setToast] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null)
    }, 2300)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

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
              <p className="brand__tag">تفريغ الصور وتقطيع الستيكرات بدقة عالية</p>
            </div>
          </div>

          <InstallAppButton />
        </div>

        <nav className="tabs" role="tablist" aria-label="وضع الأداة">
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
        <div className={tab === "single" ? "" : "is-hidden"}>
          <SingleCutTab active={tab === "single"} onToast={showToast} />
        </div>
        <div className={tab === "sheet" ? "" : "is-hidden"}>
          <SheetSplitTab active={tab === "sheet"} onToast={showToast} />
        </div>
      </main>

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

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  )
}

export default App
