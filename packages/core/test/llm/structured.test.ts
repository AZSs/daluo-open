import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { LlmClient } from '../../src/llm/client.ts'
import { LlmStructuredError, completeStructured, jsonCandidates, parseStructured, stripJsonFence } from '../../src/llm/structured.ts'

/**
 * 结构化输出（R12；spec/llm-structured.md）。
 *
 * 判据重心：①解析层**不抛**且原因里带字段路径（排障用）；②`completeStructured` 的重试**真的把校验
 * 错误回喂**了（只重发同一请求等于赌随机性）；③失败**抛 typed error** 而不是回 undefined。
 */

/** 造一个把给定回复按顺序吐出来的 LlmClient（`complete` 被替换，不发网络）。 */
function 假Llm(回复: readonly string[]): { llm: LlmClient; 见过的请求: { role: string; content: string }[][] } {
  const 见过的请求: { role: string; content: string }[][] = []
  let i = 0
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' })
  ;(llm as unknown as { complete: unknown }).complete = async (messages: { role: string; content: string }[]) => {
    见过的请求.push(messages.map((m) => ({ role: m.role, content: m.content })))
    const content = 回复[Math.min(i, 回复.length - 1)]!
    i += 1
    return { content, finishReason: 'stop' }
  }
  return { llm, 见过的请求 }
}

describe('stripJsonFence（全仓唯一实现）', () => {
  it('★ 剥 ```json / ``` 围栏；裸 JSON 原样；只写开围栏也能剥；内容含反引号不崩', () => {
    expect(stripJsonFence('```json\n{"a":1}\n```')).toBe('{"a":1}')
    expect(stripJsonFence('```\n{"a":1}\n```')).toBe('{"a":1}')
    expect(stripJsonFence('  {"a":1}  ')).toBe('{"a":1}')
    expect(stripJsonFence('```json\n{"a":1}')).toBe('{"a":1}')
    expect(stripJsonFence('```JSON\n{"a":1}\n```'), '大小写不敏感').toBe('{"a":1}')
    // **它不是 JSON 提取器**：围栏之外的散文原样留着（所以"我说：{…}"这种仍会被判非法 JSON）。
    // 这是有意的边界——让"从散文里猜 JSON"进基座，等于把"模型没说人话"变成静默成功。
    // 剥掉的只是三个反引号本身，**围栏占位留下的空行仍在**（`JSON.parse` 不在乎首尾空白）
    expect(stripJsonFence('我说：\n```json\n{"a":1}\n```')).toBe('我说：\n\n{"a":1}')
  })
})

describe('parseStructured（不抛：失败由调用方处置）', () => {
  const schema = z.object({ outcome: z.enum(['approve', 'deny', 'review']), reason: z.string().optional() })

  it('★ 合法 → ok，且**回的是校验后的值**（zod 的 trim/默认值都生效）', () => {
    const r = parseStructured('{"outcome":"deny","reason":"危险"}', schema)
    expect(r.ok).toBe(true)
    expect(r.ok ? r.value : null).toEqual({ outcome: 'deny', reason: '危险' })
  })

  it('★ schema 不符 → ok:false，且原因里带**字段路径**（排障要能一眼看出哪个字段）', () => {
    const r = parseStructured('{"outcome":"DENY"}', schema)
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.原因).toContain('outcome')
  })

  it('★ 非法 JSON → ok:false（不抛）；**原文截断**（不能把几千字模型输出整段进日志）', () => {
    expect(parseStructured('这不是 JSON', schema).ok).toBe(false)
    const 长 = `不是 JSON ${'x'.repeat(5000)}`
    const r = parseStructured(长, schema)
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.原文.length, '原文要截断').toBeLessThanOrEqual(201)
  })
})

describe('候选档位（`P1-53`）：放宽到哪一档由**角色风险面**定，不是全局放宽', () => {
  const schema = z.object({ outcome: z.enum(['approve', 'deny', 'review']), reason: z.string().optional() })
  /** 真实失败形态：模型先给围栏 JSON，再补一句解释（`JSON.parse` 整段必然炸）。 */
  const 围栏加解释 = '```json\n{"outcome":"review","reason":"风险不确定"}\n```\n\n这条我判 review，因为要看运行时再定。'
  const 期望 = { outcome: 'review', reason: '风险不确定' }

  it('★ **缺省档（仅整段）解不出**「围栏 + 后置解释」——这是有意保留的边界，不是缺陷', () => {
    // 为什么不能默认放宽：guardian 的 prompt **自带格式示例**（`{"outcome":"approve"|…}`）。
    // 模型把示例复述一遍再给结论时，任何「从正文里取 JSON」的策略都可能取到示例里的 approve
    // ⇒ 安全闸静默放行。所以缺省档只认「整段就是 JSON」。
    expect(parseStructured(围栏加解释, schema).ok).toBe(false)
  })

  it('★ `含围栏` 档解得出（council 席位靠它；此前这段逻辑是手抄的，且比共用实现更宽）', () => {
    const r = parseStructured(围栏加解释, schema, { 候选: '含围栏' })
    expect(r.ok).toBe(true)
    expect(r.ok ? r.value : null).toEqual(期望)
  })

  it('★ 围栏块内容与整段一致时**不重复试**（去重：`jsonCandidates` 只给一个候选）', () => {
    expect(jsonCandidates('```json\n{"a":1}\n```', '含围栏')).toEqual(['{"a":1}'])
    // 有后置解释时才多出第二个候选（整段 / 围栏块）
    expect(jsonCandidates(围栏加解释, '含围栏')).toHaveLength(2)
    expect(jsonCandidates(围栏加解释), '缺省档只有整段').toHaveLength(1)
  })

  it('★ 失败原因取**信息量最大**那条：多候选时 schema 路径优先于「不是合法 JSON」', () => {
    // 整段黏了「解释」⇒ JSON.parse 炸；围栏块 ⇒ schema 不符（outcome 取值非法）。
    // 报后者才指得出「改哪儿」；报「不是合法 JSON」等于让调用方去猜。
    const r = parseStructured('```json\n{"outcome":"DENY"}\n```\n解释', schema, { 候选: '含围栏' })
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.原因, '字段路径').toContain('outcome')
    expect(r.ok ? '' : r.原因, '试了几个候选').toContain('试了 2 个候选位置')
    // 全都不是 JSON 时退回到那句话（没有 schema 路径可报）
    const 非Json = parseStructured('这不是 JSON', schema)
    expect(非Json.ok ? '' : 非Json.原因).toContain('不是合法 JSON')
  })

  it('★ 回归：原本能解的三形态照样能解（两档都试）', () => {
    for (const 档 of ['仅整段', '含围栏'] as const) {
      expect(parseStructured('{"outcome":"deny"}', schema, { 候选: 档 }).ok).toBe(true)
      expect(parseStructured('```json\n{"outcome":"deny"}\n```', schema, { 候选: 档 }).ok).toBe(true)
      expect(parseStructured('```json\n{"outcome":"deny"}', schema, { 候选: 档 }).ok, '只写开围栏').toBe(true)
    }
  })
})

describe('completeStructured（调用 + 校验 + 回喂重试）', () => {
  const schema = z.object({ n: z.number() })

  it('★ 一次就中 ⇒ 只调一次 LLM', async () => {
    const { llm, 见过的请求 } = 假Llm(['{"n":7}'])
    const r = await completeStructured(llm, [{ role: 'user', content: '给个数' }], { schema })
    expect(r.value).toEqual({ n: 7 })
    expect(见过的请求.length, '不重试').toBe(1)
  })

  it('★ 先坏后好 ⇒ 重试一次，且**重试请求里带纠正消息**（把错误与原文回喂）', async () => {
    // 第一次是**合法 JSON 但形状不对**（`n` 是字符串）——这才是重试真正要救的场景；
    // 若第一次是"散文套 JSON"，那连 JSON 都解析不出来（stripJsonFence 不做提取，见上）
    const { llm, 见过的请求 } = 假Llm(['{"n":"七"}', '{"n":7}'])
    const r = await completeStructured(llm, [{ role: 'user', content: '给个数' }], { schema })
    expect(r.value).toEqual({ n: 7 })
    expect(见过的请求.length, '一共两次').toBe(2)
    const 第二次 = 见过的请求[1]!
    expect(第二次.length, '原对话 + 两条纠正').toBe(3)
    expect(第二次[1], '回喂它上一轮的原文').toMatchObject({ role: 'assistant', content: '{"n":"七"}' })
    expect(第二次[2]!.content, '再带上校验错误').toContain('上一次的输出不合法')
    expect(第二次[2]!.content, '错误里要指出是哪个字段').toContain('n')
  })

  it('★ 两次都坏 ⇒ 抛 `LlmStructuredError`（带原文与调用次数），**不回 undefined**', async () => {
    const { llm, 见过的请求 } = 假Llm(['坏', '还是坏'])
    await expect(completeStructured(llm, [{ role: 'user', content: 'x' }], { schema })).rejects.toBeInstanceOf(LlmStructuredError)
    expect(见过的请求.length).toBe(2)
    const { llm: llm2 } = 假Llm(['坏'])
    const err = await completeStructured(llm2, [{ role: 'user', content: 'x' }], { schema, retries: 0 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LlmStructuredError)
    expect((err as LlmStructuredError).调用次数, 'retries:0 ⇒ 只试一次').toBe(1)
    expect((err as LlmStructuredError).原文).toBe('坏')
    expect((err as LlmStructuredError).message, '错误信息要能直接看懂并排障').toContain('坏')
  })

  it('★ 围栏包裹的回复照收（调用方不必自己剥）', async () => {
    const { llm } = 假Llm(['```json\n{"n":3}\n```'])
    expect((await completeStructured(llm, [{ role: 'user', content: 'x' }], { schema })).value).toEqual({ n: 3 })
  })
})
