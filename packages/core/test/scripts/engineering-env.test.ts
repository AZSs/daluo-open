import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { engineeringEnv } from '../../../../scripts/npm-run.ts'
import { 本地执行器 } from '../../../../scripts/eval/executor.ts'

/**
 * **工程命令的用户配置隔离（合成 HOME）**（`P1-m`，spec/engineering-skeleton.md 演进）。
 *
 * 判据：①`engineeringEnv()` 的 HOME/XDG/TMP 全指向临时根（且不污染 `process.env`）；
 * ②用它跑的子进程**写不到真实 `~/.config/daluo`**（真实目录 mtime/存在性一律不变）；
 * ③评测本地执行器的 `隔离用户配置` 同样给完整合成 HOME（不只 XDG），且 `清()` 把整棵临时树删掉。
 */

const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

const 真配置目录 = join(homedir(), '.config', 'daluo')
function 真配置快照(): { exists: boolean; mtimeMs: number } {
  try {
    return { exists: true, mtimeMs: statSync(真配置目录).mtimeMs }
  } catch {
    return { exists: false, mtimeMs: 0 }
  }
}

describe('engineeringEnv（合成 HOME/XDG）', () => {
  it('★ HOME/XDG/TMP 全在临时根；不修改 process.env', () => {
    const 前 = process.env.HOME
    const env = engineeringEnv()
    清理.push(env.HOME!)
    expect(env.HOME).toBe(env.USERPROFILE)
    expect(env.HOME!.startsWith(tmpdir())).toBe(true)
    expect(env.XDG_CONFIG_HOME).toBe(join(env.HOME!, '.config'))
    expect(env.XDG_DATA_HOME!.startsWith(env.HOME!)).toBe(true)
    expect(env.XDG_CACHE_HOME!.startsWith(env.HOME!)).toBe(true)
    expect(env.TMPDIR!.startsWith(env.HOME!)).toBe(true)
    expect(existsSync(env.TMPDIR!), 'TMP 目录要真的建出来').toBe(true)
    expect(process.env.HOME, 'process.env 不动（调用方显式传子进程）').toBe(前)
  })

  it('★ 用它跑子进程写配置 ⇒ 落到合成目录；真实 ~/.config/daluo 不变', () => {
    const 真前 = 真配置快照()
    const env = engineeringEnv()
    清理.push(env.HOME!)
    execFileSync(process.execPath, ['-e', `
      const fs = require('node:fs'), path = require('node:path')
      const dir = path.join(process.env.XDG_CONFIG_HOME, 'daluo')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ marker: 'synthetic' }))
    `], { env, stdio: 'ignore' })
    expect(JSON.parse(readFileSync(join(env.HOME!, '.config', 'daluo', 'config.json'), 'utf8'))).toEqual({ marker: 'synthetic' })
    expect(真配置快照(), '★ 真实用户配置一个字节/mtime 都不该变').toEqual(真前)
  })
})

describe('评测本地执行器：隔离用户配置（完整合成 HOME）', () => {
  it('★ env 里 HOME 与各 XDG 全在临时根；清() 删掉整棵树', async () => {
    const 执行器 = 本地执行器()
    const 隔离 = await 执行器.隔离用户配置!()
    const 根 = 隔离.env.HOME!
    expect(根.startsWith(tmpdir())).toBe(true)
    expect(隔离.env.XDG_CONFIG_HOME!.startsWith(根)).toBe(true)
    expect(隔离.env.TMPDIR!.startsWith(tmpdir())).toBe(true)
    writeFileSync(join(根, 'probe.txt'), 'x', 'utf8')
    await 隔离.清()
    expect(existsSync(根), '清() 删掉整棵临时树').toBe(false)
  })
})
