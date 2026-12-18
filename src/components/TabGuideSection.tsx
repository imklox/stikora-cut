import { useEffect, useState } from "react"
import { GUIDE_CARDS, GuideCardIcon, GuideCardVisual, type GuideTabId } from "./GuideCards"

export type { GuideTabId }

const STORAGE_KEY = "stikora-cut:guide-collapsed"

type TabGuideSectionProps = {
  activeTab: GuideTabId
  onSelectTab: (tab: GuideTabId) => void
}

function readInitialCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

export function TabGuideSection({ activeTab, onSelectTab }: TabGuideSectionProps) {
  const [collapsed, setCollapsed] = useState<boolean>(readInitialCollapsed)

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0")
    } catch {
      // Ignore storage quota / private mode restrictions
    }
  }, [collapsed])

  const handleCardClick = (tab: GuideTabId) => {
    onSelectTab(tab)
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  return (
    <section className="guide-section" aria-label="دليل استخدام الأداة">
      <div className="guide-section__head">
        {!collapsed && (
          <div className="guide-section__title-wrap">
            <span className="guide-section__dot" aria-hidden="true" />
            <h2 className="guide-section__title">كيف تستخدم الأداة؟</h2>
          </div>
        )}

        <button
          type="button"
          className="guide-toggle-btn"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          <span>{collapsed ? "كيف تستخدم الأداة؟" : "إخفاء الدليل"}</span>
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`guide-toggle-btn__chev${collapsed ? " is-collapsed" : ""}`}
            aria-hidden="true"
          >
            <polyline points="18 15 12 9 6 15" />
          </svg>
        </button>
      </div>

      {!collapsed && (
        <div className="guide-grid">
          {GUIDE_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              className={`guide-card${activeTab === card.id ? " is-active" : ""}`}
              onClick={() => handleCardClick(card.id)}
            >
              <div className="guide-card__visual" aria-hidden="true">
                <GuideCardVisual id={card.id} idPrefix="sec" />
              </div>

              <div className="guide-card__body">
                <div className="guide-card__head">
                  <span className="guide-card__icon">
                    <GuideCardIcon id={card.id} size={15} />
                  </span>
                  <h3 className="guide-card__title">{card.title}</h3>
                </div>
                <p className="guide-card__desc">{card.description}</p>
              </div>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
