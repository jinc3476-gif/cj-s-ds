import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { registerBackHandler } from '../../app/android.js'
import {
  IconChevronDownOutline14,
  IconCopyOutline16,
  IconDownloadOutline16,
  IconMenuOutline20,
  IconNewChatOutline20,
  IconSearchOutline16,
} from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import {
  copySessionFullText,
  exportSessionMarkdown,
} from '../../services/chat/exportMarkdown.js'
import { newChatIn, togglePinSession, useChatStore } from '../../services/chat/store.js'
import { triggerHaptic } from '../../services/haptics.js'
import { printChatAsPdf } from '../../services/nativeFiles.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { ReleaseHistoryButton } from '../updates/ReleaseHistory.js'
import { ModelSwitcher } from './ModelSwitcher.js'
import styles from './MobileHeader.module.css'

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

const TitleMenuTrigger = ({
  title,
  open,
  toggle,
  ariaLabel,
}: {
  title: string
  open: boolean
  toggle: () => void
  ariaLabel: string
}) => {
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle

  useEffect(() => {
    if (!open) {
      return
    }
    return registerBackHandler(() => {
      toggleRef.current()
      return true
    })
  }, [open])

  return (
    <button
      type="button"
      className={clsx(styles.titleTrigger, open && styles.titleTriggerOpen)}
      aria-label={ariaLabel}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={() => {
        triggerHaptic('light')
        toggle()
      }}
    >
      <span className={styles.titleText}>{title}</span>
      <span className={clsx(styles.titleChevron, open && styles.titleChevronOpen)} aria-hidden="true">
        <IconChevronDownOutline14 />
      </span>
    </button>
  )
}

/**
 * 移动端三段式高呼吸感顶栏：
 * - 左侧：[☰ 侧栏菜单]
 * - 中央：对话页为「标题快捷菜单 + 极简模型切换」双行精排；欢迎页为渐变 Quovia 字标/项目名 + 极简模型切换
 * - 右侧：对话页 [✎ 新对话] + [🔔 版本历史铃铛]；欢迎页仅保留 [🔔 版本历史铃铛]
 */
export const MobileHeader = ({ title, sessionId }: { title?: string; sessionId?: string }) => {
  const t = useTranslate()
  const projectId = useChatStore((s) => s.activeProjectId)
  const pinned = useChatStore((s) =>
    sessionId ? Boolean(s.sessions.find((item) => item.id === sessionId)?.pinned) : false
  )
  const displayTitle = title || t('untitledChat')

  return (
    <header className={styles.header}>
      <div className={styles.left}>
        <IconButton
          size="xl"
          tone="primary"
          icon={<IconMenuOutline20 />}
          aria-label={t('expandSiderbarButton')}
          onClick={openMobileSider}
        />
      </div>

      <div className={styles.center}>
        {sessionId ? (
          <>
            <Menu
              options={[
                {
                  key: 'in-chat-search',
                  label: t('inChatSearch'),
                  icon: <IconSearchOutline16 />,
                  onSelect: () => {
                    triggerHaptic('light')
                    window.dispatchEvent(new CustomEvent('quovia-open-inchat-search'))
                  },
                },
                {
                  key: 'pin',
                  label: t(pinned ? 'unpinChat' : 'pinChat'),
                  icon: <PinIcon />,
                  onSelect: () => {
                    triggerHaptic('light')
                    togglePinSession(sessionId)
                  },
                },
                {
                  key: 'copy-full',
                  label: t('copyFullChat'),
                  icon: <IconCopyOutline16 />,
                  onSelect: () => void copySessionFullText(sessionId),
                },
                {
                  key: 'export-md',
                  label: t('exportMarkdown'),
                  icon: <IconDownloadOutline16 />,
                  onSelect: () => void exportSessionMarkdown(sessionId),
                },
                {
                  key: 'export-pdf',
                  label: t('exportPdf'),
                  icon: <PdfIcon />,
                  onSelect: () => {
                    triggerHaptic('light')
                    printChatAsPdf(displayTitle)
                  },
                },
              ]}
            >
              {({ open, toggle }) => (
                <TitleMenuTrigger
                  title={displayTitle}
                  open={open}
                  toggle={toggle}
                  ariaLabel={`${displayTitle} · ${t('chatActions')}`}
                />
              )}
            </Menu>
            <ModelSwitcher subtle align="center" />
          </>
        ) : (
          <>
            <div className={styles.brandTitle}>
              {title ?? <span className="quovia-wordmark">{t('appName')}</span>}
            </div>
            <ModelSwitcher subtle align="center" />
          </>
        )}
      </div>

      <div className={styles.actions}>
        {sessionId ? (
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconNewChatOutline20 />}
            aria-label={t(projectId ? 'newProjectChat' : 'newChat')}
            onClick={() => {
              triggerHaptic('light')
              newChatIn(projectId)
            }}
          />
        ) : null}
        <ReleaseHistoryButton />
      </div>
    </header>
  )
}
