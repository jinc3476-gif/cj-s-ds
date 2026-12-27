import { getRegionName, provinces, type UserLocation } from '../location.js'
import type { Locale } from '../settings.js'
import { formatDate } from '../../utils/format.js'
import { translate } from '../../i18n/index.js'

const locationName = (location: UserLocation | null, locale: Locale): string => {
  if (!location) {
    return ''
  }
  if (location.region === 'CN' && locale === 'zh-CN') {
    const province = provinces.find((item) => item.code === location.province)
    const city = province?.cities.find((item) => item.code === location.city)
    return city?.name ?? province?.name ?? getRegionName('CN', locale)
  }
  return getRegionName(location.region, locale)
}

/** 兼容历史快照中非标准的平台标识，确保符合服务端 'App' | 'Web' 约定。 */
export const normalizeLatestReminder = (reminder: string | undefined): string | undefined => {
  if (!reminder) {
    return reminder
  }
  const parts = reminder.split(',')
  if (parts.length === 5 && parts[3] !== 'App' && parts[3] !== 'Web') {
    parts[3] = 'App'
    return parts.join(',')
  }
  return reminder
}

/** 模型约定的五项信息；日期与星期使用浏览器本地时区，避免 UTC 日期跨日。 */
export const createLatestReminder = (
  { locale, location }: { locale: Locale; location: UserLocation | null },
  now = new Date()
): string => {
  const platform = typeof window !== 'undefined' && window.AndroidBridge ? 'App' : 'Web'
  return [
    formatDate(now),
    new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now),
    locationName(location, locale),
    platform,
    translate('latestReminderLanguage'),
  ].join(',')
}
