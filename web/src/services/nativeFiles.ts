import { createId } from '../utils/id.js'

export type ExportAction = 'save' | 'gallery' | 'open' | 'pdf_init'

export type ExportResult = {
  id: string
  status: string
  pageCount?: number
  message?: string
}

export type PdfPageResult = {
  id: string
  pageIndex: number
  pageCount: number
  dataUrl: string
  width: number
  height: number
  error?: string
}

type NativeExportEventDetail = {
  id?: unknown
  status?: unknown
  pageCount?: unknown
  message?: unknown
}

type NativePdfEventDetail = {
  id?: unknown
  pageIndex?: unknown
  pageCount?: unknown
  dataUrl?: unknown
  width?: unknown
  height?: unknown
  error?: unknown
}

/** 192KB（196,608 字节，整除 3）：每片 Base64 无 padding 拼接问题，单次内存占用 < 1MB。 */
const CHUNK_BYTES = 192 * 1024
const BINARY_SLICE = 0x8000
const SAVE_TIMEOUT_MS = 10 * 60 * 1000
const ACTION_TIMEOUT_MS = 60 * 1000
const PDF_RENDER_TIMEOUT_MS = 30 * 1000

const uint8ToBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += BINARY_SLICE) {
    const sub = bytes.subarray(offset, offset + BINARY_SLICE)
    binary += String.fromCharCode(...sub)
  }
  return btoa(binary)
}

const ensureTypedBlob = (blob: Blob, mimeType: string): Blob =>
  mimeType && blob.type !== mimeType ? new Blob([blob], { type: mimeType }) : blob

const downloadBlobInBrowser = (blob: Blob, name: string, mimeType: string): ExportResult => {
  const url = URL.createObjectURL(ensureTypedBlob(blob, mimeType))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.rel = 'noopener'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return { id: createId(), status: 'saved' }
}

/** 当前环境是否具备 Android 原生分片流式文件桥接 */
export const supportsNativeFileBridge = (): boolean =>
  typeof window !== 'undefined' &&
  Boolean(
    window.AndroidBridge?.exportBegin &&
      window.AndroidBridge.exportChunk &&
      window.AndroidBridge.exportFinish
  )

/** 当前环境是否支持 Android 原生 PdfRenderer 分页渲染 */
export const supportsNativePdf = (): boolean =>
  supportsNativeFileBridge() &&
  Boolean(window.AndroidBridge?.renderPdfPage && window.AndroidBridge.closePdf)

/**
 * 通过 Android 原生分片通道流式传输大文件：
 * exportBegin → 按 192KB 分片循环 exportChunk → exportFinish，监听 quovia-export 返回最终状态；
 * 任一步骤异常自动调用 exportCancel 清理临时文件。
 */
export const streamBlobToAndroid = async (
  blob: Blob,
  name: string,
  mimeType: string,
  action: ExportAction
): Promise<ExportResult> => {
  const bridge = typeof window !== 'undefined' ? window.AndroidBridge : undefined
  if (!bridge?.exportBegin || !bridge.exportChunk || !bridge.exportFinish) {
    throw new Error('Android chunked file bridge is unavailable')
  }
  const id = createId()
  if (!bridge.exportBegin(id, name, mimeType)) {
    throw new Error('Failed to begin native file export')
  }
  let finished = false
  try {
    for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
      const end = Math.min(offset + CHUNK_BYTES, blob.size)
      const buffer = await blob.slice(offset, end).arrayBuffer()
      const base64Chunk = uint8ToBase64(new Uint8Array(buffer))
      if (!bridge.exportChunk(id, base64Chunk)) {
        throw new Error('Failed to stream native file chunk')
      }
    }
    const result = await new Promise<ExportResult>((resolve, reject) => {
      const timeoutMs = action === 'save' ? SAVE_TIMEOUT_MS : ACTION_TIMEOUT_MS
      const cleanup = () => {
        window.removeEventListener('quovia-export', onEvent)
        window.clearTimeout(timer)
      }
      const onEvent = (event: Event) => {
        const detail = (event as CustomEvent<NativeExportEventDetail>).detail
        if (!detail || detail.id !== id) {
          return
        }
        finished = true
        cleanup()
        resolve({
          id,
          status: typeof detail.status === 'string' ? detail.status : 'error',
          ...(typeof detail.pageCount === 'number' ? { pageCount: detail.pageCount } : {}),
          ...(typeof detail.message === 'string' ? { message: detail.message } : {}),
        })
      }
      const timer = window.setTimeout(() => {
        cleanup()
        reject(new Error('Native file export timed out'))
      }, timeoutMs)

      window.addEventListener('quovia-export', onEvent)
      try {
        bridge.exportFinish?.(id, action)
      } catch (error) {
        cleanup()
        reject(error)
      }
    })
    return result
  } catch (error) {
    if (!finished) {
      try {
        bridge.exportCancel?.(id)
      } catch {
        // 忽略清理失败
      }
    }
    throw error
  }
}

/** 保存任意文件：Android 走分片 SAF 保存器（旧版降级 saveDownload），桌面浏览器触发下载。 */
export const saveFileSmart = async (
  blob: Blob,
  name: string,
  mimeType = blob.type || 'application/octet-stream'
): Promise<ExportResult> => {
  if (supportsNativeFileBridge()) {
    return streamBlobToAndroid(blob, name, mimeType, 'save')
  }
  const legacySave = typeof window !== 'undefined' ? window.AndroidBridge?.saveDownload : undefined
  if (legacySave) {
    const buffer = await blob.arrayBuffer()
    legacySave(name, uint8ToBase64(new Uint8Array(buffer)))
    return { id: createId(), status: 'saved' }
  }
  return downloadBlobInBrowser(blob, name, mimeType)
}

/** 保存图片到系统相册：Android 走 MediaStore 免权限分片写入，桌面浏览器优雅降级下载。 */
export const saveImageToGallery = async (
  blob: Blob,
  name: string,
  mimeType = blob.type || 'image/png'
): Promise<ExportResult> => {
  if (supportsNativeFileBridge()) {
    return streamBlobToAndroid(blob, name, mimeType, 'gallery')
  }
  return saveFileSmart(blob, name, mimeType)
}

/** 调用系统应用打开文档：Android 走 FileProvider + ACTION_VIEW，桌面浏览器新标签打开或降级下载。 */
export const openDocumentExternally = async (
  blob: Blob,
  name: string,
  mimeType = blob.type || 'application/octet-stream'
): Promise<ExportResult> => {
  if (supportsNativeFileBridge()) {
    return streamBlobToAndroid(blob, name, mimeType, 'open')
  }
  const url = URL.createObjectURL(ensureTypedBlob(blob, mimeType))
  const opened = window.open(url, '_blank', 'noopener,noreferrer')
  if (!opened) {
    URL.revokeObjectURL(url)
    return downloadBlobInBrowser(blob, name, mimeType)
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return { id: createId(), status: 'saved' }
}

/** 初始化 Android 原生 PdfRenderer 预览，返回句柄 id 与总页数。 */
export const initNativePdfPreview = async (
  blob: Blob,
  name: string
): Promise<{ id: string; pageCount: number }> => {
  if (!supportsNativePdf()) {
    throw new Error('Native PDF preview is unavailable')
  }
  const result = await streamBlobToAndroid(blob, name, 'application/pdf', 'pdf_init')
  if (result.status !== 'ready' || typeof result.pageCount !== 'number') {
    closeNativePdf(result.id)
    throw new Error(result.message || 'Failed to initialize native PDF preview')
  }
  return { id: result.id, pageCount: result.pageCount }
}

/** 渲染 Android 原生 PDF 指定页（0-indexed），返回 DataURL 与尺寸。 */
export const renderNativePdfPage = (
  id: string,
  pageIndex: number,
  maxWidth = 1280
): Promise<PdfPageResult> =>
  new Promise<PdfPageResult>((resolve, reject) => {
    const render = typeof window !== 'undefined' ? window.AndroidBridge?.renderPdfPage : undefined
    if (!render) {
      reject(new Error('Native PDF renderer is unavailable'))
      return
    }
    const safeWidth = Math.max(240, Math.min(1800, Math.round(maxWidth)))
    const cleanup = () => {
      window.removeEventListener('quovia-pdf', onEvent)
      window.clearTimeout(timer)
    }
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<NativePdfEventDetail>).detail
      if (!detail || detail.id !== id || detail.pageIndex !== pageIndex) {
        return
      }
      cleanup()
      const error = typeof detail.error === 'string' && detail.error ? detail.error : undefined
      const dataUrl = typeof detail.dataUrl === 'string' ? detail.dataUrl : ''
      if (error || !dataUrl) {
        reject(new Error(error || 'Failed to render PDF page'))
        return
      }
      resolve({
        id,
        pageIndex,
        pageCount: typeof detail.pageCount === 'number' ? detail.pageCount : 0,
        dataUrl,
        width: typeof detail.width === 'number' ? detail.width : 0,
        height: typeof detail.height === 'number' ? detail.height : 0,
      })
    }
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('Native PDF page render timed out'))
    }, PDF_RENDER_TIMEOUT_MS)

    window.addEventListener('quovia-pdf', onEvent)
    try {
      render(id, pageIndex, safeWidth)
    } catch (error) {
      cleanup()
      reject(error)
    }
  })

/** 关闭 Android 原生 PdfRenderer 并释放临时文件。 */
export const closeNativePdf = (id: string): void => {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.AndroidBridge?.closePdf?.(id)
  } catch {
    // 忽略关闭异常
  }
}

/** 将当前对话导出为矢量 PDF：Android 调原生 PrintManager，桌面浏览器调系统打印对话框。 */
export const printChatAsPdf = (title: string): void => {
  if (typeof window === 'undefined') {
    return
  }
  const safeTitle = title.trim() || 'Quovia'
  if (window.AndroidBridge?.printCurrentChat) {
    window.AndroidBridge.printCurrentChat(safeTitle)
    return
  }
  const previousTitle = document.title
  document.title = safeTitle
  let restored = false
  const restore = () => {
    if (restored) {
      return
    }
    restored = true
    document.title = previousTitle
    window.removeEventListener('afterprint', restore)
  }
  window.addEventListener('afterprint', restore, { once: true })
  try {
    window.print()
  } finally {
    window.setTimeout(restore, 1000)
  }
}
