import clsx from 'clsx'
import Prism from 'prismjs'
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { registerBackHandler } from '../../app/android.js'
import { isTranslationKey, useTranslate, type TranslationParams } from '../../i18n/index.js'
import { formatSize, getExtension, getFileExt } from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { triggerHaptic } from '../../services/haptics.js'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import {
  closeNativePdf,
  initNativePdfPreview,
  openDocumentExternally,
  renderNativePdfPage,
  saveFileSmart,
  saveImageToGallery,
} from '../../services/nativeFiles.js'
import { useSettings } from '../../services/settings.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import {
  IconCheckOutline16,
  IconChevronRightOutline14,
  IconCloseOutline16,
  IconCopyOutline16,
  IconDownloadOutline16,
  IconPhotoErrorFill20,
  IconWarningOutline16,
} from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { FileIcon } from './FileIcon.js'
import styles from './MediaViewer.module.css'

export type MediaViewerTarget = {
  file: FileAttachment
  siblings?: FileAttachment[]
  blobOverride?: Blob
  /** 尚未写入 IndexedDB 的多文件本地原件映射（草稿/项目编辑多图左右滑动） */
  blobMap?: Record<string, Blob>
}

type MediaViewerState = {
  open: boolean
  file: FileAttachment | null
  gallery: FileAttachment[]
  index: number
  blobOverride: Blob | null
  blobOverrideFileId: string | null
  blobMap: Record<string, Blob> | null
}

const initialState: MediaViewerState = {
  open: false,
  file: null,
  gallery: [],
  index: 0,
  blobOverride: null,
  blobOverrideFileId: null,
  blobMap: null,
}

const useMediaViewerStore = create<MediaViewerState>(() => initialState)

const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'avif',
  'apng',
  'ico',
  'tif',
  'tiff',
  'jfif',
])

const TEXT_CODE_EXTS = new Set([
  'txt',
  'md',
  'markdown',
  'mkd',
  'json',
  'json5',
  'jsonl',
  'csv',
  'tsv',
  'js',
  'mjs',
  'cjs',
  'ts',
  'mts',
  'cts',
  'tsx',
  'jsx',
  'py',
  'pyw',
  'java',
  'kt',
  'kts',
  'go',
  'rs',
  'c',
  'cpp',
  'cc',
  'cxx',
  'h',
  'hpp',
  'hxx',
  'cs',
  'php',
  'rb',
  'swift',
  'dart',
  'scala',
  'lua',
  'r',
  'pl',
  'sh',
  'bash',
  'zsh',
  'bat',
  'cmd',
  'ps1',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'xhtml',
  'xml',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'properties',
  'sql',
  'graphql',
  'gql',
  'proto',
  'dockerfile',
  'makefile',
  'mk',
  'diff',
  'patch',
  'tex',
  'latex',
  'log',
  'rst',
  'adoc',
  'vue',
  'svelte',
  'gradle',
  'cmake',
  'nginx',
  'hs',
  'ex',
  'exs',
  'erl',
  'clj',
  'lock',
  'srt',
  'vtt',
])

const EXT_TO_HIGHLIGHT_INPUT: Record<string, string> = {
  mjs: 'js',
  cjs: 'js',
  mts: 'ts',
  cts: 'ts',
  htm: 'html',
  xhtml: 'html',
  cxx: 'cpp',
  hpp: 'cpp',
  hxx: 'cpp',
  h: 'c',
  kts: 'kt',
  pyw: 'py',
  markdown: 'md',
  mkd: 'md',
  json5: 'json',
  jsonl: 'json',
  ps1: 'powershell',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  env: 'ini',
  gql: 'graphql',
  proto: 'protobuf',
  patch: 'diff',
  gradle: 'java',
  nginx: 'nginx',
  svelte: 'html',
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain;charset=utf-8',
  log: 'text/plain;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
  markdown: 'text/markdown;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
  tsv: 'text/tab-separated-values;charset=utf-8',
  json: 'application/json;charset=utf-8',
  xml: 'application/xml;charset=utf-8',
  html: 'text/html;charset=utf-8',
  htm: 'text/html;charset=utf-8',
  css: 'text/css;charset=utf-8',
  js: 'text/javascript;charset=utf-8',
  ts: 'text/plain;charset=utf-8',
  yaml: 'text/yaml;charset=utf-8',
  yml: 'text/yaml;charset=utf-8',
  zip: 'application/zip',
}

const MAX_TEXT_PREVIEW_BYTES = 4 * 1024 * 1024
const MAX_HIGHLIGHT_CHARS = 350_000
const MAX_PER_LINE_ROWS = 4_000
const MIN_IMAGE_SCALE = 1
const MAX_IMAGE_SCALE = 4
const DOUBLE_TAP_SCALE = 2.2
const DISMISS_THRESHOLD_PX = 90
const SWIPE_THRESHOLD_PX = 55
const PDF_CACHE_LIMIT = 6

type MediaViewerI18nKey =
  | 'mediaViewerClose'
  | 'mediaViewerSaveGallery'
  | 'mediaViewerSaveFile'
  | 'mediaViewerOpenExternal'
  | 'mediaViewerSaved'
  | 'mediaViewerSavedGallery'
  | 'mediaViewerSaveFailed'
  | 'mediaViewerZoomIn'
  | 'mediaViewerZoomOut'
  | 'mediaViewerZoomReset'
  | 'mediaViewerPrev'
  | 'mediaViewerNext'
  | 'mediaViewerPdfPage'
  | 'mediaViewerPdfLoading'
  | 'mediaViewerPdfUnavailable'
  | 'mediaViewerDocPreviewHint'
  | 'mediaViewerFileMissing'

const FALLBACK_ZH: Record<MediaViewerI18nKey, string> = {
  mediaViewerClose: '关闭',
  mediaViewerSaveGallery: '保存到相册',
  mediaViewerSaveFile: '保存文件',
  mediaViewerOpenExternal: '其他应用打开',
  mediaViewerSaved: '已保存',
  mediaViewerSavedGallery: '已保存到相册',
  mediaViewerSaveFailed: '保存失败，请重试',
  mediaViewerZoomIn: '放大',
  mediaViewerZoomOut: '缩小',
  mediaViewerZoomReset: '重置缩放',
  mediaViewerPrev: '上一项',
  mediaViewerNext: '下一项',
  mediaViewerPdfPage: '第 {page} / {total} 页',
  mediaViewerPdfLoading: '正在渲染页面…',
  mediaViewerPdfUnavailable: '当前无法在应用内预览此 PDF，请保存或使用其他应用打开',
  mediaViewerDocPreviewHint: '此文件格式暂不支持应用内直接阅读，你可以使用其他应用打开或保存到本地',
  mediaViewerFileMissing: '本地文件原件已缺失，无法预览或保存',
}

const FALLBACK_EN: Record<MediaViewerI18nKey, string> = {
  mediaViewerClose: 'Close',
  mediaViewerSaveGallery: 'Save to gallery',
  mediaViewerSaveFile: 'Save file',
  mediaViewerOpenExternal: 'Open externally',
  mediaViewerSaved: 'Saved',
  mediaViewerSavedGallery: 'Saved to gallery',
  mediaViewerSaveFailed: 'Save failed. Please try again.',
  mediaViewerZoomIn: 'Zoom in',
  mediaViewerZoomOut: 'Zoom out',
  mediaViewerZoomReset: 'Reset zoom',
  mediaViewerPrev: 'Previous',
  mediaViewerNext: 'Next',
  mediaViewerPdfPage: 'Page {page} / {total}',
  mediaViewerPdfLoading: 'Rendering page…',
  mediaViewerPdfUnavailable: 'In-app PDF preview is unavailable. Save or open externally.',
  mediaViewerDocPreviewHint:
    'This document format cannot be previewed directly in-app. Open it externally or save a copy.',
  mediaViewerFileMissing: 'The local file is missing and cannot be previewed or saved.',
}

const formatTemplate = (template: string, params?: TranslationParams): string =>
  template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : placeholder
  })

const useViewerTranslate = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return useCallback(
    (key: MediaViewerI18nKey, params?: TranslationParams): string => {
      const rawKey: string = key
      if (isTranslationKey(rawKey)) {
        return t(rawKey, params)
      }
      const table = locale === 'en-US' ? FALLBACK_EN : FALLBACK_ZH
      return formatTemplate(table[key], params)
    },
    [t, locale]
  )
}

const showViewerToast = (key: MediaViewerI18nKey, isError = false) => {
  const rawKey: string = key
  if (isTranslationKey(rawKey)) {
    showToast(isError ? { key: rawKey, type: 'error' } : { key: rawKey })
    return
  }
  const locale = useSettings.getState().locale
  const table = locale === 'en-US' ? FALLBACK_EN : FALLBACK_ZH
  showToast(table[key])
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const isImageFile = (file: FileAttachment, blob: Blob | null): boolean => {
  if (file.isImage) {
    return true
  }
  const ext = getFileExt(file.name)
  const mime = (blob?.type || file.mimeType || '').toLowerCase()
  if (mime.startsWith('image/') && !TEXT_CODE_EXTS.has(ext)) {
    return true
  }
  return IMAGE_EXTS.has(ext) && ext !== 'svg'
}

const isPdfFile = (file: FileAttachment, blob: Blob | null): boolean => {
  const ext = getFileExt(file.name)
  const mime = (blob?.type || file.mimeType || '').toLowerCase()
  return ext === 'pdf' || mime === 'application/pdf'
}

const isTextCodeFile = (file: FileAttachment, blob: Blob): boolean => {
  if (blob.size > MAX_TEXT_PREVIEW_BYTES) {
    return false
  }
  const ext = getFileExt(file.name)
  if (TEXT_CODE_EXTS.has(ext)) {
    return true
  }
  const lowerName = file.name.toLowerCase()
  if (
    lowerName === 'dockerfile' ||
    lowerName === 'makefile' ||
    lowerName === 'readme' ||
    lowerName === 'license'
  ) {
    return true
  }
  const mime = (blob.type || file.mimeType || '').toLowerCase()
  return (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/x-yaml'
  )
}

const resolveMimeType = (file: FileAttachment, blob: Blob | null): string => {
  if (blob?.type) {
    return blob.type
  }
  if (file.mimeType) {
    return file.mimeType
  }
  const ext = getFileExt(file.name)
  if (ext && Object.hasOwn(MIME_BY_EXT, ext)) {
    return MIME_BY_EXT[ext]
  }
  return file.isImage ? 'image/png' : 'application/octet-stream'
}

const resolveHighlightInput = (name: string): string => {
  const lowerName = name.toLowerCase()
  if (lowerName === 'dockerfile') {
    return 'dockerfile'
  }
  if (lowerName === 'makefile') {
    return 'makefile'
  }
  const ext = getFileExt(name)
  if (!ext) {
    return ''
  }
  return Object.hasOwn(EXT_TO_HIGHLIGHT_INPUT, ext) ? EXT_TO_HIGHLIGHT_INPUT[ext] : ext
}

/** 将 Prism 高亮 HTML 按换行拆分为逐行安全片段，跨行 token 标签自动闭合与续开。 */
const splitHighlightedLines = (html: string): string[] => {
  const rawLines = html.split('\n')
  const result: string[] = []
  const openTags: string[] = []
  const tagRegex = /<\/?span\b[^>]*>/g

  for (const line of rawLines) {
    const prefix = openTags.join('')
    tagRegex.lastIndex = 0
    let match = tagRegex.exec(line)
    while (match !== null) {
      const tag = match[0]
      if (tag.startsWith('</')) {
        openTags.pop()
      } else {
        openTags.push(tag)
      }
      match = tagRegex.exec(line)
    }
    const suffix = openTags.length > 0 ? '</span>'.repeat(openTags.length) : ''
    result.push(`${prefix}${line}${suffix}`)
  }
  return result
}

const buildImageGallery = (
  file: FileAttachment,
  siblings?: FileAttachment[]
): { gallery: FileAttachment[]; index: number } => {
  if (!file.isImage) {
    return { gallery: [file], index: 0 }
  }
  const source = siblings && siblings.length > 0 ? siblings : [file]
  const images = source.filter((item) => item.isImage)
  let index = images.indexOf(file)
  if (index === -1) {
    index = images.findIndex((item) => item.id === file.id)
  }
  if (index === -1) {
    return { gallery: [file, ...images], index: 0 }
  }
  return { gallery: images, index }
}

/** 打开应用内媒体 / 文档查看器 */
export const openMediaViewer = (target: MediaViewerTarget): void => {
  const { gallery, index } = buildImageGallery(target.file, target.siblings)
  useMediaViewerStore.setState({
    open: true,
    file: gallery[index] ?? target.file,
    gallery,
    index,
    blobOverride: target.blobOverride ?? null,
    blobOverrideFileId: target.blobOverride ? target.file.id : null,
    blobMap: target.blobMap ?? null,
  })
}

/** 关闭应用内媒体 / 文档查看器 */
export const closeMediaViewer = (): void => {
  useMediaViewerStore.setState(initialState)
}

const stepGallery = (delta: number): void => {
  const state = useMediaViewerStore.getState()
  if (!state.open || state.gallery.length <= 1) {
    return
  }
  const nextIndex = clamp(state.index + delta, 0, state.gallery.length - 1)
  if (nextIndex === state.index) {
    return
  }
  const nextFile = state.gallery[nextIndex]
  if (!nextFile) {
    return
  }
  triggerHaptic('light')
  useMediaViewerStore.setState({
    index: nextIndex,
    file: nextFile,
  })
}

const IconZoomIn16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx={7.25} cy={7.25} r={4.75} stroke="currentColor" strokeWidth={1.45} />
    <path
      d="M10.8 10.8L14 14M7.25 5.25V9.25M5.25 7.25H9.25"
      stroke="currentColor"
      strokeWidth={1.45}
      strokeLinecap="round"
    />
  </svg>
)

const IconZoomOut16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx={7.25} cy={7.25} r={4.75} stroke="currentColor" strokeWidth={1.45} />
    <path
      d="M10.8 10.8L14 14M5.25 7.25H9.25"
      stroke="currentColor"
      strokeWidth={1.45}
      strokeLinecap="round"
    />
  </svg>
)

const IconExternalOpen16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M9.5 2.5H13.5V6.5M13.2 2.8L7.4 8.6M12 9.2V12.2C12 12.918 11.418 13.5 10.7 13.5H3.8C3.082 13.5 2.5 12.918 2.5 12.2V5.3C2.5 4.582 3.082 4 3.8 4H6.8"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const IconWrap14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2 3.25H12M2 7H9.75C10.9926 7 12 8.00736 12 9.25C12 10.4926 10.9926 11.5 9.75 11.5H7.25M7.25 11.5L9 9.75M7.25 11.5L9 13.25M2 10.75H5"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const IconLineNumbers14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2.2 3.5H3.5V5.5M2.2 8.5H3.8L2.2 10.7H3.9M6.2 4H12M6.2 7H12M6.2 10H12"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

type LoadedBlobState = {
  fileId: string
  status: 'loading' | 'ready' | 'missing'
  blob: Blob | null
}

const useActiveBlob = (file: FileAttachment | null, blobOverride: Blob | null): LoadedBlobState => {
  const [state, setState] = useState<LoadedBlobState>({
    fileId: '',
    status: 'loading',
    blob: null,
  })

  useEffect(() => {
    if (!file) {
      return
    }
    if (blobOverride) {
      setState({ fileId: file.id, status: 'ready', blob: blobOverride })
      return
    }
    let cancelled = false
    setState({ fileId: file.id, status: 'loading', blob: null })
    void loadFile(file.id)
      .then((loaded) => {
        if (!cancelled) {
          setState({
            fileId: file.id,
            status: loaded ? 'ready' : 'missing',
            blob: loaded ?? null,
          })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ fileId: file.id, status: 'missing', blob: null })
        }
      })
    return () => {
      cancelled = true
    }
  }, [file, blobOverride])

  if (!file) {
    return { fileId: '', status: 'missing', blob: null }
  }
  if (blobOverride) {
    return { fileId: file.id, status: 'ready', blob: blobOverride }
  }
  if (state.fileId !== file.id) {
    return { fileId: file.id, status: 'loading', blob: null }
  }
  return state
}

const runSaveFile = async (blob: Blob, file: FileAttachment): Promise<void> => {
  try {
    const res = await saveFileSmart(blob, file.name, resolveMimeType(file, blob))
    if (res.status === 'saved') {
      triggerHaptic('confirm')
      showViewerToast('mediaViewerSaved')
    } else if (res.status !== 'cancelled') {
      triggerHaptic('reject')
      showViewerToast('mediaViewerSaveFailed', true)
    }
  } catch {
    triggerHaptic('reject')
    showViewerToast('mediaViewerSaveFailed', true)
  }
}

const runSaveGallery = async (blob: Blob, file: FileAttachment): Promise<void> => {
  try {
    const res = await saveImageToGallery(blob, file.name, resolveMimeType(file, blob))
    if (res.status === 'saved') {
      triggerHaptic('confirm')
      showViewerToast('mediaViewerSavedGallery')
    } else if (res.status !== 'cancelled') {
      triggerHaptic('reject')
      showViewerToast('mediaViewerSaveFailed', true)
    }
  } catch {
    triggerHaptic('reject')
    showViewerToast('mediaViewerSaveFailed', true)
  }
}

const runOpenExternal = async (blob: Blob, file: FileAttachment): Promise<void> => {
  try {
    const res = await openDocumentExternally(blob, file.name, resolveMimeType(file, blob))
    if (res.status === 'saved') {
      triggerHaptic('light')
    } else if (res.status !== 'cancelled') {
      triggerHaptic('reject')
      if (res.message) {
        showToast(res.message)
      } else {
        showViewerToast('mediaViewerSaveFailed', true)
      }
    }
  } catch {
    triggerHaptic('reject')
    showViewerToast('mediaViewerSaveFailed', true)
  }
}

/** 模式 A：图片全屏 Lightbox（双指捏合缩放、双击 1x/2.2x、单指拖拽、下拉关闭、多图左右滑动） */
const ImageLightbox = ({
  file,
  blob,
  galleryCount,
  galleryIndex,
  onPrev,
  onNext,
  onClose,
}: {
  file: FileAttachment
  blob: Blob
  galleryCount: number
  galleryIndex: number
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}) => {
  const tv = useViewerTranslate()
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [imageError, setImageError] = useState(false)
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const [scale, setScale] = useState(1)
  const [saving, setSaving] = useState(false)
  const [dismissing, setDismissing] = useState(false)

  const backdropRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)

  const transformRef = useRef({ scale: 1, tx: 0, ty: 0 })
  const lastTouchEndRef = useRef(0)
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null)
  const mouseDragRef = useRef<{
    active: boolean
    moved: boolean
    startX: number
    startY: number
    tx0: number
    ty0: number
  }>({ active: false, moved: false, startX: 0, startY: 0, tx0: 0, ty0: 0 })

  const onPrevRef = useRef(onPrev)
  const onNextRef = useRef(onNext)
  const onCloseRef = useRef(onClose)
  onPrevRef.current = onPrev
  onNextRef.current = onNext
  onCloseRef.current = onClose

  useEffect(() => {
    const url = URL.createObjectURL(blob)
    setImageUrl(url)
    setImageError(false)
    setDimensions(null)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [blob])

  const clampPan = useCallback((tx: number, ty: number, nextScale: number) => {
    if (nextScale <= 1.001) {
      return { tx: 0, ty: 0 }
    }
    const stage = stageRef.current
    const img = imgRef.current
    if (!stage || !img) {
      return { tx, ty }
    }
    const baseW = img.offsetWidth
    const baseH = img.offsetHeight
    const maxX = Math.max(0, (baseW * nextScale - stage.clientWidth) / 2)
    const maxY = Math.max(0, (baseH * nextScale - stage.clientHeight) / 2)
    return {
      tx: clamp(tx, -maxX, maxX),
      ty: clamp(ty, -maxY, maxY),
    }
  }, [])

  const applyVisual = useCallback(
    (
      nextScale: number,
      tx: number,
      ty: number,
      options?: { animate?: boolean; pullY?: number; swipeX?: number; backdropOpacity?: number }
    ) => {
      const canvas = canvasRef.current
      const backdrop = backdropRef.current
      const pullY = options?.pullY ?? 0
      const swipeX = options?.swipeX ?? 0
      const pullScale = pullY > 0 ? Math.max(0.82, 1 - pullY / 900) : 1
      const finalScale = nextScale * pullScale
      if (canvas) {
        canvas.style.transition = options?.animate
          ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease'
          : 'none'
        canvas.style.transform = `translate3d(${tx + swipeX}px, ${ty + pullY}px, 0) scale(${finalScale})`
      }
      if (backdrop) {
        backdrop.style.transition = options?.animate ? 'opacity 200ms ease' : 'none'
        if (options?.backdropOpacity !== undefined) {
          backdrop.style.opacity = String(options.backdropOpacity)
        } else {
          backdrop.style.opacity = '1'
        }
      }
    },
    []
  )

  const setZoom = useCallback(
    (targetScale: number, anchor?: { clientX: number; clientY: number }, animate = true) => {
      const nextScale = clamp(Math.round(targetScale * 100) / 100, MIN_IMAGE_SCALE, MAX_IMAGE_SCALE)
      let nextTx = 0
      let nextTy = 0
      if (nextScale > 1.001) {
        const prev = transformRef.current
        if (anchor && stageRef.current) {
          const rect = stageRef.current.getBoundingClientRect()
          const offsetX = anchor.clientX - (rect.left + rect.width / 2)
          const offsetY = anchor.clientY - (rect.top + rect.height / 2)
          const ratio = nextScale / prev.scale
          nextTx = offsetX - (offsetX - prev.tx) * ratio
          nextTy = offsetY - (offsetY - prev.ty) * ratio
        } else {
          const ratio = nextScale / prev.scale
          nextTx = prev.tx * ratio
          nextTy = prev.ty * ratio
        }
        const clamped = clampPan(nextTx, nextTy, nextScale)
        nextTx = clamped.tx
        nextTy = clamped.ty
      }
      transformRef.current = { scale: nextScale, tx: nextTx, ty: nextTy }
      setScale(nextScale)
      applyVisual(nextScale, nextTx, nextTy, { animate })
    },
    [applyVisual, clampPan]
  )

  // 切换图片时归零缩放与位移
  useEffect(() => {
    transformRef.current = { scale: 1, tx: 0, ty: 0 }
    setScale(1)
    setDismissing(false)
    applyVisual(1, 0, 0, { animate: false, backdropOpacity: 1 })
    if (canvasRef.current) {
      canvasRef.current.style.opacity = '1'
    }
  }, [file.id, galleryIndex, applyVisual])

  // 桌面键盘快捷键：左右切换多图、+/- / 0 缩放
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      if (event.key === 'ArrowLeft') {
        if (galleryIndex > 0) {
          event.preventDefault()
          onPrevRef.current()
        }
      } else if (event.key === 'ArrowRight') {
        if (galleryIndex < galleryCount - 1) {
          event.preventDefault()
          onNextRef.current()
        }
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        setZoom(transformRef.current.scale + 0.5)
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        setZoom(transformRef.current.scale - 0.5)
      } else if (event.key === '0') {
        event.preventDefault()
        setZoom(1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [galleryCount, galleryIndex, setZoom])

  // 移动端手势：双指捏合缩放、单指平移、下拉关闭（>90px）、左右轻滑切图、双击切换 1x/2.2x
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) {
      return
    }
    type GestureMode = 'none' | 'pending' | 'pan' | 'pinch' | 'dismiss' | 'swipe-x'
    let mode: GestureMode = 'none'
    let startX = 0
    let startY = 0
    let startTime = 0
    let tx0 = 0
    let ty0 = 0
    let scale0 = 1
    let pinchDist0 = 1
    let pinchMidX0 = 0
    let pinchMidY0 = 0
    let moved = false
    let currentPullY = 0
    let currentSwipeX = 0
    let dismissTimer = 0

    const getDistance = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY)

    const getStageCenterOffset = (clientX: number, clientY: number) => {
      const rect = stage.getBoundingClientRect()
      return {
        x: clientX - (rect.left + rect.width / 2),
        y: clientY - (rect.top + rect.height / 2),
      }
    }

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        const t1 = event.touches[0]
        const t2 = event.touches[1]
        mode = 'pinch'
        moved = true
        pinchDist0 = Math.max(1, getDistance(t1, t2))
        const mid = getStageCenterOffset(
          (t1.clientX + t2.clientX) / 2,
          (t1.clientY + t2.clientY) / 2
        )
        pinchMidX0 = mid.x
        pinchMidY0 = mid.y
        scale0 = transformRef.current.scale
        tx0 = transformRef.current.tx
        ty0 = transformRef.current.ty
        return
      }
      if (event.touches.length === 1) {
        const touch = event.touches[0]
        startX = touch.clientX
        startY = touch.clientY
        startTime = performance.now()
        tx0 = transformRef.current.tx
        ty0 = transformRef.current.ty
        moved = false
        currentPullY = 0
        currentSwipeX = 0
        mode = transformRef.current.scale > 1.01 ? 'pan' : 'pending'
      }
    }

    const onTouchMove = (event: TouchEvent) => {
      if (mode === 'none') {
        return
      }
      if (event.cancelable) {
        event.preventDefault()
      }

      if (mode === 'pinch' && event.touches.length === 2) {
        const t1 = event.touches[0]
        const t2 = event.touches[1]
        const dist = Math.max(1, getDistance(t1, t2))
        const nextScale = clamp(scale0 * (dist / pinchDist0), MIN_IMAGE_SCALE, MAX_IMAGE_SCALE)
        const mid = getStageCenterOffset(
          (t1.clientX + t2.clientX) / 2,
          (t1.clientY + t2.clientY) / 2
        )
        const ratio = nextScale / scale0
        const rawTx = mid.x - (pinchMidX0 - tx0) * ratio
        const rawTy = mid.y - (pinchMidY0 - ty0) * ratio
        const clamped = clampPan(rawTx, rawTy, nextScale)
        transformRef.current = { scale: nextScale, tx: clamped.tx, ty: clamped.ty }
        applyVisual(nextScale, clamped.tx, clamped.ty, { animate: false })
        return
      }

      if (event.touches.length !== 1) {
        return
      }
      const touch = event.touches[0]
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      if (Math.hypot(dx, dy) > 8) {
        moved = true
      }

      if (mode === 'pan') {
        const clamped = clampPan(tx0 + dx, ty0 + dy, transformRef.current.scale)
        transformRef.current = { ...transformRef.current, tx: clamped.tx, ty: clamped.ty }
        applyVisual(transformRef.current.scale, clamped.tx, clamped.ty, { animate: false })
        return
      }

      if (mode === 'pending') {
        if (Math.hypot(dx, dy) < 10) {
          return
        }
        if (dy > 0 && Math.abs(dy) >= Math.abs(dx) * 1.1) {
          mode = 'dismiss'
        } else if (galleryCount > 1 && Math.abs(dx) > Math.abs(dy) * 1.1) {
          mode = 'swipe-x'
        } else {
          mode = 'none'
          return
        }
      }

      if (mode === 'dismiss') {
        currentPullY = Math.max(0, dy)
        const opacity = clamp(1 - currentPullY / 360, 0.2, 1)
        applyVisual(1, 0, 0, { animate: false, pullY: currentPullY, backdropOpacity: opacity })
        return
      }

      if (mode === 'swipe-x') {
        const atEdge = (dx > 0 && galleryIndex === 0) || (dx < 0 && galleryIndex === galleryCount - 1)
        currentSwipeX = atEdge ? dx * 0.32 : dx
        applyVisual(1, 0, 0, { animate: false, swipeX: currentSwipeX })
      }
    }

    const onTouchEnd = (event: TouchEvent) => {
      lastTouchEndRef.current = Date.now()
      // 两指捏合松开一指后平滑交接给单指平移，避免画布跳动
      if (mode === 'pinch' && event.touches.length === 1) {
        const remaining = event.touches[0]
        const snappedScale =
          transformRef.current.scale < 1.04 ? 1 : Math.round(transformRef.current.scale * 100) / 100
        const clamped = clampPan(transformRef.current.tx, transformRef.current.ty, snappedScale)
        transformRef.current = { scale: snappedScale, tx: clamped.tx, ty: clamped.ty }
        setScale(snappedScale)
        startX = remaining.clientX
        startY = remaining.clientY
        tx0 = clamped.tx
        ty0 = clamped.ty
        mode = snappedScale > 1.01 ? 'pan' : 'none'
        return
      }

      if (event.touches.length > 0) {
        return
      }

      const finishedMode = mode
      mode = 'none'

      if (finishedMode === 'pinch') {
        const snappedScale =
          transformRef.current.scale < 1.04 ? 1 : Math.round(transformRef.current.scale * 100) / 100
        const clamped = clampPan(transformRef.current.tx, transformRef.current.ty, snappedScale)
        transformRef.current = { scale: snappedScale, tx: clamped.tx, ty: clamped.ty }
        setScale(snappedScale)
        applyVisual(snappedScale, clamped.tx, clamped.ty, { animate: snappedScale === 1 })
        return
      }

      if (finishedMode === 'dismiss') {
        if (currentPullY > DISMISS_THRESHOLD_PX) {
          triggerHaptic('light')
          setDismissing(true)
          if (canvasRef.current) {
            canvasRef.current.style.transition =
              'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease'
            canvasRef.current.style.transform = `translate3d(0px, ${currentPullY + 96}px, 0) scale(0.84)`
            canvasRef.current.style.opacity = '0'
          }
          if (backdropRef.current) {
            backdropRef.current.style.transition = 'opacity 180ms ease'
            backdropRef.current.style.opacity = '0'
          }
          dismissTimer = window.setTimeout(() => onCloseRef.current(), 180)
        } else {
          applyVisual(1, 0, 0, { animate: true, pullY: 0, backdropOpacity: 1 })
        }
        return
      }

      if (finishedMode === 'swipe-x') {
        const elapsed = Math.max(1, performance.now() - startTime)
        const velocity = Math.abs(currentSwipeX) / elapsed
        const triggered = Math.abs(currentSwipeX) > SWIPE_THRESHOLD_PX || (velocity > 0.35 && Math.abs(currentSwipeX) > 24)
        if (triggered && currentSwipeX < 0 && galleryIndex < galleryCount - 1) {
          onNextRef.current()
        } else if (triggered && currentSwipeX > 0 && galleryIndex > 0) {
          onPrevRef.current()
        } else {
          applyVisual(1, 0, 0, { animate: true, swipeX: 0 })
        }
        return
      }

      // 单指轻点：识别双击缩放 1x ↔ 2.2x
      if (!moved && event.changedTouches.length === 1) {
        const touch = event.changedTouches[0]
        const now = Date.now()
        const prevTap = lastTapRef.current
        if (
          prevTap &&
          now - prevTap.time < 300 &&
          Math.hypot(touch.clientX - prevTap.x, touch.clientY - prevTap.y) < 36
        ) {
          lastTapRef.current = null
          triggerHaptic('light')
          if (transformRef.current.scale > 1.05) {
            setZoom(1, undefined, true)
          } else {
            setZoom(DOUBLE_TAP_SCALE, { clientX: touch.clientX, clientY: touch.clientY }, true)
          }
        } else {
          lastTapRef.current = { time: now, x: touch.clientX, y: touch.clientY }
        }
      }
    }

    stage.addEventListener('touchstart', onTouchStart, { passive: true })
    stage.addEventListener('touchmove', onTouchMove, { passive: false })
    stage.addEventListener('touchend', onTouchEnd, { passive: true })
    stage.addEventListener('touchcancel', onTouchEnd, { passive: true })
    return () => {
      window.clearTimeout(dismissTimer)
      stage.removeEventListener('touchstart', onTouchStart)
      stage.removeEventListener('touchmove', onTouchMove)
      stage.removeEventListener('touchend', onTouchEnd)
      stage.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [applyVisual, clampPan, galleryCount, galleryIndex, setZoom])

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || transformRef.current.scale <= 1.01) {
      return
    }
    event.preventDefault()
    mouseDragRef.current = {
      active: true,
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
      tx0: transformRef.current.tx,
      ty0: transformRef.current.ty,
    }
  }

  const handleMouseMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    const drag = mouseDragRef.current
    if (!drag.active) {
      return
    }
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (Math.hypot(dx, dy) > 4) {
      drag.moved = true
    }
    const clamped = clampPan(drag.tx0 + dx, drag.ty0 + dy, transformRef.current.scale)
    transformRef.current = { ...transformRef.current, tx: clamped.tx, ty: clamped.ty }
    applyVisual(transformRef.current.scale, clamped.tx, clamped.ty, { animate: false })
  }

  const handleMouseUp = () => {
    mouseDragRef.current.active = false
  }

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (Date.now() - lastTouchEndRef.current < 450) {
      return
    }
    if (transformRef.current.scale > 1.05) {
      setZoom(1, undefined, true)
    } else {
      setZoom(DOUBLE_TAP_SCALE, { clientX: event.clientX, clientY: event.clientY }, true)
    }
  }

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    const delta = event.deltaY < 0 ? 0.25 : -0.25
    setZoom(
      transformRef.current.scale + delta,
      { clientX: event.clientX, clientY: event.clientY },
      false
    )
  }

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (mouseDragRef.current.moved) {
      mouseDragRef.current.moved = false
      return
    }
    if (
      event.target === event.currentTarget &&
      transformRef.current.scale <= 1.01 &&
      !dismissing
    ) {
      onClose()
    }
  }

  const handleSaveGallery = async () => {
    if (saving) {
      return
    }
    setSaving(true)
    try {
      await runSaveGallery(blob, file)
    } finally {
      setSaving(false)
    }
  }

  const metaParts = [
    dimensions ? `${dimensions.width} × ${dimensions.height}` : null,
    formatSize(file.size),
    galleryCount > 1 ? `${galleryIndex + 1} / ${galleryCount}` : null,
  ].filter(Boolean)

  return (
    <div className={styles.lightboxRoot}>
      <div ref={backdropRef} className={styles.lightboxBackdrop} />

      <header className={styles.lightboxHeader}>
        <div className={styles.lightboxMeta}>
          <div className={styles.lightboxTitle} title={file.name}>
            {file.name}
          </div>
          <div className={styles.lightboxSubtitle}>{metaParts.join(' · ')}</div>
        </div>
        <button
          type="button"
          className={styles.lightboxIconBtn}
          aria-label={tv('mediaViewerClose')}
          title={tv('mediaViewerClose')}
          onClick={onClose}
        >
          <IconCloseOutline16 />
        </button>
      </header>

      <div
        ref={stageRef}
        className={clsx(styles.imageStage, scale > 1.01 && styles.imageStageZoomed)}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        onClick={handleStageClick}
      >
        <div ref={canvasRef} className={styles.imageCanvas}>
          {imageError ? (
            <div className={styles.lightboxError}>
              <IconPhotoErrorFill20 />
              <span>{tv('mediaViewerDocPreviewHint')}</span>
            </div>
          ) : imageUrl ? (
            <img
              ref={imgRef}
              src={imageUrl}
              alt={file.name}
              draggable={false}
              className={styles.lightboxImage}
              onError={() => setImageError(true)}
              onLoad={(event) => {
                const target = event.currentTarget
                if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                  setDimensions({ width: target.naturalWidth, height: target.naturalHeight })
                }
              }}
            />
          ) : (
            <span className={styles.spinnerLight} />
          )}
        </div>

        {galleryCount > 1 ? (
          <>
            <button
              type="button"
              className={clsx(styles.navArrow, styles.navArrowPrev)}
              aria-label={tv('mediaViewerPrev')}
              title={tv('mediaViewerPrev')}
              disabled={galleryIndex <= 0}
              onClick={(event) => {
                event.stopPropagation()
                onPrev()
              }}
            >
              <span className={styles.flipX}>
                <IconChevronRightOutline14 />
              </span>
            </button>
            <button
              type="button"
              className={clsx(styles.navArrow, styles.navArrowNext)}
              aria-label={tv('mediaViewerNext')}
              title={tv('mediaViewerNext')}
              disabled={galleryIndex >= galleryCount - 1}
              onClick={(event) => {
                event.stopPropagation()
                onNext()
              }}
            >
              <IconChevronRightOutline14 />
            </button>
          </>
        ) : null}
      </div>

      <footer className={styles.lightboxFooter}>
        <div className={styles.glassBar}>
          <div className={styles.zoomGroup}>
            <button
              type="button"
              className={styles.glassBtn}
              aria-label={tv('mediaViewerZoomOut')}
              title={tv('mediaViewerZoomOut')}
              disabled={scale <= MIN_IMAGE_SCALE + 0.01}
              onClick={() => {
                triggerHaptic('light')
                setZoom(scale - 0.5)
              }}
            >
              <IconZoomOut16 />
            </button>
            <button
              type="button"
              className={styles.zoomReadout}
              aria-label={tv('mediaViewerZoomReset')}
              title={tv('mediaViewerZoomReset')}
              onClick={() => {
                triggerHaptic('light')
                setZoom(1)
              }}
            >
              {Math.round(scale * 100)}%
            </button>
            <button
              type="button"
              className={styles.glassBtn}
              aria-label={tv('mediaViewerZoomIn')}
              title={tv('mediaViewerZoomIn')}
              disabled={scale >= MAX_IMAGE_SCALE - 0.01}
              onClick={() => {
                triggerHaptic('light')
                setZoom(scale + 0.5)
              }}
            >
              <IconZoomIn16 />
            </button>
          </div>
          <span className={styles.glassDivider} aria-hidden="true" />
          <button
            type="button"
            className={clsx(styles.glassBtn, styles.glassPrimaryBtn)}
            disabled={saving}
            onClick={() => void handleSaveGallery()}
          >
            {saving ? <span className={styles.btnSpinner} /> : <IconDownloadOutline16 />}
            <span>{tv('mediaViewerSaveGallery')}</span>
          </button>
        </div>
      </footer>
    </div>
  )
}

/** 模式 B：代码 / 文本 / Markdown / JSON / CSV / XML / YAML / 日志 阅读器 */
const TextCodeViewer = ({
  file,
  blob,
  onClose,
}: {
  file: FileAttachment
  blob: Blob
  onClose: () => void
}) => {
  const t = useTranslate()
  const tv = useViewerTranslate()
  const [content, setContent] = useState<string | null>(null)
  const [readError, setReadError] = useState(false)
  const [showLineNumbers, setShowLineNumbers] = useState(true)
  const [wrap, setWrap] = useState(true)
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const [opening, setOpening] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const rerender = useReducer((n: number) => n + 1, 0)[1]

  const langInput = useMemo(() => resolveHighlightInput(file.name), [file.name])
  const lang = useMemo(() => (langInput ? getHighlightLang(langInput) : null), [langInput])
  const loaded = lang !== null && isHighlightLoaded(lang)

  useEffect(() => () => clearTimeout(copyTimerRef.current), [])

  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    void loadHighlight(lang)
      .then(() => {
        if (!unmounted) {
          rerender()
        }
      })
      .catch(() => {
        // 语言包加载失败时回退为纯文本显示
      })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])

  useEffect(() => {
    let cancelled = false
    setContent(null)
    setReadError(false)
    void blob
      .text()
      .then((text) => {
        if (!cancelled) {
          setContent(text)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReadError(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [blob])

  const parsedView = useMemo(() => {
    if (content === null) {
      return null
    }
    const normalized = content.replace(/\r\n?/g, '\n')
    const rawLines = normalized.split('\n')
    const lineCount = rawLines.length
    const canHighlight = lang !== null && loaded && normalized.length <= MAX_HIGHLIGHT_CHARS
    const useRowMode = lineCount <= MAX_PER_LINE_ROWS

    if (!useRowMode) {
      return {
        lineCount,
        rowMode: false as const,
        plainText: normalized,
      }
    }
    if (canHighlight && lang !== null) {
      const grammar = Prism.languages[lang]
      if (grammar) {
        const html = Prism.highlight(normalized, grammar, lang)
        return {
          lineCount,
          rowMode: true as const,
          highlightedLines: splitHighlightedLines(html),
          plainLines: null,
        }
      }
    }
    return {
      lineCount,
      rowMode: true as const,
      highlightedLines: null,
      plainLines: rawLines,
    }
  }, [content, lang, loaded])

  const ext = getExtension(file.name) || 'TXT'
  const metaText = [
    ext,
    formatSize(file.size),
    parsedView ? `${parsedView.lineCount} L` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const handleCopy = async () => {
    if (content === null) {
      return
    }
    if (!(await copyText(content))) {
      showToast({ key: 'copyFailed' })
      return
    }
    triggerHaptic('light')
    setCopied(true)
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 1600)
  }

  const handleSave = async () => {
    if (saving) {
      return
    }
    setSaving(true)
    try {
      await runSaveFile(blob, file)
    } finally {
      setSaving(false)
    }
  }

  const handleOpenExternal = async () => {
    if (opening) {
      return
    }
    setOpening(true)
    try {
      await runOpenExternal(blob, file)
    } finally {
      setOpening(false)
    }
  }

  const locale = useSettings((state) => state.locale)
  const lineNumLabel = locale === 'en-US' ? 'Line numbers' : '行号'
  const lineNumDigits = parsedView ? Math.max(2, String(parsedView.lineCount).length) : 2

  return (
    <div
      className={styles.sheetBackdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div className={styles.sheetPanel}>
        <header className={styles.sheetHeader}>
          <div className={styles.sheetFileInfo}>
            <span className={styles.sheetFileIcon}>
              <FileIcon ext={ext} />
            </span>
            <div className={styles.sheetFileText}>
              <div className={styles.sheetTitle} title={file.name}>
                {file.name}
              </div>
              <div className={styles.sheetSubtitle}>{metaText}</div>
            </div>
          </div>
          <button
            type="button"
            className={styles.sheetCloseBtn}
            aria-label={tv('mediaViewerClose')}
            title={tv('mediaViewerClose')}
            onClick={onClose}
          >
            <IconCloseOutline16 />
          </button>
        </header>

        <div className={styles.sheetToolbar}>
          <div className={styles.toolbarGroup}>
            {parsedView?.rowMode ? (
              <button
                type="button"
                className={clsx(styles.toolChip, showLineNumbers && styles.toolChipActive)}
                aria-pressed={showLineNumbers}
                aria-label={lineNumLabel}
                title={lineNumLabel}
                onClick={() => {
                  triggerHaptic('light')
                  setShowLineNumbers((value) => !value)
                }}
              >
                <IconLineNumbers14 />
                <span>{lineNumLabel}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={clsx(styles.toolChip, wrap && styles.toolChipActive)}
              aria-pressed={wrap}
              onClick={() => {
                triggerHaptic('light')
                setWrap((value) => !value)
              }}
            >
              <IconWrap14 />
              <span>{t(wrap ? 'codeNoWrap' : 'codeWrap')}</span>
            </button>
          </div>
          <div className={styles.toolbarGroup}>
            <button
              type="button"
              className={styles.toolChip}
              disabled={content === null}
              onClick={() => void handleCopy()}
            >
              {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
              <span>{t(copied ? 'copied' : 'copy')}</span>
            </button>
            <button
              type="button"
              className={styles.toolChip}
              disabled={saving}
              onClick={() => void handleSave()}
            >
              <IconDownloadOutline16 />
              <span>{tv('mediaViewerSaveFile')}</span>
            </button>
            <button
              type="button"
              className={styles.toolChip}
              disabled={opening}
              onClick={() => void handleOpenExternal()}
            >
              <IconExternalOpen16 />
              <span>{tv('mediaViewerOpenExternal')}</span>
            </button>
          </div>
        </div>

        <div className={styles.codeBody}>
          {readError ? (
            <div className={styles.centerMessage}>
              <IconWarningOutline16 />
              <span>{tv('mediaViewerDocPreviewHint')}</span>
            </div>
          ) : !parsedView ? (
            <div className={styles.centerMessage}>
              <span className={styles.spinnerThemed} />
            </div>
          ) : (
            <div
              className={clsx(
                'md-code-block',
                styles.codeSurface,
                lang && `language-${lang}`,
                wrap && styles.codeWrap
              )}
            >
              {parsedView.rowMode ? (
                <div
                  className={styles.codeLines}
                  style={{ '--line-num-ch': `${lineNumDigits}ch` } as CSSProperties}
                >
                  {parsedView.highlightedLines
                    ? parsedView.highlightedLines.map((lineHtml, idx) => (
                        <div key={idx} className={styles.codeLine}>
                          {showLineNumbers ? (
                            <span className={styles.lineNumber} aria-hidden="true">
                              {idx + 1}
                            </span>
                          ) : null}
                          <span
                            className={styles.lineContent}
                            dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }}
                          />
                        </div>
                      ))
                    : parsedView.plainLines?.map((lineText, idx) => (
                        <div key={idx} className={styles.codeLine}>
                          {showLineNumbers ? (
                            <span className={styles.lineNumber} aria-hidden="true">
                              {idx + 1}
                            </span>
                          ) : null}
                          <span className={styles.lineContent}>{lineText || ' '}</span>
                        </div>
                      ))}
                </div>
              ) : (
                <pre className={styles.plainPre}>{parsedView.plainText}</pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** 模式 C：应用内 PDF 翻页预览器（Android 原生 PdfRenderer 高清分页 + 桌面浏览器 iframe 回退） */
const PdfViewer = ({
  file,
  blob,
  onClose,
}: {
  file: FileAttachment
  blob: Blob
  onClose: () => void
}) => {
  const tv = useViewerTranslate()
  const hasNativePdf =
    typeof window !== 'undefined' && Boolean(window.AndroidBridge?.renderPdfPage)
  const [pdfId, setPdfId] = useState<string | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [pageIndex, setPageIndex] = useState(0)
  const [pageImage, setPageImage] = useState<{
    pageIndex: number
    dataUrl: string
    width: number
    height: number
  } | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [pageLoading, setPageLoading] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [desktopUrl, setDesktopUrl] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [opening, setOpening] = useState(false)

  const pageCacheRef = useRef<Map<number, { dataUrl: string; width: number; height: number }>>(
    new Map()
  )
  const pdfStageRef = useRef<HTMLDivElement>(null)
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null)

  // Android 原生 PdfRenderer 会话初始化与严格销毁
  useEffect(() => {
    if (!hasNativePdf) {
      const typed =
        blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' })
      const url = URL.createObjectURL(typed)
      setDesktopUrl(url)
      setStatus('ready')
      return () => {
        URL.revokeObjectURL(url)
      }
    }

    let cancelled = false
    let activeId: string | null = null
    const cache = pageCacheRef.current
    cache.clear()
    setPdfId(null)
    setPageCount(0)
    setPageIndex(0)
    setPageImage(null)
    setZoom(1)
    setStatus('loading')

    void initNativePdfPreview(blob, file.name)
      .then((res) => {
        if (cancelled) {
          closeNativePdf(res.id)
          return
        }
        if (res.pageCount <= 0) {
          closeNativePdf(res.id)
          setStatus('unavailable')
          return
        }
        activeId = res.id
        setPdfId(res.id)
        setPageCount(res.pageCount)
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('unavailable')
        }
      })

    return () => {
      cancelled = true
      cache.clear()
      if (activeId) {
        closeNativePdf(activeId)
        activeId = null
      }
    }
  }, [blob, file.name, hasNativePdf])

  // 按当前页渲染高清分页图像，并做轻量 LRU 缓存
  useEffect(() => {
    if (!hasNativePdf || !pdfId || status !== 'ready' || pageCount <= 0) {
      return
    }
    const cached = pageCacheRef.current.get(pageIndex)
    if (cached) {
      setPageImage({ pageIndex, ...cached })
      setPageLoading(false)
      return
    }

    let cancelled = false
    setPageLoading(true)
    const dpr = Math.min(window.devicePixelRatio || 2, 2.5)
    const maxWidth = Math.min(1800, Math.round(window.innerWidth * dpr))

    void renderNativePdfPage(pdfId, pageIndex, maxWidth)
      .then((res) => {
        if (cancelled) {
          return
        }
        const entry = { dataUrl: res.dataUrl, width: res.width, height: res.height }
        const cache = pageCacheRef.current
        if (cache.size >= PDF_CACHE_LIMIT) {
          const oldestKey = cache.keys().next().value
          if (typeof oldestKey === 'number') {
            cache.delete(oldestKey)
          }
        }
        cache.set(pageIndex, entry)
        setPageImage({ pageIndex, ...entry })
        setPageLoading(false)
      })
      .catch(() => {
        if (!cancelled) {
          setPageLoading(false)
          setStatus('unavailable')
        }
      })

    return () => {
      cancelled = true
    }
  }, [hasNativePdf, pdfId, pageIndex, pageCount, status])

  // 翻页时自动回到页首
  useEffect(() => {
    if (pdfStageRef.current) {
      pdfStageRef.current.scrollTop = 0
    }
  }, [pageIndex])

  // 键盘翻页与缩放
  useEffect(() => {
    if (!hasNativePdf || status !== 'ready') {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        setPageIndex((curr) => Math.max(0, curr - 1))
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        setPageIndex((curr) => Math.min(pageCount - 1, curr + 1))
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        setZoom((curr) => clamp(Math.round((curr + 0.25) * 100) / 100, 1, 3))
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        setZoom((curr) => clamp(Math.round((curr - 0.25) * 100) / 100, 1, 3))
      } else if (event.key === '0') {
        event.preventDefault()
        setZoom(1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hasNativePdf, pageCount, status])

  const handleSave = async () => {
    if (saving) {
      return
    }
    setSaving(true)
    try {
      await runSaveFile(blob, file)
    } finally {
      setSaving(false)
    }
  }

  const handleOpenExternal = async () => {
    if (opening) {
      return
    }
    setOpening(true)
    try {
      await runOpenExternal(blob, file)
    } finally {
      setOpening(false)
    }
  }

  const goPrevPage = () => {
    if (pageIndex > 0) {
      triggerHaptic('light')
      setPageIndex((curr) => Math.max(0, curr - 1))
    }
  }

  const goNextPage = () => {
    if (pageIndex < pageCount - 1) {
      triggerHaptic('light')
      setPageIndex((curr) => Math.min(pageCount - 1, curr + 1))
    }
  }

  const currentPageNum = pageIndex + 1
  const pageLabel = tv('mediaViewerPdfPage', {
    page: currentPageNum,
    total: pageCount,
  })

  return (
    <div
      className={styles.sheetBackdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div className={clsx(styles.sheetPanel, styles.pdfPanel)}>
        <header className={styles.sheetHeader}>
          <div className={styles.sheetFileInfo}>
            <span className={styles.sheetFileIcon}>
              <FileIcon ext="PDF" />
            </span>
            <div className={styles.sheetFileText}>
              <div className={styles.sheetTitle} title={file.name}>
                {file.name}
              </div>
              <div className={styles.sheetSubtitle}>
                {['PDF', formatSize(file.size), hasNativePdf && pageCount > 0 ? pageLabel : null]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          </div>
          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.toolChip}
              disabled={saving}
              onClick={() => void handleSave()}
            >
              <IconDownloadOutline16 />
              <span className={styles.hideOnNarrow}>{tv('mediaViewerSaveFile')}</span>
            </button>
            <button
              type="button"
              className={styles.toolChip}
              disabled={opening}
              onClick={() => void handleOpenExternal()}
            >
              <IconExternalOpen16 />
              <span className={styles.hideOnNarrow}>{tv('mediaViewerOpenExternal')}</span>
            </button>
            <button
              type="button"
              className={styles.sheetCloseBtn}
              aria-label={tv('mediaViewerClose')}
              title={tv('mediaViewerClose')}
              onClick={onClose}
            >
              <IconCloseOutline16 />
            </button>
          </div>
        </header>

        <div
          ref={pdfStageRef}
          className={styles.pdfStage}
          onTouchStart={(event) => {
            if (hasNativePdf && zoom <= 1.01 && event.touches.length === 1) {
              swipeStartRef.current = {
                x: event.touches[0].clientX,
                y: event.touches[0].clientY,
              }
            } else {
              swipeStartRef.current = null
            }
          }}
          onTouchEnd={(event) => {
            const start = swipeStartRef.current
            swipeStartRef.current = null
            if (!start || event.changedTouches.length !== 1 || zoom > 1.01) {
              return
            }
            const dx = event.changedTouches[0].clientX - start.x
            const dy = event.changedTouches[0].clientY - start.y
            if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.4) {
              if (dx < 0) {
                goNextPage()
              } else {
                goPrevPage()
              }
            }
          }}
        >
          {status === 'loading' ? (
            <div className={styles.centerMessage}>
              <span className={styles.spinnerThemed} />
              <span>{tv('mediaViewerPdfLoading')}</span>
            </div>
          ) : status === 'unavailable' ? (
            <div className={styles.docFallbackBox}>
              <div className={styles.docHint}>
                <IconWarningOutline16 />
                <span>{tv('mediaViewerPdfUnavailable')}</span>
              </div>
              <div className={styles.docActions}>
                <Button variant="primary" size="m" disabled={opening} onClick={() => void handleOpenExternal()}>
                  {tv('mediaViewerOpenExternal')}
                </Button>
                <Button variant="outlined" size="m" disabled={saving} onClick={() => void handleSave()}>
                  {tv('mediaViewerSaveFile')}
                </Button>
              </div>
            </div>
          ) : hasNativePdf ? (
            <div className={styles.pdfNativeViewport}>
              {pageImage ? (
                <img
                  src={pageImage.dataUrl}
                  alt={`${file.name} - ${pageLabel}`}
                  className={styles.pdfPageImage}
                  style={{ width: `${Math.round(zoom * 100)}%` }}
                  draggable={false}
                  onDoubleClick={() => {
                    triggerHaptic('light')
                    setZoom((curr) => (curr > 1.05 ? 1 : 1.75))
                  }}
                />
              ) : null}
              {pageLoading ? (
                <div className={styles.pdfLoadingBadge}>
                  <span className={styles.spinnerThemed} />
                  <span>{tv('mediaViewerPdfLoading')}</span>
                </div>
              ) : null}
            </div>
          ) : desktopUrl ? (
            <iframe className={styles.pdfFrame} src={desktopUrl} title={file.name} />
          ) : null}
        </div>

        {hasNativePdf && status === 'ready' && pageCount > 0 ? (
          <footer className={styles.pdfFooter}>
            <div className={styles.pdfPager}>
              <button
                type="button"
                className={styles.toolChip}
                aria-label={tv('mediaViewerPrev')}
                disabled={pageIndex <= 0}
                onClick={goPrevPage}
              >
                <span className={styles.flipX}>
                  <IconChevronRightOutline14 />
                </span>
                <span className={styles.hideOnNarrow}>{tv('mediaViewerPrev')}</span>
              </button>
              <span className={styles.pdfPageBadge}>{pageLabel}</span>
              <button
                type="button"
                className={styles.toolChip}
                aria-label={tv('mediaViewerNext')}
                disabled={pageIndex >= pageCount - 1}
                onClick={goNextPage}
              >
                <span className={styles.hideOnNarrow}>{tv('mediaViewerNext')}</span>
                <IconChevronRightOutline14 />
              </button>
            </div>
            <div className={styles.toolbarGroup}>
              <button
                type="button"
                className={styles.toolChip}
                aria-label={tv('mediaViewerZoomOut')}
                disabled={zoom <= 1.01}
                onClick={() => {
                  triggerHaptic('light')
                  setZoom((curr) => clamp(Math.round((curr - 0.25) * 100) / 100, 1, 3))
                }}
              >
                <IconZoomOut16 />
              </button>
              <button
                type="button"
                className={styles.toolChip}
                aria-label={tv('mediaViewerZoomReset')}
                onClick={() => {
                  triggerHaptic('light')
                  setZoom(1)
                }}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className={styles.toolChip}
                aria-label={tv('mediaViewerZoomIn')}
                disabled={zoom >= 2.99}
                onClick={() => {
                  triggerHaptic('light')
                  setZoom((curr) => clamp(Math.round((curr + 0.25) * 100) / 100, 1, 3))
                }}
              >
                <IconZoomIn16 />
              </button>
            </div>
          </footer>
        ) : null}
      </div>
    </div>
  )
}

/** 模式 D：Office / 二进制文档信息卡片，以及本地原件缺失提示 */
const DocumentCardViewer = ({
  file,
  blob,
  missing,
  onClose,
}: {
  file: FileAttachment
  blob: Blob | null
  missing: boolean
  onClose: () => void
}) => {
  const tv = useViewerTranslate()
  const [saving, setSaving] = useState(false)
  const [opening, setOpening] = useState(false)
  const ext = getExtension(file.name)

  const handleOpenExternal = async () => {
    if (!blob || opening) {
      return
    }
    setOpening(true)
    try {
      await runOpenExternal(blob, file)
    } finally {
      setOpening(false)
    }
  }

  const handleSave = async () => {
    if (!blob || saving) {
      return
    }
    setSaving(true)
    try {
      await runSaveFile(blob, file)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={styles.sheetBackdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div className={styles.docCard}>
        <button
          type="button"
          className={clsx(styles.sheetCloseBtn, styles.docCardClose)}
          aria-label={tv('mediaViewerClose')}
          title={tv('mediaViewerClose')}
          onClick={onClose}
        >
          <IconCloseOutline16 />
        </button>

        <div className={styles.docHeroIcon}>
          <FileIcon ext={ext} />
        </div>

        <div className={styles.docFileName}>{file.name}</div>
        <div className={styles.docMetaRow}>
          {ext ? <span className={styles.docBadge}>{ext}</span> : null}
          <span className={styles.docSize}>{formatSize(file.size)}</span>
        </div>

        {missing || !blob ? (
          <div className={clsx(styles.docNotice, styles.docNoticeMissing)}>
            <IconWarningOutline16 />
            <span>{tv('mediaViewerFileMissing')}</span>
          </div>
        ) : (
          <>
            <p className={styles.docDescription}>{tv('mediaViewerDocPreviewHint')}</p>
            <div className={styles.docActions}>
              <Button
                variant="primary"
                size="l"
                block
                disabled={opening}
                onClick={() => void handleOpenExternal()}
              >
                <span className={styles.btnContent}>
                  <IconExternalOpen16 />
                  <span>{tv('mediaViewerOpenExternal')}</span>
                </span>
              </Button>
              <Button
                variant="outlined"
                size="l"
                block
                disabled={saving}
                onClick={() => void handleSave()}
              >
                <span className={styles.btnContent}>
                  <IconDownloadOutline16 />
                  <span>{tv('mediaViewerSaveFile')}</span>
                </span>
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** 全局媒体与文档查看器宿主（挂载于 App.tsx） */
export const MediaViewerHost = () => {
  const open = useMediaViewerStore((state) => state.open)
  const file = useMediaViewerStore((state) => state.file)
  const gallery = useMediaViewerStore((state) => state.gallery)
  const index = useMediaViewerStore((state) => state.index)
  const blobOverride = useMediaViewerStore((state) => {
    if (!state.file) {
      return null
    }
    if (state.blobOverrideFileId === state.file.id && state.blobOverride) {
      return state.blobOverride
    }
    return state.blobMap && Object.hasOwn(state.blobMap, state.file.id)
      ? state.blobMap[state.file.id]
      : null
  })

  const loaded = useActiveBlob(open ? file : null, blobOverride)

  // Android 返回键与桌面 Escape 统一关闭查看器
  useEffect(() => {
    if (!open) {
      return
    }
    const unregisterBack = registerBackHandler(() => {
      closeMediaViewer()
      return true
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMediaViewer()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      unregisterBack()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!open || !file) {
    return null
  }

  const renderContent = () => {
    if (loaded.status === 'loading') {
      return (
        <div
          className={styles.sheetBackdrop}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeMediaViewer()
            }
          }}
        >
          <span className={styles.spinnerLight} />
        </div>
      )
    }

    if (loaded.status === 'missing' || !loaded.blob) {
      return (
        <DocumentCardViewer file={file} blob={null} missing onClose={closeMediaViewer} />
      )
    }

    if (isImageFile(file, loaded.blob)) {
      return (
        <ImageLightbox
          file={file}
          blob={loaded.blob}
          galleryCount={gallery.length}
          galleryIndex={index}
          onPrev={() => stepGallery(-1)}
          onNext={() => stepGallery(1)}
          onClose={closeMediaViewer}
        />
      )
    }

    if (isPdfFile(file, loaded.blob)) {
      return <PdfViewer file={file} blob={loaded.blob} onClose={closeMediaViewer} />
    }

    if (isTextCodeFile(file, loaded.blob)) {
      return <TextCodeViewer file={file} blob={loaded.blob} onClose={closeMediaViewer} />
    }

    return (
      <DocumentCardViewer
        file={file}
        blob={loaded.blob}
        missing={false}
        onClose={closeMediaViewer}
      />
    )
  }

  return createPortal(
    <div
      className={styles.portal}
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      data-no-sider-swipe=""
    >
      {renderContent()}
    </div>,
    document.body
  )
}
