import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { withFileLock, 锁序错误 } from '../../src/workspace/file-lock.ts'
import { setSetting, updateSettings } from '../../src/settings/settings.ts'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  dirs.length = 0
})

/** 真并发跨进程读改写：两个子进程各加 10 次，锁正确时最终必须是 20。 */
describe('文件级读改写锁（进程内 + 跨进程）', () => {
  it('★ 两个真进程并发 ++ 同一计数：20 次更新一次不丢', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-file-tx-'))
    dirs.push(dir)
    const file = join(dir, 'counter.json')
    writeFileSync(file, JSON.stringify({ n: 0 }), 'utf8')
    const mod = new URL('../../src/workspace/file-lock.ts', import.meta.url).href
    const code = `
      import { readFileSync, writeFileSync } from 'node:fs'
      import { withFileLock } from ${JSON.stringify(mod)}
      const [file, times] = process.argv.slice(1)
      for (let i = 0; i < Number(times); i++) {
        await withFileLock(file, async () => {
          const cur = JSON.parse(readFileSync(file, 'utf8'))
          await new Promise((r) => setTimeout(r, 5))
          writeFileSync(file, JSON.stringify({ n: cur.n + 1 }))
        })
      }
    `
    const run = (): Promise<{ code: number | null; err: string }> => new Promise((resolve) => {
      const p = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code, file, '10'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
      let err = ''
      p.stderr.on('data', (d: Buffer) => { err += String(d) })
      p.on('close', (code) => resolve({ code, err }))
    })
    const [a, b] = await Promise.all([run(), run()])
    expect(a.code, a.err).toBe(0)
    expect(b.code, b.err).toBe(0)
    expect((JSON.parse(readFileSync(file, 'utf8')) as { n: number }).n).toBe(20)
  }, 30_000)

  it.skipIf(process.platform === 'win32')('★ 父目录还不存在时，软链与真身仍共用同一把锁', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-file-tx-'))
    dirs.push(dir)
    const realDir = join(dir, 'real')
    const linkDir = join(dir, 'link')
    mkdirSync(realDir)
    symlinkSync(realDir, linkDir, 'dir')
    const realFile = join(realDir, 'a', 'b', 'file.json')
    const linkFile = join(linkDir, 'a', 'b', 'file.json')
    let active = 0
    let max = 0
    await Promise.all([realFile, linkFile].map((file) => withFileLock(file, async () => {
      active += 1
      max = Math.max(max, active)
      await new Promise((r) => setTimeout(r, 30))
      active -= 1
    })))
    expect(max, '缺失父目录也必须先规范化祖先，再共用一把锁').toBe(1)
  })

  it('★ 4 个真进程并发 updateSettings ×10：设置计数 40 一次不丢', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-file-tx-settings-'))
    dirs.push(dir)
    const file = join(dir, 'settings.json')
    const mod = new URL('../../src/settings/settings.ts', import.meta.url).href
    const code = `
      import { setSetting, updateSettings } from ${JSON.stringify(mod)}
      const [file, times] = process.argv.slice(1)
      for (let i = 0; i < Number(times); i++) {
        await updateSettings(file, (s) => setSetting(s, 'test.counter', Number(s.values['test.counter'] ?? 0) + 1))
      }
    `
    const run = (): Promise<{ code: number | null; err: string }> => new Promise((resolve) => {
      const p = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code, file, '10'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
      let err = ''
      p.stderr.on('data', (d: Buffer) => { err += String(d) })
      p.on('close', (code) => resolve({ code, err }))
    })
    const 结果 = await Promise.all(Array.from({ length: 4 }, () => run()))
    for (const [i, r] of 结果.entries()) expect(r.code, `子进程 ${i}: ${r.err}`).toBe(0)
    expect((JSON.parse(readFileSync(file, 'utf8')) as { values: Record<string, unknown> }).values['test.counter']).toBe(40)
  }, 30_000)

  it.skipIf(process.platform === 'win32')('★ 软链与真身共用同一把锁（路径规范化）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-file-tx-'))
    dirs.push(dir)
    const real = join(dir, 'real.json')
    const link = join(dir, 'link.json')
    writeFileSync(real, '{}')
    symlinkSync(real, link)
    let active = 0
    let max = 0
    await Promise.all([real, link].map((file) => withFileLock(file, async () => {
      active += 1
      max = Math.max(max, active)
      await new Promise((r) => setTimeout(r, 30))
      active -= 1
    })))
    expect(max, '软链与真身必须串行').toBe(1)
  })

  it('★ 预置陈旧锁 + 12 个真进程并发接管：计数 12 一次不丢', async () => {
    const mod = new URL('../../src/workspace/file-lock.ts', import.meta.url).href
    const code = `
      import { readFileSync, writeFileSync } from 'node:fs'
      import { withFileLock } from ${JSON.stringify(mod)}
      const [file] = process.argv.slice(1)
      await withFileLock(file, async () => {
        const cur = JSON.parse(readFileSync(file, 'utf8'))
        await new Promise((r) => setTimeout(r, 10))
        writeFileSync(file, JSON.stringify({ n: cur.n + 1 }))
      })
    `
    for (let round = 0; round < 2; round++) {
      const dir = mkdtempSync(join(tmpdir(), 'daluo-file-tx-stale-'))
      dirs.push(dir)
      const file = join(dir, 'counter.json')
      writeFileSync(file, JSON.stringify({ n: 0 }), 'utf8')
      // 持锁 pid 取一个必然不存在的值；12 个进程会同时尝试接管这把陈旧锁。
      writeFileSync(`${realpathSync(file)}.lock`, JSON.stringify({ pid: 999_999_999, token: 'dead', at: new Date().toISOString() }), 'utf8')
      const run = (): Promise<number | null> => new Promise((resolve) => {
        const p = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code, file], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
        p.on('close', resolve)
      })
      const codes = await Promise.all(Array.from({ length: 12 }, () => run()))
      expect(codes, `第 ${round + 1} 轮子进程都成功`).toEqual(codes.map(() => 0))
      expect((JSON.parse(readFileSync(file, 'utf8')) as { n: number }).n, `第 ${round + 1} 轮 12 次更新不丢`).toBe(12)
    }
  }, 30_000)

  it('★ 反向嵌套两把锁 ⇒ 立即锁序错误，不把 byKey 队列互相等死', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-file-tx-order-'))
    dirs.push(dir)
    const a = join(dir, 'a.json')
    const b = join(dir, 'b.json')
    let 就绪 = 0
    let 放行!: () => void
    const 两把都持 = new Promise<void>((r) => { 放行 = r })
    const 先拿后拿 = (first: string, second: string) => withFileLock(first, async () => {
      就绪 += 1
      if (就绪 === 2) 放行()
      await 两把都持
      return withFileLock(second, async () => undefined)
    })
    const [r1, r2] = await Promise.allSettled([先拿后拿(a, b), 先拿后拿(b, a)])
    expect([r1, r2].some((r) => r.status === 'fulfilled'), '至少一条能完成').toBe(true)
    const 拒绝 = [r1, r2].find((r) => r.status === 'rejected')
    expect(拒绝?.status === 'rejected' && 拒绝.reason instanceof 锁序错误, '另一条必须明确锁序错误').toBe(true)
  })

  it('★ 同一异步上下文重入同一文件锁不会自锁', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-file-tx-'))
    dirs.push(dir)
    const file = join(dir, 'x.json')
    await expect(withFileLock(file, async () => {
      await withFileLock(file, async () => undefined)
    })).resolves.toBeUndefined()
  })
})
