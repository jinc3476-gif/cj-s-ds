import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { getVisibleMessages, normalizeSession } from './branches.js'
import { getReplyText } from './reply.js'
import { toSessionSummary, type Project, type Session, type SessionSummary } from './types.js'

/** IndexedDB 存储结构版本；新增或调整存储、索引时递增。 */
const DB_VERSION = 13

/** 文件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份；用于缩略图、打开查看，以及没有 serverId 时补传。 */
export type StoredFile = {
  id: string
  blob: Blob
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & { fileIds: string[] }

/** 兼容 Wave 3 合并前后读取项目知识库附件字段。 */
type ProjectFileRef = {
  id: string
  serverId: string | null
  isImage?: boolean
}

type ProjectWithOptionalFiles = Omit<Project, 'files'> & {
  files?: readonly ProjectFileRef[]
}

const getProjectFiles = (project: Project): readonly ProjectFileRef[] =>
  (project as ProjectWithOptionalFiles).files ?? []

/** 全文搜索索引条目：仅存紧凑纯文本，不含冗余块结构与加密签名。 */
export type SearchIndexEntry = {
  messageId: string
  body: string
  thinking: string
  files: string
}

/** 会话级轻量全文搜索索引记录。 */
export type SearchIndexRecord = {
  id: string
  updatedAt: number
  projectId?: string
  title: string
  entries: SearchIndexEntry[]
}

export type SearchScope = 'all' | 'body' | 'thinking' | 'files'

export type LocalStorageInventory = {
  sessionCount: number
  messageCount: number
  textBytes: number
  imageCount: number
  imageBytes: number
  documentCount: number
  documentBytes: number
  orphanFileCount: number
  orphanFileBytes: number
  indexCount: number
  referencedServerIds: string[]
  projectProtectedServerIds: string[]
  projectProtectedFileIds: string[]
}

interface ChatDB extends DBSchema {
  projects: { key: string; value: Project }
  /** 当前使用的会话，界面读写都在这里 */
  sessions: { key: string; value: Session }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    indexes: { fileIds: string }
  }
  /** 轻量全文搜索索引，避免每次搜索反序列化大 Session 对象 */
  searchIndex: { key: string; value: SearchIndexRecord }
  /** 当前使用的文件原件 */
  files: { key: string; value: StoredFile }
  /**
   * 历史导入的暂存：导入过程中会话与原件只写入这两个存储，`sessions` / `files` 保持不变；
   * 全部校验通过后在一个事务中替换正式数据并清空暂存，失败时只清空暂存。
   */
  sessionsStaging: { key: string; value: Session }
  filesStaging: { key: string; value: StoredFile }
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

const normalizeSearchText = (text: string): string => text.replace(/\s+/g, ' ').trim()

const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  fileIds: [
    ...new Set(
      session.messages.flatMap((message) =>
        message.role === 'user' ? message.files.map((file) => file.id) : []
      )
    ),
  ],
})

const buildSearchIndexRecord = (session: Session): SearchIndexRecord => {
  const messages = getVisibleMessages(normalizeSession(session))
  const entries: SearchIndexEntry[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      const body = normalizeSearchText(message.content)
      const files = normalizeSearchText(message.files.map((file) => file.name).join(' · '))
      if (body || files) {
        entries.push({ messageId: message.id, body, thinking: '', files })
      }
    } else if (message.stopReason !== 'refusal') {
      const body = normalizeSearchText(getReplyText(message))
      const thinking = normalizeSearchText(
        message.blocks
          .map((block) => (block.type === 'thinking' ? block.thinking : ''))
          .join(' ')
      )
      if (body || thinking) {
        entries.push({ messageId: message.id, body, thinking, files: '' })
      }
    }
  }
  return {
    id: session.id,
    updatedAt: session.updatedAt,
    ...(session.projectId ? { projectId: session.projectId } : {}),
    title: session.title,
    entries,
  }
}

const collectProjectFileIds = (projects: readonly Project[]): Set<string> => {
  const ids = new Set<string>()
  for (const project of projects) {
    for (const file of getProjectFiles(project)) {
      ids.add(file.id)
    }
  }
  return ids
}

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
    // 事务已因请求失败中止。
  }
}

// 每个操作拿到连接后立即创建事务；IndexedDB 按创建顺序执行范围重叠的事务，读取总能看到之前发起的写入。
const getDB = () =>
  (dbPromise ??= openDB<ChatDB>('chat-demo', DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, tx) {
      // 初始化当前格式需要的存储与索引，不迁移旧消息。
      for (const name of [
        'projects',
        'sessions',
        'files',
        'sessionsStaging',
        'filesStaging',
        'searchIndex',
      ] as const) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      const summaries = db.objectStoreNames.contains('sessionSummaries')
        ? tx.objectStore('sessionSummaries')
        : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      if (!summaries.indexNames.contains('fileIds')) {
        summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
      }
    },
  }).catch((error: unknown) => {
    // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
    dbPromise = null
    throw error
  }))

export const loadSessionSummaries = async (): Promise<SessionSummary[]> =>
  (await (await getDB()).getAll('sessionSummaries')).map(toSessionSummary)

export const loadSession = async (id: string): Promise<Session | undefined> =>
  (await getDB()).get('sessions', id)

export const loadProjects = async () => (await getDB()).getAll('projects')

/** 保存项目；当传入项目知识库文件原件时，在单事务中原子写入 `projects` 与 `files`。 */
export const saveProject = async (project: Project, files: StoredFile[] = []): Promise<void> => {
  if (files.length === 0) {
    await (await getDB()).put('projects', project)
    return
  }
  const tx = (await getDB()).transaction(['projects', 'files'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const file of files) {
          await tx.objectStore('files').put(file)
        }
        await tx.objectStore('projects').put(project)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 删除项目和所有归属会话；同一事务内同步清理搜索索引，并仅清理不再被其他会话或剩余项目引用的本地原件。 */
export const deleteProject = async (projectId: string): Promise<void> => {
  const tx = (await getDB()).transaction(
    ['projects', 'sessions', 'sessionSummaries', 'searchIndex', 'files'],
    'readwrite'
  )
  try {
    const projectStore = tx.objectStore('projects')
    const summaries = tx.objectStore('sessionSummaries')
    const sessionStore = tx.objectStore('sessions')
    const indexStore = tx.objectStore('searchIndex')
    const fileStore = tx.objectStore('files')

    const deletingProject = await projectStore.get(projectId)
    await projectStore.delete(projectId)
    const remainingProjects = await projectStore.getAll()
    const protectedProjectFileIds = collectProjectFileIds(remainingProjects)

    const candidateFileIds = new Set<string>()
    if (deletingProject) {
      for (const file of getProjectFiles(deletingProject)) {
        candidateFileIds.add(file.id)
      }
    }

    for (
      let cursor = await summaries.openCursor();
      cursor;
      cursor = await cursor.continue()
    ) {
      if (cursor.value.projectId !== projectId) {
        continue
      }
      const summary = cursor.value
      for (const fileId of summary.fileIds) {
        candidateFileIds.add(fileId)
      }
      await sessionStore.delete(summary.id)
      await indexStore.delete(summary.id)
      await cursor.delete()
    }

    for (const fileId of candidateFileIds) {
      if (
        !protectedProjectFileIds.has(fileId) &&
        (await summaries.index('fileIds').count(fileId)) === 0
      ) {
        await fileStore.delete(fileId)
      }
    }

    await tx.done
  } catch (error) {
    abortTransaction(tx)
    throw error
  }
}

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  const summary = storedSummary(session)
  const indexRecord = buildSearchIndexRecord(session)
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'searchIndex', 'files'],
    'readwrite'
  )
  await Promise.all([
    (async () => {
      try {
        for (const file of files) {
          await tx.objectStore('files').put(file)
        }
        await tx.objectStore('sessions').put(session)
        await tx.objectStore('sessionSummaries').put(summary)
        await tx.objectStore('searchIndex').put(indexRecord)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

export type SessionMetaPatch = {
  title?: string
  pinned?: boolean
  projectId?: string | null
}

/** 未打开的会话也可更新元数据（重命名、置顶、移动项目），原子更新详情、列表和搜索索引。 */
export const updateSessionMeta = async (id: string, patch: SessionMetaPatch): Promise<void> => {
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'searchIndex'],
    'readwrite'
  )
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const indexStore = tx.objectStore('searchIndex')
        const session = await sessions.get(id)
        if (session) {
          if (patch.title !== undefined) {
            session.title = patch.title
          }
          if (patch.pinned !== undefined) {
            if (patch.pinned) {
              session.pinned = true
            } else {
              delete session.pinned
            }
          }
          if (patch.projectId !== undefined) {
            if (patch.projectId) {
              session.projectId = patch.projectId
            } else {
              delete session.projectId
            }
          }
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
          const existingIndex = await indexStore.get(id)
          if (existingIndex) {
            const updatedIndex: SearchIndexRecord = {
              ...existingIndex,
              title: session.title,
              updatedAt: session.updatedAt,
            }
            if (session.projectId) {
              updatedIndex.projectId = session.projectId
            } else {
              delete updatedIndex.projectId
            }
            await indexStore.put(updatedIndex)
          } else {
            await indexStore.put(buildSearchIndexRecord(session))
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = (id: string, title: string): Promise<void> =>
  updateSessionMeta(id, { title })

export type ContentSearchHit = {
  sessionId: string
  messageId: string
  snippet: string
  matchedIn: 'body' | 'thinking' | 'files'
  matchCount: number
}

const buildSnippet = (text: string, index: number, length: number): string => {
  const clean = text.replace(/\s+/g, ' ')
  const start = Math.max(0, index - 20)
  const end = Math.min(clean.length, index + length + 44)
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`
}

const countOccurrences = (lowerText: string, needle: string): number => {
  let count = 0
  let from = 0
  while (from < lowerText.length) {
    const idx = lowerText.indexOf(needle, from)
    if (idx === -1) {
      break
    }
    count += 1
    from = idx + needle.length
  }
  return count
}

const SCOPE_FIELDS: Record<SearchScope, readonly ('body' | 'thinking' | 'files')[]> = {
  all: ['body', 'thinking', 'files'],
  body: ['body'],
  thinking: ['thinking'],
  files: ['files'],
}

const matchSearchRecord = (
  record: SearchIndexRecord,
  needle: string,
  scope: SearchScope = 'all'
): ContentSearchHit | null => {
  if (!needle) {
    return null
  }
  const fields = SCOPE_FIELDS[scope]
  let firstMessageId: string | null = null
  let firstSnippet = ''
  let firstMatchedIn: 'body' | 'thinking' | 'files' = 'body'
  let matchCount = 0

  for (const entry of record.entries) {
    for (const field of fields) {
      const text = entry[field]
      if (!text) {
        continue
      }
      const lower = text.toLowerCase()
      const idx = lower.indexOf(needle)
      if (idx === -1) {
        continue
      }
      matchCount += countOccurrences(lower, needle)
      if (firstMessageId === null) {
        firstMessageId = entry.messageId
        firstSnippet = buildSnippet(text, idx, needle.length)
        firstMatchedIn = field
      }
    }
  }

  return firstMessageId
    ? {
        sessionId: record.id,
        messageId: firstMessageId,
        snippet: firstSnippet,
        matchedIn: firstMatchedIn,
        matchCount,
      }
    : null
}

/** 在单个会话的可见消息中按范围检索，返回首个命中消息、来源字段、摘要片段与总命中次数。 */
export const matchSessionContent = (
  session: Session,
  needle: string,
  scope: SearchScope = 'all'
): ContentSearchHit | null => {
  const normalizedNeedle = needle.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!normalizedNeedle) {
    return null
  }
  return matchSearchRecord(buildSearchIndexRecord(session), normalizedNeedle, scope)
}

/** 首次搜索如发现搜索索引条数少于会话摘要数，静默按需分批补齐缺失索引。 */
const ensureSearchIndexReady = async (signal?: { cancelled: boolean }): Promise<void> => {
  const db = await getDB()
  const [summaryCount, indexCount] = await Promise.all([
    db.count('sessionSummaries'),
    db.count('searchIndex'),
  ])
  if (indexCount >= summaryCount || signal?.cancelled) {
    return
  }
  const [summaryKeys, indexKeys] = await Promise.all([
    db.getAllKeys('sessionSummaries'),
    db.getAllKeys('searchIndex'),
  ])
  const existing = new Set(indexKeys)
  const missing = summaryKeys.filter((id) => !existing.has(id))
  if (missing.length === 0 || signal?.cancelled) {
    return
  }
  const BATCH_SIZE = 20
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    if (signal?.cancelled) {
      return
    }
    const batchIds = missing.slice(i, i + BATCH_SIZE)
    const tx = db.transaction(['sessions', 'searchIndex'], 'readwrite')
    try {
      const sessionStore = tx.objectStore('sessions')
      const indexStore = tx.objectStore('searchIndex')
      for (const id of batchIds) {
        const session = await sessionStore.get(id)
        if (session) {
          await indexStore.put(buildSearchIndexRecord(session))
        }
      }
      await tx.done
    } catch (error) {
      abortTransaction(tx)
      throw error
    }
  }
}

/** 按关键词与范围扫描轻量搜索索引；已缓存在内存中的会话直接优先匹配，避免漏掉未落盘的最新内容。 */
export const searchSessionsContent = async (
  query: string,
  cachedSessions: Record<string, Session>,
  signal?: { cancelled: boolean },
  scope: SearchScope = 'all'
): Promise<ContentSearchHit[]> => {
  const needle = query.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!needle) {
    return []
  }
  const hits: ContentSearchHit[] = []
  const seen = new Set<string>()
  for (const [id, session] of Object.entries(cachedSessions)) {
    if (signal?.cancelled) {
      return []
    }
    seen.add(id)
    const hit = matchSearchRecord(buildSearchIndexRecord(session), needle, scope)
    if (hit) {
      hits.push(hit)
    }
  }
  await ensureSearchIndexReady(signal)
  if (signal?.cancelled) {
    return []
  }
  const tx = (await getDB()).transaction('searchIndex', 'readonly')
  for (let cursor = await tx.store.openCursor(); cursor; cursor = await cursor.continue()) {
    if (signal?.cancelled) {
      return []
    }
    const record = cursor.value
    if (seen.has(record.id)) {
      continue
    }
    const hit = matchSearchRecord(record, needle, scope)
    if (hit) {
      hits.push(hit)
    }
  }
  return hits
}

/** 全量重建轻量搜索索引，返回重建的会话索引条数。 */
export const rebuildSearchIndex = async (): Promise<number> => {
  const tx = (await getDB()).transaction(['sessions', 'searchIndex'], 'readwrite')
  let count = 0
  try {
    const indexStore = tx.objectStore('searchIndex')
    await indexStore.clear()
    for (
      let cursor = await tx.objectStore('sessions').openCursor();
      cursor;
      cursor = await cursor.continue()
    ) {
      await indexStore.put(buildSearchIndexRecord(cursor.value))
      count += 1
    }
    await tx.done
  } catch (error) {
    abortTransaction(tx)
    throw error
  }
  return count
}

/** 删除会话，同步删除搜索索引，并仅清理已无会话和项目知识库引用的本地原件；远端文件不删。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  const tx = (await getDB()).transaction(
    ['projects', 'sessions', 'sessionSummaries', 'searchIndex', 'files'],
    'readwrite'
  )
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const summary = await summaries.get(sessionId)
        await tx.objectStore('sessions').delete(sessionId)
        await summaries.delete(sessionId)
        await tx.objectStore('searchIndex').delete(sessionId)
        const fileIds = summary?.fileIds ?? []
        if (fileIds.length > 0) {
          const projects = await tx.objectStore('projects').getAll()
          const protectedProjectFileIds = collectProjectFileIds(projects)
          for (const id of fileIds) {
            if (
              !protectedProjectFileIds.has(id) &&
              (await summaries.index('fileIds').count(id)) === 0
            ) {
              await tx.objectStore('files').delete(id)
            }
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 扫描本机 IndexedDB 存储占用详情，并汇总对话及项目知识库引用的远端/本地文件标识。 */
export const inspectStorage = async (): Promise<LocalStorageInventory> => {
  const tx = (await getDB()).transaction(
    ['projects', 'sessions', 'searchIndex', 'files'],
    'readonly'
  )
  const encoder = new TextEncoder()
  const measureJsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).byteLength

  const projectProtectedFileIdSet = new Set<string>()
  const projectProtectedServerIdSet = new Set<string>()
  const referencedFileIdSet = new Set<string>()
  const referencedServerIdSet = new Set<string>()
  const fileIsImageHint = new Map<string, boolean>()

  let sessionCount = 0
  let messageCount = 0
  let textBytes = 0
  let imageCount = 0
  let imageBytes = 0
  let documentCount = 0
  let documentBytes = 0
  let orphanFileCount = 0
  let orphanFileBytes = 0
  let indexCount = 0

  const projects = await tx.objectStore('projects').getAll()
  for (const project of projects) {
    textBytes += measureJsonBytes(project)
    for (const file of getProjectFiles(project)) {
      projectProtectedFileIdSet.add(file.id)
      referencedFileIdSet.add(file.id)
      if (file.serverId) {
        projectProtectedServerIdSet.add(file.serverId)
        referencedServerIdSet.add(file.serverId)
      }
      if (typeof file.isImage === 'boolean') {
        fileIsImageHint.set(file.id, file.isImage)
      }
    }
  }

  for (
    let cursor = await tx.objectStore('sessions').openCursor();
    cursor;
    cursor = await cursor.continue()
  ) {
    const session = cursor.value
    sessionCount += 1
    messageCount += session.messages.length
    textBytes += measureJsonBytes(session)
    for (const message of session.messages) {
      if (message.role !== 'user') {
        continue
      }
      for (const file of message.files) {
        referencedFileIdSet.add(file.id)
        if (file.serverId) {
          referencedServerIdSet.add(file.serverId)
        }
        fileIsImageHint.set(file.id, file.isImage)
      }
    }
  }

  for (
    let cursor = await tx.objectStore('searchIndex').openCursor();
    cursor;
    cursor = await cursor.continue()
  ) {
    indexCount += 1
    textBytes += measureJsonBytes(cursor.value)
  }

  for (
    let cursor = await tx.objectStore('files').openCursor();
    cursor;
    cursor = await cursor.continue()
  ) {
    const file = cursor.value
    const size = file.blob.size
    if (!referencedFileIdSet.has(file.id)) {
      orphanFileCount += 1
      orphanFileBytes += size
      continue
    }
    const isImage = fileIsImageHint.get(file.id) ?? file.blob.type.startsWith('image/')
    if (isImage) {
      imageCount += 1
      imageBytes += size
    } else {
      documentCount += 1
      documentBytes += size
    }
  }

  await tx.done

  return {
    sessionCount,
    messageCount,
    textBytes,
    imageCount,
    imageBytes,
    documentCount,
    documentBytes,
    orphanFileCount,
    orphanFileBytes,
    indexCount,
    referencedServerIds: [...referencedServerIdSet],
    projectProtectedServerIds: [...projectProtectedServerIdSet],
    projectProtectedFileIds: [...projectProtectedFileIdSet],
  }
}

/** 清理未被任何会话或项目知识库引用的孤儿本地附件原件。 */
export const cleanOrphanFiles = async (): Promise<{ removedCount: number; freedBytes: number }> => {
  const tx = (await getDB()).transaction(['projects', 'sessionSummaries', 'files'], 'readwrite')
  let removedCount = 0
  let freedBytes = 0
  try {
    const projects = await tx.objectStore('projects').getAll()
    const referencedIds = collectProjectFileIds(projects)

    for (
      let cursor = await tx.objectStore('sessionSummaries').openCursor();
      cursor;
      cursor = await cursor.continue()
    ) {
      for (const fileId of cursor.value.fileIds) {
        referencedIds.add(fileId)
      }
    }

    for (
      let cursor = await tx.objectStore('files').openCursor();
      cursor;
      cursor = await cursor.continue()
    ) {
      if (!referencedIds.has(cursor.value.id)) {
        removedCount += 1
        freedBytes += cursor.value.blob.size
        await cursor.delete()
      }
    }

    await tx.done
  } catch (error) {
    abortTransaction(tx)
    throw error
  }
  return { removedCount, freedBytes }
}

/**
 * 清理仅被超过 `olderThanMs`（时长毫秒数）未活跃会话引用的本地附件原件；
 * 始终保留 `protectedFileIds`、所有项目知识库附件原件、以及近期活跃会话仍引用的附件。
 */
export const pruneOldFiles = async (
  olderThanMs: number,
  protectedFileIds: ReadonlySet<string>
): Promise<{ removedCount: number; freedBytes: number }> => {
  const cutoff = Date.now() - Math.max(0, olderThanMs)
  const tx = (await getDB()).transaction(['projects', 'sessionSummaries', 'files'], 'readwrite')
  let removedCount = 0
  let freedBytes = 0
  try {
    const projects = await tx.objectStore('projects').getAll()
    const protectedSet = new Set<string>(protectedFileIds)
    for (const fileId of collectProjectFileIds(projects)) {
      protectedSet.add(fileId)
    }

    const oldReferencedIds = new Set<string>()
    for (
      let cursor = await tx.objectStore('sessionSummaries').openCursor();
      cursor;
      cursor = await cursor.continue()
    ) {
      const summary = cursor.value
      if (summary.updatedAt >= cutoff) {
        for (const fileId of summary.fileIds) {
          protectedSet.add(fileId)
        }
      } else {
        for (const fileId of summary.fileIds) {
          oldReferencedIds.add(fileId)
        }
      }
    }

    for (
      let cursor = await tx.objectStore('files').openCursor();
      cursor;
      cursor = await cursor.continue()
    ) {
      const id = cursor.value.id
      if (oldReferencedIds.has(id) && !protectedSet.has(id)) {
        removedCount += 1
        freedBytes += cursor.value.blob.size
        await cursor.delete()
      }
    }

    await tx.done
  } catch (error) {
    abortTransaction(tx)
    throw error
  }
  return { removedCount, freedBytes }
}

const putFiles = async (store: 'files' | 'filesStaging', files: StoredFile[]) => {
  const tx = (await getDB()).transaction(store, 'readwrite')
  await Promise.all([...files.map((file) => tx.store.put(file)), tx.done])
}

export const saveFiles = (files: StoredFile[]): Promise<void> => putFiles('files', files)

export const loadFile = async (id: string): Promise<Blob | undefined> =>
  (await (await getDB()).get('files', id))?.blob

/** 清空导入暂存：开始导入前清除上次中断（如关闭页面）遗留的数据，导入失败后清除本次写入。 */
export const clearStaging = async (): Promise<void> => {
  const tx = (await getDB()).transaction(['sessionsStaging', 'filesStaging'], 'readwrite')
  await Promise.all([
    tx.objectStore('sessionsStaging').clear(),
    tx.objectStore('filesStaging').clear(),
    tx.done,
  ])
}

export const addStagingSession = async (session: Session): Promise<void> => {
  await (await getDB()).add('sessionsStaging', session)
}

export const saveStagingFiles = (files: StoredFile[]): Promise<void> =>
  putFiles('filesStaging', files)

/** 图片位于会话 JSON 之后；全部读完后回填具体 MIME，保留归档给出的 isImage 标识。 */
export const updateStagingFileTypes = async (types: ReadonlyMap<string, string>): Promise<void> => {
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([
    (async () => {
      for (let cursor = await tx.store.openCursor(); cursor; cursor = await cursor.continue()) {
        const session = cursor.value
        let changed = false
        for (const message of session.messages) {
          if (message.role !== 'user') {
            continue
          }
          for (const file of message.files) {
            const type = types.get(file.id) ?? ''
            if (file.mimeType !== type) {
              file.mimeType = type
              changed = true
            }
          }
        }
        if (changed) {
          await cursor.update(session)
        }
      }
    })(),
    tx.done,
  ])
}

/**
 * 导入完成后用暂存替换正式数据：同一事务中替换会话、摘要、搜索索引和原件，并清空暂存。
 * 逐条游标复制，同一时间只读取一条记录；事务失败时整体回滚，正式数据不变。
 */
export const commitStaging = async (projects: Project[]): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  const tx = (await getDB()).transaction(
    [
      'projects',
      'sessions',
      'sessionSummaries',
      'searchIndex',
      'files',
      'sessionsStaging',
      'filesStaging',
    ],
    'readwrite'
  )
  const move = async (from: 'sessionsStaging' | 'filesStaging', to: 'sessions' | 'files') => {
    try {
      const target = tx.objectStore(to)
      await target.clear()
      if (to === 'sessions') {
        await tx.objectStore('sessionSummaries').clear()
        await tx.objectStore('searchIndex').clear()
      }
      for (
        let cursor = await tx.objectStore(from).openCursor();
        cursor;
        cursor = await cursor.continue()
      ) {
        await target.put(cursor.value)
        if (to === 'sessions') {
          const session = cursor.value as Session
          const summary = storedSummary(session)
          await tx.objectStore('sessionSummaries').put(summary)
          await tx.objectStore('searchIndex').put(buildSearchIndexRecord(session))
          summaries.push(toSessionSummary(summary))
        }
      }
      await tx.objectStore(from).clear()
    } catch (error) {
      // 同步抛出的错误不会让事务自动回滚，需显式中止，避免只提交清空和部分移入。
      abortTransaction(tx)
      throw error
    }
  }
  const projectStore = tx.objectStore('projects')
  await Promise.all([
    projectStore.clear(),
    ...projects.map((p) => projectStore.put(p)),
    move('sessionsStaging', 'sessions'),
    move('filesStaging', 'files'),
    tx.done,
  ])
  // 直接返回本次提交的列表，调用方无需在替换成功后再发起可能失败的读取。
  return summaries
}

/**
 * 合并导入：在单个原子事务中保留已有项目、会话与附件原件，将暂存内容按 id 合并并同步搜索索引，然后清空暂存。
 * - 项目按 id 合并（新项目加入，已存在保留本地）；
 * - 会话按 id 合并（本地不存在直接新增；已存在则比较 updatedAt，导入更新才覆盖，否则保留本地）；
 * - 附件原件按 id 补齐（仅补齐本地缺失且被会话或项目引用的原件）。
 */
export const mergeStaging = async (
  projects: Project[]
): Promise<{ summaries: SessionSummary[]; projects: Project[]; importedCount: number }> => {
  const tx = (await getDB()).transaction(
    [
      'projects',
      'sessions',
      'sessionSummaries',
      'searchIndex',
      'files',
      'sessionsStaging',
      'filesStaging',
    ],
    'readwrite'
  )
  let summaries: SessionSummary[] = []
  let mergedProjectsList: Project[] = []
  let importedCount = 0

  await Promise.all([
    (async () => {
      try {
        const projectStore = tx.objectStore('projects')
        const sessionStore = tx.objectStore('sessions')
        const summaryStore = tx.objectStore('sessionSummaries')
        const indexStore = tx.objectStore('searchIndex')
        const fileStore = tx.objectStore('files')
        const stagingSessions = tx.objectStore('sessionsStaging')
        const stagingFiles = tx.objectStore('filesStaging')

        const existingProjects = await projectStore.getAll()
        const projectMap = new Map(existingProjects.map((project) => [project.id, project]))
        for (const project of projects) {
          if (!projectMap.has(project.id)) {
            await projectStore.put(project)
            projectMap.set(project.id, project)
          }
        }
        mergedProjectsList = [...projectMap.values()]
        const mergedProjectFileIds = collectProjectFileIds(mergedProjectsList)

        for (
          let cursor = await stagingSessions.openCursor();
          cursor;
          cursor = await cursor.continue()
        ) {
          const incoming = cursor.value
          const existing = await sessionStore.get(incoming.id)
          if (!existing || incoming.updatedAt > existing.updatedAt) {
            await sessionStore.put(incoming)
            await summaryStore.put(storedSummary(incoming))
            await indexStore.put(buildSearchIndexRecord(incoming))
            importedCount += 1
          }
        }
        await stagingSessions.clear()

        const fileIndex = summaryStore.index('fileIds')
        for (
          let cursor = await stagingFiles.openCursor();
          cursor;
          cursor = await cursor.continue()
        ) {
          const incomingFile = cursor.value
          if (
            (await fileStore.getKey(incomingFile.id)) === undefined &&
            (mergedProjectFileIds.has(incomingFile.id) || (await fileIndex.count(incomingFile.id)) > 0)
          ) {
            await fileStore.put(incomingFile)
          }
        }
        await stagingFiles.clear()

        summaries = (await summaryStore.getAll()).map(toSessionSummary)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])

  return { summaries, projects: mergedProjectsList, importedCount }
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
