import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import {
  applySingleBudget, budgetTurn, buildPersistedStub, DEFAULT_MAX_RESULT_SIZE_CHARS,
  effectiveResultLimit, inlineElide, PREVIEW_CHARS, previewOf, resultContentLength, resultPersistText, truncateMiddle,
  RESULT_LIMIT_ENV, resultLimitFromEnv,
  type ResultBudgetItem,
} from '../../src/agent/tool-result-budget.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'
import type { Tool } from '../../src/agent/tool.ts'

/** 工具结果统一预算（spec/result-budget.md）：A 级单结果 + B 级每批聚合 + 落盘 stub + 内联 fallback。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-budget-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const bigText = (n: number): string => 'y'.repeat(n)

describe('预算辅助纯函数', () => {
  it('effectiveResultLimit：缺省全局 / Infinity 保留 / 声明更小取 min', () => {
    expect(effectiveResultLimit(undefined)).toBe(DEFAULT_MAX_RESULT_SIZE_CHARS)
    expect(effectiveResultLimit(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY)
    expect(effectiveResultLimit(20_000)).toBe(20_000)
    expect(effectiveResultLimit(1_000_000)).toBe(DEFAULT_MAX_RESULT_SIZE_CHARS)
  })

  it('resultContentLength/resultPersistText：一律按模型可见序列化（string 带引号/转义）、对象 pretty 多行', () => {
    // I2：to-llm 对 output 一律 JSON.stringify，string 也计引号/换行转义（比 raw 略大）
    expect(resultContentLength('abc')).toBe(JSON.stringify('abc').length)
    expect(resultContentLength('abc')).toBeGreaterThan(3)
    expect(resultContentLength('a\n'.repeat(10))).toBe(JSON.stringify('a\n'.repeat(10)).length)
    expect(resultContentLength({ a: 1 })).toBe(JSON.stringify({ a: 1 }).length)
    expect(resultContentLength(undefined)).toBe(0)
    expect(resultPersistText('raw')).toBe('raw')
    // D3：对象落盘 pretty JSON（多行 → read_file 可 offset/limit 行切片续读）
    const pretty = resultPersistText({ a: 1 })
    expect(pretty).toContain('"a": 1')
    expect(pretty).toContain('\n')
  })

  it('buildPersistedStub：含路径/预览/尺寸，确定性；预览按新行边界切', () => {
    const full = 'line1\nline2\n' + 'w'.repeat(PREVIEW_CHARS + 50)
    const stub = buildPersistedStub(full, '/tmp/r.txt')
    expect(stub).toContain('<persisted-output>')
    expect(stub).toContain('/tmp/r.txt')
    expect(stub).toContain('Preview')
    expect(buildPersistedStub(full, '/tmp/r.txt')).toBe(stub) // 确定性
    // 预览不长于 PREVIEW_CHARS
    const previewLine = stub.split(`Preview (head+tail of ${PREVIEW_CHARS} chars; the middle is omitted):\n`)[1]!.split('\n')[0]!
    expect(previewLine.length).toBeLessThanOrEqual(PREVIEW_CHARS)
  })

  it('inlineElide：有界截断 + 尾注（无文件引用）', () => {
    const elided = inlineElide(bigText(DEFAULT_MAX_RESULT_SIZE_CHARS + 5000), DEFAULT_MAX_RESULT_SIZE_CHARS)
    expect(elided.length).toBeLessThan(DEFAULT_MAX_RESULT_SIZE_CHARS + 500)
    expect(elided).toContain('输出过大')
  })

  it('stub 规模自证含**行数**（对齐 codex `Total output lines: M`）：模型据此决定值不值得 read_file', () => {
    const stub = buildPersistedStub('a\nb\nc\n', '/tmp/r.txt')
    expect(stub).toContain('4 lines')
  })
})

// ---------------------------------------------------------------------------
// 中段截断（head+tail）+ 截断自证（P0-4）。
// 本仓此前**只留头**——而工具的结论与报错几乎总在**输出末尾**（stack trace 末行、`FAIL`/`error:`
// 汇总行、测试的 `N passed / M failed`），只留头等于把最有用的部分丢掉。
// 参考实现：codex `utils/string/src/truncate.rs` 的 `truncate_middle_chars`（50/50 对分 + 中段标记）
// 与 `utils/output-truncation/src/lib.rs` 的 `formatted_truncate_text`（自证头：原始规模 + 总行数）。
// ---------------------------------------------------------------------------

describe('中段截断（head+tail）+ 截断自证', () => {
  it('★ 尾部内容必须留在结果里（只留头即红）', () => {
    const text = 'HEAD-MARKER\n' + 'x'.repeat(2000) + '\nFAIL: 3 tests failed\n'
    const out = truncateMiddle(text, 1000)
    expect(out).toContain('HEAD-MARKER') // 头在
    expect(out).toContain('FAIL: 3 tests failed') // ★ 尾在（结论/报错在末尾）
    expect(out).toMatch(/省略 \d+ 字符/) // 丢掉的位置有标记，且报出省略量
  })

  it('省略量按**实际保留长度**算（与正文自洽，不是按预算算）', () => {
    const text = 'a'.repeat(5000)
    const out = truncateMiddle(text, 1000)
    const omitted = Number(/省略 (\d+) 字符/.exec(out)?.[1])
    // 无换行 ⇒ 两侧都不做新行回收；正文 = 头 500 + 标记 + 尾 500
    const kept = out.replace(/\n…\[省略 \d+ 字符\]…\n/, '').length
    expect(kept + omitted).toBe(text.length)
  })

  it('两侧都尽量切在换行边界（不留半行长行）', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line-${i}`).join('\n')
    const out = truncateMiddle(lines, 200)
    expect(out.startsWith('line-0\n')).toBe(true) // 头切在整行之后
    expect(out.endsWith('line-199')).toBe(true) // 尾从整行开始（末行无换行）
  })

  it('短于限额 → 原样返回（不插标记、不贴假尾注）', () => {
    expect(truncateMiddle('short', 100)).toBe('short')
    expect(previewOf('short', 100)).toBe('short')
    expect(inlineElide('short', 100)).toBe('short') // 没超限就不该说「输出过大」
  })

  it('inlineElide 自证四件 + 反推断警示：原文规模 / 行数 / 省略量 / 下一步 / 不要推断整体', () => {
    const text = 'x'.repeat(500) + '\n' + 'y'.repeat(500) // 1001 字符 / 2 行
    const out = inlineElide(text, 200)
    expect(out).toContain('原文共 1001 字符')
    expect(out).toContain('2 行')
    expect(out).toMatch(/中段省略 \d+ 字符/)
    expect(out).toContain('offset+limit')
    expect(out).toContain('不要从这段部分输出推断整体结论')
  })

  it('确定性：同输入同输出（可重放——stub/省略是 raw 的确定函数）', () => {
    const text = 'z'.repeat(3000)
    expect(truncateMiddle(text, 500)).toBe(truncateMiddle(text, 500))
    expect(inlineElide(text, 500)).toBe(inlineElide(text, 500))
  })
})

// ---------------------------------------------------------------------------
// 截断按 **Unicode 码点**边界（2026-10-31，P2 小加固，上游 kimi `eb1205c40`）。
// 此前用 UTF-16 下标切 head/tail：一个代理对（😀 占 2 个 UTF-16 单元）会被劈成两个孤立 surrogate，
// 落进日志/终端就是乱码；本仓 `session/title.ts`、`terminal/session.ts` 早已按码点/字节边界做，
// 这里是同一份纪律补到最后一块拼图上。
// ---------------------------------------------------------------------------

const 孤立surrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('中段截断按码点边界（2026-10-31）', () => {
  it('★ 代理对不许被劈开：头/尾都切在码点边界，省略量按码点算', () => {
    const 文本 = '😀'.repeat(400) // 400 码点 / 800 UTF-16 单元
    const out = truncateMiddle(文本, 100)
    expect(out, '孤立 surrogate = 劈开了代理对').not.toMatch(孤立surrogate)
    expect((out.match(/😀/gu) ?? []).length, '头 50 + 尾 50 码点').toBe(100)
    expect(out, '省略量按码点（400 - 100）').toMatch(/省略 300 字符/)
  })

  it('★ 码点数不超限、只是 UTF-16 长度超限 ⇒ 原样返回（不假截断）', () => {
    const 文本 = '😀'.repeat(6) // 6 码点 / 12 UTF-16
    expect(truncateMiddle(文本, 10)).toBe(文本)
  })

  it('★ inlineElide 的规模/省略量同口径（码点），ASCII 行为逐字不变', () => {
    const 文本 = '😀'.repeat(300) // 300 码点
    const out = inlineElide(文本, 100)
    expect(out).not.toMatch(孤立surrogate)
    expect(out).toContain('原文共 300 字符')
    expect(out).toMatch(/中段省略 200 字符/)
    const ascii = 'a'.repeat(500)
    expect(inlineElide(ascii, 100)).toContain('原文共 500 字符')
  })
})

describe('A 级单结果预算', () => {
  it('> 限额 → 落盘文件存在 + output 变 stub（含路径）', async () => {
    const dir = await tempDir()
    const full = bigText(DEFAULT_MAX_RESULT_SIZE_CHARS + 1000)
    const item: ResultBudgetItem = { toolCallId: 'call_1', toolName: 'bash', output: full }
    await applySingleBudget(item, dir)
    expect(item.output).toContain('<persisted-output>')
    expect(String(item.output)).toContain(join(dir, 'call_1.txt'))
    expect(item.rawLen).toBeNull() // 已落盘 → 不计批预算
    const fileContent = await readFile(join(dir, 'call_1.txt'), 'utf8')
    expect(fileContent).toBe(full) // 全文落盘
  })

  it('≤ 限额 → 原样不动', async () => {
    const dir = await tempDir()
    const item = { toolCallId: 'call_1', toolName: 'bash', output: bigText(100) }
    await applySingleBudget(item, dir)
    expect(item.output).toBe(bigText(100))
    await expect(stat(join(dir, 'call_1.txt'))).rejects.toThrow()
  })

  it('无产物根 → 内联省略（无文件、仍把大头移出上下文），rawLen null 不可再压', async () => {
    const item: ResultBudgetItem = { toolCallId: 'call_1', toolName: 'bash', output: bigText(DEFAULT_MAX_RESULT_SIZE_CHARS + 1000) }
    await applySingleBudget(item, undefined)
    expect(String(item.output)).toContain('输出过大')
    expect(String(item.output)).not.toContain('Full output saved to')
    expect(item.rawLen).toBeNull()
  })

  it('Infinity（read 例外）→ 永不落盘，原样返回，rawLen null', async () => {
    const dir = await tempDir()
    const raw = bigText(200_000)
    const item: ResultBudgetItem = { toolCallId: 'call_r', toolName: 'read_file', output: raw, maxResultSizeChars: Number.POSITIVE_INFINITY }
    await applySingleBudget(item, dir)
    expect(item.output).toBe(raw)
    expect(item.rawLen).toBeNull()
  })

  it('声明更小限额（grep 20k）→ 生效更小', async () => {
    const dir = await tempDir()
    const item = { toolCallId: 'call_g', toolName: 'grep', output: bigText(30_000), maxResultSizeChars: 20_000 }
    await applySingleBudget(item, dir)
    expect(String(item.output)).toContain('<persisted-output>')
  })

  it('string 换行多的内容 measure 用序列化长度（I2：换行转义使其比 raw 大，触发预算更早）', async () => {
    const dir = await tempDir()
    // raw 40k < 限额 50k，但每个换行 JSON 转义 \n 使序列化 ~60k > 限额 → 触发落盘
    const raw = 'a\n'.repeat(20_000) // raw 长 40k
    const item = { toolCallId: 'call_nl', toolName: 'bash', output: raw }
    await applySingleBudget(item, dir)
    expect(String(item.output)).toContain('<persisted-output>')
  })
})

describe('B 级每批聚合预算', () => {
  it('各自 < A 限额但总和超批限额 → 最大者落盘转 stub', async () => {
    const dir = await tempDir()
    // 每个 60k（< 50k？不——用各自 <50k 但求和 >200k：5 个 45k = 225k）
    const items = Array.from({ length: 5 }, (_, i) => ({
      toolCallId: `call_${i}`,
      toolName: 'bash',
      output: bigText(45_000),
    }))
    const outputs = await budgetTurn(items, dir)
    // 至少一个被落盘转 stub（否则总和 225k > 200k 无法收）
    const stubbed = outputs.filter((o) => String(o).startsWith('<persisted-output>'))
    expect(stubbed.length).toBeGreaterThanOrEqual(1)
    // 且仍有 raw 保留（未全压）
    const raw = outputs.filter((o) => !String(o).startsWith('<persisted-output>'))
    expect(raw.length).toBeGreaterThan(0)
  })

  it('总和 ≤ 批限额 → 全保留不落盘', async () => {
    const dir = await tempDir()
    const items = Array.from({ length: 3 }, (_, i) => ({
      toolCallId: `call_${i}`,
      toolName: 'bash',
      output: bigText(10_000),
    }))
    const outputs = await budgetTurn(items, dir)
    expect(outputs.every((o) => !String(o).startsWith('<persisted-output>'))).toBe(true)
  })

  it('无产物根 → 仅 A 级各自主限（每项 ≤ 限额），批聚合需产物根（spec §7 诚实语义）', async () => {
    const items = Array.from({ length: 5 }, (_, i) => ({
      toolCallId: `call_${i}`,
      toolName: 'bash',
      output: bigText(45_000),
    }))
    const outputs = await budgetTurn(items, undefined)
    for (const o of outputs) {
      expect(String(o).length).toBeLessThan(DEFAULT_MAX_RESULT_SIZE_CHARS) // A 保证每项 ≤ 限额
    }
  })

  it('产物根 mkdir 失败（dir 是已有文件）→ 整批退化 A-only：超限项内联省略有界，无 stub、无全量泄漏（D1）', async () => {
    const dir = await tempDir()
    const blocker = join(dir, 'not-a-dir')
    await writeFile(blocker, 'x', 'utf8') // 让 mkdir(blocker) 失败 → budgetTurn 退化
    const items = Array.from({ length: 6 }, (_, i) => ({
      toolCallId: `call_${i}`,
      toolName: 'bash',
      output: bigText(45_000),
    }))
    const outputs = await budgetTurn(items, blocker)
    for (const o of outputs) {
      expect(String(o).length).toBeLessThan(DEFAULT_MAX_RESULT_SIZE_CHARS + 500) // 每项有界（含超限被内联的）
      expect(String(o)).not.toContain('<persisted-output>') // 无 stub（没落盘）
      expect(String(o)).not.toContain('Full output saved to')
    }
  })
})

describe.skipIf(!有可用POSIX壳())('dispatch 集成（bash 超限 → 事件存 stub + 文件可续读）', () => {
  it('bash 真实超限输出 → tool/result output 是 stub + 溢出文件存在且 read_file 可读回全文', async () => {
    const dir = await tempDir()
    const resultsRoot = join(dir, 'tool-results')
    let i = 0
    const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
      { toolCalls: [{ id: 'call_big', type: 'function' as const, name: 'bash', arguments: JSON.stringify({ command: `head -c 60000 < /dev/zero | tr '\\0' 'x'` }) }] },
      { content: '输出大已截断' },
    ]
    const fetch = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetch as unknown as typeof fetch)
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    await runner.run({
      prompt: '跑个长命令',
      sessionId: 's1', logFile, llm, decision,
      tools: [bashTool],
      toolResultsDir: resultsRoot,
    })

    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent).toBeDefined()
    if (resultEvent && resultEvent.type === 'tool/result') {
      const output = resultEvent.output
      expect(typeof output).toBe('string')
      expect(String(output)).toContain('<persisted-output>')
      const m = String(output).match(/saved to: ([^\n]+)/)
      expect(m).toBeTruthy()
      // 产物根按 sessionId 嵌套（防跨会话 toolCallId 覆盖）
      expect(m![1]!.trim()).toContain(join(resultsRoot, 's1'))
      // 溢出文件真实落盘，内容 = 全文（模型可 read_file 续读）
      const filePath = m![1]!.trim()
      const full = await readFile(filePath, 'utf8')
      expect(full.length).toBeGreaterThan(50_000)
      // 事件存 stub（有界）→ 重放同态（再 restore 仍 stub）
      const log2 = await EventLog.restore(logFile)
      const out2 = log2.snapshot().find((e) => e.type === 'tool/result')
      expect(out2 && out2.type === 'tool/result' ? out2.output : '').toBe(output)
    }
    await decision.fiber.dispose()
  }, 20_000)

  it('★ 退出码语义**不过结果预算**：正文被换成 stub，事件上的 exitSemantics 仍在（G2-20 自审修正）', async () => {
    // 真洞形态：`npx jest 2>&1 | diff - tests/baseline.txt` —— 命中验证模式、末段 diff 的 1 = 有差异、
    // 输出超 50k ⇒ 正文被预算换成 stub。若「否定退出码」只挂在正文形状上，判定器会把 stub 看成
    // 「不是 error ⇒ 通过」→ 假通过。语义必须与 images 同样**不过预算**。
    const dir = await tempDir()
    const bigTool: Tool = {
      name: 'big_negative',
      readOnly: true,
      description: '测试用：超长正文 + 否定退出码语义',
      parameters: { type: 'object', properties: {} },
      run: async () => ({
        kind: 'success',
        output: 'x'.repeat(60_000),
        exitSemantics: { code: 1, label: '有差异（diff 退出码 1）' },
      }),
    }
    let i = 0
    const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
      { toolCalls: [{ id: 'call_neg', type: 'function' as const, name: 'big_negative', arguments: '{}' }] },
      { content: '收到' },
    ]
    const fetch = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetch as unknown as typeof fetch)
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    await runner.run({
      prompt: '跑',
      sessionId: 's1', logFile, llm, decision,
      tools: [bigTool],
      toolResultsDir: join(dir, 'tool-results'),
    })

    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent).toBeDefined()
    if (resultEvent && resultEvent.type === 'tool/result') {
      expect(typeof resultEvent.output).toBe('string') // 正文确实被预算改写了（stub）
      expect(String(resultEvent.output)).toContain('<persisted-output>')
      expect(resultEvent.exitSemantics).toEqual({ code: 1, label: '有差异（diff 退出码 1）' }) // 语义没被改写
    }
    await decision.fiber.dispose()
  }, 20_000)

  it('★ 后置钩子把结果拦成 error 时，exitSemantics 一并丢掉（不许出现 {error}+语义 的自相矛盾组合）', async () => {
    const dir = await tempDir()
    const negativeTool: Tool = {
      name: 'neg_blocked',
      readOnly: true,
      description: '测试用：返回否定语义，但会被后置钩子拦下',
      parameters: { type: 'object', properties: {} },
      run: async () => ({ kind: 'success', output: '正文', exitSemantics: { code: 1, label: '无匹配' } }),
    }
    let i = 0
    const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
      { toolCalls: [{ id: 'call_b', type: 'function' as const, name: 'neg_blocked', arguments: '{}' }] },
      { content: '收到' },
    ]
    const fetch = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetch as unknown as typeof fetch)
    const decision = new Context()
    // 后置钩子把它们拦成 block（今天仓内无此消费者，但决策点是对外扩展面 ⇒ 组合形态必须自洽）
    decision.on('tools/post-execute', async (_result, next) => {
      await next()
      return { kind: 'block' as const, feedback: '后置诊断拦下' }
    })
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    await runner.run({ prompt: '跑', sessionId: 's1', logFile, llm, decision, tools: [negativeTool] })

    const log = await EventLog.restore(logFile)
    const ev = log.snapshot().find((e) => e.type === 'tool/result')
    expect(ev, '要有 tool/result').toBeDefined()
    if (ev && ev.type === 'tool/result') {
      expect(JSON.stringify(ev.output)).toContain('后置诊断拦下')
      expect(ev.exitSemantics, '拦成 error 就不是「否定答案」了').toBeUndefined()
    }
    await decision.fiber.dispose()
  }, 20_000)

  it('★ 假绿证据**不过结果预算**：正文被换成 stub，事件上的 falseGreen 仍在（G5-48 / P0-04）', async () => {
    // 真洞形态：`npx vitest run --passWithNoTests | tail -5` —— 一条测试都没匹配到也退 0，
    // 输出自称「No test files found」。若「零用例」只挂在正文形状上，超 50k 的正文会被预算换成
    // stub ⇒ 完成门把「什么都没验」重新看成「验过了」。证据必须与 images/exitSemantics 同样不过预算。
    const dir = await tempDir()
    const bigFalseGreenTool: Tool = {
      name: 'big_false_green',
      readOnly: true,
      description: '测试用：超长正文 + 假绿证据',
      parameters: { type: 'object', properties: {} },
      run: async () => ({
        kind: 'success',
        output: `${'x'.repeat(60_000)}\nNo test files found, exiting with code 0`,
        falseGreen: { declaration: 'vitest-no-test-files', sample: 'No test files found, exiting with code 0' },
      }),
    }
    let i = 0
    const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
      { toolCalls: [{ id: 'call_fg', type: 'function' as const, name: 'big_false_green', arguments: '{}' }] },
      { content: '收到' },
    ]
    const fetch = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetch as unknown as typeof fetch)
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    await runner.run({
      prompt: '跑',
      sessionId: 's1', logFile, llm, decision,
      tools: [bigFalseGreenTool],
      toolResultsDir: join(dir, 'tool-results'),
    })

    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent).toBeDefined()
    if (resultEvent && resultEvent.type === 'tool/result') {
      expect(String(resultEvent.output), '正文确实被预算改写（stub）').toContain('<persisted-output>')
      expect(resultEvent.falseGreen, '证据没被预算改写').toEqual({
        declaration: 'vitest-no-test-files',
        sample: 'No test files found, exiting with code 0',
      })
    }
    await decision.fiber.dispose()
  }, 20_000)

  it('★ 后置钩子把结果拦成 error 时，falseGreen 一并丢掉（不许 {error}+假绿 的自相矛盾组合）', async () => {
    const dir = await tempDir()
    const falseGreenTool: Tool = {
      name: 'fg_blocked',
      readOnly: true,
      description: '测试用：返回假绿证据，但会被后置钩子拦下',
      parameters: { type: 'object', properties: {} },
      run: async () => ({
        kind: 'success',
        output: 'No test files found, exiting with code 0',
        falseGreen: { declaration: 'vitest-no-test-files', sample: 'No test files found, exiting with code 0' },
      }),
    }
    let i = 0
    const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
      { toolCalls: [{ id: 'call_fgb', type: 'function' as const, name: 'fg_blocked', arguments: '{}' }] },
      { content: '收到' },
    ]
    const fetch = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetch as unknown as typeof fetch)
    const decision = new Context()
    decision.on('tools/post-execute', async (_result, next) => {
      await next()
      return { kind: 'block' as const, feedback: '后置诊断拦下' }
    })
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    await runner.run({ prompt: '跑', sessionId: 's1', logFile, llm, decision, tools: [falseGreenTool] })

    const log = await EventLog.restore(logFile)
    const ev = log.snapshot().find((e) => e.type === 'tool/result')
    expect(ev, '要有 tool/result').toBeDefined()
    if (ev && ev.type === 'tool/result') {
      expect(JSON.stringify(ev.output)).toContain('后置诊断拦下')
      expect(ev.falseGreen, '拦成 error 就不是「零用例声明」了').toBeUndefined()
    }
    await decision.fiber.dispose()
  }, 20_000)
})

// ---------------------------------------------------------------------------
// 空产物归一化（`spec/tool-loop.md` 决策 2 演进）——**写入边界**：保证落进 `tool/result` 的
// `output` 一定非空。理由是日志即真相：真相里不该有「内容缺失」这种不可判读的形态
// （`JSON.stringify` 会把 `output: undefined` 整个丢掉，折出来的 tool 消息就没有 `content`）。
// 投影侧另有一道守卫（`to-llm.test.ts`）兜住本笔之前已落盘的旧日志。
// ---------------------------------------------------------------------------

describe('空产物归一化 → 写入边界（budgetTurn）', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['空字符串', ''],
    ['纯空白字符串', '   '],
  ])('output = %s ⇒ 返回带工具名的占位文案（不再是 undefined/空）', async (_label, output) => {
    const out = await budgetTurn([{ toolCallId: 'c1', toolName: 'read_file', output }], undefined)
    expect(out[0]).toBe('（read_file 没有返回内容）')
  })

  it('有图无文字 ⇒ 用「结果在随附的图片里」的文案（对齐 claudecode「非文本块算非空」）', async () => {
    const out = await budgetTurn(
      [{ toolCallId: 'c1', toolName: 'screenshot', output: undefined, images: [{ dataUrl: 'data:image/png;base64,AA' }] }],
      undefined,
    )
    expect(String(out[0])).toContain('screenshot')
    expect(String(out[0])).toContain('图片')
  })

  // 反向对照：这些**不是空**——空集是信息（「匹配 0 条」），不该被通道吃掉
  it.each([
    ['0', 0],
    ['false', false],
    ['空数组 []', []],
    ['空对象 {}', {}],
  ])('反例：output = %s 原样返回', async (_label, output) => {
    const out = await budgetTurn([{ toolCallId: 'c1', toolName: 'glob', output }], undefined)
    expect(out[0]).toEqual(output)
  })

  it('归一化发生在**预算之前**：空产物不会以 len=0 混过 A 级（落盘路径也拿得到占位文案）', async () => {
    const dir = await tempDir()
    // 声明一个极小限额 + 一个会被当空判定的产物 → 若归一化晚于预算，len=0 会让它原样穿过
    const out = await budgetTurn(
      [{ toolCallId: 'c1', toolName: 'bash', output: '', maxResultSizeChars: 1 }],
      dir,
    )
    expect(typeof out[0]).toBe('string')
    expect(String(out[0])).toContain('bash')
  })
})

// ---------------------------------------------------------------------------
// 全局上限旋钮（issue #42，`DALUO_TOOL_RESULT_MAX_CHARS`）：50_000 此前写死在
// `effectiveResultLimit` 里，小窗口模型 / 长会话没有任何旋钮。
// 判据两半：**被真的读**（env=8000 时同一条 20k 输出变 stub，缺省下不变）+
// **坏值 fail loud**（静默退回缺省会让「我明明设了 8000」变成查不出的悬案）。
// ---------------------------------------------------------------------------

describe('单结果预算的全局上限旋钮（resultLimitFromEnv）', () => {
  it('缺省 50_000 / 合法值原样 / 坏值 fail loud（不是静默取缺省）', () => {
    expect(resultLimitFromEnv({})).toBe(DEFAULT_MAX_RESULT_SIZE_CHARS)
    expect(resultLimitFromEnv({ [RESULT_LIMIT_ENV]: '' })).toBe(DEFAULT_MAX_RESULT_SIZE_CHARS)
    expect(resultLimitFromEnv({ [RESULT_LIMIT_ENV]: '8000' })).toBe(8000)
    for (const bad of ['abc', '0', '-1', '1.5', '8k']) {
      // 锚独有半句 = 旋钮名本身（通用 'invalid' 会让别的旋钮的报错也满足这条）
      expect(() => resultLimitFromEnv({ [RESULT_LIMIT_ENV]: bad }), `坏值 ${bad}`).toThrow(RESULT_LIMIT_ENV)
    }
  })

  it('effectiveResultLimit 第二参是**上限**：min(声明, 全局)；Infinity 仍是例外', () => {
    expect(effectiveResultLimit(undefined, 8000)).toBe(8000)
    expect(effectiveResultLimit(1_000_000, 8000)).toBe(8000)
    expect(effectiveResultLimit(2_000, 8000)).toBe(2_000) // 工具声明更小仍优先
    expect(effectiveResultLimit(Number.POSITIVE_INFINITY, 8000)).toBe(Number.POSITIVE_INFINITY)
  })
})

describe.skipIf(!有可用POSIX壳())('dispatch 真的读这个旋钮（issue #42 端到端）', () => {
  /** 跑一轮：模型调一次 bash，产 20_000 字符；返回 `tool/result` 事件上的 output。 */
  async function 跑一轮20k(dir: string): Promise<string> {
    let i = 0
    const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
      { toolCalls: [{ id: 'call_20k', type: 'function' as const, name: 'bash', arguments: JSON.stringify({ command: `head -c 20000 < /dev/zero | tr '\\0' 'x'` }) }] },
      { content: '收到' },
    ]
    const fetch = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    try {
      await new AgentRunner().run({
        prompt: '跑个 20k 输出',
        sessionId: 's1', logFile, decision,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetch as unknown as typeof fetch),
        tools: [bashTool],
        toolResultsDir: join(dir, 'tool-results'),
      })
    } finally {
      await decision.fiber.dispose()
    }
    const log = await EventLog.restore(logFile)
    const e = log.snapshot().find((x) => x.type === 'tool/result')
    return e?.type === 'tool/result' ? String(e.output) : ''
  }

  it('env=8000 ⇒ 20k 输出变 stub 且原文落盘；同一条命令在缺省 50_000 下原样留在正文', async () => {
    const 宽 = await tempDir()
    const 紧 = await tempDir()

    // 阴性对照（缺了它，「8000 下变 stub」可能只是「20k 本来就超 50k」）
    const 宽输出 = await 跑一轮20k(宽)
    expect(宽输出, '缺省 50_000 下 20k 不该被裁').not.toContain('<persisted-output>')
    expect(宽输出.length).toBeGreaterThanOrEqual(20_000)

    process.env[RESULT_LIMIT_ENV] = '8000'
    let 紧输出: string
    try {
      紧输出 = await 跑一轮20k(紧)
    } finally {
      delete process.env[RESULT_LIMIT_ENV]
    }
    expect(紧输出).toContain('<persisted-output>')
    const m = 紧输出.match(/saved to: ([^\n]+)/)
    expect(m, 'stub 必须给出可续读的产物路径').toBeTruthy()
    const 全文 = await readFile(m![1]!.trim(), 'utf8')
    expect(全文.length, '原文一字不少地落在产物文件里').toBeGreaterThanOrEqual(20_000)
  }, 30_000)
})
