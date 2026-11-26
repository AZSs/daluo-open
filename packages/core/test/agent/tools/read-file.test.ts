import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  readFileTool,
  MAX_READ_BYTES,
  MAX_READ_LINES,
  MAX_READ_OUTPUT_CHARS,
  type TruncatedReadEnvelope,
} from '../../../src/agent/tools/read-file.ts'

/** read_file 护栏（对齐 claudecode FileReadTool）：大文件预检 + offset/limit 分段 + limit 上限 + 二进制探测。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-read-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function write(dir: string, name: string, content: string): Promise<string> {
  const p = join(dir, name)
  await writeFile(p, content, 'utf8')
  return p
}

/** 造 count 行、每行 width 字符的文件（行边界明确：验「退到行边界」与「无空洞拼接」）。 */
async function longLinesFile(dir: string, count: number, width: number): Promise<{ p: string; lines: string[] }> {
  const lines = Array.from({ length: count }, (_, i) => `L${i}`.padEnd(width, 'y'))
  const p = await write(dir, 'long.txt', lines.join('\n'))
  return { p, lines }
}

/** 造一个真实总大小 > MAX_READ_BYTES 的多行文件（行数远 > MAX_READ_LINES，测 offset/limit 分段）。 */
async function bigLinesFile(dir: string): Promise<{ p: string; first3: string }> {
  const arr: string[] = []
  let size = 0
  let i = 0
  while (size <= MAX_READ_BYTES) {
    arr.push(`big-${i}`)
    size += arr[i]!.length + 1
    i += 1
  }
  const p = join(dir, 'big.txt')
  await writeFile(p, arr.join('\n'), 'utf8')
  return { p, first3: arr.slice(0, 3).join('\n') }
}

describe('read_file 基础读', () => {
  it('小文件整读 → 原文（行为向后兼容）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'a.txt', 'hello\nworld\n')
    const out = await readFileTool.run({ path: p })
    expect(out).toMatchObject({ kind: 'success', output: 'hello\nworld\n' })
  })

  it('offset/limit 行切片（第 2-3 行）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'multi.txt', 'l1\nl2\nl3\nl4\n')
    const out = await readFileTool.run({ path: p, offset: 2, limit: 2 })
    expect(out).toMatchObject({ kind: 'success', output: 'l2\nl3' })
  })

  it('offset 超行数 → 空串不崩', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'short.txt', 'only\n')
    const out = await readFileTool.run({ path: p, offset: 10, limit: 2 })
    expect(out).toMatchObject({ kind: 'success', output: '' })
  })
})

describe('read_file 护栏（大文件/行数/二进制）', () => {
  it('文件 > MAX_READ_BYTES 且未 offset/limit → error 引导分段读（不整读灌 LLM）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'huge.txt', 'x'.repeat(MAX_READ_BYTES + 100))
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('offset/limit')
  })

  it('大文件给 offset+limit → 放行读对应行（分段读真实可用）', async () => {
    const dir = await tempDir()
    const { p, first3 } = await bigLinesFile(dir)
    const out = await readFileTool.run({ path: p, offset: 1, limit: 3 })
    expect(out).toMatchObject({ kind: 'success', output: first3 })
  })

  it('limit 超 MAX_READ_LINES → error（防一次读尾）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'a.txt', 'x\n')
    const out = await readFileTool.run({ path: p, offset: 1, limit: MAX_READ_LINES + 1 })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('行数超上限')
  })

  it('大文件只给 offset（缺 limit）→ error（须 offset+limit 一起给，防滑到尾）', async () => {
    const dir = await tempDir()
    const { p } = await bigLinesFile(dir)
    const out = await readFileTool.run({ path: p, offset: 100 })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('offset/limit')
  })

  it('二进制（null byte）文件 → error（文本工具不读二进制）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'bin.dat')
    await writeFile(p, Buffer.from([1, 0, 2, 3]), 'binary')
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('二进制')
  })

  it('超预算但**行粒度切不开**（单行 >100k 字符）→ error：如实报错而不假装截断（read 语义自限，dispatch 不落盘）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'wide.txt', 'x'.repeat(150_000)) // < 256KB 通过字节预检，但字符超上限
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('读取内容过大')
  })
})

/**
 * 按 token/字符预算的读 + 精确续读坐标（spec/result-budget.md §6，G2-32）。
 * 缺口：此前超上限直接 error——给了「缩小 offset/limit」的引导，但**不给坐标**，
 * 模型只能重试/瞎猜（改多大？还剩多少？）。这里钉住：截断退到行边界、
 * 坐标精确到「下一行就是 nextOffset」、规模自证，且按坐标续读能**无重叠无空洞**拼回全文。
 */
describe('read_file 按预算截断 + 续读坐标（G2-32）', () => {
  it('★ 超预算整读 → 截断在行边界 + 精确续读坐标；按坐标续读拼回全文（无重叠无空洞）', async () => {
    const dir = await tempDir()
    const { p, lines } = await longLinesFile(dir, 1200, 120)
    const content = lines.join('\n')
    expect(content.length).toBeGreaterThan(MAX_READ_OUTPUT_CHARS) // 前提：确实超预算

    const chunks: string[] = []
    let next: number | undefined
    for (let hop = 0; hop < 10; hop += 1) {
      const out = await readFileTool.run(next === undefined ? { path: p } : { path: p, offset: next, limit: MAX_READ_LINES })
      expect(out.kind).toBe('success')
      if (out.kind !== 'success') return
      if (typeof out.output === 'string') {
        chunks.push(out.output) // 最后一块：装得下 → 纯文本（零回归）
        break
      }
      const env = out.output as TruncatedReadEnvelope
      expect(env.truncated).toBe(true)
      expect(env.content.length).toBeLessThanOrEqual(MAX_READ_OUTPUT_CHARS)
      expect(env.nextOffset).toBe(env.offset + env.lines) // 坐标自洽：下一行就是它
      if (next !== undefined) expect(env.offset).toBe(next) // 接得上：续读真从坐标开始
      expect(env.totalLines).toBe(lines.length) // 全文规模（精确）
      expect(env.totalTokens).toBe(Math.ceil(content.length / 4)) // 全文 token 估算
      expect(env.remainingLines).toBe(Math.max(0, lines.length - (env.nextOffset - 1)))
      chunks.push(env.content)
      next = env.nextOffset
    }
    expect(chunks.length).toBeGreaterThan(1) // 确实截断了（否则本测试没有测到东西）
    expect(chunks.join('\n')).toBe(content) // 无重叠、无空洞
  })

  it('窗口内超预算（offset+limit 给大）→ 同一坐标系截断（不是 error，也不越出窗口）', async () => {
    const dir = await tempDir()
    const { p } = await longLinesFile(dir, 1200, 120)
    const out = await readFileTool.run({ path: p, offset: 100, limit: MAX_READ_LINES })
    expect(out.kind).toBe('success')
    if (out.kind === 'success' && typeof out.output === 'object' && out.output !== null) {
      const env = out.output as TruncatedReadEnvelope
      expect(env.offset).toBe(100)
      expect(env.nextOffset).toBe(env.offset + env.lines)
      expect(env.totalLines).toBe(1200)
    } else {
      throw new Error(`期望截断信封，收到 ${String(out.kind === 'success' ? out.output : '')}`)
    }
  })

  it('★ 单行超宽（行粒度切不开）→ 不假装截断：报错 + 全文规模自证 + 出口（grep / bash）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'wide.txt', 'x'.repeat(150_000))
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') {
      expect(out.message).toContain('读取内容过大')
      expect(out.message).toContain('150000') // 全文字符数（规模自证）
      expect(out.message).toContain('tokens') // token 估算
      expect(out.message).toMatch(/grep/) // 出口：先定位
      expect(out.message).toMatch(/bash/) // 出口：bash 切
    }
  })

  it('截断到的行边界是**整行**——续读块首行不与上一块尾行重叠', async () => {
    const dir = await tempDir()
    const { p, lines } = await longLinesFile(dir, 1200, 120)
    const first = await readFileTool.run({ path: p })
    expect(first.kind).toBe('success')
    if (first.kind !== 'success' || typeof first.output !== 'object' || first.output === null) return
    const head = first.output as TruncatedReadEnvelope
    const tail = await readFileTool.run({ path: p, offset: head.nextOffset, limit: 1 })
    expect(tail).toMatchObject({ kind: 'success', output: lines[head.nextOffset - 1] }) // 下一行，不是重读尾行
    expect(head.content.endsWith(lines[head.lines - 1]!)).toBe(true) // 尾行是完整一行
  })

  it('★ CRLF 文件：按坐标接力得到的内容 = 原文**行尾归一化为 \\n** 后逐字相同（口径写进 spec）', async () => {
    const dir = await tempDir()
    const lines = Array.from({ length: 1200 }, (_, i) => `C${i}`.padEnd(120, 'z'))
    const crlf = lines.join('\r\n') // 原文是 CRLF
    const p = await write(dir, 'crlf.txt', crlf)
    const chunks: string[] = []
    let next: number | undefined
    for (let hop = 0; hop < 10; hop += 1) {
      const out = await readFileTool.run(next === undefined ? { path: p } : { path: p, offset: next, limit: MAX_READ_LINES })
      if (out.kind !== 'success') return
      if (typeof out.output === 'string') {
        chunks.push(out.output)
        break
      }
      chunks.push((out.output as TruncatedReadEnvelope).content)
      next = (out.output as TruncatedReadEnvelope).nextOffset
    }
    // 行尾符归一化（\r\n → \n）是**既定口径**（与 offset/limit 分段读同源，改前就是这样）；
    // 除它以外必须逐字相同——无空洞、无重叠、无丢行。
    expect(chunks.join('\n')).toBe(lines.join('\n'))
    expect(chunks.join('\n')).not.toContain('\r')
  })

  it('★ 截断点后面是超宽单行时，hint 必须**说出来**（否则模型照 hint 走就是那一步必错）', async () => {
    const dir = await tempDir()
    const 宽行 = 'W'.repeat(MAX_READ_OUTPUT_CHARS + 1) // 行粒度切不开
    // 第一行自己就吃掉 90k（装得下），再加超宽行就超预算 ⇒ 截断点正好落在它**之前**
    const lines = ['a'.repeat(90_000), 宽行, 'c', 'd']
    const p = await write(dir, 'mixed.txt', lines.join('\n'))
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('success')
    if (out.kind !== 'success' || typeof out.output !== 'object' || out.output === null) return
    const env = out.output as TruncatedReadEnvelope
    expect(env.nextOffset).toBe(2) // 切在超宽单行**之前**
    expect(env.hint, '要提示下一行是超宽单行').toContain('超宽单行')
    expect(env.hint, '并给出可执行的替代动作').toMatch(/grep|head -c|跳过/)
  })
})
