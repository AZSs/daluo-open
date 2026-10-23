import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  SETTINGS_VERSION,
  loadSettings,
  saveSettings,
  setSetting,
  stringListSetting,
  stringSetting,
  顶层错位键,
  顶层错位提示,
} from '@daluo/core/internal'

/**
 * 用户级设置（spec/settings.md 决策 1）。最要紧的一条是**保留未知键**：
 * 凭证那条路（`user-config.ts`）的读写只认已知字段，混在一个文件里会被下一次 `daluo config` 静默抹掉——
 * 设置这边必须反过来，否则「别的工具/更早版本写的键」会无声消失。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-settings-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('设置文件（spec/settings.md 决策 1）', () => {
  it('★ 读到的未知键在写回后**仍在**（顶层未知键 + values 里的未知键两处都要）', async () => {
    const file = join(await tempDir(), 'settings.json')
    await writeFile(file, JSON.stringify({
      version: 1,
      values: { 'workspace.activeRoot': '/tmp/a', 'future.thing': { nested: true } },
      somethingNew: ['keep', 'me'],
    }))
    const loaded = await loadSettings(file)
    expect(stringSetting(loaded, 'workspace.activeRoot')).toBe('/tmp/a')
    // 改一个键，别的键（含未来的、别的工具的）不许丢
    await saveSettings(file, setSetting(loaded, 'workspace.activeRoot', '/tmp/b'))
    const written = JSON.parse(await readFile(file, 'utf8')) as { values: Record<string, unknown>; somethingNew?: unknown }
    expect(written.values['workspace.activeRoot']).toBe('/tmp/b')
    expect(written.values['future.thing']).toEqual({ nested: true })
    expect(written.somethingNew).toEqual(['keep', 'me'])
  })

  it('★ 不存在/损坏/形状不对 → 空设置且**不抛**（手改坏一份配置不该让产品不可用）', async () => {
    const dir = await tempDir()
    const missing = await loadSettings(join(dir, 'nope.json'))
    expect(missing).toEqual({ version: SETTINGS_VERSION, values: {}, extra: {} })
    const broken = join(dir, 'broken.json')
    await writeFile(broken, '{ not json')
    expect((await loadSettings(broken)).values).toEqual({})
    const array = join(dir, 'array.json')
    await writeFile(array, '[1,2,3]')
    expect((await loadSettings(array)).values).toEqual({})
  })

  it('★ 类型不对的值当**没设**（坏值不许静默当成有效值）', async () => {
    const file = join(await tempDir(), 'settings.json')
    await writeFile(file, JSON.stringify({
      version: 1,
      values: { 'a': 42, 'b': '', 'c': '  ', 'd': ['ok', 7, ''], 'e': 'not-a-list' },
    }))
    const loaded = await loadSettings(file)
    expect(stringSetting(loaded, 'a')).toBeUndefined()
    expect(stringSetting(loaded, 'b')).toBeUndefined()
    expect(stringSetting(loaded, 'c')).toBeUndefined()
    expect(stringListSetting(loaded, 'd')).toEqual(['ok'])
    expect(stringListSetting(loaded, 'e')).toBeUndefined()
  })

  it('★ 设 undefined = 删掉该键；保存自动建父目录', async () => {
    const file = join(await tempDir(), 'deep', 'nested', 'settings.json')
    const loaded = await loadSettings(file)
    const withValue = setSetting(loaded, 'k', 'v')
    await saveSettings(file, withValue)
    expect(stringSetting(await loadSettings(file), 'k')).toBe('v')
    await saveSettings(file, setSetting(await loadSettings(file), 'k', undefined))
    expect(stringSetting(await loadSettings(file), 'k')).toBeUndefined()
  })
})

/**
 * 顶层写错层级（`spec/settings.md` 演进「顶层错位」2026-10-23）。
 *
 * 缺陷对象：`{"permission.rules": [...]}` 写在**顶层**的文件能读能存，但一个键都不生效
 * （顶层只认 `version` 与 `values`，其余进 `extra` 留着）⇒ 症状是「配了却被拒」，
 * 而那个症状离原因隔着一整条策略链。判据要钉住**认得出**与**不误报**两个方向。
 */
describe('顶层错位：设置写在顶层而不是 values 下', () => {
  it('★ 认得出：顶层出现已登记键 ⇒ 点名 + 给出正确形状', () => {
    const 设置 = { version: 1, values: {}, extra: { 'permission.rules': [{ action: 'allow', tool: 'x' }] } }
    expect(顶层错位键(设置)).toEqual(['permission.rules'])
    const 提示 = 顶层错位提示(设置)
    expect(提示, '必须有话可说').toBeDefined()
    // ① 点名那个键（不写「有 1 个键」，作者要知道是哪个）
    expect(提示).toContain('permission.rules')
    // ② 给出能照着改的形状（少一层 values 是这个错位的全部内容）
    expect(提示).toContain('"values"')
  })

  it('★ 阴性对照：写在 values 下**不算**错位（否则每个正常文件都会被念一句）', () => {
    const 设置 = { version: 1, values: { 'permission.rules': [] }, extra: {} }
    expect(顶层错位键(设置)).toEqual([])
    expect(顶层错位提示(设置)).toBeUndefined()
  })

  it('★ 不误报：顶层别的键（更晚版本 / 别的工具写的）不算错位', () => {
    // 这条守的是 `extra` 的**存在理由**：保留未知键。把它们判成错位等于把容错变成噪音。
    const 设置 = { version: 1, values: {}, extra: { 'future.thing': 1, editorHint: 'x' } }
    expect(顶层错位键(设置)).toEqual([])
    expect(顶层错位提示(设置)).toBeUndefined()
  })

  it('多个错位键：全部点名，且输出稳定（排序，便于判据与屏上读数）', () => {
    const 设置 = {
      version: 1,
      values: {},
      extra: { 'ui.theme': 'dark', 'permission.rules': [], 'compaction.keepMessages': 40 },
    }
    expect(顶层错位键(设置)).toEqual(['compaction.keepMessages', 'permission.rules', 'ui.theme'])
    const 提示 = 顶层错位提示(设置) ?? ''
    for (const 键 of ['compaction.keepMessages', 'permission.rules', 'ui.theme']) expect(提示).toContain(键)
  })

  it('真文件路径：扁平写法经 loadSettings 读出来之后仍能被认出（认的是 extra，不是"猜测"）', async () => {
    const file = join(await tempDir(), 'settings.json')
    await writeFile(file, JSON.stringify({ version: 1, 'permission.rules': [{ action: 'allow', tool: 'x' }] }))
    const loaded = await loadSettings(file)
    expect(loaded.values, '扁平键不会被当成 values').toEqual({})
    expect(顶层错位键(loaded)).toEqual(['permission.rules'])
  })
})
