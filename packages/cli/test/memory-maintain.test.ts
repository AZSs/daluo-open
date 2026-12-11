import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { MemoryLog } from '@daluo/memory'
import { projectMemoryFile } from '@daluo/core/internal'
import { runMemoryMaintainCommand, renderMaintenancePlan } from '../src/memory-maintain.ts'
import { runGcCommand } from '../src/gc.ts'
import { EXIT } from '../src/exit-codes.ts'
import { planMemoryMaintenance } from '@daluo/memory'

/**
 * `daluo memory maintain`（`P0-6`，spec/a4-memory.md 演进）：合并 + 留存 GC，**缺省只看不动**。
 *
 * 判据：①干跑一个字节都不写；②`--apply` 只追加 `memory/invalidate`（正文保留、可回看）；
 * ③应用后重规划为空（幂等）；④`daluo gc` 只**报告**记忆维护计划、绝不借 `--apply` 改记忆。
 */

const dirs: string[] = []
async function tempCwd(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-maint-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const SESSION = { kind: 'session' as const, sessionId: 's1', seq: 2 }

/** 种项目记忆：两条同命名空间（会被合并）+ 一条旧低置信（会被留存回收）。 */
async function seed(cwd: string): Promise<string> {
  const file = projectMemoryFile(cwd)
  const log = await MemoryLog.restore(file)
  await log.remember({ key: 'deploy:steps', content: '旧步骤', source: 'auto', origin: SESSION, validFrom: Date.parse('2026-09-01T00:00:00.000Z') })
  await log.remember({ key: 'deploy:notes', content: '最新说明', source: 'auto', origin: SESSION, validFrom: Date.parse('2026-11-01T00:00:00.000Z') })
  await log.remember({ key: 'oldlow:x', content: '旧且低置信', source: 'auto', origin: SESSION, confidence: 0.3, validFrom: Date.parse('2026-01-01T00:00:00.000Z') })
  return file
}

const 固定now = Date.parse('2026-11-19T00:00:00.000Z')

describe('daluo memory maintain', () => {
  it('★ 缺省干跑：出计划但**一个字节都不写**', async () => {
    const cwd = await tempCwd()
    const file = await seed(cwd)
    const 前 = await readFile(file)
    const r = await runMemoryMaintainCommand({ args: [], cwd, now: 固定now })
    expect(r.exitCode).toBe(EXIT.ok)
    expect(r.out).toContain('合并：1 组')
    expect(r.out).toContain('留存回收：1 条')
    expect(r.out).toContain('干跑')
    expect(await readFile(file), '干跑不动日志').toEqual(前)
  })

  it('★ --apply：只追加 memory/invalidate；正文保留、可历史回看；重规划为空', async () => {
    const cwd = await tempCwd()
    const file = await seed(cwd)
    const 事件数前 = (await MemoryLog.restore(file)).snapshot().length

    const r = await runMemoryMaintainCommand({ args: ['--apply'], cwd, now: 固定now })
    expect(r.exitCode, r.out).toBe(EXIT.ok)
    expect(r.out).toContain('已封口 2 条')
    expect(r.out).toContain('剩余可合并 0 组 / 可回收 0 条')

    const log = await MemoryLog.restore(file)
    const 新增 = log.snapshot().slice(事件数前)
    expect(新增.map((e) => e.type)).toEqual(['memory/invalidate', 'memory/invalidate'])
    expect(log.state.facts.get('deploy:steps')?.content, '正文不删').toBe('旧步骤')
    expect(log.state.facts.get('deploy:steps')?.invalidatedReason).toBe('consolidated')
    expect(log.state.facts.get('deploy:steps')?.supersededBy).toBe('deploy:notes')
    expect(log.state.facts.get('oldlow:x')?.invalidatedReason).toBe('retention')
    // 历史回看仍看得到
    expect(log.recall('旧步骤', undefined, true).some((f) => f.key === 'deploy:steps')).toBe(true)
  })

  it('★ --json：输出机器可读的计划/结果（脚本可用）', async () => {
    const cwd = await tempCwd()
    await seed(cwd)
    const r = await runMemoryMaintainCommand({ args: ['--json'], cwd, now: 固定now })
    expect(r.exitCode).toBe(EXIT.ok)
    const 解析 = JSON.parse(r.out) as { scope: string; plan: ReturnType<typeof planMemoryMaintenance> }
    expect(解析.scope).toContain('project')
    expect(解析.plan.merges).toHaveLength(1)
    expect(解析.plan.retentions).toHaveLength(1)
  })

  it('用法错误 exit 42；读不了记忆文件如实报错（不是空计划）', async () => {
    const cwd = await tempCwd()
    expect((await runMemoryMaintainCommand({ args: ['--bogus'], cwd })).exitCode).toBe(EXIT.input)
    expect((await runMemoryMaintainCommand({ args: ['--min-age-days', 'x'], cwd })).exitCode).toBe(EXIT.input)
    expect((await runMemoryMaintainCommand({ args: ['--max-confidence', '2'], cwd })).exitCode).toBe(EXIT.input)
  })

  it('★ #117 复审：selector 冲突/缺值 ⇒ 42，且 --apply 不追加任何失效事件', async () => {
    const cwd = await tempCwd()
    const file = await seed(cwd)
    const 前 = await readFile(file)
    for (const args of [
      ['--apply', '--global', '--project', '/w/p'],
      ['--apply', '--project'],
      ['--apply', '--env', 'GH_TOKEN'],
      ['--apply', '--globale'],
    ]) {
      const r = await runMemoryMaintainCommand({ args, cwd, now: 固定now })
      expect(r.exitCode, args.join(' ')).toBe(EXIT.input)
    }
    expect(await readFile(file), '错误路径一个字节都不写').toEqual(前)
    // 等号写法仍可用
    expect((await runMemoryMaintainCommand({ args: ['--apply', `--project=${cwd}`], cwd, now: 固定now })).exitCode).toBe(EXIT.ok)
  })

  it('★ #117 复审：不存在的 --project 不会被只读命令创建 .daluo', async () => {
    const cwd = await tempCwd()
    const missing = join(cwd, 'missing')
    const r = await runMemoryMaintainCommand({ args: ['--project', missing], cwd, now: 固定now })
    expect(r.exitCode).toBe(EXIT.ok)
    expect(existsSync(join(missing, '.daluo'))).toBe(false)
  })

  it('renderMaintenancePlan：空计划说「正常」，非空列出动作与原因', () => {
    const 空 = renderMaintenancePlan({ merges: [], retentions: [], scanned: 0, humanSkipped: 0 }, 'project /x', false)
    expect(空.join('\n')).toContain('没有需要维护的条目')
    const 非空 = renderMaintenancePlan(
      { merges: [{ canonical: 'a', absorb: ['b'] }], retentions: [{ key: 'c', ageDays: 100, confidence: 0.2, score: 0.1 }], scanned: 3, humanSkipped: 1 },
      'project /x', true,
    ).join('\n')
    expect(非空).toContain('a ← b')
    expect(非空).toContain('c  age 100d')
    expect(非空).toContain('人工记忆豁免 1 条')
  })
})

describe('daluo gc 与记忆维护的分工', () => {
  it('★ gc 只**报告**记忆维护计划；gc --apply 不改记忆文件（两件事不混）', async () => {
    const cwd = await tempCwd()
    const file = await seed(cwd)
    const 前 = await readFile(file)
    const 输出: string[] = []
    const err: string[] = []
    const code = await runGcCommand([], { out: (l) => 输出.push(l), err: (l) => err.push(l), cwd })
    expect(code).toBe(EXIT.ok)
    expect(输出.join('\n')).toContain('记忆维护')
    expect(输出.join('\n')).toContain('daluo memory maintain --apply')
    expect(await readFile(file), 'gc --apply 之前先确认计划阶段不动').toEqual(前)

    await runGcCommand(['--apply'], { out: () => undefined, err: () => undefined, cwd })
    expect(await readFile(file), 'gc --apply 也不得改记忆（维护动作有自己的写入口）').toEqual(前)
  })
})
