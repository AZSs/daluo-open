import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { renderMemoryGrants, renderMemoryShow, runMemoryGrantCommand } from '../src/memory-grants.ts'
import { globalSettingsFile, projectMemoryFile, readAuthorizationFile } from '@daluo/core/internal'
// memory 引擎件（2026-11-05 拆出 core，第 5 刀）：store 恢复、三工具、事实类型都在能力包。
import { restoreMemoryStores, forgetTool, rememberTool } from '@daluo/memory'
import type { MemoryFact } from '@daluo/memory'

/** 造一条投影态事实（判据只关心渲染，不经过日志）。 */
function 事实(部分: Partial<MemoryFact> & { key: string }): MemoryFact {
  return {
    content: '内容',
    seq: 1,
    ts: '2026-09-21T00:00:00.000Z',
    memoryType: 'project',
    confidence: 0.5,
    source: 'manual',
    ...部分,
  }
}

/**
 * `daluo memory`：记忆授权的**兼容入口**（G4-04 后半；2026-09-22 自审严重项「账本没有生产写入方」）。
 *
 * 判据两条主线：①用户能真的撤销/恢复（落进用户设置，且可审计）；②**设置文件损坏 ⇒ fail-closed**。
 * **S-01 起落的键换成通用账本 `authorizations`**（`spec/authorization.md`）：本文件钉住「命令面语义没变」，
 * 并把「**写进新键**」也钉住（否则守卫侧读不到，撤销就是装饰）。
 * 全程把 `XDG_CONFIG_HOME` 指到临时目录（**这是上一笔事故的教训**：名字写错就会写用户真实配置），
 * 并加「必须在临时目录内」的守卫断言。
 */

const dirs: string[] = []
async function tempHome(): Promise<{ dir: string; settingsFile: string; restore: () => void }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-grant-cmd-'))
  dirs.push(dir)
  const 旧 = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = join(dir, 'config')
  await mkdir(join(dir, 'config', 'daluo'), { recursive: true })
  const settingsFile = globalSettingsFile()
  expect(settingsFile.startsWith(dir), `设置文件必须落在临时目录里，实际：${settingsFile}`).toBe(true)
  return {
    dir,
    settingsFile,
    restore: () => {
      if (旧 === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = 旧
    },
  }
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
  delete process.env.XDG_CONFIG_HOME
})

describe('daluo memory（授权写入方）', () => {
  /**
   * `G4-26`：**能直接看「记忆里有什么」**。此前只有授权视图（谁能读/写），没有任何出口看内容 ——
   * 想核对「模型是不是真拿到了这条约定」只能靠 `recall` 一个个词去试。
   */
  it('★ show：列出当前有效事实（key / 类型 / 置信 / 来源），并说清「库里有什么 ≠ 模型那轮看到了什么」', () => {
    const 出 = renderMemoryShow(
      [{ scope: 'project', file: '/p/.daluo/memory.jsonl', facts: [事实({ key: 'test-cmd', content: '用 npm run check', memoryType: 'project' })] }],
      { includeHistory: false },
    )
    expect(出).toContain('[project] /p/.daluo/memory.jsonl —— 1 条')
    expect(出).toContain('test-cmd  [project]  置信 0.5  来源 manual  seq 1')
    expect(出).toContain('用 npm run check')
    expect(出, '必须把「库里有」和「模型那轮看到」分开说').toContain('context/injected')
  })

  it('★ show：默认只列**当前有效**；失效的要点名原因，且 `--history` 才列出来', () => {
    const 失效 = 事实({ key: '旧约定', content: '已被取代', seq: 2, invalidatedAt: 1, invalidatedReason: 'forgotten', supersededBy: '新约定' })
    const 当前 = renderMemoryShow([{ scope: 'project', file: 'f', facts: [事实({ key: '新约定', seq: 3 })] }], { includeHistory: false })
    expect(当前).not.toContain('旧约定')

    const 历史 = renderMemoryShow([{ scope: 'project', file: 'f', facts: [事实({ key: '新约定', seq: 3 }), 失效] }], { includeHistory: true })
    expect(历史).toContain('**含失效/被取代的历史条目**')
    expect(历史).toContain('旧约定')
    expect(历史).toContain('已失效（forgotten，被 新约定 取代）')
  })

  /**
   * 规模可观测（评审 P1「日志无体积上限/GC」的第一步）：事实数之外还要能看到**日志长到多大了** ——
   * 没有这三个数字，「要不要归档/派生索引」这件事根本没有触发条件可观察。
   */
  it('★ show：规模三件套（事实数 / 事件数 / 体积）——增长看得见', () => {
    const 出 = renderMemoryShow(
      [{ scope: 'project', file: '/p/.daluo/memory.jsonl', facts: [事实({ key: 'k' })], events: 47, bytes: 32 * 1024 }],
      { includeHistory: false },
    )
    expect(出).toContain('1 条（日志 47 个事件 / 32 KB）')
  })

  it('★ show：拿不到规模时只说条数（文案与从前一致，不编数字）', () => {
    const 出 = renderMemoryShow([{ scope: 'project', file: '/p/.daluo/memory.jsonl', facts: [事实({ key: 'k' })] }], { includeHistory: false })
    expect(出).toContain('—— 1 条\n')
    expect(出).not.toContain('个事件')
  })

  it('★ show：空作用域如实说「还没有记忆」，且参数面坏值拒（不静默当 ls）', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const cwd = join(dir, 'proj')
      const r = await runMemoryGrantCommand({ args: ['show'], cwd, settingsFile })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('（这个作用域还没有记忆）')

      const 坏 = await runMemoryGrantCommand({ args: ['show', '--all', '--nope'], cwd, settingsFile })
      expect(坏.exitCode).not.toBe(0)
      expect(坏.out).toContain('--nope')
    } finally {
      restore()
    }
  })

  it('★ #117 复审：show --project X 读 X 的 store，不拿 cwd 投影冒充', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const cwd = join(dir, 'cwd')
      const other = join(dir, 'other')
      await rememberTool(await restoreMemoryStores(cwd)).run({ key: 'cwd-only', content: '只在当前目录' })
      await rememberTool(await restoreMemoryStores(other)).run({ key: 'other-only', content: '只在另一个项目' })
      const r = await runMemoryGrantCommand({ args: ['show', '--project', other], cwd, settingsFile })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('other-only')
      expect(r.out).toContain(projectMemoryFile(other))
      expect(r.out).not.toContain('cwd-only')
      const 冲突 = await runMemoryGrantCommand({ args: ['show', '--all', '--global'], cwd, settingsFile })
      expect(冲突.exitCode).toBe(42)
      expect(冲突.out).toContain('--all')
    } finally {
      restore()
    }
  })

  it('★ #117 复审：show 只看所选作用域；目标损坏 fail loud；不创建不存在项目的 .daluo', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const cwd = join(dir, 'cwd')
      const badProject = join(dir, 'bad')
      const missing = join(dir, 'missing')
      await mkdir(join(cwd, '.daluo'), { recursive: true })
      await writeFile(join(cwd, '.daluo', 'memory.jsonl'), '{坏日志')
      // 全局视图不读 cwd 的坏项目日志。
      const 全局 = await runMemoryGrantCommand({ args: ['show', '--global'], cwd, settingsFile })
      expect(全局.exitCode).toBe(0)
      expect(全局.out).toContain('[global]')

      // 目标项目损坏不能吞成「还没有记忆」。
      await mkdir(join(badProject, '.daluo'), { recursive: true })
      await writeFile(join(badProject, '.daluo', 'memory.jsonl'), '{坏日志')
      const 坏 = await runMemoryGrantCommand({ args: ['show', '--project', badProject], cwd, settingsFile })
      expect(坏.exitCode).not.toBe(0)
      expect(坏.out).toContain('读不了')

      // 只读 show 不得为不存在项目创建 .daluo。
      const 空 = await runMemoryGrantCommand({ args: ['show', '--project', missing], cwd, settingsFile })
      expect(空.exitCode).toBe(0)
      expect(existsSync(join(missing, '.daluo')), 'show 不许创建目录').toBe(false)
    } finally {
      restore()
    }
  })

  it('★ show 端到端：remember 写进去 ⇒ show 看得到；forget 之后默认看不到、`--history` 看得到', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const cwd = join(dir, 'proj')
      const stores = await restoreMemoryStores(cwd)
      await rememberTool(stores).run({ key: 'test-cmd', content: '测试用 npm run check' })

      const 第一次 = await runMemoryGrantCommand({ args: ['show'], cwd, settingsFile })
      expect(第一次.out).toContain('test-cmd')
      expect(第一次.out).toContain('测试用 npm run check')

      await forgetTool(stores).run({ key: 'test-cmd', reason: 'forgotten' })
      const 失效后 = await runMemoryGrantCommand({ args: ['show'], cwd, settingsFile })
      expect(失效后.out, '默认只列当前有效').not.toContain('test-cmd')
      const 带历史 = await runMemoryGrantCommand({ args: ['show', '--history'], cwd, settingsFile })
      expect(带历史.out).toContain('test-cmd')
      expect(带历史.out).toContain('已失效（forgotten')
    } finally {
      restore()
    }
  })
  it('★ 缺省 ls：列出当前目录与 global 两个对象——**没设过 = 已授权**（零回归）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const r = await runMemoryGrantCommand({ args: ['ls'], cwd: '/w/x', settingsFile })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('project /w/x（当前目录）：已授权')
      expect(r.out).toContain('global（全局记忆）：已授权')
    } finally {
      restore()
    }
  })

  it('★ #115 memory ls --project/--global 只显示所选记忆对象；冲突/缺值 42', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      await runMemoryGrantCommand({ args: ['revoke', '--project', '/w/x'], cwd: '/w', settingsFile })
      const 项目 = await runMemoryGrantCommand({ args: ['ls', '--project', '/w/x'], cwd: '/w', settingsFile })
      expect(项目.exitCode).toBe(0)
      expect(项目.out).toContain('project /w/x')
      expect(项目.out).not.toContain('global（全局记忆）')

      const 全局 = await runMemoryGrantCommand({ args: ['ls', '--global'], cwd: '/w', settingsFile })
      expect(全局.exitCode).toBe(0)
      expect(全局.out).toContain('global（全局记忆）')
      expect(全局.out).not.toContain('project /w/x')

      for (const args of [['ls', '--global', '--project', '/w/x'], ['ls', '--project'], ['ls', '--env', 'GH_TOKEN']]) {
        const r = await runMemoryGrantCommand({ args, cwd: '/w', settingsFile })
        expect(r.exitCode, args.join(' ')).toBe(42)
      }
    } finally {
      restore()
    }
  })

  it('★ revoke 落进用户设置（**新键 `authorizations`**）并可审计（时刻 + 原因），ls 显示「已撤销」', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const at = new Date('2026-09-22T10:00:00.000Z')
      const r = await runMemoryGrantCommand({ args: ['revoke', '--project', '/w/x', '--reason', '借机器给别人'], cwd: '/w/x', settingsFile, now: at })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('已撤销')
      expect(r.out).toContain('下一次运行生效')

      const 存 = JSON.parse(await readFile(settingsFile, 'utf8')) as { values: { authorizations?: Record<string, unknown> } }
      expect((存.values.authorizations ?? {})['memory:project:/w/x']).toMatchObject({
        decision: 'deny',
        scope: 'persistent',
        at: '2026-09-22T10:00:00.000Z',
        reason: '借机器给别人',
        source: { kind: 'cli' },
      })
      expect((await runMemoryGrantCommand({ args: ['ls'], cwd: '/w/x', settingsFile })).out).toContain('**已撤销**')
    } finally {
      restore()
    }
  })

  it('★ revoke → grant 能恢复（撤销不是单向门）；同状态重复写不重复记账', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const cwd = '/w/x'
      await runMemoryGrantCommand({ args: ['revoke'], cwd, settingsFile })
      const 再 = await runMemoryGrantCommand({ args: ['revoke'], cwd, settingsFile })
      expect(再.out, '同状态重复写要说明未重复记账').toContain('未重复记账')
      const 恢复 = await runMemoryGrantCommand({ args: ['grant'], cwd, settingsFile })
      expect(恢复.exitCode).toBe(0)
      expect(恢复.out).toContain('已授权')
    } finally {
      restore()
    }
  })

  it('用法错误 ⇒ 退出码 42（未知动作 / --project 缺值）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      expect((await runMemoryGrantCommand({ args: ['nope'], cwd: '/w', settingsFile })).exitCode).toBe(42)
      expect((await runMemoryGrantCommand({ args: ['revoke', '--project', ''], cwd: '/w', settingsFile })).exitCode).toBe(42)
      expect((await runMemoryGrantCommand({ args: ['ls', 'extra'], cwd: '/w', settingsFile })).exitCode).toBe(42)
    } finally {
      restore()
    }
  })

  it('★ #117 兼容入口 selector 互斥：--global + --project 冲突 ⇒ 42，不静默改全局账本', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      for (const 动作 of ['grant', 'revoke']) {
        const r = await runMemoryGrantCommand({ args: [动作, '--global', '--project', '/w/proj'], cwd: '/w', settingsFile })
        expect(r.exitCode, 动作).toBe(42)
        expect(r.out).toContain('互斥')
      }
      const 盘 = await readFile(settingsFile, 'utf8').catch(() => '')
      expect(盘).not.toContain('memory:global')
      expect(盘).not.toContain('memory:project:/w/proj')
    } finally {
      restore()
    }
  })

  it('★ #117 复审：memory --env / 缺值拒绝；真 CLI 冲突不写账本', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const env = await runMemoryGrantCommand({ args: ['grant', '--env', 'GH_TOKEN'], cwd: '/w', settingsFile })
      expect(env.exitCode).toBe(42)
      expect(env.out).toContain('不接受 --env')
      const 缺值 = await runMemoryGrantCommand({ args: ['revoke', '--project', '--reason', 'x'], cwd: '/w', settingsFile })
      expect(缺值.exitCode).toBe(42)
      expect(缺值.out).toContain('缺值')
      // 已解析 target/reason 直接传给 auth，不再重组成 argv：`=` 形式与 `--` 开头值都保留。
      expect((await runMemoryGrantCommand({ args: ['grant', '--project=--weird', '--reason=--global'], cwd: '/w', settingsFile })).exitCode).toBe(0)
      const 明细 = JSON.parse(await readFile(settingsFile, 'utf8')) as { values?: { authorizations?: Record<string, { reason?: string }> } }
      expect(明细.values?.authorizations?.['memory:project:--weird']?.reason).toBe('--global')

      const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
      const r = spawnSync(process.execPath, [CLI, 'memory', 'grant', '--global', '--project', '/w/proj'], {
        encoding: 'utf8',
        cwd: dir,
        env: { ...process.env, XDG_CONFIG_HOME: join(dir, 'config') },
      })
      expect(r.status, `stderr/stdout: ${r.stderr}${r.stdout}`).toBe(42)
      expect(`${r.stdout}${r.stderr}`).toContain('互斥')
      expect(`${r.stdout}${r.stderr}`).toContain('daluo memory grant')
      const 盘 = await readFile(settingsFile, 'utf8').catch(() => '')
      expect(盘).not.toContain('memory:global')
    } finally {
      restore()
    }
  })

  it('★ 撤销之后**真的挡得住**（写入方与守卫同一份账本）：remember 被拒、原因含理由与恢复办法', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const cwd = join(dir, 'proj')
      await runMemoryGrantCommand({ args: ['revoke', '--reason', '临时'], cwd, settingsFile })
      const stores = await restoreMemoryStores(cwd)
      const out = await rememberTool(stores).run({ key: 'k', content: 'c' })
      expect(out.kind).toBe('error')
      expect(String(out.kind === 'error' ? out.message : '')).toContain('临时')
    } finally {
      restore()
    }
  })

  it('★ 设置文件损坏 ⇒ fail-closed（与「没设过＝放行」区分开）', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      await writeFile(settingsFile, '{ 这不是 JSON')
      expect(readAuthorizationFile(settingsFile)).toMatchObject({ kind: 'unreadable' })
      const stores = await restoreMemoryStores(join(dir, 'proj'))
      const out = await rememberTool(stores).run({ key: 'k', content: 'c' })
      expect(out.kind, '读不出授权状态 ⇒ 拒').toBe('error')
      expect(String(out.kind === 'error' ? out.message : '')).toContain('fail-closed')
    } finally {
      restore()
    }
  })

  it('缺失 vs 完好：文件不存在 ⇒ 缺省放行；完好但这两项都没有 ⇒ 也放行', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      expect(readAuthorizationFile(settingsFile)).toEqual({ kind: 'missing' })
      await writeFile(settingsFile, JSON.stringify({ version: 1, values: {} }))
      expect(readAuthorizationFile(settingsFile)).toEqual({ kind: 'ok', authorizations: undefined, memoryGrants: undefined })
    } finally {
      restore()
    }
  })

  it('renderMemoryGrants 是纯函数：空账本也能列出两个对象的默认态', () => {
    expect(renderMemoryGrants({}, { cwd: '/a/b' })).toContain('project /a/b（当前目录）：已授权')
  })
})
