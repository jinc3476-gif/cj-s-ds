import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { triggerHaptic } from '../../services/haptics.js'

const HOLD_DELAY_MS = 320
/** 手指上滑超过该距离（px）进入松手取消录音态 */
const CANCEL_SLIDE_PX = 56

type Gesture = {
  pointer: number
  timer: number
  held: boolean
  startY: number
  cancelling: boolean
}

export const useVoicePress = (start: () => void, finish: () => void, cancel: () => void) => {
  const gesture = useRef<Gesture | null>(null)
  const suppressClick = useRef(false)
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => () => window.clearTimeout(gesture.current?.timer), [])

  const end = (event: PointerEvent, cancelled: boolean) => {
    const current = gesture.current
    if (current?.pointer !== event.pointerId) {
      return
    }
    gesture.current = null
    window.clearTimeout(current.timer)
    setCancelling(false)
    if (current.held) {
      suppressClick.current = true
      if (cancelled || current.cancelling) {
        cancel()
      } else {
        finish()
      }
    }
  }

  return {
    cancelling,
    begin(event: PointerEvent, enabled: boolean) {
      if (!event.isPrimary || event.button !== 0 || gesture.current) {
        return
      }
      suppressClick.current = false
      setCancelling(false)
      if (!enabled) {
        return
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 部分模拟指针事件不支持 pointer capture
      }
      const startY = event.clientY
      const timer = window.setTimeout(() => {
        if (!gesture.current) {
          return
        }
        gesture.current.held = true
        triggerHaptic('light')
        start()
      }, HOLD_DELAY_MS)
      gesture.current = { pointer: event.pointerId, timer, held: false, startY, cancelling: false }
    },
    onPointerMove(event: PointerEvent) {
      const current = gesture.current
      if (!current || current.pointer !== event.pointerId || !current.held) {
        return
      }
      const dy = current.startY - event.clientY
      const nextCancelling = dy > CANCEL_SLIDE_PX
      if (nextCancelling !== current.cancelling) {
        current.cancelling = nextCancelling
        setCancelling(nextCancelling)
        triggerHaptic(nextCancelling ? 'medium' : 'light')
      }
    },
    onPointerUp: (event: PointerEvent) => end(event, false),
    onPointerCancel: (event: PointerEvent) => end(event, true),
    onLostPointerCapture: (event: PointerEvent) => end(event, true),
    consumeClick() {
      const suppressed = suppressClick.current
      suppressClick.current = false
      return suppressed
    },
  }
}
