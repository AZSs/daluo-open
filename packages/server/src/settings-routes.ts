/**
 * 设置与人格五条（拆 `server.ts`，第 10 刀）：`GET/POST /settings`、`POST /personas`
 * （以及它们共用的「已安装人格清单」）。
 *
 * **搬运动机**（这是 `scripts/source-budget.json` 里记了两轮的治本路径）：这两族只认「当前根 +
 * 配置目录 + 启动档位」三件事，与 `/chat`、SSE、工具装配都不相干。载体里只剩一行 spread。
 *
 * **三条纪律**（都是搬出前写在处理器里的，别在后续改动里松掉）：
 * 1. **写设置走白名单**（`'theme' in patch` 逐个认），不是「有什么写什么」；值一律过 `normalize*`，
 *    于是手改坏的值也能读回来。
 * 2. **人格 id 就是文件名**：`^[a-z0-9][a-z0-9._-]{0,40}$` 挡掉 `..` 与路径分隔符；限定小写顺带
 *    挡住 Windows 上 `Xiaoluo.md` / `xiaoluo.md` 的双份。
 * 3. **新建人格不覆盖已存在**：覆盖有另一条明确入口（`persona install --force`），静默覆盖会把用户
 *    没备份的旧人格冲掉。「立即设为默认」是同一操作的后半段，写文件成功后失败不回滚（文件有效）。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  clampFontSize,
  normalizeGoalMode,
  normalizeProcessDisplay,
  normalizeSendWhileBusy,
  normalizeTheme,
  normalizeUiScale,
} from '@daluo/core'
import {
  MAX_PERSONA_BYTES,
  PersonaError,
  SETTING_AGENT_PERSONA_FILE,
  SETTING_MODEL_DEFAULT,
  SETTING_UI_FONT_SIZE,
  SETTING_UI_GOAL_MODE,
  SETTING_UI_PROCESS_DISPLAY,
  SETTING_UI_SCALE,
  SETTING_UI_SEND_WHILE_BUSY,
  SETTING_UI_THEME,
  globalSettingsFile,
  listPersonaFiles,
  loadSettings,
  projectPersonaDir,
  readPersonaText,
  setSetting,
  updateSettings,
  stringSetting,
  userPersonaDir,
} from '@daluo/core/internal'

import { NOSNIFF, json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'

export interface SettingsRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）——人格清单的**项目级**目录挂在它下面。 */
  readonly root: () => string
  /** 用户级配置目录（设置文件与用户级人格目录都从它派生）。 */
  readonly configDir: () => string
  /** 启动环境那一档（缺省档：会话没有 policy/profile 事件时用它；`null` = 没给）。 */
  readonly profile: string | null
}

export function settingsRoutes(deps: SettingsRoutesDeps): RouteDef[] {
  const root = deps.root
  const { configDir } = deps
  return [
    {
      method: 'GET',
      path: '/settings',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const file = globalSettingsFile(configDir())
        const settings = await loadSettings(file)
        const personaFile = stringSetting(settings, SETTING_AGENT_PERSONA_FILE) ?? null
        return json(200, {
          file,
          // 启动环境那一档（**缺省档**：会话没有 policy/profile 事件时用它）。
          // 会话内可以切（POST /session-profile）——文案与判据在页面侧说清"缺省 vs 会话内"。
          profile: deps.profile ?? null,
          values: {
            theme: normalizeTheme(settings.values[SETTING_UI_THEME]),
            fontSize: clampFontSize(settings.values[SETTING_UI_FONT_SIZE]),
            scale: normalizeUiScale(settings.values[SETTING_UI_SCALE]),
            sendWhileBusy: normalizeSendWhileBusy(settings.values[SETTING_UI_SEND_WHILE_BUSY]),
            processDisplay: normalizeProcessDisplay(settings.values[SETTING_UI_PROCESS_DISPLAY]),
            goalMode: normalizeGoalMode(settings.values[SETTING_UI_GOAL_MODE]),
            modelDefault: stringSetting(settings, SETTING_MODEL_DEFAULT) ?? null,
            // 人格（spec/system-prompt.md 决策 9）：默认人格文件；null = 缺省编程 agent
            personaFile,
          },
          // 已安装的人格预设（用户级 + 项目级；同名用户级胜出）。`current` 按真实路径比对，
          // 不是按 id——同一个人格可能同时存在于两个目录，路径才是「哪一份」。
          personas: listPersonaFiles(root(), configDir()).map((e) => ({
            id: e.id,
            file: e.file,
            scope: e.scope,
            current: personaFile !== null && resolve(root(), personaFile) === resolve(e.file),
          })),
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/settings',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        const file = globalSettingsFile(configDir())
        // 人格校验不依赖旧快照，先做；坏值不持锁、不写盘。
        let 清空人格 = false
        let 人格文件: string | undefined
        if ('personaFile' in patch) {
          const 值 = patch.personaFile
          if (值 === null || 值 === '') {
            清空人格 = true
          } else if (typeof 值 === 'string') {
            try {
              readPersonaText(值, root())
            } catch (error) {
              if (error instanceof PersonaError) return json(400, { error: error.message, code: 'bad-request' })
              throw error
            }
            人格文件 = 值
          } else {
            return json(400, { error: 'personaFile 必须是人格文件路径或 null', code: 'bad-request' })
          }
        }
        // **所有 settings 写点统一走 updateSettings**：并发 patch 各改不同键时，后一个基于前一个的结果。
        const settings = await updateSettings(file, (当前) => {
          let 下一份 = 当前
          // 只认这几个键（**白名单**，不是「有什么写什么」）；值一律归一化，手改坏的值也能读回来
          if ('theme' in patch) 下一份 = setSetting(下一份, SETTING_UI_THEME, normalizeTheme(patch.theme))
          if ('fontSize' in patch) 下一份 = setSetting(下一份, SETTING_UI_FONT_SIZE, clampFontSize(patch.fontSize))
          if ('scale' in patch) 下一份 = setSetting(下一份, SETTING_UI_SCALE, normalizeUiScale(patch.scale))
          if ('sendWhileBusy' in patch) 下一份 = setSetting(下一份, SETTING_UI_SEND_WHILE_BUSY, normalizeSendWhileBusy(patch.sendWhileBusy))
          if ('processDisplay' in patch) 下一份 = setSetting(下一份, SETTING_UI_PROCESS_DISPLAY, normalizeProcessDisplay(patch.processDisplay))
          if ('goalMode' in patch) 下一份 = setSetting(下一份, SETTING_UI_GOAL_MODE, normalizeGoalMode(patch.goalMode))
          if (清空人格) 下一份 = setSetting(下一份, SETTING_AGENT_PERSONA_FILE, undefined)
          else if (人格文件 !== undefined) 下一份 = setSetting(下一份, SETTING_AGENT_PERSONA_FILE, 人格文件)
          return 下一份
        })
        const personaFile = stringSetting(settings, SETTING_AGENT_PERSONA_FILE) ?? null
        return json(200, {
          file,
          values: {
            theme: normalizeTheme(settings.values[SETTING_UI_THEME]),
            fontSize: clampFontSize(settings.values[SETTING_UI_FONT_SIZE]),
            scale: normalizeUiScale(settings.values[SETTING_UI_SCALE]),
            sendWhileBusy: normalizeSendWhileBusy(settings.values[SETTING_UI_SEND_WHILE_BUSY]),
            processDisplay: normalizeProcessDisplay(settings.values[SETTING_UI_PROCESS_DISPLAY]),
            goalMode: normalizeGoalMode(settings.values[SETTING_UI_GOAL_MODE]),
            modelDefault: stringSetting(settings, SETTING_MODEL_DEFAULT) ?? null,
            personaFile,
          },
          personas: listPersonaFiles(root(), configDir()).map((e) => ({
            id: e.id,
            file: e.file,
            scope: e.scope,
            current: personaFile !== null && resolve(root(), personaFile) === resolve(e.file),
          })),
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/personas',
      // 新建人格预设（spec/system-prompt.md 决策 9，Web 设置「新建人格」）：**写文件**，不是改设置。
      // 落点是 `<配置目录>/personas/<id>.md` 或 `<项目>/.daluo/personas/<id>.md`——与 CLI
      // `daluo persona install` 是同一批文件，两条入口不许各存一份。设默认仍走 `POST /settings { personaFile }`。
      auth: 'any',
      run: async (request, ctx) => {
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        // **id 就是文件名**：只允许小写字母/数字/点/横线/下划线，且必须以字母或数字开头——
        // 挡掉 `..` 与路径分隔符；限定小写还顺带挡住 Windows 上 `Xiaoluo.md` / `xiaoluo.md` 的双份。
        const id = typeof patch.id === 'string' ? patch.id.trim() : ''
        if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(id)) {
          return json(400, { error: '人格 id 只能用小写字母、数字、点、横线、下划线（开头须是字母或数字，≤41 字符）', code: 'bad-request' })
        }
        const content = typeof patch.content === 'string' ? patch.content : ''
        if (content.trim() === '') return json(400, { error: '人格正文不能为空（空人格会让模型失去身份）', code: 'bad-request' })
        if (Buffer.byteLength(content, 'utf8') > MAX_PERSONA_BYTES) return json(400, { error: '人格正文超过 256KB 上限（人格文本会整份进 system 首段）', code: 'bad-request' })
        const scope = patch.scope === 'project' ? 'project' : 'user'
        const dir = scope === 'project' ? projectPersonaDir(root()) : userPersonaDir(configDir())
        const file = join(dir, `${id}.md`)
        // **已存在不覆盖**：页面「新建」是造一个新的。覆盖有另一条明确入口（`persona install --force` /
        // `update`）——静默覆盖会把用户没备份的旧人格冲掉。
        if (existsSync(file)) return json(400, { error: `人格 ${id} 已存在：${file}（换个名字，或先删掉它再建）`, code: 'bad-request' })
        try {
          mkdirSync(dir, { recursive: true })
          writeFileSync(file, content, 'utf8')
        } catch (error) {
          return json(500, { error: `写人格文件失败：${error instanceof Error ? error.message : String(error)}` })
        }
        // 「立即设为默认」是**同一个操作的后半段**：写好文件再写设置；设置写失败时文件已经在了，
        // 如实报错（不回滚——文件本身是有效的，用户可以在列表里手动设默认）。
        if (patch.setDefault === true) {
          const 设置文件 = globalSettingsFile(configDir())
          await updateSettings(设置文件, (设置) => setSetting(设置, SETTING_AGENT_PERSONA_FILE, file))
        }
        return json(200, { id, file, scope })
      },
    },
  ]
}
