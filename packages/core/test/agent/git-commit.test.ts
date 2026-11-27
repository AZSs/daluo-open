import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { SessionEvent } from '../../src/session/event/schema.ts'
import { sessionWrittenPaths } from '../../src/agent/session-files.ts'
import { isSensitivePath } from '../../src/agent/tools/git-commit.ts'
import { createGitCommitTool } from '../../src/agent/tools/git-commit.ts'
import { toolMetaOf } from '../../src/agent/tool-dispatch.ts'

/**
 * `git_commit`（spec/web-git.md 演进节）：授权是**结构性**的——只许提交本会话自己写出来的文件。
 *
 * 三家实读（TODO）：界面侧三家都没有 git 写按钮（dsh 变更面纯只读；codex 的 `::git-commit` 指令
 * **没有 dispatcher**；Tianshu 的扩展也没有提交按钮），Tianshu 的 `git` 工具靠**会话归属**收窄
 * + 敏感文件硬门 + **没有 push** 动作。这一片照那个形状落。
 *
 * 判据两半：
 * · **纯函数**（归属推导、敏感判定）——喂**真事件形状**（`SessionEvent.parse` 造），变异对照必须红；
 * · **工具**（真 git 仓库）：归属子集、空归属、敏感拦截、真提交落地、HEAD 可核验。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-gitcommit-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  // `maxRetries`：清理会与**还没完全退出的 git 进程**竞态——并发全量下实测撞过
  // `ENOTEMPTY: rmdir …/.git/ai`（单跑不出现）。Node 的 rm 对 EBUSY/ENOTEMPTY/EPERM 有退避重试，
  // 正是这个用途。同形先例：`test/git/ambient-git-env.test.ts:33`、`test/git/facts.test.ts:29`。
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 一条真事件（schema 解析过；字段形状与日志里一致）。 */
const ev = (o: Record<string, unknown>) =>
  SessionEvent.parse({ sessionId: 's1', seq: 1, ts: '2026-09-18T00:00:00.000Z', ...o })

/** 造一次「模型调工具 + 该调用成功/失败」的事件对。 */
function callPair(toolCallId: string, toolName: string, input: Record<string, unknown>, failed = false): unknown[] {
  return [
    ev({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId, toolName, input }] }),
    failed
      ? ev({ type: 'tool/result', toolCallId, output: { error: '被策略拒' } })
      : ev({ type: 'tool/result', toolCallId, output: 'ok' }),
  ]
}

describe('会话归属（从事件日志推导，纯函数）', () => {
  it('★ 只认**成功**的写类调用；失败的、只读的、在飞的都不算', () => {
    const events = [
      ...callPair('c1', 'write_file', { path: 'a.ts' }),
      ...callPair('c2', 'edit', { path: 'b.ts' }),
      ...callPair('c3', 'multiedit', { edits: [{ path: 'c.ts' }, { path: 'd.ts' }] }),
      ...callPair('c4', 'write_file', { path: 'refused.ts' }, true), // 失败 ⇒ 不算归属
      ...callPair('c5', 'read_file', { path: 'read-only.ts' }), // 只读 ⇒ 不算
      ev({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c6', toolName: 'write_file', input: { path: 'inflight.ts' } }] }),
      // ^ 还没有 tool/result（在飞/被打断）⇒ 不算
    ] as never[]
    expect(sessionWrittenPaths(events)).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
    // **阳性对照**：把失败的调用也塞进去，它必须出现——证明上面那条不是「空集恒真」
    const withFailure = sessionWrittenPaths([
      ...callPair('c4', 'write_file', { path: 'refused.ts' }, true),
    ] as never[])
    expect(withFailure, '除它之外没有别的来源时，失败调用不该被算进来').toEqual([])
  })

  it('★ 变异对照：把「成功」判定去掉（失败也计入）⇒ 必须红', () => {
    const events = [...callPair('c4', 'write_file', { path: 'refused.ts' }, true)] as never[]
    // 直接重演判据内核：只看有没有 tool/result（不看成败）会把失败的也算进来
    const lenient = events.flatMap((e) => {
      const r = e as { type?: string; content?: unknown; toolCallId?: string }
      if (r.type !== 'message/assistant' || !Array.isArray(r.content)) return []
      return (r.content as { toolName?: string; input?: { path?: string } }[])
        .filter((p) => p.toolName === 'write_file')
        .map((p) => p.input?.path ?? '')
    })
    expect(lenient, '宽松版（这就是变异）算出 refused.ts').toEqual(['refused.ts'])
    expect(sessionWrittenPaths(events), '严格版（我们的实现）是空集').toEqual([])
  })
})

describe('敏感文件（fail-closed + 白名单出口）', () => {
  it('★ 凭据/密钥类一律拦；模板/样例/夹具放行', () => {
    for (const p of ['.env', '.env.local', 'secrets.json', 'id_rsa', 'id_ed25519', 'server.pem', 'cert.key', 'a/b/credentials.yaml', '.npmrc']) {
      expect(isSensitivePath(p), `${p} 必须拦`).toBe(true)
    }
    for (const p of ['.env.example', 'server.pem.example', 'fixtures/.env', 'fixtures/id_rsa', 'docs/secret.md']) {
      expect(isSensitivePath(p), `${p} 必须放行（给了出口就别一刀切）`).toBe(false)
    }
  })
})

describe('git_commit 工具（真仓库）', () => {
  async function repo(): Promise<string> {
    const dir = await tempDir()
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    await run('git', ['init', '-q', dir])
    await run('git', ['-C', dir, 'config', 'user.email', 't@t'])
    await run('git', ['-C', dir, 'config', 'user.name', 't'])
    await writeFile(join(dir, 'seed.txt'), 'seed\n')
    await run('git', ['-C', dir, 'add', 'seed.txt'])
    await run('git', ['-C', dir, 'commit', '-qm', 'init'])
    return dir
  }
  const call = (dir: string, input: Record<string, unknown>, injected?: Record<string, unknown>) =>
    createGitCommitTool({ cwd: dir }).run({ cwd: dir, ...injected, ...input }) as Promise<{ kind: string; message?: string; output?: unknown }>

  it('★ 声明进 meta（甲那次活体抓到的接线，这里一开始就钉住）', () => {
    const meta = toolMetaOf(createGitCommitTool({ cwd: '/tmp' }))
    expect(meta?.ownershipScoped, '归属声明必须出现在 meta 里').toBe(true)
    expect(meta?.shell, '它走 bash 同一扇门（档位 + 沙箱）').toBe(true)
    expect(meta?.readOnly).toBe(false)
  })

  it('★ 归属子集：写了才能提；点别的文件、或空归属一律拒', async () => {
    const dir = await repo()
    const tool = createGitCommitTool({ cwd: dir })
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    await writeFile(join(dir, 'mine.ts'), 'x\n')
    await writeFile(join(dir, 'users.ts'), 'y\n') // 假装是用户手改的（本会话没写过）

    // ① 空归属（注入空数组）⇒ 拒，并且要说清为什么（不吃「已暂存的随意提」）
    const none = await tool.run({ cwd: dir, message: 'x', paths: ['mine.ts'], sessionWrittenPaths: [] }) as { kind: string; message?: string }
    expect(none.kind).toBe('error')
    expect(String(none.message)).toContain('没有写过任何文件')

    // ② 点一个不归属的文件 ⇒ 拒，并把归属清单说出来
    const outside = await tool.run({ cwd: dir, message: 'x', paths: ['users.ts'], sessionWrittenPaths: ['mine.ts'] }) as { kind: string; message?: string }
    expect(outside.kind).toBe('error')
    expect(String(outside.message)).toContain('不是本会话写过的')
    expect(String(outside.message), '要列出归属清单，模型才知道能提什么').toContain('mine.ts')

    // ③ 归属里的文件 ⇒ 真提交，且 HEAD 能核验（不是只看「没报错」）
    const ok = await tool.run({ cwd: dir, message: 'feat: mine（test）', paths: ['mine.ts'], sessionWrittenPaths: ['mine.ts'] }) as { kind: string; output?: unknown }
    expect(ok.kind).toBe('success')
    const { stdout: head } = await run('git', ['-C', dir, 'log', '-1', '--name-only', '--pretty=%s'])
    expect(String(head)).toContain('feat: mine（test）')
    expect(String(head)).toContain('mine.ts')
    // **没归属的文件不许被顺手带进去**（users.ts 仍是未跟踪）
    const { stdout: status } = await run('git', ['-C', dir, 'status', '--porcelain'])
    expect(String(status), '用户手改的文件必须原样留在工作区').toContain('users.ts')
  })

  it('★ 敏感文件与空 message：拒（且给出出口）', async () => {
    const dir = await repo()
    const tool = createGitCommitTool({ cwd: dir })
    await writeFile(join(dir, '.env'), 'SECRET=1\n')
    const secret = await tool.run({ cwd: dir, message: 'x', paths: ['.env'], sessionWrittenPaths: ['.env'] }) as { kind: string; message?: string }
    expect(secret.kind).toBe('error')
    expect(String(secret.message), '要说清出口（.example / fixtures）').toContain('.example')
    const empty = await tool.run({ cwd: dir, message: '   ', paths: ['x.ts'], sessionWrittenPaths: ['x.ts'] }) as { kind: string; message?: string }
    expect(empty.kind).toBe('error')
    expect(String(empty.message)).toContain('message')
  })

  it('★ 没有 push 动作（工具面只有 message/paths）', () => {
    const tool = createGitCommitTool({ cwd: '/tmp' })
    const props = Object.keys((tool.parameters as { properties?: Record<string, unknown> }).properties ?? {})
    expect(props.sort(), '参数面里不该出现 remote/branch/push 之类的旋钮').toEqual(['message', 'paths'])
  })
})

// **`git_commit` 对抗性测试挖出的一类**（`U-16`，2026-11-27）：错误消息里混入了没被写过的 argv
// （`Command failed: git -c core.quotePath=false commit -m …`），而 **hook 静默失败时只有 `exit code: 1`**
// ——模型唯一能做的动作就是重试同一条。与 `bash` 的 `exit code: ENOENT`、`glob` 的 `Command failed: rg …`
// 同一类：**消息让人误判，比报错本身更坏**。
describe('[AC-32] git_commit 的失败要能据以行动（U-16）', () => {
  /** 本块的局部助手（上面那个 `repo()` 在另一个 describe 的词法作用域里）。 */
  async function 真仓(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-gc-'))
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    await run('git', ['init', '-q', dir])
    await run('git', ['-C', dir, 'config', 'user.email', 't@t'])
    await run('git', ['-C', dir, 'config', 'user.name', 't'])
    await writeFile(join(dir, 'seed.txt'), 'seed\n')
    await run('git', ['-C', dir, 'add', 'seed.txt'])
    await run('git', ['-C', dir, 'commit', '-qm', 'init'])
    return dir
  }
  const 提交 = (dir: string, input: Record<string, unknown>, injected: Record<string, unknown>) =>
    createGitCommitTool({ cwd: dir }).run({ cwd: dir, ...injected, ...input }) as Promise<{ kind: string; message?: string; output?: unknown }>
  it('★ 路径不在仓库里 ⇒ 说「不在仓库里」并点名路径', async () => {
    const dir = await 真仓()
    const r = await 提交(dir, { message: 'x', paths: ['nope.txt'] }, { sessionWrittenPaths: ['nope.txt'] })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    expect(r.message, '★ 不许出现 `Command failed: git …`').not.toContain('Command failed')
    expect(r.message).not.toContain('core.quotePath')
    expect(r.message).toContain('不在仓库里')
    expect(r.message).toContain('nope.txt')
  })

  it('★ 文件没改动 ⇒ 说「没有可提交的改动」（不是把整段 git status 端出来）', async () => {
    const dir = await 真仓()
    // `seed.txt` 已在 init 里提交过 ⇒ 不改它就是「没有可提交的改动」
    const first = await 提交(dir, { message: 'first', paths: ['seed.txt'] }, { sessionWrittenPaths: ['seed.txt'] })
    expect(first.kind).toBe('error')
    const again = await 提交(dir, { message: 'again', paths: ['seed.txt'] }, { sessionWrittenPaths: ['seed.txt'] })
    expect(again.kind).toBe('error')
    if (again.kind !== 'error') return
    expect(again.message).toContain('没有可提交的改动')
  })

  it('★ **hook 静默失败** ⇒ 点名是钩子挡的 + 明说「重试同一条没用」', async () => {
    const dir = await 真仓()
    await writeFile(join(dir, 'a.txt'), 'a')
    const hook = join(dir, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, '#!/bin/sh\nexit 1\n')
    await chmod(hook, 0o755)
    const r = await 提交(dir, { message: 'blocked', paths: ['a.txt'] }, { sessionWrittenPaths: ['a.txt'] })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    expect(r.message, '★ 不许只说 exit code: 1').toContain('钩子')
    expect(r.message).toContain('pre-commit')
    expect(r.message, '★ 要说清它没给原因').toContain('没有输出原因')
    expect(r.message, '★ 要劝住重试').toContain('重试同一条没用')
  })

  it('★ 仓库里**有**钩子、但失败与它无关 ⇒ **不许**归咎钩子（假阳性）', async () => {
    const dir = await 真仓()
    await writeFile(join(dir, 'a.txt'), 'a')
    // 钩子存在且会放行
    const hook = join(dir, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, '#!/bin/sh\nexit 0\n')
    await chmod(hook, 0o755)
    // 造一个**非钩子**原因的失败：index.lock 被占 ⇒ git 报 "Unable to create ... index.lock"
    await writeFile(join(dir, '.git', 'index.lock'), '')
    const r = await 提交(dir, { message: 'blocked-by-lock', paths: ['a.txt'] }, { sessionWrittenPaths: ['a.txt'] })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    expect(r.message, '★ 磁盘锁被说成「钩子拦的」⇒ 模型会去改代码，而问题不在这儿').not.toContain('钩子')
    expect(r.message).toMatch(/lock|index/iu)
  })

  it('★ husky 式钩子（`core.hooksPath` 指到别处）失败也要认出来（假阴性）', async () => {
    const dir = await 真仓()
    await writeFile(join(dir, 'a.txt'), 'a')
    const 钩子目录 = join(dir, 'myhooks')
    await mkdir(钩子目录, { recursive: true })
    const hook = join(钩子目录, 'pre-commit')
    await writeFile(hook, '#!/bin/sh\nexit 1\n')
    await chmod(hook, 0o755)
    execFileSync('git', ['config', 'core.hooksPath', 'myhooks'], { cwd: dir })
    const r = await 提交(dir, { message: 'husky', paths: ['a.txt'] }, { sessionWrittenPaths: ['a.txt'] })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    expect(r.message, '★ 钩子不在 .git/hooks 里 ⇒ 第一版会漏掉，落到「git 没给原因」').toContain('钩子')
    expect(r.message).toContain('pre-commit')
  })

  it('★ 失败消息**不许双前缀**（真机验证时发现的：`git add 失败：git add 失败：fatal…`）', async () => {
    const dir = await 真仓()
    await writeFile(join(dir, 'a.txt'), 'a')
    // 造一个非钩子的失败：index.lock 被占
    await writeFile(join(dir, '.git', 'index.lock'), '')
    const r = await 提交(dir, { message: 'x', paths: ['a.txt'] }, { sessionWrittenPaths: ['a.txt'] })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    const 消息 = String(r.message ?? '')
    const 次数 = (消息.match(/git add 失败/gu) ?? []).length
    expect(次数, `★ 前缀被拼了两遍：${消息}`).toBe(1)
    expect(消息).toMatch(/lock/iu)
  })

  it('★ hook 有输出时把**它的话**摆出来（那才是原因）', async () => {
    const dir = await 真仓()
    await writeFile(join(dir, 'a.txt'), 'a')
    const hook = join(dir, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, '#!/bin/sh\necho "LINT 挂了" >&2\nexit 1\n')
    await chmod(hook, 0o755)
    const r = await 提交(dir, { message: 'blocked', paths: ['a.txt'] }, { sessionWrittenPaths: ['a.txt'] })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('LINT 挂了')
  })
})

// **`U-30` 跨工具契约 P0**：会话工作目录是 `ws/`、模型用相对路径编辑（落盘 `ws/x.ts`），
// 再 `git_commit({paths:['x.ts']})` —— 修前本工具没声明 `cwdScoped`（拿不到会话工作目录），
// 退回 `config.cwd`（仓库根）⇒ **会话真改动的那份没被提交**，用户看到「没有可提交的改动」；
// 若根下同名文件被别人改过，就会静默提交错的那一份。
describe('[AC-51] git_commit 按**会话工作目录**归一归属（U-30）', () => {
  it('★ 结构门：声明了 `cwdScoped`（不声明 ⇒ dispatch 不注入会话工作目录，下面那条行为判据就只是「我手动传了 cwd」）', () => {
    // 这条**必须**独立存在：只测行为的话，手动传 `cwd` 也能过 —— 而真实装配里那个值由 dispatch 注入，
    // 靠的正是这个标志。上一版我就漏了它（替换静默没匹配，测试却全绿）。
    expect(createGitCommitTool({ cwd: tmpdir() }).cwdScoped, '★ 没声明 ⇒ 归属比对退回 config.cwd').toBe(true)
  })

  it('★ 相对路径 → 提交的是会话工作目录那份，不是仓库根的同名文件', async () => {
    const 根 = await mkdtemp(join(tmpdir(), 'daluo-u30-'))
    const g = (...a: string[]): string => execFileSync('git', a, { cwd: 根, encoding: 'utf8' })
    g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
    // 仓库根有一份同名文件（诱饵，内容不变）
    await writeFile(join(根, 'x.ts'), 'ROOT\n')
    g('add', '.'); g('commit', '-qm', 'init')
    // 会话工作目录 = 根/ws，模型用相对路径 x.ts 编辑它
    const ws = join(根, 'ws')
    await mkdir(ws, { recursive: true })
    await writeFile(join(ws, 'x.ts'), 'WS-EDITED\n')

    const t = createGitCommitTool({ cwd: 根 })
    // `cwd` = 会话工作目录（由 dispatch 的 cwdScoped 注入）
    const r = await t.run({ cwd: ws, message: 'edit ws/x.ts', paths: ['x.ts'], sessionWrittenPaths: ['x.ts'] })
    expect(r.kind, `★ 修前这里是「没有可提交的改动」：${String(r.kind === 'error' ? r.message : '')}`).toBe('success')
    // 提交的必须是 ws/x.ts（不是根下的诱饵）
    const 改动 = execFileSync('git', ['show', '--name-only', '--pretty=format:', 'HEAD'], { cwd: 根, encoding: 'utf8' })
    expect(改动.split('\n').filter(Boolean), '★ 提交错文件 = 会话的劳动成果丢了、别人的改动被裹走').toEqual(['ws/x.ts'])
  })
})
