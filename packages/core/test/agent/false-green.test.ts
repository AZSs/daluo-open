import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { FALSE_GREEN_DECLARATIONS, detectFalseGreen } from '../../src/agent/false-green.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'
import {
  describeUnconfirmed,
  inspectCompletion,
  inspectVerification,
  type VerificationTools,
} from '../../src/session/scheduler/steps/completion-guard.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 假绿检测（`declaredFalseGreen`；spec/a2-plan-goal.md A2b-7 / G5-48 / P0-04）。
 *
 * 缺陷对象：`exit 0` 被当「验证通过」——但**退出码为 0 不等于验证过**。一条
 * `npx vitest run --passWithNoTests` 在**一条测试都没匹配到**时照样退 0，输出明说
 * 「No test files found, exiting with code 0」；`pytest` 收集到 0 个用例时原本退 5，
 * 一旦被 `|| true` / 管道末段掩盖也变成 0。完成门此前把这些一律记成「验证通过」，
 * 于是「什么都没验」= 「验过了」——**闸比缺口本身更糟**。
 *
 * 上游同口径（tianshu `agent/worker-write-gate.ts:15-38`，见 `.scratch/agent-gap-research/
 * E-tianshu-source-map.md` §3#11）：`exit 0 + 0 passed` 判为 `declaredFalseGreen`，永不 `passed`。
 *
 * **判据样本全部本机真跑取源**（不是凭印象写的模式）：vitest / node --test / pytest / cargo
 * 四家的零用例原文逐条见下表 `sample`，并有一条判据回打「用自己记的 sample 必须命中自己的模式」。
 */

const TS = '2026-09-13T00:00:00.000Z'
const TOOLS: VerificationTools = { mutationTools: ['write_file', 'edit', 'multiedit'], bashTool: 'bash' }
/**
 * daluo 自家用 vitest，`DEFAULT_VERIFY_PATTERNS` 里**没有** `node --test`（不镀金）。
 * 这条判据要验的性质是「**不带零用例声明的真通过会被认**」——所以注入一条模式把 `node --test`
 * 纳入候选验证命令；假绿那条判据走**缺省表**（`npx vitest run …` 本来就在表内）。
 */
const TOOLS_NODE_TEST: VerificationTools = { ...TOOLS, patterns: [/\bnode\s+--test\b/] }

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-falsegreen-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function appenderFor(log: EventLog) {
  let seq = 0
  return async (event: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: 's1', seq, ts: TS, ...event } as SessionEvent)
  }
}

/** 一条成功改动（让「改过非文档文件」成立——完成门据此才要求验证）。 */
async function appendMutation(append: (e: Record<string, unknown>) => Promise<void>): Promise<void> {
  await append({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'm1', toolName: 'edit', input: { path: '/p/src/a.ts' } }] })
  await append({ type: 'tool/result', toolCallId: 'm1', output: '已写入' })
}

/** 真跑一条 bash 命令，并按**真实形状**把它写进事件日志（tool-call + tool/result）。 */
async function runAndLog(
  append: (e: Record<string, unknown>) => Promise<void>,
  command: string,
): Promise<Awaited<ReturnType<typeof bashTool.run>>> {
  await append({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'b1', toolName: 'bash', input: { command } }] })
  const outcome = await bashTool.run({ command })
  const output = outcome.kind === 'success' ? outcome.output : { error: outcome.message }
  // 事件形状与 dispatch 同款：语义字段与 output 并列（**不过结果预算**）
  await append({
    type: 'tool/result',
    toolCallId: 'b1',
    output,
    ...(outcome.kind === 'success' && outcome.falseGreen !== undefined ? { falseGreen: outcome.falseGreen } : {}),
    ...(outcome.kind === 'success' && outcome.exitSemantics !== undefined ? { exitSemantics: outcome.exitSemantics } : {}),
  })
  return outcome
}

describe('FALSE_GREEN_DECLARATIONS（表自证与纯函数）', () => {
  it('★ 每条表项用自己的 sample 必须命中自己的模式（防「模式写错还自认为对」）', () => {
    for (const d of FALSE_GREEN_DECLARATIONS) {
      expect(detectFalseGreen(d.sample), `${d.name} 的 sample 没被自己的模式命中`).toBeDefined()
    }
  })

  it('★ 表可审计：每条有名字/理由/样本/出处，且出处只有两档', () => {
    expect(FALSE_GREEN_DECLARATIONS.length).toBeGreaterThanOrEqual(4)
    for (const d of FALSE_GREEN_DECLARATIONS) {
      expect(d.name.trim(), '缺名字').not.toBe('')
      expect(d.reason.trim(), `${d.name} 缺理由`).not.toBe('')
      expect(d.sample.trim(), `${d.name} 缺样本`).not.toBe('')
      expect(['verified-local', 'upstream'], `${d.name} 的出处不合规`).toContain(d.source)
    }
  })

  it('★ 真框架的零用例原文都命中（本机真跑取到的行）', () => {
    // 原文逐条来自本机真跑（见文件头；命令与退出码写在各条理由里）
    const samples = [
      'No test files found, exiting with code 0', // vitest --passWithNoTests，exit 0
      'ℹ pass 0', // node --test 无测试，exit 0
      'collected 0 items', // pytest 空目录，exit 5
      '============================ no tests ran in 0.02s =============================',
      'running 0 tests', // cargo test 空测试目标，exit 0
      'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
    ]
    for (const s of samples) expect(detectFalseGreen(s), s).toBeDefined()
  })

  it('★ 不误伤真通过 / 不凭「没计数」断言假绿', () => {
    const genuine = [
      '', // tsc --noEmit 成功时静默——**空输出不是假绿**
      'Test Files  1 passed (1)\n     Tests  5 passed (5)',
      'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
      'ℹ tests 3\nℹ pass 3\nℹ fail 0',
      'vite v3.2.7 building for production...\n✓ built in 1.2s', // build 类验证没有计数声明
      'no tests are skipped in this suite', // 含 "no tests" 字样但不是「零用例」声明
    ]
    for (const s of genuine) expect(detectFalseGreen(s), s).toBeUndefined()
  })

  it('证据指向**真实输出里那一行**（不是表里的 sample）', () => {
    const ev = detectFalseGreen('前置日志\nrunning 0 tests\n后续日志')
    expect(ev?.sample).toContain('running 0 tests')
    expect(ev?.declaration).toBe('cargo-running-zero-tests')
  })
})

// 「真跑」走 bash 工具：Windows 缺 POSIX 壳（WSL 里没有 npx/node）时跳过，POSIX 恒不触发
describe.skipIf(!有可用POSIX壳())('★ 真跑：假绿证据来自真命令，完成门不认它', () => {
  it('真跑 vitest 无测试文件（exit 0）→ 带 falseGreen；完成门仍判「未验证」并点名假绿', async () => {
    const empty = await tempDir()
    const log = await EventLog.create(join(await tempDir(), 's.jsonl'))
    const append = appenderFor(log)
    await appendMutation(append)

    const outcome = await runAndLog(append, `npx vitest run --passWithNoTests --dir ${empty}`)
    expect(outcome.kind).toBe('success')
    if (outcome.kind !== 'success') return
    expect(outcome.exitSemantics, '退 0 ⇒ 没有否定退出码语义').toBeUndefined()
    expect(outcome.falseGreen, '真跑必须带出假绿证据').toBeDefined()
    expect(String(outcome.output)).toContain('No test files found')

    const v = inspectVerification(log.snapshot(), TOOLS)
    expect(v.mutated).toBe(true)
    expect(v.verifiedBy, '假绿不算验证通过').toBeUndefined()
    expect(v.falseGreenRuns, '如实记数').toBe(1)

    const conditions = inspectCompletion({
      events: log.snapshot(),
      goal: undefined,
      planMode: false,
      verification: TOOLS,
      actionTools: ['edit'],
    })
    expect(conditions.verificationMissing).toBe(true)
    expect(describeUnconfirmed(conditions, undefined)).toContain('假绿')
  }, 60_000)

  it('★ 真跑一条**真通过**的验证 → 不带 falseGreen，完成门认它', async () => {
    const dir = await tempDir()
    const testFile = join(dir, 't.test.mjs')
    await writeFile(testFile, 'import { test } from "node:test"\nimport assert from "node:assert"\ntest("ok", () => { assert.equal(1, 1) })\n')

    const log = await EventLog.create(join(await tempDir(), 's.jsonl'))
    const append = appenderFor(log)
    await appendMutation(append)

    const command = `node --test ${testFile}`
    const outcome = await runAndLog(append, command)
    expect(outcome.kind).toBe('success')
    if (outcome.kind !== 'success') return
    expect(String(outcome.output)).toContain('pass 1')
    expect(outcome.falseGreen, '真通过不得被误判成假绿').toBeUndefined()

    const v = inspectVerification(log.snapshot(), TOOLS_NODE_TEST)
    expect(v.verifiedBy, '真通过的法子要认').toBe(command)
    expect(v.falseGreenRuns).toBeUndefined()
  }, 60_000)
})
