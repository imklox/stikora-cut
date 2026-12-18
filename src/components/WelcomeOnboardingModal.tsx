import { useEffect, useRef, useState, type TouchEvent } from "react"
import { GUIDE_CARDS, GuideCardIcon, GuideCardVisual, type GuideTabId } from "./GuideCards"
import { IconScissors, IconX } from "./Icons"

export const ONBOARDING_STORAGE_KEY = "stikora_cut_onboarding_v1"

export function hasSeenOnboarding(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

export function markOnboardingSeen(): void {
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1")
  } catch {
    // Ignore private-browsing / quota errors
  }
}

type WelcomeOnboardingModalProps = {
  onDismiss: () => void
  onSelectTab: (tab: GuideTabId) => void
}

export function WelcomeOnboardingModal({
  onDismiss,
  onSelectTab,
}: WelcomeOnboardingModalProps) {
  const [slideIdx, setSlideIdx] = useState(0)
  const touchStartXRef = useRef<number | null>(null)

  // Lock body scroll & close on Escape
  useEffect(() => {
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        markOnboardingSeen()
        onDismiss()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [onDismiss])

  const dismiss = () => {
    markOnboardingSeen()
    onDismiss()
  }

  const pickTab = (tab: GuideTabId) => {
    markOnboardingSeen()
    onSelectTab(tab)
    onDismiss()
  }

  const handleTouchStart = (e: TouchEvent) => {
    touchStartXRef.current = e.touches[0]?.clientX ?? null
  }

  const handleTouchEnd = (e: TouchEvent) => {
    const startX = touchStartXRef.current
    touchStartXRef.current = null
    if (startX === null) return
    const endX = e.changedTouches[0]?.clientX ?? startX
    const delta = endX - startX
    if (Math.abs(delta) < 36) return
    // In RTL, swiping right-to-left (negative delta) moves back, left-to-right moves forward
    // Support intuitive natural swipe: swipe left/right steps cleanly within [0, 2]
    if (delta > 0) {
      setSlideIdx((i) => Math.min(GUIDE_CARDS.length - 1, i + 1))
    } else {
      setSlideIdx((i) => Math.max(0, i - 1))
    }
  }

  const activeSlide = GUIDE_CARDS[slideIdx]
  const isLastSlide = slideIdx === GUIDE_CARDS.length - 1

  return (
    <div
      className="onboard-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboard-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div className="onboard-modal" dir="rtl">
        <button
          type="button"
          className="onboard-close"
          aria-label="إغلاق"
          onClick={dismiss}
        >
          <IconX width={18} height={18} />
        </button>

        {/* Compact Header */}
        <div className="onboard-head">
          <div className="onboard-badge" aria-hidden="true">
            <IconScissors width={22} height={22} />
          </div>
          <h2 id="onboard-title" className="onboard-title">
            أهلاً بك في <span className="onboard-title__brand" dir="ltr">STIKORA CUT</span>
          </h2>
          <p className="onboard-sub">
            صمّم شيت ستيكراتك أو فرّغ صورك بثواني — اختر من وين تبدأ:
          </p>
        </div>

        {/* Desktop: 3 Side-by-Side Animated Cards */}
        <div className="onboard-grid">
          {GUIDE_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              className={`guide-card onboard-card${card.id === "builder" ? " is-active" : ""}`}
              onClick={() => pickTab(card.id)}
            >
              <div className="guide-card__visual" aria-hidden="true">
                <GuideCardVisual id={card.id} idPrefix={`modal-d-${card.id}`} />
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

        {/* Mobile: Smooth 3-Slide Touch Switcher */}
        <div
          className="onboard-mobile"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <button
            type="button"
            className="guide-card onboard-card is-active"
            onClick={() => pickTab(activeSlide.id)}
          >
            <div className="guide-card__visual" aria-hidden="true">
              <GuideCardVisual id={activeSlide.id} idPrefix={`modal-m-${activeSlide.id}`} />
            </div>

            <div className="guide-card__body">
              <div className="guide-card__head">
                <span className="guide-card__icon">
                  <GuideCardIcon id={activeSlide.id} size={15} />
                </span>
                <h3 className="guide-card__title">{activeSlide.title}</h3>
              </div>
              <p className="guide-card__desc">{activeSlide.description}</p>
            </div>
          </button>

          <div className="onboard-dots" role="tablist" aria-label="شرائح الدليل السريع">
            {GUIDE_CARDS.map((card, i) => (
              <button
                key={card.id}
                type="button"
                role="tab"
                aria-selected={i === slideIdx}
                aria-label={card.title}
                className={`onboard-dot${i === slideIdx ? " is-active" : ""}`}
                onClick={() => setSlideIdx(i)}
              />
            ))}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="onboard-foot">
          {/* Desktop primary CTA */}
          <button
            type="button"
            className="btn btn--primary onboard-cta-desktop"
            onClick={() => pickTab("builder")}
          >
            ابدأ بتصميم شيتك
          </button>

          {/* Mobile step / start CTA */}
          <button
            type="button"
            className="btn btn--primary onboard-cta-mobile"
            onClick={() => {
              if (isLastSlide) {
                pickTab("builder")
              } else {
                setSlideIdx((i) => Math.min(GUIDE_CARDS.length - 1, i + 1))
              }
            }}
          >
            {isLastSlide ? "ابدأ بتصميم شيتك" : "التالي"}
          </button>

          <button type="button" className="onboard-skip" onClick={dismiss}>
            تخطي
          </button>
        </div>
      </div>
    </div>
  )
}
