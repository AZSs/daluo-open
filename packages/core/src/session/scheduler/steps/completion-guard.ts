import { appendEventLocked } from '../../event-log.ts'
/**
 * completion-guard step（spec/a2-plan-goal.md A2b：显式完成契约 + 验证核验）。
 *
 * **问题（A2 层1 探测暴露）**：完成此前是**推断**出来的——request step 把「LLM 不再要求调工具」
 * 直接当作完成（`{next:'end'}`）。两处漏：①目标还挂着 active，run 已结束；②**改过文件却没有
 * 跑过任何通过的验证**，模型照样宣布完成（探测里 agent 靠心算/自编轻验证敷衍，甚至用
 * `globalThis` 挂载绕开真实实现）。纯提示词管不住第二条——所以这里做**结构性核验**。
 *
 * **契约**（`goalUnconfirmed` + `verificationMissing`，两条都在文本出口前判定）：
 * | 条件 | 行为 |
 * |---|---|
 * | 有活跃目标（`state.goal.status==='active'`）且不在计划模式 | 未确认完成：须显式 `goal update status=completed`（或 blocked） |
 * | 本轮改过**非文档**文件，且最后一次改动之后没有**成功的**验证命令 | 未确认完成：须真跑一次通过的验证 |
 * | 都不成立 | 放行 `{next:'end'}` |
 * | 成立 | append `[system 纠正]` 点名缺什么 → **游标回归 request**（继续干） |
 * | 提醒超上限（默认 2） | 如实结束：runner 据同一判据补 `stopReason`（`goal-incomplete` / `verification-missing`）并把说明写进返回文本——**绝不谎报完成** |
 *
 * **为什么参考里没有、daluo 仍要做**（用户决策）：dsh 与 claudecode 的完成门禁都停在
 * 「显式声明 / 可配钩子」层（dsh `authority.ts:111-118` 是权威门禁非证据门禁；claudecode 的
 * 验证靠 `VERIFICATION_AGENT` 特性开关 + 提示词契约），内置的「没验证就不许结束」硬闸两家都没有。
 * daluo 的产品判断是：**harness 该自己核验，而不是求模型自觉**——故补上确定性核验。
 *
 * **参考实读**：dsh `goal-round-driver/src/index.ts:140-183`（续跑至终态，`maxGoalRounds`
 * 以 `round-limit` 收束：**有界**）；`tool-goal/src/prompt.ts:20-23`「声称完成前取证」；
 * claudecode `query/stopHooks.ts:60-63,257-267` + `query.ts:1282-1302`（Stop 钩子阻断 →
 * 主循环重入）、`utils/hooks.ts:3776-3796`（TaskCompleted 拦截「标记完成」并回传反馈）、
 * `tools/AgentTool/built-in/verificationAgent.ts:134-151`（独立验证子代理，特性开关）。
 *
 * **诚实边界（v2，2026-09-21 G2-20）**：验证命令仍按**模式**识别（`DEFAULT_VERIFY_PATTERNS`，
 * 可经装配覆盖）——不解析命令语义；但结果的**通过性**已收紧：否定退出码（`grep` 无匹配一类，
 * 见 `agent/command-semantics.ts`）**不算验证通过**，也不被误记为验证失败。
 * **v3（2026-11-11）**：模式之外多一条**显式标记**（bash 的 `verify: true`）——见
 * `isVerificationCandidate`。起因是 benchmark 上的假失败：「没有测试框架」的任务不存在能命中
 * 模式的命令，产物正确却按 error 收尾。
 * 仍存的盲区（已知、未治）：**末段成功 ≠ 整条管道成功**——`npx vitest run | tail -5` 失败也返回 0，
 * 会被当证据（要治得上 `set -o pipefail`，不在本版）；**标记的取舍由模型自己判断**（信任级同
 * `declare_unverifiable`，只能靠事件里那条命令原文审计）。
 * 真·独立核验（起验证子代理）是后续强化项，不是本版假装做到了。
 * 纯文档改动（`.md/.mdx/.rst/.adoc`）不要求可执行验证——A2 的缺口是「改代码不验证」。
 * **`.txt` 分两条要求两条腿**（2026-11-11 v3，见 `needsExecutableVerification` /
 * `needsIndependentVerification`）：它**不算「需可执行验证的改动」**（散文与数据产物共用这个
 * 扩展名，靠扩展名要一条测试只会误伤「把 a.txt 改成 v2」这类任务——`eval/suites/core/01` 当场
 * 撞红）；但**被写作工具产出的 `.txt` 要过独立验证者**（数据产物是「验值对不对」的事，
 * 命令形态帮不上忙）。证据：benchmark `heterogeneous-dates` 把 `11.43`（真值 11.429）写进
 * `avg_temp.txt`，此前 `.txt` 整体豁免 ⇒ 完成门一声不响、`verify_work` 一次没调。
 */
import { isTextPart, isToolCallPart } from '../../event/schema.ts'
import { normalizeDeclaration, type UnverifiableDeclaration } from '../../../agent/tools/declare-unverifiable.ts'
import type { Goal, SessionEvent } from '../../event/schema.ts'
import type { EventLog } from '../../event-log.ts'
import type { Step, StepOutcome } from '../scheduler.ts'
import { countDenials, denialLoopActive, type DenialCounts } from '../../../agent/denial.ts'
import { hasUnquotedPipe } from '../../../agent/command-semantics.ts'
import { DECLARE_UNVERIFIABLE, VERIFY_WORK, 规范工具名 } from '../../../agent/tools/names.ts'

/** 该 step 的 id（runner 装配 + request step 的文本出口都指向它）。 */
export const COMPLETION_GUARD_STEP_ID = 'completion-guard'

/** 默认最多提醒次数（对齐 recover-text-loop 的 maxRecoveries）。 */
export const DEFAULT_COMPLETION_NUDGES = 2

/** 纯文档扩展名：改这些不要求可执行验证（缺口的对象是代码改动）。`.txt` 刻意不在内（理由见文件头）。 */
const DOC_EXTENSIONS = ['.md', '.mdx', '.rst', '.adoc'] as const

/**
 * 默认「验证命令」模式（**可经装配覆盖**，见 `CompletionGuardConfig.body` 的 patterns）。
 * 只做**词边界**匹配，不解析命令语义——命中即视为候选，还须该命令**执行成功**才算数。
 */
export const DEFAULT_VERIFY_PATTERNS: readonly RegExp[] = [
  /(^|[\s;&|(])(test|tests|vitest|jest|pytest|mocha|rspec|spec)([\s;&|)"'.:/]|$)/i,
  /(^|[\s;&|(])(tsc|typecheck|type-check|lint|eslint|biome)([\s;&|)"'.:/]|$)/i,
  /(^|[\s;&|(])(build|compile|make|check|verif\w*)([\s;&|)"'.:/]|$)/i,
  /npm\s+run\s+[\w:-]*(test|check|lint|build|verify|typecheck)[\w:-]*/i,
  /(cargo|go|dotnet)\s+test\b/i,
  /**
   * `node --test`：Node 自带测试运行器（18+ 稳定），**纯 `node:test` 项目（package.json 可以
   * 完全没有 `scripts`）唯一能被跑的验证方式**。
   *
   * 缺口是评测跑出来的（`eval/suites/real/01`，2026-11-10）：模型改对了 `sum.js`、`node --test`
   * 三条全过，完成门却判 `verification-missing`（退 1），因为上面五条的词边界都要求 `test`
   * 前面是空白/`;`/`&`/`|`/`(` —— 而 `node --test` 里它前面是 `-`。于是这类项目**永远拿不到
   * 「已验证」**，模型还会被提醒两次去换命令（白烧 token）。
   *
   * 只认 `--test`（及 `--test-only` / `--test-concurrency` 这类同族开关），不认 `node xxx.js`：
   * 后者跟前几条一样是「命令名里有 test 才算」，不能靠文件名猜。
   */
  /(^|[\s;&|(])node\s+(?:--?[\w-]+\s+)*--test(?:-[\w-]+)?\b/i,
]

/** 活跃目标：存在且尚未终态（completed/blocked 都算已表态，放行）。 */
export function activeGoal(goal: Goal | undefined): Goal | undefined {
  return goal?.status === 'active' ? goal : undefined
}

/** 该 fold 态是否有「未表态的活跃目标」（step 与 runner 共用同一判据，防两处条件漂移）。 */
export function goalUnconfirmed(goal: Goal | undefined, planMode: boolean | undefined): boolean {
  return activeGoal(goal) !== undefined && planMode !== true
}

/** 一次文件改动的可核验信息。 */
export interface VerificationInspection {
  /** 本轮是否改过**需要可执行验证**的文件（成功改动；散文与 `.txt` 不算，见 `needsExecutableVerification`）。 */
  mutated: boolean
  /**
   * 本轮是否改过**需要独立验证者复核**的文件（成功改动）：代码/配置，或**被产出**的 `.txt`
   * （`needsIndependentVerification`）。与 `mutated` 分开：`.txt` 不上命令那条腿，但要过验证者。
   */
  verifierNeeded: boolean
  /** 最后一次需验证改动**之后**成功通过的验证命令（无则 undefined）。 */
  verifiedBy?: string
  /** 本轮是否显式声明受阻（`goal update status=blocked`）——显式承认没干完，不再要求验证。 */
  blocked: boolean
  /**
   * **小改动**（`2026-11-27`）：需独立验证的改动只碰了 1 个文件、改动行数 ≤ 阈值、且没有
   * 规模未知的 `write`。仅当**另有成功验证命令**时才用来豁免独立验证（见调用的地方）。
   */
  smallChange: boolean
  /** 改动规模读数（如实进事件/提醒文案，便于「为什么豁免了」可查）。 */
  改动文件数: number
  改动行数: number
  /**
   * 本轮「`exit 0` 但自称零用例」的**假绿**运行条数（G5-48 / P0-04；无则 undefined）。
   * 只用来**如实点名**（提醒文案要告诉模型「那条命令不算验证」），不参与 `verifiedBy` 判定——
   * 后者已经由 `isGenuinePass` 拒掉。
   */
  falseGreenRuns?: number
  /** 本轮「验证命令带管道、退出码不可信」的条数（`U-10`）。 */
  pipedRuns?: number
}

/** 工具名注入（**由装配方传入**——session 层不反向依赖 agent 层的工具名常量）。 */
export interface VerificationTools {
  /** 会改动文件的工具名（write/edit/multiedit）。 */
  mutationTools: readonly string[]
  /** 执行类工具名（bash）。 */
  bashTool: string
  /** 验证命令模式（缺省 `DEFAULT_VERIFY_PATTERNS`）。 */
  patterns?: readonly RegExp[]
  /** 独立验证工具名（verify_work）。注入 + `requireIndependent` 才启用「改文件须独立验证」。 */
  verifyTool?: string
  /** 「不可验证」结构化声明工具名（declare_unverifiable）。注入后自述未验证可被有效声明豁免。 */
  exemptionTool?: string
  /** 是否要求独立验证（A2b-5）：改过非文档文件时必须有 verify_work 的 verified 结论。 */
  requireIndependent?: boolean
  /**
   * **小改动豁免**（2026-11-27 真机对照实验）：本 run 需独立验证的改动**单文件且改动行数 ≤ 本值**，
   * 且**跑过一条成功通过的验证命令**时，不再强制另起验证者会话。
   *
   * 为什么：一次「改两行 → 跑测试」在旧口径下要付一次**完整验证者会话**的账。实测同题对照里
   * `verify_work` 占 113.8s / 152s（75%），而 claudecode 同题 17.7s —— 慢的不是工具，是这一步。
   * `0` = 关闭分级（回到「只要改过就要独立验证」，最严）。
   */
  smallEditLines?: number
  /**
   * **产出类**工具名（写/整体重写）——只用来区分 `.txt` 是「被产出的交付物」还是「被编辑的散文」，
   * 见 `needsIndependentVerification`。缺省 = 视全部 `mutationTools` 为产出（最严）。
   */
  writeTools?: readonly string[]
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

/** 该工具输出是否失败（dispatch 把失败统一成 `{ error }`）。 */
function isFailedOutput(output: unknown): boolean {
  const rec = asRecord(output)
  return rec !== undefined && 'error' in rec
}

/**
 * 该次 bash 结果是否**真通过**——「不是 error」不够（G2-20）。
 *
 * **为什么**：`grep` 无匹配（exit 1）是**否定答案**，bash 把它报成成功结果 + **事件级**
 * `exitSemantics`（见 `agent/command-semantics.ts`）。若这里只看「不是 error」，一条
 * `grep -c foo tests/` 没找到任何东西也会被记成**验证通过**——验证门比缺口本身更糟：
 * 它把「什么都没验」当成「验过了」。故：否定退出码**既不是失败也不是通过**（两处都不计）。
 *
 * **为什么读事件字段而不是读 `output` 形状**（2026-09-21 自审修正）：`output` 会过 dispatch 的
 * 结果预算（超限换 stub / 内联省略），挂在正文形状上的标记会被冲掉。可达路径不是理论：
 * `npx jest 2>&1 | diff - tests/baseline.txt` 命中验证模式词边界、末段 `diff` 的 1 = 有差异、
 * 输出天然可超 50k ⇒ 一条正常「拿当前输出比基线」的验证会**静默假通过**。
 * `exitSemantics` 与 `images` 同样**不过预算**，所以它才是可信的判据来源。
 *
 * **假绿同理、但它是另一条轴**（2026-09-22，G5-48 / P0-04）：`exit 0` 不等于验过——
 * `npx vitest run --passWithNoTests` 一条测试都没匹配到也退 0、输出自称「No test files found」。
 * 证据由 bash 在**源头**算好挂事件级 `falseGreen`（同样不过预算），这里一并拒掉：
 * 一次假绿**既不算通过也不算失败**（与否定退出码同处置），只如实计入 `falseGreenRuns`。
 */
export function isGenuinePass(output: unknown, exitSemantics: unknown, falseGreen: unknown, handedOff?: unknown): boolean {
  // **已交接后台 = 没跑完**（`U-10`）：超时转 background 的命令不能当验证通过（测试可能最后失败）
  return !isFailedOutput(output) && exitSemantics === undefined && falseGreen === undefined && handedOff !== true
}

/** 取本次改动涉及的文件路径（multiedit 是 edits[].path，其余是 path）。 */
function mutatedPaths(input: unknown): string[] {
  const rec = asRecord(input)
  if (!rec) return []
  if (Array.isArray(rec.edits)) {
    return rec.edits
      .map((e) => asRecord(e)?.path)
      .filter((p): p is string => typeof p === 'string')
  }
  return typeof rec.path === 'string' ? [rec.path] : []
}

/** 是否纯文档**编辑**（不要求可执行验证）。 */
function isDocPath(path: string): boolean {
  const lower = path.toLowerCase()
  return DOC_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/**
 * 该次改动是否**需要可执行验证**（`verificationMissing` 那条腿）。
 *
 * 散文扩展名（`.md/.mdx/.rst/.adoc`）与 **`.txt`** 都不要求；其余一律要求。
 *
 * 为什么 `.txt` 与散文同等对待：扩展名分不出「交付的数据产物」与「散文」——同一个
 * `write a.txt` 既可能是产出、也可能是改措辞。按扩展名要一条可执行验证，代价是**散文写入
 * 被判成没干完**（`eval/suites/core/01-read-write`「把 a.txt 改成 v2」当场撞红：脚本里没有
 * 第四条命令、模型被要求再来一轮 → `脚本用完`）。数据产物的核验改挂到独立验证者上，见下。
 */
function needsExecutableVerification(path: string): boolean {
  const lower = path.toLowerCase()
  return !isDocPath(path) && !lower.endsWith('.txt')
}

/**
 * 该次改动是否**需要独立验证者复核**（`independentMissing` 那条腿）。
 *
 * 1. 非散文、非 `.txt`（代码/配置）⇒ 要；
 * 2. `.txt`：**被产出（写作工具）时要**，被编辑时不要——交付物是「写出来」的，散文是「改」的；
 * 3. 其余散文扩展名 ⇒ 不要。
 *
 * 为什么 `.txt` 要分这一刀：benchmark `heterogeneous-dates` 用 `write` 把 `11.43`（真值
 * 11.429）写进 `avg_temp.txt`，因为 `.txt` 整体在豁免里 ⇒ `verify_work` 一次没调、值错着交付。
 * 分界放在「产出 vs 编辑」而不是「扩展名」上，散文 `.txt` 的编辑仍按散文处理（否则「改一下措辞」
 * 也会被要求起验证者）。没注入 `writeTools` 时按**最严**（`.txt` 一律算产出）。
 */
function needsIndependentVerification(toolName: string, path: string, tools: VerificationTools): boolean {
  const lower = path.toLowerCase()
  const isTxt = lower.endsWith('.txt')
  if (!isDocPath(path) && !isTxt) return true
  if (!isTxt) return false
  return (tools.writeTools ?? tools.mutationTools).includes(toolName)
}

/**
 * 小改动豁免的缺省阈值（行）。取 20：一个函数级修改的量级；再大就值得让验证者看一眼。
 * `DALUO_VERIFY_SMALL_EDIT_LINES` 可改（`0` = 关闭分级）。
 */
export const DEFAULT_SMALL_EDIT_LINES = 20

/** 命令是否匹配验证模式（先剥掉引号内容——防 `echo "hello tests"` 这类误命中）。 */
export function isVerificationCommand(command: string, patterns: readonly RegExp[] = DEFAULT_VERIFY_PATTERNS): boolean {
  /**
   * **`-c` 的内层命令要展开看**（`U-10` 二轮）：`bash -c 'npm test'` 确实在跑测试，
   * 而「抹掉所有引号内容」的旧口径会把它变成 `bash -c  ` ⇒ 认不出 ⇒ 既不算验证、也不算管道。
   * 先展开 `… -c '<内层>'`，再抹掉其余引号内容（那一层抹的是 `echo "hello tests"` 这类误命中）。
   */
  // **只展开 shell 名后面的 `-c`**（`grep -c 'a|b'` 的 `-c` 是计数，不该展开）
  const 展开c = command.replace(/(?:^|\s)((?:ba|z|k|da|a)?sh)\s+-c\s+(['"])([\s\S]*?)\2/gu, (_m, sh: string, _q: string, inner: string) => ` ${sh} ${inner} `)
  const bare = 展开c.replace(/"[^"]*"|'[^']*'/g, ' ')
  return patterns.some((p) => bare.match(p) !== null)
}

/**
 * 这次 bash 调用是不是**验证候选**：命中命令模式，**或**由模型显式标了 `verify: true`。
 *
 * **为什么要有标记这条路**（2026-11-11，benchmark `csv-to-parquet` 实测）：证据一直只按命令
 * 形态识别，而**没有测试框架的任务**（数据转换 / 一次性产物 / 脚本类）不存在能命中模式的命令——
 * 那条任务产物是对的、容器里的测试两个断言全过、独立验证者也判 `verified`，完成门却因
 * 「没有成功通过的验证命令」提醒两次后按 error 收尾（`exit 1` / `stopReason: verification-missing`），
 * 换算成 benchmark 读数就是「agent 出错」。标记把「这次运行就是我用来验的」变成结构化、可审计的
 * 声明，但**不放松通过性**：仍要求命令真实执行且通过（`isGenuinePass`）、后台不算、假绿不算。
 *
 * **诚实边界**：标记是模型的自述（信任级与 `declare_unverifiable` 同级），只是被**执行事实**夹住。
 * 骗法从「命令名里带 test」变成「标一条真跑过的 `ls`」——审计依据是事件里那条命令原文。
 */
function isVerificationCandidate(input: unknown, patterns: readonly RegExp[]): boolean {
  const rec = asRecord(input)
  if (typeof rec?.command !== 'string') return false
  return rec.verify === true || isVerificationCommand(rec.command, patterns)
}

/**
 * 一次改动的**规模估计**（小改动豁免用）：涉及几个文件、改了多少行。
 *
 * 口径（保守，宁大勿小）：
 * - `edit`：`old_string` 与 `new_string` 行数的**较大者**（替换掉 10 行写回 20 行算 20）；
 * - `multiedit`：逐个 edit 求和；
 * - `write`：**规模未知 ⇒ 直接判「大」**（整体重写可能是 3000 行，凭入参看不出来，
 *   那种情况必须让验证者看一眼）。
 *
 * 为什么用入参而不是 diff：完成门只看事件，没有「改动前」的文件内容；入参是**日志里已有的真相**。
 */
export function changeSizeOf(events: readonly SessionEvent[], tools: VerificationTools): { files: number; lines: number; unknown: boolean } {
  const calls = collectCalls(events)
  const 文件 = new Set<string>()
  let lines = 0
  let unknown = false
  const 行数 = (v: unknown): number => (typeof v === 'string' ? v.split('\n').length : 0)
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || isFailedOutput(event.output)) continue
    if (!tools.mutationTools.includes(call.toolName)) continue
    const paths = mutatedPaths(call.input)
    if (!paths.some((p) => needsIndependentVerification(call.toolName, p, tools))) continue
    for (const p of paths) 文件.add(p)
    const rec = asRecord(call.input)
    if (rec === undefined) { unknown = true; continue }
    const 一段 = rec as Record<string, unknown>
    if ((tools.writeTools ?? []).includes(call.toolName)) {
      // **行数照记**（读数要诚实），但**仍然标 unknown**：`write` 可能整体重写一个更大的既有文件，
      // 而入参里只有新内容、看不到旧内容 —— 「写了 3 行」不等于「只改了 3 行」。
      lines += 行数(一段.content)
      unknown = true
      continue
    }
    const 单次 = 一段.edits
    if (Array.isArray(单次)) {
      for (const e of 单次) {
        const r = asRecord(e)
        lines += Math.max(行数(r?.old_string), 行数(r?.new_string))
      }
      continue
    }
    lines += Math.max(行数(一段.old_string), 行数(一段.new_string))
  }
  return { files: 文件.size, lines, unknown }
}

/** 事件窗口内的 assistant tool-call 索引（toolCallId → 工具名 + 入参）。 */
function collectCalls(events: readonly SessionEvent[]): Map<string, { toolName: string; input: unknown }> {
  const calls = new Map<string, { toolName: string; input: unknown }>()
  for (const event of events) {
    if (event.type !== 'message/assistant') continue
    for (const part of event.content) {
      // 旧名归一：旧会话日志里的 `write_file` 也得算「改过文件」，否则完成门的独立验证会静默失效。
      if (isToolCallPart(part)) calls.set(part.toolCallId, { toolName: 规范工具名(part.toolName), input: part.input })
    }
  }
  return calls
}

/** 成功通过的验证命令（按时间序；后台 bash 不算——它立即返回，没有结果可言）。 */
function successfulVerifications(
  events: readonly SessionEvent[],
  calls: Map<string, { toolName: string; input: unknown }>,
  tools: VerificationTools,
): { seq: number; command: string }[] {
  const patterns = tools.patterns ?? DEFAULT_VERIFY_PATTERNS
  const runs: { seq: number; command: string }[] = []
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || call.toolName !== tools.bashTool || !isGenuinePass(event.output, event.exitSemantics, event.falseGreen, event.handedOff)) continue
    const rec = asRecord(call.input)
    const command = typeof rec?.command === 'string' ? rec.command : undefined
    if (command === undefined || rec?.run_in_background === true) continue
    /**
     * **管道不算验证证据**（`U-10`）：`$?` 只反映末段，`npm test | tail -3` 里 npm 失败也会报 0。
     * 把它当通过 = 把失败当成功，比没有验证更坏。单独计数让提醒能点名（见 `pipedVerificationRuns`）。
     */
    if (hasUnquotedPipe(command)) continue
    if (isVerificationCandidate(call.input, patterns)) runs.push({ seq: event.seq, command })
  }
  return runs
}

/**
 * 假绿运行（`exit 0` 但自称零用例；G5-48 / P0-04）的 seq 清单。
 *
 * **为什么它不算通过**：`npx vitest run --passWithNoTests` 一条测试都没匹配到也退 0——
 * 若只看「不是 error + 没有否定退出码」，完成门会把「什么都没验」记成「验过了」。
 * **也不算失败**（同否定退出码的处置）：这条命令行为正常，只是没验到东西。
 */
function falseGreenVerificationRuns(
  events: readonly SessionEvent[],
  calls: Map<string, { toolName: string; input: unknown }>,
  tools: VerificationTools,
): number[] {
  const patterns = tools.patterns ?? DEFAULT_VERIFY_PATTERNS
  const seqs: number[] = []
  for (const event of events) {
    if (event.type !== 'tool/result' || event.falseGreen === undefined) continue
    const call = calls.get(event.toolCallId)
    if (!call || call.toolName !== tools.bashTool) continue
    const rec = asRecord(call.input)
    const command = typeof rec?.command === 'string' ? rec.command : undefined
    if (command === undefined || rec?.run_in_background === true) continue
    // 同一条候选判据：标了 `verify: true` 的命令被判定假绿时，也要如实点名（不能只认形态命中的）
    if (isVerificationCandidate(call.input, patterns)) seqs.push(event.seq)
  }
  return seqs
}

/**
 * **管道式验证运行**的 seq 清单（`U-10`）：形态/标记命中验证，但命令里有未加引号的 `|` ⇒ 退出码不可信。
 * 不算通过（见 `successfulVerifications`），也不算失败 —— 单列出来，提醒模型**把管道去掉重跑一次**。
 */
function pipedVerificationRuns(
  events: readonly SessionEvent[],
  calls: Map<string, { toolName: string; input: unknown }>,
  tools: VerificationTools,
): number[] {
  const patterns = tools.patterns ?? DEFAULT_VERIFY_PATTERNS
  const seqs: number[] = []
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || call.toolName !== tools.bashTool) continue
    const rec = asRecord(call.input)
    const command = typeof rec?.command === 'string' ? rec.command : undefined
    if (command === undefined || rec?.run_in_background === true) continue
    if (!isVerificationCandidate(call.input, patterns)) continue
    if (hasUnquotedPipe(command)) seqs.push(event.seq)
  }
  return seqs
}

/**
 * 核验本轮证据（纯函数，只读事件序列；`seq` 递增即时间序）。
 * 判定链：成功的改动工具 → 最后一次「需验证改动」的位置 → 其后是否有**成功**的验证命令。
 */
export function inspectVerification(
  events: readonly SessionEvent[],
  tools: VerificationTools,
): VerificationInspection {
  const calls = collectCalls(events)
  const runs = successfulVerifications(events, calls, tools)
  const 假绿 = falseGreenVerificationRuns(events, calls, tools)
  let lastMutationSeq = -1
  let mutated = false
  let verifierNeeded = false
  let blocked = false
  for (const event of events) {
    if (event.type === 'goal/set' && event.status === 'blocked') blocked = true
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || isFailedOutput(event.output)) continue
    if (!tools.mutationTools.includes(call.toolName)) continue
    const paths = mutatedPaths(call.input)
    // 两条腿各判各的：命令证据只认代码/配置改动，验证者还要看被产出的 `.txt`（见两个判据的注释）
    if (paths.some((p) => needsExecutableVerification(p))) {
      mutated = true
      lastMutationSeq = event.seq // 新改动让此前的验证失效（核验必须覆盖最新状态）
    }
    if (paths.some((p) => needsIndependentVerification(call.toolName, p, tools))) verifierNeeded = true
  }
  const 规模 = changeSizeOf(events, tools)
  const 阈值 = tools.smallEditLines ?? DEFAULT_SMALL_EDIT_LINES
  const smallChange = 规模.unknown === false && 规模.files <= 1 && 规模.lines <= 阈值 && 规模.lines > 0
  const after = runs.filter((r) => r.seq > lastMutationSeq)
  const verifiedBy = mutated && after.length > 0 ? after[after.length - 1]!.command : undefined
  const 假绿条数 = 假绿.filter((seq) => seq > lastMutationSeq).length
  const 管道条数 = pipedVerificationRuns(events, calls, tools).filter((seq) => seq > lastMutationSeq).length
  return {
    mutated,
    verifierNeeded,
    blocked,
    smallChange,
    改动文件数: 规模.files,
    改动行数: 规模.lines,
    ...(verifiedBy ? { verifiedBy } : {}),
    ...(假绿条数 > 0 ? { falseGreenRuns: 假绿条数 } : {}),
    ...(管道条数 > 0 ? { pipedRuns: 管道条数 } : {}),
  }
}

/**
 * 最后一次「需验证改动」（非文档文件的成功写）涉及的**文件清单**。
 *
 * 为什么单独导出：验证主体要按**与完成门完全相同的判据**来定（哪些文件是这次要验的），
 * 否则会出现「验了 A、门槛要的是 B」——两处各写一份判据必然漂移。
 * 返回空数组 = 本轮没有需验证的改动（调用方据此走「未指定 artifacts」的退化路径）。
 */
export function lastMutatedFiles(events: readonly SessionEvent[], tools: VerificationTools): string[] {
  const calls = collectCalls(events)
  let last: string[] = []
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || isFailedOutput(event.output)) continue
    if (!tools.mutationTools.includes(call.toolName)) continue
    const paths = mutatedPaths(call.input).filter((p) => needsIndependentVerification(call.toolName, p, tools))
    if (paths.length > 0) last = paths
  }
  return last
}

/**
 * 本轮在**最后一次需验证改动之后**是否拿到过独立验证通过。
 *
 * **判据是结构化事件**（2026-09-15 收紧）：只认 `verify/verdict` 事件的 `verdict === 'verified'`，
 * 且其 `seq` 晚于最后一次需验证改动。
 *
 * 为什么不再看工具结果里的判定行：那是对自由文本做**子串匹配**（`独立验证结果：verified`）——
 * 执行者自己在工具结果里写一行同样的话就能骗过闸，而「验证者的结论」应当是验证者的产物、
 * 有独立会话日志可审计。改读事件后这个口子关掉（见 spec/a2-plan-goal.md A2b-6 的变异记录）。
 */
export function independentVerificationPassed(
  events: readonly SessionEvent[],
  tools: VerificationTools,
): boolean {
  if (tools.verifyTool === undefined) return false
  const calls = collectCalls(events)
  let lastMutationSeq = -1
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const call = calls.get(event.toolCallId)
    if (!call || isFailedOutput(event.output)) continue
    if (!tools.mutationTools.includes(call.toolName)) continue
    const paths = mutatedPaths(call.input)
    if (paths.some((p) => needsIndependentVerification(call.toolName, p, tools))) lastMutationSeq = event.seq
  }
  for (const event of events) {
    if (event.type !== 'verify/verdict') continue
    if (event.seq <= lastMutationSeq) continue
    if (event.verdict !== 'verified') continue
    return true
  }
  return false
}

/**
 * 读本轮**结构化**的「不可验证」声明（`declare_unverifiable` 的成功结果）。
 *
 * **不解析文本**：只认工具输出里的 `declared` 字段，并用**与工具同一套规则**（`normalizeDeclaration`）
 * 复核一遍——日志被手改/旧格式/字段不合规都不算数（不自证清白）。
 */
export function unverifiableDeclarations(
  events: readonly SessionEvent[],
  exemptionTool: string,
): UnverifiableDeclaration[] {
  const calls = collectCalls(events)
  const out: UnverifiableDeclaration[] = []
  for (const event of events) {
    if (event.type !== 'tool/result' || isFailedOutput(event.output)) continue
    const call = calls.get(event.toolCallId)
    if (!call || call.toolName !== exemptionTool) continue
    const rec = asRecord(event.output)
    const normalized = normalizeDeclaration(rec?.declared)
    if ('declaration' in normalized) out.push(normalized.declaration)
  }
  return out
}

/** 本轮是否跑过**成功通过的验证命令**（不看改动——只问「有没有真跑过一次验证」）。 */
export function ranVerificationCommand(
  events: readonly SessionEvent[],
  tools: VerificationTools,
): string | undefined {
  const runs = successfulVerifications(events, collectCalls(events), tools)
  return runs.length > 0 ? runs[runs.length - 1]!.command : undefined
}

/**
 * 「自述未验证」模式（可经装配覆盖）：目标指向**第一人称的未验证声明**——
 * 把「我承认没验证」从免责变成待办（spec/a2-plan-goal.md A2b-4）。
 */
export const DEFAULT_UNVERIFIED_CLAIM_PATTERNS: readonly RegExp[] = [
  /未(经)?验证|未实测|未测试|未经测试|未做验证|未跑|没跑|未执行验证|无法验证|无法实测|未能验证/,
  /\b(unverified|untested|not verified|not tested|no tests? run|not measured)\b/i,
]

/** 交付文本是否自述「未验证」。**不剥引号**——引号里的自述同样是自述（宁可多问一轮，不可漏）。 */
export function claimsUnverified(
  text: string,
  patterns: readonly RegExp[] = DEFAULT_UNVERIFIED_CLAIM_PATTERNS,
): boolean {
  return patterns.some((p) => text.match(p) !== null)
}

/** 事件窗口内**最后一条 assistant 文本**（自述声明的载体）。 */
function lastAssistantTextOf(events: readonly SessionEvent[]): string {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!
    if (event.type !== 'message/assistant') continue
    const text = event.content.filter(isTextPart).map((p) => p.text).join('')
    if (text) return text
  }
  return ''
}

/** 完成前的未满足条件（step 与 runner 共用，防两处判据漂移）。 */
export interface CompletionConditions {
  /**
   * **拒绝回环**（spec/policy.md「拒绝熔断」）：本轮被策略拒绝的次数越限
   * （连续 ≥3 / 累计 ≥20，对齐 claudecode `denialTracking`）。判据来自工具结果，
   * 不来自模型自述——「换着参数反复撞拒绝」由此被兜住（原先只有 repeat-reminder 管同参数重复）。
   */
  denialLoop: boolean
  /** 拒绝计数（提醒/说明文案要点名次数与最近一次原因）。 */
  denial: DenialCounts
  /**
   * 有活跃目标未显式表态。**仅当目标模式开**（`input.goalMode`）时才可能为真——
   * 目标模式是**用户显式开启**的（spec/a2-plan-goal.md 演进：对齐 codex 的
   * "do not infer goals from ordinary tasks"），缺省关。
   */
  goalActive: boolean
  /** 改过非文档文件，但之后没有成功通过的验证命令。 */
  verificationMissing: boolean
  /**
   * 本轮「`exit 0` 但自称零用例」的假绿运行条数（G5-48 / P0-04；0 = 没有）。
   * **提醒文案要点名它**——否则模型只会把同一条命令再跑一遍（它自己以为「跑过了」）。
   */
  falseGreenVerification: number
  /** 本轮「验证命令带管道、退出码不可信」的条数（`U-10`）。 */
  pipedVerification: number
  /**
   * 交付文本自述「未验证/未实测」，而本轮**一次成功通过的验证都没跑**（且有实际动作）。
   * 「我承认没验证」不再算免责——要么去跑一次，要么写明不可验证的原因（A2b-4）。
   */
  unverifiedClaimed: boolean
  /**
   * 改过非文档文件、却**没有独立验证**（verify_work → verified）——自验证只到命令模式匹配层面。
   * 仅当装配方注入 `verification.verifyTool` 且 `requireIndependent` 为真时判定（A2b-5 / 审计 B6）。
   */
  independentMissing: boolean
  /** 改动规模读数（`2026-11-27`）：文件数与行数、以及是否被判「小改动」。 */
  改动规模?: { files: number; lines: number; small: boolean };
}

/** 本轮是否执行过非只读工具（attempt 级：工具被真正调用即算，失败/被拒也算「动过手」）。 */
export function actionsPerformed(
  events: readonly SessionEvent[],
  actionTools: readonly string[],
): boolean {
  if (actionTools.length === 0) return false
  for (const event of events) {
    if (event.type !== 'message/assistant') continue
    for (const part of event.content) {
      if (isToolCallPart(part) && actionTools.includes(part.toolName)) return true
    }
  }
  return false
}

/**
 * 判定「是否可以算完成」。`verification` 缺省 = 不做验证核验；`actionTools` 缺省 = 不判动作。
 * `events` 应是**本轮**事件（装配方按 run 边界切）。
 */
export function inspectCompletion(input: {
  events: readonly SessionEvent[]
  goal: Goal | undefined
  planMode: boolean | undefined
  /**
   * 目标模式（**用户显式开启**，缺省关）：只有开的时候才要求"用 goal 表态"。
   * 对齐上游实读（spec/a2-plan-goal.md 演进）：codex 的 create_goal 明写
   * "only when explicitly requested… do not infer goals from ordinary tasks"；
   * dsh 的 round-driver 也只在 goal `armed` 时才续跑。
   */
  goalMode?: boolean
  verification?: VerificationTools
  actionTools?: readonly string[]
  /** 「自述未验证」模式（缺省 `DEFAULT_UNVERIFIED_CLAIM_PATTERNS`）。 */
  claimPatterns?: readonly RegExp[]
  /** 拒绝熔断阈值（缺省见 denial.ts；测试可收紧）。 */
  denialLimits?: { maxConsecutive?: number; maxTotal?: number }
}): CompletionConditions {
  // 目标模式没开 ⇒ 不要求"用 goal 表态"（缺省关；用户显式开，见 spec/a2-plan-goal.md 演进）
  const goalActive = input.goalMode === true && goalUnconfirmed(input.goal, input.planMode)
  let verificationMissing = false
  let unverifiedClaimed = false
  let falseGreenVerification = 0
  let pipedVerification = 0
  /** 本轮证据核验结果：**只算一次**，两条腿（命令证据 / 独立验证）共用——算两遍既慢又会漂。 */
  const v = input.verification === undefined ? undefined : inspectVerification(input.events, input.verification)
  if (v !== undefined && input.verification !== undefined) {
    // blocked = 显式承认没干完 → 没有「完成」被声称，不要求验证（但 blocked 必须在**本轮**表态）
    verificationMissing = v.mutated && v.verifiedBy === undefined && !v.blocked
    falseGreenVerification = v.falseGreenRuns ?? 0
    pipedVerification = v.pipedRuns ?? 0
    // A2b-4：交付文本自述「未验证/未实测」，而本轮**一次成功通过的验证都没跑** → 免责变待办
    const claimed = claimsUnverified(lastAssistantTextOf(input.events), input.claimPatterns)
    // 结构化豁免：本轮登记过**有效**的「不可验证」声明 → 自述不再算未确认（且声明已入日志可审计）
    const exempted = input.verification.exemptionTool !== undefined
      && unverifiableDeclarations(input.events, input.verification.exemptionTool).length > 0
    unverifiedClaimed = claimed && !exempted
      && ranVerificationCommand(input.events, input.verification) === undefined
      && input.actionTools !== undefined
      && actionsPerformed(input.events, input.actionTools)
  }
  let independentMissing = false
  if (v !== undefined && input.verification !== undefined && input.verification.requireIndependent === true && input.verification.verifyTool !== undefined) {
    /**
     * **小改动豁免**（2026-11-27 对照实验）：改动 ≤ 1 文件、改动行数 ≤ 阈值、且**跑过一条成功通过的
     * 验证命令** ⇒ 不再要求另起验证者会话。两个前提缺一不可：没有验证命令的小改动仍然是「没验」，
     * 那时该走的是 `verificationMissing` 那条腿（要求它真去跑），而不是「自证就算过」。
     */
    const 可豁免 = v.smallChange && v.verifiedBy !== undefined
    independentMissing = v.verifierNeeded && !v.blocked && !可豁免 && !independentVerificationPassed(input.events, input.verification)
  }
  const denial = countDenials(input.events)
  const actionPerformed = input.actionTools !== undefined && actionsPerformed(input.events, input.actionTools)
  return {
    denialLoop: denialLoopActive(denial, input.denialLimits ?? {}),
    denial,
    goalActive,
    verificationMissing,
    falseGreenVerification,
    pipedVerification,
    unverifiedClaimed,
    independentMissing,
    ...(v === undefined ? {} : { 改动规模: { files: v.改动文件数, lines: v.改动行数, small: v.smallChange } }),
  }
}

/** 未确认完成时写进返回文本的说明（与预算终止说明同层——调方要能看见「为什么停在这儿」）。 */
export function describeUnconfirmed(conditions: CompletionConditions, goal: Goal | undefined): string {
  const parts: string[] = []
  if (conditions.goalActive && goal) {
    parts.push(`目标「${goal.objective}」仍为 active（若已完成用 goal update status=completed 显式声明，若受阻用 status=blocked 说明卡点）`)
  }
  if (conditions.verificationMissing) {
    parts.push('改过文件但未检测到**成功通过**的可执行验证（跑项目自己的验证：有测试框架就跑它；没有的话用 bash 的 `verify: true` 标记你真实跑过的那条检查命令）')
  }
  if (conditions.independentMissing) {
    parts.push(`改过文件但没有**独立验证**（${VERIFY_WORK} 的 verified 结论）——自验证只到命令模式匹配层面（请用 ${VERIFY_WORK} 起独立验证者对关键主张复检）`)
  }
  if (conditions.pipedVerification > 0) {
    parts.push(
      `本轮有 ${String(conditions.pipedVerification)} 条验证命令**带管道**（\`… | head/tail …\`）——`
      + '退出码只反映**末段**，`npm test | tail -3` 里测试失败也会报 0 ⇒ 那不算验证通过。'
      + '把管道去掉重跑一次（要截断就让它全量输出，或先重定向到文件再读）',
    )
  }
  if (conditions.falseGreenVerification > 0) {
    parts.push(
      `本轮有 ${conditions.falseGreenVerification} 条命令 exit 0 但**自称零用例**（假绿）——那不算验证通过`
      + '（例如 `npx vitest run --passWithNoTests` 一条测试都没匹配到也退 0）：请跑一条**真的跑到了测试**的验证，别把同一条命令再跑一遍',
    )
  }
  if (conditions.denialLoop) {
    parts.push(`本轮被拒绝 ${conditions.denial.total} 次（尾部连续 ${conditions.denial.consecutive} 次）→ 判定为**拒绝回环**而停止；最近一次拒绝：${conditions.denial.lastReason ?? '未记录'}`)
  }
  if (conditions.unverifiedClaimed) {
    parts.push(`交付文本自述「未验证/未实测」而本轮没跑过任何成功通过的验证，也没有登记结构化豁免（要么去跑一次；确实跑不了就用 ${DECLARE_UNVERIFIABLE} 写明是什么/分类/具体原因/试过什么——只在正文里含糊说一句不算）`)
  }
  return `（本轮结束时完成未被确认：${parts.join('；')}）`
}

export interface CompletionGuardConfig {
  /** 提醒后回到哪一步（默认 request）。 */
  next?: string
  /** 最多提醒次数（默认 2）；超限如实结束，不无限回环。 */
  maxNudges?: number
  /** 本轮起始 seq：只核验**本轮**的改动/验证/动作（不把历史轮次的账算到本轮）。缺省 0 = 全日志。 */
  fromSeq?: number
  /**
   * 验证核验的工具面（装配方注入）。缺省不核验——仅做目标契约（既有行为不变）。
   */
  verification?: VerificationTools
  /** 拒绝熔断阈值（缺省连续 3 / 累计 20；见 denial.ts）。 */
  denialLimits?: { maxConsecutive?: number; maxTotal?: number }
  /**
   * 目标模式（**用户显式开启**，缺省关）：开的时候才要求"有活跃目标必须显式表态"。
   * 关掉时 `goalActive` 恒 false —— 普通问答/只读探查不再被套目标语义。
   */
  goalMode?: boolean
  /**
   * 非只读工具名（装配方按 registry 的 readOnly 元数据注入）。
   * 消费：**验证核验**（改过文件有没有成功的验证命令）与拒绝回环判定。
   */
  actionTools?: readonly string[]
}

/**
 * 造一个 completion-guard step。计数在闭包内（per-run，与 recover-text-loop 同形）。
 */
export function createCompletionGuardStep(config: CompletionGuardConfig = {}): Step {
  const next = config.next ?? 'request'
  const maxNudges = config.maxNudges ?? DEFAULT_COMPLETION_NUDGES
  const fromSeq = config.fromSeq ?? 0
  let nudges = 0

  const windowOf = (log: EventLog): SessionEvent[] => log.snapshot().filter((e) => e.seq > fromSeq)
  const inspect = (log: EventLog): CompletionConditions =>
    inspectCompletion({
      events: windowOf(log),
      goal: log.state.goal,
      planMode: log.state.planMode,
      ...(config.goalMode === true ? { goalMode: true } : {}),
      ...(config.verification ? { verification: config.verification } : {}),
      ...(config.actionTools ? { actionTools: config.actionTools } : {}),
      ...(config.denialLimits ? { denialLimits: config.denialLimits } : {}),
    })

  return {
    id: COMPLETION_GUARD_STEP_ID,
    run: async (_ctx, log: EventLog): Promise<StepOutcome> => {
      const events = windowOf(log)
      const conditions = inspect(log)
      if (!conditions.denialLoop && !conditions.goalActive && !conditions.verificationMissing && !conditions.unverifiedClaimed && !conditions.independentMissing) {
        const goal = log.state.goal
        const reason = goal === undefined
          ? 'no-goal'
          : log.state.planMode === true ? 'confirmed-planning' : `confirmed-${goal.status}`
        return { next: 'end', reason }
      }
      // 拒绝回环：**提醒已由循环中的 denial-guard 发过**（它能看到「正在打转」那一刻），
      // 这里不再重复提醒，直接如实止损（避免两处都提醒 → 一次打转发三条纠正）。
      if (conditions.denialLoop) return { next: 'end', reason: 'denial-loop-abandoned' }
      nudges += 1
      if (nudges > maxNudges) {
        // 提醒无效：如实结束（runner 据同一判据补 stopReason + 说明），不无限回环
        const verifyLike = conditions.independentMissing || conditions.verificationMissing || conditions.unverifiedClaimed
        const reason = primaryIssue(conditions) === 'denial-loop'
          ? 'denial-loop-abandoned' // 如实点名「不是干完了，是在撞拒绝」
          : verifyLike && !conditions.goalActive
            ? 'verification-abandoned'
            : 'incomplete-abandoned'
        return { next: 'end', reason }
      }
      // append user 纠正（[system 纠正] 前缀，与 recover-text-loop 同形）——下一轮 request 看到它
      const sessionId = log.state.sessionId
      if (sessionId) {
        await appendEventLocked(log, {
          sessionId,
          ts: new Date().toISOString(),
          type: 'message/user',
          content: `[system 纠正] ${nudgeText(conditions, log.state.goal)}`,
        })
      }
      return { next, reason: `${primaryIssue(conditions)}-nudged-${nudges}` }
    },
  }
}

/** 主因（用于 reason 标签；多条并存时按「验证 → 声明 → 目标」取最具体的一条）。 */
function primaryIssue(conditions: CompletionConditions): string {
  if (conditions.denialLoop) return 'denial-loop'
  if (conditions.independentMissing) return 'independent-verification-missing'
  if (conditions.verificationMissing) return 'verification-missing'
  if (conditions.unverifiedClaimed) return 'unverified-claimed'
  return 'goal-incomplete'
}

/** 提醒文本：点名缺什么 + 可执行的补救动作（模型据此自我修正，而非猜）。 */
/** 提醒文本（导出：判据要钉「管道」这类口径也出现在**纠正消息**里，而不只是 `describeUnconfirmed`）。 */
export function nudgeText(conditions: CompletionConditions, goal: Goal | undefined): string {
  const parts: string[] = []
  if (conditions.goalActive && goal) parts.push(`会话目标「${goal.objective}」仍为 active——你还没有显式宣布完成`)
  if (conditions.verificationMissing) parts.push('你改过文件，但之后没有**成功通过**的验证命令')
  if (conditions.independentMissing) {
    const 规模 = conditions.改动规模
    // 如实说清为什么没走小改动豁免（否则模型只知道「要我起验证者」，不知道差在哪）
    const 差在哪 = 规模 === undefined ? '' : 规模.small ? '' : `（本次改动 ${String(规模.files)} 个文件 / ${String(规模.lines)} 行，超出「单文件小改动」豁免口径）`
    parts.push(`你改过文件，但只有**自验证**（跑过一条命令）而没有**独立验证**${差在哪}——模式匹配判断不了「这条测试是否覆盖了改动」`)
  }
  if (conditions.unverifiedClaimed) parts.push('你的回复自述了「未验证/未实测」，而本轮**一次成功通过的验证都没跑过**')
  if (conditions.pipedVerification > 0) {
    parts.push(`本轮有 ${String(conditions.pipedVerification)} 条验证命令**带管道**，退出码只反映末段（那不算通过）`)
  }
  const actions: string[] = []
  if (conditions.pipedVerification > 0) {
    // **点名具体怎么改**：不解释的话模型大概率重跑同一条（第二轮审查 P2）
    actions.push('把带管道的验证**去掉管道重跑一次**（要截断就先重定向到文件再读，别让 `tail`/`head` 替它报退出码）')
  }
  if (conditions.independentMissing) {
    actions.push(`用 ${VERIFY_WORK} 起独立验证者对关键主张做对抗性复检（独立会话、只读+shell、任务是证伪）`)
  }
  if (conditions.verificationMissing || conditions.unverifiedClaimed) {
    actions.push(
      '先跑项目自己的真实验证并让它通过：有测试框架就跑它（npm test / pytest / node --test 之类会被自动识别）；'
      + '**没有测试框架**（数据转换、一次性产物、脚本类）就用 bash 的 `verify: true` 标记你真实跑过的那条检查命令'
      + '（它会核对该命令真的执行成功——后台运行、假绿、失败都不算）',
    )
    actions.push(`确实跑不了（缺 key/无网络/无对照样本/**项目无可执行验证手段**）就用 ${DECLARE_UNVERIFIABLE} 登记结构化豁免（what + category + why + attempted）——**只在正文里说一句「未验证」不算**`)
  }
  if (conditions.goalActive) actions.push('然后用 goal update status=completed 显式声明完成（若无法推进：status=blocked 并说明卡点）')
  return `${parts.join('；')}。请${actions.join('，')}；否则不要结束。`
}
