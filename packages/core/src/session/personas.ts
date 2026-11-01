/**
 * 人格预设的**目录与文件层**（spec/system-prompt.md 决策 9）：CLI（`--persona` / `daluo persona`）
 * 与 Web 设置（`GET/POST /settings`）共用同一套入口——
 *   - 用户级：`<configHome>/personas/*.md`（跨项目可用；远程安装缺省装这里）
 *   - 项目级：`<cwd>/.daluo/personas/*.md`（跟仓库走、团队共享；`install --project` 装这里）
 * 同名时用户级胜出（与设置「用户级覆盖项目级」的既有优先级一致）。
 *
 * **为什么在 core 而不是 cli**：Web 设置面板要列预设、要校验「写进设置的文件确实是有效人格」，
 * server 不能依赖 cli（层序）；而这份逻辑只碰文件系统、不碰 CLI 的退出码/终端语义。
 * 错误类型是本模块的 `PersonaError`——CLI 在入口处翻译成 `CliUsageError`（exit 42），
 * server 翻译成 400。**不静默降级**：空人格比报错更难查。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { userConfigDir } from './user-config.ts'

/** 人格文件不可用（不存在 / 为空 / 不是文件）。调用方负责翻译成自己的错误码。 */
export class PersonaError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PersonaError'
  }
}

/**
 * 人格文件字节上限（256KB，与 CLI 远程安装同源）：人格文本**整份进 system 首段**，
 * 不设上限等于把任意大文件塞进每个请求。Web 新建（`POST /personas`）与 CLI 下载共用这一个数。
 */
export const MAX_PERSONA_BYTES = 256 * 1024

/** 用户级人格目录（跨项目可用）：`<configHome>/personas`。 */
export function userPersonaDir(configHome?: string): string {
  return join(configHome ?? userConfigDir(), 'personas')
}

/** 项目级人格目录（跟仓库走、团队共享）：`<cwd>/.daluo/personas`。 */
export function projectPersonaDir(cwd: string): string {
  return join(cwd, '.daluo', 'personas')
}

/** 一个人格预设（`list` / `use` / `show` / Web 设置共用）。 */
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

/**
 * 读一份人格文本（整份身份）。三种失败都抛 `PersonaError`：
 * 文件不存在、文件为空、路径不是文件——不静默退回缺省编程 agent 人格。
 */
export function readPersonaText(file: string, cwd: string): string {
  const path = isAbsolute(file) ? file : resolve(cwd, file)
  if (!existsSync(path)) throw new PersonaError(`人格文件不存在：${path}`)
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(path)
  } catch {
    throw new PersonaError(`人格文件读不动：${path}`)
  }
  if (!stat.isFile()) throw new PersonaError(`人格路径不是文件：${path}`)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new PersonaError(`人格文件读不动：${path}`)
  }
  const trimmed = text.trim()
  if (trimmed === '') throw new PersonaError(`人格文件为空：${path}（空人格会让模型失去身份，拒绝静默降级）`)
  return trimmed
}

/** 已解析的人格：文件、记忆归属 id（basename 去 `.md`）、整份身份文本。 */
export interface ResolvedPersona {
  file: string
  id: string
  text: string
}

/**
 * 解析一份人格文件——`basename` 去 `.md` 就是**记忆归属 id**（`spec/a4-memory.md` 人格记忆隔离），
 * 与身份文本同源、不会各算一份。`undefined` ⇒ undefined（不传人格 = 缺省编程 agent 身份，零回归）。
 */
export function resolvePersona(file: string | undefined, cwd: string): ResolvedPersona | undefined {
  if (file === undefined) return undefined
  return { file, id: basename(file).replace(/\.md$/i, ''), text: readPersonaText(file, cwd) }
}
