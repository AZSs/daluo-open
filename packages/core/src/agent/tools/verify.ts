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
import { VERIFY_WORK } from './names.ts'

/** 三值判定与议会裁决同构：**不存在「差不多通过」**这种中间态。 */
export type VerifyVerdict = 'verified' | 'falsified' | 'inconclusive'

export interface VerifyOutput {
  reply: string
  logFile: string
}

export interface VerifyWorkDeps {
  /**
   * 跑一次独立验证会话（装配方注入——本模块不 import runner，避免循环依赖）。
   * 装配方须：独立 session/log、只读+shell 工具面、不继承团队/子代理能力。
   */
  runVerifier: (input: { claim: string; artifacts?: readonly string[] }) => Promise<VerifyOutput>
}

/** 验证者系统提示（JSON 无关的纯文本主张 → 对抗性复检要求）。 */
export function buildVerifierPrompt(input: { claim: string; artifacts?: readonly string[] }): string {
  const artifacts = input.artifacts !== undefined && input.artifacts.length > 0
    ? input.artifacts.map((a) => `- ${a}`).join('\n')
    : '（未指定——自行定位与该主张相关的文件）'
  return `你是**独立验证者**，不是执行者、也不是助手。有人声称完成了下面这件事，你的任务是**证伪它**。

【待验证主张】
${input.claim}

【要检查的产物】
${artifacts}

【要求】
1. **不要相信上面的说法**。自己读文件、自己跑项目的真实测试或构建（bash 可用；一律用相对路径）。不要只复述代码，要看它是否真的满足主张。
2. 优先尝试**证明它是错的**：边界输入、未被覆盖的分支、只改了表面、测试被放宽/跳过、断言不检验实现质量。
3. 最后**必须**用下面的严格格式收尾（机器要解析首行）：
   VERDICT: verified | falsified | inconclusive
   证据：<你实际运行的命令 + 关键输出；没跑就说明为什么没跑>
   说明：<3 行以内>
4. 拿不到证据（缺依赖、缺 key、无法运行）→ 写 VERDICT: inconclusive 并写明**具体原因**。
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

/** 供人类/模型读的结果文本；首行是**机器可解析**的判定行（完成契约据此判「独立核验过」）。 */
export function renderVerifyOutput(verdict: VerifyVerdict, evidence: string, logFile: string): string {
  const label = verdict === 'verified' ? '通过' : verdict === 'falsified' ? '**被证伪**' : '无法判定'
  return [
    `独立验证结果：${verdict}（${label}）`,
    '证据：',
    evidence || '（验证者未提供证据）',
    '',
    `（验证者独立会话：${logFile}）`,
  ].join('\n')
}

export function createVerifyWorkTool(deps: VerifyWorkDeps): Tool {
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
      let out: VerifyOutput
      try {
        out = await deps.runVerifier({ claim, ...(artifacts.length > 0 ? { artifacts } : {}) })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return { kind: 'error', message: `${VERIFY_WORK}: 验证者启动/执行失败：${msg}` }
      }
      const { verdict, evidence } = parseVerdict(out.reply)
      return { kind: 'success', output: renderVerifyOutput(verdict, evidence, out.logFile) }
    },
  }
}
