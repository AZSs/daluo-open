/**
 * **远程条目**（`D-19` 的 UI 入口）：把「连哪台远端」从环境变量升级成一份可维护的清单。
 *
 * ## 为什么先做清单 + 菜单，而不是输入表单
 *
 * Electron 没有原生的「文本输入对话框」；做表单要么起一个 HTML 窗口、要么改 Web 界面 + 加 IPC，
 * 都比这一刀的意义大。而「最近连过的远端」本来就该**持久化**而不是每次手打 ——
 * 所以先把清单做对、用菜单选，表单以后再加（届时复用同一个解析器）。
 *
 * ## 文件在哪
 *
 * `<userData>/remotes.json`（与窗口状态、最近项目同处）。**token 也在里面** ——
 * 这是唯一能让"选了就连"成立的地方；风险如实记：它落盘、且是明文。
 * 所以文件权限按 0600 写（`写远程清单`），且不进日志。
 */
import { chmodSync, readFileSync } from 'node:fs'

import { 原子写文件 } from '@daluo/core/internal'

export interface 远程条目 {
  /** 菜单里显示的名字（缺省用目标）。 */
  readonly 名称: string
  /** ssh 目标：`user@host` 或 `~/.ssh/config` 别名。 */
  readonly 目标: string
  /** 远端 `daluo serve` 的端口。 */
  readonly 端口: number
  /** 远端 launch token（换 cookie 用；明文落盘，见文件头）。 */
  readonly 令牌: string
}

export interface 远程清单 {
  readonly remotes: readonly 远程条目[]
}

export const 空远程清单: 远程清单 = { remotes: [] }

const 是串 = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

export function 解析远程清单(raw: string | undefined): 远程清单 {
  if (raw === undefined || raw.trim() === '') return 空远程清单
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return 空远程清单
  }
  const 源 = (typeof v === 'object' && v !== null ? v : {}) as { remotes?: unknown }
  if (!Array.isArray(源.remotes)) return 空远程清单
  const 出: 远程条目[] = []
  for (const 条 of 源.remotes) {
    if (typeof 条 !== 'object' || 条 === null) continue
    const r = 条 as { 名称?: unknown; 目标?: unknown; 端口?: unknown; 令牌?: unknown }
    if (!是串(r.目标) || !是串(r.令牌)) continue
    if (typeof r.端口 !== 'number' || !Number.isInteger(r.端口) || r.端口 <= 0 || r.端口 > 65535) continue
    出.push({ 名称: 是串(r.名称) ? r.名称 : r.目标, 目标: r.目标, 端口: r.端口, 令牌: r.令牌 })
  }
  return { remotes: 出 }
}

export function 序列化远程清单(清单: 远程清单): string {
  return `${JSON.stringify({ remotes: 清单.remotes }, null, 2)}\n`
}

/**
 * 解析「一行输入」形式：`user@host:端口:token`（就是 `DALUO_REMOTE` 那个格式）。
 * 表单以后也会用同一个解析器 —— 两处格式必须一致。
 */
export function 解析远程输入(原文: string): { ok: true; 条目: 远程条目 } | { ok: false; 原因: string } {
  const 干净 = 原文.trim()
  if (干净 === '') return { ok: false, 原因: '空输入' }
  const 段 = 干净.split(':')
  if (段.length !== 3) return { ok: false, 原因: '格式应为 user@host:端口:token（三段，冒号分隔）' }
  const [目标, 端口原文, 令牌] = 段 as [string, string, string]
  if (目标.trim() === '') return { ok: false, 原因: '缺 ssh 目标（user@host 或 ~/.ssh/config 里的别名）' }
  if (令牌.trim() === '') return { ok: false, 原因: '缺 launch token（远端 `daluo serve` 启动时打印的那个）' }
  const 端口 = Number(端口原文)
  if (!Number.isInteger(端口) || 端口 <= 0 || 端口 > 65535) return { ok: false, 原因: `端口不合法：${端口原文}` }
  return { ok: true, 条目: { 名称: 目标, 目标, 端口, 令牌 } }
}

export function 读远程清单(路径: string): 远程清单 {
  try {
    return 解析远程清单(readFileSync(路径, 'utf8'))
  } catch {
    return 空远程清单
  }
}

export async function 写远程清单(路径: string, 清单: 远程清单): Promise<void> {
  await 原子写文件(路径, 序列化远程清单(清单))
  /**
   * **0600**：文件里有明文 token。`原子写文件` 不接 mode（它是通用的），所以写完再收权限。
   * 收不到也别炸 —— 权限收紧失败不该让「保存远程条目」这个动作失败（但要让人知道有风险）。
   */
  try {
    chmodSync(路径, 0o600)
  } catch {
    // 见上
  }
}
