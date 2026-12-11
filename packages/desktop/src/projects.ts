/**
 * 最近项目（`spec/web-desktop-shell.md` 决策 14，`D-09`）。
 *
 * **为什么在这里而不是让 Web 端存**：Web 的「最近」是浏览器 localStorage，桌面端一换机器/清缓存就没了；
 * 而桌面用户的期待是「像编辑器那样记得我开过哪些项目」。所以这份落在 `userData/recent-projects.json`。
 *
 * **真相仍只有一份**：这里只记**路径**用于「下次从哪打开」，真正的工作区登记与切换归服务端
 * （`/workspaces`、`/workspace/select`）。本地这份是**入口列表**，不是第二真相。
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

export const 最近项目上限 = 10

/** 解析持久化的列表：读不懂就当空（**不许拿半个列表去填菜单**）。 */
export function 解析最近(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return []
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 最近项目上限)
}

export function 序列化最近(list: readonly string[]): string {
  return `${JSON.stringify(list.slice(0, 最近项目上限), null, 2)}\n`
}

/**
 * 记一次「打开过这个项目」：**去重后放首位**，超上限截断。
 *
 * 两种都不算新记录（避免把列表搅乱）：根为空、或它**已经在首位**。
 */
export function 记入最近(旧: readonly string[], 根: string, 上限 = 最近项目上限): string[] {
  const 干净 = 根.trim()
  if (干净 === '') return [...旧].slice(0, 上限)
  if (旧[0] === 干净) return [...旧].slice(0, 上限)
  return [干净, ...旧.filter((x) => x !== 干净)].slice(0, 上限)
}

/** 项目名：末段目录名。`/` 这种根没有名字 ⇒ 用产品名（否则标题是「 — 大罗」）。 */
export function 项目名(根: string): string {
  const 名 = basename(根.replace(/[/\\]+$/u, ''))
  return 名 === '' || 名 === '/' ? '大罗' : 名
}

/** 窗口标题：`<项目名> — 大罗`。没有项目时就是产品名（**不要「undefined — 大罗」**）。 */
export function 窗口标题(名: string | null | undefined): string {
  const 干净 = (名 ?? '').trim()
  if (干净 === '' || 干净 === '大罗') return '大罗'
  return `${干净} — 大罗`
}

/**
 * 只保留本机**仍存在**的项目根（`V-09` P1-2）：远端根、被删目录点开会以本地 host 打开一个不存在/错误的路径。
 * **只在用户点开时调用**（启动调用会 stat `~/Documents`，无端触发 macOS TCC）；判据可注入「存在」函数。
 */
export function 过滤仍存在(
  list: readonly string[],
  存在: (path: string) => boolean = existsSync,
): string[] {
  return list.filter((p) => p.trim() !== '' && 存在(p))
}
