import clsx from 'clsx'
import { useEffect, useRef, useState, type TouchEvent } from 'react'
import { createPortal } from 'react-dom'
import { registerBackHandler } from '../../app/android.js'
import { useTranslate } from '../../i18n/index.js'
import { formatSize, isAcceptedExt, resolveMimeType } from '../../services/attachments.js'
import { triggerHaptic } from '../../services/haptics.js'
import { setCompressUploadedImages, useSettings } from '../../services/settings.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './AttachmentSheet.module.css'

const COMPRESS_MIN_BYTES = 600 * 1024
const COMPRESS_MAX_EDGE = 2048
const COMPRESS_JPEG_QUALITY = 0.86
const COMPRESSIBLE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'])

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

const ensureImageFilename = (rawName: string | undefined, mimeType: string): string => {
  const trimmed = rawName?.trim()
  if (trimmed && isAcceptedExt(trimmed)) {
    return trimmed
  }
  const ext = EXT_BY_MIME[mimeType.toLowerCase()] ?? 'png'
  const base = trimmed ? trimmed.replace(/\.[^.]+$/, '') : `clipboard-${Date.now()}`
  return `${base}.${ext}`
}

const replaceExtWithJpg = (name: string): string => {
  const dot = name.lastIndexOf('.')
  if (dot > 0) {
    return `${name.slice(0, dot)}.jpg`
  }
  return `${name}.jpg`
}

const loadImageElement = (file: Blob): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Failed to decode image'))
    }
    img.src = url
  })

const canvasToJpegBlob = (canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality)
  })

/**
 * 当用户开启「高清压缩（省流量）」时，对 > 600KB 的静态 JPG/PNG/WebP 图片在入队上传前
 * 用离线 canvas 等比缩放到长边 <= 2048px（JPEG 质量 0.86），跳过 GIF 与已够小的图片。
 */
export const compressImageIfNeeded = async (file: File): Promise<File> => {
  if (!useSettings.getState().compressUploadedImages) {
    return file
  }
  if (file.size <= COMPRESS_MIN_BYTES) {
    return file
  }
  const mime = resolveMimeType(file).toLowerCase()
  if (!COMPRESSIBLE_MIMES.has(mime)) {
    return file
  }
  if (typeof document === 'undefined') {
    return file
  }

  let bitmap: ImageBitmap | null = null
  try {
    let source: CanvasImageSource
    let width: number
    let height: number
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file)
      source = bitmap
      width = bitmap.width
      height = bitmap.height
    } else {
      const img = await loadImageElement(file)
      source = img
      width = img.naturalWidth
      height = img.naturalHeight
    }

    if (width <= 0 || height <= 0) {
      return file
    }

    const longest = Math.max(width, height)
    const scale = longest > COMPRESS_MAX_EDGE ? COMPRESS_MAX_EDGE / longest : 1
    const targetW = Math.max(1, Math.round(width * scale))
    const targetH = Math.max(1, Math.round(height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      canvas.width = 0
      canvas.height = 0
      return file
    }

    // PNG / WebP 转 JPEG 前铺白底，避免透明区域变黑
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, targetW, targetH)
    ctx.drawImage(source, 0, 0, targetW, targetH)

    const blob = await canvasToJpegBlob(canvas, COMPRESS_JPEG_QUALITY)
    canvas.width = 0
    canvas.height = 0

    if (!blob || blob.size === 0 || blob.size >= file.size) {
      return file
    }
    return new File([blob], replaceExtWithJpg(file.name), {
      type: 'image/jpeg',
      lastModified: file.lastModified,
    })
  } catch {
    return file
  } finally {
    bitmap?.close()
  }
}

type ClipboardImagePayload = {
  name?: unknown
  mimeType?: unknown
  base64?: unknown
}

const decodeAndroidClipboardImage = (): File | null => {
  const raw = window.AndroidBridge?.getClipboardImage?.()
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as ClipboardImagePayload
    if (typeof parsed.base64 !== 'string' || !parsed.base64.trim()) {
      return null
    }
    const base64 = parsed.base64.replace(/^data:[^;]+;base64,/, '').trim()
    const mimeType =
      typeof parsed.mimeType === 'string' && parsed.mimeType.startsWith('image/')
        ? parsed.mimeType
        : 'image/png'
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    if (bytes.byteLength === 0) {
      return null
    }
    const name = ensureImageFilename(
      typeof parsed.name === 'string' ? parsed.name : undefined,
      mimeType
    )
    return new File([bytes], name, { type: mimeType, lastModified: Date.now() })
  } catch {
    return null
  }
}

const readDesktopClipboardImage = async (): Promise<File | null> => {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.read) {
    return null
  }
  try {
    // 仅在剪贴板读取权限已授予时静默检测，避免打开面板就弹出系统权限提示
    if (!navigator.permissions?.query) {
      return null
    }
    const status = await navigator.permissions.query({
      name: 'clipboard-read' as PermissionName,
    })
    if (status.state !== 'granted') {
      return null
    }
    const items = await navigator.clipboard.read()
    for (const item of items) {
      const imageType = item.types.find((type) => type.startsWith('image/'))
      if (!imageType) {
        continue
      }
      const blob = await item.getType(imageType)
      if (blob.size > 0) {
        const name = ensureImageFilename(undefined, imageType)
        return new File([blob], name, { type: imageType, lastModified: Date.now() })
      }
    }
  } catch {
    // 浏览器不支持或权限被拒时静默跳过
  }
  return null
}

const GalleryIcon = () => (
  <svg
    width={24}
    height={24}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="m21 16-4.8-4.8a1.5 1.5 0 0 0-2.1 0L7 18.3" />
  </svg>
)

const CameraIcon = () => (
  <svg
    width={24}
    height={24}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M14.5 4h-5L7.8 6.5H5a2 2 0 0 0-2 2V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5a2 2 0 0 0-2-2h-2.8L14.5 4Z" />
    <circle cx="12" cy="13" r="3.5" />
  </svg>
)

const DocumentIcon = () => (
  <svg
    width={24}
    height={24}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5" />
    <path d="M9 13h6" />
    <path d="M9 17h4" />
  </svg>
)

const DISMISS_DRAG_PX = 64

type ClipboardCandidate = {
  file: File
  previewUrl: string
}

/** 快捷附件底部抽屉：相册照片 / 拍照识图 / 文档与文件 + 剪贴板图片胶囊 + 压缩/原图切换 */
export const AttachmentSheet = ({
  open,
  onClose,
  onPickGallery,
  onPickCamera,
  onPickFile,
  onAddClipboardFile,
}: {
  open: boolean
  onClose: () => void
  onPickGallery: () => void
  onPickCamera: () => void
  onPickFile: () => void
  onAddClipboardFile: (file: File) => void
}) => {
  const t = useTranslate()
  const compress = useSettings((s) => s.compressUploadedImages)
  const [clipboardImage, setClipboardImage] = useState<ClipboardCandidate | null>(null)
  const [dragY, setDragY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const dragStartRef = useRef<{ y: number; time: number } | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) {
      setDragY(0)
      setDragging(false)
      return
    }
    const unregisterBack = registerBackHandler(() => {
      onCloseRef.current()
      return true
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      unregisterBack()
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setClipboardImage((prev) => {
        if (prev) {
          URL.revokeObjectURL(prev.previewUrl)
        }
        return null
      })
      return
    }
    let cancelled = false
    let previewUrl: string | null = null

    const loadClipboard = async () => {
      const file = window.AndroidBridge?.getClipboardImage
        ? decodeAndroidClipboardImage()
        : await readDesktopClipboardImage()
      if (cancelled || !file) {
        return
      }
      previewUrl = URL.createObjectURL(file)
      setClipboardImage({ file, previewUrl })
    }

    void loadClipboard()
    return () => {
      cancelled = true
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl)
      }
    }
  }, [open])

  if (!open) {
    return null
  }

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) {
      return
    }
    dragStartRef.current = { y: event.touches[0].clientY, time: performance.now() }
    setDragging(true)
  }

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const start = dragStartRef.current
    if (!start || event.touches.length !== 1) {
      return
    }
    const dy = event.touches[0].clientY - start.y
    if (dy > 8) {
      setDragY(dy - 8)
    } else {
      setDragY(0)
    }
  }

  const handleTouchEnd = () => {
    const start = dragStartRef.current
    dragStartRef.current = null
    setDragging(false)
    if (!start) {
      setDragY(0)
      return
    }
    const elapsed = Math.max(1, performance.now() - start.time)
    const velocity = dragY / elapsed
    if (dragY > DISMISS_DRAG_PX || (dragY > 24 && velocity > 0.35)) {
      setDragY(0)
      onClose()
      return
    }
    setDragY(0)
  }

  return createPortal(
    <div
      className={styles.overlay}
      data-no-sider-swipe=""
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        className={clsx(styles.sheet, dragging && styles.dragging)}
        role="dialog"
        aria-modal="true"
        aria-label={t('attachSheetTitle')}
        data-no-sider-swipe=""
        style={dragY > 0 ? { transform: `translate3d(0, ${dragY}px, 0)` } : undefined}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        <div className={styles.handleRow} aria-hidden="true">
          <span className={styles.handle} />
        </div>

        <div className={styles.header}>
          <span className={styles.title}>{t('attachSheetTitle')}</span>
          <button
            type="button"
            className={styles.closeButton}
            aria-label={t('close')}
            onClick={onClose}
          >
            <IconCloseOutline16 />
          </button>
        </div>

        {clipboardImage ? (
          <button
            type="button"
            className={styles.clipboardPill}
            onClick={() => {
              triggerHaptic('light')
              onAddClipboardFile(clipboardImage.file)
              onClose()
            }}
          >
            <img
              src={clipboardImage.previewUrl}
              alt={clipboardImage.file.name}
              className={styles.clipboardThumb}
            />
            <span className={styles.clipboardText}>
              <span className={styles.clipboardLabel}>{t('attachClipboard')}</span>
              <span className={styles.clipboardMeta}>{formatSize(clipboardImage.file.size)}</span>
            </span>
            <span className={styles.clipboardPlus} aria-hidden="true">
              +
            </span>
          </button>
        ) : null}

        <div className={styles.grid}>
          <button
            type="button"
            className={styles.card}
            onClick={() => {
              triggerHaptic('light')
              onPickGallery()
            }}
          >
            <span className={clsx(styles.iconBadge, styles.galleryBadge)}>
              <GalleryIcon />
            </span>
            <span className={styles.cardTitle}>{t('attachGallery')}</span>
            <span className={styles.cardDesc}>{t('attachGalleryDesc')}</span>
          </button>

          <button
            type="button"
            className={styles.card}
            onClick={() => {
              triggerHaptic('light')
              onPickCamera()
            }}
          >
            <span className={clsx(styles.iconBadge, styles.cameraBadge)}>
              <CameraIcon />
            </span>
            <span className={styles.cardTitle}>{t('attachCamera')}</span>
            <span className={styles.cardDesc}>{t('attachCameraDesc')}</span>
          </button>

          <button
            type="button"
            className={styles.card}
            onClick={() => {
              triggerHaptic('light')
              onPickFile()
            }}
          >
            <span className={clsx(styles.iconBadge, styles.fileBadge)}>
              <DocumentIcon />
            </span>
            <span className={styles.cardTitle}>{t('attachFile')}</span>
            <span className={styles.cardDesc}>{t('attachFileDesc')}</span>
          </button>
        </div>

        <div className={styles.qualityRow} role="radiogroup" aria-label={t('attachCompress')}>
          <button
            type="button"
            role="radio"
            aria-checked={compress}
            className={clsx(styles.qualityOption, compress && styles.qualityOptionActive)}
            onClick={() => {
              if (!compress) {
                triggerHaptic('light')
                setCompressUploadedImages(true)
              }
            }}
          >
            {t('attachCompress')}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!compress}
            className={clsx(styles.qualityOption, !compress && styles.qualityOptionActive)}
            onClick={() => {
              if (compress) {
                triggerHaptic('light')
                setCompressUploadedImages(false)
              }
            }}
          >
            {t('attachOriginal')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
