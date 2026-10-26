/**
 * 压缩预算的**设置来源**（`P1-29` 收官，2026-10-23）：`tui` / `serve` / `mcp` 三个入口同一份合并读。
 *
 * **缺陷对象**（先取证再动手）：TUI 在 `P1-29` 第二批就吃设置了（`sessionCompactBudget` 的第三个参数），
 * 而 `serve` 与 `mcp` 两个入口的装配体一直是 `sessionCompactBudget(window, env)` —— **只吃 env**。
 * 后果是「同一个旋钮，两个入口表现不同，且没有任何一处说出来」：用户在 `settings.json` 里设了
 * `compaction.keepMessages`，跑 `daluo serve` 或 MCP 的 `run_agent` 时**静默无效**。
 * 这正是 `settings-schema.ts` 头注点名的那类现场（「键设了但读方没读 ⇒ 用户以为设上了」）。
 *
 * **为什么不让各入口自己写两行**：`loadSettingsForProject(用户文件, cwd)` 已经存在，但三个入口各抄一次
 * 「哪个文件 + 要不要合并项目级」就会漂——`P1-29` 的教训正是「手抄字段表会漂，`ReturnType` 不会」。
 * 这里只有一处决定，三个入口共用；`spec/settings.md` 的写盘纪律照旧（写盘永远只写用户级那份）。
 */
import { loadSettingsForProject, loadSettingsSync } from '@daluo/core'
import { globalSettingsFile } from '@daluo/core/internal'

export interface 压缩设置来源 {
  /** 用户级设置文件（缺省 `globalSettingsFile()`；测试注入临时文件，避免读真机状态）。 */
  settingsFile?: string
  /** 工作区根：给了才合并项目级 `compaction.*`（不给 = 只认用户级）。 */
  cwd?: string
}

export interface 压缩设置读数 {
  values: Record<string, unknown>
  /** 项目级写了但**不许生效**的键（`loadSettingsForProject` 的审计结果；没给 `cwd` 时恒空）。 */
  被忽略: readonly string[]
}

/**
 * 读出压缩预算要用的那份设置值。
 *
 * - 给了 `cwd` ⇒ 用户级 + 项目级合并（**白名单只有压缩预算与外观类**，见 `loadSettingsForProject`）；
 * - 没给 ⇒ 只读用户级。**这不是降级**：`serve` 在 `--cwd` 缺省时也算不出项目级（工作区根由服务端
 *   按设置决定），此时只认用户级与「项目级文件不存在」是同一个结果。
 */
export function 压缩设置读数(来源: 压缩设置来源 = {}): 压缩设置读数 {
  const 文件 = 来源.settingsFile ?? globalSettingsFile()
  if (来源.cwd === undefined) return { values: loadSettingsSync(文件).values, 被忽略: [] }
  const 合并 = loadSettingsForProject(文件, 来源.cwd)
  return { values: 合并.values, 被忽略: 合并.项目级.被忽略 }
}
