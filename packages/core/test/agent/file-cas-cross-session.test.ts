import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { readFileTool } from '../../src/agent/tools/read-file.ts'
import { writeFileTool } from '../../src/agent/tools/write-file.ts'
import { gateFileAccess, type FileStamp } from '../../src/agent/file-gate.ts'

/**
 * S1 写前指纹校验（跨 session 乐观并发控制）。
 *
 * workflow 的每个 node 是**独立 session**（`${workflowId}/${nodeId}`），文件门状态按会话隔离
 * ⇒ A 读到的版本戳只有 A 看得见。判据必须是**落盘前重算磁盘状态**，而不是共享 `readSet`。
 *
 * 旧实现只比 `cur > stamp.mtimeMs`：mtime 回拨（rsync/恢复/utimes）或同毫秒替换会被静默放行，
 * A 基于 v1 的推理落进 v2 之上。现在按 mtime → size → 内容 hash 逐级比对。
 */

const dirs: string[] = []
async function tempFile(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cas-'))
  dirs.push(dir)
  const file = join(dir, 'x.ts')
  await writeFile(file, content, 'utf8')
  return file
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const registry = (() => {
  const r = new ToolRegistry()
  r.register(readFileTool)
  r.register(writeFileTool)
  return r
})()

interface 会话 {
  readSet: Set<string>
  state: Map<string, FileStamp>
}
const 新会话 = (): 会话 => ({ readSet: new Set(), state: new Map() })
const 调用 = (s: 会话, toolName: string, input: Record<string, unknown>) =>
  executeCall(new Context(), registry, { toolCallId: `c-${Math.random()}`, toolName, input }, s.readSet, s.state)
const 错误 = (out: { output: unknown }): string =>
  (out.output as { error?: string } | null)?.error ?? ''

describe('S1 跨 session 写前校验', () => {
  it('★ A 读 → B 写 → A 写：A 得到 error（不静默覆盖），且磁盘保留 B 的内容', async () => {
    const file = await tempFile('v1\n')
    const A = 新会话()
    const B = 新会话()
    await 调用(A, 'read_file', { path: file })
    await 调用(B, 'read_file', { path: file })
    expect(错误(await 调用(B, 'write_file', { path: file, content: 'v2\n' }))).toBe('')
    const aWrite = await 调用(A, 'write_file', { path: file, content: 'v3\n' })
    expect(错误(aWrite)).toContain('文件已变化')
    expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toBe('v2\n')
  })

  it('★ mtime 被回拨（内容已换）也拦：只比 `cur > mtime` 的旧实现会放行', async () => {
    const file = await tempFile('v1\n')
    const 读时 = (await stat(file)).mtime
    const A = 新会话()
    await 调用(A, 'read_file', { path: file })
    await writeFile(file, 'v2-other-longer\n', 'utf8')
    const 回拨 = new Date(读时.getTime() - 60_000)
    await utimes(file, 回拨, 回拨)
    expect(错误(await 调用(A, 'write_file', { path: file, content: 'v3\n' }))).toContain('文件已变化')
  })

  it('★ 同 mtime 替换也拦（内容 hash 分支）', async () => {
    const file = await tempFile('v1\n')
    const st = await stat(file)
    // 直接构造「mtime/size 都与磁盘一致、但读时内容 hash 不同」的戳：只有 hash 判据能抓到
    const A: 会话 = {
      readSet: new Set([file]),
      state: new Map([[file, { mtimeMs: st.mtimeMs, size: st.size, dirty: false, contentHash: '读时内容的哈希' }]]),
    }
    const out = await 调用(A, 'write_file', { path: file, content: 'v3\n' })
    expect(错误(out)).toContain('内容与读时不一致')
  })

  it('同一 session 连续写不被误拦（写完的戳跟着更新）', async () => {
    const file = await tempFile('v1\n')
    const A = 新会话()
    await 调用(A, 'read_file', { path: file })
    expect(错误(await 调用(A, 'write_file', { path: file, content: 'v2\n' }))).toBe('')
    expect(错误(await 调用(A, 'write_file', { path: file, content: 'v3\n' }))).toBe('')
  })

  it('新文件 write 不需要先 read（既有行为不回归）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cas-new-'))
    dirs.push(dir)
    const file = join(dir, 'new.ts')
    const A = 新会话()
    expect(错误(await 调用(A, 'write_file', { path: file, content: 'x\n' }))).toBe('')
  })

  it('mtime + size 都一致时 gate 才走 hash（单元层：size 不一致直接拒）', async () => {
    const file = await tempFile('12345\n')
    const st = await stat(file)
    const state: Map<string, FileStamp> = new Map([[file, { mtimeMs: st.mtimeMs, size: st.size + 1, dirty: false }]])
    const out = await gateFileAccess({ op: 'write', path: file, state, readSet: new Set([file]) })
    expect(out.action).toBe('deny')
    expect(out.action === 'deny' ? out.message : '').toContain('大小与读时不一致')
  })
})
