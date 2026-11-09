import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { 读用例集, type 用例 } from '../../../../scripts/eval/case.ts'
import { 跑用例, 跑用例集 } from '../../../../scripts/eval/harness.ts'

/**
 * 评测 harness（`G8-16`，spec/eval-harness.md）。
 *
 * 两条最要紧的判据：①**内置用例集真跑得通**（回归基线）；②**断言真的会红** —— 断言写错、
 * 行为回归、脚本不够用，都必须让用例失败。没有第②条，harness 就是个橡皮图章。
 */

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
const 内置套件 = join(仓根, 'eval', 'suites', 'core')

const dirs: string[] = []
function 临时目录(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-eval-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 一条最小可跑用例（读一次文件、回一句）——测试在它上面逐条换断言。 */
function 基用例(over: Partial<用例> = {}): 用例 {
  return {
    name: '基用例',
    工作目录文件: { 'a.txt': 'AAA\n' },
    提示: '读 a.txt',
    工具: ['read_file'],
    脚本: [
      { 工具调用: [{ 名称: 'read_file', 参数: { path: 'a.txt' } }], usage: { prompt_tokens: 100, completion_tokens: 10 } },
      { 文本: 'a 是 AAA。', usage: { prompt_tokens: 120, completion_tokens: 8 } },
    ],
    断言: { 工具调用序列: ['read_file'], 工具结果数: 1, 末条文本含: ['AAA'] },
    ...over,
  } as 用例
}

describe('内置评测用例集（真跑会话）', () => {
  // 这条真跑内置套件，其中 03-boundary-deny 要用 bash 跑 `node -e` 打当前目录；Windows 的 `bash.exe`
  // 若是 WSL，里面没有 node ⇒ 断言「日志里出现工作目录真身」不成立。macOS/Linux 恒跑。
  it.skipIf(!有可用POSIX壳())(
    '★ 三条用例全过（回归基线：transcript + usage + 落盘文件 + 越界被拒）',
    async () => {
      const 报告 = await 跑用例集(内置套件)
      const 明细 = 报告.结果s.filter((r) => !r.ok).map((r) => `${r.name}：${r.失败.join('；')}`).join(' | ')
      expect(报告.结果s.length, '用例集不能空').toBeGreaterThanOrEqual(3)
      expect(报告.failed, `有失败用例：${明细}`).toBe(0)
      // usage 断言不是 0 值兜底：有账轮数与 usage 都真的从日志聚合出来了
      expect(报告.结果s.every((r) => r.usage.requests > 0 && r.usage.withUsage > 0)).toBe(true)
      expect(报告.结果s.every((r) => r.提示规模 > 0)).toBe(true)
    },
    30_000,
  )
})

describe('harness 自己：断言必须真会红', () => {
  it('★ 工具调用序列写错 ⇒ 失败（有序子序列语义：漏一个/次序颠倒都算错）', async () => {
    const r = await 跑用例(基用例({ 断言: { 工具调用序列: ['read_file', 'write_file'] } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('工具调用序列')
  })

  it('★ usage 断言写错 ⇒ 失败（管道对不上要能看出来）', async () => {
    const r = await 跑用例(基用例({ 断言: { usage: { requests: 3, promptTokens: 999 } } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('usage.requests')
    expect(r.失败.join('；')).toContain('usage.promptTokens')
  })

  it('★ 落盘文件断言写错 ⇒ 失败（「只写在回复里」不算干了活）', async () => {
    const r = await 跑用例(基用例({ 断言: { 文件: { 'a.txt': 'BBB\n' } } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('文件内容')
  })

  it('★ 脚本不够用（模型多跑一轮）⇒ 失败并出声', async () => {
    const r = await 跑用例(基用例({
      脚本: [{ 工具调用: [{ 名称: 'read_file', 参数: { path: 'a.txt' } }] }],
      断言: { 工具结果数: 1 },
    }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('脚本用完')
  })

  it('★ 提示规模超上界 ⇒ 失败（提示/工具面变胖要能被看见）', async () => {
    const r = await 跑用例(基用例({ 断言: { 提示规模上限: 1 } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('提示规模')
  })

  it('★ 「全文含」断言指一个日志里没有的东西 ⇒ 失败（该发生的没发生，不能被放过）', async () => {
    const r = await 跑用例(基用例({ 断言: { 全文含: ['这件-事-从没-发生-xyz'] } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('全文含')
  })

  it('★ 「全文不含」断言指一个日志里真有的东西 ⇒ 失败（没留下的痕迹要真没留下）', async () => {
    const r = await 跑用例(基用例({ 断言: { 全文不含: ['read_file'] } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('全文不含')
  })
})

describe('harness 自己：装载与接缝', () => {
  it('★ 未知断言键 ⇒ 装载就报错（写了却不生效的断言是本模块最危险的失败形态）', () => {
    const 目录 = 临时目录()
    writeFileSync(join(目录, 'a.json'), JSON.stringify({ ...基用例(), 断言: { 末条文本包含: ['x'] } }), 'utf8')
    expect(() => 读用例集(目录)).toThrow(/不合规/)
  })

  it('★ 未知顶层键（比如把「断言」写成「断言组」）⇒ 同样装载报错', () => {
    const 目录 = 临时目录()
    const 坏 = { ...基用例(), 断言组: 基用例().断言 }
    writeFileSync(join(目录, 'b.json'), JSON.stringify(坏), 'utf8')
    expect(() => 读用例集(目录)).toThrow(/不合规/)
  })

  it('★ 点名不存在的工具 ⇒ 失败（名字打错不能静默变成「没调用」）', async () => {
    const r = await 跑用例(基用例({ 工具: ['read_file', 'no_such_tool'] }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('no_such_tool')
  })

  it('用例集目录为空 / 目录不存在 ⇒ fail loud（不能「零用例=全绿」）', () => {
    const 目录 = 临时目录()
    mkdirSync(join(目录, 'empty'))
    expect(() => 读用例集(join(目录, 'empty'))).toThrow(/没有 \*\.json/)
    expect(() => 读用例集(join(目录, 'nope'))).toThrow()
  })
})
