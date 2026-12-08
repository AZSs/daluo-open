import { useEffect, useRef, useState } from 'react'

/**
 * 运行时钟（模块 23 帧 09）：同时给「已跑多少秒」与「多少秒无新输出」。
 *
 * ## 为什么拆成 hook
 *
 * 帧 09 要在**输入卡下方**画一行「思考中 · 已 18 秒」，静默超过 15 秒再换成琥珀色告警。
 * 会话流里那条 `progress-line`（`Thread.tsx`）本来就算着同一份静默秒；两处各写一遍
 * `useRef + setInterval` 必然漂 —— 一个在跑、一个停了，两个读数互相打脸。这里只保留一份。
 *
 * ## 为什么用「活动键」而不是依赖数组
 *
 * `useEffect(..., deps)` 的 deps 由调用方给，传数组会每次渲染都变身份（effect 每次都跑，
 * 静默永远归零）。调用方把「哪些变化算有新输出」压成一个字符串（`活动键`），
 * 变化即刷新最后活动时刻；字符串比较不看对象身份。
 *
 * ## 秒数只在跑的时候走
 *
 * 不在跑时不挂 interval：停下来以后读数冻结，和「已完成 · 用时 N 秒」的口径一致，
 * 也避免整页每秒重渲染一次（决策 94 的教训）。
 */
export function use运行时钟(在跑: boolean, 活动键: string): { readonly 静默秒: number; readonly 运行秒: number } {
  const 最后活动 = useRef(Date.now())
  const 起点 = useRef(Date.now())
  const [现在, set现在] = useState(() => Date.now())

  useEffect(() => {
    最后活动.current = Date.now()
  }, [活动键])

  useEffect(() => {
    if (!在跑) return
    起点.current = Date.now()
    set现在(Date.now())
    const timer = setInterval(() => { set现在(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [在跑])

  return {
    静默秒: Math.max(0, Math.round((现在 - 最后活动.current) / 1000)),
    运行秒: Math.max(0, Math.round((现在 - 起点.current) / 1000)),
  }
}

/** 「已 1 分 5 秒」/「已 18 秒」——只在告警行里用，正常读数用纯秒数。 */
export function 时长文案(秒: number): string {
  if (秒 < 60) return `${String(秒)} 秒`
  const 分 = Math.floor(秒 / 60)
  const 余 = 秒 % 60
  return 余 === 0 ? `${String(分)} 分` : `${String(分)} 分 ${String(余)} 秒`
}
