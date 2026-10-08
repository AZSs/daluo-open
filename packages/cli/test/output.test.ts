import { describe, expect, it } from 'vitest'

import {
  DEFAULT_OUTPUT_FORMAT,
  OUTPUT_FORMATS,
  buildResultPayload,
  isStructuredFormat,
  ndjsonLine,
  parseOutputFormat,
} from '../src/output.ts'

/**
 * `--output-format` 的**纯函数面**（spec/cli-structured-output.md）。
 *
 * 为什么单独立一份而不并进 e2e：`parseOutputFormat` / `buildResultPayload` 的口径
 * （缺省档、非法值必须抛、`is_error` 与退出码同源、`turns`/`usage` 有才带）是**判定**，
 * 真子进程那条只证明「接线对了」，证明不了这几格边界。
 */

describe('parseOutputFormat：三档 + 缺省 + 非法值 fail loud', () => {
  it('缺省（undefined）⇒ text（老档不动）', () => {
    expect(parseOutputFormat(undefined)).toBe('text')
    expect(DEFAULT_OUTPUT_FORMAT).toBe('text')
  })

  it('三档逐值原样返回（OUTPUT_FORMATS 是唯一清单，usage 文案也据它）', () => {
    expect([...OUTPUT_FORMATS]).toEqual(['text', 'json', 'stream-json'])
    for (const f of OUTPUT_FORMATS) expect(parseOutputFormat(f)).toBe(f)
  })

  it('★ 非法值抛错、不静默退化成 text（静默退化 ⇒ 脚本静默拿到人读文本，最难自查的一类失败）', () => {
    expect(() => parseOutputFormat('yaml')).toThrow(/output-format/)
    expect(() => parseOutputFormat('')).toThrow(/output-format/)
    // 大小写不宽容：`JSON` 不是本仓的档位名（宽容化会让「写错的档」看起来能用）
    expect(() => parseOutputFormat('JSON')).toThrow(/output-format/)
  })
})

describe('isStructuredFormat：只有 text 不结构化', () => {
  it('text ⇒ false（stdout 保持现状）；json / stream-json ⇒ true（stdout 让给结构化数据）', () => {
    expect(isStructuredFormat('text')).toBe(false)
    expect(isStructuredFormat('json')).toBe(true)
    expect(isStructuredFormat('stream-json')).toBe(true)
  })
})

describe('buildResultPayload：result 对象（spec §2）', () => {
  const base = { sessionId: 's-1', logFile: '/tmp/s-1.jsonl', reply: '干完了。', durationMs: 12 }

  it('★ 无 stopReason ⇒ subtype=success / is_error=false / 不带 stop_reason', () => {
    const p = buildResultPayload(base)
    expect(p.type).toBe('result')
    expect(p.subtype).toBe('success')
    expect(p.is_error).toBe(false)
    expect('stop_reason' in p).toBe(false)
    expect(p.session_id).toBe('s-1')
    expect(p.log_file).toBe('/tmp/s-1.jsonl')
    expect(p.result).toBe('干完了。')
    expect(p.duration_ms).toBe(12)
  })

  it('★ 非成功档 ⇒ subtype=stopReason / is_error=true / stop_reason 同值', () => {
    const p = buildResultPayload({ ...base, stopReason: 'budget-turns' })
    expect(p.subtype).toBe('budget-turns')
    expect(p.is_error).toBe(true)
    expect(p.stop_reason).toBe('budget-turns')
  })

  it('★ plan-submitted 是唯一算成功的档（`G9-03` 的口径）⇒ is_error=false（is_error 与退出码同源，不是「非 success 即错」）', () => {
    const p = buildResultPayload({ ...base, stopReason: 'plan-submitted' })
    expect(p.subtype).toBe('plan-submitted')
    expect(p.is_error).toBe(false)
    expect(p.stop_reason).toBe('plan-submitted')
  })

  it('其余非成功档一律 is_error=true（与 errors.ts 的 STOP_REASON_EXIT_CODES 同源）', () => {
    for (const r of ['goal-incomplete', 'repeat-loop', 'compaction-failed'] as const) {
      expect(buildResultPayload({ ...base, stopReason: r }).is_error).toBe(true)
    }
  })

  it('turns / usage：有才带，不编造（对齐 run 的既有口径）', () => {
    expect('turns' in buildResultPayload(base)).toBe(false)
    expect('usage' in buildResultPayload(base)).toBe(false)
    const p = buildResultPayload({ ...base, turns: 3, usage: { promptTokens: 5, completionTokens: 5 } })
    expect(p.turns).toBe(3)
    expect(p.usage).toEqual({ promptTokens: 5, completionTokens: 5 })
  })
})

describe('ndjsonLine：一行一条，绝不含内嵌换行', () => {
  it('★ 值里带换行的字符串被转义 ⇒ 输出只有一个 `\\n`（在末尾）', () => {
    const line = ndjsonLine({ a: '第一行\n第二行' })
    expect(line.endsWith('\n')).toBe(true)
    expect(line.split('\n').length).toBe(2) // 尾换行 + 中间无换行
    expect(JSON.parse(line)).toEqual({ a: '第一行\n第二行' })
  })

  it('一行可原样 parse 回来（round-trip）——`json`/`stream-json` 两条通道的共同前提', () => {
    const ev = { sessionId: 's', seq: 1, ts: '2026-09-29T00:00:00.000Z', type: 'message/user', content: '问' }
    expect(JSON.parse(ndjsonLine(ev))).toEqual(ev)
  })
})
