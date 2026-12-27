import clsx from 'clsx'
import Prism from 'prismjs'
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { registerBackHandler } from '../../app/android.js'
import { useTheme } from '../../app/theme.js'
import { useTranslate } from '../../i18n/index.js'
import { triggerHaptic } from '../../services/haptics.js'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import { renderMermaid } from '../../services/markdown/mermaid.js'
import { saveFileSmart, saveImageToGallery } from '../../services/nativeFiles.js'
import { copyText } from '../../utils/clipboard.js'
import { createId } from '../../utils/id.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconCloseFill14,
  IconCloseOutline16,
  IconCopyOutline16,
  IconDownloadOutline16,
  IconRefreshOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { showToast } from '../base/toastState.js'
import styles from './ArtifactPreview.module.css'

export type ArtifactKind = 'html' | 'svg' | 'mermaid'

export const ARTIFACT_SANDBOX = 'allow-scripts allow-modals'
export const ARTIFACT_CSP =
  "default-src 'unsafe-inline' 'unsafe-eval' data: blob:; img-src data: blob: https:; style-src 'unsafe-inline' data: blob:; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'none';"

const ARTIFACT_SANDBOX_SRC = 'artifact-sandbox.html'
const ARTIFACT_SANDBOX_BOOT_TYPE = 'quovia-sandbox-boot'
const ARTIFACT_RENDER_TYPE = 'quovia-render-artifact'

const isFileProtocol = (): boolean =>
  typeof window !== 'undefined' && window.location.protocol === 'file:'

const MIN_ZOOM = 0.5
const MAX_ZOOM = 3
const ZOOM_STEP = 0.25
const MAX_RUNTIME_ERRORS = 20
const MAX_PNG_CANVAS_EDGE = 4096
const MAX_PNG_CANVAS_PIXELS = 16_777_216
const PNG_EXPORT_SCALE = 2
const PNG_EXPORT_PADDING = 24

const clampZoom = (value: number): number =>
  Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)) * 100) / 100

export const resolveArtifactKind = (language: string, code = ''): ArtifactKind => {
  const normalized = language.trim().toLowerCase()
  if (normalized === 'mermaid') {
    return 'mermaid'
  }
  if (normalized === 'svg' || normalized === 'image/svg+xml') {
    return 'svg'
  }
  if (
    (normalized === 'xml' || !normalized) &&
    /^\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(code)
  ) {
    return 'svg'
  }
  return 'html'
}

const buildErrorMonitorScript = (token: string, includeSvgZoomBridge: boolean): string => {
  const safeToken = JSON.stringify(token).replace(/</g, '\\u003c')
  const svgBridge = includeSvgZoomBridge
    ? `var scale=1,tx=0,ty=0;function clamp(v){return Math.round(Math.min(3,Math.max(0.5,v))*100)/100;}function apply(){var st=document.getElementById('quovia-svg-stage');if(!st)return;st.style.transform='translate3d('+tx+'px,'+ty+'px,0) scale('+scale+')';}function sync(){try{window.parent.postMessage({type:'quovia-artifact-zoom-sync',token:T,scale:scale},'*');}catch(_){}}window.addEventListener('message',function(ev){if(ev.source!==window.parent||!ev.data||ev.data.token!==T)return;if(ev.data.type==='quovia-artifact-zoom'&&typeof ev.data.scale==='number'){scale=clamp(ev.data.scale);if(ev.data.reset){tx=0;ty=0;}apply();}});window.addEventListener('DOMContentLoaded',function(){try{window.parent.postMessage({type:'quovia-artifact-ready',token:T},'*');}catch(_){}var vp=document.getElementById('quovia-svg-viewport');if(!vp)return;var drag=null,pinch=null;vp.addEventListener('wheel',function(ev){ev.preventDefault();var rect=vp.getBoundingClientRect();var px=ev.clientX-(rect.left+rect.width/2);var py=ev.clientY-(rect.top+rect.height/2);var next=clamp(scale*(ev.deltaY<0?1.12:1/1.12));if(next===scale)return;var ratio=next/scale;tx=px-(px-tx)*ratio;ty=py-(py-ty)*ratio;scale=next;apply();sync();},{passive:false});vp.addEventListener('pointerdown',function(ev){if(ev.pointerType!=='mouse'||ev.button!==0)return;drag={x:ev.clientX,y:ev.clientY,tx:tx,ty:ty};vp.setPointerCapture(ev.pointerId);});vp.addEventListener('pointermove',function(ev){if(!drag)return;tx=drag.tx+(ev.clientX-drag.x);ty=drag.ty+(ev.clientY-drag.y);apply();});vp.addEventListener('pointerup',function(){drag=null;});vp.addEventListener('pointercancel',function(){drag=null;});vp.addEventListener('touchstart',function(ev){if(ev.touches.length===2){var a=ev.touches[0],b=ev.touches[1];pinch={d:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)||1,s:scale,mx:(a.clientX+b.clientX)/2,my:(a.clientY+b.clientY)/2,tx:tx,ty:ty};drag=null;}else if(ev.touches.length===1){drag={x:ev.touches[0].clientX,y:ev.touches[0].clientY,tx:tx,ty:ty};pinch=null;}},{passive:true});vp.addEventListener('touchmove',function(ev){if(ev.touches.length===2&&pinch){ev.preventDefault();var a=ev.touches[0],b=ev.touches[1];var d=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)||1;var mx=(a.clientX+b.clientX)/2,my=(a.clientY+b.clientY)/2;var rect=vp.getBoundingClientRect();var cx=rect.left+rect.width/2,cy=rect.top+rect.height/2;var next=clamp(pinch.s*(d/pinch.d));var ratio=next/pinch.s;tx=(mx-cx)-((pinch.mx-cx)-pinch.tx)*ratio;ty=(my-cy)-((pinch.my-cy)-pinch.ty)*ratio;scale=next;apply();sync();}else if(ev.touches.length===1&&drag){ev.preventDefault();tx=drag.tx+(ev.touches[0].clientX-drag.x);ty=drag.ty+(ev.touches[0].clientY-drag.y);apply();}},{passive:false});vp.addEventListener('touchend',function(ev){if(ev.touches.length===1){drag={x:ev.touches[0].clientX,y:ev.touches[0].clientY,tx:tx,ty:ty};pinch=null;}else{drag=null;pinch=null;}});vp.addEventListener('dblclick',function(){scale=scale>1.05?1:2;tx=0;ty=0;apply();sync();});});`
    : ''
  return `<script>(function(){var T=${safeToken},sent=0,last='';function report(m){if(sent>=${MAX_RUNTIME_ERRORS})return;var s=String(m||'Unknown error');if(s.length>500)s=s.slice(0,500)+'…';if(s===last)return;last=s;sent++;try{window.parent.postMessage({type:'quovia-artifact-error',token:T,message:s},'*');}catch(_){}}window.addEventListener('error',function(e){var msg=(e&&e.message)||((e&&e.error&&(e.error.message||e.error))||'Script error');if(e&&e.lineno){msg+=' (line '+e.lineno+(e.colno?':'+e.colno:'')+')';}report(msg);});window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;var msg=r&&typeof r==='object'&&'message'in r?r.message:r;report('Unhandled Promise: '+(msg||'Unknown rejection'));});${svgBridge}})();</script>`
}

/** 在跳过 HTML 注释的前提下查找首个匹配指定标签名的开标签结束偏移。 */
const findTagEndOutsideComments = (html: string, tagPattern: RegExp): number => {
  const commentRe = /<!--[\s\S]*?-->/g
  let cursor = 0
  while (cursor < html.length) {
    commentRe.lastIndex = cursor
    const commentMatch = commentRe.exec(html)
    const sliceEnd = commentMatch ? commentMatch.index : html.length
    const segment = html.slice(cursor, sliceEnd)
    const tagMatch = tagPattern.exec(segment)
    if (tagMatch && tagMatch.index !== undefined) {
      return cursor + tagMatch.index + tagMatch[0].length
    }
    if (!commentMatch) {
      break
    }
    cursor = commentMatch.index + commentMatch[0].length
  }
  return -1
}

/** 构建受严格 CSP 与运行错误钩子保护的 HTML 沙盒文档。 */
export const buildSandboxedHtmlDoc = (code: string, token: string): string => {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`
  const errorHook = buildErrorMonitorScript(token, false)
  const uncommented = code.replace(/<!--[\s\S]*?-->/g, '')
  const hasCharset = /<meta\b[^>]*\bcharset\s*=/i.test(uncommented)
  const hasViewport = /<meta\b[^>]*\bname\s*=\s*['"]?viewport['"]?/i.test(uncommented)
  const headInject = [
    cspMeta,
    hasCharset ? '' : '<meta charset="utf-8">',
    hasViewport ? '' : '<meta name="viewport" content="width=device-width,initial-scale=1">',
    errorHook,
  ]
    .filter(Boolean)
    .join('\n')

  const headEnd = findTagEndOutsideComments(code, /<head\b[^>]*>/i)
  if (headEnd !== -1) {
    return `${code.slice(0, headEnd)}\n${headInject}\n${code.slice(headEnd)}`
  }

  const htmlEnd = findTagEndOutsideComments(code, /<html\b[^>]*>/i)
  if (htmlEnd !== -1) {
    return `${code.slice(0, htmlEnd)}\n<head>\n${headInject}\n</head>\n${code.slice(htmlEnd)}`
  }

  const doctypeEnd = findTagEndOutsideComments(code, /<!doctype\b[^>]*>/i)
  if (doctypeEnd !== -1) {
    return `${code.slice(0, doctypeEnd)}\n<head>\n${headInject}\n</head>\n${code.slice(doctypeEnd)}`
  }

  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    headInject,
    "<style>html,body{margin:0;min-height:100%;background:#ffffff;color:#0f1115;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}*,*::before,*::after{box-sizing:border-box;}</style>",
    '</head>',
    '<body>',
    code,
    '</body>',
    '</html>',
  ].join('\n')
}

const parseSvgAspectHint = (
  code: string
): { hasExplicitSize: boolean; width?: number; height?: number } => {
  const openTagMatch = code.match(/<svg\b([^>]*)>/i)
  if (!openTagMatch) {
    return { hasExplicitSize: false }
  }
  const attrs = openTagMatch[1]
  const widthMatch = attrs.match(/\bwidth\s*=\s*['"]?\s*([0-9.]+)\s*(px)?\s*['"]?/i)
  const heightMatch = attrs.match(/\bheight\s*=\s*['"]?\s*([0-9.]+)\s*(px)?\s*['"]?/i)
  if (widthMatch && heightMatch) {
    const w = Number.parseFloat(widthMatch[1])
    const h = Number.parseFloat(heightMatch[1])
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { hasExplicitSize: true, width: w, height: h }
    }
  }
  const viewBoxMatch = attrs.match(
    /\bviewBox\s*=\s*['"]\s*[+-]?[0-9.]+[\s,]+[+-]?[0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*['"]/i
  )
  if (viewBoxMatch) {
    const w = Number.parseFloat(viewBoxMatch[1])
    const h = Number.parseFloat(viewBoxMatch[2])
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { hasExplicitSize: false, width: w, height: h }
    }
  }
  return { hasExplicitSize: false }
}

/** 构建居中自适应白/深色棋盘格画布的 SVG 沙盒文档，内置 50%~300% 缩放与手势平移。 */
export const buildSandboxedSvgDoc = (code: string, token: string, dark: boolean): string => {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`
  const errorHook = buildErrorMonitorScript(token, true)
  const hint = parseSvgAspectHint(code)
  const bgBase = dark ? '#1a1c20' : '#f4f6f9'
  const bgTile = dark ? 'rgba(255,255,255,0.045)' : 'rgba(15,17,21,0.05)'
  const svgSizingRule = hint.hasExplicitSize
    ? '#quovia-svg-stage > svg{display:block;max-width:min(88vw,1200px);max-height:82vh;height:auto;}'
    : hint.width && hint.height
      ? `#quovia-svg-stage > svg{display:block;width:min(86vw,${Math.round(hint.width)}px);max-height:82vh;aspect-ratio:${hint.width}/${hint.height};height:auto;}`
      : '#quovia-svg-stage > svg{display:block;width:min(82vw,680px);max-height:80vh;height:auto;}'

  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    cspMeta,
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    errorHook,
    `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background-color:${bgBase};background-image:linear-gradient(45deg,${bgTile} 25%,transparent 25%),linear-gradient(-45deg,${bgTile} 25%,transparent 25%),linear-gradient(45deg,transparent 75%,${bgTile} 75%),linear-gradient(-45deg,transparent 75%,${bgTile} 75%);background-size:20px 20px;background-position:0 0,0 10px,10px -10px,-10px 0;}#quovia-svg-viewport{width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none;user-select:none;cursor:grab;}#quovia-svg-viewport:active{cursor:grabbing;}#quovia-svg-stage{display:inline-flex;align-items:center;justify-content:center;padding:24px;transform-origin:center center;will-change:transform;}${svgSizingRule}</style>`,
    '</head>',
    '<body>',
    '<div id="quovia-svg-viewport">',
    `<div id="quovia-svg-stage">${code}</div>`,
    '</div>',
    '</body>',
    '</html>',
  ].join('\n')
}

const makeExportFilename = (prefix: string, ext: string): string => {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14)
  return `${prefix}-${stamp}.${ext}`
}

const normalizeSvgNamespace = (svgMarkup: string): string => {
  if (/xmlns\s*=\s*['"]http:\/\/www\.w3\.org\/2000\/svg['"]/i.test(svgMarkup)) {
    return svgMarkup
  }
  return svgMarkup.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
}

const resolveSvgDimensions = (
  svgEl: SVGSVGElement,
  currentScale: number
): { width: number; height: number } => {
  const vb = svgEl.viewBox?.baseVal
  if (vb && vb.width > 0 && vb.height > 0) {
    return { width: vb.width, height: vb.height }
  }
  const attrW = Number.parseFloat(svgEl.getAttribute('width') ?? '')
  const attrH = Number.parseFloat(svgEl.getAttribute('height') ?? '')
  if (Number.isFinite(attrW) && Number.isFinite(attrH) && attrW > 0 && attrH > 0) {
    return { width: attrW, height: attrH }
  }
  const rect = svgEl.getBoundingClientRect()
  const safeScale = currentScale > 0 ? currentScale : 1
  const width = Math.max(200, Math.round(rect.width / safeScale))
  const height = Math.max(120, Math.round(rect.height / safeScale))
  return { width, height }
}

const replaceForeignObjectsWithSvgText = (svgRoot: SVGSVGElement, dark: boolean): void => {
  const ns = 'http://www.w3.org/2000/svg'
  const objects = Array.from(svgRoot.querySelectorAll('foreignObject'))
  const fallbackFill = dark ? '#f3f4f6' : '#111827'
  for (const fo of objects) {
    const rawText = (fo.textContent ?? '').replace(/\s+/g, ' ').trim()
    const x = Number.parseFloat(fo.getAttribute('x') ?? '0') || 0
    const y = Number.parseFloat(fo.getAttribute('y') ?? '0') || 0
    const w = Number.parseFloat(fo.getAttribute('width') ?? '0') || 0
    const h = Number.parseFloat(fo.getAttribute('height') ?? '0') || 0
    const textEl = document.createElementNS(ns, 'text')
    textEl.setAttribute('x', String(x + w / 2))
    textEl.setAttribute('y', String(y + h / 2))
    textEl.setAttribute('text-anchor', 'middle')
    textEl.setAttribute('dominant-baseline', 'central')
    textEl.setAttribute('fill', fallbackFill)
    textEl.setAttribute('font-size', '14')
    textEl.setAttribute('font-family', 'system-ui, -apple-system, sans-serif')
    textEl.textContent = rawText
    fo.parentNode?.replaceChild(textEl, fo)
  }
}

const loadSvgDataImage = (svgXml: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to load SVG into image'))
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgXml)}`
  })

const drawSvgXmlToPngBlob = async (
  svgXml: string,
  width: number,
  height: number,
  dark: boolean
): Promise<Blob> => {
  const paddedW = width + PNG_EXPORT_PADDING * 2
  const paddedH = height + PNG_EXPORT_PADDING * 2
  const edgeLimitScale = Math.min(
    PNG_EXPORT_SCALE,
    MAX_PNG_CANVAS_EDGE / Math.max(1, paddedW, paddedH),
    Math.sqrt(MAX_PNG_CANVAS_PIXELS / Math.max(1, paddedW * paddedH))
  )
  const scale = Math.max(1, edgeLimitScale)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(paddedW * scale))
  canvas.height = Math.max(1, Math.round(paddedH * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    canvas.width = 0
    canvas.height = 0
    throw new Error('2D canvas context unavailable')
  }
  try {
    const img = await loadSvgDataImage(svgXml)
    ctx.fillStyle = dark ? '#19191b' : '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(
      img,
      Math.round(PNG_EXPORT_PADDING * scale),
      Math.round(PNG_EXPORT_PADDING * scale),
      Math.round(width * scale),
      Math.round(height * scale)
    )
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      try {
        canvas.toBlob((out) => resolve(out), 'image/png')
      } catch (error) {
        reject(error)
      }
    })
    if (!blob || blob.size === 0) {
      throw new Error('Empty PNG output')
    }
    return blob
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

const renderMermaidSvgToPngBlob = async (
  svgEl: SVGSVGElement,
  dark: boolean,
  currentScale: number
): Promise<Blob> => {
  const { width, height } = resolveSvgDimensions(svgEl, currentScale)
  const prepareClone = (stripForeignObjects: boolean): string => {
    const clone = svgEl.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink')
    clone.setAttribute('width', String(Math.ceil(width)))
    clone.setAttribute('height', String(Math.ceil(height)))
    if (!clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', `0 0 ${Math.ceil(width)} ${Math.ceil(height)}`)
    }
    clone.style.removeProperty('max-width')
    if (stripForeignObjects) {
      replaceForeignObjectsWithSvgText(clone, dark)
    }
    return new XMLSerializer().serializeToString(clone)
  }

  try {
    return await drawSvgXmlToPngBlob(prepareClone(false), width, height, dark)
  } catch {
    return drawSvgXmlToPngBlob(prepareClone(true), width, height, dark)
  }
}

type ArtifactPayload = {
  code: string
  language: string
  openId: number
}

type ArtifactPreviewState = {
  artifact: ArtifactPayload | null
}

const useArtifactPreview = create<ArtifactPreviewState>(() => ({ artifact: null }))
let nextOpenId = 1

export const openArtifactPreview = (code: string, language: string): void => {
  useArtifactPreview.setState({
    artifact: {
      code,
      language: language.trim() || 'html',
      openId: nextOpenId++,
    },
  })
}

export const closeArtifactPreview = (): void => {
  useArtifactPreview.setState({ artifact: null })
}

const IconShield14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path
      d="M7 1.25L2.25 3.1V6.65C2.25 9.6 4.28 12.1 7 12.85C9.72 12.1 11.75 9.6 11.75 6.65V3.1L7 1.25Z"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinejoin="round"
    />
    <path
      d="M5.15 6.95L6.4 8.2L9.05 5.55"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const IconArtifact16 = () => (
  <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect
      x="1.75"
      y="2.25"
      width="12.5"
      height="11.5"
      rx="2.75"
      stroke="currentColor"
      strokeWidth="1.35"
    />
    <path d="M1.75 5.5H14.25" stroke="currentColor" strokeWidth="1.2" />
    <path
      d="M6.4 8.2L4.9 9.7L6.4 11.2M9.6 8.2L11.1 9.7L9.6 11.2"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const IconZoomOut14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path d="M3 7H11" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
  </svg>
)

const IconZoomIn14 = () => (
  <svg width={14} height={14} viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path d="M7 3V11M3 7H11" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
  </svg>
)

const ArtifactCodeView = ({ code, language }: { code: string; language: string }) => {
  const normalized = language.trim().toLowerCase()
  const highlightInput = normalized === 'htm' || normalized === 'svg' ? 'html' : normalized
  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(highlightInput)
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
    const grammarName = lang !== null && loaded ? lang : 'plaintext'
    const grammar = Prism.languages[grammarName] ?? Prism.languages.plaintext
    return Prism.highlight(code, grammar, grammarName)
  }, [code, lang, loaded])

  return (
    <div className={clsx('md-code-block', styles.codeView)}>
      <pre className={styles.codePre} dangerouslySetInnerHTML={{ __html: renderedHtml }} />
    </div>
  )
}

type MermaidTransform = {
  scale: number
  x: number
  y: number
}

type TouchGestureState =
  | {
      mode: 'pan'
      startX: number
      startY: number
      originX: number
      originY: number
    }
  | {
      mode: 'pinch'
      startDist: number
      startScale: number
      startMidX: number
      startMidY: number
      originX: number
      originY: number
    }

const ArtifactPreviewModal = ({
  artifact,
  onClose,
}: {
  artifact: ArtifactPayload
  onClose: () => void
}) => {
  const t = useTranslate()
  const dark = useTheme() === 'dark'
  const kind = useMemo(
    () => resolveArtifactKind(artifact.language, artifact.code),
    [artifact.language, artifact.code]
  )
  const [tab, setTab] = useState<'preview' | 'code'>('preview')
  const [runState, setRunState] = useState(() => ({ key: 1, token: createId() }))
  const [copied, setCopied] = useState(false)
  const [exporting, setExporting] = useState<'file' | 'png' | null>(null)
  const [runtimeErrors, setRuntimeErrors] = useState<string[]>([])
  const [errorExpanded, setErrorExpanded] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [iframeReady, setIframeReady] = useState(false)
  const [mermaidState, setMermaidState] = useState<{
    status: 'loading' | 'ready' | 'empty' | 'error'
    svg: string
  }>({ status: 'loading', svg: '' })
  const [draggingCanvas, setDraggingCanvas] = useState(false)

  const useSrcDocFallback = isFileProtocol()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const injectedFrameRef = useRef<HTMLIFrameElement | null>(null)
  const currentTokenRef = useRef(runState.token)
  currentTokenRef.current = runState.token

  const wrappedDoc = useMemo(() => {
    if (kind === 'mermaid') {
      return ''
    }
    if (kind === 'svg') {
      return buildSandboxedSvgDoc(artifact.code, runState.token, dark)
    }
    return buildSandboxedHtmlDoc(artifact.code, runState.token)
  }, [artifact.code, dark, kind, runState.token])

  const wrappedDocRef = useRef(wrappedDoc)
  wrappedDocRef.current = wrappedDoc

  const injectArtifactDoc = useCallback(() => {
    if (useSrcDocFallback || kind === 'mermaid') {
      return
    }
    const iframe = iframeRef.current
    const iframeWin = iframe?.contentWindow
    const html = wrappedDocRef.current
    if (!iframe || !iframeWin || !html || injectedFrameRef.current === iframe) {
      return
    }
    injectedFrameRef.current = iframe
    iframeWin.postMessage({ type: ARTIFACT_RENDER_TYPE, html }, '*')
  }, [kind, useSrcDocFallback])
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mermaidCanvasRef = useRef<HTMLDivElement>(null)
  const mermaidStageRef = useRef<HTMLDivElement>(null)
  const transformRef = useRef<MermaidTransform>({ scale: 1, x: 0, y: 0 })
  const mouseDragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)
  const touchGestureRef = useRef<TouchGestureState | null>(null)
  const lastTapRef = useRef(0)

  const applyMermaidTransform = useCallback((next: MermaidTransform, syncZoomState = true) => {
    const clamped: MermaidTransform = {
      scale: clampZoom(next.scale),
      x: next.x,
      y: next.y,
    }
    transformRef.current = clamped
    if (mermaidStageRef.current) {
      mermaidStageRef.current.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0) scale(${clamped.scale})`
    }
    if (syncZoomState) {
      setZoom(clamped.scale)
    }
  }, [])

  const resetCanvasTransform = useCallback(() => {
    applyMermaidTransform({ scale: 1, x: 0, y: 0 })
  }, [applyMermaidTransform])

  useEffect(
    () => () => {
      clearTimeout(copyTimerRef.current)
      injectedFrameRef.current = null
    },
    []
  )

  useEffect(() => {
    if (kind === 'svg') {
      setIframeReady(false)
      setZoom(1)
    }
  }, [dark, kind])

  // Android 返回键（LIFO 栈）与桌面 Escape 关闭
  useEffect(() => {
    const unregisterBack = registerBackHandler(() => {
      onClose()
      return true
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      unregisterBack()
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  // 校验来自当前沙盒 iframe 的 postMessage（强制校验 event.source 与 token）
  useEffect(() => {
    if (kind === 'mermaid') {
      return
    }
    const onMessage = (event: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow
      if (!iframeWin || event.source !== iframeWin) {
        return
      }
      if (!event.data || typeof event.data !== 'object') {
        return
      }
      const data = event.data as {
        type?: unknown
        token?: unknown
        message?: unknown
        scale?: unknown
      }
      if (data.type === ARTIFACT_SANDBOX_BOOT_TYPE) {
        injectArtifactDoc()
        return
      }
      if (data.token !== currentTokenRef.current) {
        return
      }
      if (data.type === 'quovia-artifact-error') {
        const msg = typeof data.message === 'string' ? data.message.trim() : ''
        if (!msg) {
          return
        }
        setRuntimeErrors((prev) => {
          if (prev.length >= MAX_RUNTIME_ERRORS || prev.at(-1) === msg) {
            return prev
          }
          return [...prev, msg]
        })
        return
      }
      if (data.type === 'quovia-artifact-ready') {
        setIframeReady(true)
        return
      }
      if (data.type === 'quovia-artifact-zoom-sync' && typeof data.scale === 'number') {
        setZoom(clampZoom(data.scale))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [injectArtifactDoc, kind])

  // Mermaid 高清矢量渲染
  useEffect(() => {
    if (kind !== 'mermaid') {
      return
    }
    const trimmed = artifact.code.trim()
    if (!trimmed) {
      setMermaidState({ status: 'empty', svg: '' })
      return
    }
    let cancelled = false
    setMermaidState((prev) => (prev.svg ? prev : { status: 'loading', svg: '' }))
    void renderMermaid(artifact.code, dark, () => cancelled)
      .then((svg) => {
        if (cancelled) {
          return
        }
        if (svg) {
          setMermaidState({ status: 'ready', svg })
        } else {
          setMermaidState({ status: 'empty', svg: '' })
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return
        }
        setMermaidState({ status: 'error', svg: '' })
        const detail = error instanceof Error ? error.message : String(error)
        if (detail) {
          setRuntimeErrors((prev) => (prev.at(-1) === detail ? prev : [...prev, detail]))
        }
      })
    return () => {
      cancelled = true
    }
  }, [artifact.code, dark, kind, runState.key])

  // Mermaid 桌面端滚轮缩放与移动端双指防误缩放（passive: false 以阻止页面误滚动/缩放）
  useEffect(() => {
    const canvas = mermaidCanvasRef.current
    if (kind !== 'mermaid' || !canvas) {
      return
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const px = event.clientX - (rect.left + rect.width / 2)
      const py = event.clientY - (rect.top + rect.height / 2)
      const current = transformRef.current
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
      const nextScale = clampZoom(current.scale * factor)
      if (nextScale === current.scale) {
        return
      }
      const ratio = nextScale / current.scale
      const nextX = px - (px - current.x) * ratio
      const nextY = py - (py - current.y) * ratio
      applyMermaidTransform({ scale: nextScale, x: nextX, y: nextY })
    }
    const onNativeTouchMove = (event: TouchEvent) => {
      if (event.cancelable) {
        event.preventDefault()
      }
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('touchmove', onNativeTouchMove, { passive: false })
    return () => {
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('touchmove', onNativeTouchMove)
    }
  }, [applyMermaidTransform, kind])

  // Mermaid 渲染完成后同步当前变换，确保刷新或尺寸变化后视图一致
  useEffect(() => {
    if (kind === 'mermaid' && mermaidState.status === 'ready') {
      applyMermaidTransform(transformRef.current, false)
    }
  }, [applyMermaidTransform, kind, mermaidState.status])

  const setCanvasZoom = useCallback(
    (nextScale: number, resetPan = false) => {
      const clamped = clampZoom(nextScale)
      if (kind === 'mermaid') {
        const current = transformRef.current
        applyMermaidTransform({
          scale: clamped,
          x: resetPan ? 0 : current.x,
          y: resetPan ? 0 : current.y,
        })
        return
      }
      if (kind === 'svg') {
        setZoom(clamped)
        if (iframeReady && iframeRef.current?.contentWindow) {
          iframeRef.current.contentWindow.postMessage(
            {
              type: 'quovia-artifact-zoom',
              token: currentTokenRef.current,
              scale: clamped,
              reset: resetPan,
            },
            '*'
          )
        }
      }
    },
    [applyMermaidTransform, iframeReady, kind]
  )

  const handleRefresh = () => {
    triggerHaptic('light')
    setRuntimeErrors([])
    setErrorExpanded(false)
    setIframeReady(false)
    setZoom(1)
    resetCanvasTransform()
    setRunState((prev) => ({ key: prev.key + 1, token: createId() }))
  }

  const handleCopy = async () => {
    if (!(await copyText(artifact.code))) {
      showToast({ key: 'copyFailed' })
      return
    }
    triggerHaptic('light')
    setCopied(true)
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
  }

  const handleExportHtmlOrSvg = async () => {
    if (exporting !== null) {
      return
    }
    triggerHaptic('light')
    setExporting('file')
    try {
      let blob: Blob
      let filename: string
      let mimeType: string
      if (kind === 'html') {
        mimeType = 'text/html;charset=utf-8'
        blob = new Blob([artifact.code], { type: mimeType })
        filename = makeExportFilename('quovia-artifact', 'html')
      } else if (kind === 'svg') {
        mimeType = 'image/svg+xml'
        blob = new Blob([normalizeSvgNamespace(artifact.code)], {
          type: 'image/svg+xml;charset=utf-8',
        })
        filename = makeExportFilename('quovia-graphic', 'svg')
      } else {
        if (!mermaidState.svg) {
          throw new Error('Mermaid diagram is not ready')
        }
        mimeType = 'image/svg+xml'
        blob = new Blob([normalizeSvgNamespace(mermaidState.svg)], {
          type: 'image/svg+xml;charset=utf-8',
        })
        filename = makeExportFilename('quovia-diagram', 'svg')
      }
      const result = await saveFileSmart(blob, filename, mimeType)
      if (result.status === 'saved') {
        triggerHaptic('confirm')
        showToast({ key: 'mediaViewerSaved' })
      } else if (result.status !== 'cancelled') {
        triggerHaptic('reject')
        showToast({ key: 'mediaViewerSaveFailed', type: 'error' })
      }
    } catch {
      triggerHaptic('reject')
      showToast({ key: 'mediaViewerSaveFailed', type: 'error' })
    } finally {
      setExporting(null)
    }
  }

  const handleExportMermaidPng = async () => {
    if (exporting !== null) {
      return
    }
    const svgEl = mermaidStageRef.current?.querySelector('svg')
    if (!svgEl) {
      showToast({ key: 'mediaViewerSaveFailed', type: 'error' })
      return
    }
    triggerHaptic('light')
    setExporting('png')
    try {
      const pngBlob = await renderMermaidSvgToPngBlob(svgEl, dark, transformRef.current.scale)
      const filename = makeExportFilename('quovia-diagram', 'png')
      const result = await saveImageToGallery(pngBlob, filename, 'image/png')
      if (result.status === 'saved') {
        triggerHaptic('confirm')
        showToast({ key: 'mediaViewerSavedGallery' })
      } else if (result.status !== 'cancelled') {
        triggerHaptic('reject')
        showToast({ key: 'mediaViewerSaveFailed', type: 'error' })
      }
    } catch {
      triggerHaptic('reject')
      showToast({ key: 'mediaViewerSaveFailed', type: 'error' })
    } finally {
      setExporting(null)
    }
  }

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) {
      return
    }
    const current = transformRef.current
    mouseDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: current.x,
      originY: current.y,
    }
    setDraggingCanvas(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = mouseDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    applyMermaidTransform(
      {
        scale: transformRef.current.scale,
        x: drag.originX + (event.clientX - drag.startX),
        y: drag.originY + (event.clientY - drag.startY),
      },
      false
    )
  }

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = mouseDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    mouseDragRef.current = null
    setDraggingCanvas(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handleCanvasTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    const current = transformRef.current
    if (event.touches.length === 2) {
      const first = event.touches[0]
      const second = event.touches[1]
      touchGestureRef.current = {
        mode: 'pinch',
        startDist: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) || 1,
        startScale: current.scale,
        startMidX: (first.clientX + second.clientX) / 2,
        startMidY: (first.clientY + second.clientY) / 2,
        originX: current.x,
        originY: current.y,
      }
      setDraggingCanvas(true)
      return
    }
    if (event.touches.length === 1) {
      const touch = event.touches[0]
      const now = performance.now()
      if (now - lastTapRef.current < 280) {
        lastTapRef.current = 0
        if (current.scale > 1.05 || Math.abs(current.x) > 4 || Math.abs(current.y) > 4) {
          applyMermaidTransform({ scale: 1, x: 0, y: 0 })
        } else {
          applyMermaidTransform({ scale: 1.75, x: 0, y: 0 })
        }
        touchGestureRef.current = null
        return
      }
      lastTapRef.current = now
      touchGestureRef.current = {
        mode: 'pan',
        startX: touch.clientX,
        startY: touch.clientY,
        originX: current.x,
        originY: current.y,
      }
      setDraggingCanvas(true)
    }
  }

  const handleCanvasTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
    const gesture = touchGestureRef.current
    if (!gesture) {
      return
    }
    if (gesture.mode === 'pinch' && event.touches.length === 2) {
      const first = event.touches[0]
      const second = event.touches[1]
      const dist = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) || 1
      const midX = (first.clientX + second.clientX) / 2
      const midY = (first.clientY + second.clientY) / 2
      const nextScale = clampZoom(gesture.startScale * (dist / gesture.startDist))
      const canvas = mermaidCanvasRef.current
      if (canvas) {
        const rect = canvas.getBoundingClientRect()
        const cx = rect.left + rect.width / 2
        const cy = rect.top + rect.height / 2
        const p0x = gesture.startMidX - cx
        const p0y = gesture.startMidY - cy
        const p1x = midX - cx
        const p1y = midY - cy
        const ratio = nextScale / gesture.startScale
        applyMermaidTransform({
          scale: nextScale,
          x: p1x - (p0x - gesture.originX) * ratio,
          y: p1y - (p0y - gesture.originY) * ratio,
        })
      } else {
        applyMermaidTransform({
          scale: nextScale,
          x: gesture.originX + (midX - gesture.startMidX),
          y: gesture.originY + (midY - gesture.startMidY),
        })
      }
      return
    }
    if (gesture.mode === 'pan' && event.touches.length === 1) {
      const touch = event.touches[0]
      applyMermaidTransform(
        {
          scale: transformRef.current.scale,
          x: gesture.originX + (touch.clientX - gesture.startX),
          y: gesture.originY + (touch.clientY - gesture.startY),
        },
        false
      )
    }
  }

  const handleCanvasTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 1) {
      const touch = event.touches[0]
      const current = transformRef.current
      touchGestureRef.current = {
        mode: 'pan',
        startX: touch.clientX,
        startY: touch.clientY,
        originX: current.x,
        originY: current.y,
      }
      return
    }
    touchGestureRef.current = null
    setDraggingCanvas(false)
  }

  const handleCanvasDoubleClick = () => {
    const current = transformRef.current
    if (current.scale > 1.05 || Math.abs(current.x) > 4 || Math.abs(current.y) > 4) {
      applyMermaidTransform({ scale: 1, x: 0, y: 0 })
    } else {
      applyMermaidTransform({ scale: 1.75, x: 0, y: 0 })
    }
  }

  const showZoomControls =
    tab === 'preview' && (kind === 'svg' || (kind === 'mermaid' && mermaidState.status === 'ready'))
  const zoomPercent = Math.round(zoom * 100)
  const langBadgeLabel = kind === 'mermaid' ? 'MERMAID' : kind === 'svg' ? 'SVG' : 'HTML'
  const iframeKey =
    kind === 'svg'
      ? `${artifact.openId}-${runState.key}-${dark ? 'dark' : 'light'}`
      : `${artifact.openId}-${runState.key}`

  return createPortal(
    <div
      className={styles.overlay}
      data-no-sider-swipe=""
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('artifactTitle')}
        data-no-sider-swipe=""
        data-theme={dark ? 'dark' : 'light'}
      >
        <div className={styles.header}>
          <div className={styles.titleGroup}>
            <span className={styles.brandMark}>
              <IconArtifact16 />
            </span>
            <span className={styles.title}>{t('artifactTitle')}</span>
            <span className={styles.langBadge}>{langBadgeLabel}</span>
          </div>

          <div className={styles.utilityActions}>
            {tab === 'preview' ? (
              <Tooltip content={t('artifactRefresh')} placement="bottom">
                <button
                  type="button"
                  className={styles.iconAction}
                  aria-label={t('artifactRefresh')}
                  onClick={handleRefresh}
                >
                  <IconRefreshOutline16 />
                </button>
              </Tooltip>
            ) : null}
            <Tooltip content={t(copied ? 'copied' : 'copy')} placement="bottom">
              <button
                type="button"
                className={styles.iconAction}
                aria-label={t(copied ? 'copied' : 'copy')}
                onClick={() => void handleCopy()}
              >
                {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
              </button>
            </Tooltip>
            <Tooltip content={t('close')} placement="bottom">
              <button
                type="button"
                className={clsx(styles.iconAction, styles.closeAction)}
                aria-label={t('close')}
                onClick={onClose}
              >
                <IconCloseOutline16 />
              </button>
            </Tooltip>
          </div>

          <div className={styles.controlsRow}>
            <div className={styles.segmented} role="tablist" aria-label={t('artifactTitle')}>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'preview'}
                className={clsx(styles.segmentButton, tab === 'preview' && styles.segmentActive)}
                onClick={() => {
                  if (tab !== 'preview') {
                    triggerHaptic('light')
                    setTab('preview')
                  }
                }}
              >
                {t('artifactTabPreview')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'code'}
                className={clsx(styles.segmentButton, tab === 'code' && styles.segmentActive)}
                onClick={() => {
                  if (tab !== 'code') {
                    triggerHaptic('light')
                    setTab('code')
                  }
                }}
              >
                {t('artifactTabCode')}
              </button>
            </div>

            <div className={styles.exportGroup}>
              {kind === 'html' ? (
                <button
                  type="button"
                  className={styles.pillButton}
                  disabled={exporting !== null}
                  onClick={() => void handleExportHtmlOrSvg()}
                >
                  <IconDownloadOutline16 />
                  <span>{t('artifactExportHtml')}</span>
                </button>
              ) : null}
              {kind === 'svg' ? (
                <button
                  type="button"
                  className={styles.pillButton}
                  disabled={exporting !== null}
                  onClick={() => void handleExportHtmlOrSvg()}
                >
                  <IconDownloadOutline16 />
                  <span>{t('artifactExportSvg')}</span>
                </button>
              ) : null}
              {kind === 'mermaid' ? (
                <>
                  <button
                    type="button"
                    className={styles.pillButton}
                    disabled={exporting !== null || mermaidState.status !== 'ready'}
                    onClick={() => void handleExportHtmlOrSvg()}
                  >
                    <IconDownloadOutline16 />
                    <span>{t('artifactExportSvg')}</span>
                  </button>
                  <button
                    type="button"
                    className={clsx(styles.pillButton, styles.pillPrimary)}
                    disabled={exporting !== null || mermaidState.status !== 'ready'}
                    onClick={() => void handleExportMermaidPng()}
                  >
                    <IconDownloadOutline16 />
                    <span>{t('artifactExportPng')}</span>
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className={styles.body}>
          {tab === 'code' ? (
            <ArtifactCodeView code={artifact.code} language={artifact.language} />
          ) : null}

          {kind === 'mermaid' ? (
            <div
              ref={mermaidCanvasRef}
              className={clsx(
                styles.mermaidCanvas,
                draggingCanvas && styles.mermaidCanvasDragging,
                tab !== 'preview' && styles.hiddenPane
              )}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onTouchStart={handleCanvasTouchStart}
              onTouchMove={handleCanvasTouchMove}
              onTouchEnd={handleCanvasTouchEnd}
              onTouchCancel={handleCanvasTouchEnd}
              onDoubleClick={handleCanvasDoubleClick}
            >
              {mermaidState.status === 'ready' ? (
                <div
                  ref={mermaidStageRef}
                  className={styles.mermaidStage}
                  dangerouslySetInnerHTML={{ __html: mermaidState.svg }}
                />
              ) : (
                <div className={styles.mermaidStatus} role="status">
                  {mermaidState.status === 'empty'
                    ? t('mermaidEmpty')
                    : mermaidState.status === 'error'
                      ? t('mermaidRenderFail')
                      : t('mermaidLoading')}
                </div>
              )}
            </div>
          ) : (
            <div
              className={clsx(
                styles.iframeViewport,
                kind === 'svg' && styles.iframeViewportSvg,
                tab !== 'preview' && styles.hiddenPane
              )}
            >
              <div
                className={styles.iframeScaleBox}
                style={
                  kind === 'svg' && !iframeReady && zoom !== 1
                    ? { transform: `scale(${zoom})` }
                    : undefined
                }
              >
                <iframe
                  key={iframeKey}
                  ref={iframeRef}
                  className={styles.iframe}
                  title={t('artifactTitle')}
                  sandbox={ARTIFACT_SANDBOX}
                  referrerPolicy="no-referrer"
                  src={useSrcDocFallback ? undefined : ARTIFACT_SANDBOX_SRC}
                  srcDoc={useSrcDocFallback ? wrappedDoc : undefined}
                  onLoad={useSrcDocFallback ? undefined : injectArtifactDoc}
                />
              </div>
            </div>
          )}

          {showZoomControls ? (
            <div className={styles.zoomBar} role="group" aria-label={t('mediaViewerZoomReset')}>
              <Tooltip content={t('mediaViewerZoomOut')} placement="top">
                <button
                  type="button"
                  className={styles.zoomButton}
                  aria-label={t('mediaViewerZoomOut')}
                  disabled={zoom <= MIN_ZOOM}
                  onClick={() => {
                    triggerHaptic('light')
                    setCanvasZoom(zoom - ZOOM_STEP)
                  }}
                >
                  <IconZoomOut14 />
                </button>
              </Tooltip>
              <Tooltip content={t('mediaViewerZoomReset')} placement="top">
                <button
                  type="button"
                  className={clsx(styles.zoomButton, styles.zoomPercent)}
                  aria-label={t('mediaViewerZoomReset')}
                  onClick={() => {
                    triggerHaptic('light')
                    setCanvasZoom(1, true)
                  }}
                >
                  {`${zoomPercent}%`}
                </button>
              </Tooltip>
              <Tooltip content={t('mediaViewerZoomIn')} placement="top">
                <button
                  type="button"
                  className={styles.zoomButton}
                  aria-label={t('mediaViewerZoomIn')}
                  disabled={zoom >= MAX_ZOOM}
                  onClick={() => {
                    triggerHaptic('light')
                    setCanvasZoom(zoom + ZOOM_STEP)
                  }}
                >
                  <IconZoomIn14 />
                </button>
              </Tooltip>
            </div>
          ) : null}
        </div>

        {runtimeErrors.length > 0 && tab === 'preview' ? (
          <div className={styles.errorDock} role="alert">
            <div className={styles.errorHeader}>
              <button
                type="button"
                className={styles.errorToggle}
                aria-expanded={errorExpanded}
                onClick={() => setErrorExpanded((open) => !open)}
              >
                <IconWarningOutline16 />
                <span className={styles.errorTitle}>{t('artifactRuntimeError')}</span>
                <span className={styles.errorBadge}>{runtimeErrors.length}</span>
                {!errorExpanded ? (
                  <span className={styles.errorPreview}>{runtimeErrors.at(-1)}</span>
                ) : null}
                <span
                  className={clsx(styles.errorChevron, errorExpanded && styles.errorChevronOpen)}
                >
                  <IconChevronDownOutline14 />
                </span>
              </button>
              <button
                type="button"
                className={styles.errorClear}
                aria-label={t('close')}
                onClick={() => {
                  setRuntimeErrors([])
                  setErrorExpanded(false)
                }}
              >
                <IconCloseFill14 />
              </button>
            </div>
            {errorExpanded ? (
              <ul className={styles.errorList}>
                {runtimeErrors.map((msg, index) => (
                  <li key={`${index}-${msg.slice(0, 24)}`} className={styles.errorItem}>
                    {msg}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div className={styles.statusBar}>
          <IconShield14 />
          <span className={styles.statusText}>{t('artifactSandboxNote')}</span>
        </div>
      </div>
    </div>,
    document.body
  )
}

/** 全局 Artifacts 安全沙盒预览宿主：监听 quovia-open-artifact 事件并挂载隔离画布。 */
export const ArtifactPreviewHost = () => {
  const artifact = useArtifactPreview((state) => state.artifact)

  useEffect(() => {
    const onOpenArtifact = (event: Event) => {
      const detail = (event as CustomEvent<{ code?: unknown; language?: unknown }>).detail
      if (!detail || typeof detail.code !== 'string') {
        return
      }
      const language = typeof detail.language === 'string' ? detail.language : 'html'
      openArtifactPreview(detail.code, language)
    }
    window.addEventListener('quovia-open-artifact', onOpenArtifact)
    return () => window.removeEventListener('quovia-open-artifact', onOpenArtifact)
  }, [])

  if (!artifact) {
    return null
  }

  return (
    <ArtifactPreviewModal
      key={artifact.openId}
      artifact={artifact}
      onClose={closeArtifactPreview}
    />
  )
}
