import { existsSync } from 'node:fs'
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

  it('★ 总 usage 也与真实子命令一致（否则用户第一眼学到的就是错的）', async () => {
    // 用法文本 2026-11-26 挪进 `help-text.ts`（`run.ts` 顶层就是 main()）
    const 用法源码 = await readFile(new URL('../src/help-text.ts', import.meta.url), 'utf8')
    expect(用法源码).toContain('daluo rewind [ls|to <hash>]')
    expect(用法源码).not.toContain('daluo rewind [--to')
  })

  it('没有快照 ⇒ 正常空列表（exit 0，不把 git 的 fatal 原文当原因——issue #38）', async () => {
    const cwd = await tempDir()
    const c = collector(cwd)
    expect(await runRewindCommand([], c.io)).toBe(0)
    expect(c.out()).toContain('（还没有快照）')
    expect(c.err(), '「还没有快照」是正常状态，不该印出 git 的「致命错误」').toBe('')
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

/**
 * `--json` / `--snapshot-dir`（GitHub issue #8）：宿主面要机器可读，且落点要能换。
 * 两件的口径都在这里钉死：**JSON 是单行、可 parse、字段缺就是没量到**；
 * `--snapshot-dir` 只经**环境变量**这条唯一通道进 core（不新增平行的参数面）。
 */
describe('daluo rewind --json / --snapshot-dir', () => {
  it('★ ls --json ⇒ 单行 JSON，字段齐（hash/at/label/seq/files）且与文本档同一份真相', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    const cp = await createCheckpoint({ cwd, label: 'cp1', seq: 3 })
    await writeFile(join(cwd, 'a.txt'), 'v2', 'utf8')
    await writeFile(join(cwd, 'b.txt'), 'v1', 'utf8')
    await createCheckpoint({ cwd, label: 'cp2' })

    const c = collector(cwd)
    expect(await runRewindCommand(['ls', '--json'], c.io)).toBe(0)
    const 行 = c.out().split('\n')
    expect(行).toHaveLength(1) // ★ 单行（消费方 readline 一次就能 parse）
    const 载荷 = JSON.parse(行[0]!) as {
      ok: boolean
      dir: string
      total: { checkpoints: number; bytes: number }
      snapshots: { hash: string; at: string; label: string; seq?: number; files?: number }[]
    }
    expect(载荷.ok).toBe(true)
    expect(载荷.dir).toContain('.daluo') // 落点如实回出（宿主据此去取）
    expect(载荷.total.checkpoints).toBe(2) // 全量条数（不是这一页的条数）
    expect(载荷.total.bytes).toBeGreaterThan(0)
    expect(载荷.snapshots.map((s) => s.label)).toEqual(['cp2', 'cp1']) // 新 → 旧
    expect(载荷.snapshots[1]!.hash).toBe(cp.checkpoint) // 全 hash（不是 12 位短档）
    expect(载荷.snapshots[1]!.seq).toBe(3)
    expect(载荷.snapshots[1]!.at).toMatch(/^\d{4}-/) // 时间戳原样出来
    // 改动文件数：cp2 改了 2 个（a.txt 改写 + b.txt 新增），cp1 是根提交（1 个）
    expect(载荷.snapshots[0]!.files).toBe(2)
    expect(载荷.snapshots[1]!.files).toBe(1)
    expect(载荷.snapshots[0]!.seq).toBeUndefined() // ★ 没有位置就不编（键根本不出现）
    // ★ 阴性对照：文本档不显示 files（人读的列表不需要它，也不该冒出个数字）
    const 文本 = collector(cwd)
    expect(await runRewindCommand(['ls'], 文本.io)).toBe(0)
    expect(文本.out()).not.toContain('files')
  })

  it('★ ls --json 无快照 ⇒ 单行 JSON {ok:true, 空列表} + exit 0（空态不是故障——issue #38）', async () => {
    const cwd = await tempDir()
    const c = collector(cwd)
    expect(await runRewindCommand(['ls', '--json'], c.io)).toBe(0)
    const 载荷 = JSON.parse(c.out()) as { ok: boolean; dir: string; snapshots: unknown[]; total: { checkpoints: number } }
    expect(载荷.ok).toBe(true)
    expect(载荷.snapshots).toEqual([])
    expect(载荷.total.checkpoints).toBe(0)
    expect(载荷.dir).toContain('shadow.git')
    expect(c.err()).toBe('') // ★ JSON 档不往 stderr 混人话（否则消费方要拼两路）
  })

  it('★ --json 只用于 ls（`to --json` 是用法错误，不静默忽略）', async () => {
    const cwd = await tempDir()
    const c = collector(cwd)
    expect(await runRewindCommand(['to', 'deadbeef', '--json'], c.io)).toBe(42)
    expect(c.err()).toContain('--json 只用于列表')
  })

  it('★ --snapshot-dir ⇒ 打点与列表都落在那个目录（项目里不建 `.daluo`）', async () => {
    const cwd = await tempDir()
    const root = await tempDir()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    const env = { ...process.env, DALUO_SNAPSHOT_DIR: root }
    const cp = await createCheckpoint({ cwd, label: '外部落点', env })
    expect(cp.ok).toBe(true)

    // 不带 --snapshot-dir ⇒ 看不到（两个落点不串）；空列表是正常态 ⇒ exit 0
    const 默认 = collector(cwd)
    expect(await runRewindCommand(['ls'], 默认.io)).toBe(0)
    expect(默认.out()).toContain('（还没有快照）')

    const 外部 = collector(cwd)
    expect(await runRewindCommand(['ls', '--snapshot-dir', root], 外部.io)).toBe(0)
    expect(外部.out()).toContain('外部落点')
    expect(外部.out()).toContain(root) // ★ 影子仓库路径显示成外部绝对路径（不然用户找不着）
    expect(existsSync(join(cwd, '.daluo'))).toBe(false) // ★ 项目里什么都没多出来

    // ★ 回退也认同一个落点（否则「能看不能回」）
    await writeFile(join(cwd, 'a.txt'), 'v2-改坏了', 'utf8')
    const back = collector(cwd)
    expect(await runRewindCommand(['to', cp.checkpoint!, '--snapshot-dir', root], back.io)).toBe(0)
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v1')
  })

  it('★ --snapshot-dir 缺值 ⇒ exit 42（不静默当布尔用）', async () => {
    const cwd = await tempDir()
    const c = collector(cwd)
    expect(await runRewindCommand(['ls', '--snapshot-dir'], c.io)).toBe(42)
    expect(c.err()).toContain('--snapshot-dir 后面缺少值')
  })

  it('usage 写明两个新选项（`--json` / `--snapshot-dir`）', () => {
    const usage = rewindUsage()
    expect(usage).toContain('--json')
    expect(usage).toContain('--snapshot-dir')
  })
})
