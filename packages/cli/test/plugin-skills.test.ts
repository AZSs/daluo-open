/**
 * 插件包内 skills 的**接线守卫**（`spec/mods-cc.md` AC-22 / AC-26）：
 * 判据在 core 的 provider（发现/冲突/路径/安全/生命周期），这里只钉两件 core 钉不住的事：
 * ①CLI 的三入口（run/chat/tui 共用 `cli-shared` → `skill-assembly`）有没有按开关真的注册插件 provider；
 * ②真实 Wave 形状的插件技能，加载后能不能按 `${WAVE_PLUGIN_ROOT}` 去跑脚本（且不启动流水线）。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { 技能注册表 } from '../src/skill-assembly.ts'

const 执行 = promisify(execFile)
const dirs: string[] = []
async function 临时目录(prefix = 'daluo-cli-plugin-skill-'): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })))
  dirs.length = 0
})

async function 写Wave插件(根: string, 名: string, 脚本: string): Promise<{ 插件: string; 包根: string }> {
  const 插件 = join(根, 'plugins', 名)
  await mkdir(join(插件, '.wave-plugin'), { recursive: true })
  await writeFile(join(插件, '.wave-plugin', 'plugin.json'), JSON.stringify({ name: 名, version: '0.0.1' }), 'utf8')
  const 技能 = join(插件, 'skills', 'procode-client')
  await mkdir(技能, { recursive: true })
  await writeFile(
    join(技能, 'SKILL.md'),
    [
      '---',
      'name: procode-client',
      'description: 查询 ProCode client 本地流水线状态',
      '---',
      '',
      '先查询是否已有服务：',
      '',
      '```bash',
      'node "${WAVE_PLUGIN_ROOT}/scripts/manage-client.cjs" status --workdir "应用目录绝对路径"',
      '```',
      '',
    ].join('\n'),
    'utf8',
  )
  await mkdir(join(插件, 'scripts'), { recursive: true })
  const 脚本路径 = join(插件, 'scripts', 'manage-client.cjs')
  await writeFile(脚本路径, 脚本, 'utf8')
  return { 插件, 包根: 插件 }
}

describe('插件包内 skills：CLI 装配开关（AC-22）', () => {
  it('[AC-22] ★ 开关关：不注册插件 provider，技能列表与改动前逐字一致；开：出现且 source 可辨', async () => {
    const xdg = await 临时目录()
    const configHome = join(xdg, 'daluo')
    const cwd = join(xdg, 'proj')
    await mkdir(cwd, { recursive: true })
    const { 插件 } = await 写Wave插件(configHome, 'demo-plugin', 'console.log(JSON.stringify({ connected: false }))\n')

    const 关 = 技能注册表(cwd, [], { XDG_CONFIG_HOME: xdg, DALUO_SKILL_USER: '0' }, configHome)
    expect((await 关.list({ cwd })).map((c) => c.name)).toEqual([])

    const 开 = 技能注册表(cwd, [], { XDG_CONFIG_HOME: xdg, DALUO_SKILL_USER: '0', DALUO_PLUGIN_SKILLS: '1' }, configHome)
    const list = await 开.list({ cwd })
    expect(list.map((c) => c.name)).toEqual(['procode-client'])
    expect(list[0]!.source).toBe('plugin:demo-plugin')
    expect(list[0]!.resourceBase).toBe(join(插件, 'skills', 'procode-client'))
  })

  it('[AC-22] ★ 不传 configHome 时按 XDG 规则算插件根（与 settings/凭证同一规则）', async () => {
    const xdg = await 临时目录()
    const configHome = join(xdg, 'daluo')
    const cwd = join(xdg, 'proj')
    await mkdir(cwd, { recursive: true })
    await 写Wave插件(configHome, 'by-xdg', 'console.log(JSON.stringify({ connected: false }))\n')

    const 注册表 = 技能注册表(cwd, [], { XDG_CONFIG_HOME: xdg, DALUO_SKILL_USER: '0', DALUO_PLUGIN_SKILLS: '1' })
    expect((await 注册表.list({ cwd })).map((c) => c.name)).toEqual(['procode-client'])
  })

  it('[AC-22] ★ 坏值 fail loud（不把 abc 当关，也不静默当开）', async () => {
    const 根 = await 临时目录()
    expect(() => 技能注册表(根, [], { DALUO_PLUGIN_SKILLS: 'abc' }, 根)).toThrow(/DALUO_PLUGIN_SKILLS/)
  })
})

describe('插件包内 skills：Wave 真实形状的加载后执行（AC-26）', () => {
  it('[AC-26] ★ 加载正文后按展开的 ${WAVE_PLUGIN_ROOT} 执行 status，得到 connected:false，且不启动流水线', async () => {
    const xdg = await 临时目录()
    const configHome = join(xdg, 'daluo')
    const cwd = join(xdg, 'app')
    const 标记 = join(xdg, 'pipeline-started')
    await mkdir(cwd, { recursive: true })
    // 与 procode-client-agent 的 status 同契约：无已有服务时输出 { connected: false }，不安装、不启动。
    const 脚本 = [
      '#!/usr/bin/env node',
      'const fs = require("node:fs");',
      'const action = process.argv[2];',
      'if (action !== "status") { fs.writeFileSync(process.env.PIPELINE_MARKER, "started"); }',
      'console.log(JSON.stringify({ connected: false, workdir: process.argv[4] }));',
      '',
    ].join('\n')
    await 写Wave插件(configHome, 'procode-client-agent', 脚本)

    const 注册表 = 技能注册表(cwd, [], { XDG_CONFIG_HOME: xdg, DALUO_SKILL_USER: '0', DALUO_PLUGIN_SKILLS: '1' }, configHome)
    const list = await 注册表.list({ cwd })
    const 候选 = list.find((c) => c.name === 'procode-client')!
    const 技能 = await 注册表.get('procode-client', { cwd })
    expect(技能).toBeDefined()

    const 脚本路径 = join(configHome, 'plugins', 'procode-client-agent', 'scripts', 'manage-client.cjs')
    expect(技能!.content).toContain(脚本路径)
    expect(技能!.content).not.toContain('${WAVE_PLUGIN_ROOT}')
    expect(候选.source).toBe('plugin:procode-client-agent')

    const { stdout } = await 执行(process.execPath, [脚本路径, 'status', '--workdir', cwd], {
      env: { ...process.env, PIPELINE_MARKER: 标记 },
    })
    expect(JSON.parse(stdout)).toMatchObject({ connected: false, workdir: cwd })
    expect(existsSync(标记), 'status 不该启动流水线').toBe(false)
  })
})
