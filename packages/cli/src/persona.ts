/**
 * 人格入口（`--persona <file>`，spec/system-prompt.md 人格节）：chat / run 两入口共用。
 *
 * 读一次整份身份文本，作为 `coreSystem` 交给 runner（system 首段替换缺省「你是编程 agent」）。
 * **三种情况都 fail loud**、不静默退回缺省身份：缺值（`--persona` 后没跟值，调用方用
 * `missingValueError` 报）、文件不存在、文件为空。
 * 「空人格」尤其不能放过：模型会收到一份没有身份的 system 首段，行为不可预期——
 * 悄悄退回编程 agent 人格比报错更难查。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import {
  globalSettingsFile,
  loadSettingsSync,
  saveSettings,
  setSetting,
  SETTING_AGENT_PERSONA_FILE,
  stringSetting,
  userConfigDir,
} from '@daluo/core/internal'
import { EXIT } from './exit-codes.ts'
import { CliUsageError } from './errors.ts'

/** 已解析的人格：文件、记忆归属 id（basename 去 `.md`）、整份身份文本。 */
export interface ResolvedPersona {
  file: string
  id: string
  text: string
}

export function readPersona(file: string, cwd: string): string {
  const path = isAbsolute(file) ? file : resolve(cwd, file)
  if (!existsSync(path)) throw new CliUsageError(`--persona 文件不存在：${path}`)
  const text = readFileSync(path, 'utf8').trim()
  if (text === '') throw new CliUsageError(`--persona 文件为空：${path}（空人格会让模型失去身份，拒绝静默降级）`)
  return text
}

/**
 * 解析一份人格文件（`--persona <file>` 或设置 `agent.personaFile` 的默认）——`basename` 去 `.md`
 * 就是**记忆归属 id**（`spec/a4-memory.md` 人格记忆隔离），与身份文本同源、不会各算一份。
 *
 * `file === undefined` ⇒ undefined（不传人格 = 缺省编程 agent 身份，零回归）。
 * 三种失败（缺值由调用方报、文件不存在/为空）仍由 `readPersona` fail loud。
 */
export function resolvePersona(file: string | undefined, cwd: string): ResolvedPersona | undefined {
  if (file === undefined) return undefined
  return { file, id: basename(file).replace(/\.md$/i, ''), text: readPersona(file, cwd) }
}

// ---------------------------------------------------------------------------
// `daluo persona`：人格预设管理（list / install / remove / use / clear / show）
//
// 为什么要有这组命令：`--persona <file>` 要求用户自己记住路径，每开一个新会话都要重敲一遍；
// 设置 `agent.personaFile` 解决了「默认」，但没有任何入口能让用户**看见装了哪些人格、切到哪个**。
// 这组命令把「人格」从「一个文件路径」变成可枚举、可安装、可切换的对象——目录约定：
//   - 用户级：`<configHome>/personas/*.md`（跨项目可用；`install` 缺省装这里）
//   - 项目级：`<cwd>/.daluo/personas/*.md`（跟仓库走、团队共享；`install --project` 装这里）
// 同名时用户级胜出（与设置「用户级覆盖项目级」的既有优先级一致）。
//
// 不联网：install 只收本地文件。远程人格分发（URL / 人格市场）需要先定「来源信任、校验、
// 未安装时的降级」——那是另一条线，等真实分发诉求再开，不在此铺空壳。
// ---------------------------------------------------------------------------

/** 用户级人格目录（跨项目可用）：`<configHome>/personas`。 */
export function userPersonaDir(configHome?: string): string {
  return join(configHome ?? userConfigDir(), 'personas')
}

/** 项目级人格目录（跟仓库走、团队共享）：`<cwd>/.daluo/personas`。 */
export function projectPersonaDir(cwd: string): string {
  return join(cwd, '.daluo', 'personas')
}

/** 一个人格预设（`list` / `use` / `show` 共用）。 */
export interface PersonaEntry {
  id: string
  file: string
  scope: 'user' | 'project'
}

/** 扫两个目录（用户级在前；同名用户级胜出）。坏文件/目录读不动就跳过——列清单不该因一个坏项整体失败。 */
export function listPersonaFiles(cwd: string, configHome?: string): PersonaEntry[] {
  const 结果: PersonaEntry[] = []
  const 扫 = (dir: string, scope: 'user' | 'project'): void => {
    if (!existsSync(dir)) return
    let 文件名们: string[]
    try {
      文件名们 = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const 名 of 文件名们) {
      if (!名.toLowerCase().endsWith('.md')) continue
      const file = join(dir, 名)
      try {
        if (!statSync(file).isFile()) continue
      } catch {
        continue
      }
      结果.push({ id: 名.replace(/\.md$/i, ''), file, scope })
    }
  }
  扫(userPersonaDir(configHome), 'user')
  扫(projectPersonaDir(cwd), 'project')
  const 见过 = new Set<string>()
  return 结果.filter((e) => {
    if (见过.has(e.id)) return false
    见过.add(e.id)
    return true
  })
}

/** 人格文件首段非标题行（≤40 字）——`list` 的一行说明，读不懂就空着，不猜。 */
function 简述(text: string): string {
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (t === '' || t.startsWith('#')) continue
    return t.length > 40 ? `${t.slice(0, 40)}…` : t
  }
  return ''
}

/** 设置里的默认人格文件（相对路径按 cwd 解析）；没设 = undefined。 */
function 默认人格(io: PersonaCommandIO): string | undefined {
  return stringSetting(loadSettingsSync(globalSettingsFile(io.configHome, { create: false })), SETTING_AGENT_PERSONA_FILE)
}

export interface PersonaCommandIO {
  cwd: string
  out: (line: string) => void
  err: (line: string) => void
  /** 测试注入用；缺省 `userConfigDir()`（`<XDG_CONFIG_HOME|~/.config>/daluo`）。 */
  configHome?: string
}

/**
 * `daluo persona <list|install|remove|use|clear|show>`。返回退出码（0 成功 / 42 输入错误），
 * 与 `gc`/`log`/`doctor` 同一档；错误走 **stderr**（stdout 只承载人读结果）。
 */
export async function runPersonaCommand(args: readonly string[], io: PersonaCommandIO): Promise<number> {
  const 动作 = args[0] ?? 'list'
  const 位置 = args.slice(1).filter((a) => !a.startsWith('--'))
  const 选项 = new Set(args.slice(1).filter((a) => a.startsWith('--')))
  const 错 = (msg: string): number => {
    io.err(`daluo persona: ${msg}`)
    return EXIT.input
  }
  const 用法 = '用法：daluo persona [list | install <文件> [--project] [--force] | remove <id> [--project] | use <id> | clear | show <id>]'

  if (动作 === 'list') {
    const 条目 = listPersonaFiles(io.cwd, io.configHome)
    const 默认 = 默认人格(io)
    if (条目.length === 0) {
      io.out('还没有人格预设。安装一份：daluo persona install <文件.md>（personas/ 下有模板）')
      return 0
    }
    io.out('人格预设（daluo persona use <id> 设为默认；--persona <文件> 按次覆盖）：')
    for (const e of 条目) {
      let 描述 = ''
      try {
        描述 = 简述(readFileSync(e.file, 'utf8'))
      } catch {
        描述 = ''
      }
      io.out(`  - ${e.id}（${e.scope === 'user' ? '用户级' : '项目级'}）${描述 === '' ? '' : `  ${描述}`}`)
    }
    if (默认 === undefined) {
      io.out('当前默认：（未设置，缺省编程 agent）')
    } else {
      const 解析 = resolve(io.cwd, 默认)
      const 命中 = 条目.find((e) => resolve(io.cwd, e.file) === 解析)
      io.out(`当前默认：${命中 === undefined ? '（设置指向的文件不在预设目录内）' : 命中.id}（${解析}）`)
    }
    return 0
  }

  if (动作 === 'install') {
    const 源 = 位置[0]
    if (源 === undefined) return 错(`install 缺文件参数。${用法}`)
    let text: string
    try {
      text = readPersona(源, io.cwd)
    } catch (error) {
      return 错(error instanceof Error ? error.message : String(error))
    }
    const id = basename(源).replace(/\.md$/i, '')
    const dir = 选项.has('--project') ? projectPersonaDir(io.cwd) : userPersonaDir(io.configHome)
    const 目标 = join(dir, `${id}.md`)
    if (existsSync(目标)) {
      let 现有 = ''
      try {
        现有 = readFileSync(目标, 'utf8').trim()
      } catch {
        现有 = ''
      }
      if (现有 !== text) {
        if (!选项.has('--force')) return 错(`人格 ${id} 已存在且内容不同：${目标}（--force 覆盖）`)
      } else {
        io.out(`人格 ${id} 已存在且内容一致：${目标}`)
        return 0
      }
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(目标, `${text}\n`, 'utf8')
    io.out(`已安装人格 ${id}（${选项.has('--project') ? '项目级' : '用户级'}）→ ${目标}`)
    return 0
  }

  if (动作 === 'remove') {
    const id = 位置[0]
    if (id === undefined) return 错(`remove 缺 id。${用法}`)
    const dir = 选项.has('--project') ? projectPersonaDir(io.cwd) : userPersonaDir(io.configHome)
    const 目标 = join(dir, `${id}.md`)
    if (!existsSync(目标)) return 错(`人格 ${id} 不存在：${目标}（daluo persona list 看现有）`)
    unlinkSync(目标)
    const 默认 = 默认人格(io)
    const 提醒 =
      默认 !== undefined && resolve(io.cwd, 默认) === resolve(目标)
        ? '\n注意：默认人格仍指向它；下次运行会因文件不存在报错（可先 `daluo persona clear`）。'
        : ''
    io.out(`已移除人格 ${id}：${目标}${提醒}`)
    return 0
  }

  if (动作 === 'use' || 动作 === 'show') {
    const id = 位置[0]
    if (id === undefined) return 错(`${动作} 缺 id。${用法}`)
    const 条目 = listPersonaFiles(io.cwd, io.configHome).find((e) => e.id === id)
    if (条目 === undefined) return 错(`没有找到人格 ${id}（daluo persona list 看现有）`)
    try {
      readPersona(条目.file, io.cwd) // 空/坏文件在「设为默认」时就 fail loud，而不是等下次会话
    } catch (error) {
      return 错(error instanceof Error ? error.message : String(error))
    }
    if (动作 === 'show') {
      io.out(readFileSync(条目.file, 'utf8').trim())
      return 0
    }
    const settingsFile = globalSettingsFile(io.configHome, { create: true })
    await saveSettings(settingsFile, setSetting(loadSettingsSync(settingsFile), SETTING_AGENT_PERSONA_FILE, 条目.file))
    io.out(`默认人格 = ${id}（${条目.file}）；--persona 仍可按次覆盖`)
    return 0
  }

  if (动作 === 'clear') {
    const settingsFile = globalSettingsFile(io.configHome, { create: true })
    const 设置 = loadSettingsSync(settingsFile)
    if (stringSetting(设置, SETTING_AGENT_PERSONA_FILE) === undefined) {
      io.out('默认人格本来就没设置（缺省编程 agent）')
      return 0
    }
    await saveSettings(settingsFile, setSetting(设置, SETTING_AGENT_PERSONA_FILE, undefined))
    io.out('已清除默认人格（回到缺省编程 agent）')
    return 0
  }

  return 错(`未知动作 ${动作}。${用法}`)
}
