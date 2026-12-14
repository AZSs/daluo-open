import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { readFileTool } from '../../src/agent/tools/read-file.ts'
import { editTool } from '../../src/agent/tools/edit.ts'
import { multieditTool } from '../../src/agent/tools/multiedit.ts'
import { writeFileTool } from '../../src/agent/tools/write-file.ts'
import { gateFileAccess, 校验写前指纹, type FileStamp } from '../../src/agent/file-gate.ts'
import { 扫描文件变动 } from '../../src/agent/file-change-reminder.ts'
import { 字节指纹 } from '../../src/agent/content-hash.ts'
import type { Tool } from '../../src/agent/tool.ts'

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
  r.register(editTool)
  r.register(multieditTool)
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
    await 调用(A, 'read', { path: file })
    await 调用(B, 'read', { path: file })
    expect(错误(await 调用(B, 'write', { path: file, content: 'v2\n' }))).toBe('')
    const aWrite = await 调用(A, 'write', { path: file, content: 'v3\n' })
    expect(错误(aWrite)).toContain('文件已变化')
    expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toBe('v2\n')
  })

  it('★ mtime 被回拨（内容已换）也拦：只比 `cur > mtime` 的旧实现会放行', async () => {
    const file = await tempFile('v1\n')
    const 读时 = (await stat(file)).mtime
    const A = 新会话()
    await 调用(A, 'read', { path: file })
    await writeFile(file, 'v2-other-longer\n', 'utf8')
    const 回拨 = new Date(读时.getTime() - 60_000)
    await utimes(file, 回拨, 回拨)
    expect(错误(await 调用(A, 'write', { path: file, content: 'v3\n' }))).toContain('文件已变化')
  })

  it('★ 同 mtime 替换也拦（内容 hash 分支）', async () => {
    const file = await tempFile('v1\n')
    const st = await stat(file)
    // 直接构造「mtime/size 都与磁盘一致、但读时内容 hash 不同」的戳：只有 hash 判据能抓到
    const A: 会话 = {
      readSet: new Set([file]),
      state: new Map([[file, { mtimeMs: st.mtimeMs, size: st.size, dirty: false, contentHash: '读时内容的哈希' }]]),
    }
    const out = await 调用(A, 'write', { path: file, content: 'v3\n' })
    expect(错误(out)).toContain('内容与读时不一致')
  })

  it('同一 session 连续写不被误拦（写完的戳跟着更新）', async () => {
    const file = await tempFile('v1\n')
    const A = 新会话()
    await 调用(A, 'read', { path: file })
    expect(错误(await 调用(A, 'write', { path: file, content: 'v2\n' }))).toBe('')
    expect(错误(await 调用(A, 'write', { path: file, content: 'v3\n' }))).toBe('')
  })

  it('新文件 write 不需要先 read（既有行为不回归）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cas-new-'))
    dirs.push(dir)
    const file = join(dir, 'new.ts')
    const A = 新会话()
    expect(错误(await 调用(A, 'write', { path: file, content: 'x\n' }))).toBe('')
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


describe('S1-B1：拒绝后必须可恢复（重读不能还是「未变」stub）', () => {
  it('★ 同 mtime 同 size 换内容 ⇒ read 门不再 dedupe（hash 分支）', async () => {
    const file = await tempFile('v1\n')
    const st = await stat(file)
    const state: Map<string, FileStamp> = new Map([[file, {
      mtimeMs: st.mtimeMs, size: st.size, dirty: false, contentHash: '读时的旧哈希',
    }]])
    const out = await gateFileAccess({ op: 'read', path: file, state, readSet: new Set([file]) })
    expect(out.action, 'mtime/size 都没变但 hash 不符 ⇒ 必须真读').toBe('run')
  })

  it('★ 真 read → 同 size 改写 + utimes 精确回拨 → write 被内容 hash 拒，重读拿到新内容', async () => {
    const file = await tempFile('v1\n')
    // 固定到整毫秒：`utimes` 只吃秒 + 纳秒，拿 `stat().mtimeMs` 回拨在 APFS 上会丢亚毫秒精度，
    // 于是 mtime 先变、内容哈希根本没轮到（2026-12-14 CI 实测）。读之前就钉死，回拨才逐位相等。
    const 固定 = new Date('2026-01-01T00:00:00.000Z')
    await utimes(file, 固定, 固定)
    const A = 新会话()
    await 调用(A, 'read', { path: file })
    await writeFile(file, 'v2\n', 'utf8') // 同 size（3 字节）
    await utimes(file, 固定, 固定)
    const out = await 调用(A, 'write', { path: file, content: 'v3\n' })
    expect(错误(out), 'mtime/size 都相同，只有 contentHash 能抓').toContain('内容与读时不一致')
    const 重读 = await 调用(A, 'read', { path: file })
    expect(String(重读.output)).toContain('v2')
  })

  it('★ 写门拒绝后把戳标脏：下一次 read 不再命中 dedupe', async () => {
    const file = await tempFile('v1\n')
    const A = 新会话()
    await 调用(A, 'read', { path: file })
    await writeFile(file, 'v2-longer\n', 'utf8')
    expect(错误(await 调用(A, 'write', { path: file, content: 'v3\n' }))).toContain('文件已变化')
    expect(A.state.get(file)?.dirty, '拒绝必须让旧戳失效').toBe(true)
    const 重读 = await 调用(A, 'read', { path: file })
    expect(String(重读.output), '重读要拿到磁盘新内容，不是「内容未变」').toContain('v2-longer')
    expect(String(重读.output)).not.toContain('内容与上次')
  })
})

describe('S1-B2：CAS 与落盘同临界区（两 session 同时写只允许一个赢）', () => {
  it('★ A、B 都读 v1 后同时写 ⇒ 恰好一个 error，磁盘是赢家内容', async () => {
    const file = await tempFile('v1\n')
    const A = 新会话()
    const B = 新会话()
    await 调用(A, 'read', { path: file })
    await 调用(B, 'read', { path: file })
    const [ra, rb] = await Promise.all([
      调用(A, 'write', { path: file, content: 'A\n' }),
      调用(B, 'write', { path: file, content: 'B\n' }),
    ])
    const errors = [错误(ra), 错误(rb)].filter((e) => e !== '')
    expect(errors, '必须有一个失败（不允许双成功丢更新）').toHaveLength(1)
    expect(['A\n', 'B\n']).toContain(await (await import('node:fs/promises')).readFile(file, 'utf8'))
  })

  it('★ A 读 → B 写 → A edit：old_string 还在也必须拒（S1 原场景的 edit 入口）', async () => {
    const file = await tempFile('v1\nhello\n')
    const A = 新会话()
    const B = 新会话()
    await 调用(A, 'read', { path: file })
    await 调用(B, 'read', { path: file })
    await 调用(B, 'write', { path: file, content: 'v2\nhello\n' })
    const out = await 调用(A, 'edit', { path: file, old_string: 'hello', new_string: 'hi' })
    expect(错误(out)).toContain('文件已变化')
    expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toBe('v2\nhello\n')
  })

  it('★ multiedit 多文件：第二个文件已变 ⇒ 整批拒、第一个文件不动', async () => {
    const f1 = await tempFile('a\n')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cas-multi-'))
    dirs.push(dir)
    const f2 = join(dir, 'y.ts')
    await writeFile(f2, 'b\n', 'utf8')
    const A = 新会话()
    const B = 新会话()
    await 调用(A, 'read', { path: f1 })
    await 调用(A, 'read', { path: f2 })
    await 调用(B, 'read', { path: f2 })
    await 调用(B, 'write', { path: f2, content: 'b2\n' })
    const out = await 调用(A, 'multiedit', { edits: [
      { path: f1, old_string: 'a', new_string: 'A' },
      { path: f2, old_string: 'b', new_string: 'B' },
    ] })
    expect(错误(out)).toContain('文件已变化')
    const { readFile } = await import('node:fs/promises')
    expect(await readFile(f1, 'utf8'), '第一个文件必须零写盘').toBe('a\n')
  })
})


describe('S1 复审补强：新文件并发 / 锁内复核红测 / 写后指纹', () => {
  it('★ 两个 session 并发**新建**同一路径 ⇒ 恰好一个 error（expected-absent CAS）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cas-new-race-'))
    dirs.push(dir)
    const file = join(dir, 'new.ts')
    const A = 新会话()
    const B = 新会话()
    const [ra, rb] = await Promise.all([
      调用(A, 'write', { path: file, content: 'A\n' }),
      调用(B, 'write', { path: file, content: 'B\n' }),
    ])
    const errors = [错误(ra), 错误(rb)].filter((e) => e !== '')
    expect(errors, '新文件也只能有一个赢').toHaveLength(1)
    expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toMatch(/^[AB]\n$/)
  })

  it('★ edit 的锁内复核：注入过期指纹 ⇒ 直接 error（不靠 gate 拒）', async () => {
    const file = await tempFile('v2\n')
    const out = await editTool.run({
      path: file,
      old_string: 'v2',
      new_string: 'v3',
      __expectedFileStamps: { [file]: { mtimeMs: 1 } },
    })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('mtime 与读时不一致')
    expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toBe('v2\n')
  })

  it('★ multiedit 的锁内复核：注入过期指纹 ⇒ error 且带 MULTIEDIT 前缀、零写盘', async () => {
    const file = await tempFile('v2\n')
    const out = await multieditTool.run({
      edits: [{ path: file, old_string: 'v2', new_string: 'v3' }],
      __expectedFileStamps: { [file]: { mtimeMs: 1 } },
    })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toMatch(/multiedit/i)
    expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toBe('v2\n')
  })

  it('校验写前指纹：expected-absent 但文件已存在 ⇒ error；文件不存在 ⇒ 放行；非 ENOENT 不吞', async () => {
    const file = await tempFile('x\n')
    expect(await 校验写前指纹({ __expectedFileStamps: { [file]: { absent: true } } }, file)).toContain('已出现')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cas-absent-'))
    dirs.push(dir)
    const ghost = join(dir, 'ghost.ts')
    expect(await 校验写前指纹({ __expectedFileStamps: { [ghost]: { absent: true } } }, ghost)).toBeUndefined()
  })

  it('★ 自己写完之后保留内容基线：外部等长改写 + mtime 回拨 ⇒ 仍被 hash 拒', async () => {
    const file = await tempFile('v1\n')
    const 固定 = new Date('2026-01-01T00:00:00.000Z')
    await utimes(file, 固定, 固定)
    const A = 新会话()
    await 调用(A, 'read', { path: file })
    expect(错误(await 调用(A, 'write', { path: file, content: 'v2\n' }))).toBe('')
    // 成功写入后 `recordFileState` 把戳的 mtime 更新成「写时的现在」；测试要验的是内容基线，
    // 所以把盘面与戳一起钉回固定毫秒，让 mtime/size 都相等、只剩 hash 可判。
    await utimes(file, 固定, 固定)
    A.state.set(file, { ...A.state.get(file)!, mtimeMs: 固定.getTime() })
    await writeFile(file, 'v3\n', 'utf8') // 同 size
    await utimes(file, 固定, 固定)
    expect(错误(await 调用(A, 'write', { path: file, content: 'v4\n' }))).toContain('内容与读时不一致')
  })

  it('★ 提醒扫描：mtime 与 size 都相同、内容变了也要报（不许漏报）', async () => {
    const file = '/tmp/never-read-by-scan.txt'
    const 旧 = Buffer.from('v1\n')
    const 新 = Buffer.from('v2\n') // 同 size
    const state: Map<string, FileStamp> = new Map([[file, {
      mtimeMs: 1000, size: 旧.byteLength, dirty: false, contentHash: 字节指纹(旧), content: 'v1\n',
    }]])
    const 提醒 = await 扫描文件变动({ state, 读文件: async () => ({ mtimeMs: 1000, bytes: 新 }) })
    expect(提醒).toHaveLength(1)
    expect(提醒[0]).toContain('外部文件变动')
  })

  it('dispatch 真的把期望指纹注入给 edit / multiedit（不是只给 write）', async () => {
    const file = await tempFile('a\n')
    const 捕获: Record<string, unknown>[] = []
    const stub = (name: string): Tool => ({
      name, description: 'stub', parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, edits: { type: 'array', items: { type: 'object' } } },
      },
      readOnly: false, fileAccess: { op: 'edit' },
      run: async (input) => { 捕获.push(input); return { kind: 'success', output: 'ok' } },
    })
    const A = 新会话()
    const reg = new ToolRegistry()
    reg.register(readFileTool)
    reg.register(stub('edit'))
    reg.register(stub('multiedit'))
    const 调 = (toolName: string, input: Record<string, unknown>) =>
      executeCall(new Context(), reg, { toolCallId: `c-${Math.random()}`, toolName, input }, A.readSet, A.state)
    await 调('read', { path: file })
    await 调('edit', { path: file })
    await 调('multiedit', { edits: [{ path: file, old_string: 'a', new_string: 'b' }] })
    expect(捕获).toHaveLength(2)
    for (const input of 捕获) {
      const 表 = input.__expectedFileStamps as Record<string, unknown>
      expect(表?.[file], `${String(input.path ?? 'edits')} 必须拿到注入戳`).toBeDefined()
    }
  })
})
