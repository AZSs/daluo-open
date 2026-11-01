/**
 * 人格入口（`--persona <file>`，spec/system-prompt.md 人格节）：chat / run 两入口共用。
 *
 * 读一次整份身份文本，作为 `coreSystem` 交给 runner（system 首段替换缺省「你是编程 agent」）。
 * **三种情况都 fail loud**、不静默退回缺省身份：缺值（`--persona` 后没跟值，调用方用
 * `missingValueError` 报）、文件不存在、文件为空。
 * 「空人格」尤其不能放过：模型会收到一份没有身份的 system 首段，行为不可预期——
 * 悄悄退回编程 agent 人格比报错更难查。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import {
  PersonaError,
  globalSettingsFile,
  listPersonaFiles,
  loadSettingsSync,
  projectPersonaDir,
  readPersonaText,
  resolvePersona as coreResolvePersona,
  saveSettings,
  setSetting,
  SETTING_AGENT_PERSONA_FILE,
  stringSetting,
  userPersonaDir,
  type PersonaEntry,
  type ResolvedPersona,
} from '@daluo/core/internal'
import { EXIT } from './exit-codes.ts'
import { CliUsageError } from './errors.ts'

// 目录/文件层在 core（`session/personas.ts`）：Web 设置面板与 CLI 共用同一套扫描与校验。
export { listPersonaFiles, projectPersonaDir, userPersonaDir }
export type { PersonaEntry, ResolvedPersona }

/**
 * CLI 侧包装：core 的 `PersonaError` → `CliUsageError`（exit 42 的既有语义）。
 * 真正「认不认这份人格」的校验只有 core 一份，这里只翻译错误类型。
 */
export function readPersona(file: string, cwd: string): string {
  try {
    return readPersonaText(file, cwd)
  } catch (error) {
    if (error instanceof PersonaError) throw new CliUsageError(error.message)
    throw error
  }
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
  try {
    return coreResolvePersona(file, cwd)
  } catch (error) {
    if (error instanceof PersonaError) throw new CliUsageError(error.message)
    throw error
  }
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
// 不联网的默认路径：install 收本地文件。远程人格分发（https URL）见下方 `installFromUrl`——
// 边界是「来源信任、大小上限、来源记录可审计」：装一份人格 = 让外部文本进 system 首段，
// 所以必须能回答「这份人格从哪来」（`<id>.source.json`），并且可被 `persona update` 重装。
// ---------------------------------------------------------------------------

/** 远程人格大小上限：256KB。人格文本会整份进 system 首段，不该有「几兆的人格」。 */
const MAX_PERSONA_BYTES = 256 * 1024

/** 远程安装的来源记录（`<dir>/<id>.source.json`）：可审计、可 `update`。 */
export interface PersonaSource {
  url: string
  sha256: string
  installedAt: string
}

/** 来源记录文件路径：`<dir>/<id>.source.json`（与 `<id>.md` 同目录，`list` 只扫 `.md` 不会误读）。 */
function sourceFileOf(dir: string, id: string): string {
  return join(dir, `${id}.source.json`)
}

/** 读来源记录；没有/坏 JSON 都返回 undefined（不猜）。 */
export function readPersonaSource(dir: string, id: string): PersonaSource | undefined {
  const file = sourceFileOf(dir, id)
  if (!existsSync(file)) return undefined
  try {
    const 原 = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersonaSource>
    if (typeof 原.url !== 'string' || typeof 原.sha256 !== 'string' || typeof 原.installedAt !== 'string') return undefined
    return { url: 原.url, sha256: 原.sha256, installedAt: 原.installedAt }
  } catch {
    return undefined
  }
}

/** 从 http(s) URL 下载一份人格：超时 15s、大小上限、非空校验，失败全部 fail loud。 */
async function installFromUrl(url: string): Promise<{ id: string; text: string }> {
  let 解析: URL
  try {
    解析 = new URL(url)
  } catch {
    throw new CliUsageError(`不是合法的 URL：${url}`)
  }
  if (解析.protocol !== 'http:' && 解析.protocol !== 'https:') {
    throw new CliUsageError(`人格分发只接受 http(s) URL：${url}`)
  }
  let 文本: string
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new CliUsageError(`下载失败：HTTP ${res.status} ${url}`)
    文本 = (await res.text()).trim()
  } catch (error) {
    if (error instanceof CliUsageError) throw error
    throw new CliUsageError(`下载失败：${url}（${error instanceof Error ? error.message : String(error)}）`)
  }
  if (文本 === '') throw new CliUsageError(`下载到的人格为空：${url}`)
  if (Buffer.byteLength(文本, 'utf8') > MAX_PERSONA_BYTES) {
    throw new CliUsageError(`人格超过 ${MAX_PERSONA_BYTES} 字节上限：${url}（人格文本会整份进 system 首段）`)
  }
  const 末段 = decodeURIComponent(解析.pathname.split('/').filter((s) => s !== '').pop() ?? '')
  const id = 末段.replace(/\.md$/i, '') === '' ? 'persona' : 末段.replace(/\.md$/i, '')
  return { id, text: 文本 }
}

/** sha256（记录用；`update` 可据此判断远端是否变了）。 */
function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 写来源记录（远程安装 / update 共用）。 */
function 记录来源(dir: string, id: string, url: string, text: string): void {
  writeFileSync(sourceFileOf(dir, id), `${JSON.stringify({ url, sha256: sha256Of(text), installedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
}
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
  const 用法 = '用法：daluo persona [list | install <文件|URL> [--project] [--force] | update <id> | remove <id> [--project] | use <id> | clear | show <id>]'

  if (动作 === 'list') {
    const 条目 = listPersonaFiles(io.cwd, io.configHome)
    const 默认 = 默认人格(io)
    if (条目.length === 0) {
      io.out('还没有人格预设。安装一份：daluo persona install <文件.md 或 https://…>（personas/ 下有模板）')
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
      const 远程 = readPersonaSource(e.scope === 'user' ? userPersonaDir(io.configHome) : projectPersonaDir(io.cwd), e.id) !== undefined
      io.out(`  - ${e.id}（${e.scope === 'user' ? '用户级' : '项目级'}${远程 ? ' · 远程' : ''}）${描述 === '' ? '' : `  ${描述}`}`)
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
    if (源 === undefined) return 错(`install 缺文件或 URL 参数。${用法}`)
    const 远程 = /^https?:\/\//i.test(源)
    // 另一种「URL 形态」（ftp://、file://…）：交给 installFromUrl 报「只接受 http(s)」，
    // 而不是当成本地路径去拼 cwd —— 否则 Windows 上会得到「ftp:\example.com\a.md 不存在」这种误导。
    const 任意URL = /^[a-z][a-z0-9+.-]*:\/\//i.test(源)
    let text: string
    let id: string
    try {
      if (远程 || 任意URL) {
        const 结果 = await installFromUrl(源)
        text = 结果.text
        id = 结果.id
      } else {
        text = readPersona(源, io.cwd)
        id = basename(源).replace(/\.md$/i, '')
      }
    } catch (error) {
      return 错(error instanceof Error ? error.message : String(error))
    }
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
        if (远程) 记录来源(dir, id, 源, text)
        io.out(`人格 ${id} 已存在且内容一致：${目标}${远程 ? `（来源 ${源}）` : ''}`)
        return 0
      }
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(目标, `${text}\n`, 'utf8')
    if (远程) 记录来源(dir, id, 源, text)
    io.out(`已安装人格 ${id}（${选项.has('--project') ? '项目级' : '用户级'}${远程 ? `，来源 ${源}` : ''}）→ ${目标}`)
    return 0
  }

  if (动作 === 'update') {
    const id = 位置[0]
    if (id === undefined) return 错(`update 缺 id。${用法}`)
    const 条目 = listPersonaFiles(io.cwd, io.configHome).find((e) => e.id === id)
    if (条目 === undefined) return 错(`没有找到人格 ${id}（daluo persona list 看现有）`)
    const dir = 条目.scope === 'user' ? userPersonaDir(io.configHome) : projectPersonaDir(io.cwd)
    const 来源 = readPersonaSource(dir, id)
    if (来源 === undefined) return 错(`人格 ${id} 没有来源记录——只有从 URL 装的人格才能 update（本地文件请重新 install）`)
    let 结果: { id: string; text: string }
    try {
      结果 = await installFromUrl(来源.url)
    } catch (error) {
      return 错(error instanceof Error ? error.message : String(error))
    }
    const 目标 = join(dir, `${id}.md`)
    writeFileSync(目标, `${结果.text}\n`, 'utf8')
    记录来源(dir, id, 来源.url, 结果.text)
    io.out(`已更新人格 ${id}（${来源.sha256 === sha256Of(结果.text) ? '内容未变' : '内容已更新'}）← ${来源.url}`)
    return 0
  }

  if (动作 === 'remove') {
    const id = 位置[0]
    if (id === undefined) return 错(`remove 缺 id。${用法}`)
    const dir = 选项.has('--project') ? projectPersonaDir(io.cwd) : userPersonaDir(io.configHome)
    const 目标 = join(dir, `${id}.md`)
    if (!existsSync(目标)) return 错(`人格 ${id} 不存在：${目标}（daluo persona list 看现有）`)
    unlinkSync(目标)
    try {
      unlinkSync(sourceFileOf(dir, id)) // 远程来源记录随人格一起删；本地装的大多没有，属正常
    } catch {
      /* 没有来源记录是常态 */
    }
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
