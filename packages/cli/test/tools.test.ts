import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { runToolsCommand } from '../src/tools.ts'

/**
 * `daluo tools`（issue #41）：这条命令的**全部价值**就是「导出的工具目录 ≡ 真跑时的工具面」。
 *
 * 此前它只调 `assembleProductTools()`（内置 + LSP/MCP…），**不加载用户插件** —— 插件注册的工具
 * 在 `run` 里可用、在这里完全看不到；插件与内置撞名时 `run` 装配期抛错，`tools` 却正常输出。
 *
 * 判据钉在**真命令 + 假 io + 临时 HOME/XDG**（不碰用户真实插件与设置）：
 * ①插件工具必须出现在 `--json` 目录里；②撞名必须像 `run` 一样抛错。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tools-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface 假io {
  out: (line: string) => void
  err: (line: string) => void
  stdout: string[]
  stderr: string[]
}
function 假io(): 假io {
  const stdout: string[] = []
  const stderr: string[] = []
  return { out: (l) => stdout.push(l), err: (l) => stderr.push(l), stdout, stderr }
}

/** 把一个「注册一个工具」的插件文件写好，并把 env 指到它（同时隔离 HOME/XDG，别读用户真插件）。 */
async function 装插件(toolName: string): Promise<{ cwd: string; home: string }> {
  const dir = await tempDir()
  const home = join(dir, 'home')
  const cwd = join(dir, 'ws')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(home, { recursive: true })
  await mkdir(cwd, { recursive: true })
  const plugin = join(dir, 'probe.ts')
  await writeFile(
    plugin,
    `export default {
      name: 'probe-plugin',
      inject: ['pluginTools'],
      apply(ctx) {
        ctx.pluginTools.register({
          name: ${JSON.stringify(toolName)}, description: '探针工具（插件注册）', readOnly: true, external: false,
          parameters: { type: 'object', properties: {} },
          run: async () => ({ kind: 'success', output: 'PROBE-OK' }),
        })
      },
    }
`,
  )
  const cfg = join(dir, 'plugins.ts')
  await writeFile(cfg, `export default [{ id: 'probe-plugin', name: ${JSON.stringify(plugin)} }]\n`)
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  vi.stubEnv('DALUO_PLUGINS_FILE', cfg)
  return { cwd, home }
}

describe('daluo tools 导出的必须是真实装配面（issue #41）', () => {
  it('★ 插件注册的工具出现在目录里（改前：只装配产品工具，probe_tool 完全看不到）', async () => {
    const { cwd } = await 装插件('probe_tool')
    const io = 假io()
    expect(await runToolsCommand(['--json'], io, { cwd })).toBe(0)

    const 目录 = JSON.parse(io.stdout.join('\n')) as { 工具数: number; 工具: { 名字: string }[] }
    expect(目录.工具.map((t) => t.名字), '插件工具必须在「真实装配面」里').toContain('probe_tool')
    expect(目录.工具数).toBe(目录.工具.length)
  })

  it('★ 插件工具与内置工具撞名 ⇒ 像 `run` 一样抛错（不再把坏配置显示成一切正常）', async () => {
    // 先拿一条真实的内置工具名（不写死名字：内置面本身会随装配变）
    const { cwd: 空cwd } = await 装插件('不撞名的探针')
    const 基线 = 假io()
    await runToolsCommand(['--json'], 基线, { cwd: 空cwd })
    const 内置名 = (JSON.parse(基线.stdout.join('\n')) as { 工具: { 名字: string }[] }).工具[0]!.名字

    const { cwd } = await 装插件(内置名)
    await expect(runToolsCommand(['--json'], 假io(), { cwd })).rejects.toThrow(/冲突|重名/)
  })
})
