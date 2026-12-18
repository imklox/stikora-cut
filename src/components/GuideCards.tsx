import { IconGrid, IconLayout, IconScissors } from "./Icons"

export type GuideTabId = "builder" | "single" | "sheet"

export type GuideCardSpec = {
  id: GuideTabId
  title: string
  description: string
  ctaHint: string
}

export const GUIDE_CARDS: GuideCardSpec[] = [
  {
    id: "builder",
    title: "صمّم شيتك",
    description:
      "اجمع ستيكراتك المفضلة بصفحة A4 أو 3:4، رتّبها بحرية، وأرسلها للطباعة بضغطة زر.",
    ctaHint: "ابدأ تصميم الشيت",
  },
  {
    id: "single",
    title: "تفريغ صورة",
    description:
      "شيل الخلفية البيضاء بنعومة بدون هالة، أضف إطار ستيكر، وانقله مباشرة لشيتك.",
    ctaHint: "فرّغ صورة الآن",
  },
  {
    id: "sheet",
    title: "تقطيع عدة عناصر",
    description:
      "افصل كل ستيكر من الشيت الجاهز تلقائياً واختر اللي يعجبك لإضافته لشيتك.",
    ctaHint: "قطّع شيت جاهز",
  },
]

export function GuideCardIcon({ id, size = 15 }: { id: GuideTabId; size?: number }) {
  if (id === "builder") return <IconLayout width={size} height={size} />
  if (id === "single") return <IconScissors width={size} height={size} />
  return <IconGrid width={size} height={size} />
}

/**
 * Pure inline SVG + GPU-friendly CSS animated illustrations.
 * Accepts `idPrefix` so `<defs>` IDs never collide when rendered in both the
 * bottom guide section and the welcome onboarding modal simultaneously.
 */
export function GuideCardVisual({
  id,
  idPrefix,
}: {
  id: GuideTabId
  idPrefix: string
}) {
  if (id === "builder") {
    const gradId = `${idPrefix}-sheet-bg`
    return (
      <svg viewBox="0 0 220 124" className="guide-svg guide-svg--builder">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#171d29" />
            <stop offset="100%" stopColor="#10141e" />
          </linearGradient>
        </defs>
        {/* A4 Sheet Frame */}
        <rect
          x="64"
          y="10"
          width="92"
          height="104"
          rx="8"
          fill={`url(#${gradId})`}
          stroke="#334155"
          strokeWidth="1.5"
        />
        {/* Safe Margin Dashed Guide */}
        <rect
          x="70"
          y="16"
          width="80"
          height="92"
          rx="5"
          fill="none"
          stroke="#64748b"
          strokeOpacity="0.4"
          strokeDasharray="3 3"
          strokeWidth="1"
        />

        {/* 4 Stickers floating in & snapping neatly into rows */}
        <g className="g-stk g-stk--1">
          <rect
            x="78"
            y="26"
            width="28"
            height="28"
            rx="7"
            fill="#facc15"
            stroke="#ffffff"
            strokeWidth="2.2"
          />
          <path
            d="M92 33l2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z"
            fill="#0f131b"
          />
        </g>

        <g className="g-stk g-stk--2">
          <rect
            x="114"
            y="26"
            width="28"
            height="28"
            rx="7"
            fill="#38bdf8"
            stroke="#ffffff"
            strokeWidth="2.2"
          />
          <path d="M130 32l-6 9h5l-2 7 7-9h-5z" fill="#0f131b" />
        </g>

        <g className="g-stk g-stk--3">
          <rect
            x="78"
            y="64"
            width="28"
            height="28"
            rx="7"
            fill="#fb7185"
            stroke="#ffffff"
            strokeWidth="2.2"
          />
          <path
            d="M92 84s-6.5-4.1-6.5-8.2c0-2.2 1.7-3.8 3.7-3.8 1.3 0 2.3.7 2.8 1.7.5-1 1.5-1.7 2.8-1.7 2 0 3.7 1.6 3.7 3.8C98.5 79.9 92 84 92 84z"
            fill="#0f131b"
          />
        </g>

        <g className="g-stk g-stk--4">
          <rect
            x="114"
            y="64"
            width="28"
            height="28"
            rx="7"
            fill="#4ade80"
            stroke="#ffffff"
            strokeWidth="2.2"
          />
          <circle cx="124" cy="75" r="1.8" fill="#0f131b" />
          <circle cx="132" cy="75" r="1.8" fill="#0f131b" />
          <path
            d="M123.5 81c1.3 2.2 3.2 3 4.5 3s3.2-.8 4.5-3"
            fill="none"
            stroke="#0f131b"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>

        {/* Golden Ready-to-Print Badge */}
        <g className="g-print-badge">
          <circle cx="154" cy="98" r="13" fill="#facc15" stroke="#0f131b" strokeWidth="2.5" />
          <polyline
            points="148.5 98 152.5 102 160 94"
            fill="none"
            stroke="#0f131b"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </svg>
    )
  }

  if (id === "single") {
    const checkerId = `${idPrefix}-checker`
    const clipId = `${idPrefix}-before-clip`
    return (
      <svg viewBox="0 0 220 124" className="guide-svg guide-svg--cut">
        <defs>
          <pattern id={checkerId} width="12" height="12" patternUnits="userSpaceOnUse">
            <rect width="12" height="12" fill="#1b2230" />
            <rect width="6" height="6" fill="#263042" />
            <rect x="6" y="6" width="6" height="6" fill="#263042" />
          </pattern>
          <clipPath id={clipId}>
            <rect x="46" y="16" width="128" height="92" rx="10" />
          </clipPath>
        </defs>

        {/* Checkerboard (Revealed Transparent Layer) */}
        <rect
          x="46"
          y="16"
          width="128"
          height="92"
          rx="10"
          fill={`url(#${checkerId})`}
          stroke="#334155"
          strokeWidth="1.5"
        />

        {/* Sweeping White Square Background that gets wiped away */}
        <g clipPath={`url(#${clipId})`}>
          <rect
            className="g-white-wipe"
            x="46"
            y="16"
            width="128"
            height="92"
            fill="#f8fafc"
          />
        </g>

        {/* Sticker Silhouette + White Die-Cut Outline */}
        <g className="g-cut-outline">
          <path
            d="M110 30l7.5 15.5 17 2.4-12.3 12 2.9 16.9L110 68.8l-15.1 8 2.9-16.9-12.3-12 17-2.4z"
            fill="none"
            stroke="#ffffff"
            strokeWidth="9"
            strokeLinejoin="round"
          />
        </g>

        {/* Sticker Artwork */}
        <path
          d="M110 30l7.5 15.5 17 2.4-12.3 12 2.9 16.9L110 68.8l-15.1 8 2.9-16.9-12.3-12 17-2.4z"
          fill="#facc15"
          stroke="#0f131b"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
        <circle cx="104" cy="54" r="2.2" fill="#0f131b" />
        <circle cx="116" cy="54" r="2.2" fill="#0f131b" />
        <path
          d="M105.5 60.5c1.5 2 3.2 2.7 4.5 2.7s3-.7 4.5-2.7"
          fill="none"
          stroke="#0f131b"
          strokeWidth="2.1"
          strokeLinecap="round"
        />

        {/* Golden Scan Line */}
        <g className="g-scan-beam">
          <rect x="44" y="14" width="3" height="96" rx="1.5" fill="#facc15" />
          <rect x="36" y="16" width="12" height="92" fill="#facc15" fillOpacity="0.16" />
        </g>
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 220 124" className="guide-svg guide-svg--split">
      {/* Original Sheet Outline fading softly as items split */}
      <rect
        className="g-split-frame"
        x="62"
        y="18"
        width="96"
        height="88"
        rx="8"
        fill="#171d29"
        stroke="#334155"
        strokeDasharray="4 3"
        strokeWidth="1.5"
      />

      {/* 4 Individual PNG Sticker Pieces Splitting Apart */}
      <g className="g-piece g-piece--1">
        <rect
          x="70"
          y="26"
          width="34"
          height="32"
          rx="7"
          fill="#1e293b"
          stroke="#475569"
          strokeWidth="1.3"
        />
        <circle cx="87" cy="42" r="9" fill="#38bdf8" stroke="#ffffff" strokeWidth="2" />
      </g>

      <g className="g-piece g-piece--2">
        <rect
          x="116"
          y="26"
          width="34"
          height="32"
          rx="7"
          fill="#1e293b"
          stroke="#facc15"
          strokeWidth="1.5"
        />
        <polygon
          points="133,33 141,49 125,49"
          fill="#facc15"
          stroke="#ffffff"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        {/* Golden "+" send-to-sheet badge */}
        <g className="g-plus-pop">
          <circle cx="148" cy="28" r="8" fill="#facc15" stroke="#0f131b" strokeWidth="1.8" />
          <path
            d="M148 24.5v7M144.5 28h7"
            stroke="#0f131b"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
      </g>

      <g className="g-piece g-piece--3">
        <rect
          x="70"
          y="66"
          width="34"
          height="32"
          rx="7"
          fill="#1e293b"
          stroke="#475569"
          strokeWidth="1.3"
        />
        <rect
          x="79"
          y="74"
          width="16"
          height="16"
          rx="4"
          fill="#fb7185"
          stroke="#ffffff"
          strokeWidth="2"
        />
      </g>

      <g className="g-piece g-piece--4">
        <rect
          x="116"
          y="66"
          width="34"
          height="32"
          rx="7"
          fill="#1e293b"
          stroke="#475569"
          strokeWidth="1.3"
        />
        <circle cx="133" cy="82" r="8.5" fill="#4ade80" stroke="#ffffff" strokeWidth="2" />
      </g>
    </svg>
  )
}
