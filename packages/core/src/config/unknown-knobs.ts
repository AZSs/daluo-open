/**
 * 未识别的 `DALUO_*` 环境变量（issue #45，`spec/config-guard.md` 演进「运行期同一条纪律」）。
 *
 * **缺陷形态**：产品读四十来个 `DALUO_*` 旋钮，但**写错名字、大小写写反、或写了当前版本还不存在的旋钮**
 * 时一律静默忽略——进程照常启动、照常跑完，只有「行为没变」这一条线索。评测平台最容易踩：候选配置是
 * 一份 env 字典，跑完才知道根本没生效（外部评测平台实踩：旧镜像里没有 `DALUO_TOOL_RESULT_MAX_CHARS`，
 * 三次 candidate 的读数被归因给一个从未生效的配置）。
 *
 * **名单从哪来**：`knob-names.generated.ts` 是 `scripts/config-registry.ts` 的生成物（`npm run knobs:export`），
 * `check:config` 逐字节比对——不在运行期另维护第二份清单，否则这条新闸自己会漂。
 *
 * **只回名字，绝不回值**：`DALUO_LLM_API_KEY` 这类键的**值**是凭证，告警只需要点名。
 */
import { 已知旋钮名 } from './knob-names.generated.ts'

/**
 * 大小写**不敏感**地认前缀：`daluo_session_max_turns` / `Daluo_X` 产品都不会读（POSIX 环境变量名区分大小写，
 * 产品只读全大写那两个），所以它们与拼错一样属于「设了但不会生效」——同样要告警。
 */
const 旋钮前缀 = /^daluo_/i

/**
 * 环境里出现了、但当前版本**不认识**的 `DALUO_*` 键名（排序后返回）。
 *
 * @param env 宿主环境（`process.env` 或注入的等价物）
 * @param 已知 认识的旋钮名集合（缺省 = 生成物那份；判据可注入以钉住「名单真的被用上」）
 */
export function 未识别的旋钮(
  env: Record<string, string | undefined> = process.env,
  已知: ReadonlySet<string> = new Set(已知旋钮名),
): string[] {
  const 出: string[] = []
  for (const 名 of Object.keys(env)) {
    if (!旋钮前缀.test(名)) continue
    if (已知.has(名)) continue
    出.push(名)
  }
  return 出.sort()
}
