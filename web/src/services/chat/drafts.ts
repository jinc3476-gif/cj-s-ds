import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import {
  cancelUpload,
  isImage,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import type { FileAttachment } from './types.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  isImage: boolean
  previewUrl: string | null
}

type Draft = { text: string; attachments: DraftAttachment[] }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

const STORAGE_KEY = 'quovia:drafts:v1'
const HOME_STORAGE_ID = '__quovia_home__'
const MAX_PERSISTED_DRAFTS = 30
const PERSIST_DEBOUNCE_MS = 200

type PersistedDraftEntry = {
  text: string
  updatedAt: number
}

const toStorageKey = (sessionId: string | null): string => sessionId ?? HOME_STORAGE_ID
const fromStorageKey = (key: string): string | null => (key === HOME_STORAGE_ID ? null : key)

const textDraftMeta = new Map<string, PersistedDraftEntry>()
let persistTimer: number | undefined

const readPersistedDrafts = (): Map<string | null, Draft> => {
  const restored = new Map<string | null, Draft>()
  if (typeof localStorage === 'undefined') {
    return restored
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return restored
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return restored
    }
    const entries: [string, PersistedDraftEntry][] = []
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') {
        if (value.length > 0) {
          entries.push([key, { text: value, updatedAt: 0 }])
        }
      } else if (typeof value === 'object' && value !== null) {
        const record = value as Record<string, unknown>
        if (typeof record.text === 'string' && record.text.length > 0) {
          const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : 0
          entries.push([key, { text: record.text, updatedAt }])
        }
      }
    }
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    for (const [key, entry] of entries.slice(0, MAX_PERSISTED_DRAFTS)) {
      textDraftMeta.set(key, entry)
      restored.set(fromStorageKey(key), { text: entry.text, attachments: [] })
    }
  } catch {
    // 本地存储不可用或内容损坏时回退为空草稿
  }
  return restored
}

const writePersistedDraftsNow = () => {
  if (persistTimer !== undefined) {
    window.clearTimeout(persistTimer)
    persistTimer = undefined
  }
  if (typeof localStorage === 'undefined') {
    return
  }
  try {
    if (textDraftMeta.size === 0) {
      localStorage.removeItem(STORAGE_KEY)
      return
    }
    const entries = [...textDraftMeta.entries()]
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_PERSISTED_DRAFTS)
    if (entries.length < textDraftMeta.size) {
      textDraftMeta.clear()
      for (const [key, value] of entries) {
        textDraftMeta.set(key, value)
      }
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // 忽略配额或隐私模式写入失败
  }
}

const schedulePersistDrafts = () => {
  if (typeof window === 'undefined') {
    return
  }
  if (persistTimer !== undefined) {
    window.clearTimeout(persistTimer)
  }
  persistTimer = window.setTimeout(writePersistedDraftsNow, PERSIST_DEBOUNCE_MS)
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const flushIfPending = () => {
    if (persistTimer !== undefined) {
      writePersistedDraftsNow()
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushIfPending()
    }
  })
  window.addEventListener('pagehide', flushIfPending)
}

/** 纯文本草稿防抖持久化到 localStorage（上限 30 条），附件仅存内存；null 是新对话的草稿。 */
export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: readPersistedDrafts(),
}))

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length > 0) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) => {
  updateDraft(sessionId, (draft) => ({ ...draft, text }))
  const key = toStorageKey(sessionId)
  if (text.length > 0) {
    textDraftMeta.set(key, { text, updatedAt: Date.now() })
  } else {
    textDraftMeta.delete(key)
  }
  schedulePersistDrafts()
}

const upload = (attachment: DraftAttachment, apiKey: string) => {
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/** 整批校验通过后才创建预览和开始上传。 */
export const addDraftFiles = (
  sessionId: string | null,
  files: File[],
  apiKey: string
): TranslationMessage | null => {
  if (files.length === 0) {
    return null
  }
  const error = validateFiles(files, getDraft(sessionId).attachments.length)
  if (error) {
    return error
  }
  const added = files.map((file): DraftAttachment => {
    const image = isImage(resolveMimeType(file))
    return {
      id: createId(),
      file,
      isImage: image,
      previewUrl: image ? URL.createObjectURL(file) : null,
    }
  })
  updateDraft(sessionId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  added.forEach((attachment) => upload(attachment, apiKey))
  return null
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  apiKey: string
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment) {
    upload(attachment, apiKey)
  }
}

/** 发送按钮和实际提交共用规则：有内容，且全部附件已上传成功。 */
export const prepareDraftMessage = (draft: Draft, tasks: Record<string, UploadTask>) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { serverId: string; blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    if (task?.status !== 'done' || !task.serverId) {
      return null
    }
    files.push({
      id: attachment.id,
      serverId: task.serverId,
      name: attachment.file.name,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  return { text, files }
}

const releaseAttachment = (attachment: DraftAttachment, cancel: boolean) => {
  if (cancel) {
    cancelUpload(attachment.id)
  }
  if (attachment.previewUrl) {
    URL.revokeObjectURL(attachment.previewUrl)
  }
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  releaseAttachment(attachment, true)
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 发送成功后原件与 serverId 已交给会话，释放预览但保留上传完成态。 */
export const clearSentDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, false))
  updateDraft(sessionId, () => EMPTY_DRAFT)
  textDraftMeta.delete(toStorageKey(sessionId))
  writePersistedDraftsNow()
}

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, true))
  updateDraft(sessionId, () => EMPTY_DRAFT)
  textDraftMeta.delete(toStorageKey(sessionId))
  writePersistedDraftsNow()
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach((attachment) => releaseAttachment(attachment, true))
  }
  useDrafts.setState({ drafts: new Map() })
  textDraftMeta.clear()
  writePersistedDraftsNow()
}
