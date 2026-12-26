import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Button } from './Button.js'
import { IconWarningOutline16 } from './icons.js'

export interface ErrorBoundaryProps {
  children: ReactNode
  fallback?: (error: Error, reset: () => void) => ReactNode
  onError?: (error: Error, info: ErrorInfo) => void
}

interface ErrorBoundaryState {
  error: Error | null
}

const appFallbackContainerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: '100dvh',
  padding: '24px',
  boxSizing: 'border-box',
  backgroundColor: 'var(--dsw-alias-bg-base)',
  color: 'var(--dsw-alias-label-primary)',
}

const appFallbackCardStyle: CSSProperties = {
  width: '100%',
  maxWidth: '400px',
  padding: '24px',
  borderRadius: '16px',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  boxShadow: 'var(--dsw-shadow-lv3)',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  gap: '12px',
}

const appFallbackIconStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '40px',
  height: '40px',
  borderRadius: '12px',
  backgroundColor: 'var(--dsw-alias-interactive-bg-hover-danger)',
  color: 'var(--dsw-alias-state-error-primary)',
}

const appFallbackTitleStyle: CSSProperties = {
  margin: 0,
  fontSize: '17px',
  fontWeight: 600,
  lineHeight: 1.4,
  color: 'var(--dsw-alias-label-primary)',
}

const appFallbackDescStyle: CSSProperties = {
  margin: 0,
  fontSize: '14px',
  lineHeight: 1.55,
  color: 'var(--dsw-alias-label-secondary)',
}

const appFallbackDetailStyle: CSSProperties = {
  margin: 0,
  width: '100%',
  padding: '8px 10px',
  borderRadius: '8px',
  backgroundColor: 'var(--dsw-alias-bg-skeleton)',
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'var(--ds-font-family-code)',
  fontSize: '12px',
  lineHeight: 1.45,
  wordBreak: 'break-word',
  textAlign: 'left',
  boxSizing: 'border-box',
}

const appFallbackActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '10px',
  marginTop: '4px',
  width: '100%',
}

const AppCrashFallback = ({ error, onReset }: { error: Error; onReset: () => void }) => {
  const t = useTranslate()
  const detail = error.message.trim()
  return (
    <div style={appFallbackContainerStyle} role="alert">
      <div style={appFallbackCardStyle}>
        <div style={appFallbackIconStyle} aria-hidden="true">
          <IconWarningOutline16 />
        </div>
        <h1 style={appFallbackTitleStyle}>{t('appCrashTitle')}</h1>
        <p style={appFallbackDescStyle}>{t('appCrashDesc')}</p>
        {detail ? <p style={appFallbackDetailStyle}>{detail.slice(0, 240)}</p> : null}
        <div style={appFallbackActionsStyle}>
          <Button variant="outlined" size="m" onClick={onReset}>
            {t('retry')}
          </Button>
          <Button variant="primary" size="m" onClick={() => window.location.reload()}>
            {t('reloadApp')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** 通用错误边界：隔离未捕获渲染异常，默认展示全页恢复界面 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info)
  }

  private readonly reset = () => {
    this.setState({ error: null })
  }

  override render(): ReactNode {
    const { error } = this.state
    if (error !== null) {
      if (this.props.fallback) {
        return this.props.fallback(error, this.reset)
      }
      return <AppCrashFallback error={error} onReset={this.reset} />
    }
    return this.props.children
  }
}

export interface MessageErrorBoundaryProps {
  children: ReactNode
  /** 标识变化（如切换消息版本）时自动解除错误态 */
  resetKey?: string | number
  onError?: (error: Error, info: ErrorInfo) => void
}

const messageFallbackStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  padding: '12px 14px',
  margin: '8px 0',
  borderRadius: '12px',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '14px',
  lineHeight: 1.5,
}

const messageFallbackMainStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minWidth: 0,
}

const messageFallbackIconStyle: CSSProperties = {
  display: 'inline-flex',
  flexShrink: 0,
  color: 'var(--dsw-alias-state-error-primary)',
}

const MessageErrorFallback = ({ onRetry }: { onRetry: () => void }) => {
  const t = useTranslate()
  return (
    <div style={messageFallbackStyle} role="alert">
      <div style={messageFallbackMainStyle}>
        <span style={messageFallbackIconStyle} aria-hidden="true">
          <IconWarningOutline16 />
        </span>
        <span>{t('messageRenderError')}</span>
      </div>
      <Button variant="outlined" size="s" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  )
}

/** 轻量消息级错误边界：单条消息渲染异常时原地降级，不影响对话列表其余内容 */
export class MessageErrorBoundary extends Component<MessageErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info)
  }

  override componentDidUpdate(prevProps: MessageErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  private readonly reset = () => {
    this.setState({ error: null })
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      return <MessageErrorFallback onRetry={this.reset} />
    }
    return this.props.children
  }
}
