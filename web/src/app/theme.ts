import { useSyncExternalStore } from 'react'
import { chatFontPixels, useSettings, type ThemePreference } from '../services/settings.js'
import {
  getThemePreset,
  useVisualTheme,
  type ThemePalette,
  type ThemePresetId,
  type VisualDensity,
} from './themePresets.js'

export type Theme = 'light' | 'dark'

const query = window.matchMedia('(prefers-color-scheme: dark)')

const subscribeOsTheme = (listener: () => void) => {
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

const getOsTheme = (): Theme => (query.matches ? 'dark' : 'light')

const resolveTheme = (preference: ThemePreference, osTheme: Theme): Theme =>
  preference === 'system' ? osTheme : preference

/** 当前实际生效的深浅色：手动选择优先，「跟随系统」时取系统设置 */
export const useTheme = (): Theme => {
  const preference = useSettings((state) => state.themePreference)
  const osTheme = useSyncExternalStore(subscribeOsTheme, getOsTheme)
  return resolveTheme(preference, osTheme)
}

const writePaletteVariables = (body: HTMLElement, palette: ThemePalette) => {
  const s = body.style
  s.setProperty('--dsw-alias-bg-base', palette.bgBase)
  s.setProperty('--dsw-alias-bg-layer-2', palette.bgLayer2)
  s.setProperty('--dsw-alias-bg-layer-3', palette.bgLayer3)
  s.setProperty('--dsw-alias-bg-skeleton', palette.bgSkeleton)
  s.setProperty('--dsw-alias-label-primary', palette.labelPrimary)
  s.setProperty('--dsw-alias-label-secondary', palette.labelSecondary)
  s.setProperty('--dsw-alias-label-tertiary', palette.labelTertiary)
  s.setProperty('--dsw-alias-label-caption', palette.labelCaption)
  s.setProperty('--dsw-alias-label-dimmed', palette.labelDimmed)
  s.setProperty('--dsw-specific-input-major', palette.inputMajor)
  s.setProperty('--dsw-specific-login-input', palette.loginInput)
  s.setProperty('--dsw-specific-selector', palette.selector)
  s.setProperty('--dsw-specific-bubble', palette.bubble)
  s.setProperty('--dsw-specific-sidebar-fill', palette.sidebarFill)
  s.setProperty('--dsw-specific-sidebar-nav-item-hover', palette.sidebarHover)
  s.setProperty('--dsw-specific-sidebar-nav-item-active-accent', palette.sidebarActive)
  s.setProperty('--dsw-specific-menu', palette.menu)
  s.setProperty('--dsw-alias-brand-primary', palette.brandPrimary)
  s.setProperty('--dsw-alias-brand-text', palette.brandText)
  s.setProperty('--dsw-alias-button-primary-fill', palette.buttonPrimaryFill)
  s.setProperty('--dsw-alias-button-primary-hover', palette.buttonPrimaryHover)
  s.setProperty('--dsw-alias-button-elevated-fill', palette.buttonElevatedFill)
  s.setProperty('--dsw-static-blue-500', palette.blue500)
  s.setProperty('--dsw-static-blue-450', palette.blue450)
  s.setProperty('--dsw-static-blue-400', palette.blue400)
  s.setProperty('--dsw-static-blue-300', palette.blue300)
  s.setProperty('--dsw-static-blue-200', palette.blue200)
  s.setProperty('--dsw-static-blue-100', palette.blue100)
  s.setProperty('--dsw-static-blue-50', palette.blue50)
  s.setProperty('--dsw-static-blue-600', palette.blue600)
  s.setProperty('--dsw-static-blue-800', palette.blue800)
  s.setProperty('--dsw-static-blue-900', palette.blue900)
  s.setProperty('--dsw-alias-border-l1', palette.borderL1)
  s.setProperty('--dsw-alias-border-l2', palette.borderL2)
  s.setProperty('--dsw-alias-border-l3', palette.borderL3)
  s.setProperty('--dsw-alias-border-l2-darkmode-thin', palette.borderThin)
  s.setProperty('--dsw-alias-border-inverted', palette.borderInverted)
  s.setProperty('--dsw-alias-interactive-bg-hover', palette.interactiveHover)
  s.setProperty('--dsw-alias-interactive-bg-active', palette.interactiveActive)
  s.setProperty('--dsw-alias-interactive-bg-hover-accent', palette.interactiveHoverAccent)
  s.setProperty('--dsw-alias-markdown-code-block', palette.codeBlockBg)
  s.setProperty('--dsw-alias-markdown-code-block-banner', palette.codeBlockBanner)
  s.setProperty('--dsw-alias-markdown-inline-code', palette.inlineCodeBg)
  s.setProperty('--dsw-alias-markdown-placeholder', palette.codeBlockBg)
  s.setProperty('--dsw-alias-markdown-tag', palette.inlineCodeBg)
  s.setProperty('--dsw-alias-markdown-citation', palette.bgSkeleton)
  s.setProperty('--quovia-wordmark', palette.wordmark)
  s.setProperty('--quovia-settings-bg', palette.settingsBg)
  s.setProperty('--quovia-settings-surface', palette.settingsSurface)
  s.setProperty('--quovia-quote-bg', palette.quoteBg)
  s.setProperty('--quovia-table-head-bg', palette.tableHeadBg)
  s.setProperty('--quovia-acrylic-surface', palette.acrylicSurface)
  s.setProperty('--quovia-acrylic-menu', palette.acrylicMenu)
  s.setProperty('--quovia-acrylic-overlay', palette.acrylicOverlay)
  s.setProperty('--quovia-surface-sheen', palette.surfaceSheen)
}

const syncPageChrome = (bgHex: string) => {
  document.documentElement.style.backgroundColor = bgHex
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bgHex)
}

let appliedTheme: Theme | null = null
let appliedPresetId: ThemePresetId | null = null
let appliedAcrylic: boolean | null = null
let appliedDensity: VisualDensity | null = null
let syncedPreference: ThemePreference | null = null
let syncedBgHex: string | null = null

const applyVisualTheme = (
  theme: Theme,
  presetId: ThemePresetId,
  acrylic: boolean,
  density: VisualDensity,
  freezeTransitions: boolean
) => {
  const body = document.body
  const preset = getThemePreset(presetId)
  const palette = theme === 'dark' ? preset.dark : preset.light

  if (freezeTransitions) {
    // 主题极性或配色切换帧禁用过渡，确保全屏颜色同步切换无撕裂
    body.classList.add('change-theme')
  }

  body.classList.toggle('dark', theme === 'dark')
  body.classList.toggle('light', theme === 'light')
  if (theme === 'dark') {
    body.setAttribute('data-ds-dark-theme', 'dark')
  } else {
    body.removeAttribute('data-ds-dark-theme')
  }

  body.setAttribute('data-quovia-preset', preset.id)
  body.setAttribute('data-quovia-acrylic', acrylic ? 'true' : 'false')
  body.setAttribute('data-quovia-density', density)

  writePaletteVariables(body, palette)
  document.documentElement.style.colorScheme = theme
  syncPageChrome(palette.bgBase)

  if (freezeTransitions) {
    setTimeout(() => {
      body.classList.remove('change-theme')
    }, 0)
  }

  return palette.bgBase
}

const syncTheme = () => {
  const preference = useSettings.getState().themePreference
  const { presetId, acrylic, density } = useVisualTheme.getState()
  const theme = resolveTheme(preference, getOsTheme())

  const themeChanged = theme !== appliedTheme
  const presetChanged = presetId !== appliedPresetId
  const acrylicChanged = acrylic !== appliedAcrylic
  const densityChanged = density !== appliedDensity
  const prefChanged = preference !== syncedPreference

  let bgHex = syncedBgHex ?? getThemePreset(presetId)[theme].bgBase
  if (themeChanged || presetChanged || acrylicChanged || densityChanged) {
    appliedTheme = theme
    appliedPresetId = presetId
    appliedAcrylic = acrylic
    appliedDensity = density
    bgHex = applyVisualTheme(theme, presetId, acrylic, density, themeChanged || presetChanged)
  }

  if (themeChanged || prefChanged || bgHex !== syncedBgHex) {
    syncedPreference = preference
    syncedBgHex = bgHex
    const bridge = window.AndroidBridge
    if (bridge?.syncThemeColor) {
      bridge.syncThemeColor(preference, theme === 'dark', bgHex)
    } else {
      bridge?.syncTheme?.(preference, theme === 'dark')
    }
  }
}

/** 首屏渲染前同步应用一次，之后随主题偏好、视觉主题配置与系统深浅色变化更新 */
export const setupTheme = () => {
  const syncFontSize = () => {
    const pixels = chatFontPixels[useSettings.getState().chatFontSize]
    document.body.style.setProperty('--chat-font-size', `${pixels}px`)
  }
  syncFontSize()
  useSettings.subscribe((state, last) => {
    if (state.chatFontSize !== last.chatFontSize) {
      syncFontSize()
    }
  })
  syncTheme()
  if (document.readyState !== 'complete') {
    window.addEventListener(
      'load',
      () => {
        if (syncedBgHex) {
          syncPageChrome(syncedBgHex)
        }
      },
      { once: true }
    )
  }
  query.addEventListener('change', syncTheme)
  useSettings.subscribe(syncTheme)
  useVisualTheme.subscribe(syncTheme)
}
