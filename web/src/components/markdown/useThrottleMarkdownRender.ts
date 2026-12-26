import { useEffect, useRef, useState } from 'react'

/** 两次更新的基础刷新节奏（约 30fps，合并高频 SSE 分片并保持顺滑跟手） */
const BASE_WAIT = 32
/** 两次更新的最长间隔，防止重块渲染耗时后长时间卡顿跳字 */
const MAX_WAIT = 250
/** 上次渲染耗时的倍数，过了这段时间才允许下次更新 */
const TIME_CONSUMING_RATE = 2

/**
 * 流式过程中按渲染耗时节流活跃 Markdown 块的更新：
 * 更新输出时记录开始时间，提交后按 max(BASE_WAIT, 耗时 × TIME_CONSUMING_RATE)（上限 MAX_WAIT）
 * 算出下次允许更新的时间点；期间持续到达的分片自动合并到最新快照并在到期时一次刷出。
 * 关闭节流时直接返回最新内容。
 */
export const useThrottleMarkdownRender = (content: string, enable: boolean) => {
  // 首次渲染从挂载时开始计时
  const startRef = useRef(performance.now())
  const updatableAtRef = useRef(0)
  const latestRef = useRef(content)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [output, setOutput] = useState(content)
  const outputRef = useRef(output)

  latestRef.current = content
  outputRef.current = output

  useEffect(() => {
    const now = performance.now()
    const cost = Math.max(0, now - startRef.current)
    const wait = Math.min(MAX_WAIT, Math.max(BASE_WAIT, cost * TIME_CONSUMING_RATE))
    updatableAtRef.current = now + wait
  }, [output])

  useEffect(() => {
    if (!enable) {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
      return
    }
    if (latestRef.current === outputRef.current) {
      return
    }
    const flush = () => {
      timerRef.current = undefined
      startRef.current = performance.now()
      setOutput(latestRef.current)
    }
    const delay = updatableAtRef.current - performance.now()
    if (delay <= 0) {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
      flush()
      return
    }
    if (timerRef.current === undefined) {
      timerRef.current = setTimeout(flush, delay)
    }
  }, [content, enable])

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
    },
    []
  )

  return enable ? output : content
}
