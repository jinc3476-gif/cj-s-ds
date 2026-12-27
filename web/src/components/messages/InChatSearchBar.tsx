import clsx from 'clsx'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { registerBackHandler } from '../../app/android.js'
import { useTranslate } from '../../i18n/index.js'
import type { Message } from '../../services/chat/types.js'
import { triggerHaptic } from '../../services/haptics.js'
import { IconCloseFill14, IconCloseOutline16 } from '../base/icons.js'
import styles from './InChatSearchBar.module.css'

const SEARCH_HIGHLIGHT_ALL = 'quovia-search-hit'
const SEARCH_HIGHLIGHT_ACTIVE = 'quovia-search-hit-active'
const MAX_RANGES = 1000
const MAX_AUTO_EXPAND_THINKING = 8
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SVG'])

type HighlightLike = { priority?: number }
type HighlightCtor = new (...ranges: Range[]) => HighlightLike
type CssWithHighlights = { highlights?: Map<string, HighlightLike> }

type SearchMatch = {
  range: Range
  messageId: string | null
}

export type InChatSearchLaunch = {
  query: string
  targetMessageId?: string
  token: number
}

const getHighlightsApi = (): {
  registry: Map<string, HighlightLike>
  HighlightCtor: HighlightCtor
} | null => {
  if (typeof CSS === 'undefined') {
    return null
  }
  const registry = (CSS as unknown as CssWithHighlights).highlights
  const ctor = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight
  return registry && ctor ? { registry, HighlightCtor: ctor } : null
}

const clearHighlights = () => {
  const api = getHighlightsApi()
  if (!api) {
    return
  }
  api.registry.delete(SEARCH_HIGHLIGHT_ALL)
  api.registry.delete(SEARCH_HIGHLIGHT_ACTIVE)
}

const applyHighlights = (matches: SearchMatch[], activeIndex: number) => {
  const api = getHighlightsApi()
  if (!api) {
    return
  }
  if (matches.length === 0) {
    api.registry.delete(SEARCH_HIGHLIGHT_ALL)
    api.registry.delete(SEARCH_HIGHLIGHT_ACTIVE)
    return
  }
  const allHighlight = new api.HighlightCtor(...matches.map((item) => item.range))
  allHighlight.priority = 1
  api.registry.set(SEARCH_HIGHLIGHT_ALL, allHighlight)

  const active = matches[activeIndex]
  if (active) {
    const activeHighlight = new api.HighlightCtor(active.range)
    activeHighlight.priority = 2
    api.registry.set(SEARCH_HIGHLIGHT_ACTIVE, activeHighlight)
  } else {
    api.registry.delete(SEARCH_HIGHLIGHT_ACTIVE)
  }
}

const shouldSkipNode = (node: Node): boolean => {
  const parent = node.parentElement
  if (!parent) {
    return true
  }
  if (SKIP_TAGS.has(parent.tagName)) {
    return true
  }
  if (parent.closest('[aria-hidden="true"]')) {
    return true
  }
  return false
}

const collectMatches = (root: HTMLElement, query: string): SearchMatch[] => {
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return []
  }
  const matches: SearchMatch[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (shouldSkipNode(node)) {
      continue
    }
    const text = node.textContent ?? ''
    if (!text) {
      continue
    }
    const lower = text.toLowerCase()
    const messageEl = node.parentElement?.closest<HTMLElement>('[data-message-id]')
    const messageId = messageEl?.dataset.messageId ?? null
    let from = 0
    while (from < lower.length && matches.length < MAX_RANGES) {
      const idx = lower.indexOf(needle, from)
      if (idx === -1) {
        break
      }
      const range = document.createRange()
      range.setStart(node, idx)
      range.setEnd(node, idx + needle.length)
      matches.push({ range, messageId })
      from = idx + needle.length
    }
    if (matches.length >= MAX_RANGES) {
      break
    }
  }
  return matches
}

/** 找出思考过程中包含关键词的助手消息 id，用于友好展开被折叠的思考区以便命中与高亮。 */
const findThinkingMatchMessageIds = (messages: readonly Message[], query: string): string[] => {
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return []
  }
  const ids: string[] = []
  for (const message of messages) {
    if (message.role !== 'assistant' || message.stopReason === 'refusal') {
      continue
    }
    const matched = message.blocks.some(
      (block) => block.type === 'thinking' && block.thinking.toLowerCase().includes(needle)
    )
    if (matched) {
      ids.push(message.id)
    }
  }
  return ids
}

const expandCollapsedThinking = (
  root: HTMLElement,
  messageIds: readonly string[],
  priorityId: string | null
): boolean => {
  if (messageIds.length === 0) {
    return false
  }
  const ordered =
    priorityId && messageIds.includes(priorityId)
      ? [priorityId, ...messageIds.filter((id) => id !== priorityId)]
      : messageIds
  let expandedAny = false
  let expandedCount = 0
  for (const id of ordered) {
    if (expandedCount >= MAX_AUTO_EXPAND_THINKING) {
      break
    }
    const messageEl = root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    if (!messageEl) {
      continue
    }
    const toggleBtn = messageEl.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
    if (toggleBtn) {
      toggleBtn.click()
      expandedAny = true
      expandedCount += 1
    }
  }
  return expandedAny
}

const scrollMatchIntoView = (match: SearchMatch, scrollContainer: HTMLElement | null) => {
  const containerNode = match.range.startContainer
  const anchorEl =
    containerNode.nodeType === Node.ELEMENT_NODE
      ? (containerNode as Element)
      : containerNode.parentElement
  if (!anchorEl) {
    return
  }

  // 若命中元素仍在折叠区域内，先尝试展开对应思考区。
  const hiddenWrap = anchorEl.closest('[aria-hidden="true"]')
  if (hiddenWrap) {
    const messageEl = anchorEl.closest<HTMLElement>('[data-message-id]')
    const toggleBtn = messageEl?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
    if (toggleBtn) {
      toggleBtn.click()
    }
  }

  const rangeRect = match.range.getBoundingClientRect()
  const anchorRect = anchorEl.getBoundingClientRect()
  if (
    scrollContainer &&
    rangeRect.height > 0 &&
    anchorRect.height > scrollContainer.clientHeight * 0.75
  ) {
    const scrollRect = scrollContainer.getBoundingClientRect()
    const targetTop =
      scrollContainer.scrollTop +
      (rangeRect.top - scrollRect.top) -
      (scrollRect.height - rangeRect.height) / 2
    scrollContainer.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
    return
  }

  anchorEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
}

const SearchIcon = () => (
  <svg
    width={14}
    height={14}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
)

const ChevronUpIcon = () => (
  <svg
    width={14}
    height={14}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m18 15-6-6-6 6" />
  </svg>
)

const ChevronDownIcon = () => (
  <svg
    width={14}
    height={14}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
)

/**
 * 对话内查找上下定位浮条：
 * - 响应顶栏菜单 `quovia-open-inchat-search` 事件、`Ctrl/Cmd+F` 与侧栏搜索跳转自动预填；
 * - 通过 CSS Custom Highlight API 注册全部命中（`quovia-search-hit`）与当前聚焦命中（`quovia-search-hit-active`）；
 * - 支持 Enter/Shift+Enter 上下切换、Escape/Android 返回键关闭及自动展开被折叠的命中思考区。
 */
export const InChatSearchBar = ({
  sessionId,
  messages,
  contentRef,
  scrollRef,
  launch,
  onScrollToMatch,
  onActiveMessageChange,
}: {
  sessionId: string
  messages: readonly Message[]
  contentRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
  launch: InChatSearchLaunch | null
  onScrollToMatch: () => void
  onActiveMessageChange?: (messageId: string | null) => void
}) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [total, setTotal] = useState(0)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const matchesRef = useRef<SearchMatch[]>([])
  const activeIndexRef = useRef(0)
  const preferredMessageIdRef = useRef<string | null>(null)
  const lastLaunchTokenRef = useRef<number | null>(null)
  const prevSessionIdRef = useRef(sessionId)
  const settleScrollTimerRef = useRef<number | undefined>(undefined)
  const messagesRef = useRef(messages)
  messagesRef.current = messages

  const focusInput = useCallback(() => {
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (input) {
        input.focus({ preventScroll: true })
        input.select()
      }
    })
  }, [])

  const close = useCallback(() => {
    window.clearTimeout(settleScrollTimerRef.current)
    setOpen(false)
    setTotal(0)
    setActiveIndex(0)
    matchesRef.current = []
    activeIndexRef.current = 0
    preferredMessageIdRef.current = null
    clearHighlights()
    onActiveMessageChange?.(null)
  }, [onActiveMessageChange])

  const focusMatchAt = useCallback(
    (index: number, shouldScroll: boolean) => {
      const matches = matchesRef.current
      if (matches.length === 0) {
        activeIndexRef.current = 0
        setActiveIndex(0)
        clearHighlights()
        onActiveMessageChange?.(null)
        return
      }
      const wrapped = ((index % matches.length) + matches.length) % matches.length
      activeIndexRef.current = wrapped
      setActiveIndex(wrapped)
      const active = matches[wrapped]
      onActiveMessageChange?.(active?.messageId ?? null)
      applyHighlights(matches, wrapped)
      if (shouldScroll && active) {
        onScrollToMatch()
        requestAnimationFrame(() => {
          scrollMatchIntoView(active, scrollRef.current)
        })
      }
    },
    [onActiveMessageChange, onScrollToMatch, scrollRef]
  )

  const runScan = useCallback(
    (searchText: string, shouldScroll: boolean, allowExpandThinking: boolean) => {
      const root = contentRef.current
      const trimmed = searchText.trim()
      if (!root || !trimmed) {
        matchesRef.current = []
        setTotal(0)
        activeIndexRef.current = 0
        setActiveIndex(0)
        clearHighlights()
        onActiveMessageChange?.(null)
        return
      }

      let expandedThinking = false
      if (allowExpandThinking) {
        const thinkingIds = findThinkingMatchMessageIds(messagesRef.current, trimmed)
        expandedThinking = expandCollapsedThinking(root, thinkingIds, preferredMessageIdRef.current)
      }

      const matches = collectMatches(root, trimmed)
      matchesRef.current = matches
      setTotal(matches.length)

      if (matches.length === 0) {
        activeIndexRef.current = 0
        setActiveIndex(0)
        clearHighlights()
        onActiveMessageChange?.(null)
        if (expandedThinking) {
          requestAnimationFrame(() => {
            runScan(searchText, shouldScroll, false)
          })
        }
        return
      }

      let nextIndex = activeIndexRef.current
      const preferredId = preferredMessageIdRef.current
      if (preferredId) {
        const matchedIdx = matches.findIndex((item) => item.messageId === preferredId)
        if (matchedIdx !== -1) {
          nextIndex = matchedIdx
          preferredMessageIdRef.current = null
        } else if (!expandedThinking) {
          nextIndex = 0
          preferredMessageIdRef.current = null
        }
      } else if (nextIndex >= matches.length) {
        nextIndex = 0
      }

      focusMatchAt(nextIndex, shouldScroll)

      if (expandedThinking) {
        requestAnimationFrame(() => {
          runScan(searchText, shouldScroll, false)
        })
        if (shouldScroll) {
          window.clearTimeout(settleScrollTimerRef.current)
          settleScrollTimerRef.current = window.setTimeout(() => {
            const active = matchesRef.current[activeIndexRef.current]
            if (active) {
              scrollMatchIntoView(active, scrollRef.current)
            }
          }, 260)
        }
      }
    },
    [contentRef, focusMatchAt, onActiveMessageChange, scrollRef]
  )

  // 会话切换时关闭旧查找浮条并清理高亮（若本次切换由侧栏搜索跳转触发，launch 效果会立即打开）。
  useEffect(() => {
    if (prevSessionIdRef.current !== sessionId) {
      prevSessionIdRef.current = sessionId
      close()
    }
  }, [sessionId, close])

  // 侧栏搜索跳转时自动打开浮条并预填关键词。
  useEffect(() => {
    if (!launch || launch.token === lastLaunchTokenRef.current) {
      return
    }
    const trimmed = launch.query.trim()
    if (!trimmed) {
      return
    }
    lastLaunchTokenRef.current = launch.token
    preferredMessageIdRef.current = launch.targetMessageId ?? null
    activeIndexRef.current = 0
    setQuery(trimmed)
    setOpen(true)
  }, [launch])

  // 监听顶栏菜单事件与 Ctrl/Cmd+F 快捷键。
  useEffect(() => {
    const onOpenEvent = () => {
      preferredMessageIdRef.current = null
      setOpen(true)
      focusInput()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        if (document.querySelector('[aria-modal="true"]')) {
          return
        }
        event.preventDefault()
        preferredMessageIdRef.current = null
        setOpen(true)
        focusInput()
      } else if (event.key === 'Escape' && open) {
        if (document.querySelector('[aria-modal="true"]')) {
          return
        }
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('quovia-open-inchat-search', onOpenEvent)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('quovia-open-inchat-search', onOpenEvent)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, close, focusInput])

  // 注册 Android 系统返回键优先关闭查找条。
  useEffect(() => {
    if (!open) {
      return
    }
    return registerBackHandler(() => {
      close()
      return true
    })
  }, [open, close])

  // 卸载时清理 CSS Custom Highlight 注册与延迟滚动定时器。
  useEffect(
    () => () => {
      window.clearTimeout(settleScrollTimerRef.current)
      clearHighlights()
    },
    []
  )

  // 打开或关键词变化时重新扫描并定位到当前命中项。
  useEffect(() => {
    if (!open) {
      clearHighlights()
      return
    }
    const trimmed = query.trim()
    if (!trimmed) {
      matchesRef.current = []
      setTotal(0)
      activeIndexRef.current = 0
      setActiveIndex(0)
      clearHighlights()
      onActiveMessageChange?.(null)
      return
    }
    // 立即扫描当前可见 DOM；若有折叠思考区命中，稍微防抖后再自动展开以免逐字输入频繁展开。
    const immediateExpand = preferredMessageIdRef.current !== null
    const rafId = requestAnimationFrame(() => {
      runScan(query, true, immediateExpand)
    })
    const expandTimer = immediateExpand
      ? undefined
      : window.setTimeout(() => {
          const root = contentRef.current
          if (!root) {
            return
          }
          const thinkingIds = findThinkingMatchMessageIds(messagesRef.current, trimmed)
          if (expandCollapsedThinking(root, thinkingIds, preferredMessageIdRef.current)) {
            requestAnimationFrame(() => {
              runScan(query, matchesRef.current.length === 0, false)
            })
          }
        }, 200)
    return () => {
      cancelAnimationFrame(rafId)
      if (expandTimer !== undefined) {
        window.clearTimeout(expandTimer)
      }
    }
  }, [open, query, sessionId, runScan, contentRef, onActiveMessageChange])

  // 当对话内容在查找条打开期间发生变化（如流式输出、展开思考区、切换分支）时刷新高亮与计数。
  useEffect(() => {
    const root = contentRef.current
    if (!open || !query.trim() || !root) {
      return
    }
    let rafId: number | null = null
    const observer = new MutationObserver(() => {
      if (rafId !== null) {
        return
      }
      rafId = requestAnimationFrame(() => {
        rafId = null
        const hasPendingJump = preferredMessageIdRef.current !== null
        runScan(query, hasPendingJump, false)
      })
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
      }
    }
  }, [open, query, contentRef, runScan])

  const stepMatch = (delta: number) => {
    if (matchesRef.current.length === 0) {
      return
    }
    triggerHaptic('light')
    focusMatchAt(activeIndexRef.current + delta, true)
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) {
      return
    }
    if (event.key === 'Enter' || event.key === 'F3') {
      event.preventDefault()
      stepMatch(event.shiftKey ? -1 : 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }

  if (!open) {
    return null
  }

  const counterText = total > 0 ? `${activeIndex + 1} / ${total}` : '0 / 0'

  return (
    <div className={styles.anchor} data-no-sider-swipe="">
      <div className={styles.bar} role="search" aria-label={t('inChatSearch')}>
        <span className={styles.searchIcon}>
          <SearchIcon />
        </span>
        <input
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          className={styles.input}
          aria-label={t('inChatSearch')}
          placeholder={t('inChatSearchPlaceholder')}
          value={query}
          onChange={(event) => {
            preferredMessageIdRef.current = null
            activeIndexRef.current = 0
            setQuery(event.target.value)
          }}
          onKeyDown={handleInputKeyDown}
        />
        {query ? (
          <button
            type="button"
            className={styles.clearBtn}
            aria-label={t('searchChatsClear')}
            onClick={() => {
              preferredMessageIdRef.current = null
              activeIndexRef.current = 0
              setQuery('')
              focusInput()
            }}
          >
            <IconCloseFill14 />
          </button>
        ) : null}
        <span className={clsx(styles.count, total === 0 && styles.countEmpty)} aria-live="polite">
          {counterText}
        </span>
        <span className={styles.divider} aria-hidden="true" />
        <button
          type="button"
          className={styles.navBtn}
          aria-label={t('inChatSearchPrev')}
          title={t('inChatSearchPrev')}
          disabled={total === 0}
          onClick={() => stepMatch(-1)}
        >
          <ChevronUpIcon />
        </button>
        <button
          type="button"
          className={styles.navBtn}
          aria-label={t('inChatSearchNext')}
          title={t('inChatSearchNext')}
          disabled={total === 0}
          onClick={() => stepMatch(1)}
        >
          <ChevronDownIcon />
        </button>
        <button
          type="button"
          className={styles.navBtn}
          aria-label={t('close')}
          title={t('close')}
          onClick={close}
        >
          <IconCloseOutline16 />
        </button>
      </div>
    </div>
  )
}
