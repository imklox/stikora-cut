import { useRef, useState, type DragEvent } from "react"
import { ACCEPTED_TYPES, imageFromDataTransfer } from "../engine/image-io"
import { IconUpload } from "./Icons"

type DropZoneProps = {
  title: string
  subtitle: string
  onFile: (file: File) => void
  loading?: boolean
}

export function DropZone({ title, subtitle, onFile, loading }: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault()
    if (!dragging) setDragging(true)
  }

  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
  }

  const handleDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = imageFromDataTransfer(e.dataTransfer)
    if (file) onFile(file)
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          inputRef.current?.click()
        }
      }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`dropzone${dragging ? " dropzone--active" : ""}${loading ? " dropzone--loading" : ""}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_TYPES}
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onFile(f)
          e.target.value = ""
        }}
      />
      <div className="dropzone__icon">
        <IconUpload width={28} height={28} />
      </div>
      <p className="dropzone__title">{title}</p>
      <p className="dropzone__sub">{subtitle}</p>
      <span className="btn btn--primary dropzone__cta">اختر صورة من الجهاز</span>
      <p className="dropzone__hint">
        أو اسحب الصورة هنا — أو الصقها مباشرة بـ{" "}
        <kbd className="kbd" dir="ltr">
          Ctrl+V
        </kbd>
      </p>
    </div>
  )
}
