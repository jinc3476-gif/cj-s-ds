import { deleteFile, listFiles } from '../api/client.js'
import type { FileObject } from '../api/types.js'
import { useUploads } from '../attachments.js'
import {
  cleanOrphanFiles,
  inspectStorage,
  pruneOldFiles,
  rebuildSearchIndex,
  type LocalStorageInventory,
} from './db.js'

export type { LocalStorageInventory }

export type CleanupResult = {
  removedCount: number
  freedBytes: number
}

export type CloudFileUsage = 'project' | 'session' | 'unused'

export type CloudFileItem = FileObject & {
  usage: CloudFileUsage
}

export type CloudFilesSnapshot = {
  files: CloudFileItem[]
  totalCount: number
  totalBytes: number
  projectCount: number
  sessionCount: number
  unusedCount: number
  unusedBytes: number
  truncated: boolean
}

export type CloudDeleteProgress = {
  completed: number
  total: number
  succeeded: number
  failed: number
  currentFileId: string
}

export type CloudDeleteBatchResult = {
  succeededIds: string[]
  failedIds: string[]
  succeededCount: number
  failedCount: number
}

const DAY_MS = 24 * 60 * 60 * 1000
const CLOUD_PAGE_LIMIT = 100
/** 单次云端拉取安全上限，防止异常分页造成无限请求循环 */
export const CLOUD_FILES_MAX_LIMIT = 1000
/** 额外页数保护上限，避免服务端返回极小分页时无限循环 */
const CLOUD_MAX_PAGES = 20
/** 批量删除云端文件的受控并发数 */
export const CLOUD_DELETE_CONCURRENCY = 3

/** 计算本机总占用字节数 */
export const getLocalStorageTotalBytes = (inventory: LocalStorageInventory): number =>
  Math.max(0, inventory.textBytes) +
  Math.max(0, inventory.imageBytes) +
  Math.max(0, inventory.documentBytes) +
  Math.max(0, inventory.orphanFileBytes)

/** 解析云端文件创建时间（支持 RFC 3339 字符串与数字时间戳） */
export const parseCloudFileTimestamp = (createdAt: string): number => {
  const trimmed = createdAt.trim()
  if (!trimmed) {
    return 0
  }
  if (/^\d+$/.test(trimmed)) {
    const numeric = Number(trimmed)
    if (!Number.isFinite(numeric)) {
      return 0
    }
    return numeric < 1e12 ? numeric * 1000 : numeric
  }
  const parsed = Date.parse(trimmed)
  return Number.isNaN(parsed) ? 0 : parsed
}

/** 获取当前草稿中已上传完成但尚未落盘的 serverId，避免清理误伤未发送附件 */
const getActiveDraftServerIds = (): string[] => {
  const tasks = useUploads.getState().tasks
  const ids: string[] = []
  for (const task of Object.values(tasks)) {
    if (task.status === 'done' && task.serverId) {
      ids.push(task.serverId)
    }
  }
  return ids
}

/** 读取本机存储占用明细 */
export const loadLocalStorageInventory = (): Promise<LocalStorageInventory> => inspectStorage()

/** 清理本机孤立附件残留 */
export const cleanLocalOrphans = (): Promise<CleanupResult> => cleanOrphanFiles()

/**
 * 清理指定天数前旧会话的本机附件原件，保留聊天文字与所有项目知识库受保护文件。
 * 与 db.pruneOldFiles 契约对齐：olderThanMs 传时长毫秒数。
 */
export const pruneLocalAttachmentsOlderThan = async (days: number): Promise<CleanupResult> => {
  const safeDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 30
  const inventory = await inspectStorage()
  const protectedFileIds = new Set(inventory.projectProtectedFileIds)
  return pruneOldFiles(safeDays * DAY_MS, protectedFileIds)
}

/** 重建本机全文搜索索引，返回已索引的会话条数 */
export const rebuildLocalSearchIndex = (): Promise<number> => rebuildSearchIndex()

/** 将原始云端文件列表与本地引用集合交叉比对并按上传时间倒序排列 */
export const classifyCloudFiles = (
  rawFiles: readonly FileObject[],
  inventory: Pick<LocalStorageInventory, 'referencedServerIds' | 'projectProtectedServerIds'>,
  extraReferencedServerIds: readonly string[] = []
): CloudFileItem[] => {
  const projectSet = new Set(inventory.projectProtectedServerIds)
  const referencedSet = new Set(inventory.referencedServerIds)
  for (const id of extraReferencedServerIds) {
    if (id) {
      referencedSet.add(id)
    }
  }

  const seen = new Set<string>()
  const items: CloudFileItem[] = []
  for (const file of rawFiles) {
    if (!file.id || seen.has(file.id)) {
      continue
    }
    seen.add(file.id)
    const usage: CloudFileUsage = projectSet.has(file.id)
      ? 'project'
      : referencedSet.has(file.id)
        ? 'session'
        : 'unused'
    items.push({ ...file, usage })
  }

  items.sort(
    (a, b) => parseCloudFileTimestamp(b.created_at) - parseCloudFileTimestamp(a.created_at)
  )
  return items
}

/** 汇总云端文件数量与体积统计 */
export const summarizeCloudFiles = (
  files: readonly CloudFileItem[],
  truncated = false
): CloudFilesSnapshot => {
  let totalBytes = 0
  let projectCount = 0
  let sessionCount = 0
  let unusedCount = 0
  let unusedBytes = 0

  for (const file of files) {
    const size = Math.max(0, file.size_bytes || 0)
    totalBytes += size
    if (file.usage === 'project') {
      projectCount += 1
    } else if (file.usage === 'session') {
      sessionCount += 1
    } else {
      unusedCount += 1
      unusedBytes += size
    }
  }

  return {
    files: [...files],
    totalCount: files.length,
    totalBytes,
    projectCount,
    sessionCount,
    unusedCount,
    unusedBytes,
    truncated,
  }
}

/** 本地数据变更后，基于最新本地盘点与当前草稿上传记录重新标记已加载的云端文件状态 */
export const reclassifyCloudSnapshot = (
  snapshot: CloudFilesSnapshot,
  inventory: Pick<LocalStorageInventory, 'referencedServerIds' | 'projectProtectedServerIds'>
): CloudFilesSnapshot =>
  summarizeCloudFiles(
    classifyCloudFiles(snapshot.files, inventory, getActiveDraftServerIds()),
    snapshot.truncated
  )

const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Aborted', 'AbortError')
  }
}

/**
 * 自动分页拉取 DeepSeek 账号下的全部云端文件（上限 1000 条防无限循环），
 * 并与本地会话引用 / 项目知识库保护集合交叉比对，返回带状态标记的文件清单。
 */
export const fetchAllCloudFiles = async (
  apiKey: string,
  signal?: AbortSignal
): Promise<CloudFilesSnapshot> => {
  throwIfAborted(signal)

  const paginate = async (): Promise<{ rawFiles: FileObject[]; truncated: boolean }> => {
    const rawFiles: FileObject[] = []
    const seenIds = new Set<string>()
    const seenCursors = new Set<string>()
    let afterId: string | undefined
    let truncated = false

    for (let pageIndex = 0; pageIndex < CLOUD_MAX_PAGES; pageIndex += 1) {
      throwIfAborted(signal)
      const remaining = CLOUD_FILES_MAX_LIMIT - rawFiles.length
      if (remaining <= 0) {
        truncated = true
        break
      }

      const limit = Math.min(CLOUD_PAGE_LIMIT, remaining)
      const response = await listFiles(apiKey, afterId ? { limit, afterId } : { limit }, signal)

      let addedInPage = 0
      for (const item of response.data) {
        if (!item.id || seenIds.has(item.id)) {
          continue
        }
        seenIds.add(item.id)
        rawFiles.push(item)
        addedInPage += 1
        if (rawFiles.length >= CLOUD_FILES_MAX_LIMIT) {
          break
        }
      }

      if (response.data.length === 0) {
        break
      }

      const hasMore = Boolean(response.has_more)
      if (rawFiles.length >= CLOUD_FILES_MAX_LIMIT) {
        truncated = hasMore
        break
      }
      if (!hasMore) {
        break
      }

      const nextCursor = response.last_id || response.data.at(-1)?.id
      if (
        !nextCursor ||
        nextCursor === afterId ||
        seenCursors.has(nextCursor) ||
        addedInPage === 0
      ) {
        break
      }
      seenCursors.add(nextCursor)
      afterId = nextCursor

      if (pageIndex === CLOUD_MAX_PAGES - 1) {
        truncated = true
      }
    }

    return { rawFiles, truncated }
  }

  const [{ rawFiles, truncated }, inventory] = await Promise.all([paginate(), inspectStorage()])
  throwIfAborted(signal)

  const classified = classifyCloudFiles(rawFiles, inventory, getActiveDraftServerIds())
  return summarizeCloudFiles(classified, truncated)
}

/** 删除单个云端文件 */
export const deleteSingleCloudFile = (apiKey: string, fileId: string): Promise<void> =>
  deleteFile(apiKey, fileId)

/** 受控并发批量删除云端文件（最多 3 并发），统计成功与失败数量 */
export const deleteCloudFilesBatch = async (
  apiKey: string,
  fileIds: readonly string[],
  onProgress?: (progress: CloudDeleteProgress) => void
): Promise<CloudDeleteBatchResult> => {
  const uniqueIds = [...new Set(fileIds.filter((id) => Boolean(id.trim())))]
  if (uniqueIds.length === 0) {
    return { succeededIds: [], failedIds: [], succeededCount: 0, failedCount: 0 }
  }

  let cursor = 0
  let completed = 0
  const succeededIds: string[] = []
  const failedIds: string[] = []

  const workerCount = Math.min(CLOUD_DELETE_CONCURRENCY, uniqueIds.length)
  const runWorker = async () => {
    while (cursor < uniqueIds.length) {
      const index = cursor
      cursor += 1
      const fileId = uniqueIds[index]
      if (!fileId) {
        continue
      }
      try {
        await deleteFile(apiKey, fileId)
        succeededIds.push(fileId)
      } catch {
        failedIds.push(fileId)
      } finally {
        completed += 1
        onProgress?.({
          completed,
          total: uniqueIds.length,
          succeeded: succeededIds.length,
          failed: failedIds.length,
          currentFileId: fileId,
        })
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

  return {
    succeededIds,
    failedIds,
    succeededCount: succeededIds.length,
    failedCount: failedIds.length,
  }
}
