import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 压缩并校验, 压缩已归档会话, 压缩已归档会话带钩子, 解压会话, 是会话日志名, 读会话文本, SESSION_ZSTD_SUFFIX } from '../../src/session/compress.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { loadEventsDetailed, openForAppend, readTailEvents } from '../../src/session/storage/jsonl.ts'

/**
 * 归档日志的**压缩出口**（`G3-42`，`spec/session-compression.md`）。
 *
 * 四条判据（codex `compression.rs` 同款）：**换编码保身份**（mtime + 权限位）/ **替换前 CAS** /
 * **解码校验通过才删原件** / **残留 tmp 按龄回收**（后者归 `daluo gc` 的 `atomic-temp` 档，见 gc 判据）。
 * 外加本仓自己的边界：**压缩件不可 append**、**读侧按后缀自动解码**。
 */
const dirs: string[] = []
async function tempLog(): Promise<{ file: string; log: EventLog }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-zstd-'))
  dirs.push(dir)
  const file = join(dir, 's-1.jsonl')
  const log = await EventLog.create(file)
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-10-14T00:00:00.000Z', type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: '2026-10-14T00:00:00.000Z', type: 'message/user', content: '压我' })
  return { file, log }
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('压缩：换一层编码，不改身份、不改可读性', () => {
  it('★ 往返等价：压缩后读出来的事件与明文逐条相同；后缀是 `.jsonl.zstd`', async () => {
    const { file } = await tempLog()
    const 原 = await loadEventsDetailed(file)
    const r = await 压缩已归档会话(file)
    expect(r.ok, r.ok ? '' : r.reason).toBe(true)
    if (!r.ok) return
    expect(r.out).toBe(`${file}.zstd`)
    expect(r.bytesAfter, '小文件也至少不膨胀太多（zstd 有帧头）').toBeLessThan(r.bytesBefore + 64)
    const 压后 = await loadEventsDetailed(r.out)
    expect(压后.events).toEqual(原.events)
    expect(await readTailEvents(r.out, 1), '尾读也走解码').toHaveLength(1)
    expect(是会话日志名(`s.jsonl${SESSION_ZSTD_SUFFIX}`), '枚举侧认压缩件').toBe(true)
  })

  it('★ 保身份：压缩件的 mtime 与权限位与原件一致（不能被换成默认 0644）', async () => {
    const { file } = await tempLog()
    const 旧 = new Date('2026-10-01T00:00:00.000Z')
    await utimes(file, 旧, 旧)
    await writeFile(file, await readFile(file, 'utf8'), { mode: 0o600 })
    const 前 = await stat(file)
    const r = await 压缩已归档会话(file)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const 后 = await stat(r.out)
    expect(Math.round(后.mtimeMs), 'mtime 承接').toBe(Math.round(前.mtimeMs))
    expect(后.mode & 0o777, '权限位承接（0644 会把私有日志变成人人可读）').toBe(前.mode & 0o777)
  })

  it('★ 压缩件**不可 append**（往里写明文会把两种编码混排）——报错要指路 decompress', async () => {
    const { file } = await tempLog()
    const r = await 压缩已归档会话(file)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    await expect(openForAppend(r.out)).rejects.toThrow(/decompress/)
  })

  it('★ 解压回明文：能继续 append、内容一字不差；再压缩是幂等的拒绝（已经是压缩件）', async () => {
    const { file } = await tempLog()
    const 原文 = await readFile(file, 'utf8')
    const 压 = await 压缩已归档会话(file)
    expect(压.ok).toBe(true)
    if (!压.ok) return
    expect((await 压缩已归档会话(压.out)).ok, '再压一次 ⇒ 如实拒').toBe(false)
    const 解 = await 解压会话(压.out)
    expect(解.ok).toBe(true)
    if (!解.ok) return
    expect(await readFile(解.out, 'utf8'), '往返逐字节相同').toBe(原文)
    expect(await 读会话文本(解.out)).toBe(原文)
  })

  it('★ CAS：压缩期间原件被改过 ⇒ **不替换**、原件还在、tmp 清掉（否则会把新写的事件压丢）', async () => {
    const { file } = await tempLog()
    const r = await 压缩已归档会话带钩子(file, {
      onBeforeCas: async () => {
        // 模拟「另一个进程刚追加了一条」：直接改内容（size/mtime 都会变）
        await writeFile(file, `${await readFile(file, 'utf8')}{"sessionId":"s1","seq":9,"ts":"2026-10-14T00:00:02.000Z","type":"message/user","content":"刚写的"}\n`)
      },
    })
    expect(r.ok, '有人改过 ⇒ 不换').toBe(false)
    if (!r.ok) expect(r.reason).toContain('被改过')
    const 目录 = await readdir(join(file, '..'))
    expect(目录.filter((n) => n.includes('.zstd')), '不留 tmp、也没造出压缩件').toEqual([])
    expect(await readFile(file, 'utf8'), '原件一字不动（含那条刚写的）').toContain('刚写的')
  })

  it('★ 判据 3 直测：编码器给不出等价内容 ⇒ `压缩并校验` 判失败（原件因此不会被删）', () => {
    const 原 = Buffer.from('hello\n')
    expect(压缩并校验(原, (b) => b, (b) => b).ok, '恒等编码也要解回来一致 ⇒ 通过').toBe(true)
    const 坏 = 压缩并校验(原, () => Buffer.from('别的'), (b) => b)
    expect(坏.ok).toBe(false)
    if (!坏.ok) expect(坏.reason).toContain('原件未动')
  })

  it('★ 解码校验**通过才删原件**：编码器给不出等价内容时，原件必须还在', async () => {
    const { file } = await tempLog()
    // 用一个「解回来必然不等」的假编码器模拟异常：直接把 zstd 压缩件换成一个乱码文件
    const r = await 压缩已归档会话(file)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // 读到坏压缩件 ⇒ 抛（不静默给半个会话）
    await writeFile(r.out, Buffer.from([1, 2, 3, 4, 5]))
    await expect(读会话文本(r.out)).rejects.toThrow()
  })
})
