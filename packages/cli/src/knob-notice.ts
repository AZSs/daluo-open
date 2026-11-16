/**
 * 未识别的 `DALUO_*` 环境变量**一句话出声**（issue #45，`spec/config-guard.md` 演进「运行期同一条纪律」）。
 *
 * 为什么必须有这个通道：写错名字（拼写 / 大小写 / 旧版本旋钮）时产品**静默忽略**——进程照常跑完，
 * 只有「行为没变」这唯一线索。外部评测平台实踩过：`-e DALUO_TOOL_RESULT_MAX_CHARS=8000` 跑在旧镜像上，
 * 三次 candidate 的读数被归因给一个从未生效的配置。
 *
 * **入口分工同 `设置错位出声`**：`run` / `chat` / `serve` 走 stderr 一行（headless 宿主抓得到）；
 * TUI 走 `bootNotices` 首屏（进 alt screen 后 stderr 会被清屏盖掉）。**不抛**：它只是「你写的东西
 * 没生效」的告知，不该让产品不可用。默认开（只有真设错了才会出现，而这正是最需要看见的时刻）。
 *
 * 放在单独文件而不是 `cli-shared.ts` 里：那个文件已经贴着源码预算的 ceiling（只降不升），
 * 而这两个函数与它那套会话装配没有关系。
 */
import { 未识别的旋钮 } from '@daluo/core/internal'

/**
 * 一句人话，`undefined` = 没有要说的（**不是空串**——空串会被调用方当成一句话印出空行）。
 *
 * @param env 只为判据可注入（与 `设置错位出声` 的 `configHome` 同一约定）：缺省读进程环境。
 */
export function 未识别旋钮提示(env: Record<string, string | undefined> = process.env): string | undefined {
  const 名们 = 未识别的旋钮(env)
  if (名们.length === 0) return undefined
  return `⚠ 未识别的环境变量：${名们.join('、')}（当前版本没有这个旋钮，或拼写有误——它不会生效）`
}

/** stderr 那一路（`run` / `chat` / `serve`）。 */
export function 未识别旋钮出声(err: (line: string) => void, env: Record<string, string | undefined> = process.env): void {
  const 提示 = 未识别旋钮提示(env)
  if (提示 !== undefined) err(`daluo: ${提示}`)
}
