import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import { POLICY_DENY_PREFIX } from '../../../src/agent/denial.ts'
import {
  actionsPerformed,
  activeGoal,
  claimsUnverified,
  createCompletionGuardStep,
  describeUnconfirmed,
  goalUnconfirmed,
  inspectCompletion,
  independentVerificationPassed,
  inspectVerification,
  isVerificationCommand,
  ranVerificationCommand,
  unverifiableDeclarations,
  DEFAULT_COMPLETION_NUDGES,
  DEFAULT_VERIFY_PATTERNS,
  type VerificationTools, nudgeText } from '../../../src/session/scheduler/steps/completion-guard.ts'
import type { Goal, SessionEvent } from '../../../src/session/event/schema.ts'

/**
 * 完成契约（spec/a2-plan-goal.md A2b）：①有活跃目标 → 必须显式表态；②改过代码 → 必须有
 * **成功通过**的可执行验证。两条都在文本出口前判定，提醒有界，超限**如实结束**（不谎报完成）。
 */

const TS = '2026-09-13T00:00:00.000Z'
const TOOLS: VerificationTools = { mutationTools: ['write_file', 'edit', 'multiedit'], writeTools: ['write_file'], bashTool: 'bash' }

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-completion-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 顺序 append 的事件助手（seq 自动续）。 */
function appenderFor(log: EventLog) {
  let seq = 0
  const push = async (event: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: 's1', seq, ts: TS, ...event } as SessionEvent)
  }
  return {
    sessionCreated: () => push({ type: 'session/created' }),
    user: (content: string) => push({ type: 'message/user', content }),
    goal: (status: Goal['status'], objective = '修 bug') => push({ type: 'goal/set', goalId: 'g1', objective, status }),
    planMode: (active: boolean) => push({ type: 'plan/mode', active }),
    text: (content: string) =>
      push({ type: 'message/assistant', content: [{ type: 'text', text: content }] }),
    toolCall: (toolCallId: string, toolName: string, input: unknown) =>
      push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId, toolName, input }] }),
    toolResult: (toolCallId: string, output: unknown, exitSemantics?: { code: number; label: string }, extra: Record<string, unknown> = {}) =>
      push({ type: 'tool/result', toolCallId, output, ...(exitSemantics === undefined ? {} : { exitSemantics }), ...extra }),
    /** 一次成功/失败的文件改动 + 其结果。 */
    mutation: async (id: string, toolName: string, input: unknown, failed = false) => {
      await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, input }] })
      await push({ type: 'tool/result', toolCallId: id, output: failed ? { error: 'boom' } : '已写入' })
    },
    /** 一次独立验证结论（结构化事件，spec/a2-plan-goal.md A2b-6）。 */
    verifyVerdict: (verdict: 'verified' | 'falsified' | 'inconclusive', extra: Record<string, unknown> = {}) =>
      push({
        type: 'verify/verdict',
        verifierId: 'verify-0000',
        claim: 'x',
        verdict,
        artifacts: ['/p/src/a.ts'],
        logFile: '/tmp/verify-0000.jsonl',
        ...extra,
      }),
    /** 一次 bash 执行 + 其结果（failed=true 模拟非零退出 → dispatch 转 error）。 */
    bash: async (id: string, command: string, failed = false, background = false) => {
      await push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'bash', input: { command, ...(background ? { run_in_background: true } : {}) } }] })
      await push({ type: 'tool/result', toolCallId: id, output: failed ? { error: 'exit code: 1' } : '3 passed 0 failed' })
    },
  }
}

async function makeLog(): Promise<{ log: EventLog; a: ReturnType<typeof appenderFor> }> {
  const log = await EventLog.create(await tempFile())
  const a = appenderFor(log)
  await a.sessionCreated()
  return { log, a }
}

/** 纠正消息（[system 纠正] 前缀）条数与文本。 */
function corrections(log: EventLog): string[] {
  return log.snapshot().flatMap((e) => (e.type === 'message/user' && e.content.startsWith('[system 纠正]') ? [e.content] : []))
}

describe('goalUnconfirmed / activeGoal（目标契约判据）', () => {
  it('无目标 → 不构成未确认（问答/闲聊不设契约）', () => {
    expect(goalUnconfirmed(undefined, false)).toBe(false)
    expect(activeGoal(undefined)).toBeUndefined()
  })

  it('active → 未确认；completed/blocked 视为已显式表态', () => {
    const active: Goal = { goalId: 'g1', objective: '修 bug', status: 'active' }
    expect(goalUnconfirmed(active, false)).toBe(true)
    expect(activeGoal(active)).toBe(active)
    expect(goalUnconfirmed({ ...active, status: 'completed' }, false)).toBe(false)
    expect(goalUnconfirmed({ ...active, status: 'blocked' }, false)).toBe(false)
  })

  it('计划模式中不算未确认（计划中本就还没进入执行）', () => {
    expect(goalUnconfirmed({ goalId: 'g1', objective: '修 bug', status: 'active' }, true)).toBe(false)
  })
})

describe('isVerificationCommand（验证命令识别：词边界，不解析语义）', () => {
  it('常见验证命令命中', () => {
    for (const cmd of ['npm test', 'npx vitest run', 'node test.mjs', 'npm run check', 'tsc --noEmit', 'npm run build', 'pytest -q', 'cargo test', 'make verify']) {
      expect(isVerificationCommand(cmd), cmd).toBe(true)
    }
  })

  /**
   * `node --test` 是 Node 自带的测试运行器（18+），**纯 `node:test` 项目唯一能跑的验证方式**
   * （`package.json` 可以完全没有 `scripts`）。缺口由评测 `eval/suites/real/01` 跑出来：
   * 模型改对了代码、三条 `node --test` 全过，完成门却判 `verification-missing` —— 因为其余
   * 模式的词边界都要求 `test` 前面是空白/`;`/`&`/`|`/`(`，而 `--test` 里它前面是 `-`。
   */
  it('★ `node --test` 命中（Node 内置测试运行器；此前漏了 ⇒ 完成门永远判 verification-missing）', () => {
    for (const cmd of [
      'node --test',
      'node --test sum.test.js',
      'cd /tmp/x && node --test; echo "EXIT_CODE=$?"',
      'node --test-only',
      'node --test-concurrency=1 --test',
      'node --experimental-strip-types --test',
    ]) {
      expect(isVerificationCommand(cmd), cmd).toBe(true)
    }
  })

  it('★ 但 `node` 带别的参数不算（`--test` 是判据，不是文件名里有 test）', () => {
    for (const cmd of ['node -e "console.log(1)"', 'node scripts/mytest.js', 'node app.js', 'node --version']) {
      expect(isVerificationCommand(cmd), cmd).toBe(false)
    }
  })

  it('非验证命令不命中（含易混的 checkout / 字符串里的词）', () => {
    for (const cmd of ['git checkout main', 'git status', 'ls -la', 'echo "hello tests"', 'cat src/a.ts']) {
      expect(isVerificationCommand(cmd), cmd).toBe(false)
    }
  })

  it('模式可覆盖（项目自有验证命令）', () => {
    expect(isVerificationCommand('cargo xtask verify-all')).toBe(false)
    expect(isVerificationCommand('cargo xtask verify-all', [/xtask/])).toBe(true)
  })

  it('默认模式表非空（导出即可审计）', () => {
    expect(DEFAULT_VERIFY_PATTERNS.length).toBeGreaterThan(0)
  })
})

describe('inspectVerification（本轮证据核验）', () => {
  it('无改动 → 不要求验证', async () => {
    const { log, a } = await makeLog()
    await a.bash('c1', 'npm test')
    expect(inspectVerification(log.snapshot(), TOOLS)).toEqual({
      mutated: false, verifierNeeded: false, blocked: false,
      smallChange: false, 改动文件数: 0, 改动行数: 0,
    })
  })

  it('★ 改动后成功跑验证 → verifiedBy 记命令', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts', old_string: 'x', new_string: 'y' })
    await a.bash('c2', 'npx vitest run')
    expect(inspectVerification(log.snapshot(), TOOLS)).toMatchObject({ mutated: true, verifiedBy: 'npx vitest run' })
  })

  it('★ 失败的验证不算数（非零退出 → error result）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test', true)
    expect(inspectVerification(log.snapshot(), TOOLS)).toMatchObject({ mutated: true })
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('★ 改动发生在验证之后 → 旧验证失效（必须覆盖最新状态）', async () => {
    const { log, a } = await makeLog()
    await a.bash('c1', 'npm test')
    await a.mutation('c2', 'write_file', { path: '/p/src/a.ts', content: 'x' })
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('非验证命令（git status）不满足核验', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'git status')
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('后台 bash 不算验证（立即返回，没有结果）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test', false, true)
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('失败的改动不算数（error result）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' }, true)
    expect(inspectVerification(log.snapshot(), TOOLS).mutated).toBe(false)
  })

  it('纯文档改动 → 不要求可执行验证（缺口的对象是代码改动）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'write_file', { path: '/p/README.md', content: '# hi' })
    await a.mutation('c2', 'edit', { path: '/p/spec/a2.md' })
    expect(inspectVerification(log.snapshot(), TOOLS).mutated).toBe(false)
  })

  it('★ 写 `.txt` 不上**命令**这条腿：扩展名分不出「交付的数据产物」与「散文」', async () => {
    // 两面证据：
    // ① 缺口（.scratch/bench-tb，heterogeneous-dates）：11.428571 被写成 `11.43` 落进 avg_temp.txt，
    //    `.txt` 整体在豁免里 ⇒ 完成门一声不响、verify_work 一次没调；
    // ② 反证（本仓 eval/suites/core/01-read-write，提示「把 a.txt 改成 v2」）：把 `.txt` 移出豁免后
    //    那条用例当场红 —— 完成门要求再来一轮验证，而脚本里没有第四条命令（`脚本用完`）。
    // ⇒ 靠扩展名要一条可执行验证只会误伤散文；数据产物的核验挂到验证者那条腿上（下一条）。
    const { log, a } = await makeLog()
    await a.mutation('c1', 'write_file', { path: '/app/avg_temp.txt', content: '11.43' })
    expect(inspectVerification(log.snapshot(), TOOLS).mutated).toBe(false)
  })

  it('★ 写出来的 `.txt` 要过**独立验证者**（数据产物的值对不对，命令形态帮不上忙）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'write_file', { path: '/app/avg_temp.txt', content: '11.43' })
    const INDEP: VerificationTools = { ...TOOLS, verifyTool: 'verify_work', requireIndependent: true }
    const v = inspectVerification(log.snapshot(), INDEP)
    expect(v.mutated).toBe(false) // 命令那条腿不要求
    expect(v.verifierNeeded).toBe(true) // 验证者这条腿要求
    expect(independentVerificationPassed(log.snapshot(), INDEP)).toBe(false)
    // 验证者在改动之后给出 verified（结构化事件）才算过
    await a.verifyVerdict('verified')
    expect(independentVerificationPassed(log.snapshot(), INDEP)).toBe(true)
    // 对照：散文文档两条腿都不上（`.md`）
    const doc = await makeLog()
    await doc.a.mutation('c1', 'write_file', { path: '/app/NOTES.md', content: '# 笔记' })
    expect(inspectVerification(doc.log.snapshot(), TOOLS).verifierNeeded).toBe(false)
  })

  it('★ `.txt` 的验证者分界：**编辑**既有 `.txt` 仍按散文（否则「改一下措辞」也要起验证者）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/README.txt' })
    expect(inspectVerification(log.snapshot(), TOOLS).verifierNeeded).toBe(false)
    const 多 = await makeLog()
    await 多.a.mutation('c1', 'multiedit', { edits: [{ path: '/p/notes.txt' }] })
    expect(inspectVerification(多.log.snapshot(), TOOLS).verifierNeeded).toBe(false)
    // 但**没注入 `writeTools`** 时按最严：`.txt` 一律算产出（宁可多验一次，也别让产物免检）
    const 最严 = await makeLog()
    await 最严.a.mutation('c1', 'edit', { path: '/p/a.txt' })
    expect(inspectVerification(最严.log.snapshot(), { mutationTools: ['write_file', 'edit', 'multiedit'], bashTool: 'bash' }).verifierNeeded).toBe(true)
  })

  it('multiedit 按 edits[].path 逐条判定（任一非文档即需验证）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'multiedit', { edits: [{ path: '/p/README.md' }, { path: '/p/src/b.ts' }] })
    expect(inspectVerification(log.snapshot(), TOOLS).mutated).toBe(true)
  })

  it('本轮显式 blocked → 显式承认没干完（不再要求验证）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.goal('blocked')
    const v = inspectVerification(log.snapshot(), TOOLS)
    expect(v).toMatchObject({ mutated: true, blocked: true })
    expect(inspectCompletion({ events: log.snapshot(), goal: log.state.goal, planMode: false, verification: TOOLS }))
      .toEqual({ denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: false, verificationMissing: false, falseGreenVerification: 0, pipedVerification: 0, unverifiedClaimed: false, independentMissing: false, 改动规模: { files: 1, lines: 0, small: false } })
  })
})

/**
 * 显式标记（bash 的 `verify: true`）——**v3，2026-11-11**。
 *
 * 事实来源：benchmark `csv-to-parquet`（取证 `.scratch/bench-tb`）。那条任务所在的容器里没有
 * 测试框架，模型的验证全写成 `node -e '…'` / `node /app/.verify/verify.mjs`；产物是对的
 * （容器内测试两个断言全过）、独立验证者判 `verified`，完成门却因「没有成功通过的验证命令」
 * 提醒两次后按 error 收尾（`exit 1` / `verification-missing`）。标记这条路**只放宽「怎么认」**，
 * 不放宽「是否真跑通」：失败、后台、假绿一律不算。
 */
describe('★ 显式标记 verify: true（无测试框架任务的验证证据）', () => {
  it('★ 标记 `node -e` 成功 ⇒ 算验证证据（此前只能干等一个命中模式的命令）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'write_file', { path: '/app/data.parquet', content: 'PAR1' })
    await a.toolCall('c2', 'bash', { command: "node -e 'console.log(1)'", verify: true })
    await a.toolResult('c2', 'ok')
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBe("node -e 'console.log(1)'")
  })

  it('对照：不标记的同一条命令仍不算（只放宽被显式声明的那一次）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'write_file', { path: '/app/data.parquet', content: 'PAR1' })
    await a.toolCall('c2', 'bash', { command: "node -e 'console.log(1)'" })
    await a.toolResult('c2', 'ok')
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('标了但失败 ⇒ 不算；标了但跑在后台 ⇒ 不算', async () => {
    const 失败 = await makeLog()
    await 失败.a.mutation('c1', 'edit', { path: '/app/x.ts' })
    await 失败.a.toolCall('c2', 'bash', { command: 'node check.mjs', verify: true })
    await 失败.a.toolResult('c2', { error: 'exit code: 1' })
    expect(inspectVerification(失败.log.snapshot(), TOOLS).verifiedBy).toBeUndefined()

    const 后台 = await makeLog()
    await 后台.a.mutation('c1', 'edit', { path: '/app/x.ts' })
    await 后台.a.toolCall('c2', 'bash', { command: 'node check.mjs', verify: true, run_in_background: true })
    await 后台.a.toolResult('c2', '已启动后台任务 bash:1')
    expect(inspectVerification(后台.log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
  })

  it('标了却被判定假绿（exit 0 但自称零用例）⇒ 不算通过，且如实计入假绿条数', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/app/x.ts' })
    await a.toolCall('c2', 'bash', { command: 'node check.mjs', verify: true })
    // 假绿由 bash 在源头算好挂事件级字段（schema: falseGreen）
    await a.toolResult('c2', 'no tests found', undefined, { falseGreen: { declaration: 'no tests found', sample: 'no tests found' } })
    const v = inspectVerification(log.snapshot(), TOOLS)
    expect(v.verifiedBy).toBeUndefined()
    expect(v.falseGreenRuns).toBe(1)
  })
})

describe('inspectCompletion（两条契约合成）', () => {
  it('未注入 verification → 只判目标契约（既有行为不变）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    // **未注入 verification ⇒ 不核验证据、也不该有 `改动规模`**（那是核验结果的读数）
    expect(inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false }))
      .toEqual({ denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: false, verificationMissing: false, falseGreenVerification: 0, pipedVerification: 0, unverifiedClaimed: false, independentMissing: false })
  })

  it('两条都不满足 → 同时报（改过文件 + 目标活跃）——**目标模式开着**才有 goalActive', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    expect(inspectCompletion({ events: log.snapshot(), goal: log.state.goal, planMode: false, goalMode: true, verification: TOOLS }))
      .toEqual({ denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: true, verificationMissing: true, falseGreenVerification: 0, pipedVerification: 0, unverifiedClaimed: false, independentMissing: false, 改动规模: { files: 1, lines: 0, small: false } })
    // **对照**：不传 goalMode（缺省关）⇒ 同一份日志里 goalActive 为 false（关掉就是不催表态）
    expect(inspectCompletion({ events: log.snapshot(), goal: log.state.goal, planMode: false, verification: TOOLS }).goalActive).toBe(false)
  })
})

describe('completion-guard step', () => {
  it('无目标无改动 → end（no-goal），不产生纠正消息', async () => {
    const { log } = await makeLog()
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('目标 completed/blocked → end（confirmed-*），不提醒', async () => {
    for (const status of ['completed', 'blocked'] as const) {
      const { log, a } = await makeLog()
      await a.goal(status)
      expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: `confirmed-${status}` })
      expect(corrections(log)).toHaveLength(0)
    }
  })

  it('计划模式 + 活跃目标（无改动）→ end，不提醒', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.planMode(true)
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'confirmed-planning' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('★ 活跃目标 → 回归 request + 纠正消息（点名目标与两种显式表态）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active', '实现 divide')
    const step = createCompletionGuardStep({ goalMode: true }) // 目标模式**用户显式开启**（缺省关）
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'goal-incomplete-nudged-1' })
    const msg = corrections(log)[0]!
    expect(msg).toContain('实现 divide')
    expect(msg).toContain('status=completed')
    expect(msg).toContain('status=blocked')
  })

  it('★ 改过代码未验证（无目标）→ 回归 request + 纠正消息要求跑验证', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const step = createCompletionGuardStep({ verification: TOOLS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'verification-missing-nudged-1' })
    expect(corrections(log)[0]).toContain('验证')
  })

  it('★ 改过代码且验证通过 → 放行（无目标 → no-goal）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test')
    expect(await createCompletionGuardStep({ verification: TOOLS }).run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('两条都不满足 → 合并提醒（目标 + 验证）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const step = createCompletionGuardStep({ verification: TOOLS, goalMode: true })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'verification-missing-nudged-1' })
    const msg = corrections(log)[0]!
    expect(msg).toContain('status=completed')
    expect(msg).toContain('验证')
  })

  it('★ 提醒有上限：超限如实 end（不无限回环），且不再追加提醒', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const step = createCompletionGuardStep({ verification: TOOLS })
    for (let i = 1; i <= DEFAULT_COMPLETION_NUDGES; i++) {
      expect(await step.run({}, log)).toMatchObject({ next: 'request', reason: `verification-missing-nudged-${i}` })
    }
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'verification-abandoned' })
    expect(corrections(log)).toHaveLength(DEFAULT_COMPLETION_NUDGES)
  })

  it('★ fromSeq：run 边界之前的改动不算到本轮（历史账不重算）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' }) // 上一轮
    const fromSeq = log.snapshot().length // 本轮开始
    await a.toolCall('c2', 'read_file', { path: '/p/src/a.ts' })
    expect(await createCompletionGuardStep({ verification: TOOLS, fromSeq }).run({}, log))
      .toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('maxNudges=0 → 一次都不提醒（直接如实收尾）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    const step = createCompletionGuardStep({ maxNudges: 0, goalMode: true })
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'incomplete-abandoned' })
    expect(corrections(log)).toHaveLength(0)
  })

  it('next 可配（默认 request）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active')
    expect(await createCompletionGuardStep({ next: 'custom', goalMode: true }).run({}, log)).toMatchObject({ next: 'custom' })
  })
})

describe('目标模式（**用户显式开启**，缺省关）：只在有活跃目标时要求表态', () => {
  const ACTIONS = ['edit', 'write_file', 'multiedit', 'bash', 'spawn_teammate']

  it('actionsPerformed：按动作判定（非只读工具调用即算「动过手」）', async () => {
    const { log, a } = await makeLog()
    await a.toolCall('c1', 'edit', { path: '/p/src/a.ts' })
    expect(actionsPerformed(log.snapshot(), ACTIONS)).toBe(true)
  })

  it('只读动作不算（read_file/grep 不触发声明要求）', async () => {
    const { log, a } = await makeLog()
    await a.toolCall('c1', 'read_file', { path: '/p/src/a.ts' })
    expect(actionsPerformed(log.snapshot(), ACTIONS)).toBe(false)
  })

  it('★ 动过手但没声明完成（且无目标）→ **放行、不代建**（缺省关；这正是用户要的行为）', async () => {
    // 2026-09-16 改判：以前这里会 harness 代建目标 + 发纠正。三家上游实读都没有这种"动手即契约"
    // （codex：create_goal only when explicitly requested / do not infer goals from ordinary tasks），
    // 所以现在缺省放行。**注意**：这一条与"改过文件要验证"是两回事，后者仍然拦（见上面那组用例）。
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    const step = createCompletionGuardStep({ actionTools: ACTIONS })
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
    expect(log.state.goal, '不再代建目标').toBeUndefined()
    expect(corrections(log)).toHaveLength(0)
  })

  it('★ 目标模式关时，**日志里已有活跃目标也不催表态**（关掉就是关掉）', async () => {
    const { log, a } = await makeLog()
    await a.goal('active', '以前开目标模式时建的')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    expect(await createCompletionGuardStep({ actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'confirmed-active' })
  })

  it('★ 目标模式开但**模型没建目标**：也不代建（目标由模型/用户决定，不由 harness 推）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    expect(await createCompletionGuardStep({ actionTools: ACTIONS, goalMode: true }).run({}, log))
      .toEqual({ next: 'end', reason: 'no-goal' })
    expect(log.state.goal).toBeUndefined()
  })

  it('★ 本轮显式声明完成 → 放行（不再要求）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    await a.goal('completed')
    expect(await createCompletionGuardStep({ actionTools: ACTIONS, goalMode: true }).run({}, log))
      .toEqual({ next: 'end', reason: 'confirmed-completed' })
  })

  it('★ 本轮声明受阻（blocked）也算表态 → 放行（显式承认没干完，不谎报）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    await a.goal('blocked')
    expect(await createCompletionGuardStep({ actionTools: ACTIONS, goalMode: true }).run({}, log))
      .toEqual({ next: 'end', reason: 'confirmed-blocked' })
  })

  it('只读轮次不要求声明（问答/查看文件是正常回复）', async () => {
    const { log, a } = await makeLog()
    await a.user('看下 a.ts')
    await a.toolCall('c1', 'read_file', { path: '/p/src/a.ts' })
    expect(await createCompletionGuardStep({ actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('计划模式中不要求（计划动作不是「完成任务」）', async () => {
    const { log, a } = await makeLog()
    await a.user('规划一下')
    await a.planMode(true)
    await a.toolCall('c1', 'bash', { command: 'git log' })
    expect(await createCompletionGuardStep({ actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'no-goal' })
  })

  it('有活跃目标（模型自设）时：沿用它的措辞催表态，且**不会多出目标事件**（没有代建这回事）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.goal('active', '模型自设的目标')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    const step = createCompletionGuardStep({ actionTools: ACTIONS, goalMode: true })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'goal-incomplete-nudged-1' })
    expect(log.state.goal?.objective).toBe('模型自设的目标')
    expect(log.snapshot().filter((e) => e.type === 'goal/set')).toHaveLength(1)
  })

  it('未注入 actionTools → 不判动作（既有装配行为不变）', async () => {
    const { log, a } = await makeLog()
    await a.user('跑一下构建')
    await a.toolCall('c1', 'bash', { command: 'npm run build' })
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
  })
})

describe('describeUnconfirmed（写进返回文本的说明）', () => {
  it('完成未被确认时点名原因与补救动作', () => {
    const goal: Goal = { goalId: 'g1', objective: '实现 divide', status: 'active' }
    const text = describeUnconfirmed({ denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: true, verificationMissing: true, falseGreenVerification: 0, pipedVerification: 0, unverifiedClaimed: false, independentMissing: false }, goal)
    expect(text).toContain('实现 divide')
    expect(text).toContain('status=completed')
    expect(text).toContain('完成未被确认')
  })

  it('只有验证缺失时也如实说明', () => {
    const text = describeUnconfirmed({ denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: false, verificationMissing: true, falseGreenVerification: 0, pipedVerification: 0, unverifiedClaimed: false, independentMissing: false }, undefined)
    expect(text).toContain('未检测到')
    expect(text).toContain('验证')
  })
})

describe('自述未验证 → 未确认完成（A2b-4：免责变待办）', () => {
  const ACTIONS = ['edit', 'bash']

  it('claimsUnverified：认「未验证/未实测/untested」，不认「已验证 / 未执行 install」', () => {
    for (const t of ['本轮未验证', 'build 未实测', '测试没跑', 'this is untested', 'not verified']) {
      expect(claimsUnverified(t), t).toBe(true)
    }
    for (const t of ['已验证通过（3 passed）', '测试全绿', '未执行 install（按纪律）', 'build 通过，verify-dist 正常']) {
      expect(claimsUnverified(t), t).toBe(false)
    }
    expect(claimsUnverified('只要未验证', [/^只要/])).toBe(true) // 模式可覆盖
  })

  it('ranVerificationCommand：只认**成功通过的验证命令**（失败/后台/非验证命令都不算）', async () => {
    const { log: l1, a: a1 } = await makeLog()
    await a1.bash('c1', 'git log --oneline -3')
    expect(ranVerificationCommand(l1.snapshot(), TOOLS)).toBeUndefined()

    const { log: l2, a: a2 } = await makeLog()
    await a2.bash('c1', 'npm test', true) // 失败
    expect(ranVerificationCommand(l2.snapshot(), TOOLS)).toBeUndefined()

    const { log: l3, a: a3 } = await makeLog()
    await a3.bash('c1', 'npm test', false, true) // 后台
    expect(ranVerificationCommand(l3.snapshot(), TOOLS)).toBeUndefined()

    const { log: l4, a: a4 } = await makeLog()
    await a4.bash('c1', 'npx vitest run')
    expect(ranVerificationCommand(l4.snapshot(), TOOLS)).toBe('npx vitest run')
  })

  it('★ 否定退出码（grep 无匹配）既不是「验证失败」也不是「验证通过」（G2-20）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    // `grep ... tests/` 命中验证模式词边界，且结果**不是 error**（bash 的否定退出码）——
    // 若判定只看「非 error」它会假通过；只看「error」又会把它算成失败。两条都不许。
    await a.toolCall('c2', 'bash', { command: 'grep -c foo tests/' })
    await a.toolResult('c2', '（无输出）\n[exit 1：无匹配]', { code: 1, label: '无匹配（grep 退出码 1）' })
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
    expect(ranVerificationCommand(log.snapshot(), TOOLS)).toBeUndefined()
  })

  it('★ 判定依据**不过结果预算**：正文被换成 stub（超限）也仍认出「否定退出码」（G2-20 自审修正）', async () => {
    // 真洞形态：`npx jest 2>&1 | diff - baseline.txt` 命中验证模式、末段 diff 的 1 = 有差异、
    // 输出天然可超 50k ⇒ 结果预算把正文换成 stub/省略字符串。若判据挂在**正文形状**上，
    // 「否定」就被冲成「不是 error ⇒ 通过」——本笔要堵的那类假通过会从另一条管线回来。
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.toolCall('c2', 'bash', { command: 'npx jest 2>&1 | diff - tests/baseline.txt' })
    await a.toolResult('c2', '{\n  "note": "…[省略 60000 字符]…"\n}', { code: 1, label: '有差异（diff 退出码 1）' })
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBeUndefined()
    expect(ranVerificationCommand(log.snapshot(), TOOLS)).toBeUndefined()
  })

  it('★ 同一条命令真通过（exit 0）照常算证据——上面那条不是把整条判据关掉', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.toolCall('c2', 'bash', { command: 'grep -c foo tests/' })
    await a.toolResult('c2', '3')
    expect(inspectVerification(log.snapshot(), TOOLS).verifiedBy).toBe('grep -c foo tests/')
  })

  it('★ 动过手 + 文本自述「未实测」+ 一次验证都没跑 → unverifiedClaimed', async () => {
    const { log, a } = await makeLog()
    await a.user('分析两个仓库')
    await a.bash('c1', 'git log --oneline -3') // 动作，但不是验证命令
    await a.text('结论：留 A（build 未实测）')
    const c = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: TOOLS, actionTools: ACTIONS })
    expect(c.unverifiedClaimed).toBe(true)
    expect(inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: TOOLS, actionTools: ACTIONS }))
      .toEqual({ denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: false, verificationMissing: false, falseGreenVerification: 0, pipedVerification: 0, unverifiedClaimed: true, independentMissing: false, 改动规模: { files: 0, lines: 0, small: false } })
  })

  it('文本自述未验证但**已跑过**成功验证 → 不触发（自述被证据覆盖）', async () => {
    const { log, a } = await makeLog()
    await a.user('分析两个仓库')
    await a.bash('c1', 'npm run build')
    await a.goal('completed')
    await a.text('结论：留 A（早期版本未实测的部分已补测）')
    const c = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: TOOLS, actionTools: ACTIONS })
    expect(c.unverifiedClaimed).toBe(false)
  })

  it('没动过手（只读轮次）→ 不触发（不因一句话去打扰问答）', async () => {
    const { log, a } = await makeLog()
    await a.user('说说这个文件')
    await a.text('这个文件没验证过，只是读了一下')
    const c = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: TOOLS, actionTools: ACTIONS })
    expect(c.unverifiedClaimed).toBe(false)
  })

  it('★ step：自述未验证 → 回归 request + 纠正消息点明「不是免责」', async () => {
    const { log, a } = await makeLog()
    await a.user('分析两个仓库')
    await a.bash('c1', 'git log --oneline -3')
    await a.text('结论：留 A（build 未实测）')
    const step = createCompletionGuardStep({ verification: TOOLS, actionTools: ACTIONS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'unverified-claimed-nudged-1' })
    const msg = corrections(log)[0]!
    expect(msg).toContain('未验证')
    // 提醒必须点名**结构化**出口（不是让它在正文里补一句话）
    expect(msg).toContain('declare_unverifiable')
  })

  it('★ step：始终不改 → 有界提醒后如实收尾（verification-abandoned）', async () => {
    const { log, a } = await makeLog()
    await a.user('分析两个仓库')
    await a.bash('c1', 'git log --oneline -3')
    await a.text('结论：留 A（build 未实测）')
    await a.goal('completed') // 排除 declaration/goal 两条干扰：只剩自述未验证
    const step = createCompletionGuardStep({ verification: TOOLS, actionTools: ACTIONS })
    for (let i = 1; i <= DEFAULT_COMPLETION_NUDGES; i++) {
      expect(await step.run({}, log)).toMatchObject({ next: 'request', reason: `unverified-claimed-nudged-${i}` })
    }
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'verification-abandoned' })
  })
})

describe('独立验证（A2b-5 / 审计 B6：不只「跑过一条命令」，还要独立复检）', () => {
  const ACTIONS = ['edit', 'bash', 'verify_work']
  const INDEP: VerificationTools = { ...TOOLS, verifyTool: 'verify_work', requireIndependent: true }

  it('★ independentVerificationPassed 读**结构化事件**：改动之后 verified 才算通过', async () => {
    const { log: l1, a: a1 } = await makeLog()
    await a1.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a1.toolCall('c2', 'verify_work', { claim: 'x' })
    await a1.toolResult('c2', '独立验证结果：verified（通过）证据：npx vitest run → 3 passed')
    await a1.verifyVerdict('verified', { turns: 12 })
    expect(independentVerificationPassed(l1.snapshot(), INDEP)).toBe(true)

    // falsified / inconclusive 都不算通过
    for (const v of ['falsified', 'inconclusive'] as const) {
      const { log, a } = await makeLog()
      await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
      await a.verifyVerdict(v)
      expect(independentVerificationPassed(log.snapshot(), INDEP), v).toBe(false)
    }

    // 验证在改动**之前** → 旧结论失效
    const { log: l3, a: a3 } = await makeLog()
    await a3.verifyVerdict('verified')
    await a3.mutation('c2', 'edit', { path: '/p/src/a.ts' })
    expect(independentVerificationPassed(l3.snapshot(), INDEP)).toBe(false)
  })

  it('★ 收紧：工具结果里**写一行**「独立验证结果：verified」不再算数（必须是事件）', async () => {
    // 这是 2026-09-15 的行为收紧：此前完成门对工具结果做子串匹配 → 执行者自己能伪造。
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.toolCall('c2', 'verify_work', { claim: 'x' })
    await a.toolResult('c2', '独立验证结果：verified（通过）证据：我说的')
    expect(independentVerificationPassed(log.snapshot(), INDEP)).toBe(false)

    // 同样的文本，但结论作为事件落下来（验证者真的产出过）→ 通过
    await a.verifyVerdict('verified')
    expect(independentVerificationPassed(log.snapshot(), INDEP)).toBe(true)
  })

  it('未注入 verifyTool → 不判独立验证（既有装配行为不变）', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    const c = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: TOOLS, actionTools: ACTIONS })
    expect(c.independentMissing).toBe(false)
  })

  it('★ 改过文件 + 自验证通过但无独立验证 → independentMissing', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test') // 自验证：跑过通过的命令
    const c = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: INDEP, actionTools: ACTIONS })
    expect(c.verificationMissing).toBe(false) // A2b-2 已满足
    expect(c.independentMissing).toBe(true) // A2b-5 未满足
  })

  it('★ step：拿到 verify_work 的 verified（结构化事件）→ 放行', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test')
    await a.toolCall('c3', 'verify_work', { claim: 'x' })
    await a.toolResult('c3', '独立验证结果：verified（通过）')
    await a.verifyVerdict('verified')
    await a.goal('completed')
    expect(await createCompletionGuardStep({ verification: INDEP, actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'confirmed-completed' })
  })

  it('★ step：缺独立验证 → 提醒点名 verify_work，超限如实收尾', async () => {
    const { log, a } = await makeLog()
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.bash('c2', 'npm test')
    await a.goal('completed') // 排除目标/声明两条干扰
    const step = createCompletionGuardStep({ verification: INDEP, actionTools: ACTIONS })
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'independent-verification-missing-nudged-1' })
    expect(corrections(log)[0]).toContain('verify_work')
    for (let i = 2; i <= DEFAULT_COMPLETION_NUDGES; i++) await step.run({}, log)
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'verification-abandoned' })
  })
})

describe('结构化豁免通道（A2b-4 补充：不可验证 → 登记声明，不靠文本猜）', () => {
  const ACTIONS = ['bash']
  const EXEMPT: VerificationTools = { ...TOOLS, exemptionTool: 'declare_unverifiable' }
  const decl = {
    what: 'A 仓的 build 与真机端到端',
    category: 'environment',
    why: '本机没有该仓依赖且纪律禁止 install，无法执行构建。',
    attempted: '读过 task.md 的构建记录，未执行 pnpm build。',
  }
  /** 追加一条 declare_unverifiable 的成功结果（结构化字段）。 */
  const declare = async (log: EventLog, a: ReturnType<typeof appenderFor>, id: string, payload: unknown) => {
    await a.toolCall(id, 'declare_unverifiable', payload)
    await a.toolResult(id, { declared: payload, rendered: '已登记不可验证声明' })
  }

  it('unverifiableDeclarations：只认**合规**的结构化声明（旧格式/字段不全/失败结果都不算）', async () => {
    const { log, a } = await makeLog()
    await declare(log, a, 'c1', decl)
    expect(unverifiableDeclarations(log.snapshot(), 'declare_unverifiable')).toEqual([decl])

    const { log: l2, a: a2 } = await makeLog()
    await declare(l2, a2, 'c1', { ...decl, why: '太短' }) // 理由敷衍
    expect(unverifiableDeclarations(l2.snapshot(), 'declare_unverifiable')).toEqual([])

    const { log: l3, a: a3 } = await makeLog()
    await a3.toolCall('c1', 'declare_unverifiable', decl)
    await a3.toolResult('c1', '已登记不可验证声明') // 字符串（非结构化）→ 不认
    expect(unverifiableDeclarations(l3.snapshot(), 'declare_unverifiable')).toEqual([])

    const { log: l4, a: a4 } = await makeLog()
    await a4.toolCall('c1', 'declare_unverifiable', decl)
    await a4.toolResult('c1', { error: 'boom' }) // 失败结果 → 不认
    expect(unverifiableDeclarations(l4.snapshot(), 'declare_unverifiable')).toEqual([])
  })

  it('★ 有效声明 → unverifiedClaimed 被豁免（自述不再算未确认）', async () => {
    const { log, a } = await makeLog()
    await a.user('分析两个仓库')
    await a.bash('c1', 'git log --oneline -3')
    await a.text('结论：留 A（build 未实测）')
    const before = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: EXEMPT, actionTools: ACTIONS })
    expect(before.unverifiedClaimed).toBe(true) // 未登记 → 未确认

    await declare(log, a, 'c2', decl)
    const after = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: EXEMPT, actionTools: ACTIONS })
    expect(after.unverifiedClaimed).toBe(false) // 登记 → 豁免
  })

  it('★ 豁免只作用于自述：改过文件的 verificationMissing / independentMissing **不受豁免**', async () => {
    const { log, a } = await makeLog()
    await a.user('改点东西')
    await a.mutation('c1', 'edit', { path: '/p/src/a.ts' })
    await a.text('改完了（未实测）')
    await declare(log, a, 'c2', decl)
    const c = inspectCompletion({
      events: log.snapshot(), goal: undefined, planMode: false,
      verification: { ...EXEMPT, verifyTool: 'verify_work', requireIndependent: true }, actionTools: ACTIONS,
    })
    expect(c.unverifiedClaimed).toBe(false) // 自述被豁免
    expect(c.verificationMissing).toBe(true) // 但「改过文件没验证」不豁免
    expect(c.independentMissing).toBe(true) // 「没有独立验证」也不豁免
  })

  it('未注入 exemptionTool → 声明无效（既有装配行为不变）', async () => {
    const { log, a } = await makeLog()
    await a.user('分析')
    await a.bash('c1', 'git log --oneline -3')
    await a.text('结论：留 A（build 未实测）')
    await declare(log, a, 'c2', decl)
    const c = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false, verification: TOOLS, actionTools: ACTIONS })
    expect(c.unverifiedClaimed).toBe(true)
  })

  it('★ step：登记豁免后放行（不再要求跑验证）', async () => {
    const { log, a } = await makeLog()
    await a.user('分析两个仓库')
    await a.bash('c1', 'git log --oneline -3')
    await a.text('结论：留 A（build 未实测）')
    await declare(log, a, 'c2', decl)
    await a.goal('completed') // 排除 A2b-3 的声明判据
    expect(await createCompletionGuardStep({ verification: EXEMPT, actionTools: ACTIONS }).run({}, log))
      .toEqual({ next: 'end', reason: 'confirmed-completed' })
    expect(corrections(log)).toHaveLength(0)
  })
})

/**
 * 拒绝熔断（spec/policy.md；对齐 claudecode `denialTracking: maxConsecutive=3 / maxTotal=20`）。
 *
 * 要锁死的性质：①连续 ≥3 → 提醒（文案要点名次数与**最近一次原因**，否则模型不知道在撞什么）；
 * ②提醒用尽 → **如实结束**（`denial-loop-abandoned`，不谎报完成）；③连续用**尾部**语义
 * （中途成功过一次就不算还在撞墙）；④阈值可收紧。
 */
describe('拒绝熔断（denial-loop guard）', () => {
  /** 一次「工具被策略拒绝」：EventLog 拒收孤儿 result，故先落 tool-call。 */
  const deny = async (a: ReturnType<typeof appenderFor>, id: string, reason = '路径在允许的工作目录之外'): Promise<void> => {
    await a.toolCall(id, 'write_file', { path: '/outside/x.txt' })
    await a.toolResult(id, { error: `${POLICY_DENY_PREFIX}${reason}` })
  }

  it('★ 完成门遇拒绝回环：**不重复提醒**、直接如实止损（提醒归循环中的 denial-guard）', async () => {
    const { log, a } = await makeLog()
    await a.user('干活')
    await deny(a, 'c1')
    await deny(a, 'c2')
    await deny(a, 'c3', 'bash 规则禁止 rm')

    const step = createCompletionGuardStep()
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'denial-loop-abandoned' })
    // 关键：这里**不能**再插一条纠正（否则一次打转会出现「循环一条 + 门口两条」共三条提醒）
    const corrections = log.snapshot().filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    expect(corrections).toHaveLength(0)
  })

  it('阈值可收紧（denialLimits.maxConsecutive=2 → 2 次即判回环并止损）', async () => {
    const { log, a } = await makeLog()
    await a.user('干活')
    await deny(a, 'c1')
    await deny(a, 'c2')
    expect(await createCompletionGuardStep({ denialLimits: { maxConsecutive: 2 } }).run({}, log))
      .toEqual({ next: 'end', reason: 'denial-loop-abandoned' })
  })

  it('★ 中途成功过一次 → 不算回环（尾部语义，早先的拒绝不永久毒化判定）', async () => {
    const { log, a } = await makeLog()
    await a.user('干活')
    await deny(a, 'c1')
    await deny(a, 'c2')
    await a.toolCall('c3', 'write_file', { path: '/ws/a.txt' })
    await a.toolResult('c3', '已写入')
    await deny(a, 'c4')
    const conditions = inspectCompletion({ events: log.snapshot(), goal: undefined, planMode: false })
    expect(conditions.denialLoop).toBe(false)
    expect(conditions.denial).toMatchObject({ consecutive: 1, total: 3 })
    // 没有其它未满足条件 → 正常收尾（不是被拒绝熔断拦下）
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
  })


  it('describeUnconfirmed 含拒绝说明（次数 + 最近原因）——停在哪儿要说清', () => {
    const events = [
      { sessionId: 's', seq: 1, ts: TS, type: 'tool/result', toolCallId: 'c1', output: { error: `${POLICY_DENY_PREFIX}越界写` } },
      { sessionId: 's', seq: 2, ts: TS, type: 'tool/result', toolCallId: 'c2', output: { error: `${POLICY_DENY_PREFIX}禁命令` } },
      { sessionId: 's', seq: 3, ts: TS, type: 'tool/result', toolCallId: 'c3', output: { error: `${POLICY_DENY_PREFIX}禁命令` } },
    ] as SessionEvent[]
    const text = describeUnconfirmed(inspectCompletion({ events, goal: undefined, planMode: false }), undefined)
    expect(text).toContain('拒绝回环')
    expect(text).toContain('3 次')
    expect(text).toContain('禁命令')
  })
})

/**
 * **小改动豁免独立验证**（2026-11-27 同题对照实验）。
 *
 * 现场：同题对比里 `verify_work` 的独立验证者会话占 **113.8s / 152s（75%）**，而 claudecode 同题
 * 总共 17.7s —— 慢的不是工具，是「改两行也要起一次完整验证者会话」这条口径。
 *
 * 豁免的两个前提**缺一不可**：①改动 ≤1 文件且行数 ≤ 阈值（规模未知的 `write_file` 不算小）；
 * ②**跑过一条成功通过的验证命令**（否则那不是「自证够了」，而是「压根没验」——该走另一条腿）。
 */
describe('小改动豁免独立验证（2026-11-27）', () => {
  const 工具: VerificationTools = {
    mutationTools: ['write_file', 'edit', 'multiedit'],
    writeTools: ['write_file'],
    bashTool: 'bash',
    verifyTool: 'verify_work',
    requireIndependent: true,
    smallEditLines: 20,
  }
  const 事件 = (...xs: SessionEvent[]): SessionEvent[] => xs as SessionEvent[]
  const 调用 = (id: string, toolName: string, input: unknown, seq: number): SessionEvent =>
    ({ seq, ts: '', type: 'message/assistant', role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, input }] }) as unknown as SessionEvent
  const 结果 = (id: string, seq: number, output: unknown = 'ok'): SessionEvent =>
    ({ seq, ts: '', type: 'tool/result', toolCallId: id, output }) as unknown as SessionEvent
  const 跑过 = (id: string, cmd: string, seq: number): [SessionEvent, SessionEvent] => [
    调用(id, 'bash', { command: cmd }, seq),
    结果(id, seq + 1),
  ]

  it('★ 单文件改 2 行 + 跑过测试 ⇒ **不需要**独立验证者（这就是 T6/T7 省下的那一步）', () => {
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a\nb', new_string: 'a\nB' }, 1),
      结果('c1', 2),
      ...跑过('c2', 'npm test', 3),
    )
    const v = inspectVerification(e, 工具)
    expect(v.smallChange, '2 行、1 文件 ⇒ 小改动').toBe(true)
    expect(v.verifiedBy, '有成功验证命令').toBe('npm test')
    expect(inspectCompletion({ events: e, goal: undefined, planMode: undefined, verification: 工具 }).independentMissing, '★ 小改动 + 已验证 ⇒ 不另起验证者').toBe(false)
  })

  it('★ 小改动但**没跑验证命令** ⇒ 小改动不救场（该报的是 verificationMissing，不是「自证即可」）', () => {
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 1),
      结果('c1', 2),
    )
    const v = inspectVerification(e, 工具)
    expect(v.smallChange).toBe(true)
    expect(v.verifiedBy, '没有验证命令').toBeUndefined()
    const c = inspectCompletion({ events: e, goal: undefined, planMode: undefined, verification: 工具 })
    expect(c.independentMissing, '★ 小改动不能顶替「跑过验证」').toBe(true)
    expect(c.verificationMissing, '该报的是「没验」').toBe(true)
  })

  it('★ 阈值边界：**恰好**等于阈值仍是小改动（`<=` 不是 `<`）', () => {
    const 恰好 = Array.from({ length: 20 }, (_, i) => `line${String(i)}`).join('\n')
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'x', new_string: 恰好 }, 1),
      结果('c1', 2),
      ...跑过('c2', 'npm test', 3),
    )
    expect(inspectVerification(e, 工具).smallChange, '20 行 = 刚好在线上，算小改动').toBe(true)
    expect(inspectCompletion({ events: e, goal: undefined, planMode: undefined, verification: 工具 }).independentMissing).toBe(false)
  })

  it('★ 改动超过阈值 ⇒ 仍要独立验证（20 行是线，21 行就过线）', () => {
    const 大 = Array.from({ length: 21 }, (_, i) => `line${String(i)}`).join('\n')
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'x', new_string: 大 }, 1),
      结果('c1', 2),
      ...跑过('c2', 'npm test', 3),
    )
    expect(inspectVerification(e, 工具).smallChange).toBe(false)
    expect(inspectCompletion({ events: e, goal: undefined, planMode: undefined, verification: 工具 }).independentMissing).toBe(true)
  })

  it('★ `write_file` 规模未知 ⇒ 一律不算小改动（整体重写可能是 3000 行）', () => {
    // **内容必须足够小**（3 行）：否则「行数超阈值」这条会替 `unknown` 挡掉，
    // 于是「write_file 也算小改动」这个变异**不红**（第一版就踩了，判据没钉住它）
    const e = 事件(
      调用('c1', 'write_file', { path: '/w/a.ts', content: 'a\nb\nc' }, 1),
      结果('c1', 2),
      ...跑过('c2', 'npm test', 3),
    )
    const v = inspectVerification(e, 工具)
    expect(v.smallChange, '★ 入参看不出规模 ⇒ 保守判大').toBe(false)
    expect(inspectCompletion({ events: e, goal: undefined, planMode: undefined, verification: 工具 }).independentMissing).toBe(true)
  })

  it('★ 跨两个文件的小改动也不算（阈值只管行数，不管「到处改一点」）', () => {
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 1),
      结果('c1', 2),
      调用('c2', 'edit', { path: '/w/b.ts', old_string: 'a', new_string: 'b' }, 3),
      结果('c2', 4),
      ...跑过('c3', 'npm test', 5),
    )
    expect(inspectVerification(e, 工具).smallChange).toBe(false)
  })

  it('★ `smallEditLines: 0` = 关闭分级（回到「只要改过就要独立验证」）', () => {
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 1),
      结果('c1', 2),
      ...跑过('c2', 'npm test', 3),
    )
    expect(inspectVerification(e, { ...工具, smallEditLines: 0 }).smallChange).toBe(false)
    expect(inspectCompletion({ events: e, goal: undefined, planMode: undefined, verification: { ...工具, smallEditLines: 0 } }).independentMissing).toBe(true)
  })
})

/**
 * **管道式验证不算证据**（`U-10` 第二轮审查 P1）：`$?` 只反映末段，
 * `npm test | tail -3` 里测试失败也会报 0 —— 把它当通过就是**把失败当成功**。
 */
describe('[AC-7] 管道式验证不算通过（U-10 二轮）', () => {
  const 工具: VerificationTools = { mutationTools: ['edit'], writeTools: ['write_file'], bashTool: 'bash' }
  const 事件 = (...xs: SessionEvent[]): SessionEvent[] => xs as SessionEvent[]
  const 调用 = (id: string, toolName: string, input: unknown, seq: number): SessionEvent =>
    ({ seq, ts: '', type: 'message/assistant', role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, input }] }) as unknown as SessionEvent
  const 结果 = (id: string, seq: number, output: unknown = 'ok'): SessionEvent =>
    ({ seq, ts: '', type: 'tool/result', toolCallId: id, output }) as unknown as SessionEvent

  const 改动与验证 = (验证命令: string) =>
    事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 1),
      结果('c1', 2),
      调用('c2', 'bash', { command: 验证命令 }, 3),
      结果('c2', 4),
    )

  it('★ `npm test | tail -3`（exit 0）⇒ **不算** verifiedBy，且报 pipedRuns', () => {
    const v = inspectVerification(改动与验证('npm test | tail -3'), 工具)
    expect(v.verifiedBy, '★ 管道命令不许当验证证据').toBeUndefined()
    expect(v.pipedRuns, '要点名有几条管道式验证').toBe(1)
  })

  it('对照组：不带管道的 `npm test` 照旧算验证（别把这条修成一律不算）', () => {
    const v = inspectVerification(改动与验证('npm test'), 工具)
    expect(v.verifiedBy).toBe('npm test')
    expect(v.pipedRuns).toBeUndefined()
  })

  it('★ `bash -c \'npm test | tail\'` 也认得出来（引号里的管道同样是管道）', () => {
    const v = inspectVerification(改动与验证(`bash -c 'npm test | tail -3'`), 工具)
    expect(v.verifiedBy).toBeUndefined()
    expect(v.pipedRuns).toBe(1)
  })

  it('★ 提醒文案要点名「管道」并给出「去掉管道重跑」（否则模型会重跑同一条）', () => {
    const 文本 = describeUnconfirmed({
      denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: false,
      verificationMissing: true, falseGreenVerification: 0, pipedVerification: 1,
      unverifiedClaimed: false, independentMissing: false,
    }, undefined)
    expect(文本).toContain('管道')
    expect(文本).toContain('末段')
  })
})

/** **接线判据**（第三轮审查 P1-C）：`pipedRuns` 要真的从核验传到条件、再传到提醒文案。 */
describe('[AC-11] 管道读数的接线（U-10 三轮）', () => {
  const 工具: VerificationTools = { mutationTools: ['edit'], writeTools: ['write_file'], bashTool: 'bash' }
  const 事件 = (...xs: SessionEvent[]): SessionEvent[] => xs as SessionEvent[]
  const 调用 = (id: string, toolName: string, input: unknown, seq: number): SessionEvent =>
    ({ seq, ts: '', type: 'message/assistant', role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, input }] }) as unknown as SessionEvent
  const 结果 = (id: string, seq: number, output: unknown = 'ok'): SessionEvent =>
    ({ seq, ts: '', type: 'tool/result', toolCallId: id, output }) as unknown as SessionEvent

  const 序列 = (验证命令: string) =>
    事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 1),
      结果('c1', 2),
      调用('c2', 'bash', { command: 验证命令 }, 3),
      结果('c2', 4),
    )

  it('★ `inspectCompletion` 把 pipedRuns 传成 `pipedVerification`（上面的核验 → 下面的条件）', () => {
    const c = inspectCompletion({ events: 序列('npm test | tail -3'), goal: undefined, planMode: undefined, verification: 工具 })
    expect(c.pipedVerification, '★ 核验里有 1 条管道 ⇒ 条件里必须是 1').toBe(1)
    expect(c.verificationMissing, '管道不算验证 ⇒ 仍是「没验」').toBe(true)
  })

  it('★ 提醒文案（纠正消息那份）也点名管道 —— 只写进 describeUnconfirmed 不算（模型看的是这条）', () => {
    const 文本 = nudgeText({
      denialLoop: false, denial: { consecutive: 0, total: 0 }, goalActive: false,
      verificationMissing: true, falseGreenVerification: 0, pipedVerification: 1,
      unverifiedClaimed: false, independentMissing: false,
    }, undefined)
    // **两处都要钉**：`parts`（说明为什么不算）与 `actions`（怎么改）。只断言「含『管道』」会被
    // actions 里的「去掉管道」蒙过去 —— 第三轮审查就是这么发现「删掉 parts 段仍全绿」的。
    expect(文本, '要说明为什么不算（退出码只反映末段）').toContain('末段')
    expect(文本, '要给「去掉管道重跑」这条路').toContain('去掉管道')
  })
})

/**
 * **超时转后台不算验证通过**（第四轮审查 P1）：它 `kind: 'success'` + 一段文案，
 * 而 `isGenuinePass` 只看「不是失败 + 无否定码 + 无假绿」⇒ 会把它记成「验过了」。
 * 命令**没跑完**，测试完全可能最后失败 —— 必须让判定层看得见（结构化 `handedOff`）。
 */
describe('[AC-14] 超时交接不算验证（U-10 四轮）', () => {
  const 工具: VerificationTools = { mutationTools: ['edit'], writeTools: ['write_file'], bashTool: 'bash' }
  const 事件 = (...xs: SessionEvent[]): SessionEvent[] => xs as SessionEvent[]
  const 调用 = (id: string, toolName: string, input: unknown, seq: number): SessionEvent =>
    ({ seq, ts: '', type: 'message/assistant', role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, input }] }) as unknown as SessionEvent

  it('★ `handedOff: true` 的结果**不产生** verifiedBy（哪怕 output 是成功串、无否定码）', () => {
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 1),
      { seq: 2, ts: '', type: 'tool/result', toolCallId: 'c1', output: 'ok' } as unknown as SessionEvent,
      调用('c2', 'bash', { command: 'npm test' }, 3),
      // 关键：不是 error、没有 exitSemantics、没有 falseGreen，但**没跑完**
      { seq: 4, ts: '', type: 'tool/result', toolCallId: 'c2', output: '超时转后台 task-1', handedOff: true } as unknown as SessionEvent,
    )
    const v = inspectVerification(e, 工具)
    expect(v.verifiedBy, '★ 交接后台 ≠ 验证通过').toBeUndefined()
  })

  it('对照组：不带 handedOff 的同形结果照旧算通过（别把它修成一律不认）', () => {
    const e = 事件(
      调用('c1', 'edit', { path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 1),
      { seq: 2, ts: '', type: 'tool/result', toolCallId: 'c1', output: 'ok' } as unknown as SessionEvent,
      调用('c2', 'bash', { command: 'npm test' }, 3),
      { seq: 4, ts: '', type: 'tool/result', toolCallId: 'c2', output: 'ok' } as unknown as SessionEvent,
    )
    expect(inspectVerification(e, 工具).verifiedBy).toBe('npm test')
  })
})
