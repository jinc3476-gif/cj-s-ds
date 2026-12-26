import clsx from 'clsx'
import { memo, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import Prism from 'prismjs'
import { useTranslate } from '../../i18n/index.js'
import { triggerHaptic } from '../../services/haptics.js'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import { copyText } from '../../utils/clipboard.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconCopyOutline16,
} from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import styles from './CodeBlock.module.css'

const COLLAPSE_LINE_THRESHOLD = 28
const PREVIEWABLE_LANGS = new Set(['html', 'htm', 'svg', 'mermaid'])

const countCodeLines = (code: string): number => {
  if (!code) {
    return 0
  }
  let count = 1
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) === 10) {
      count += 1
    }
  }
  return count
}

const IconWrapOutline14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M2 3.25H12M2 7H9.75C10.9926 7 12 8.00736 12 9.25C12 10.4926 10.9926 11.5 9.75 11.5H7.25M7.25 11.5L9 9.75M7.25 11.5L9 13.25M2 10.75H5"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const IconPreviewOutline14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M4.2 3.15C4.2 2.58 4.82 2.23 5.31 2.52L11.02 5.95C11.49 6.23 11.49 6.92 11.02 7.2L5.31 10.63C4.82 10.92 4.2 10.57 4.2 10V3.15Z"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinejoin="round"
    />
  </svg>
)

/** 代码块标题栏：左侧语言名 / Mermaid 切换，右侧预览、换行、折叠与复制 */
const CodeInfoRow = ({
  code,
  infostring,
  showDiagram,
  onToggleDiagram,
  canWrap,
  wrap,
  onToggleWrap,
  canCollapse,
  collapsed,
  onToggleCollapse,
  canPreview,
  onPreview,
}: {
  code: string
  infostring: string
  showDiagram: boolean
  onToggleDiagram?: () => void
  canWrap: boolean
  wrap: boolean
  onToggleWrap: () => void
  canCollapse: boolean
  collapsed: boolean
  onToggleCollapse: () => void
  canPreview: boolean
  onPreview: () => void
}) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(copyTimerRef.current), [])

  return (
    <div className={styles.container}>
      {onToggleDiagram ? (
        <div className="md-code-block-switch" aria-label={t('mermaidSwitchLabel')}>
          <button
            type="button"
            className={styles.button}
            aria-pressed={showDiagram}
            onClick={() => {
              if (!showDiagram) {
                onToggleDiagram()
              }
            }}
          >
            {t('mermaidDiagram')}
          </button>
          <button
            type="button"
            className={styles.button}
            aria-pressed={!showDiagram}
            onClick={() => {
              if (showDiagram) {
                onToggleDiagram()
              }
            }}
          >
            {t('mermaidCode')}
          </button>
        </div>
      ) : (
        <span className={styles.name}>{infostring}</span>
      )}
      <div className={styles.actions}>
        {canPreview ? (
          <button
            type="button"
            className={clsx(styles.button, styles.previewButton)}
            onClick={onPreview}
          >
            <IconPreviewOutline14 />
            <span>{t('codePreview')}</span>
          </button>
        ) : null}
        {canWrap ? (
          <button
            type="button"
            className={clsx(styles.button, wrap && styles.activeButton)}
            aria-pressed={wrap}
            onClick={onToggleWrap}
          >
            <IconWrapOutline14 />
            <span>{t(wrap ? 'codeNoWrap' : 'codeWrap')}</span>
          </button>
        ) : null}
        {canCollapse ? (
          <button
            type="button"
            className={styles.button}
            aria-expanded={!collapsed}
            onClick={onToggleCollapse}
          >
            <span className={clsx(styles.chevron, !collapsed && styles.chevronExpanded)}>
              <IconChevronDownOutline14 />
            </span>
            <span>{t(collapsed ? 'codeExpand' : 'codeCollapse')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={styles.button}
          onClick={async () => {
            if (!(await copyText(code))) {
              showToast({ key: 'copyFailed' })
              return
            }
            triggerHaptic('light')
            setCopied(true)
            clearTimeout(copyTimerRef.current)
            copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
          }}
        >
          {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
          <span>{t(copied ? 'copied' : 'copy')}</span>
        </button>
      </div>
    </div>
  )
}

/** 代码块：语言包按需加载，默认保留缩进横向滚动，支持自动换行、长代码折叠与 Artifacts 预览 */
export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
  allowAutoCollapse = !loading,
}: {
  code: string
  infostring: string
  loading?: boolean
  allowAutoCollapse?: boolean
}) {
  const t = useTranslate()
  const normalizedLang = infostring.trim().toLowerCase()
  const isMermaid = normalizedLang === 'mermaid'
  const canPreview = PREVIEWABLE_LANGS.has(normalizedLang)
  const lineCount = useMemo(() => countCodeLines(code), [code])
  const [showDiagram, setShowDiagram] = useState(true)
  const [wrap, setWrap] = useState(false)
  const [collapsed, setCollapsed] = useState(
    () => allowAutoCollapse && !isMermaid && lineCount > COLLAPSE_LINE_THRESHOLD
  )
  // 语言包注册在全局 Prism 上，每次渲染直接判断；加载完成后触发一次重渲染
  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)

  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    void loadHighlight(lang).then(() => {
      if (!unmounted) {
        rerender()
      }
    })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])

  const renderedHtml = useMemo(() => {
    const name = lang !== null && loaded ? lang : 'plaintext'
    return Prism.highlight(code, Prism.languages[name], name)
  }, [code, lang, loaded])

  const showingDiagram = isMermaid && showDiagram
  const canCollapse = !loading && !showingDiagram && lineCount > COLLAPSE_LINE_THRESHOLD
  const isCollapsed = canCollapse && collapsed

  const openPreview = () => {
    triggerHaptic('light')
    window.dispatchEvent(
      new CustomEvent('quovia-open-artifact', {
        detail: { code, language: infostring },
      })
    )
  }

  return (
    <div className="md-code-block" data-wrap={wrap ? 'true' : undefined}>
      <div className="md-code-block-banner">
        <CodeInfoRow
          code={code}
          infostring={infostring}
          showDiagram={showDiagram}
          onToggleDiagram={
            isMermaid
              ? () => {
                  triggerHaptic('light')
                  setShowDiagram((show) => !show)
                }
              : undefined
          }
          canWrap={!isMermaid}
          wrap={wrap}
          onToggleWrap={() => {
            triggerHaptic('light')
            setWrap((value) => !value)
          }}
          canCollapse={canCollapse}
          collapsed={isCollapsed}
          onToggleCollapse={() => {
            triggerHaptic('light')
            setCollapsed((value) => !value)
          }}
          canPreview={canPreview}
          onPreview={openPreview}
        />
      </div>
      {showingDiagram ? (
        <MermaidDiagram code={code} loading={loading} />
      ) : (
        <>
          <pre
            data-wrap={wrap ? 'true' : undefined}
            data-collapsed={isCollapsed ? 'true' : undefined}
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
          {isCollapsed ? (
            <button
              type="button"
              className={styles.expandFooter}
              onClick={() => {
                triggerHaptic('light')
                setCollapsed(false)
              }}
            >
              <IconChevronDownOutline14 />
              <span>{t('codeExpand')}</span>
              <span className={styles.lineCount}>{lineCount}</span>
            </button>
          ) : null}
        </>
      )}
    </div>
  )
})
