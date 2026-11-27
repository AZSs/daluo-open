/**
 * 桌面壳注入的最小桥（`spec/web-desktop-shell.md` AC-8）。
 *
 * 为什么要有这一层：原生目录选择只能由 Electron 主进程做（`dialog.showOpenDialog`），
 * 页面通过 preload 的 `contextBridge` 拿到它。Web 载体上这个对象**不存在**——所以检测必须是
 * 纯函数：形状不对就当作「没有桥」，绝不因为用户的 `window` 上多了个同名垃圾而崩页面。
 */
export interface 桌面桥 {
  /** 打开系统目录选择器；用户取消返回 `null`。 */
  pickDirectory(): Promise<string | null>
}

export function 取桌面桥(scope: unknown): 桌面桥 | null {
  if (typeof scope !== 'object' || scope === null) return null
  const 候选 = (scope as { daluoDesktop?: unknown }).daluoDesktop
  if (typeof 候选 !== 'object' || 候选 === null) return null
  const 选目录 = (候选 as { pickDirectory?: unknown }).pickDirectory
  if (typeof 选目录 !== 'function') return null
  return {
    pickDirectory: async (): Promise<string | null> => {
      const 结果: unknown = await (选目录 as () => Promise<unknown>)()
      // 只接受非空字符串：主进程返回 null 表示取消；别的形状（数字 / 空串）一律当取消，
      // 不把非法值送进 `POST /workspace`（那会变成一条「没有这个目录」的假错误）。
      return typeof 结果 === 'string' && 结果 !== '' ? 结果 : null
    },
  }
}
