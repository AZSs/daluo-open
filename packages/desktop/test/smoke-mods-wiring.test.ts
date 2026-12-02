import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

/**
 * `desktop:smoke:mods` 的接线闸（AC-45）：真窗口冒烟本身要 GUI、不进 pre-commit，
 * 但「脚本/主进程/夹具还在不在」可以在这里钉住——免得下一次重构把入口悄悄删了。
 */
describe('desktop mods 冒烟接线（AC-45）', () => {
  it('[AC-45] ★ 脚本、临时 XDG 夹具、主进程探针都在', async () => {
    const 根 = new URL('../../../', import.meta.url)
    const pkg = JSON.parse(await readFile(new URL('package.json', 根), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts['desktop:smoke:mods']).toContain('--mods')
    expect(pkg.scripts['desktop:smoke:mods:isolate']).toContain('--isolate')
    expect(pkg.scripts['desktop:smoke:cc']).toContain('--cc')
    const 冒烟 = await readFile(new URL('scripts/smoke-desktop.ts', 根), 'utf8')
    expect(冒烟).toContain('XDG_CONFIG_HOME')
    expect(冒烟).toContain('desktop-smoke-mods')
    expect(冒烟).toContain("env.DALUO_MODS_ISOLATE = '1'")
    expect(冒烟).toContain('SMOKE-PANE')
    // 关键判定行（只查字符串挡不住「闸失效」型漂移）
    expect(冒烟).toContain('结果.mods === null')
    expect(冒烟).toContain('delete env.DALUO_LLM_BASE_URL')
    const 主进程 = await readFile(new URL('packages/desktop/src/main.ts', 根), 'utf8')
    expect(主进程).toContain('--desktop-smoke-mods')
    expect(主进程).toContain('--desktop-smoke-cc')
    expect(主进程).toContain('modernize-panel')
    expect(主进程).toContain('Modernization')
    expect(主进程).toContain('SMOKE-PANE')
  })

  it('[AC-9] ★ 官方 CC 插件真机冒烟接线（--cc）', async () => {
    const 根 = new URL('../../../', import.meta.url)
    const 冒烟 = await readFile(new URL('scripts/smoke-desktop.ts', 根), 'utf8')
    expect(冒烟).toContain("process.argv.includes('--cc')")
    expect(冒烟).toContain('DALUO_CC_PLUGIN')
    expect(冒烟).toContain('--desktop-smoke-cc')
  })
})
