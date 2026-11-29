import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { appendEventLine, loadEventLines, loadEventLinesRepairing } from '../../../src/session/storage/log-io.ts'

/**
 * log-io（spec/jsonl-store.md 演进 2026-09-15）：三种日志（会话/记忆/工作区）共享的 JSONL IO 原语。
 * 本文件钉住它与会话存储 jsonl.ts **同一套** torn-tail 纪律——文件头自称「同一 IO 纪律的单一来源」，
 * 此前只是子集（缺这两件），任何一处漂移都是难查的静默 bug：
 * - append 前末字节无换行先补一个（崩溃残行隔成独立行，新事件不被拼坏）；
 * - load 容忍（丢弃）末尾物理残行，中间行损坏 / schema 非法仍 fail loud。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-logio-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const HEADER = '{"$daluoFormat":1}\n'
const ev = (seq: number) => JSON.stringify({ seq, type: 'x' }) + '\n'
/** 极简 parse 回调（log-io 不关心 schema——那是各日志自己的契约）。 */
const parse = (raw: Record<string, unknown>) => raw

describe('append：torn tail 隔离（末行残缺时新事件独立成行）', () => {
  it('★ 末字节无换行（崩溃残行）→ 先补换行再写，新事件独立成行', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + '{"seq":1,"ty', 'utf8') // 写一半被杀：无尾换行
    await appendEventLine(file, ev(2))
    const text = await readFile(file, 'utf8')
    // 新事件独立成行（前面是换行，不是残行的尾巴）——直接 append 会拼成 {"seq":1,"ty{"seq":2,...}
    expect(text.endsWith('\n' + JSON.stringify({ seq: 2, type: 'x' }) + '\n')).toBe(true)
    expect(text).not.toContain('"ty{"seq"')
  })

  it('末字节已是换行 → 不多补（无空行夹杂）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1), 'utf8')
    await appendEventLine(file, ev(2))
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l !== '')
    expect(lines).toHaveLength(3) // 版本头 + 2 条事件，无空行
  })

  it('空文件 → 先写版本头（既有行为不回归）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await appendEventLine(file, ev(1))
    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l !== '')
    expect(JSON.parse(lines[0]!)).toEqual({ $daluoFormat: expect.any(Number) })
    expect(lines).toHaveLength(2)
  })
})

describe('load：残尾容忍（与 jsonl.ts loadEvents 同边界）', () => {
  it('★ 末行 JSON 写一半 → 丢弃不抛，保留其前事件', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + '{"seq":2,"ty', 'utf8')
    expect(await loadEventLines(file, parse, { label: 'test' })).toEqual([{ seq: 1, type: 'x' }])
  })

  it('末行残缺 → onTruncated 告知（不静默吞）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + '{"broken":', 'utf8')
    const onTruncated = vi.fn()
    await loadEventLines(file, parse, { label: 'test', onTruncated })
    expect(onTruncated).toHaveBeenCalledTimes(1)
    expect(onTruncated.mock.calls[0]![0]).toMatchObject({ line: 3 }) // 1-based 行号（含版本头行）
  })

  it('中间行损坏 → 仍 fail loud（不误伤真损坏的暴露）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + '{ 这不是 JSON\n' + ev(3), 'utf8')
    await expect(loadEventLines(file, parse, { label: 'test' })).rejects.toThrow(/corrupt test log/)
  })

  it('末行 JSON 合法但 schema 非法 → 仍 throw（逻辑脏数据 ≠ 崩溃残行）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + '{"foo":"bar"}\n', 'utf8')
    const strictParse = (raw: Record<string, unknown>) => {
      if (raw.seq === undefined) throw new Error('缺 seq')
      return raw
    }
    await expect(loadEventLines(file, strictParse, { label: 'test' })).rejects.toThrow(/corrupt test log/)
  })

  it('tolerateTornTail: false → 回严格模式（显式可选）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + '{"broken":', 'utf8')
    await expect(loadEventLines(file, parse, { label: 'test', tolerateTornTail: false }))
      .rejects.toThrow(/corrupt test log/)
  })

  it('只有版本头 + 残缺行（无完整事件作锚）→ throw（与整体非 JSON 同类，真损坏）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + '{"seq":1,"ty', 'utf8')
    await expect(loadEventLines(file, parse, { label: 'test' })).rejects.toThrow(/corrupt test log/)
  })

  it('完整文件 → 全部事件，onTruncated 不触发（不误报）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + ev(2), 'utf8')
    const onTruncated = vi.fn()
    expect(await loadEventLines(file, parse, { label: 'test', onTruncated })).toEqual([
      { seq: 1, type: 'x' },
      { seq: 2, type: 'x' },
    ])
    expect(onTruncated).not.toHaveBeenCalled()
  })
})

describe('loadEventLinesRepairing：读侧容忍 + 立即截断（② 对抗 B1）', () => {
  it('★ 残行修复后再 append、再读仍成功（旧行为：残行变中间坏行 ⇒ 永久 throw）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + '{"seq":2,"ty', 'utf8') // 写一半被杀
    const first = await loadEventLinesRepairing(file, parse, { label: 'workflow-defs' })
    expect(first.map((e) => e.seq)).toEqual([1])
    // 物理残行已被截掉——不是只「读的时候忽略」
    expect(await readFile(file, 'utf8')).toBe(HEADER + ev(1))
    await appendEventLine(file, ev(2))
    const second = await loadEventLinesRepairing(file, parse, { label: 'workflow-defs' })
    expect(second.map((e) => e.seq)).toEqual([1, 2])
  })

  it('干净文件零改动（不误截）', async () => {
    const file = join(await tempDir(), 'log.jsonl')
    await writeFile(file, HEADER + ev(1) + ev(2), 'utf8')
    await loadEventLinesRepairing(file, parse, { label: 'workflow-defs' })
    expect(await readFile(file, 'utf8')).toBe(HEADER + ev(1) + ev(2))
  })
})
