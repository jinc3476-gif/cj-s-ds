import clsx from 'clsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import {
  clearJumpTarget,
  selectMessageVersion,
  useChatStore,
} from '../../services/chat/store.js'
import type { Message, Session } from '../../services/chat/types.js'
import { triggerHaptic } from '../../services/haptics.js'
import { MessageErrorBoundary } from '../base/ErrorBoundary.js'
import { IconChevronDownOutline14 } from '../base/icons.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { UserMessage } from './UserMessage.js'
import styles from './MessageList.module.css'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
/** 距底部超过该值时展示「回到底部」悬浮按钮 */
const JUMP_BUTTON_THRESHOLD = 120
/** 显著向上位移阈值：过滤流式排版子像素抖动，避免误断底部跟随 */
const UNSTICK_UPWARD_DELTA = 8
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }
const SEARCH_HIGHLIGHT_NAME = 'quovia-search-hit'

/** 使用 CSS Custom Highlight API 高亮目标消息内匹配的关键词，不破坏 React DOM 树。 */
const applyTextHighlight = (root: HTMLElement, query: string): (() => void) => {
  const needle = query.trim().toLowerCase()
  const cssWithHighlights = CSS as unknown as {
    highlights?: Map<string, unknown>
  }
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown })
    .Highlight
  if (!needle || !cssWithHighlights.highlights || !HighlightCtor) {
    return () => {}
  }
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? ''
    const lower = text.toLowerCase()
    let from = 0
    while (from < lower.length && ranges.length < 32) {
      const idx = lower.indexOf(needle, from)
      if (idx === -1) {
        break
      }
      const range = document.createRange()
      range.setStart(node, idx)
      range.setEnd(node, idx + needle.length)
      ranges.push(range)
      from = idx + needle.length
    }
  }
  if (ranges.length === 0) {
    return () => {}
  }
  cssWithHighlights.highlights.set(SEARCH_HIGHLIGHT_NAME, new HighlightCtor(...ranges))
  return () => {
    cssWithHighlights.highlights?.delete(SEARCH_HIGHLIGHT_NAME)
  }
}

export const MessageList = ({
  session,
  streaming,
  footer,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const jumpTarget = useChatStore((state) => state.jumpTarget)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const scrollHeightRef = useRef(0)
  const userInteractingRef = useRef(false)
  const userDraggedRef = useRef(false)
  const touchStartYRef = useRef<number | null>(null)
  const interactionTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const [showScrollButton, setShowScrollButton] = useState(false)
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const messages = getVisibleMessages(session)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  const updateScrollButton = useCallback(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    setShowScrollButton(distance > JUMP_BUTTON_THRESHOLD)
  }, [])
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
      scrollHeightRef.current = el.scrollHeight
      setShowScrollButton(false)
    }
  }, [])
  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    stickyRef.current = true
    userInteractingRef.current = false
    userDraggedRef.current = false
    clearTimeout(interactionTimerRef.current)
    triggerHaptic('light')
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setShowScrollButton(false)
  }, [])

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(() => {
      if (stickyRef.current) {
        scrollToBottom()
      } else {
        updateScrollButton()
      }
    })
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, scrollToBottom, updateScrollButton])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
      }
      restoreScrollRef.current = null
      updateScrollButton()
      return
    }
    const currentJump = useChatStore.getState().jumpTarget
    if (currentJump && currentJump.sessionId === session.id) {
      return
    }
    stickyRef.current = true
    scrollToBottom()
  }, [session.id, lastMessageId, scrollToBottom, updateScrollButton])

  // 搜索正文跳转：滚动到命中消息并高亮提示。
  useEffect(() => {
    if (!jumpTarget || jumpTarget.sessionId !== session.id) {
      return
    }
    const scroll = scrollRef.current
    if (!scroll) {
      return
    }
    const targetEl = scroll.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(jumpTarget.messageId)}"]`
    )
    if (!targetEl) {
      clearJumpTarget()
      return
    }
    stickyRef.current = false
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedId(jumpTarget.messageId)
    const clearTextHighlight = applyTextHighlight(targetEl, jumpTarget.query)
    clearJumpTarget()
    const timer = window.setTimeout(() => {
      setHighlightedId((current) => (current === jumpTarget.messageId ? null : current))
      clearTextHighlight()
    }, 2800)
    return () => {
      window.clearTimeout(timer)
      clearTextHighlight()
    }
  }, [jumpTarget, session.id, messages.length])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming]
  )

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      el.scrollTop = scrollTopRef.current
      scrollHeightRef.current = el.scrollHeight
      updateScrollButton()
    }

    const markUserInteracting = (durationMs: number) => {
      userInteractingRef.current = true
      clearTimeout(interactionTimerRef.current)
      interactionTimerRef.current = setTimeout(() => {
        userInteractingRef.current = false
        userDraggedRef.current = false
      }, durationMs)
    }

    const onWheel = (event: WheelEvent) => {
      userDraggedRef.current = true
      markUserInteracting(320)
      if (event.deltaY < 0 && el.scrollHeight > el.clientHeight) {
        stickyRef.current = false
      }
    }

    const onTouchStart = (event: TouchEvent) => {
      touchStartYRef.current = event.touches[0]?.clientY ?? null
      userInteractingRef.current = true
      userDraggedRef.current = false
      clearTimeout(interactionTimerRef.current)
    }

    const onTouchMove = (event: TouchEvent) => {
      const startY = touchStartYRef.current
      const currentY = event.touches[0]?.clientY
      if (startY === null || currentY === undefined) {
        return
      }
      const deltaY = currentY - startY
      if (Math.abs(deltaY) > 4) {
        userDraggedRef.current = true
      }
      if (deltaY > UNSTICK_UPWARD_DELTA) {
        stickyRef.current = false
      }
    }

    const onTouchEnd = () => {
      touchStartYRef.current = null
      markUserInteracting(450)
    }

    const onPointerDown = (event: PointerEvent) => {
      // 仅在桌面端直接拖拽滚动条时视为滚动交互，避免普通点击按钮误断跟随。
      if (event.pointerType === 'mouse' && event.target === el) {
        userDraggedRef.current = true
        markUserInteracting(1200)
      }
    }

    const onScroll = () => {
      const currentTop = el.scrollTop
      const currentHeight = el.scrollHeight
      const distance = currentHeight - currentTop - el.clientHeight
      const nearBottom = distance < STICKY_THRESHOLD
      const upwardDelta = scrollTopRef.current - currentTop
      const contentShrank = currentHeight < scrollHeightRef.current

      if (nearBottom) {
        if (upwardDelta <= UNSTICK_UPWARD_DELTA) {
          stickyRef.current = true
        }
      } else if (
        (userInteractingRef.current && upwardDelta > 2) ||
        (userInteractingRef.current && userDraggedRef.current && distance > STICKY_THRESHOLD) ||
        (upwardDelta > UNSTICK_UPWARD_DELTA && !contentShrank)
      ) {
        stickyRef.current = false
      }

      scrollTopRef.current = currentTop
      scrollHeightRef.current = currentHeight
      setShowScrollButton(distance > JUMP_BUTTON_THRESHOLD)
    }

    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', onTouchEnd, { passive: true })
    el.addEventListener('pointerdown', onPointerDown, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      el.removeEventListener('pointerdown', onPointerDown)
      clearTimeout(interactionTimerRef.current)
    }
  }, [isMobile, scrollToBottom, updateScrollButton])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  const jumpMessageId = jumpTarget?.sessionId === session.id ? jumpTarget.messageId : null
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div ref={isMobile ? undefined : scrollRef} className={styles.container}>
        <div ref={isMobile ? scrollRef : undefined} className={styles.scroll}>
          <div ref={contentRef} className={styles.column}>
            {messages.map((message, index) => {
              const isHighlighted = highlightedId === message.id
              const keepVisible =
                isHighlighted ||
                message.id === jumpMessageId ||
                (streaming && index === lastIndex) ||
                index === lastIndex
              return (
                <div
                  key={message.id}
                  data-message-id={message.id}
                  className={clsx(
                    styles.messageItem,
                    keepVisible && styles.messageVisible,
                    isHighlighted && styles.messageHighlighted
                  )}
                >
                  <MessageErrorBoundary resetKey={message.id}>
                    {message.role === 'user' ? (
                      <UserMessage
                        sessionId={session.id}
                        message={message}
                        retryUploadId={uploadRetryId}
                        isFirst={index === 0}
                        isLast={index === lastIndex || index === lastIndex - 1}
                        busy={streaming}
                        versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                        onSelectVersion={selectVersion}
                      />
                    ) : (
                      <AssistantMessage
                        sessionId={session.id}
                        message={message}
                        isLast={index === lastIndex}
                        streaming={streaming && index === lastIndex}
                        busy={streaming}
                        versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                        onSelectVersion={selectVersion}
                      />
                    )}
                  </MessageErrorBoundary>
                </div>
              )
            })}
          </div>
        </div>
        <div className={styles.footerSlot} data-chat-input-slot="">
          {showScrollButton ? (
            <button
              type="button"
              className={styles.scrollToBottomButton}
              aria-label={t('scrollToBottom')}
              title={t('scrollToBottom')}
              onClick={jumpToBottom}
            >
              <IconChevronDownOutline14 />
            </button>
          ) : null}
          {footer}
        </div>
      </div>
    </ScrollToBottomContext.Provider>
  )
}
