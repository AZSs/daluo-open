import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'

import { createWorktreeTool, worktreeDirOf } from '../../../src/agent/tools/worktree.ts'
import { createNotifyTool } from '../../../src/agent/tools/notify.ts'
import { createMonitorTool } from '../../../src/agent/tools/monitor.ts'

/**
 * **编排类工具面**（`P2`，spec/tools.md「工具清单」）：worktree（并行隔离）/ notify（提醒人）/
 * monitor（等产物变化）。判据：三个工具都**真做事**或**如实失败**——没有"静默成功"的通道。
 */

const exec = promisify(execFile)
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true })
})
async function gitRepo(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'daluo-wt-'))
  清理.push(dir)
  await exec('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  await exec('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir })
  return dir
}

describe('worktree 工具（list/add/remove；只在本仓 .daluo/worktrees 下）', () => {
  it('★ add 建出真工作树 → list 看得到 → remove 删得掉', async () => {
    const cwd = await gitRepo()
    const tool = createWorktreeTool({ cwd })
    const add = await tool.run({ action: 'add', branch: 'wt-one' })
    expect(add.kind, add.kind === 'error' ? add.message : '').toBe('success')
    const 路径 = worktreeDirOf(cwd, 'wt-one')
    expect(existsSync(路径), '工作树真建出来了').toBe(true)
    const list = await tool.run({ action: 'list' })
    expect(list.kind === 'success' ? String(list.output) : '').toContain(路径)
    const rm = await tool.run({ action: 'remove', branch: 'wt-one' })
    expect(rm.kind, rm.kind === 'error' ? rm.message : '').toBe('success')
    expect(existsSync(路径), '工作树目录已删').toBe(false)
  })

  it('★ 拒绝越界路径/非法分支；脏工作树 remove 失败并如实报（不加 --force）', async () => {
    const cwd = await gitRepo()
    const tool = createWorktreeTool({ cwd })
    expect((await tool.run({ action: 'add', branch: '../escape' })).kind).toBe('error')
    expect((await tool.run({ action: 'add', branch: 'ok-branch' })).kind).toBe('success')
    const 脏 = worktreeDirOf(cwd, 'ok-branch')
    writeFileSync(join(脏, '未提交.txt'), 'x')
    const rm = await tool.run({ action: 'remove', branch: 'ok-branch' })
    expect(rm.kind, '脏工作树不该被静默删掉').toBe('error')
    if (rm.kind === 'error') expect(rm.message).toContain('git')
  })
})

describe('notify 工具（真发或如实失败，不假装成功）', () => {
  it('★ 注入通道成功 ⇒ 回执点明通道；不支持 ⇒ error 并让人别假定已提醒', async () => {
    const ok = createNotifyTool({ send: async () => ({ channel: 'desktop', detail: '测试通道' }) })
    const r = await ok.run({ title: '跑完了', body: '3 条用例全过' })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect(String(r.output)).toContain('测试通道')
    const 无通道 = createNotifyTool({ send: async () => ({ channel: 'unsupported', detail: '没有通道' }) })
    const e = await 无通道.run({ title: 't', body: 'b' })
    expect(e.kind).toBe('error')
    if (e.kind === 'error') expect(e.message).toContain('没有通道')
    expect((await ok.run({ title: 't', body: '' })).kind).toBe('error')
  })
})

describe('monitor 工具（等 mtime/size 变化；超时如实说没变）', () => {
  it('★ 文件被改 ⇒ 返回「变了」；超时 ⇒ 返回「没有变化」；路径不存在 ⇒ 立即报错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-mon-'))
    清理.push(dir)
    const 文件 = join(dir, 'build.log')
    writeFileSync(文件, 'line1')
    const tool = createMonitorTool({ cwd: dir })
    const 等 = tool.run({ path: 'build.log', timeoutMs: 5_000 })
    setTimeout(() => writeFileSync(文件, 'line1\nline2'), 150)
    const r = await 等
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect(String(r.output)).toContain('变了')
    const 超时 = await tool.run({ path: 'build.log', timeoutMs: 80 })
    expect(超时.kind).toBe('success')
    if (超时.kind === 'success') expect(String(超时.output)).toContain('没有变化')
    const 缺 = await tool.run({ path: 'nope.log', timeoutMs: 50 })
    expect(缺.kind).toBe('error')
  })
})
