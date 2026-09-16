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
