/**
 * 记忆日志的**跨进程**写入纪律（评审 P1「跨进程并发没有文件锁」+ P2「单条正文没有硬上限」）。
 *
 * 为什么这一层必须有自己的判据：`chain` 只串行化**同一实例**，所以「两个进程」在单测里只能用
 * **两个 `MemoryLog` 实例指向同一个文件**来模拟——这是唯一能在不 fork 的前提下触到那条边界的办法。
 * 判据看的是**磁盘上的事实**（seq 是否重复/跳号、条数是否齐），不是内存里的返回値。
 */
import { spawn } from 'node:child_process'
import { appendFile, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { MemoryLog, MAX_MEMORY_CONTENT_CHARS, USER_ORIGIN } from '../src/memory.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-lock-'))
  dirs.push(dir)
  return join(dir, 'memory.jsonl')
}

describe('跨进程并发（两个实例 = 两个进程共写一份记忆）', () => {
  it('★ 各写 5 条 ⇒ 磁盘上 seq 是 1..10，不撞号也不跳号', async () => {
    const file = await tempFile()
    const 甲 = await MemoryLog.restore(file)
    const 乙 = await MemoryLog.restore(file)
    // 交错并发：两个实例各自串行，但彼此之间没有任何同步手段（正是两个进程的样子）
    await Promise.all([
      ...Array.from({ length: 5 }, (_, i) => 甲.remember({ key: `甲-${i}`, content: `甲的第 ${i} 条`, origin: USER_ORIGIN })),
      ...Array.from({ length: 5 }, (_, i) => 乙.remember({ key: `乙-${i}`, content: `乙的第 ${i} 条`, origin: USER_ORIGIN })),
    ])
    const 盘上 = await MemoryLog.restore(file)
    const seqs = 盘上.snapshot().map((e) => e.seq).sort((a, b) => a - b)
    expect(seqs, '10 条事件').toHaveLength(10)
    expect(seqs, '★ 单调且唯一（旧实现会算出重复 seq）').toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(new Set(seqs).size).toBe(10)
  })

  it('★ 别人写过之后，本实例也要**看得见**（写前追平磁盘；读前可显式 refresh）', async () => {
    const file = await tempFile()
    const 甲 = await MemoryLog.restore(file)
    const 乙 = await MemoryLog.restore(file)
    await 甲.remember({ key: '甲写的', content: '甲写的约定', origin: USER_ORIGIN })
    // 乙 写之前会追平磁盘 ⇒ 它写完之后自己的投影里就有 甲 那条
    await 乙.remember({ key: '乙写的', content: '乙写的约定', origin: USER_ORIGIN })
    expect(乙.recall('甲写的').map((f) => f.key), '乙 写完之后应能召回 甲 写的那条').toEqual(['甲写的'])
    // 纯读（`recall`）不主动 stat（它是同步热路径）——「要最新」的入口显式 refresh：
    // 模型主动检索的 `recall` 工具就调它一次（见 `agent/tools/memory.ts`）。
    await 甲.refresh()
    expect(甲.recall('乙写的').map((f) => f.key), 'refresh 之后能看到 乙 写的那条').toEqual(['乙写的'])
  })

  it('forget 按磁盘最新判：另一个实例刚写的条目，本实例能直接封口（不误报「找不到」）', async () => {
    const file = await tempFile()
    const 甲 = await MemoryLog.restore(file)
    const 乙 = await MemoryLog.restore(file)
    await 甲.remember({ key: '共同条目', content: '别的进程写的', origin: USER_ORIGIN })
    await expect(乙.forget({ key: '共同条目', reason: 'forgotten' })).resolves.toBeUndefined()
    const 盘上 = await MemoryLog.restore(file)
    expect(盘上.state.facts.get('共同条目')?.invalidatedReason).toBe('forgotten')
  })

  it('锁被别的进程占着（锁文件在）⇒ 等满后 fail loud，不落事件', async () => {
    const file = await tempFile()
    const log = await MemoryLog.restore(file)
    await writeFile(`${file}.lock`, '999999\n', 'utf8')
    await expect(log.remember({ key: 'k', content: 'v', origin: USER_ORIGIN })).rejects.toThrow(/正持有|正在写/)
    // 一条都没落（正文里没有 k）
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  }, 12_000)

  it('★ #144 活进程的锁即使 mtime 很老也不接管（owner token 防误删活锁）', async () => {
    const file = await tempFile()
    await writeFile(file, '', 'utf8')
    const log = await MemoryLog.restore(file)
    const 锁 = `${file}.lock`
    await writeFile(锁, JSON.stringify({ pid: process.pid, token: 'live-owner', at: new Date().toISOString() }), 'utf8')
    const 老 = new Date(Date.now() - 11_000)
    await utimes(锁, 老, 老)
    await expect(log.remember({ key: 'k', content: 'v', origin: USER_ORIGIN })).rejects.toThrow(/正持有/)
    expect(log.snapshot(), '等不到锁 ⇒ 一条都不落').toEqual([])
  }, 12_000)

  it('★ #144 8 个真实 Node 子进程各写 10 条 ⇒ seq 1..80 唯一连续', async () => {
    const file = await tempFile()
    const moduleUrl = new URL('../src/memory.ts', import.meta.url).href
    const script = [
      `import { MemoryLog, USER_ORIGIN } from ${JSON.stringify(moduleUrl)}`,
      'const log = await MemoryLog.restore(process.env.MEM_FILE)',
      'for (let i = 0; i < 10; i++) {',
      '  await log.remember({ key: `${process.env.WRITER}-${i}`, content: `value-${i}`, origin: USER_ORIGIN })',
      '}',
    ].join('\n')
    await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
        env: { ...process.env, MEM_FILE: file, WRITER: `w${String(i)}` },
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += String(chunk) })
      child.on('error', reject)
      child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`子进程 ${String(i)} 退出 ${String(code)}：${stderr}`)))
    })))
    const 盘上 = await MemoryLog.restore(file)
    const seqs = 盘上.snapshot().map((e) => e.seq).sort((a, b) => a - b)
    expect(seqs, '80 条事件都要落盘').toHaveLength(80)
    expect(seqs, '序号必须 1..80 唯一连续').toEqual(Array.from({ length: 80 }, (_, i) => i + 1))
    const keys = 盘上.snapshot().map((e) => e.type === 'memory/write' ? e.key : '')
    expect(new Set(keys).size, '80 条 key 都在').toBe(80)
  }, 60_000)

  it('★ 陈旧锁（持有者崩了、mtime 超过 10s）当作废 ⇒ 写入照常成功', async () => {
    const file = await tempFile()
    const log = await MemoryLog.restore(file)
    await writeFile(`${file}.lock`, '999999\n', 'utf8')
    const 老 = new Date(Date.now() - 11_000)
    await utimes(`${file}.lock`, 老, 老)
    await expect(log.remember({ key: 'k', content: 'v', origin: USER_ORIGIN })).resolves.toBeUndefined()
    expect(log.recall('k').map((f) => f.key)).toEqual(['k'])
  })
})

describe('单条正文上限（写入侧）', () => {
  it(`★ 超过 ${MAX_MEMORY_CONTENT_CHARS} 字 ⇒ 拒绝写入，并说清怎么办`, async () => {
    const file = await tempFile()
    const log = await MemoryLog.restore(file)
    await expect(
      log.remember({ key: '太长', content: '甲'.repeat(MAX_MEMORY_CONTENT_CHARS + 1), origin: USER_ORIGIN }),
    ).rejects.toThrow(new RegExp(`超过上限 ${MAX_MEMORY_CONTENT_CHARS}`))
    expect(log.state.facts.has('太长'), '拒写在落盘之前').toBe(false)
  })

  it('刚好等于上限 ⇒ 通过（边界不是 off-by-one）', async () => {
    const file = await tempFile()
    const log = await MemoryLog.restore(file)
    await expect(
      log.remember({ key: '刚好', content: '乙'.repeat(MAX_MEMORY_CONTENT_CHARS), origin: USER_ORIGIN }),
    ).resolves.toBeUndefined()
    expect(log.state.facts.get('刚好')?.content.length).toBe(MAX_MEMORY_CONTENT_CHARS)
  })
})

describe('读侧修复崩溃残行（B1 同源）', () => {
  it('★ 末行残行 ⇒ restore 立即截断；之后 remember + 再 restore 仍成功（旧行为永久写坏）', async () => {
    const file = await tempFile()
    const log = await MemoryLog.restore(file)
    await log.remember({ key: 'a', content: 'a 的约定', origin: USER_ORIGIN })
    // 模拟下一次 append 写到一半被强杀（appendEventLine 会先补分隔换行）
    await appendFile(file, '\n{"seq":999,"ty', 'utf8')
    const 修复后 = await MemoryLog.restore(file)
    expect(修复后.recall('a').map((f) => f.key)).toEqual(['a'])
    // 关键：残行已被物理截掉，再 append 不会把它变成中间坏行
    await 修复后.remember({ key: 'b', content: 'b 的约定', origin: USER_ORIGIN })
    const 再读 = await MemoryLog.restore(file)
    expect(再读.recall('b').map((f) => f.key)).toEqual(['b'])
  })
})
