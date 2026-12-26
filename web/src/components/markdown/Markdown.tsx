import clsx from 'clsx'
import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import type { Source } from '../../services/chat/view.js'
import { toMdAst } from '../../services/markdown/parse.js'
import { useScrollToBottom } from '../messages/scrollContext.js'
import { MarkdownAstNodes, MarkdownAstRenderer } from './MarkdownAstRenderer.js'
import { useThrottleMarkdownRender } from './useThrottleMarkdownRender.js'
import './markdown.css'
import './highlight.css'

const isBlankLine = (line: string): boolean => {
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i)
    if (code !== 32 && code !== 9) {
      return false
    }
  }
  return true
}

const getHtmlBlockEndPattern = (line: string): RegExp | null => {
  if (/^ {0,3}<(?:pre|script|style|textarea)(?:[\s>]|$)/i.test(line)) {
    const endRe = /<\/(?:pre|script|style|textarea)>/i
    return endRe.test(line) ? null : endRe
  }
  if (/^ {0,3}<!--/.test(line)) {
    return /-->/.test(line) ? null : /-->/
  }
  if (/^ {0,3}<\?/.test(line)) {
    return /\?>/.test(line) ? null : /\?>/
  }
  if (/^ {0,3}<![A-Z]/.test(line)) {
    return />/.test(line) ? null : />/
  }
  if (/^ {0,3}<!\[CDATA\[/.test(line)) {
    return /\]\]>/.test(line) ? null : /\]\]>/
  }
  return null
}

/**
 * 轻量顶层块切分器：
 * 正确识别围栏代码块（``` / ~~~）、数学块（$$...$$ / \[...\]）以及可跨空行的 HTML 块，
 * 仅在顶层空行后且下一非空行非缩进续行时安全切出已闭合的前置块，保留正在流式增长的末尾块。
 */
export const splitStreamingMarkdown = (
  input: string
): { sealed: string[]; active: string } => {
  const sealed: string[] = []
  const len = input.length
  let pos = 0
  let blockStart = 0
  let prevContentEnd = 0
  let pendingSplitEnd = -1

  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  let mathMode: 'dollar' | 'bracket' | null = null
  let htmlEndPattern: RegExp | null = null

  while (pos < len) {
    const nl = input.indexOf('\n', pos)
    const lineEnd = nl === -1 ? len : nl
    const contentEnd =
      lineEnd > pos && input.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd
    const rawLine = input.slice(pos, contentEnd)
    const blank = isBlankLine(rawLine)
    const nextPos = nl === -1 ? len : nl + 1

    if (fenceChar !== null) {
      const closeMatch = rawLine.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = null
        fenceLen = 0
      }
      if (!blank) {
        prevContentEnd = contentEnd
      }
      pos = nextPos
      continue
    }

    if (mathMode !== null) {
      if (mathMode === 'dollar' && /\$\$[ \t]*$/.test(rawLine)) {
        mathMode = null
      } else if (mathMode === 'bracket' && /\\\][ \t]*$/.test(rawLine)) {
        mathMode = null
      }
      if (!blank) {
        prevContentEnd = contentEnd
      }
      pos = nextPos
      continue
    }

    if (htmlEndPattern !== null) {
      if (htmlEndPattern.test(rawLine)) {
        htmlEndPattern = null
      }
      if (!blank) {
        prevContentEnd = contentEnd
      }
      pos = nextPos
      continue
    }

    if (blank) {
      if (pendingSplitEnd === -1 && prevContentEnd > blockStart) {
        pendingSplitEnd = prevContentEnd
      }
      pos = nextPos
      continue
    }

    if (pendingSplitEnd !== -1) {
      // 保留列表项多段落 / 嵌套缩进续行与前置块的归属关系
      const isIndentedContinuation = /^(?: {2,}|\t)/.test(rawLine)
      if (!isIndentedContinuation) {
        const chunk = input.slice(blockStart, pendingSplitEnd)
        if (chunk.trim().length > 0) {
          sealed.push(chunk)
        }
        blockStart = pos
      }
      pendingSplitEnd = -1
    }

    prevContentEnd = contentEnd

    const backtickFence = rawLine.match(/^ {0,3}(`{3,})[^`]*$/)
    if (backtickFence) {
      fenceChar = '`'
      fenceLen = backtickFence[1].length
      pos = nextPos
      continue
    }

    const tildeFence = rawLine.match(/^ {0,3}(~{3,})/)
    if (tildeFence) {
      fenceChar = '~'
      fenceLen = tildeFence[1].length
      pos = nextPos
      continue
    }

    const dollarMath = rawLine.match(/^ {0,3}\$\$(.*)$/)
    if (dollarMath) {
      const restMatches = dollarMath[1].match(/\$\$/g)
      if (!restMatches || restMatches.length % 2 === 0) {
        mathMode = 'dollar'
      }
      pos = nextPos
      continue
    }

    const bracketMath = rawLine.match(/^ {0,3}\\\[(.*)$/)
    if (bracketMath) {
      if (!/\\\][ \t]*$/.test(bracketMath[1])) {
        mathMode = 'bracket'
      }
      pos = nextPos
      continue
    }

    htmlEndPattern = getHtmlBlockEndPattern(rawLine)
    pos = nextPos
  }

  return {
    sealed,
    active: input.slice(blockStart),
  }
}

/** 流式期间的前置已闭合块：仅在自身文本/引用变化时解析，彻底跳过重复 AST 计算 */
const StableMarkdownBlock = memo(function StableMarkdownBlock({
  content,
  sources,
  disableLink,
}: {
  content: string
  sources?: Source[]
  disableLink: boolean
}) {
  const ast = useMemo(
    () => toMdAst(content, { sources, disableLink }),
    [content, sources, disableLink]
  )
  return <MarkdownAstNodes ast={ast} loading={false} allowCodeAutoCollapse={false} />
})

/** 流式期间的末尾活跃块：高频平滑节流解析并在提交后触发底部跟随 */
const ActiveMarkdownBlock = memo(function ActiveMarkdownBlock({
  content,
  sources,
  disableLink,
  onUpdate,
}: {
  content: string
  sources?: Source[]
  disableLink: boolean
  onUpdate: () => void
}) {
  const throttled = useThrottleMarkdownRender(content, true)
  const ast = useMemo(
    () => (throttled ? toMdAst(throttled, { sources, disableLink }) : null),
    [throttled, sources, disableLink]
  )
  const onUpdateRef = useRef(onUpdate)
  onUpdateRef.current = onUpdate

  useLayoutEffect(() => {
    onUpdateRef.current()
  }, [ast])

  return ast ? <MarkdownAstNodes ast={ast} loading allowCodeAutoCollapse={false} /> : null
})

const StreamingMarkdown = memo(function StreamingMarkdown({
  content,
  className,
  disableLink,
  sources,
  onUpdate,
}: {
  content: string
  className?: string
  disableLink: boolean
  sources?: Source[]
  onUpdate: () => void
}) {
  const { sealed, active } = useMemo(() => splitStreamingMarkdown(content), [content])
  const onUpdateRef = useRef(onUpdate)
  onUpdateRef.current = onUpdate

  useLayoutEffect(() => {
    onUpdateRef.current()
  }, [sealed.length])

  return (
    <div className={clsx('ds-markdown', className)}>
      {sealed.map((block, index) => (
        <StableMarkdownBlock
          key={index}
          content={block}
          sources={sources}
          disableLink={disableLink}
        />
      ))}
      {active ? (
        <ActiveMarkdownBlock
          key={sealed.length}
          content={active}
          sources={sources}
          disableLink={disableLink}
          onUpdate={onUpdate}
        />
      ) : null}
    </div>
  )
})

const CompletedMarkdown = memo(function CompletedMarkdown({
  content,
  className,
  disableLink,
  sources,
  allowCodeAutoCollapse,
  onUpdate,
}: {
  content: string
  className?: string
  disableLink: boolean
  sources?: Source[]
  allowCodeAutoCollapse: boolean
  onUpdate: () => void
}) {
  const ast = useMemo(
    () => toMdAst(content, { sources, disableLink }),
    [content, sources, disableLink]
  )
  return (
    <MarkdownAstRenderer
      className={className}
      ast={ast}
      loading={false}
      allowCodeAutoCollapse={allowCodeAutoCollapse}
      onUpdate={onUpdate}
    />
  )
})

/**
 * 渲染链路：
 * - 流式阶段：顶层块增量切分 → 前置闭合块 memo 稳定渲染 + 末尾活跃块高频平滑节流；
 * - 完成后：整篇精确解析渲染，确保跨块脚注与引用式链接完整无损。
 */
export const Markdown = memo(function Markdown({
  content,
  loading,
  cacheKey,
  className,
  disableLink,
  sources,
}: {
  content: string
  loading: boolean
  cacheKey: string
  className?: string
  disableLink: boolean
  sources?: Source[]
}) {
  const scrollToBottom = useScrollToBottom()
  // 历史已完成消息允许长代码块默认折叠；实时流式刚结束的消息保持展开避免阅读跳动。
  const mountedWhileLoadingRef = useRef({ key: cacheKey, loading })
  if (mountedWhileLoadingRef.current.key !== cacheKey) {
    mountedWhileLoadingRef.current = { key: cacheKey, loading }
  }

  if (!content) {
    return null
  }

  if (loading) {
    return (
      <StreamingMarkdown
        key={cacheKey}
        content={content}
        className={className}
        disableLink={disableLink}
        sources={sources}
        onUpdate={scrollToBottom}
      />
    )
  }

  return (
    <CompletedMarkdown
      key={cacheKey}
      content={content}
      className={className}
      disableLink={disableLink}
      sources={sources}
      allowCodeAutoCollapse={!mountedWhileLoadingRef.current.loading}
      onUpdate={scrollToBottom}
    />
  )
})
