import clsx from 'clsx'
import type { CSSProperties, ReactNode } from 'react'
import { useTheme } from '../../app/theme.js'
import {
  THEME_PRESETS,
  setAcrylic,
  setDensity,
  setThemePreset,
  useVisualTheme,
  type ThemePalette,
  type ThemePreset,
  type VisualDensity,
} from '../../app/themePresets.js'
import { triggerHaptic } from '../../services/haptics.js'
import { setThemePreference, useSettings, type ThemePreference } from '../../services/settings.js'
import {
  IconDarkOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
} from '../base/icons.js'
import styles from './ThemeStudio.module.css'

type CopyTable = {
  polarityTitle: string
  light: string
  dark: string
  system: string
  galleryTitle: string
  previewLight: string
  previewDark: string
  refinementTitle: string
  acrylicLabel: string
  acrylicDesc: string
  densityLabel: string
  densityDesc: string
  densityComfortable: string
  densityCompact: string
}

const COPY: Record<'zh' | 'en', CopyTable> = {
  zh: {
    polarityTitle: '外观极性',
    light: '浅色',
    dark: '深色',
    system: '跟随系统',
    galleryTitle: '精选主题库',
    previewLight: '浅色实时预览',
    previewDark: '深色实时预览',
    refinementTitle: '材质与排版',
    acrylicLabel: 'Fluent 轻盈毛玻璃材质',
    acrylicDesc: '为菜单、浮层与遮罩启用克制的 Acrylic 景深透视',
    densityLabel: '界面排版密度',
    densityDesc: '调节对话气泡与段落留白，兼顾书刊阅读或高密度信息',
    densityComfortable: '舒适',
    densityCompact: '紧凑',
  },
  en: {
    polarityTitle: 'Color Mode',
    light: 'Light',
    dark: 'Dark',
    system: 'System',
    galleryTitle: 'Curated Themes',
    previewLight: 'Light preview',
    previewDark: 'Dark preview',
    refinementTitle: 'Surface & Rhythm',
    acrylicLabel: 'Fluent Acrylic Material',
    acrylicDesc: 'Restrained translucent depth for menus, sheets, and overlays',
    densityLabel: 'Layout Density',
    densityDesc: 'Balance generous editorial breathing room or compact information rhythm',
    densityComfortable: 'Comfortable',
    densityCompact: 'Compact',
  },
}

const POLARITY_ITEMS: { value: ThemePreference; key: 'light' | 'dark' | 'system'; icon: ReactNode }[] = [
  { value: 'light', key: 'light', icon: <IconLightOutline16 /> },
  { value: 'dark', key: 'dark', icon: <IconDarkOutline16 /> },
  { value: 'system', key: 'system', icon: <IconFollowsystemOutline16 /> },
]

const previewStyle = (palette: ThemePalette): CSSProperties =>
  ({
    '--pv-bg': palette.bgBase,
    '--pv-sider': palette.sidebarFill,
    '--pv-sider-active': palette.sidebarActive,
    '--pv-bubble': palette.bubble,
    '--pv-input': palette.inputMajor,
    '--pv-border': palette.borderL2,
    '--pv-ink': palette.labelPrimary,
    '--pv-muted': palette.labelTertiary,
    '--pv-accent': palette.brandPrimary,
    '--pv-button': palette.buttonPrimaryFill,
  }) as CSSProperties

const CheckIcon = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.3"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3.2 8.4 6.4 11.6 12.8 4.8" />
  </svg>
)

const ThemePresetCard = ({
  preset,
  palette,
  lang,
  selected,
  onSelect,
}: {
  preset: ThemePreset
  palette: ThemePalette
  lang: 'zh' | 'en'
  selected: boolean
  onSelect: () => void
}) => (
  <button
    type="button"
    role="radio"
    aria-checked={selected}
    className={clsx(styles.presetCard, selected && styles.presetCardSelected)}
    onClick={onSelect}
  >
    <div className={styles.previewCanvas} style={previewStyle(palette)} aria-hidden="true">
      <div className={styles.previewSider}>
        <span className={styles.previewNavActive} />
        <span className={styles.previewNavLine} />
        <span className={clsx(styles.previewNavLine, styles.previewNavShort)} />
      </div>
      <div className={styles.previewMain}>
        <div className={styles.previewConversation}>
          <div className={styles.previewUserBubble}>
            <span className={styles.previewUserBar} />
          </div>
          <div className={styles.previewAiGroup}>
            <span className={styles.previewAiLine} />
            <span className={clsx(styles.previewAiLine, styles.previewAiLineMid)} />
            <span className={styles.previewAiLineAccent} />
          </div>
        </div>
        <div className={styles.previewInput}>
          <span className={styles.previewInputBar} />
          <span className={styles.previewSendOrb} />
        </div>
      </div>
      {selected ? (
        <span className={styles.selectedBadge}>
          <CheckIcon />
        </span>
      ) : null}
    </div>

    <div className={styles.presetMeta}>
      <div className={styles.presetTitleRow}>
        <span className={styles.presetName}>{preset.name[lang]}</span>
        <span className={styles.presetSwatches} aria-hidden="true">
          <span className={styles.presetDot} style={{ backgroundColor: palette.bgBase }} />
          <span className={styles.presetDot} style={{ backgroundColor: palette.bubble }} />
          <span className={styles.presetDot} style={{ backgroundColor: palette.brandPrimary }} />
        </span>
      </div>
      <span className={styles.presetSubtitle}>{preset.subtitle[lang]}</span>
    </div>
  </button>
)

/** 可视化主题工作坊：极性切换 + 8 套双极高端主题实景画廊 + Fluent Acrylic 与排版密度微调 */
export const ThemeStudio = () => {
  const locale = useSettings((state) => state.locale)
  const themePreference = useSettings((state) => state.themePreference)
  const activeTheme = useTheme()
  const presetId = useVisualTheme((state) => state.presetId)
  const acrylic = useVisualTheme((state) => state.acrylic)
  const density = useVisualTheme((state) => state.density)

  const lang: 'zh' | 'en' = locale === 'en-US' ? 'en' : 'zh'
  const copy = COPY[lang]

  const densityOptions: { value: VisualDensity; label: string }[] = [
    { value: 'comfortable', label: copy.densityComfortable },
    { value: 'compact', label: copy.densityCompact },
  ]

  return (
    <div className={styles.studio}>
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>{copy.polarityTitle}</h2>
        </div>
        <div className={styles.surface}>
          <div className={styles.polarityBar} role="radiogroup" aria-label={copy.polarityTitle}>
            {POLARITY_ITEMS.map((item) => {
              const selected = themePreference === item.value
              return (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={clsx(styles.polarityBtn, selected && styles.polarityActive)}
                  onClick={() => {
                    if (!selected) {
                      setThemePreference(item.value)
                      triggerHaptic('light')
                    }
                  }}
                >
                  {item.icon}
                  <span>{copy[item.key]}</span>
                </button>
              )
            })}
          </div>
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>{copy.galleryTitle}</h2>
          <span className={styles.sectionMeta}>
            {activeTheme === 'dark' ? copy.previewDark : copy.previewLight} · {THEME_PRESETS.length}
          </span>
        </div>
        <div className={styles.presetGrid} role="radiogroup" aria-label={copy.galleryTitle}>
          {THEME_PRESETS.map((preset) => (
            <ThemePresetCard
              key={preset.id}
              preset={preset}
              palette={activeTheme === 'dark' ? preset.dark : preset.light}
              lang={lang}
              selected={preset.id === presetId}
              onSelect={() => {
                setThemePreset(preset.id)
                triggerHaptic('light')
              }}
            />
          ))}
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>{copy.refinementTitle}</h2>
        </div>
        <div className={styles.refinementCard}>
          <div className={styles.refinementRow}>
            <div className={styles.refinementText}>
              <div className={styles.refinementLabel}>{copy.acrylicLabel}</div>
              <div className={styles.refinementDesc}>{copy.acrylicDesc}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={acrylic}
              aria-label={copy.acrylicLabel}
              className={clsx(styles.switch, acrylic && styles.switchChecked)}
              onClick={() => {
                setAcrylic(!acrylic)
                triggerHaptic('light')
              }}
            >
              <span className={styles.switchThumb} />
            </button>
          </div>

          <div className={clsx(styles.refinementRow, styles.refinementRowStack)}>
            <div className={styles.refinementText}>
              <div className={styles.refinementLabel}>{copy.densityLabel}</div>
              <div className={styles.refinementDesc}>{copy.densityDesc}</div>
            </div>
            <div
              className={styles.densityControl}
              role="radiogroup"
              aria-label={copy.densityLabel}
            >
              {densityOptions.map((option) => {
                const selected = density === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={clsx(styles.densityBtn, selected && styles.densityActive)}
                    onClick={() => {
                      if (!selected) {
                        setDensity(option.value)
                        triggerHaptic('light')
                      }
                    }}
                  >
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
