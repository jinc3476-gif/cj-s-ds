import clsx from 'clsx'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { isTranslationKey, useTranslate, type TranslationParams } from '../../i18n/index.js'
import { ApiError } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import {
  cleanLocalOrphans,
  deleteCloudFilesBatch,
  deleteSingleCloudFile,
  fetchAllCloudFiles,
  getLocalStorageTotalBytes,
  loadLocalStorageInventory,
  parseCloudFileTimestamp,
  pruneLocalAttachmentsOlderThan,
  rebuildLocalSearchIndex,
  reclassifyCloudSnapshot,
  summarizeCloudFiles,
  type CloudDeleteProgress,
  type CloudFileItem,
  type CloudFilesSnapshot,
  type LocalStorageInventory,
} from '../../services/chat/storageStats.js'
import { triggerHaptic } from '../../services/haptics.js'
import { useSettings } from '../../services/settings.js'
import { formatDate } from '../../utils/format.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconRefreshOutline16, IconTrashOutline16, IconWarningOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { Tooltip } from '../base/Tooltip.js'
import { FileIcon } from '../files/FileIcon.js'
import { openSettings } from './settingsDialogState.js'
import styles from './StorageCenter.module.css'

type StorageTab = 'local' | 'cloud'

type StorageI18nKey =
  | 'storageCenterTitle'
  | 'storageTabLocal'
  | 'storageTabCloud'
  | 'storageTotalUsed'
  | 'storageCategoryChats'
  | 'storageCategoryImages'
  | 'storageCategoryDocs'
  | 'storageCategoryOrphans'
  | 'storageCleanOrphans'
  | 'storageCleanOrphansDone'
  | 'storagePruneOld'
  | 'storagePruneOldDesc'
  | 'storagePruneOldConfirm'
  | 'storagePruneOldDone'
  | 'storageRebuildIndex'
  | 'storageRebuildIndexDone'
  | 'storageNothingToClean'
  | 'cloudFilesRefresh'
  | 'cloudFilesLoading'
  | 'cloudFilesEmpty'
  | 'cloudFilesNeedKey'
  | 'cloudFilesLoadFailed'
  | 'cloudFilesTotal'
  | 'cloudFilesInProject'
  | 'cloudFilesInChat'
  | 'cloudFilesUnreferenced'
  | 'cloudFilesCleanUnused'
  | 'cloudFilesCleanUnusedConfirm'
  | 'cloudFilesDeleteConfirm'
  | 'cloudFilesDeletedCount'
  | 'cloudFilesDeleteFailed'
  | 'cloudFilesProtectedHint'

const FALLBACK_ZH: Record<StorageI18nKey, string> = {
  storageCenterTitle: '存储与云端文件',
  storageTabLocal: '本机存储',
  storageTabCloud: 'DeepSeek 云端文件',
  storageTotalUsed: '本机总占用',
  storageCategoryChats: '对话文本',
  storageCategoryImages: '图片原件',
  storageCategoryDocs: '文档与知识库',
  storageCategoryOrphans: '孤立残留',
  storageCleanOrphans: '清理孤立残留',
  storageCleanOrphansDone: '已清理 {count} 个孤立文件，释放 {size}',
  storagePruneOld: '清理 30 天前大附件',
  storagePruneOldDesc: '仅清除旧会话本地附件缓存，保留聊天文字与项目知识库文件',
  storagePruneOldConfirm:
    '将删除 30 天前未更新会话的本地附件原件，聊天文字记录与所有项目知识库文件将被完整保留。确定继续吗？',
  storagePruneOldDone: '已清理 {count} 个旧附件，释放 {size}',
  storageRebuildIndex: '重建全文搜索索引',
  storageRebuildIndexDone: '已重建 {count} 个对话的搜索索引',
  storageNothingToClean: '暂无可清理项',
  cloudFilesRefresh: '刷新',
  cloudFilesLoading: '正在加载云端文件…',
  cloudFilesEmpty: '云端暂无已上传文件',
  cloudFilesNeedKey: '请先在「账号管理」中配置 DeepSeek API Key，即可管理云端已上传文件。',
  cloudFilesLoadFailed: '云端文件加载失败：{message}',
  cloudFilesTotal: '共 {count} 个文件 · {size}',
  cloudFilesInProject: '项目知识库（保护）',
  cloudFilesInChat: '对话使用中',
  cloudFilesUnreferenced: '未引用',
  cloudFilesCleanUnused: '一键清理未引用文件',
  cloudFilesCleanUnusedConfirm:
    '将从 DeepSeek 云端永久删除 {count} 个未引用文件（共 {size}）。项目知识库保护文件与对话使用中的文件不受影响，确认清理吗？',
  cloudFilesDeleteConfirm: '确定从 DeepSeek 云端永久删除「{name}」吗？此操作无法撤销。',
  cloudFilesDeletedCount: '已从云端删除 {count} 个文件',
  cloudFilesDeleteFailed: '部分或全部云端文件删除失败，请稍后重试',
  cloudFilesProtectedHint: '项目知识库文件受保护，如需删除请先从对应项目中移除',
}

const FALLBACK_EN: Record<StorageI18nKey, string> = {
  storageCenterTitle: 'Storage & Cloud Files',
  storageTabLocal: 'Local Storage',
  storageTabCloud: 'DeepSeek Cloud Files',
  storageTotalUsed: 'Local storage used',
  storageCategoryChats: 'Chat text',
  storageCategoryImages: 'Images',
  storageCategoryDocs: 'Docs & knowledge',
  storageCategoryOrphans: 'Orphan files',
  storageCleanOrphans: 'Clean orphan files',
  storageCleanOrphansDone: 'Removed {count} orphan file(s), freed {size}',
  storagePruneOld: 'Prune attachments older than 30 days',
  storagePruneOldDesc:
    'Clears cached old attachments while keeping chat text and project knowledge files',
  storagePruneOldConfirm:
    'Local attachment files from chats inactive for over 30 days will be removed. All chat text and project knowledge files are preserved. Continue?',
  storagePruneOldDone: 'Pruned {count} old attachment(s), freed {size}',
  storageRebuildIndex: 'Rebuild full-text search index',
  storageRebuildIndexDone: 'Rebuilt search index for {count} chat(s)',
  storageNothingToClean: 'Nothing to clean',
  cloudFilesRefresh: 'Refresh',
  cloudFilesLoading: 'Loading cloud files…',
  cloudFilesEmpty: 'No uploaded files in DeepSeek cloud',
  cloudFilesNeedKey: 'Configure your DeepSeek API Key in Account settings to manage cloud files.',
  cloudFilesLoadFailed: 'Failed to load cloud files: {message}',
  cloudFilesTotal: '{count} files · {size}',
  cloudFilesInProject: 'Project knowledge (Protected)',
  cloudFilesInChat: 'In chat',
  cloudFilesUnreferenced: 'Unreferenced',
  cloudFilesCleanUnused: 'Clean unreferenced files',
  cloudFilesCleanUnusedConfirm:
    'Permanently delete {count} unreferenced file(s) ({size}) from DeepSeek cloud? Project knowledge and in-chat files will remain untouched.',
  cloudFilesDeleteConfirm:
    'Permanently delete "{name}" from DeepSeek cloud? This cannot be undone.',
  cloudFilesDeletedCount: 'Deleted {count} file(s) from cloud',
  cloudFilesDeleteFailed: 'Failed to delete cloud file(s). Please try again.',
  cloudFilesProtectedHint: 'Protected by project knowledge base. Remove it from the project first.',
}

const formatTemplate = (template: string, params?: TranslationParams): string =>
  template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : placeholder
  })

const useStorageTranslate = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return useCallback(
    (key: StorageI18nKey, params?: TranslationParams): string => {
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

const showStorageToast = (key: StorageI18nKey, params?: TranslationParams, isError = false) => {
  const rawKey: string = key
  if (isTranslationKey(rawKey)) {
    showToast(isError ? { key: rawKey, params, type: 'error' } : { key: rawKey, params })
    return
  }
  const locale = useSettings.getState().locale
  const table = locale === 'en-US' ? FALLBACK_EN : FALLBACK_ZH
  showToast(formatTemplate(table[key], params))
}

const PRUNE_DAYS = 30

const safeFormatSize = (bytes: number): string => formatSize(Math.max(0, Math.round(bytes || 0)))

const formatCloudDate = (createdAt: string): string => {
  const ts = parseCloudFileTimestamp(createdAt)
  if (!ts) {
    return ''
  }
  return formatDate(ts) ?? ''
}

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError'

type InlineNotice = {
  text: string
  tone: 'success' | 'error' | 'muted'
}

const LocalDriveIcon = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <ellipse cx="12" cy="5" rx="9" ry="3" />
    <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
    <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
  </svg>
)

const CloudIcon = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
  </svg>
)

const LockShieldIcon = ({ size = 14 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="11" width="16" height="10" rx="2.5" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
)

/** 本机存储透视与 DeepSeek 云端文件清理中心（双分段 Tab） */
export const StorageCenter = ({
  disabled = false,
  refreshKey = 0,
}: {
  /** 外部批量历史导入/清空进行中时禁用本地清理操作 */
  disabled?: boolean
  /** 历史导入或清空完成后递增，自动刷新存储盘点与云端引用状态 */
  refreshKey?: number
}) => {
  const tBase = useTranslate()
  const t = useStorageTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const tabIdPrefix = useId()

  const [activeTab, setActiveTab] = useState<StorageTab>('local')

  // ---------- Tab 1：本机存储状态 ----------
  const [inventory, setInventory] = useState<LocalStorageInventory | null>(null)
  const [localLoading, setLocalLoading] = useState(true)
  const [localError, setLocalError] = useState<string | null>(null)
  const [localAction, setLocalAction] = useState<'orphans' | 'prune' | 'reindex' | null>(null)
  const [orphanNotice, setOrphanNotice] = useState<InlineNotice | null>(null)
  const [pruneNotice, setPruneNotice] = useState<InlineNotice | null>(null)
  const [reindexNotice, setReindexNotice] = useState<InlineNotice | null>(null)
  const [pruneConfirmOpen, setPruneConfirmOpen] = useState(false)

  // ---------- Tab 2：云端文件状态 ----------
  const [cloudSnapshot, setCloudSnapshot] = useState<CloudFilesSnapshot | null>(null)
  const [cloudLoadedKey, setCloudLoadedKey] = useState<string | null>(null)
  const [cloudLoading, setCloudLoading] = useState(false)
  const [cloudError, setCloudError] = useState<string | null>(null)
  const [cloudNotice, setCloudNotice] = useState<InlineNotice | null>(null)
  const [cleanUnusedOpen, setCleanUnusedOpen] = useState(false)
  const [batchDeleting, setBatchDeleting] = useState(false)
  const [batchProgress, setBatchProgress] = useState<CloudDeleteProgress | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CloudFileItem | null>(null)
  const [deletingSingleId, setDeletingSingleId] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const cloudAbortRef = useRef<AbortController | null>(null)
  const localSeqRef = useRef(0)
  const localTabRef = useRef<HTMLButtonElement>(null)
  const cloudTabRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cloudAbortRef.current?.abort()
    }
  }, [])

  const refreshLocal = useCallback(async () => {
    const seq = ++localSeqRef.current
    setLocalLoading(true)
    setLocalError(null)
    try {
      const next = await loadLocalStorageInventory()
      if (!mountedRef.current || seq !== localSeqRef.current) {
        return
      }
      setInventory(next)
      // 本地会话/项目发生变更后，若云端列表已加载则同步刷新每条文件的本地引用标记（含当前未发送草稿保护）
      setCloudSnapshot((prev) => (prev ? reclassifyCloudSnapshot(prev, next) : prev))
    } catch (cause) {
      if (!mountedRef.current || seq !== localSeqRef.current) {
        return
      }
      setLocalError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current && seq === localSeqRef.current) {
        setLocalLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void refreshLocal()
  }, [refreshLocal, refreshKey])

  const loadCloud = useCallback(
    async (key: string) => {
      if (!key) {
        return
      }
      cloudAbortRef.current?.abort()
      const controller = new AbortController()
      cloudAbortRef.current = controller
      setCloudLoading(true)
      setCloudError(null)
      setCloudNotice(null)
      try {
        const snapshot = await fetchAllCloudFiles(key, controller.signal)
        if (!mountedRef.current || controller.signal.aborted) {
          return
        }
        setCloudSnapshot(snapshot)
        setCloudLoadedKey(key)
      } catch (cause) {
        if (!mountedRef.current || controller.signal.aborted || isAbortError(cause)) {
          return
        }
        const kind = classifyApiError(cause)
        if (kind === 'unauthorized') {
          setCloudError(tBase('apiKeyInvalid'))
        } else if (kind === 'network') {
          setCloudError(tBase('commonNetworkErrorToast'))
        } else {
          const message =
            cause instanceof ApiError && cause.localMessage
              ? tBase(cause.localMessage.key, cause.localMessage.params)
              : cause instanceof Error
                ? cause.message
                : String(cause)
          setCloudError(t('cloudFilesLoadFailed', { message }))
        }
      } finally {
        if (mountedRef.current && cloudAbortRef.current === controller) {
          setCloudLoading(false)
        }
      }
    },
    [t, tBase]
  )

  // API Key 变更或清空时重置云端缓存
  useEffect(() => {
    if (cloudLoadedKey && cloudLoadedKey !== apiKey) {
      cloudAbortRef.current?.abort()
      setCloudSnapshot(null)
      setCloudLoadedKey(null)
      setCloudError(null)
      setCloudNotice(null)
    }
  }, [apiKey, cloudLoadedKey])

  // 切换到云端 Tab 且已配置 Key 时自动加载一次
  useEffect(() => {
    if (
      activeTab === 'cloud' &&
      apiKey &&
      cloudLoadedKey !== apiKey &&
      !cloudLoading &&
      !cloudError
    ) {
      void loadCloud(apiKey)
    }
  }, [activeTab, apiKey, cloudLoadedKey, cloudLoading, cloudError, loadCloud])

  const localBusy = disabled || localAction !== null
  const cloudBusy = cloudLoading || batchDeleting || deletingSingleId !== null

  // ---------- 本地动作处理 ----------
  const handleCleanOrphans = async () => {
    if (localBusy || !inventory || inventory.orphanFileCount === 0) {
      return
    }
    setLocalAction('orphans')
    setOrphanNotice(null)
    try {
      const result = await cleanLocalOrphans()
      if (!mountedRef.current) {
        return
      }
      if (result.removedCount === 0) {
        setOrphanNotice({ text: t('storageNothingToClean'), tone: 'muted' })
      } else {
        const size = safeFormatSize(result.freedBytes)
        setOrphanNotice({
          text: t('storageCleanOrphansDone', { count: result.removedCount, size }),
          tone: 'success',
        })
        showStorageToast('storageCleanOrphansDone', { count: result.removedCount, size })
        triggerHaptic('confirm')
      }
      await refreshLocal()
    } catch (cause) {
      if (!mountedRef.current) {
        return
      }
      setOrphanNotice({
        text: cause instanceof Error ? cause.message : tBase('unknownError'),
        tone: 'error',
      })
      triggerHaptic('reject')
    } finally {
      if (mountedRef.current) {
        setLocalAction(null)
      }
    }
  }

  const handleConfirmPrune = async () => {
    if (localBusy) {
      return
    }
    setLocalAction('prune')
    setPruneNotice(null)
    try {
      const result = await pruneLocalAttachmentsOlderThan(PRUNE_DAYS)
      if (!mountedRef.current) {
        return
      }
      setPruneConfirmOpen(false)
      if (result.removedCount === 0) {
        setPruneNotice({ text: t('storageNothingToClean'), tone: 'muted' })
        showStorageToast('storageNothingToClean')
      } else {
        const size = safeFormatSize(result.freedBytes)
        setPruneNotice({
          text: t('storagePruneOldDone', { count: result.removedCount, size }),
          tone: 'success',
        })
        showStorageToast('storagePruneOldDone', { count: result.removedCount, size })
        triggerHaptic('confirm')
      }
      await refreshLocal()
    } catch (cause) {
      if (!mountedRef.current) {
        return
      }
      setPruneConfirmOpen(false)
      setPruneNotice({
        text: cause instanceof Error ? cause.message : tBase('unknownError'),
        tone: 'error',
      })
      triggerHaptic('reject')
    } finally {
      if (mountedRef.current) {
        setLocalAction(null)
      }
    }
  }

  const handleRebuildIndex = async () => {
    if (localBusy || !inventory) {
      return
    }
    setLocalAction('reindex')
    setReindexNotice(null)
    try {
      const count = await rebuildLocalSearchIndex()
      if (!mountedRef.current) {
        return
      }
      setReindexNotice({
        text: t('storageRebuildIndexDone', { count }),
        tone: 'success',
      })
      showStorageToast('storageRebuildIndexDone', { count })
      triggerHaptic('confirm')
      await refreshLocal()
    } catch (cause) {
      if (!mountedRef.current) {
        return
      }
      setReindexNotice({
        text: cause instanceof Error ? cause.message : tBase('unknownError'),
        tone: 'error',
      })
      triggerHaptic('reject')
    } finally {
      if (mountedRef.current) {
        setLocalAction(null)
      }
    }
  }

  // ---------- 云端动作处理 ----------
  const unusedCloudFiles = useMemo(
    () => (cloudSnapshot ? cloudSnapshot.files.filter((item) => item.usage === 'unused') : []),
    [cloudSnapshot]
  )

  const handleConfirmCleanUnused = async () => {
    if (!apiKey || batchDeleting || unusedCloudFiles.length === 0) {
      return
    }
    const targetIds = unusedCloudFiles.map((item) => item.id)
    setBatchDeleting(true)
    setBatchProgress({
      completed: 0,
      total: targetIds.length,
      succeeded: 0,
      failed: 0,
      currentFileId: '',
    })
    setCloudNotice(null)
    try {
      const result = await deleteCloudFilesBatch(apiKey, targetIds, (progress) => {
        if (mountedRef.current) {
          setBatchProgress(progress)
        }
      })
      if (!mountedRef.current) {
        return
      }
      const deletedSet = new Set(result.succeededIds)
      if (deletedSet.size > 0) {
        setCloudSnapshot((prev) =>
          prev
            ? summarizeCloudFiles(
                prev.files.filter((file) => !deletedSet.has(file.id)),
                prev.truncated
              )
            : prev
        )
      }
      setCleanUnusedOpen(false)
      if (result.succeededCount > 0 && result.failedCount === 0) {
        setCloudNotice({
          text: t('cloudFilesDeletedCount', { count: result.succeededCount }),
          tone: 'success',
        })
        showStorageToast('cloudFilesDeletedCount', { count: result.succeededCount })
        triggerHaptic('confirm')
      } else if (result.succeededCount > 0 && result.failedCount > 0) {
        const msg = `${t('cloudFilesDeletedCount', { count: result.succeededCount })} · ${t('cloudFilesDeleteFailed')}`
        setCloudNotice({ text: msg, tone: 'error' })
        showStorageToast('cloudFilesDeleteFailed', undefined, true)
        triggerHaptic('reject')
      } else {
        setCloudNotice({ text: t('cloudFilesDeleteFailed'), tone: 'error' })
        showStorageToast('cloudFilesDeleteFailed', undefined, true)
        triggerHaptic('reject')
      }
    } finally {
      if (mountedRef.current) {
        setBatchDeleting(false)
        setBatchProgress(null)
      }
    }
  }

  const handleConfirmDeleteSingle = async () => {
    if (!apiKey || !deleteTarget || deletingSingleId) {
      return
    }
    // 兜底防御：项目知识库保护文件绝不允许删除
    if (deleteTarget.usage === 'project') {
      setDeleteTarget(null)
      showStorageToast('cloudFilesProtectedHint')
      return
    }
    const targetId = deleteTarget.id
    setDeletingSingleId(targetId)
    setCloudNotice(null)
    try {
      await deleteSingleCloudFile(apiKey, targetId)
      if (!mountedRef.current) {
        return
      }
      setCloudSnapshot((prev) =>
        prev
          ? summarizeCloudFiles(
              prev.files.filter((file) => file.id !== targetId),
              prev.truncated
            )
          : prev
      )
      setDeleteTarget(null)
      setCloudNotice({ text: t('cloudFilesDeletedCount', { count: 1 }), tone: 'success' })
      showStorageToast('cloudFilesDeletedCount', { count: 1 })
      triggerHaptic('confirm')
    } catch {
      if (!mountedRef.current) {
        return
      }
      setCloudNotice({ text: t('cloudFilesDeleteFailed'), tone: 'error' })
      showStorageToast('cloudFilesDeleteFailed', undefined, true)
      triggerHaptic('reject')
    } finally {
      if (mountedRef.current) {
        setDeletingSingleId(null)
      }
    }
  }

  // ---------- 本地分布计算 ----------
  const totalBytes = inventory ? getLocalStorageTotalBytes(inventory) : 0
  const categories = useMemo(
    () =>
      inventory
        ? ([
            {
              id: 'chats',
              label: t('storageCategoryChats'),
              bytes: Math.max(0, inventory.textBytes),
              count: inventory.sessionCount,
              toneClass: styles.segChats,
              dotClass: styles.dotChats,
            },
            {
              id: 'images',
              label: t('storageCategoryImages'),
              bytes: Math.max(0, inventory.imageBytes),
              count: inventory.imageCount,
              toneClass: styles.segImages,
              dotClass: styles.dotImages,
            },
            {
              id: 'docs',
              label: t('storageCategoryDocs'),
              bytes: Math.max(0, inventory.documentBytes),
              count: inventory.documentCount,
              toneClass: styles.segDocs,
              dotClass: styles.dotDocs,
            },
            {
              id: 'orphans',
              label: t('storageCategoryOrphans'),
              bytes: Math.max(0, inventory.orphanFileBytes),
              count: inventory.orphanFileCount,
              toneClass: styles.segOrphans,
              dotClass: styles.dotOrphans,
            },
          ] as const)
        : [],
    [inventory, t]
  )

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const nextTab: StorageTab = activeTab === 'local' ? 'cloud' : 'local'
      setActiveTab(nextTab)
      const targetRef = nextTab === 'local' ? localTabRef : cloudTabRef
      targetRef.current?.focus()
    }
  }

  const localTabId = `${tabIdPrefix}-tab-local`
  const cloudTabId = `${tabIdPrefix}-tab-cloud`
  const localPanelId = `${tabIdPrefix}-panel-local`
  const cloudPanelId = `${tabIdPrefix}-panel-cloud`

  const hasAttachmentsToPrune =
    inventory !== null && inventory.imageCount + inventory.documentCount > 0

  return (
    <section className={styles.section} aria-labelledby={`${tabIdPrefix}-heading`}>
      <h2 id={`${tabIdPrefix}-heading`} className={styles.sectionTitle}>
        {t('storageCenterTitle')}
      </h2>

      <div className={styles.surface}>
        <div className={styles.tabBar} role="tablist" aria-label={t('storageCenterTitle')}>
          <button
            ref={localTabRef}
            id={localTabId}
            type="button"
            role="tab"
            aria-selected={activeTab === 'local'}
            aria-controls={localPanelId}
            tabIndex={activeTab === 'local' ? 0 : -1}
            className={clsx(styles.tab, activeTab === 'local' && styles.tabActive)}
            onClick={() => setActiveTab('local')}
            onKeyDown={onTabKeyDown}
          >
            <LocalDriveIcon />
            <span>{t('storageTabLocal')}</span>
          </button>
          <button
            ref={cloudTabRef}
            id={cloudTabId}
            type="button"
            role="tab"
            aria-selected={activeTab === 'cloud'}
            aria-controls={cloudPanelId}
            tabIndex={activeTab === 'cloud' ? 0 : -1}
            className={clsx(styles.tab, activeTab === 'cloud' && styles.tabActive)}
            onClick={() => setActiveTab('cloud')}
            onKeyDown={onTabKeyDown}
          >
            <CloudIcon />
            <span>{t('storageTabCloud')}</span>
            {cloudSnapshot && cloudSnapshot.unusedCount > 0 ? (
              <span className={styles.tabCountBadge}>{cloudSnapshot.unusedCount}</span>
            ) : null}
          </button>
        </div>

        {activeTab === 'local' ? (
          <div
            id={localPanelId}
            role="tabpanel"
            aria-labelledby={localTabId}
            className={styles.panel}
          >
            <div className={styles.overview}>
              <div className={styles.overviewHeader}>
                <div className={styles.overviewMetric}>
                  <span className={styles.overviewLabel}>{t('storageTotalUsed')}</span>
                  <span className={styles.overviewSize}>
                    {localLoading && !inventory ? '—' : safeFormatSize(totalBytes)}
                  </span>
                </div>
                <IconButton
                  size="m"
                  tone="tertiary"
                  className={clsx(styles.refreshIconBtn, localLoading && styles.spinning)}
                  icon={<IconRefreshOutline16 />}
                  tooltip={t('cloudFilesRefresh')}
                  disabled={localLoading || localBusy}
                  onClick={() => void refreshLocal()}
                />
              </div>

              {localError ? (
                <div className={styles.errorBanner} role="alert">
                  <IconWarningOutline16 />
                  <span>{localError}</span>
                </div>
              ) : null}

              <div
                className={styles.stackedBar}
                role="img"
                aria-label={`${t('storageTotalUsed')} ${safeFormatSize(totalBytes)}`}
              >
                {localLoading && !inventory ? (
                  <div className={styles.barSkeleton} />
                ) : totalBytes > 0 ? (
                  categories.map((cat) =>
                    cat.bytes > 0 ? (
                      <div
                        key={cat.id}
                        className={clsx(styles.barSegment, cat.toneClass)}
                        style={{ flexGrow: cat.bytes, flexBasis: 0 }}
                        title={`${cat.label}: ${safeFormatSize(cat.bytes)} (${Math.max(1, Math.round((cat.bytes / totalBytes) * 100))}%)`}
                      />
                    ) : null
                  )
                ) : null}
              </div>

              <div className={styles.legendGrid}>
                {categories.map((cat) => (
                  <div key={cat.id} className={styles.legendItem}>
                    <span className={clsx(styles.legendDot, cat.dotClass)} aria-hidden="true" />
                    <span className={styles.legendLabel}>{cat.label}</span>
                    <span className={styles.legendCount}>({cat.count})</span>
                    <span className={styles.legendSize}>{safeFormatSize(cat.bytes)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className={styles.actionList}>
              <div className={styles.actionRow}>
                <div className={styles.actionInfo}>
                  <div className={styles.actionTitle}>{t('storageCleanOrphans')}</div>
                  <div
                    className={clsx(
                      styles.actionSub,
                      orphanNotice?.tone === 'success' && styles.toneSuccess,
                      orphanNotice?.tone === 'error' && styles.toneError
                    )}
                  >
                    {orphanNotice
                      ? orphanNotice.text
                      : inventory
                        ? inventory.orphanFileCount === 0
                          ? t('storageNothingToClean')
                          : `${inventory.orphanFileCount} · ${safeFormatSize(inventory.orphanFileBytes)}`
                        : '—'}
                  </div>
                </div>
                <Button
                  variant="outlined"
                  size="s"
                  className={styles.actionBtn}
                  disabled={localBusy || !inventory || inventory.orphanFileCount === 0}
                  onClick={() => void handleCleanOrphans()}
                >
                  {localAction === 'orphans' ? '…' : t('storageCleanOrphans')}
                </Button>
              </div>

              <div className={styles.actionRow}>
                <div className={styles.actionInfo}>
                  <div className={styles.actionTitle}>{t('storagePruneOld')}</div>
                  <div
                    className={clsx(
                      styles.actionSub,
                      pruneNotice?.tone === 'success' && styles.toneSuccess,
                      pruneNotice?.tone === 'error' && styles.toneError
                    )}
                  >
                    {pruneNotice ? pruneNotice.text : t('storagePruneOldDesc')}
                  </div>
                </div>
                <Button
                  variant="outlined"
                  size="s"
                  className={styles.actionBtn}
                  disabled={localBusy || !hasAttachmentsToPrune}
                  onClick={() => setPruneConfirmOpen(true)}
                >
                  {localAction === 'prune' ? '…' : t('storagePruneOld')}
                </Button>
              </div>

              <div className={styles.actionRow}>
                <div className={styles.actionInfo}>
                  <div className={styles.actionTitleRow}>
                    <span className={styles.actionTitle}>{t('storageRebuildIndex')}</span>
                    {inventory ? (
                      <span className={styles.indexPill}>
                        {inventory.indexCount} / {inventory.sessionCount}
                      </span>
                    ) : null}
                  </div>
                  {reindexNotice ? (
                    <div
                      className={clsx(
                        styles.actionSub,
                        reindexNotice.tone === 'success' && styles.toneSuccess,
                        reindexNotice.tone === 'error' && styles.toneError
                      )}
                    >
                      {reindexNotice.text}
                    </div>
                  ) : null}
                </div>
                <Button
                  variant="outlined"
                  size="s"
                  className={styles.actionBtn}
                  disabled={localBusy || !inventory}
                  onClick={() => void handleRebuildIndex()}
                >
                  {localAction === 'reindex' ? '…' : t('storageRebuildIndex')}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div
            id={cloudPanelId}
            role="tabpanel"
            aria-labelledby={cloudTabId}
            className={styles.panel}
          >
            {!apiKey ? (
              <div className={styles.emptyState}>
                <div className={styles.emptyIcon} aria-hidden="true">
                  <CloudIcon />
                </div>
                <p className={styles.emptyText}>{t('cloudFilesNeedKey')}</p>
                <Button variant="primary" size="m" onClick={() => openSettings('account')}>
                  {tBase('settingsAccount')}
                </Button>
              </div>
            ) : (
              <>
                <div className={styles.cloudHeader}>
                  <div className={styles.cloudSummary}>
                    <div className={styles.cloudTotalLine}>
                      {cloudSnapshot
                        ? t('cloudFilesTotal', {
                            count: cloudSnapshot.totalCount,
                            size: safeFormatSize(cloudSnapshot.totalBytes),
                          })
                        : cloudLoading
                          ? t('cloudFilesLoading')
                          : t('cloudFilesTotal', { count: 0, size: safeFormatSize(0) })}
                    </div>
                    {cloudSnapshot ? (
                      <div className={styles.cloudMetricsRow}>
                        <span
                          className={clsx(
                            styles.summaryPill,
                            cloudSnapshot.unusedCount > 0
                              ? styles.summaryPillUnused
                              : styles.summaryPillNeutral
                          )}
                        >
                          {t('cloudFilesUnreferenced')}: {cloudSnapshot.unusedCount}
                          {cloudSnapshot.unusedCount > 0
                            ? ` · ${safeFormatSize(cloudSnapshot.unusedBytes)}`
                            : ''}
                        </span>
                        {cloudSnapshot.projectCount > 0 ? (
                          <span className={clsx(styles.summaryPill, styles.summaryPillProject)}>
                            <LockShieldIcon size={11} />
                            {cloudSnapshot.projectCount}
                          </span>
                        ) : null}
                        {cloudSnapshot.truncated ? (
                          <span className={clsx(styles.summaryPill, styles.summaryPillNeutral)}>
                            1000+
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <Button
                    variant="outlined"
                    size="s"
                    className={clsx(styles.cloudRefreshBtn, cloudLoading && styles.spinning)}
                    disabled={cloudBusy}
                    onClick={() => void loadCloud(apiKey)}
                  >
                    <IconRefreshOutline16 />
                    <span>{t('cloudFilesRefresh')}</span>
                  </Button>
                </div>

                <div className={styles.cloudToolbar}>
                  <Button
                    variant="primary"
                    size="m"
                    block
                    disabled={cloudBusy || unusedCloudFiles.length === 0}
                    onClick={() => setCleanUnusedOpen(true)}
                  >
                    {batchDeleting && batchProgress
                      ? `${t('cloudFilesCleanUnused')} (${batchProgress.completed}/${batchProgress.total})`
                      : unusedCloudFiles.length > 0
                        ? `${t('cloudFilesCleanUnused')} (${unusedCloudFiles.length})`
                        : t('cloudFilesCleanUnused')}
                  </Button>
                  {batchDeleting && batchProgress ? (
                    <div className={styles.batchTrack} aria-live="polite">
                      <div
                        className={styles.batchFill}
                        style={{
                          width: `${Math.round((batchProgress.completed / Math.max(1, batchProgress.total)) * 100)}%`,
                        }}
                      />
                    </div>
                  ) : null}
                </div>

                {cloudNotice ? (
                  <div
                    className={clsx(
                      styles.noticeBanner,
                      cloudNotice.tone === 'success' && styles.noticeSuccess,
                      cloudNotice.tone === 'error' && styles.noticeError
                    )}
                    role={cloudNotice.tone === 'error' ? 'alert' : 'status'}
                  >
                    {cloudNotice.text}
                  </div>
                ) : null}

                {cloudError ? (
                  <div className={styles.errorBox} role="alert">
                    <div className={styles.errorBanner}>
                      <IconWarningOutline16 />
                      <span>{cloudError}</span>
                    </div>
                    <Button
                      variant="outlined"
                      size="s"
                      disabled={cloudBusy}
                      onClick={() => void loadCloud(apiKey)}
                    >
                      {tBase('retry')}
                    </Button>
                  </div>
                ) : null}

                {cloudLoading && !cloudSnapshot ? (
                  <div className={styles.loadingState} role="status">
                    <span className={styles.spinner} aria-hidden="true" />
                    <span>{t('cloudFilesLoading')}</span>
                  </div>
                ) : cloudSnapshot && cloudSnapshot.files.length === 0 ? (
                  <div className={styles.emptyState}>
                    <div className={styles.emptyIcon} aria-hidden="true">
                      <CloudIcon />
                    </div>
                    <p className={styles.emptyText}>{t('cloudFilesEmpty')}</p>
                  </div>
                ) : cloudSnapshot ? (
                  <ul className={styles.fileList}>
                    {cloudSnapshot.files.map((file) => {
                      const ext = getExtension(file.filename)
                      const dateText = formatCloudDate(file.created_at)
                      const isProtected = file.usage === 'project'
                      const isDeletingThis = deletingSingleId === file.id
                      return (
                        <li key={file.id} className={styles.fileItem}>
                          <div className={styles.fileIconWrap} aria-hidden="true">
                            <FileIcon ext={ext} />
                          </div>
                          <div className={styles.fileMain}>
                            <div className={styles.fileName} title={file.filename}>
                              {file.filename}
                            </div>
                            <div className={styles.fileMeta}>
                              <span className={styles.fileMetaText}>
                                {safeFormatSize(file.size_bytes)}
                                {dateText ? ` · ${dateText}` : ''}
                              </span>
                              <span
                                className={clsx(
                                  styles.usageBadge,
                                  file.usage === 'project' && styles.badgeProject,
                                  file.usage === 'session' && styles.badgeSession,
                                  file.usage === 'unused' && styles.badgeUnused
                                )}
                              >
                                {file.usage === 'project' ? <LockShieldIcon size={11} /> : null}
                                {file.usage === 'project'
                                  ? t('cloudFilesInProject')
                                  : file.usage === 'session'
                                    ? t('cloudFilesInChat')
                                    : t('cloudFilesUnreferenced')}
                              </span>
                            </div>
                          </div>
                          <div className={styles.fileAction}>
                            {isProtected ? (
                              <Tooltip content={t('cloudFilesProtectedHint')} placement="top">
                                <button
                                  type="button"
                                  className={styles.protectedBtn}
                                  aria-label={t('cloudFilesProtectedHint')}
                                  onClick={() => showStorageToast('cloudFilesProtectedHint')}
                                >
                                  <LockShieldIcon size={15} />
                                </button>
                              </Tooltip>
                            ) : (
                              <IconButton
                                size="m"
                                tone="tertiary"
                                className={styles.deleteFileBtn}
                                icon={<IconTrashOutline16 />}
                                tooltip={tBase('delete')}
                                disabled={cloudBusy || isDeletingThis}
                                onClick={() => setDeleteTarget(file)}
                              />
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>

      {/* 清理 30 天前大附件确认弹窗 */}
      {pruneConfirmOpen ? (
        <Modal
          title={t('storagePruneOld')}
          className={styles.confirmModal}
          onClose={() => {
            if (localAction !== 'prune') {
              setPruneConfirmOpen(false)
            }
          }}
          footer={
            <div className={styles.confirmActions} aria-busy={localAction === 'prune'}>
              <Button
                variant="outlined"
                autoFocus
                disabled={localAction === 'prune'}
                onClick={() => setPruneConfirmOpen(false)}
              >
                {tBase('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={localAction === 'prune'}
                onClick={() => void handleConfirmPrune()}
              >
                {localAction === 'prune' ? tBase('historyDeleting') : tBase('confirm')}
              </Button>
            </div>
          }
        >
          <p className={styles.confirmText}>{t('storagePruneOldConfirm')}</p>
        </Modal>
      ) : null}

      {/* 一键清理未引用云端文件确认弹窗 */}
      {cleanUnusedOpen && cloudSnapshot ? (
        <Modal
          title={t('cloudFilesCleanUnused')}
          className={styles.confirmModal}
          onClose={() => {
            if (!batchDeleting) {
              setCleanUnusedOpen(false)
            }
          }}
          footer={
            <div className={styles.confirmActions} aria-busy={batchDeleting}>
              <Button
                variant="outlined"
                autoFocus
                disabled={batchDeleting}
                onClick={() => setCleanUnusedOpen(false)}
              >
                {tBase('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={batchDeleting || unusedCloudFiles.length === 0}
                onClick={() => void handleConfirmCleanUnused()}
              >
                {batchDeleting && batchProgress
                  ? `${batchProgress.completed} / ${batchProgress.total}`
                  : tBase('delete')}
              </Button>
            </div>
          }
        >
          <p className={styles.confirmText}>
            {t('cloudFilesCleanUnusedConfirm', {
              count: cloudSnapshot.unusedCount,
              size: safeFormatSize(cloudSnapshot.unusedBytes),
            })}
          </p>
        </Modal>
      ) : null}

      {/* 单条云端文件删除确认弹窗 */}
      {deleteTarget ? (
        <Modal
          title={tBase('delete')}
          className={styles.confirmModal}
          onClose={() => {
            if (!deletingSingleId) {
              setDeleteTarget(null)
            }
          }}
          footer={
            <div className={styles.confirmActions} aria-busy={Boolean(deletingSingleId)}>
              <Button
                variant="outlined"
                autoFocus
                disabled={Boolean(deletingSingleId)}
                onClick={() => setDeleteTarget(null)}
              >
                {tBase('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={Boolean(deletingSingleId)}
                onClick={() => void handleConfirmDeleteSingle()}
              >
                {deletingSingleId ? tBase('historyDeleting') : tBase('delete')}
              </Button>
            </div>
          }
        >
          <p className={styles.confirmText}>
            {t('cloudFilesDeleteConfirm', { name: deleteTarget.filename })}
          </p>
        </Modal>
      ) : null}
    </section>
  )
}
