import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { applySessionGc, maybeAutoGc, planSessionGc, GC_INDEX_RETENTION_DAYS, GC_TEMP_MIN_AGE_MS } from '../../src/session/gc.ts'

/**
 * 项目状态目录的回收（`G8-32`，`spec/session-gc.md`）。
 *
 * 最重的一条判据是**引用驱动**：溢出件只要被任何会话日志提到，就一个字节都不许动 ——
 * 按龄删被引用的溢出件会**打断旧会话的重放**（日志里的 `<persisted-output>` stub 明写那个路径）。
 */
const dirs: string[] = []
async function tempCwd(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-gc-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一个「会话日志提到 a.txt」的现场。 */
async function fixture(cwd: string, opts: { referenced: string[]; orphans: string[] }): Promise<void> {
  await mkdir(join(cwd, '.daluo', 'sessions'), { recursive: true })
  await mkdir(join(cwd, '.daluo', 'tool-results'), { recursive: true })
  const stub = opts.referenced
    .map((n) => `{"output":"<persisted-output>\\nFull output saved to: ${join(cwd, '.daluo', 'tool-results', n)}\\n</persisted-output>"}`)
    .join('\n')
  await writeFile(join(cwd, '.daluo', 'sessions', 's-1.jsonl'), `${stub}\n`, 'utf8')
  for (const n of [...opts.referenced, ...opts.orphans]) {
    await writeFile(join(cwd, '.daluo', 'tool-results', n), 'x'.repeat(10), 'utf8')
  }
}

describe('planSessionGc：引用驱动 + 声明驱动，绝不按龄删真相相关的东西', () => {
  it('★ 被日志提到的溢出件**绝不入候选**；没有日志再提的才是孤儿', async () => {
    const cwd = await tempCwd()
    await fixture(cwd, { referenced: ['used.txt'], orphans: ['orphan.txt'] })
    const plan = await planSessionGc(cwd)
    const paths = plan.items.map((i) => i.path)
    expect(paths.some((p) => p.endsWith('orphan.txt'))).toBe(true)
    expect(paths.some((p) => p.endsWith('used.txt')), '被引用 ⇒ 一个字节都不动').toBe(false)
    expect(plan.scanned).toEqual({ sessions: 1, toolResults: 2 })
  })

  it('★ 派生索引只在**够旧**时才算候选（可丢弃 ≠ 见一次删一次）', async () => {
    const cwd = await tempCwd()
    await mkdir(join(cwd, '.daluo', 'index'), { recursive: true })
    const idx = join(cwd, '.daluo', 'index', 'session.sqlite')
    await writeFile(idx, 'db', 'utf8')
    expect((await planSessionGc(cwd)).items.some((i) => i.kind === 'disposable-index'), '刚建的索引不动').toBe(false)
    const 老 = new Date(Date.now() - (GC_INDEX_RETENTION_DAYS + 1) * 24 * 60 * 60_000)
    await utimes(idx, 老, 老)
    expect((await planSessionGc(cwd)).items.some((i) => i.kind === 'disposable-index')).toBe(true)
  })

  it('★ 原子写残骸：太新的可能是**正在写**的那一个 ⇒ 不动；够旧的才收', async () => {
    const cwd = await tempCwd()
    await mkdir(join(cwd, '.daluo', 'index'), { recursive: true })
    const 新 = join(cwd, '.daluo', 'index', 'settings.json.aaaaaaaa.tmp')
    const 旧 = join(cwd, '.daluo', 'index', 'settings.json.bbbbbbbb.tmp')
    await writeFile(新, 'x', 'utf8')
    await writeFile(旧, 'x', 'utf8')
    const 老 = new Date(Date.now() - GC_TEMP_MIN_AGE_MS - 60_000)
    await utimes(旧, 老, 老)
    const got = (await planSessionGc(cwd)).items.filter((i) => i.kind === 'atomic-temp').map((i) => i.path)
    expect(got).toEqual([旧])
  })

  it('★ 真相与回退数据永不出现在计划里（sessions / snapshots / memory.jsonl / worktrees）', async () => {
    const cwd = await tempCwd()
    await fixture(cwd, { referenced: [], orphans: [] })
    await mkdir(join(cwd, '.daluo', 'snapshots', 'shadow.git'), { recursive: true })
    await mkdir(join(cwd, '.daluo', 'worktrees', 'w1'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'memory.jsonl'), '{}\n', 'utf8')
    await writeFile(join(cwd, '.daluo', 'snapshots', 'shadow.git', 'HEAD'), 'ref: x\n', 'utf8')
    const paths = (await planSessionGc(cwd)).items.map((i) => i.path)
    for (const 禁 of ['sessions', 'snapshots', 'memory.jsonl', 'worktrees']) {
      expect(paths.some((p) => p.includes(`.daluo/${禁}`)), `${禁} 不许入候选`).toBe(false)
    }
  })
})

describe('applySessionGc：先校验后副作用', () => {
  it('★ 只删计划里那些；形状不符（不在 .daluo/ 下）的一律拒删', async () => {
    const cwd = await tempCwd()
    await fixture(cwd, { referenced: ['used.txt'], orphans: ['orphan.txt'] })
    const plan = await planSessionGc(cwd)
    const 外来 = { kind: 'orphan-tool-result' as const, path: join(cwd, 'important.txt'), bytes: 3, reason: '假计划' }
    await writeFile(外来.path, 'hi', 'utf8')
    const r = await applySessionGc({ ...plan, items: [...plan.items, 外来] })
    expect(r.refused, '形状不符 ⇒ 拒删').toEqual([外来.path])
    expect(await stat(外来.path), '外来文件还在').toBeDefined()
    await expect(stat(join(cwd, '.daluo', 'tool-results', 'orphan.txt'))).rejects.toThrow()
    expect(await readFile(join(cwd, '.daluo', 'tool-results', 'used.txt'), 'utf8'), '被引用的原位不动').toHaveLength(10)
  })
})

describe('maybeAutoGc：24h 节流 + 只做便宜的两类（让路）', () => {
  it('★ 首次跑：清够旧的残骸 + 写节流标记；**不扫孤儿**（那要读全部日志，不挂在每次运行后面）', async () => {
    const cwd = await tempCwd()
    await fixture(cwd, { referenced: [], orphans: ['orphan.txt'] })
    await mkdir(join(cwd, '.daluo', 'index'), { recursive: true })
    const 旧tmp = join(cwd, '.daluo', 'index', 'settings.json.aaaaaaaa.tmp')
    await writeFile(旧tmp, 'x', 'utf8')
    const 老 = new Date(Date.now() - GC_TEMP_MIN_AGE_MS - 60_000)
    await utimes(旧tmp, 老, 老)

    const r = await maybeAutoGc(cwd)
    expect(r.ran).toBe(true)
    expect(r.removed, '只清了那个残骸').toBe(1)
    await expect(stat(旧tmp)).rejects.toThrow()
    expect(await stat(join(cwd, '.daluo', 'tool-results', 'orphan.txt')), '孤儿留给显式 gc').toBeDefined()

    const 再一次 = await maybeAutoGc(cwd)
    expect(再一次, '24h 内不再跑').toEqual({ ran: false, removed: 0, bytes: 0 })
  })

  it('节流标记坏掉 ⇒ 当作该跑了（不因为一个坏书签就永远不清）', async () => {
    const cwd = await tempCwd()
    await mkdir(join(cwd, '.daluo'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'gc-state.json'), '{ 坏 json', 'utf8')
    expect((await maybeAutoGc(cwd)).ran).toBe(true)
  })
})

describe('指纹侧车跟着主件走（G2-34/G2-36 的产物指纹）', () => {
  it('★ 孤儿产物被收时**侧车一起收**；被引用的产物与它的侧车都不动', async () => {
    const cwd = await tempCwd()
    await fixture(cwd, { referenced: ['keep.txt'], orphans: ['gone.txt'] })
    const toolDir = join(cwd, '.daluo', 'tool-results')
    // 两个产物各带一份指纹侧车
    await writeFile(join(toolDir, 'gone.txt.meta.json'), '{"sha256":"aaaa","bytes":1,"lines":1}\n', 'utf8')
    await writeFile(join(toolDir, 'keep.txt.meta.json'), '{"sha256":"bbbb","bytes":1,"lines":1}\n', 'utf8')
    const plan = await planSessionGc(cwd)
    const 收 = plan.items.find((i) => i.path.endsWith('gone.txt'))!
    expect(收.sidecars, '侧车要挂在主件上（不当独立条目）').toEqual([join(toolDir, 'gone.txt.meta.json')])
    const 结果 = await applySessionGc(plan)
    expect(结果.removed).toBeGreaterThan(0)
    expect(结果.refused, '侧车与主件都过形状门 ⇒ 不该有拒删').toEqual([])
    await expect(stat(join(toolDir, 'gone.txt'))).rejects.toThrow()
    await expect(stat(join(toolDir, 'gone.txt.meta.json')), '主件没了侧车也得走').rejects.toThrow()
    await expect(stat(join(toolDir, 'keep.txt.meta.json')), '被引用的产物连侧车一起留着').resolves.toBeTruthy()
  })

  it('★ 半截产物（侧车在、主件已不在）⇒ 单独收（不留无形状的垃圾）', async () => {
    const cwd = await tempCwd()
    await fixture(cwd, { referenced: [], orphans: [] })
    const toolDir = join(cwd, '.daluo', 'tool-results')
    await writeFile(join(toolDir, 'half.txt.meta.json'), '{"sha256":"cccc"}\n', 'utf8')
    const plan = await planSessionGc(cwd)
    expect(plan.items.some((i) => i.path.endsWith('half.txt.meta.json'))).toBe(true)
    const 结果 = await applySessionGc(plan)
    expect(结果.refused).toEqual([])
    expect(结果.removed).toBeGreaterThan(0)
  })

  it('★ 删完核实（G2-43）：`rm` 返回了但没删掉 ⇒ 计 **failed**，绝不说成 removed', async () => {
    const cwd = await tempCwd()
    await fixture(cwd, { referenced: [], orphans: ['stuck.txt'] })
    const plan = await planSessionGc(cwd)
    expect(plan.items.some((i) => i.path.endsWith('stuck.txt'))).toBe(true)
    // 注入「返回了但没删掉」的删除器 —— 正是上游那类静默失败的形状（本机造不出来，就用接缝造）
    const 结果 = await applySessionGc(plan, { 删除: async () => {} })
    expect(结果.removed, '没删掉就不许计 removed').toBe(0)
    expect(结果.failed.some((p) => p.endsWith('stuck.txt')), '要如实列进 failed').toBe(true)
    expect(existsSync(join(cwd, '.daluo', 'tool-results', 'stuck.txt'))).toBe(true)
  })
})
