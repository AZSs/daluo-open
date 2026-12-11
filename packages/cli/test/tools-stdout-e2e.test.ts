import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * GitHub #134：`daluo tools --json` 的 stdout 必须恰好是一个可直接解析的 JSON 文档。
 * 默认插件环境里飞书 SDK 会直接往 stdout 写 ready 日志；这里用探针插件模拟两类噪声：
 * 普通 `console.log` 行 + **看起来像 JSON 对象**的行——两者都不能进 stdout。
 */

const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
const LATE_NOISE = resolve(import.meta.dirname, 'fixtures', 'late-stdout-noise.cjs')
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tools-stdout-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

describe('daluo tools --json 的 stdout 合约（GitHub #134）', () => {
  it('★ 插件/SDK 往 stdout 写日志也不污染整段 JSON；噪声改道 stderr', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cwd = join(dir, 'ws')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(home, { recursive: true })
    await mkdir(cwd, { recursive: true })
    const plugin = join(dir, 'noisy.ts')
    await writeFile(plugin, `export default {
  name: 'noisy-plugin',
  inject: ['pluginTools'],
  apply(ctx) {
    console.log('[info]: [ \\'event-dispatch is ready\\' ]')
    process.stdout.write(JSON.stringify({ sdkLog: 'looks-like-json' }) + '\\n')
    ctx.pluginTools.register({
      name: 'probe_tool', description: '探针工具', readOnly: true, external: false,
      parameters: { type: 'object', properties: {} },
      run: async () => ({ kind: 'success', output: 'OK' }),
    })
  },
}
`, 'utf8')
    const cfg = join(dir, 'plugins.ts')
    await writeFile(cfg, `export default [{ id: 'noisy-plugin', name: ${JSON.stringify(plugin)} }]\n`, 'utf8')

    const r = spawnSync(process.execPath, [CLI, 'tools', '--json'], {
      cwd,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        DALUO_PLUGINS_FILE: cfg,
        DALUO_PLUGINS: '',
        NODE_OPTIONS: `--require=${LATE_NOISE}`,
      },
    })
    expect(r.status, `stderr/stdout: ${r.stderr}\n${r.stdout}`).toBe(0)
    const 解析 = JSON.parse(r.stdout) as { 工具数: number; 工具: { 名字: string }[] }
    expect(解析.工具.map((t) => t.名字)).toContain('probe_tool')
    expect(r.stdout, 'stdout 只能有 JSON 文档，不能有 SDK 日志').not.toContain('event-dispatch')
    expect(r.stdout, '看起来像 JSON 的 SDK 日志也不能混入').not.toContain('looks-like-json')
    expect(r.stdout, 'JSON 写完后才到的异步日志也不能混入').not.toContain('lateVendor')
    expect(r.stderr, '噪声要改道 stderr，不能静默丢').toContain('event-dispatch')
    expect(r.stderr).toContain('looks-like-json')
    expect(r.stderr, '延迟日志也要在 stderr').toContain('[daluo-late-vendor]')
    expect(r.stderr, '延迟的 JSON 形日志也要在 stderr').toContain('lateVendor')
    expect(r.stderr, 'beforeExit 后 setTimeout 的日志也要在有界收尾内落 stderr').toContain('[late-async]')
  }, 45_000)

  it('★ #114 插件遗留句柄不拖住 tools --json：限时退出且 JSON 完整', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cwd = join(dir, 'ws')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(home, { recursive: true })
    await mkdir(cwd, { recursive: true })
    const plugin = join(dir, 'sticky.ts')
    await writeFile(plugin, `export default {
  name: 'sticky-plugin',
  inject: ['pluginTools'],
  apply(ctx) {
    // 故意模拟渠道 SDK 遗留的长连接/定时器：disposer 是空操作。
    setInterval(() => undefined, 1_000)
    ctx.pluginTools.register({
      name: 'sticky_tool', description: '遗留句柄探针', readOnly: true, external: false,
      parameters: { type: 'object', properties: {} },
      run: async () => ({ kind: 'success', output: 'OK' }),
    })
    return () => undefined
  },
}
`, 'utf8')
    const cfg = join(dir, 'plugins.ts')
    await writeFile(cfg, `export default [{ id: 'sticky-plugin', name: ${JSON.stringify(plugin)} }]\n`, 'utf8')
    const r = spawnSync(process.execPath, [CLI, 'tools', '--json'], {
      cwd,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        DALUO_PLUGINS_FILE: cfg,
        DALUO_PLUGINS: '',
      },
    })
    expect(r.error, `命令必须限时退出：${String(r.error)}`).toBeUndefined()
    expect(r.status, `stderr/stdout: ${r.stderr}\n${r.stdout}`).toBe(0)
    const 解析 = JSON.parse(r.stdout) as { 工具: { 名字: string }[] }
    expect(解析.工具.map((t) => t.名字)).toContain('sticky_tool')
  }, 20_000)


  it('★ #114 复审：大 JSON 不被 stdout 隔离包装截断，进程仍限时退出', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cwd = join(dir, 'ws')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(home, { recursive: true })
    await mkdir(cwd, { recursive: true })
    const plugin = join(dir, 'many-tools.ts')
    await writeFile(plugin, `export default {
  name: 'many-tools',
  inject: ['pluginTools'],
  apply(ctx) {
    for (let i = 0; i < 1600; i += 1) {
      ctx.pluginTools.register({
        name: 'bulk_' + String(i),
        description: '批量工具，用来把 tools --json 推到管道缓冲区之外',
        readOnly: true, external: false,
        parameters: { type: 'object', properties: {} },
        run: async () => ({ kind: 'success', output: 'OK' }),
      })
    }
  },
}
`, 'utf8')
    const cfg = join(dir, 'plugins.ts')
    await writeFile(cfg, `export default [{ id: 'many-tools', name: ${JSON.stringify(plugin)} }]\n`, 'utf8')
    const r = spawnSync(process.execPath, [CLI, 'tools', '--json'], {
      cwd,
      encoding: 'utf8',
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        DALUO_PLUGINS_FILE: cfg,
        DALUO_PLUGINS: '',
      },
    })
    expect(r.error, `命令必须限时退出：${String(r.error)}`).toBeUndefined()
    expect(r.status, `stderr/stdout: ${r.stderr}\n${r.stdout}`).toBe(0)
    expect(r.stdout.length, '必须超过一个典型管道缓冲区').toBeGreaterThan(100_000)
    const 解析 = JSON.parse(r.stdout) as { 工具数: number; 工具: { 名字: string }[] }
    expect(解析.工具数).toBeGreaterThanOrEqual(1600)
    expect(解析.工具.map((t) => t.名字)).toContain('bulk_1599')
    expect(r.stderr, 'flush 哨兵不能污染 stderr').not.toContain('[stdout-guard] ')
  }, 20_000)

})
