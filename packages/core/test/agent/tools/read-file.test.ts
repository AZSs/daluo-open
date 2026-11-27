import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  // 段末带换行（与 `read_file` 的「逐字节切片」契约一致，见 `U-12`）
  return { p, first3: `${arr.slice(0, 3).join('\n')}\n` }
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
    // **契约（`U-12`）**：分段读的正文是**源文件里那几行的逐字节切片**，段末带换行 ——
    // 于是「各段首尾相接 = 原文」，`offset=2 limit=2` 得到的是文件里的 `l2\nl3\n`。
    expect(out).toMatchObject({ kind: 'success', output: 'l2\nl3\n' })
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
    /**
     * **首尾相接**即原文（`U-12` 契约变更）：段末已带换行，所以是 `join('')` 而不是 `join('\n')`。
     * 旧契约要求调用方自己补换行，而工具描述只说「照 nextOffset 接力」，**照做会每段少一个换行**
     * （实测 194400 字节的文件拼出 194398）。
     */
    // 该夹具**没有**尾换行（`lines.join('\n')`）⇒ 首尾相接应逐字节等于它
    expect(chunks.join('')).toBe(content) // 无重叠、无空洞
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
    // 逐字节切片 ⇒ 那一行 + 它后面的换行（`U-12`）
    expect(tail).toMatchObject({ kind: 'success', output: `${lines[head.nextOffset - 1]}\n` }) // 下一行，不是重读尾行
    // 尾行是**完整一行**（`U-12` 之后段末还带它后面的换行 ⇒ 断言要连换行一起看）
    expect(head.content).toBe(`${head.content.slice(0, -1)}\n`) // 确实以换行收尾
    expect(head.content.slice(0, -1).endsWith(lines[head.lines - 1]!)).toBe(true)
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
    // 首尾相接（`U-12` 契约）：段末已带换行
    // 该夹具**没有**尾换行（`join('\r\n')`）⇒ 首尾相接等于归一化后的全文
    expect(chunks.join('')).toBe(lines.join('\n'))
    expect(chunks.join('')).not.toContain('\r')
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

/**
 * **续读协议的契约**（`U-12`，2026-11-27 真机探针）。
 *
 * 工具描述承诺「照 nextOffset 接力可无重叠无空洞拼回全文」。第一版做不到：
 * `lineModel` 会去掉尾部空元素 ⇒ `join('\n')` 出来的正文**丢掉窗口末行的换行**，
 * 于是**每个段边界都少一个 `\n`**（实测：194400 字节的文件照协议拼出 194398 字节）。
 * 看着像「差不多读完了」，实际内容已经和磁盘不一致 —— 这类错比报错难发现。
 *
 * 现在的契约：分段/截断的正文是**源文件里那几行的逐字节切片**（段末带换行），
 * 所以**首尾相接**即原文，拼接方**不需要**自己补换行。
 */
describe('续读拼接必须逐字节还原（`U-12`）', () => {
  /** 按 `nextOffset` 一路读，首尾相接拼回去。 */
  async function 拼回(p: string): Promise<string> {
    let offset = 1
    let 拼 = ''
    for (let 轮 = 0; 轮 < 50; 轮 += 1) {
      const out = await readFileTool.run({ path: p, offset, limit: MAX_READ_LINES })
      if (out.kind !== 'success') throw new Error('读取失败')
      if (typeof out.output === 'string') return 拼 + out.output
      const env = out.output as TruncatedReadEnvelope
      拼 += env.content
      offset = env.nextOffset
    }
    throw new Error('续读没有收敛（疑似死循环）')
  }

  it('★ 多段截断后**首尾相接**（不补换行）逐字节等于原文', async () => {
    const dir = await tempDir()
    const lines = Array.from({ length: 1200 }, (_, i) => `R${i}`.padEnd(120, 'q'))
    const p = await write(dir, 'r.txt', `${lines.join('\n')}\n`)
    const 原 = await readFile(p, 'utf8')
    expect(原.length).toBeGreaterThan(MAX_READ_OUTPUT_CHARS)
    expect(await 拼回(p), '★ 第一版在这里每段少一个换行').toBe(原)
  })

  it('★ 每次分段读的正文都以换行收尾（除非它就是文件末尾且原文没有尾换行）', async () => {
    const dir = await tempDir()
    const lines = Array.from({ length: 1200 }, (_, i) => `S${i}`.padEnd(120, 'w'))
    const p = await write(dir, 's.txt', `${lines.join('\n')}\n`)
    const out = await readFileTool.run({ path: p, offset: 1, limit: 100 })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') expect(String(out.output), '★ 分段窗口的正文也要逐字节').toMatch(/\n$/u)
  })

  it('★ 单行窗口给的是「那一行 + 它后面的换行」（不是裸行）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'one.txt', 'a\nb\nc\n')
    const out = await readFileTool.run({ path: p, offset: 2, limit: 1 })
    expect(out).toMatchObject({ kind: 'success', output: 'b\n' })
  })

  it('★ 整读（不给 offset/limit）对 CRLF 文件**逐字节保真**（M4：整读若也走分段路就会把 \\r 抹掉）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'raw-crlf.txt', 'a\r\nb\r\n')
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') expect(String(out.output), '★ 整读是**原文**，不做行尾归一化').toBe('a\r\nb\r\n')
  })

  it('★ 截断信封的 hint 必须写明「首尾相接 / 别自己补换行」（M5：判据此前不钉这条措辞）', async () => {
    const dir = await tempDir()
    const lines = Array.from({ length: 1200 }, (_, i) => `H${i}`.padEnd(120, 'v'))
    const p = await write(dir, 'h.txt', `${lines.join('\n')}\n`)
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('success')
    if (out.kind !== 'success' || typeof out.output !== 'object' || out.output === null) return
    const env = out.output as TruncatedReadEnvelope
    expect(env.hint, '★ 不说清的话模型会按旧习惯补换行，得到双换行').toContain('首尾相接')
    expect(env.hint).toContain('别自己补')
  })

  it('对照组：offset 越界仍是**空串**（不许变成"读到一个换行"）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'ov.txt', 'a\nb\n')
    const out = await readFileTool.run({ path: p, offset: 99, limit: 5 })
    expect(out).toMatchObject({ kind: 'success', output: '' })
  })
})

// **`U-26`**：截断信封**不许超自定 cap** —— cap 是给调用方的预算承诺，能超一次就不是承诺。
describe('[AC-45] read_file：信封不越 cap（U-26）', () => {
  it('★ 单行恰好 = cap 且后面还有行 ⇒ 信封长度仍 ≤ cap', async () => {
    const dir = await tempDir()
    // 一行正好 100000 字符 + 尾换行 + 一行尾巴 ⇒ 补边界换行会正好越界 1 个字符
    const p = await write(dir, 'exact.txt', `${'X'.repeat(MAX_READ_OUTPUT_CHARS - 1)}\ntail\n`)
    const out = await readFileTool.run({ path: p })
    expect(out.kind).toBe('success')
    if (out.kind !== 'success') return
    // **不许真空通过**（第二轮审查点名）：信封不再是对象时，旧的 `if (typeof output === 'string') return`
    // 会让这条判据静默变绿 —— 而它要钉的正是信封长度。
    expect(typeof out.output, '这条判据要的是截断信封，不是纯文本').toBe('object')
    const env = out.output as TruncatedReadEnvelope
    expect(env.content.length, '★ 第一版在这里是 cap+1').toBeLessThanOrEqual(MAX_READ_OUTPUT_CHARS)
  })
})

// **`U-27`：cap 边界既要守 cap、又要能逐字节往返** —— 第二轮对抗审查抓到我 U-26 的修法
// 「为了守 cap 而不补段末换行」⇒ 照 nextOffset 拼回去会丢 1 个字符（实测 100006 → 100005）。
describe('[AC-46] read_file：cap 边界仍要逐字节往返（U-27）', () => {
  const 拼回 = async (p: string): Promise<{ 拼: string; 最大: number; 错?: string }> => {
    let off = 1
    let 拼 = ''
    let 最大 = 0
    for (let i = 0; i < 40; i += 1) {
      const r = await readFileTool.run({ path: p, offset: off, limit: MAX_READ_LINES })
      if (r.kind !== 'success') return { 拼, 最大, 错: String(r.message) }
      if (typeof r.output === 'string') return { 拼: 拼 + r.output, 最大 }
      const env = r.output as TruncatedReadEnvelope
      最大 = Math.max(最大, env.content.length)
      拼 += env.content
      if (env.content.length > MAX_READ_OUTPUT_CHARS) return { 拼, 最大, 错: '信封超 cap' }
      off = env.nextOffset
    }
    return { 拼, 最大, 错: '没收敛' }
  }

  it('★ 多行刚好越界（自动少收一行）⇒ 逐字节往返 + 信封不超 cap', async () => {
    const dir = await tempDir()
    const 体 = `${Array.from({ length: 20 }, () => 'X'.repeat(6000)).join('\n')}\n`
    const p = await write(dir, 'many.txt', 体)
    const r = await 拼回(p)
    expect(r.错).toBeUndefined()
    expect(r.拼, '★ 拼回去必须与原文逐字节相同').toBe(体)
    expect(r.最大).toBeLessThanOrEqual(MAX_READ_OUTPUT_CHARS)
  })

  it('★ 单行 = cap-1 且有尾巴 ⇒ 往返成立（不丢换行）', async () => {
    const dir = await tempDir()
    const 体 = `${'X'.repeat(MAX_READ_OUTPUT_CHARS - 1)}\ntail\n`
    const p = await write(dir, 'c1.txt', 体)
    const r = await 拼回(p)
    expect(r.错).toBeUndefined()
    expect(r.拼).toBe(体)
  })

  it('★ 累计**恰好**撞到 cap ⇒ 应「少收一行并成功往返」，而不是整块拒绝', async () => {
    const dir = await tempDir()
    // 50000 + 1 + 49999 = 100000（正好等于 cap）：预留换行预算时会少收一行、成功；
    // 不预留则会撞满 cap、然后被「连换行都装不下」整块拒掉 —— **宁可少收一行，也别整块拒**。
    const 体 = `${'X'.repeat(50000)}\n${'Y'.repeat(49999)}\ntail\n`
    const p = await write(dir, 'sum.txt', 体)
    const r = await 拼回(p)
    expect(r.错, '★ 整块拒绝是坏体验：本可以少收一行并成功').toBeUndefined()
    expect(r.拼).toBe(体)
    expect(r.最大).toBeLessThanOrEqual(MAX_READ_OUTPUT_CHARS)
  })

  it('★ 死角：单行**恰好** = cap 且后面还有行 ⇒ **明确报错**（不许悄悄丢换行）', async () => {
    const dir = await tempDir()
    const p = await write(dir, 'edge.txt', `${'X'.repeat(MAX_READ_OUTPUT_CHARS)}\ntail\n`)
    const r = await 拼回(p)
    expect(r.错, '★ 这一行连自己的换行都装不下 ⇒ 给不出字节精确切片，必须拒').toBeDefined()
    expect(r.错).toContain('装不下')
  })
})
