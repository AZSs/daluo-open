import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有POSIX权限位 } from '../../helpers/posix-shell.ts'

import { atomicWriteFile, cleanupAtomicTempFiles } from '../../../src/session/storage/atomic-file.ts'

/** 整文件覆盖写的原子落盘（G3-08）：配置/设置这类单 JSON 快照，崩溃不留半截。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-atomic-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

async function tmpFiles(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((name) => /\.tmp$/.test(name))
}

describe.skipIf(!有POSIX权限位) ('atomicWriteFile', () => {
  it('覆盖已有文件：内容替换、0600、不留 tmp', async () => {
    const dir = await tempDir()
    const file = join(dir, 'settings.json')
    await writeFile(file, '{"old":true}\n', { mode: 0o644 })

    await atomicWriteFile(file, '{"new":true}\n')

    expect(await readFile(file, 'utf8')).toBe('{"new":true}\n')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await tmpFiles(dir)).toEqual([])
  })

  it('新文件：自动建父目录，内容正确，权限 0600', async () => {
    const dir = await tempDir()
    const file = join(dir, 'nested', 'config.json')

    await atomicWriteFile(file, '{}\n')

    expect(await readFile(file, 'utf8')).toBe('{}\n')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await tmpFiles(join(dir, 'nested'))).toEqual([])
  })

  it('rename 失败：原目标不动、tmp 被清掉（不因失败攒垃圾）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'target')
    await writeFile(file, 'old\n', 'utf8')

    // 让 rename 必败：目标是目录（rename file→directory 报 EISDIR/ENOTDIR，依平台）
    await rm(file)
    await mkdir(file)

    await expect(atomicWriteFile(file, 'new\n')).rejects.toThrow()
    expect((await stat(file)).isDirectory()).toBe(true)
    expect(await tmpFiles(dir)).toEqual([])
  })

  it('崩溃残留 tmp：超过 1h 清掉；新鲜的保留（不误删并行写者）', async () => {
    const dir = await tempDir()
    const stale = join(dir, 'config.json.deadbeef.tmp')
    const fresh = join(dir, 'config.json.cafebabe.tmp')
    await writeFile(stale, 'stale\n', 'utf8')
    await writeFile(fresh, 'fresh\n', 'utf8')
    const now = Date.now()
    await utimes(stale, new Date(now - 2 * 60 * 60 * 1000), new Date(now - 2 * 60 * 60 * 1000))

    const removed = await cleanupAtomicTempFiles(dir)

    expect(removed).toEqual([stale])
    await expect(readFile(stale, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fresh, 'utf8')).resolves.toBe('fresh\n')
  })

  it('★ atomicWriteFile 每次写前真清理残留（不是只有独立 cleanup 函数）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'config.json')
    await writeFile(file, 'old\n', 'utf8')
    const stale = join(dir, 'config.json.deadbeef.tmp')
    const fresh = join(dir, 'config.json.cafebabe.tmp')
    await writeFile(stale, 'stale\n', 'utf8')
    await writeFile(fresh, 'fresh\n', 'utf8')
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
    await utimes(stale, old, old)

    await atomicWriteFile(file, 'new\n')

    expect(await readFile(file, 'utf8')).toBe('new\n')
    await expect(readFile(stale, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fresh, 'utf8')).resolves.toBe('fresh\n')
  })

  it('只认 `.<8hex>.tmp`，不碰别的临时文件', async () => {
    const dir = await tempDir()
    const unrelated = join(dir, 'config.tmp')
    const notHex = join(dir, 'config.deadbeeg.tmp')
    await writeFile(unrelated, 'keep\n', 'utf8')
    await writeFile(notHex, 'keep\n', 'utf8')
    await utimes(unrelated, new Date(0), new Date(0))
    await utimes(notHex, new Date(0), new Date(0))

    expect(await cleanupAtomicTempFiles(dir)).toEqual([])

    await expect(readFile(unrelated, 'utf8')).resolves.toBe('keep\n')
    await expect(readFile(notHex, 'utf8')).resolves.toBe('keep\n')
  })
})

describe.skipIf(!有POSIX权限位) ('saveUserConfig / saveSettings 走原子写（接线）', () => {
  it('保存后目标文件 0600、可读回，且目录无 tmp', async () => {
    const { saveUserConfig, loadUserConfig } = await import('../../../src/session/user-config.ts')
    const dir = await tempDir()
    const file = join(dir, 'config.json')
    await saveUserConfig(file, {
      providers: [{ id: 'p1', name: 'p', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }],
      activeProviderId: 'p1',
    })
    expect((await loadUserConfig(file)).activeProviderId).toBe('p1')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await tmpFiles(dir)).toEqual([])
  })

  it('saveSettings 同样原子：内容/未知键保留、0600、无 tmp', async () => {
    const { saveSettings, loadSettings, setSetting } = await import('../../../src/settings/settings.ts')
    const dir = await tempDir()
    const file = join(dir, 'settings.json')
    const loaded = await loadSettings(file)
    const next = setSetting({ ...loaded, extra: { unknownTop: 1 } }, 'workspace.activeRoot', '/tmp/x')

    await saveSettings(file, next)

    const again = await loadSettings(file)
    expect(again.values['workspace.activeRoot']).toBe('/tmp/x')
    expect(again.extra['unknownTop']).toBe(1)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await tmpFiles(dir)).toEqual([])
  })
})
