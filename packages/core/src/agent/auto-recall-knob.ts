/**
 * 自动召回（动态 context `[context:memory]` 正文 + `[context:memory-index]` 常驻索引）的**开关判定**
 * —— `G4-54` 那道消融实验的前置旋钮。
 *
 * **一个旋钮管两块**（2026-11-12 索引常驻落地后）：正文是按提问召回的 top-N，索引是「库里有什么」
 * 的一行一条目录。它们同属「自动注入项目记忆」，分开关只会造出「索引还在、正文没了」这种
 * 没人想要的中间态，对照实验也说不清比的到底是什么。
 *
 * **为什么需要它**：要回答「自动召回有没有用」，正确做法是关掉它跑同一批任务、比违规率
 * （`spec/eval-harness.md`「已知覆盖不到的地方」第 6 条）。此前 `autoRecall` 只是 `RunInput`
 * 的可选字段，而**所有入口都硬装配**（CLI 三处 + MCP + server）⇒ 想做对照实验也无从关起。
 *
 * **两条输入、一处判定**（命令行压过环境变量；命令行是人的当下意图，环境变量是宿主/CI 的配置）：
 * - 命令行 `--no-auto-recall`：`daluo run` / `chat` / `tui` 都认（`no-` 形式由 `parseCliArgs` 统一收）；
 * - 环境变量 `DALUO_AUTO_RECALL`：评测执行器与 CI 只能传环境，没有 argv 面。
 *
 * **坏值 fail loud**（不静默当开）：`DALUO_AUTO_RECALL=abc` 若是当「开」，对照实验会静默失去对照组
 * —— 那正是本仓反复记的「写了却不生效」形态。空值 = 开（与「没设」同义，不算坏值）。
 *
 * **为什么不是设置项**：它与 `DALUO_INVARIANTS` / `DALUO_DANGER` 同类 —— **排障与评测**用语，
 * 不是长期偏好。真要变成用户偏好，得走 settings 那套两层白名单（`spec/settings.md`），是另一刀；
 * 在那之前，多一个写进用户配置的键反而会让人以为「我关了但没生效」（项目级白名单只认 12 个键）。
 */

/** 旋钮名（`scripts/config-registry.ts` 登记同一份，闸双向穷尽校验）。 */
export const 自动召回旋钮 = 'DALUO_AUTO_RECALL'

/**
 * 自动召回开不开。
 *
 * @param env 宿主环境（`process.env` 或注入的等价物）
 * @param opts.命令行关 命令行给了 `--no-auto-recall`（**压过**环境变量）
 */
export function 自动召回开着(
  env: Record<string, string | undefined>,
  opts: { 命令行关?: boolean } = {},
): boolean {
  if (opts.命令行关 === true) return false
  const raw = (env[自动召回旋钮] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  throw new Error(`${自动召回旋钮}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 开）`)
}
