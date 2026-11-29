/**
 * verify_work 工具（能力差距审计 B6 / spec/a2-plan-goal.md A2b-5）：
 * 起一个**独立验证子代理**对交付主张做对抗性复检。
 *
 * **为什么需要它**：A2b-2 的验证核验是**启发式**——按命令模式判断「跑过一条看起来是测试的
 * 命令并且它成功了」。它判断不了「这条测试是否真的覆盖了改动」。claudecode 的做法是起独立
 * 验证代理（`tools/AgentTool/built-in/verificationAgent.ts:134-151`，特性开关），dsh 侧无等价物。
 * 本工具是 daluo 沿 spec 自陈路径（「真·独立核验是后续强化项」）补上的那一步。
 *
 * **三个设计要点**
 * 1. **独立会话**：验证者跑在**自己的 session**（独立 log，可审计），不共享执行者的上下文——
 *    同一上下文里的「复核」等于自己检查自己（与议会「换模型才扩大覆盖面」同源）。
 * 2. **工具面收窄**：只给只读工具 + shell（`readOnly || shell`）——验证者要能读、能跑测试，
 *    但**不能改**产物（否则它修好再报 verified = 掩盖问题）。装配方负责这一层。
 * 3. **绝不默认通过**：解析不出 `VERDICT` 行就是 `inconclusive`（不是 verified）。
 *    拿到不到证据时的诚实输出是 inconclusive，不是绿灯。
 */
import type { Tool } from '../tool.ts'
import type { LlmUsage } from '../../llm/client.ts'
import type { EventBody } from './subagent.ts'
import { VERIFY_WORK } from './names.ts'
import { randomUUID } from 'node:crypto'

/** 三值判定与议会裁决同构：**不存在「差不多通过」**这种中间态。 */
export type VerifyVerdict = 'verified' | 'falsified' | 'inconclusive'

export interface VerifyOutput {
  reply: string
  logFile: string
  /** 验证者会话 id（`verify-<uuid>`）——由装配方按入参的 verifierId 建会话，回传便于落痕对齐。 */
  verifierId?: string
  /** 验证者实际跑了几轮（成本可见性：spec/a2-plan-goal.md A2b-6）。 */
  turns?: number
  /** 验证者这一跑的 token 账（同 `message/assistant.usage` 命名）。 */
  usage?: LlmUsage
  /** 非正常结束的原因（预算耗尽 / 熔断）；**缺失 = 跑完**。 */
  stopReason?: string
  /** 非正常结束的人类可读说明（含放宽旋钮名）——由装配方给（它知道预算档位）。 */
  stopNote?: string
}

export interface VerifyWorkDeps {
  /**
   * 跑一次独立验证会话（装配方注入——本模块不 import runner，避免循环依赖）。
   * 装配方须：独立 session/log、只读+shell 工具面、不继承团队/子代理能力。
   * `verifierId` 由本模块生成并传下来：验证者身份先于会话存在，start/verdict 两个事件才对得上。
   */
  runVerifier: (input: { claim: string; artifacts?: readonly string[]; verifierId: string }) => Promise<VerifyOutput>
  /**
   * 向主会话落事件（装配方注入；**须与 subagent/workflow 共用同一个 annotator**——
   * `makeAnnotator` 的 seq 串行链是一份，自建第二条链会撞 seq，见 runner.ts:278 的真实事故）。
   */
  annotate?: (event: EventBody) => Promise<void>
  /**
   * 解析验证主体（显式 artifacts ∪ 会话中最后改动的非文档文件）并给出**内容指纹**。
   * 装配方注入（只有它拿得到会话事件与文件系统）。`hash === undefined` = 拿不到指纹 →
   * 只做「在跑去重」，**不做复用**（没有指纹就没有「主体未变」的依据）。
   */
  subjectOf?: (artifacts: readonly string[]) => Promise<VerifySubject>
}

/** 验证主体：要验证的产物 + 内容指纹（指纹是「结论还能不能复用」的唯一依据）。 */
export interface VerifySubject {
  artifacts: string[]
  hash?: string
}

/**
 * 验证者系统提示（JSON 无关的纯文本主张 → 对抗性复检要求）。
 *
 * **第 3 条是 2026-11-11 补的**，起因是 benchmark `organization-json-generator`：执行者把
 * `projects.csv` 的 `member_ids`（`D001-E002;D001-E003`）转成**姓名**数组，还自写了
 * `test_project_members_are_resolved_employee_names` 为这个选择背书；验证者只按 claim 验了
 * 「schema 有效 + 统计值对 + 可确定重生成」，判 `verified`，而外部判据要求成员是**员工 id**。
 * 结论：**claim 由执行者自己写，它漏掉的性质（id/单位/精度/顺序被改写）必须由验证者主动查**。
 */
export function buildVerifierPrompt(input: {
  claim: string
  artifacts?: readonly string[]
  /** 预算提示（轮数/时长）——**指引层**：告诉它有多少轮，它才知道该抽样还是该逐条过。 */
  budget?: { maxTurns?: number; maxDurationMs?: number }
}): string {
  const artifacts = input.artifacts !== undefined && input.artifacts.length > 0
    ? input.artifacts.map((a) => `- ${a}`).join('\n')
    : '（未指定——自行定位与该主张相关的文件）'
  const budgetBits: string[] = []
  if (input.budget?.maxTurns !== undefined) budgetBits.push(`${input.budget.maxTurns} 轮`)
  if (input.budget?.maxDurationMs !== undefined) budgetBits.push(`${Math.round(input.budget.maxDurationMs / 60_000)} 分钟`)
  const budgetLine = budgetBits.length > 0
    ? `\n【你的预算】${budgetBits.join(' / ')}——**优先自写脚本一次覆盖全部**（把要核的摘录/引用/几何批量核算），
   不要逐条人工读；抽检要挑最可能出错的地方。预算耗尽会被截断，**截断的验证不算通过**（判 inconclusive），
   所以宁可缩小范围给出可靠结论，也不要什么都想核而最后没跑完。\n`
    : ''
  return `你是**独立验证者**，不是执行者、也不是助手。有人声称完成了下面这件事，你的任务是**证伪它**。

【待验证主张】
${input.claim}

【要检查的产物】
${artifacts}
${budgetLine}
【要求】
1. **不要相信上面的说法**。自己读文件、自己跑项目的真实测试或构建（bash 可用；一律用相对路径）。不要只复述代码，要看它是否真的满足主张。
2. 优先尝试**证明它是错的**：边界输入、未被覆盖的分支、只改了表面、测试被放宽/跳过、断言不检验实现质量。
3. **主张之外也要看**：把输入与产出逐字段对一遍——哪个输入字段生成了哪个输出字段，值/单位/精度/顺序
   有没有被改变。未经任务要求的映射、格式化、四舍五入都算缺陷，**即使主张里没提**
   （主张由执行者自己写，它漏掉的性质正是最该查的地方）。
4. 最后**必须**用下面的严格格式收尾（机器要解析末行）：
   VERDICT: verified | falsified | inconclusive
   证据：<你实际运行的命令 + 关键输出；没跑就说明为什么没跑>
   说明：<3 行以内>
5. 拿不到证据（缺依赖、缺 key、无法运行）→ 写 VERDICT: inconclusive 并写明**具体原因**。
   **不得**在没有证据时写 verified。`
}

/**
 * 严格解析验证者输出：**只认 VERDICT 行**，认不出即 inconclusive。
 * 取**最后一条**匹配（验证者可能在正文里复述格式）。
 */
export function parseVerdict(text: string): { verdict: VerifyVerdict; evidence: string } {
  const re = /^[ \t>*-]*VERDICT[ \t]*[:：][ \t]*(verified|falsified|inconclusive)\b/gim
  let match: RegExpExecArray | null = null
  let last: RegExpExecArray | null = null
  while ((match = re.exec(text)) !== null) last = match
  if (last === null) {
    const tail = text.trim().slice(-500)
    return { verdict: 'inconclusive', evidence: `（验证者未给出可解析的 VERDICT 行）${tail ? `\n${tail}` : ''}` }
  }
  const evidence = text
    .slice(last.index + last[0].length)
    .replace(/^[ \t]*\n?/, '')
    .trim()
  return {
    verdict: last[1]!.toLowerCase() as VerifyVerdict,
    evidence: evidence.length > 2000 ? `${evidence.slice(0, 2000)}…` : evidence,
  }
}

/** 供人类/模型读的结果文本；首行是判定行（完成门读**事件**，不读这段文本——见 spec A2b-6）。 */
export function renderVerifyOutput(
  verdict: VerifyVerdict,
  evidence: string,
  logFile: string,
  cost?: { turns?: number; usage?: LlmUsage; stopReason?: string },
): string {
  const label = verdict === 'verified' ? '通过' : verdict === 'falsified' ? '**被证伪**' : '无法判定'
  const bits: string[] = []
  if (cost?.turns !== undefined) bits.push(`${cost.turns} 轮`)
  if (cost?.usage) {
    bits.push(`prompt ${Math.round(cost.usage.promptTokens / 1000)}k / completion ${Math.round(cost.usage.completionTokens / 1000)}k tokens`)
  }
  if (cost?.stopReason !== undefined) bits.push(`停止原因 ${cost.stopReason}`)
  return [
    `独立验证结果：${verdict}（${label}）`,
    '证据：',
    evidence || '（验证者未提供证据）',
    '',
    `（验证者独立会话：${logFile}${bits.length > 0 ? `；${bits.join(' · ')}` : ''}）`,
  ].join('\n')
}

export function createVerifyWorkTool(deps: VerifyWorkDeps): Tool {
  // 会话内去重/复用状态：工具实例由 runner **每次 run 创建一个**，作用域正好是一次 run。
  const inFlight = new Map<string, Promise<{ kind: 'success'; output: string }>>()
  const verified = new Map<string, { verdict: VerifyVerdict; logFile: string; verifierId: string }>()
  return {
    name: VERIFY_WORK,
    // 现象上它「只是问一个代理」，但验证者会跑命令（测试/构建）——按仓库规矩（readOnly 必须如实声明
    // 副作用）标 false：plan 模式与 read-only profile 下被拒是正确行为（那时不该执行验证）。
    readOnly: false,
    capability: 'verify',
    description:
      '对**关键交付主张**起独立验证者做对抗性复检（独立会话 + 只读/shell 工具面，任务是证伪而不是附和）。'
      + '适用：改动涉及外部行为、或你只是推断「应该没问题」、或你的验证只到模式匹配层面。'
      + '传 claim（要验证的具体主张）与 artifacts（要检查的文件/路径，可选）。'
      + '判定三值 verified / falsified / inconclusive——falsified 时必须先修复或改判 blocked，不要直接收尾。',
    parameters: {
      type: 'object',
      properties: {
        claim: { type: 'string', description: '要验证的具体主张（一句话，越具体越好）' },
        artifacts: {
          type: 'array',
          items: { type: 'string' },
          description: '要检查的文件/路径（可选；不传由验证者自行定位）',
        },
      },
      required: ['claim'],
    },
    async run(input) {
      const claim = typeof input.claim === 'string' ? input.claim.trim() : ''
      if (!claim) return { kind: 'error', message: `${VERIFY_WORK}: claim 必填（要验证的具体主张）` }
      if (claim.length > 2000) return { kind: 'error', message: `${VERIFY_WORK}: claim 过长（${claim.length} > 2000）` }
      const raw = input.artifacts
      const artifacts = Array.isArray(raw)
        ? raw.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
        : []

      // 去重 / 复用（A2b-6）：键 = 主张 + 主体**内容指纹**。同键 ⇒ 同一件事被问了两次。
      const subject: VerifySubject = deps.subjectOf ? await deps.subjectOf(artifacts) : { artifacts }
      const key = subject.hash !== undefined ? `${claim}\u0000${subject.hash}` : undefined

      const running = key !== undefined ? inFlight.get(key) : undefined
      if (running !== undefined) return await running // 在跑去重：同批两个相同调用只真跑一次

      const cached = key !== undefined ? verified.get(key) : undefined
      if (cached !== undefined) {
        // 复用（只对 verified）：主体**内容未变** ⇒ 旧结论仍成立。仍落一条 `reused: true` 的事件——
        // 否则「改动写回了同样的内容」时完成门看不到新结论（旧事件 seq 早于那次改动）而活锁。
        await deps.annotate?.({
          type: 'verify/verdict',
          verifierId: cached.verifierId,
          claim,
          verdict: cached.verdict,
          artifacts: subject.artifacts,
          subjectHash: subject.hash,
          reused: true,
          logFile: cached.logFile,
        })
        return {
          kind: 'success',
          output: renderVerifyOutput(
            cached.verdict,
            `（复用本次会话的既有结论：同一主张 + 主体指纹 ${subject.hash} 未变，**未重跑**验证者）`,
            cached.logFile,
          ),
        }
      }

      // 身份先于会话：start 与 verdict 两个事件共用它，重放时能对上「哪一次运行的结论」（A2b-6）。
      const verifierId = `verify-${randomUUID()}`
      const execution = (async (): Promise<{ kind: 'success'; output: string }> => {
        await deps.annotate?.({ type: 'subagent/start', subagentId: verifierId, task: claim })
        let out: VerifyOutput
        try {
          out = await deps.runVerifier({ claim, ...(artifacts.length > 0 ? { artifacts } : {}), verifierId })
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          // 验证者没跑完 = **没有结论**：落 report（让失败在日志里可见），不落 verdict（不伪造结论）。
          await deps.annotate?.({
            type: 'subagent/report', subagentId: verifierId, result: `__verifier_error__: ${msg}`,
            status: 'failed', failureKind: 'subagent-error',
          })
          throw new Error(msg) // 由下面统一转成工具 error 结果（保持「失败不崩 run」的既有语义）
        }
        const parsed = parseVerdict(out.reply)
        // **被截断的验证不算通过**（A2b-6）：没跑完就没有资格说 verified——即使它在被截断前已经打过 VERDICT。
        const truncated = out.stopReason !== undefined
        const verdict: VerifyVerdict = truncated ? 'inconclusive' : parsed.verdict
        const evidence = truncated
          ? [
            out.stopNote ?? `验证者未跑完（${out.stopReason}）——没跑完的验证不当作通过。`,
            parsed.verdict === 'inconclusive' ? '' : `（它被截断前写的是 ${parsed.verdict}：不作为依据）`,
            parsed.evidence,
          ].filter((s) => s !== '').join('\n')
          : parsed.evidence
        await deps.annotate?.({
          type: 'verify/verdict',
          verifierId: out.verifierId ?? verifierId,
          claim,
          verdict,
          artifacts: subject.artifacts,
          ...(subject.hash !== undefined ? { subjectHash: subject.hash } : {}),
          ...(out.turns !== undefined ? { turns: out.turns } : {}),
          ...(out.usage !== undefined ? { usage: out.usage } : {}),
          ...(out.stopReason !== undefined ? { stopReason: out.stopReason } : {}),
          logFile: out.logFile,
        })
        // 只缓存 verified（A2b-6）：falsified 会被「改完再来」改变；inconclusive 往往意味着环境缺东西，
        // 缓存它会让环境修好后仍拿旧结论。
        if (verdict === 'verified' && key !== undefined) {
          verified.set(key, { verdict, logFile: out.logFile, verifierId: out.verifierId ?? verifierId })
        }
        return {
          kind: 'success',
          output: renderVerifyOutput(verdict, evidence, out.logFile, {
            ...(out.turns !== undefined ? { turns: out.turns } : {}),
            ...(out.usage !== undefined ? { usage: out.usage } : {}),
            ...(out.stopReason !== undefined ? { stopReason: out.stopReason } : {}),
          }),
        }
      })()
      if (key !== undefined) {
        inFlight.set(key, execution)
        void execution.finally(() => inFlight.delete(key))
      }
      try {
        return await execution
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return { kind: 'error', message: `${VERIFY_WORK}: 验证者启动/执行失败：${msg}` }
      }
    },
  }
}
