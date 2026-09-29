import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { formatWorkspaceList, runWorkspaceCommand, workspaceUsage } from '../src/workspace.ts'

/** daluo workspace（spec/workspace.md）：注册表 CLI 面——真跑判据 8/9/10 的落点。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wscli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Harness {
  file: string
  cwd: string
  out: string[]
  err: string[]
  run: (argv: string[]) => Promise<number>
}

async function harness(): Promise<Harness> {
  const dir = await tempDir()
  const out: string[] = []
  const err: string[] = []
  const file = join(dir, 'workspaces.jsonl')
  const cwd = dir
  return {
    file,
    cwd,
    out,
    err,
    run: (argv) => runWorkspaceCommand(argv, { out: (l) => out.push(l), err: (l) => err.push(l), file, cwd }),
  }
}

async function project(dir: string, name: string): Promise<string> {
  const root = join(dir, name)
  await mkdir(root, { recursive: true })
  return root
}

describe('daluo workspace：真跑（add / ls / rename / move / remove）', () => {
  it('★ 判据 8：add 两个目录 → ls 按序；rename / move 后 ls 如期', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    const b = await project(h.cwd, 'beta')

    expect(await h.run(['add', a])).toBe(0)
    expect(await h.run(['add', b])).toBe(0)
    expect(h.out.join('\n')).toContain('已登记：alpha')

    h.out.length = 0
    expect(await h.run(['ls'])).toBe(0)
    expect(h.out).toHaveLength(2)
    expect(h.out[0]).toContain('alpha')
    expect(h.out[1]).toContain('beta')

    // 相对目录也要能用（按 cwd 解析）
    const c = await project(h.cwd, 'gamma')
    expect(await h.run(['add', 'gamma'])).toBe(0)
    h.out.length = 0
    await h.run(['ls'])
    expect(h.out.map((l) => l.split('  ')[1])).toEqual(['alpha', 'beta', 'gamma'])

    // rename（按路径寻址）
    h.out.length = 0
    expect(await h.run(['rename', c, 'γ'])).toBe(0)
    // move 到 alpha 前（按 workspaceId 寻址——两套寻址都真跑到了）
    h.out.length = 0
    await h.run(['ls'])
    const gammaId = h.out[2]!.split('  ')[2]!
    expect(await h.run(['move', gammaId, '--before', a])).toBe(0)
    h.out.length = 0
    await h.run(['ls'])
    expect(h.out.map((l) => l.split('  ')[1])).toEqual(['γ', 'alpha', 'beta'])
  })

  it('★ 判据 9：remove 后 ls 不含它，且那个目录的会话文件一个都没少（retaining files and Sessions）', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    // 在该目录里造两个会话文件 + 一个普通文件
    const sessionsDir = join(a, '.daluo', 'sessions')
    await mkdir(sessionsDir, { recursive: true })
    await writeFile(join(sessionsDir, 's-1.jsonl'), '{}\n')
    await writeFile(join(sessionsDir, 's-2.jsonl'), '{}\n')
    await writeFile(join(a, 'README.md'), 'hi')
    const before = await readdir(sessionsDir)

    await h.run(['add', a])
    const wsId = h.out[0]!.match(/\((\S+)\)/)![1]!

    h.out.length = 0
    expect(await h.run(['remove', wsId])).toBe(0)
    expect(h.out[0]).toContain('磁盘文件与会话未改动')

    h.out.length = 0
    await h.run(['ls'])
    expect(h.out.join('\n')).toContain('无已登记的工作区') // 不进列表

    // 「retaining」的直接判据：会话文件与普通文件都在，内容未变
    expect(await readdir(sessionsDir)).toEqual(before)
    expect(await readFile(join(a, 'README.md'), 'utf8')).toBe('hi')
  })

  it('判据 10：整个流程不需要 LLM 凭证（模块不碰 env/凭证，纯本地注册表）', async () => {
    const h = await harness()
    const before = { ...process.env }
    const a = await project(h.cwd, 'alpha')
    expect(await h.run(['add', a])).toBe(0)
    expect(await h.run(['ls'])).toBe(0)
    // 没读任何 LLM 相关 env（注册表路径由调用方注入，模块内不查 process.env）
    expect(process.env).toEqual(before)
  })

  it('幂等：同目录 add 两次 → 第二次说明是幂等命中，事件只有一条', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    await h.run(['add', a])
    h.out.length = 0
    expect(await h.run(['add', a])).toBe(0)
    expect(h.out[0]).toContain('幂等命中')
    const lines = (await readFile(h.file, 'utf8')).split('\n').filter((l) => l.trim() !== '')
    expect(lines).toHaveLength(2) // 版本头 + 1 条事件
  })

  it('★ `--before` 缺值 → 退出码 42（**不能**静默当成「移到末尾」）', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    const b = await project(h.cwd, 'beta')
    await h.run(['add', a])
    await h.run(['add', b])
    h.out.length = 0
    expect(await h.run(['move', b, '--before'])).toBe(42)
    expect(h.err.join('\n')).toContain('缺值')
    expect(h.out).toEqual([]) // 没有真的移动
    h.out.length = 0
    await h.run(['ls'])
    expect(h.out.map((l) => l.split('  ')[1])).toEqual(['alpha', 'beta']) // 顺序未变
  })

  it('用法错误 → 退出码 42；被注册表拒绝（重名）→ 1；找不到目标 → 42', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    const b = await project(h.cwd, 'beta')
    expect(await h.run([])).toBe(42)
    expect(h.err.join('\n')).toContain('用法')
    expect(await h.run(['add'])).toBe(42)
    expect(await h.run(['add', a])).toBe(0)
    expect(await h.run(['add', b])).toBe(0)
    h.err.length = 0
    expect(await h.run(['rename', b, 'alpha'])).toBe(1) // 重名被注册表拒
    expect(h.err.join('\n')).toContain('已被占用')
    expect(await h.run(['rename', join(h.cwd, 'nope'), 'x'])).toBe(42) // 目标不存在
    expect(await h.run(['bogus'])).toBe(42)
    expect(await h.run(['add', join(h.cwd, 'not-there')])).toBe(1) // 目录不存在 → 注册表拒
    expect(h.err.join('\n')).toContain('目录不存在')
  })

  it('★ 判据 11：注册表中间行损坏 → 一行可读错误 + exit 42（不是原始堆栈）', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    await h.run(['add', a])
    // 坏 JSON 后面再跟一行合法事件 → 坏行成了「中间行」，必 throw
    // （纯末行残缺属 torn tail，由 log-io 容忍丢弃——纪律见 spec/jsonl-store.md 演进节）
    await appendFile(h.file, '{ 这不是 JSON\n' +
      JSON.stringify({ seq: 9, ts: 't', type: 'workspace/created', workspaceId: 'w9', root: '/zz', title: 'zz' }) + '\n')
    h.err.length = 0
    h.out.length = 0
    await expect(h.run(['ls'])).resolves.toBe(42)
    expect(h.err.join('\n')).toContain('corrupt workspace log')
    expect(h.err.join('\n')).not.toMatch(/\n\s+at /) // 可读一行，不是 Node 原始栈
  })

  it('★ `--title` 缺值/空串 → 退出码 42（显式空值不能静默回退 basename，spec 自审 1e）', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    expect(await h.run(['add', a, '--title'])).toBe(42) // 缺值（降级成 flag 的那种）
    expect(h.err.join('\n')).toContain('--title 缺值')
    expect(await h.run(['add', a, '--title', ''])).toBe(42) // 显式空串
    expect(h.err.join('\n')).toContain('--title 缺值')
    h.out.length = 0
    await h.run(['ls'])
    expect(h.out.join('\n')).toContain('无已登记的工作区') // 被拒的登记没有落盘
  })

  it('★ 幂等命中 + 传入不同 --title → 提示未生效并给出 rename 出路（spec 决策 2）', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    await h.run(['add', a])
    h.out.length = 0
    expect(await h.run(['add', a, '--title', '新名'])).toBe(0)
    expect(h.out.join('\n')).toContain('幂等命中')
    expect(h.out.join('\n')).toContain('未生效')
    expect(h.out.join('\n')).toContain('rename') // 提示的出路是真实存在的子命令
    // 相同 title / 未传 title → 不提示
    h.out.length = 0
    expect(await h.run(['add', a, '--title', 'alpha'])).toBe(0)
    expect(h.out.join('\n')).not.toContain('未生效')
    h.out.length = 0
    expect(await h.run(['add', a])).toBe(0)
    expect(h.out.join('\n')).not.toContain('未生效')
  })

  it('未知 flag 按布尔语义：不吞后续位置参数（`add --dry-run <dir>` 照常登记）', async () => {
    const h = await harness()
    const a = await project(h.cwd, 'alpha')
    expect(await h.run(['add', '--dry-run', a])).toBe(0)
    h.out.length = 0
    await h.run(['ls'])
    expect(h.out.join('\n')).toContain('alpha') // a 没被 --dry-run 吃掉
  })
})

describe('daluo workspace：格式化（纯逻辑）', () => {
  // 参数解析已并入仓库统一的 parseCliArgs（valueOptions 注入 --title/--before），
  // 不再自持第二套解析器——其行为在 args.test.ts 钉住。
  it('formatWorkspaceList：空表给可行动的指引（不是空输出）', () => {
    expect(formatWorkspaceList([])[0]).toContain('daluo workspace add')
    expect(formatWorkspaceList([{ workspaceId: 'ws-1', root: '/a', title: '甲' }])[0])
      .toBe('1.  甲  /a  ws-1')
  })

  it('usage 文本列出全部子命令（否则用户不知道有这些）', () => {
    const usage = workspaceUsage()
    for (const sub of ['add', 'ls', 'rename', 'move', 'remove']) expect(usage).toContain(sub)
  })
})
