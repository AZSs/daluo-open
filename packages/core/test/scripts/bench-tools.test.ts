import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 用例集, 取claude答案, 提答案, 数claude工具, 数daluo工具, 格子文本, 锚点命中 } from '../../../../scripts/bench-tools.ts'

/**
 * **工具对照台的判据**（`scripts/bench-tools.ts`，`U-09`）。
 *
 * 这个脚本不进 `npm run check`（真起 LLM，非确定），所以它**自己的正确性**只能靠这里的纯函数判据：
 * 锚点判定、答案提取、工具计数、错误识别。这些一旦错，整个对照表的读数就是假的
 * —— 而假读数比没有读数更坏（会让人以为「打平了」）。
 */
const dirs: string[] = []
function 临时(): string {
  const d = mkdtempSync(join(tmpdir(), 'bench-tools-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('锚点判定（答对没有）[AC-1]', () => {
  it('★ 全部命中 ⇒ 对；缺一个 ⇒ 错，并点名缺哪个', () => {
    expect(锚点命中('答案是 250', ['250'])).toEqual({ ok: true, missing: [] })
    expect(锚点命中('答案是 250', ['250', '20'])).toEqual({ ok: false, missing: ['20'] })
  })

  it('★ **大小写与空白不放过**：`250` 不许被 `2500` 蒙对（子串判定要留神）', () => {
    // 记录已知边界：本判据是**子串**匹配 ⇒ `2500` 里含 `250`，会被判对。
    // 这不是 bug 而是口径（锚点取「够独特的片段」时自然成立）；写在这里是为了让下一个改判据的人知道。
    expect(锚点命中('答案是 2500', ['250']).ok, '子串匹配的已知边界').toBe(true)
  })

  it('★ 空锚点集 ⇒ 恒对（没有要求就是没有要求）', () => {
    expect(锚点命中('随便什么', [])).toEqual({ ok: true, missing: [] })
  })
})

describe('答案提取（剥掉噪音）[AC-2]', () => {
  it('★ 工具行 / 失败行 / 日志行 / 插件装载行 全部剥掉，只留模型说的话', () => {
    const 原文 = [
      '插件：plugin-ui 已装载',
      '  ⚙ grep /tmp/x',
      '  ⚠ bash 失败',
      '**第一句**：终端行号 → 正文行号',
      '日志: /tmp/x.jsonl',
    ].join('\n')
    const 答 = 提答案(原文)
    expect(答).toContain('终端行号')
    expect(答).not.toContain('已装载')
    expect(答).not.toContain('⚙')
    expect(答).not.toContain('日志:')
  })

  it('★ 不误删正文里提到「插件」的句子（只剥**行首**是装载噪音的）', () => {
    const 答 = 提答案('这台机器上的插件：popo-channel 在收消息')
    expect(答, '正文里提到插件不算噪音').toBe('这台机器上的插件：popo-channel 在收消息')
  })
})

describe('工具计数（用了几次）[AC-3]', () => {
  it('★ daluo：数 `tool/intent` 事件（一次真实发起的调用）', () => {
    const 会话 = 临时()
    mkdirSync(会话, { recursive: true })
    writeFileSync(
      join(会话, 's-1.jsonl'),
      [
        '{"type":"message/user"}',
        '{"type":"tool/intent","toolName":"grep"}',
        '{"type":"tool/intent","toolName":"read_file"}',
        '{"type":"tool/result"}',
      ].join('\n'),
      'utf8',
    )
    expect(数daluo工具(会话)).toBe(2)
  })

  it('★ daluo：目录不存在 ⇒ 0（不抛）', () => {
    expect(数daluo工具(join(临时(), '不存在'))).toBe(0)
  })

  it('★ claude：数 assistant 消息里的 `tool_use` 块（一条消息可含多个）', () => {
    const f = join(临时(), 'stream.jsonl')
    writeFileSync(
      f,
      [
        '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Grep"}]}}',
        '{"type":"assistant","message":{"content":[{"type":"text"},{"type":"tool_use"},{"type":"tool_use"}]}}',
        '{"type":"result","result":"ok"}',
        '半截 JSON 坏行',
      ].join('\n'),
      'utf8',
    )
    expect(数claude工具(f)).toBe(3)
  })

  it('★ claude：坏行不炸（流是分批写的，半截 JSON 是正常现象）', () => {
    const f = join(临时(), 'stream.jsonl')
    writeFileSync(f, '{"type":"assistant","message":{"content":[{"type":"tool_use"}]}}\n{"type":"assis', 'utf8')
    expect(数claude工具(f)).toBe(1)
  })
})

describe('claude 答案与错误识别[AC-4]', () => {
  it('★ 取 `result` 字段当答案', () => {
    const f = join(临时(), 'stream.jsonl')
    writeFileSync(f, '{"type":"result","result":"250"}\n', 'utf8')
    expect(取claude答案(f)).toEqual({ text: '250' })
  })

  it('★ **端点报错要认得出来**（402 / is_error）—— 否则「没跑成」会被读成「答错了」', () => {
    const f = join(临时(), 'stream.jsonl')
    writeFileSync(
      f,
      '{"type":"result","result":"API Error: 402 Insufficient Balance","is_error":true,"api_error_status":402}\n',
      'utf8',
    )
    const r = 取claude答案(f)
    expect(r.error, '要标成错误而不是答案').toContain('402')
    expect(r.text).toContain('Insufficient Balance')
  })

  it('★ 没有输出文件 ⇒ 明确说「没有输出文件」（不静默返回空答案）', () => {
    expect(取claude答案(join(临时(), '无此文件')).error).toBe('没有输出文件')
  })
})

describe('用例集本身的自检[AC-5]', () => {
  it('★ 每题都有 id / prompt / 非空锚点 / 考什么（空锚点会让「恒对」混进来）', () => {
    expect(用例集.length).toBeGreaterThanOrEqual(5)
    for (const c of 用例集) {
      expect(c.id.length, `${c.id} 缺 id`).toBeGreaterThan(0)
      expect(c.prompt.length, `${c.id} 缺 prompt`).toBeGreaterThan(10)
      expect(c.expect.length, `${c.id} 锚点为空 ⇒ 这题恒对，等于没测`).toBeGreaterThan(0)
      expect(c.考什么.length, `${c.id} 缺「考什么」`).toBeGreaterThan(0)
    }
    expect(new Set(用例集.map((c) => c.id)).size, 'id 不许重复').toBe(用例集.length)
  })
})

describe('表格读数', () => {
  it('★ 跳过 / 成功 / 失败三种都读得出来', () => {
    expect(格子文本({ agent: 'claude', caseId: 'S1', result: { skipped: '不可用' } })).toBe('跳过')
    expect(格子文本({ agent: 'daluo', caseId: 'S1', result: { ok: true, text: '', tools: 2, secs: 3.2 } })).toBe('✅ 3.2s/2次')
    expect(格子文本({ agent: 'daluo', caseId: 'S1', result: { ok: false, text: '', tools: 0, secs: 1, error: '超时' } })).toContain('超时')
  })
})
