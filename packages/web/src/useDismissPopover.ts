import { useEffect, type RefObject } from 'react'

/**
 * 弹层关闭的两条通用口径（2026-11-20 用户口径）：**点空白区**与**按 Esc**。
 *
 * 为什么做成一个 hook：输入卡下排的选择器（权限档 / 模型 / @ 候选 / 斜杠指令）与右栏 `+` 菜单
 * 各写一遍 `document.addEventListener` 会漂（有的只听 mousedown、有的只在搜索框内听 keydown）。
 * 判定只看「点是否落在容器外」——容器 = 触发器 + 弹层；点击弹层内部不关（交给弹层自己的动作）。
 *
 * Esc 用 capture 阶段且 `stopPropagation`：弹层开着时 Esc 只该关弹层，不该顺带触发全局快捷键。
 */
export function 用外点与Esc关闭(options: {
  readonly 打开: boolean
  readonly 关闭: () => void
  readonly 容器: RefObject<HTMLElement | null>
}): void {
  const { 打开, 关闭, 容器 } = options
  useEffect(() => {
    if (!打开) return
    const onPointerDown = (event: MouseEvent): void => {
      const el = 容器.current
      if (el !== null && !el.contains(event.target as Node)) 关闭()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      关闭()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [打开, 关闭, 容器])
}
