import { useSettings } from './settings.js'

export type HapticKind = 'light' | 'medium' | 'heavy' | 'confirm' | 'reject'

/** 触发 Android 原生触觉反馈；用户关闭开关或非 Android 环境时静默跳过。 */
export const triggerHaptic = (kind: HapticKind): void => {
  if (!useSettings.getState().hapticsEnabled) {
    return
  }
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.AndroidBridge?.hapticFeedback?.(kind)
  } catch {
    // 忽略原生触觉桥接异常
  }
}
