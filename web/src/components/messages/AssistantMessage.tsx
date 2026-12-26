import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useRef } from 'react'
import { IconRefreshOutline16, IconWarningOutline16 } from '../base/icons.js'
import { describeReply } from '../../services/chat/describe.js'
import { getDraft, setDraftText } from '../../services/chat/drafts.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { continueReply, forkSession, regenerateReply } from '../../services/chat/store.js'
import { triggerHaptic } from '../../services/haptics.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { formatModelShortName } from '../session/ModelSwitcher.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { ReplyArea } from './ReplyArea.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'
const MAX_QUOTE_LENGTH = 240

const IconQuoteOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M6.75 4.25H3.5C2.80964 4.25 2.25 4.80964 2.25 5.5V8.25C2.25 8.94036 2.80964 9.5 3.5 9.5H5.5V10.25C5.5 11.2165 4.7165 12 3.75 12H3.25M13.75 4.25H10.5C9.80964 4.25 9.25 4.80964 9.25 5.5V8.25C9.25 8.94036 9.80964 9.5 10.5 9.5H12.5V10.25C12.5 11.2165 11.7165 12 10.75 12H10.25"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const IconForkOutline16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx={4.5} cy={3.5} r={1.65} stroke="currentColor" strokeWidth={1.35} />
    <circle cx={11.5} cy={3.5} r={1.65} stroke="currentColor" strokeWidth={1.35} />
    <circle cx={8} cy={12.5} r={1.65} stroke="currentColor" strokeWidth={1.35} />
    <path
      d="M4.5 5.25V6.5C4.5 7.88071 5.61929 9 7 9H9C10.3807 9 11.5 7.88071 11.5 6.5V5.25M8 9V10.75"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const buildQuoteMarkdown = (raw: string): string => {
  const normalized = raw.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    return ''
  }
  let excerpt = normalized
  if (excerpt.length > MAX_QUOTE_LENGTH) {
    const sliced = excerpt.slice(0, MAX_QUOTE_LENGTH)
    const breakAt = Math.max(
      sliced.lastIndexOf('\n'),
      sliced.lastIndexOf('。'),
      sliced.lastIndexOf('. '),
      sliced.lastIndexOf(' ')
    )
    excerpt = `${(breakAt > 80 ? sliced.slice(0, breakAt) : sliced).trimEnd()}…`
  }
  return excerpt
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

const focusChatInput = () => {
  requestAnimationFrame(() => {
    const textarea = document.querySelector<HTMLTextAreaElement>(
      '[data-chat-input-slot] textarea'
    )
    if (textarea && !textarea.disabled) {
      textarea.focus({ preventScroll: true })
      const end = textarea.value.length
      textarea.setSelectionRange(end, end)
    }
  })
}

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const messageRef = useRef<HTMLDivElement>(null)
  const pendingSelectionRef = useRef('')
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  const summaryEntry = `${message.id}-summary`
  const usage = message.usage
  const totalInputTokens = usage
    ? usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens
    : 0
  const hasMeta = !streaming && (Boolean(message.model) || Boolean(usage))

  const readSelectedInMessage = (): string => {
    const root = messageRef.current
    const selection = window.getSelection()
    if (!root || !selection || selection.rangeCount === 0) {
      return ''
    }
    const text = selection.toString().trim()
    if (!text) {
      return ''
    }
    const range = selection.getRangeAt(0)
    const anchorInside = selection.anchorNode !== null && root.contains(selection.anchorNode)
    const focusInside = selection.focusNode !== null && root.contains(selection.focusNode)
    const intersects =
      typeof range.intersectsNode === 'function' ? range.intersectsNode(root) : false
    return anchorInside || focusInside || intersects ? text : ''
  }

  const handleQuoteReply = () => {
    const selected = pendingSelectionRef.current || readSelectedInMessage()
    pendingSelectionRef.current = ''
    const quote = buildQuoteMarkdown(selected || responseText)
    if (!quote) {
      return
    }
    const existing = getDraft(sessionId).text
    const nextDraft = existing.trim() ? `${existing.trimEnd()}\n\n${quote}\n\n` : `${quote}\n\n`
    setDraftText(sessionId, nextDraft)
    triggerHaptic('light')
    focusChatInput()
  }

  const handleForkChat = () => {
    const forkedId = forkSession(sessionId, message.id)
    if (forkedId) {
      stopReadAloud()
      triggerHaptic('confirm')
      showToast({ key: 'forkChatDone' })
    }
  }

  return (
    <div ref={messageRef} className={styles.message}>
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={answer.markdown}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
        />
      ) : null}
      {waiting ? (
        <div className={styles.waiting}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('account')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {streaming ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {copyText ? <CopyButton text={copyText} /> : null}
            {responseText && !refused ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            {responseText && !refused ? (
              <IconButton
                icon={<IconQuoteOutline16 />}
                tooltip={t('quoteReply')}
                tooltipPlacement="bottom"
                onPointerDown={() => {
                  pendingSelectionRef.current = readSelectedInMessage()
                }}
                onClick={handleQuoteReply}
              />
            ) : null}
            <IconButton
              icon={<IconForkOutline16 />}
              tooltip={t('forkChat')}
              tooltipPlacement="bottom"
              disabled={busy}
              onClick={handleForkChat}
            />
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                stopReadAloud()
                regenerateReply(sessionId, message.id)
              }}
            />
          </div>
          {hasMeta ? (
            <div className={styles.meta}>
              {message.model ? (
                <span className={styles.modelTag}>{formatModelShortName(message.model, t)}</span>
              ) : null}
              {usage ? (
                <span
                  className={styles.usage}
                  title={t('tokenUsageTooltip', {
                    input: totalInputTokens.toLocaleString(),
                    uncached: usage.input_tokens.toLocaleString(),
                    cacheCreate: usage.cache_creation_input_tokens.toLocaleString(),
                    cacheRead: usage.cache_read_input_tokens.toLocaleString(),
                    output: usage.output_tokens.toLocaleString(),
                  })}
                >
                  {t('tokenUsageCompact', {
                    input: totalInputTokens.toLocaleString(),
                    output: usage.output_tokens.toLocaleString(),
                    cache: usage.cache_read_input_tokens.toLocaleString(),
                  })}
                </span>
              ) : null}
            </div>
          ) : null}
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
})
