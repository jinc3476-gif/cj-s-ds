import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import {
  copySessionFullText,
  exportSessionMarkdown,
} from '../../services/chat/exportMarkdown.js'
import type { Session } from '../../services/chat/types.js'
import { togglePinSession, useChatStore } from '../../services/chat/store.js'
import { printChatAsPdf } from '../../services/nativeFiles.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconCopyOutline16,
  IconDownloadOutline16,
  IconEllipsisOutline16,
  IconSearchOutline16,
} from '../base/icons.js'
import { Menu } from '../base/Menu.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { MobileHeader } from './MobileHeader.js'
import { ModelSwitcher } from './ModelSwitcher.js'
import { SessionStatsBar } from './SessionStatsBar.js'
import styles from './SessionView.module.css'

const PinIcon = () => (
  <svg
    width={15}
    height={15}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 17v5" />
    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </svg>
)

const PdfIcon = () => (
  <svg
    width={15}
    height={15}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
    <path d="M14 2v6h6" />
    <path d="M8 13h8" />
    <path d="M8 17h5" />
  </svg>
)

/** 会话页：标题栏（移动端为顶栏）+ 模型切换 + 导出操作 + 消息列表，输入框吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const project = useChatStore((s) => s.projects.find((p) => p.id === session.projectId))
  const title = [project?.name, session.title || t('untitledChat')].filter(Boolean).join(' / ')
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader title={title} sessionId={session.id} />
      ) : (
        <div className={styles.header}>
          <div className={clsx(styles.headerLeft, siderCollapsed && styles.withCollapsedSider)}>
            <ModelSwitcher />
            <div className={styles.title}>{title}</div>
          </div>
          <div className={styles.headerActions}>
            <Menu
              options={[
                {
                  key: 'in-chat-search',
                  label: t('inChatSearch'),
                  icon: <IconSearchOutline16 />,
                  onSelect: () => {
                    window.dispatchEvent(new CustomEvent('quovia-open-inchat-search'))
                  },
                },
                {
                  key: 'pin',
                  label: t(session.pinned ? 'unpinChat' : 'pinChat'),
                  icon: <PinIcon />,
                  onSelect: () => togglePinSession(session.id),
                },
                {
                  key: 'copy-full',
                  label: t('copyFullChat'),
                  icon: <IconCopyOutline16 />,
                  onSelect: () => void copySessionFullText(session),
                },
                {
                  key: 'export-md',
                  label: t('exportMarkdown'),
                  icon: <IconDownloadOutline16 />,
                  onSelect: () => void exportSessionMarkdown(session),
                },
                {
                  key: 'export-pdf',
                  label: t('exportPdf'),
                  icon: <PdfIcon />,
                  onSelect: () => printChatAsPdf(title),
                },
              ]}
            >
              {({ toggle }) => (
                <IconButton
                  size="m"
                  icon={<IconEllipsisOutline16 />}
                  tooltip={t('chatActions')}
                  tooltipPlacement="bottom"
                  onClick={toggle}
                />
              )}
            </Menu>
          </div>
        </div>
      )}
      <SessionStatsBar session={session} />
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer}>
            <ChatInput sessionId={session.id} />
            <div className={styles.caveat}>{t('contentCaveat')}</div>
          </div>
        }
      />
    </div>
  )
}
