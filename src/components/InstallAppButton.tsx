import { useEffect, useRef, useState } from "react"
import { IconDownload, IconX } from "./Icons"

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>
}

function isRunningStandalone(): boolean {
  if (typeof window === "undefined") return false
  if (window.matchMedia("(display-mode: standalone)").matches) return true
  const nav = window.navigator as Navigator & { standalone?: boolean }
  return nav.standalone === true
}

function isIosSafari(): boolean {
  if (typeof navigator === "undefined") return false
  const ua = navigator.userAgent
  const isIosDevice =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)
  return isIosDevice && isSafari
}

export function InstallAppButton() {
  const [standalone, setStandalone] = useState(() => isRunningStandalone())
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [iosSupported] = useState(() => isIosSafari())
  const [iosPopoverOpen, setIosPopoverOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const mq = window.matchMedia("(display-mode: standalone)")
    const onDisplayChange = () => setStandalone(isRunningStandalone())
    mq.addEventListener?.("change", onDisplayChange)

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault()
      setDeferredPrompt(e as BeforeInstallPromptEvent)
    }

    const onAppInstalled = () => {
      setDeferredPrompt(null)
      setIosPopoverOpen(false)
      setStandalone(true)
    }

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt)
    window.addEventListener("appinstalled", onAppInstalled)

    return () => {
      mq.removeEventListener?.("change", onDisplayChange)
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt)
      window.removeEventListener("appinstalled", onAppInstalled)
    }
  }, [])

  // Close iOS popover on outside click or Escape
  useEffect(() => {
    if (!iosPopoverOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setIosPopoverOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIosPopoverOpen(false)
    }
    window.addEventListener("pointerdown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("pointerdown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [iosPopoverOpen])

  if (standalone) return null
  if (!deferredPrompt && !iosSupported) return null

  const handleClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt()
      try {
        const choice = await deferredPrompt.userChoice
        if (choice.outcome === "accepted") {
          setDeferredPrompt(null)
        }
      } catch {
        // Ignore user cancellation errors
      }
      return
    }
    if (iosSupported) {
      setIosPopoverOpen((v) => !v)
    }
  }

  return (
    <div ref={wrapRef} className="install-wrap">
      <button
        type="button"
        className="install-btn"
        aria-expanded={iosSupported ? iosPopoverOpen : undefined}
        onClick={() => void handleClick()}
      >
        <IconDownload width={15} height={15} />
        <span>تثبيت التطبيق</span>
      </button>

      {iosPopoverOpen && (
        <div className="ios-popover" role="dialog" aria-label="طريقة تثبيت التطبيق على آيفون">
          <div className="ios-popover__head">
            <strong>تثبيت STIKORA CUT</strong>
            <button
              type="button"
              className="ios-popover__close"
              aria-label="إغلاق"
              onClick={() => setIosPopoverOpen(false)}
            >
              <IconX width={14} height={14} />
            </button>
          </div>
          <p className="ios-popover__steps">
            1. اضغط زر المشاركة أسفل الشاشة ← 2. اختر &quot;إضافة إلى الشاشة الرئيسية&quot;
          </p>
        </div>
      )}
    </div>
  )
}
