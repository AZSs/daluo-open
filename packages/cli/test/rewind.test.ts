import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createCheckpoint } from '@daluo/core/internal'

import { rewindUsage, runRewindCommand } from '../src/rewind.ts'

/** daluo rewind（spec/workspace-rewind.md；P0-8 第三片）：文件时间线的用户入口。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rewind-'))
  dirs.push(dir)
  return dir
}
// 清理要**带重试**：本仓记过一次同族抖动（`TODO.md`：临时仓库清理与未退出的 git 进程竞态
// `ENOTEMPTY …/.git/ai`，`46c02f9` 修过）。本文件在临时目录里跑**真 git**，同一竞态面又回来了——
// 退避重试是既有修法（`rm` 的 `maxRetries`/`retryDelay`），不掩盖真失败（重试耗尽仍会抛）。
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 收集输出的 io（与 session 测试同形态：不碰真 stdout）。 */
function collector(cwd: string) {
  const out: string[] = []
  const err: string[] = []
  return {
    io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l), cwd },
    out: () => out.join('\n'),
    err: () => err.join('\n'),
  }
}

describe('daluo rewind（CLI 面）', () => {
  it('usage 与真实子命令一致（不出现已被解析器否掉的 --to 形态）', () => {
    const usage = rewindUsage()
    expect(usage).toContain('daluo rewind ls')
    expect(usage).toContain('daluo rewind to <hash>')
    expect(usage).not.toContain('daluo rewind --to')
  })

  it('★ run.ts 总 usage 也与真实子命令一致（否则用户第一眼学到的就是错的）', async () => {
    const runSource = await readFile(new URL('../src/run.ts', import.meta.url), 'utf8')
    expect(runSource).toContain('daluo rewind [ls|to <hash>]')
    expect(runSource).not.toContain('daluo rewind [--to')
  })

  it('没有快照 → exit 42 + 说清为什么（不是静默空列表）', async () => {
    const cwd = await tempDir()
    const c = collector(cwd)
    expect(await runRewindCommand([], c.io)).toBe(42)
    expect(c.err()).toContain('还没有快照')
  })

  it('★ 列表 → 回退：改坏的文件回到快照内容（端到端走 CLI 面）', async () => {
    const cwd = await tempDir()
    const target = join(cwd, 'a.txt')
    await writeFile(target, 'v1', 'utf8')
    const cp = await createCheckpoint({ cwd, label: 'before: edit a.txt' })
    expect(cp.ok).toBe(true)
    await writeFile(target, 'v2-改坏了', 'utf8')

    // 列表
    const list = collector(cwd)
    expect(await runRewindCommand([], list.io)).toBe(0)
    expect(list.out()).toContain('before: edit a.txt')
    expect(list.out()).toContain(cp.checkpoint!.slice(0, 12)) // 短 hash 可复制
    expect(list.out()).toContain('rewind to')

    // 回退（整树）
    const back = collector(cwd)
    expect(await runRewindCommand(['to', cp.checkpoint!], back.io)).toBe(0)
    expect(back.out()).toContain('已回到')
    expect(await readFile(target, 'utf8')).toBe('v1') // ★ 真的回去了
  })

  it('★ 选择性回退：--path 只回那一个文件，别的改动保留', async () => {
    const cwd = await tempDir()
    const a = join(cwd, 'a.txt')
    const b = join(cwd, 'b.txt')
    await writeFile(a, 'a-v1', 'utf8')
    await writeFile(b, 'b-v1', 'utf8')
    const cp = await createCheckpoint({ cwd, label: 'cp' })
    await writeFile(a, 'a-v2', 'utf8')
    await writeFile(b, 'b-v2', 'utf8')

    const c = collector(cwd)
    expect(await runRewindCommand(['to', cp.checkpoint!, '--path', 'a.txt'], c.io)).toBe(0)
    expect(c.out()).toContain('a.txt')
    expect(await readFile(a, 'utf8')).toBe('a-v1') // 回来了
    expect(await readFile(b, 'utf8')).toBe('b-v2') // ★ 没被连带回滚
  })

  it('用法错误 → exit 42：--path 单独用 / 不认识的参数 / 缺值', async () => {
    const cwd = await tempDir()
    const a = collector(cwd)
    expect(await runRewindCommand(['to'], a.io)).toBe(42) // 缺 <hash>
    expect(a.err()).toContain('缺 <hash>')

    const b = collector(cwd)
    expect(await runRewindCommand(['ls', '--path', 'a.txt'], b.io)).toBe(42) // --path 没跟 to
    expect(b.err()).toContain('--path 只能跟着')

    const c = collector(cwd)
    expect(await runRewindCommand(['rm-rf'], c.io)).toBe(42)
    expect(c.err()).toContain('不认识的子命令')

    const d = collector(cwd)
    expect(await runRewindCommand(['ls', 'extra'], d.io)).toBe(42)
    expect(d.err()).toContain('不认识的参数')

    const e = collector(cwd)
    expect(await runRewindCommand(['to', 'hash', 'extra'], e.io)).toBe(42)
    expect(e.err()).toContain('多余的位置参数')
  })

  it('★ 列表把**代价**摆出来（条数 + 体积 + 关掉的出口）——G3-17 第三格', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'v1', 'utf8')
    await createCheckpoint({ cwd: dir, label: 'cp1' })

    const c = collector(dir)
    expect(await runRewindCommand(['ls'], c.io)).toBe(0)
    expect(c.out()).toContain('影子仓库：1 个快照')
    expect(c.out()).toMatch(/B|KB|MB/) // 体积带单位（量得出来，不是空话）
    expect(c.out()).toContain('DALUO_SNAPSHOT') // ★ 关掉的出口也写在用户看得见的地方
    expect(rewindUsage()).toContain('代价') // usage 里同样写明
  })

  it('★ 列表显示快照对应的**会话位置**（有就显示、没有就不编）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'v1', 'utf8')
    await createCheckpoint({ cwd: dir, label: 'before: a.txt', seq: 7 }) // 带位置（自动打点的形状）
    await writeFile(join(dir, 'a.txt'), 'v2', 'utf8')
    await createCheckpoint({ cwd: dir, label: '手动打点' }) // 不带位置（旧快照/手工）

    const c = collector(dir)
    expect(await runRewindCommand(['ls'], c.io)).toBe(0)
    expect(c.out()).toContain('← 会话 seq 7') // ★ 有位置的显式标出
    // ★ 不带位置的那条不许编一个数字：它的行里没有「会话 seq」
    const 手动行 = c.out().split('\n').find((l) => l.includes('手动打点'))!
    expect(手动行).not.toContain('会话 seq')
    expect(c.out()).toContain('daluo session revert') // 指路到「文件 + 对话一起回」
  })

  it('hash 打错 → exit 1（不是 2：不能冒充用法错误——也可能是环境问题）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await createCheckpoint({ cwd, label: 'cp' })

    const c = collector(cwd)
    expect(await runRewindCommand(['to', 'deadbeefdeadbeef'], c.io)).toBe(1)
    expect(c.err()).toContain('回退失败')
    expect(c.err()).toContain('daluo rewind') // 给出下一步怎么做
  })
})
