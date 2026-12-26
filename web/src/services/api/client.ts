import { translate, type TranslationMessage } from '../../i18n/index.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import type {
  ApiErrorBody,
  BalanceInfo,
  CreateMessageRequest,
  FileListResponse,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
  UserBalanceResponse,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
/** Anthropic 兼容接口的前缀 */
const ANTHROPIC_BASE_URL = `${API_ORIGIN}/anthropic/v1`
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  // DeepSeek 兼容接口的鉴权方式，也可使用 Authorization: Bearer。
  'x-api-key': apiKey,
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** 解析 GET /models 返回的模型 ID 列表 */
const parseModelIds = (body: unknown): string[] => {
  if (typeof body !== 'object' || body === null || !('data' in body)) {
    return []
  }
  const list = (body as { data?: unknown }).data
  if (!Array.isArray(list)) {
    return []
  }
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item === 'object' && item !== null && 'id' in item) {
      const id = (item as { id?: unknown }).id
      if (typeof id === 'string' && id.trim()) {
        seen.add(id.trim())
      }
    }
  }
  return [...seen]
}

/** GET /models 获取账号可用模型列表（不产生费用） */
export const fetchAvailableModels = async (
  apiKey: string,
  signal?: AbortSignal
): Promise<string[]> => {
  const response = await request(`${API_ORIGIN}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
  try {
    return parseModelIds(await response.json())
  } catch {
    return []
  }
}

/** 用 GET /models 校验 API Key（不产生费用），同时返回可用模型列表 */
export const verifyApiKey = (apiKey: string, signal?: AbortSignal): Promise<string[]> =>
  fetchAvailableModels(apiKey, signal)

/** GET /user/balance 查询 DeepSeek API 账户余额 */
export const fetchUserBalance = async (
  apiKey: string,
  signal?: AbortSignal
): Promise<UserBalanceResponse> => {
  const response = await request(`${API_ORIGIN}/user/balance`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
    signal,
  })
  const raw: unknown = await response.json().catch(() => null)
  if (typeof raw !== 'object' || raw === null) {
    throw new ApiError('protocol', 'Invalid balance response')
  }
  const record = raw as Record<string, unknown>
  const infos = Array.isArray(record.balance_infos)
    ? record.balance_infos.flatMap((entry): BalanceInfo[] => {
        if (typeof entry !== 'object' || entry === null) {
          return []
        }
        const item = entry as Record<string, unknown>
        if (typeof item.currency !== 'string' || typeof item.total_balance !== 'string') {
          return []
        }
        return [
          {
            currency: item.currency,
            total_balance: item.total_balance,
            granted_balance: typeof item.granted_balance === 'string' ? item.granted_balance : '0',
            topped_up_balance:
              typeof item.topped_up_balance === 'string' ? item.topped_up_balance : '0',
          },
        ]
      })
    : []
  return {
    is_available: Boolean(record.is_available),
    balance_infos: infos,
  }
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', file)
  const response = await request(`${ANTHROPIC_BASE_URL}/files`, {
    method: 'POST',
    headers: anthropicHeaders(apiKey, true),
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/** GET /anthropic/v1/files 查询当前 API 账号云端已上传的文件列表 */
export const listFiles = async (
  apiKey: string,
  options?: { limit?: number; afterId?: string },
  signal?: AbortSignal
): Promise<FileListResponse> => {
  const params = new URLSearchParams()
  if (options?.limit !== undefined && Number.isFinite(options.limit) && options.limit > 0) {
    params.set('limit', String(Math.floor(options.limit)))
  }
  if (options?.afterId) {
    params.set('after_id', options.afterId)
  }
  const query = params.toString()
  const response = await request(`${ANTHROPIC_BASE_URL}/files${query ? `?${query}` : ''}`, {
    method: 'GET',
    headers: {
      ...anthropicHeaders(apiKey, true),
      Accept: 'application/json',
    },
    signal,
  })
  const raw: unknown = await response.json().catch(() => null)
  if (typeof raw !== 'object' || raw === null) {
    throw new ApiError('protocol', 'Invalid file list response')
  }
  const record = raw as Record<string, unknown>
  const items = Array.isArray(record.data)
    ? record.data.flatMap((entry): FileObject[] => {
        if (typeof entry !== 'object' || entry === null) {
          return []
        }
        const item = entry as Record<string, unknown>
        if (typeof item.id !== 'string' || typeof item.filename !== 'string') {
          return []
        }
        return [
          {
            id: item.id,
            type: 'file',
            size_bytes: typeof item.size_bytes === 'number' ? item.size_bytes : 0,
            created_at: typeof item.created_at === 'string' ? item.created_at : '',
            filename: item.filename,
            mime_type: typeof item.mime_type === 'string' ? item.mime_type : '',
          },
        ]
      })
    : []
  return {
    data: items,
    ...(typeof record.has_more === 'boolean' ? { has_more: record.has_more } : {}),
    ...(typeof record.first_id === 'string' || record.first_id === null
      ? { first_id: record.first_id }
      : {}),
    ...(typeof record.last_id === 'string' || record.last_id === null
      ? { last_id: record.last_id }
      : {}),
  }
}

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  await request(`${ANTHROPIC_BASE_URL}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: anthropicHeaders(apiKey, true),
  })
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(`${ANTHROPIC_BASE_URL}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, hasFile(body)),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}
