import { goBackFromModal } from '../components/base/Modal.js'
import { closeMobileSider, useMobileSider } from '../components/sider/mobileSiderState.js'
import { closeSearchPanel, useSearchPanel } from '../components/search/searchPanelState.js'

type BackHandler = () => boolean

/** 统一返回键层级栈：后注册的浮层 / 抽屉 / 预览器优先消费系统返回键（LIFO） */
const backHandlers: BackHandler[] = []

export const registerBackHandler = (handler: BackHandler): (() => void) => {
  backHandlers.push(handler)
  return () => {
    const index = backHandlers.lastIndexOf(handler)
    if (index !== -1) {
      backHandlers.splice(index, 1)
    }
  }
}

window.handleAndroidBack = () => {
  const snapshot = [...backHandlers]
  for (let i = snapshot.length - 1; i >= 0; i -= 1) {
    const handler = snapshot[i]
    if (handler && backHandlers.includes(handler) && handler()) {
      return true
    }
  }
  if (goBackFromModal()) {
    return true
  }
  if (useMobileSider.getState().open) {
    closeMobileSider()
    return true
  }
  if (useSearchPanel.getState().entry !== null) {
    closeSearchPanel()
    return true
  }
  return false
}
