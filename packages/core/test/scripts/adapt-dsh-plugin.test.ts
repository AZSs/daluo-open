import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  扫描插件,
  解析导出,
  读dsh导入,
  读slot名,
  读查询服务,
  读注入服务,
  读require面,
  格式化报告,
} from '../../../../scripts/adapt-dsh-plugin.ts'

/**
 * dsh 社区插件扫描器（`spec/dsh-plugin-adaptation.md` 决策 1/2）：
 * ① 三条车道的判据是**机械可判**的（只看清单与源码静态面，不执行插件）；
 * ② 报告要能回答「转大罗缺什么」（缺口清单逐条可执行）；
 * ③ 退出码承载「不是 dsh 包 / 扫描器失效」两类失败（同本仓闸的 1/2 口径）。
 *
 * 夹具是**合成**的：真实社区插件在仓库外（本机 `~/dsh-plugins`），CI 不依赖它们；
 * 真机 5 个插件的扫描读数记在 `spec/dsh-plugin-adaptation.md` 的「实测」节。
 */

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
const 脚本 = join(仓根, 'scripts', 'adapt-dsh-plugin.ts')

/** 造一个插件目录（文件路径 → 内容）。 */
async function 造插件(文件: Record<string, string>): Promise<string> {
  const 目录 = await mkdtemp(join(tmpdir(), 'daluo-dsh-plugin-'))
  dirs.push(目录)
  for (const [相对, 内容] of Object.entries(文件)) {
    const 目标 = join(目录, 相对)
    await mkdir(join(目标, '..'), { recursive: true })
    await writeFile(目标, 内容)
  }
  return 目录
}

const 清单 = (dsh: Record<string, unknown>, 导出: Record<string, unknown> = { '.': './index.js' }): string =>
  JSON.stringify({ name: 'fixture-plugin', version: '1.0.0', license: 'MIT', exports: 导出, dsh }, null, 2)

describe('车道判据（源形态）', () => {
  it('A 类：有客户端半但不用模块加载器/slot（独立 JS）', async () => {
    const 目录 = await 造插件({
      'package.json': 清单({ bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } }, { './client': './client.js' }),
      'client.js': '(function () { document.body.dataset.boot = "1" })()\n',
    })
    const 报告 = 扫描插件(目录)
    expect(报告.是dsh插件).toBe(true)
    expect(报告.车道).toBe('A')
    expect(报告.客户端面.模块加载器).toBe(false)
    expect(报告.客户端面.react).toBe(false)
    expect(报告.缺口.join('\n')).toContain('A 类：宿主半按 pluginPage')
  })

  it('B 类：客户端半用 __ModuleLoader__ + slot + require(react)（无宿主半时单独判 B）', async () => {
    const 目录 = await 造插件({
      'package.json': 清单({ client: { platform: 'web' } }, { './client': './client.js' }),
      'client.js': [
        "window.__ModuleLoader__.load({ id: 'x', factory(require) {",
        "  const React = require('react')",
        "  return { inject: ['slots'], apply(ctx) {",
        "    ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({ name: 'conversation.composer.dock', id: 'x' }, React.createElement))",
        '  } }',
        '} })',
      ].join('\n'),
    })
    const 报告 = 扫描插件(目录)
    expect(报告.车道).toBe('B')
    expect(报告.客户端面.模块加载器).toBe(true)
    expect(报告.客户端面.react).toBe(true)
    expect(报告.客户端面.slot名).toContain('conversation.composer.dock')
    expect(报告.缺口.join('\n')).toContain('B 类：需要客户端插件运行时')
  })

  it('C 类：宿主半注入/查询 dsh 宿主服务 ⇒ 逐条进缺口；无依赖的宿主半只报「最便宜」', async () => {
    const 有依赖 = await 造插件({
      'package.json': 清单({ bundle: { patch: './cordis.patch.yml' } }),
      'index.js': [
        "export const inject = ['agents', 'sessions', 'webServer']",
        'export function apply(ctx) {',
        "  const t = lookup(ctx, 'sessionTitle')",
        '  return t',
        '}',
      ].join('\n'),
    })
    const 报告 = 扫描插件(有依赖)
    expect(报告.车道).toBe('C')
    expect(报告.宿主面.注入服务).toEqual(['agents', 'sessions', 'webServer'])
    expect(报告.宿主面.查询服务).toEqual(['sessionTitle'])
    const 缺口文本 = 报告.缺口.join('\n')
    expect(缺口文本).toContain('agents → pluginHost.runs')
    expect(缺口文本).toContain('webServer → pluginHost.routes')
    expect(缺口文本).toContain('sessionTitle → pluginHost.sessions')

    const 无依赖 = await 造插件({
      'package.json': 清单({ bundle: { patch: './cordis.patch.yml' } }),
      'index.js': 'export function apply(ctx) { ctx.effect(() => () => {}) }\n',
    })
    const 报告2 = 扫描插件(无依赖)
    expect(报告2.车道).toBe('C')
    expect(报告2.缺口.join('\n')).toContain('最便宜')
    expect(报告2.缺口.join('\n')).not.toContain('宿主能力接缝')
  })

  it('混合：客户端组件 + 宿主服务（popo 就是这一类）', async () => {
    const 目录 = await 造插件({
      'package.json': 清单({ bundle: { patch: './p.yml' }, client: { platform: 'web' } }, { '.': './index.js', './client': './client.js' }),
      'index.js': "export const inject = ['agents']\nexport function apply() {}\n",
      'client.js': "window.__ModuleLoader__.load({ id: 'x', factory() { return { apply() {} } } })\n",
    })
    expect(扫描插件(目录).车道).toBe('混合')
  })
})

describe('清单与残留', () => {
  it('不是 dsh 包 / 缺 package.json：如实报清单问题，不伪装成插件', async () => {
    const 非dsh = await 造插件({ 'package.json': JSON.stringify({ name: 'plain', version: '1.0.0' }) })
    const 报告 = 扫描插件(非dsh)
    expect(报告.是dsh插件).toBe(false)
    expect(报告.清单问题.join('\n')).toContain('没有 dsh.bundle')

    const 空目录 = await 造插件({})
    const 报告2 = 扫描插件(空目录)
    expect(报告2.是dsh插件).toBe(false)
    expect(报告2.清单问题.join('\n')).toContain('缺 package.json')
  })

  it('残留计数：DeepSeek 品牌与 --dsw- token 各数各的；格式化报告把这些话说全', async () => {
    const 目录 = await 造插件({
      'package.json': 清单({ client: { platform: 'web' } }, { './client': './client.js' }),
      'client.js': '/* DeepSeek Harness */ const x = "var(--dsw-bg)"; const y = "var(--dsw-fg)"\n',
    })
    const 报告 = 扫描插件(目录)
    expect(报告.残留).toEqual({ deepseek品牌: 1, dswToken: 2 })
    const 文本 = 格式化报告(报告)
    expect(文本).toContain('车道：A')
    expect(文本).toContain('残留：DeepSeek 字样 1 处')
  })
})

describe('纯函数（源码 → 静态面）', () => {
  it('解析导出三种形态；注入/查询/slot/require/dsh 导入各认各的写法', () => {
    expect(解析导出('./x.js')).toBe('./x.js')
    expect(解析导出({ default: './x.js' })).toBe('./x.js')
    expect(解析导出({ import: './esm.js', require: './cjs.cjs' })).toBe('./esm.js')
    expect(解析导出({})).toBeNull()

    expect(读注入服务("export const inject = ['a', 'b']\nctx.inject(['c'])")).toEqual(['a', 'b', 'c'])
    expect(读查询服务("lookup(ctx, 'sessions')\nctx.get(\"tools\")")).toEqual(['sessions', 'tools'])
    expect(读slot名("ctx.slots.inject('a.b', fn)\nctx.slots.register({ name: 'c.d', id: 'x' }, C)")).toEqual(['a.b', 'c.d'])
    expect(读require面("require('react'); require('x')")).toEqual(['react', 'x'])
    expect(读dsh导入("import S from '@deepseek-ai/schemastery'\nrequire('@deepseek-ai/x')")).toEqual(['@deepseek-ai/schemastery', '@deepseek-ai/x'])
  })
})

describe('CLI 退出码（0 报告 / 1 不是 dsh 包 / 2 用法或路径错）', () => {
  const 跑 = (参数: readonly string[]): { 输出: string; 码: number } => {
    try {
      const 输出 = execFileSync(process.execPath, [脚本, ...参数], { encoding: 'utf8' })
      return { 输出, 码: 0 }
    } catch (error) {
      const 错误 = error as { stdout?: string; stderr?: string; status?: number }
      return { 输出: `${错误.stdout ?? ''}${错误.stderr ?? ''}`, 码: 错误.status ?? -1 }
    }
  }

  it('正常扫描 exit 0 且输出含车道；非 dsh 包 exit 1；路径不存在 exit 2', async () => {
    const 好 = await 造插件({
      'package.json': 清单({ bundle: { patch: './p.yml' } }),
      'index.js': 'export function apply() {}\n',
    })
    const 正常 = 跑(['scan', 好])
    expect(正常.码).toBe(0)
    expect(正常.输出).toContain('车道：C')

    const 坏 = await 造插件({ 'package.json': JSON.stringify({ name: 'plain' }) })
    expect(跑(['scan', 坏]).码).toBe(1)

    expect(跑(['scan', join(tmpdir(), 'daluo-不存在的目录-xyz')]).码).toBe(2)
    expect(跑([]).码).toBe(2)
  })
})
