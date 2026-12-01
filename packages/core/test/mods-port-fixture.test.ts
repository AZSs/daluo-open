import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createModManager } from '../src/mods/manager.ts'

/**
 * **code-modernization 移植夹具**（AC-21 / AC-23 / AC-35）：把「真实插件会怎么用兼容层」
 * 固化成一份可加载的包——12 个命令 md + 一个用 `$.ui.blit` 画字符地图的 pane。
 *
 * 上游源码本地不可得（全仓只有 daluo 自己的待办引用），所以这是**按实测能力面自建的夹具**，
 * 不声称逐字移植。判据钉的是：它能被 loader 真正装上、命令面 12 条齐全、pane 是合法 Raster、
 * 命令执行走 prompt 面、store/fs/clock 都不报错。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 夹具 = new URL('./fixtures/plugins/code-modernization', import.meta.url).pathname

async function 装夹具(): Promise<{ m: ReturnType<typeof createModManager>; 工作区: string }> {
  const 根 = await mkdtemp(join(tmpdir(), 'daluo-port-'))
  dirs.push(根)
  const 包 = join(根, 'plugin')
  await cp(夹具, 包, { recursive: true })
  const 工作区 = join(根, 'ws')
  await mkdir(工作区, { recursive: true })
  await writeFile(join(工作区, 'map.json'), JSON.stringify({ cols: 5, rows: 4, cells: 'x'.repeat(20) }), 'utf8')
  return { m: createModManager({ dir: 包, workspace: 工作区, 日志: () => {} }), 工作区 }
}

describe('code-modernization 夹具（AC-21/23/35）', () => {
  it('[AC-35] ★ 12 个命令 md 全部进命令面（id=包名），argument-hint 保留', async () => {
    const { m } = await 装夹具()
    expect(m.装上).toContain('pane.js')
    const 命令面 = m.命令s()
    expect(命令面.map((c) => c.id).sort()).toEqual(['code-modernization', 'pane.js'])
    const 命令s = 命令面.find((c) => c.id === 'code-modernization')!.commands
    expect(Object.keys(命令s).sort()).toEqual([
      'adr', 'checkpoint', 'deps', 'hotspots', 'migrate', 'plan', 'report', 'rollback', 'scan', 'strangler', 'tests', 'verify',
    ])
    expect(命令s.migrate).toEqual({ description: '迁移指定模块并保持行为等价', argumentHint: '<模块> [--dry]' })
  })

  it('[AC-23] ★ pane 用工作区 map.json 画 Raster（cells 长度 = columns×rows）', async () => {
    const { m } = await 装夹具()
    const 面板 = m.面板s().get('pane.js')
    expect(面板).toMatchObject({ type: 'Raster', columns: 5, rows: 4, alt: '迁移地图' })
    expect((面板 as { cells: string }).cells).toHaveLength(20)
    expect(m.状态行s()).toEqual(['迁移进度 0/12'])
  })

  it('[AC-35] ★ 命令执行展开模板并经 $.prompt 交付；mod 命令推进 store/status', async () => {
    const { m } = await 装夹具()
    expect(m.运行命令('code-modernization', 'migrate', 'src/a --dry').错误).toBeUndefined()
    expect(m.prompt请求s()).toMatchObject([{
      id: 'code-modernization',
      kind: 'submit',
      text: '迁移 src/a（src/a --dry），保持行为等价，先跑契约。',
    }])
    expect(m.运行命令('pane.js', 'advance').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['迁移进度 1/12'])
  })

  it('[AC-27] ★ clock.after 到点读到最新 store（夹具的定时刷新）', async () => {
    const { m } = await 装夹具()
    m.运行命令('pane.js', 'advance')
    await new Promise((r) => setTimeout(r, 320))
    expect(m.状态行s()).toEqual(['迁移进度 1/12 · 待命'])
  }, 3000)
})
