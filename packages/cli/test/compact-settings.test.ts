/**
 * 压缩预算的**设置来源**（`P1-29` 收官，2026-10-23）：`tui` / `serve` / `mcp` 三个入口同一份合并读。
 *
 * **缺陷对象**：TUI 早吃设置，而 `serve`（`serveCompactBudget`）与 `mcp`（`runAgentCompactBudget`）
 * 两个装配体一直只吃 env ⇒ 用户在 `settings.json` 里设了 `compaction.*`，跑这两个入口时**静默无效**。
 * 所以判据不能只看「函数里有没有第三个参数」，要**从设置文件出发**、看算出来的预算里那个数变了没有，
 * 并且要钉住优先级（设置 > env）与项目级白名单（`compaction.*` 允许、`permission.*` 不许）。
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SESSION_KEEP_MESSAGES_ENV, SETTING_COMPACTION_KEEP_MESSAGES, SETTING_COMPACTION_KEEP_TOKENS, SETTING_PERMISSION_READ_ONLY_PROGRAMS } from '@daluo/core/internal'
import { loadSettingsSync, saveSettings, setSetting } from '@daluo/core/internal'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { 压缩设置读数 } from '../src/compact-settings.ts'
import { runAgentCompactBudget } from '../src/mcp-agent.ts'
import { serveCompactBudget } from '../src/serve.ts'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-compact-settings-'))
  dirs.push(dir)
  return dir
}
beforeEach(() => { dirs.length = 0 })
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 走**正规写盘路径**（`saveSettings`）——裸 `writeFile` 一份 JSON 会被加载器按 schema 过滤，判据会假红。 */
async function 写用户级(首页: string, 键值: Record<string, unknown>): Promise<string> {
  const f = join(首页, 'settings.json')
  let 设置 = loadSettingsSync(f)
  for (const [键, 值] of Object.entries(键值)) 设置 = setSetting(设置, 键, 值)
  await saveSettings(f, 设置)
  return f
}

/** 项目级 `<cwd>/.daluo/settings.json`（同样走正规写盘路径）。 */
async function 写项目级(cwd: string, 键值: Record<string, unknown>): Promise<string> {
  const 目录 = join(cwd, '.daluo')
  await mkdir(目录, { recursive: true })
  const f = join(目录, 'settings.json')
  let 设置 = loadSettingsSync(f)
  for (const [键, 值] of Object.entries(键值)) 设置 = setSetting(设置, 键, 值)
  await saveSettings(f, 设置)
  return f
}

const CRED = {
  DALUO_LLM_BASE_URL: 'https://x/v1',
  DALUO_LLM_API_KEY: 'k',
  DALUO_LLM_MODEL: 'm',
}

describe('压缩设置的读法（compact-settings）', () => {
  it('只给用户级文件 ⇒ 读到用户级的值；文件不存在 ⇒ 空（不是抛）', async () => {
    const 家 = await tempDir()
    const f = await 写用户级(家, { [SETTING_COMPACTION_KEEP_MESSAGES]: 17 })
    expect(压缩设置读数({ settingsFile: f }).values[SETTING_COMPACTION_KEEP_MESSAGES]).toBe(17)
    expect(压缩设置读数({ settingsFile: f }).被忽略).toEqual([])

    const 空 = join(await tempDir(), 'nope.json')
    expect(压缩设置读数({ settingsFile: 空 })).toEqual({ values: {}, 被忽略: [] })
  })

  it('给 cwd ⇒ 合并项目级；白名单外的键进「被忽略」而不是生效', async () => {
    const 家 = await tempDir()
    const f = await 写用户级(家, { [SETTING_COMPACTION_KEEP_MESSAGES]: 17 })
    const cwd = await tempDir()
    await 写项目级(cwd, { [SETTING_COMPACTION_KEEP_TOKENS]: 9_000, [SETTING_PERMISSION_READ_ONLY_PROGRAMS]: ['jq'] })

    const 读数 = 压缩设置读数({ settingsFile: f, cwd })
    expect(读数.values[SETTING_COMPACTION_KEEP_MESSAGES], '用户级那份还在').toBe(17)
    expect(读数.values[SETTING_COMPACTION_KEEP_TOKENS], '项目级白名单键生效').toBe(9_000)
    expect(读数.values[SETTING_PERMISSION_READ_ONLY_PROGRAMS], '安全面不许被项目级改').toBeUndefined()
    expect(读数.被忽略, '被忽略的键要能报出来（调用方据此出声）').toEqual([SETTING_PERMISSION_READ_ONLY_PROGRAMS])
  })
})

describe('serve 入口认设置（P1-29：此前只吃 env ⇒ 设置静默无效）', () => {
  it('★ 设置里的 keepMessages 生效，且**压过 env**（设置 > env）', async () => {
    const 家 = await tempDir()
    const f = await 写用户级(家, { [SETTING_COMPACTION_KEEP_MESSAGES]: 17 })
    const env = { ...CRED, [SESSION_KEEP_MESSAGES_ENV]: '25' }

    // 对照：不给设置文件 ⇒ env 生效（旧行为）
    expect(serveCompactBudget(env, { settingsFile: join(家, 'none.json') }).keepMessages).toBe(25)
    // ★ 给了设置 ⇒ 设置赢
    expect(serveCompactBudget(env, { settingsFile: f }).keepMessages, '设置 > env').toBe(17)
  })

  it('项目级 compaction.* 在 serve 入口也生效（给了 cwd 才合并）', async () => {
    const 家 = await tempDir()
    const f = await 写用户级(家, { [SETTING_COMPACTION_KEEP_MESSAGES]: 17 })
    const cwd = await tempDir()
    await 写项目级(cwd, { [SETTING_COMPACTION_KEEP_TOKENS]: 9_000 })

    expect(serveCompactBudget(CRED, { settingsFile: f, cwd }).keepTokens).toBe(9_000)
    // 对照：不给 cwd ⇒ 只认用户级（项目级文件里的值够不着）
    expect(serveCompactBudget(CRED, { settingsFile: f }).keepTokens).toBe(20_000)
  })

  it('阴性：没有设置文件时与「只吃 env」逐字一致（返回面全字段，防顺手改默认）', async () => {
    const f = join(await tempDir(), 'none.json')
    expect(serveCompactBudget({ ...CRED, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000' }, { settingsFile: f }))
      .toEqual({
        contextWindowTokens: 1_000_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
        keepMessages: 40, keepTokens: 20_000, enableLlmSummary: false,
      })
  })
})

describe('mcp 入口认设置（run_agent 的压缩预算）', () => {
  it('★ 项目级 compaction.keepMessages 在 mcp 入口生效（与 TUI/serve 同一份合并读）', async () => {
    const 家 = await tempDir()
    const f = await 写用户级(家, {})
    const cwd = await tempDir()
    await 写项目级(cwd, { [SETTING_COMPACTION_KEEP_MESSAGES]: 12 })

    expect(runAgentCompactBudget(CRED, { settingsFile: f, cwd }).keepMessages).toBe(12)
    expect(runAgentCompactBudget(CRED, { settingsFile: f }).keepMessages, '不给 cwd ⇒ 项目级够不着').toBe(40)
  })

  it('非法值 fail loud 且点出是设置那边写的（不静默取默认）', async () => {
    const 家 = await tempDir()
    const f = await 写用户级(家, { [SETTING_COMPACTION_KEEP_MESSAGES]: 1 })
    expect(() => runAgentCompactBudget(CRED, { settingsFile: f })).toThrow(new RegExp(SETTING_COMPACTION_KEEP_MESSAGES.replace('.', '\\.')))
  })
})
