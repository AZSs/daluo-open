/**
 * 模型与提供方设置页的服务端面（spec/web-ui.md 决策 64、spec/session-model.md；拆分第 3 刀）。
 *
 * 四条路由：
 * - `GET /models` —— 按提供方分组的模型目录（每组各自探、失败互相隔离）+ 当前值/默认值平表；
 * - `POST /session-model` —— 切会话模型（可顺带换提供方）；真相落会话日志，设置只存「新会话起点」；
 * - `ANY /provider` —— 提供方清单与增删改（密钥**只写不读**，回尾四位）；
 * - `ANY /provider/test` —— 接入前探测（spec/provider-probe.md，`G7-10`）。
 *
 * **搬运动机**（拆 `server.ts`）：这四条只依赖「配置目录 + 这条连接 + 会话生效模型」，
 * 不碰 `channels`/`runs`/`buildTools` 那一大坨载体状态，是第 3 刀最省的切法。搬的是声明，不是生命周期：
 * `llmRef` 热替换、`applyActive` 换连接、目录重探仍在载体里，模块只调用。
 *
 * **已知重复（记为下一刀）**：`/provider` 与 `/provider/test` 各有一份**逐字近似**的 run
 * （`masked()` 抄了两份；`/provider` 那份里的 test 分支是**旧实现**——只 `listModels`、不探补全）。
 * 按「纯搬运不改语义」原则这一刀两份都原样搬，合并留到单独一刀：那时用
 * `matchPath('/provider', '/provider/test') === null` 这条纯函数判据先证明旧分支**不可达**，再删。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { type LlmClient } from '@daluo/core'
import {
  SETTING_MODEL_DEFAULT,
  SETTING_MODELS_KNOWN,
  activeProvider,
  configFilePath,
  globalSettingsFile,
  loadSettings,
  loadUserConfig,
  normalizeProviderModels,
  probeProvider,
  providerNameOf,
  saveSettings,
  saveUserConfig,
  setSetting,
  stringListSetting,
  stringSetting,
  visionForModel,
  type UserConfig,
} from '@daluo/core/internal'

import { classifiedErrorResponse } from './error-classify.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { withSessionLog } from './session-log.ts'

/** 分组目录里的一组（`modelCatalog` 的产物元素；`/models` 原样转给页面）。 */
export interface ProviderCatalogGroup {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  readonly active: boolean
  readonly models: { name: string; contextWindowTokens: string }[]
  readonly declaredCount: number
  readonly probedCount: number
  readonly failure?: string
}

export interface ProviderRoutesDeps {
  /** 会话文件名 → 绝对路径（载体给；与 `/search`、目标写入口同一道路径门）。 */
  readonly resolveSession: (name: string) => string
  /** 用户级配置目录（`opts.configHome ?? userConfigDir(process.env)`）。 */
  readonly configDir: () => string
  /** 工程根：`/provider` 用它报「有没有 `.env`」。 */
  readonly projectRoot: () => string
  /**
   * **配置面 env**（宿主合成的那份；缺省 `process.env`）。
   *
   * `/provider` 的 `envOverride` 是「**跑着的这一份**里哪些键来自环境」——判断必须用同一个来源，
   * 否则页面会说谎：serve 部署下凭证来自 `.env`（经 merged 生效），而 `process.env.DALUO_LLM_API_KEY`
   * 是空的 ⇒ 页面报「环境变量覆盖：无」，用户据此以为改 UI 能生效，下一轮读的还是 `.env` 那份。
   * 页面上还有 `projectDotenv`（`.env` 在不在）——两处说的必须是同一件事。
   */
  readonly env: Record<string, string | undefined>
  /**
   * 进程里这条连接——探目录、探连通都从它 `withConfig` 派生（复用 fetch/超时/重试，不新开网络面）。
   *
   * **必须是 getter**：`applyActive` 会把它整条**换掉**（`llmRef = llmRef.withConfig(...)`）。
   * 装配时按值传进来就是个快照——之后页面切了提供方，这里还在用旧连接（第一版就这么错的，
   * `model-catalog.test.ts` 的「一次 POST 把两半都切了」当场红：`found` 成了 `null`）。
   */
  readonly llmRef: () => LlmClient
  /** 会话生效模型（会话日志 > 设置 > 客户端自带）；`/chat` 也用同一份。 */
  readonly modelFor: (sessionFile: string | undefined) => Promise<{ model: string; source: 'session' | 'settings' | 'client' }>
  /** 逐提供方探目录（分组 + 失败隔离）。 */
  readonly modelCatalog: (user: UserConfig, known: readonly string[]) => Promise<{ groups: ProviderCatalogGroup[] }>
  /** 把某条提供方设为当前：写 `activeProviderId` + 热替换连接。 */
  readonly applyActive: (id: string | undefined, list: readonly { id: string; baseUrl: string; apiKey?: string }[]) => void
  /** 这个会话正在跑吗（run 注册表口径）。 */
  readonly runningOf: (file: string) => boolean
  /** 这个会话有挂起的询问吗（`/session-model` 的单写者判据要两样都看）。 */
  readonly channels: { has(file: string): boolean }
}

export function providerRoutes(deps: ProviderRoutesDeps): RouteDef[] {
  const { resolveSession, configDir, projectRoot, env, llmRef, modelFor, modelCatalog, applyActive, runningOf, channels } = deps
  return [
    {
      method: 'GET',
      path: '/models',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const name = url.searchParams.get('session') ?? ''
        let sessionFile: string | undefined
        if (name !== '') {
          try {
            sessionFile = resolveSession(name)
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
          }
        }
        const settings = await loadSettings(globalSettingsFile(configDir()))
        const known = stringListSetting(settings, SETTING_MODELS_KNOWN) ?? []
        const { model: current, source } = await modelFor(sessionFile)
        const defaultModel = stringSetting(settings, SETTING_MODEL_DEFAULT) ?? llmRef().model
        const 用户配置 = await loadUserConfig(configFilePath(configDir()))
        // 分组目录（每条提供方各自探、失败互相隔离）——**这是本端点的主产物**
        const { groups } = await modelCatalog(用户配置, known)
        const 当前组 = groups.find((g) => g.active)
        // 平表（`models`）仍回：给「当前值/默认值永远在列表里」这条老纪律用（会话日志里的模型可能
        // 早就不在任何一家的目录里了——那时它仍必须能显示出来，否则 UI 自相矛盾）
        const flat = [...new Set([
          ...(当前组?.models.map((m) => m.name) ?? []),
          ...groups.flatMap((g) => g.models.map((m) => m.name)),
          current, defaultModel,
        ])].filter((m) => m.trim() !== '')
        // 组里的 models 已经滤掉关掉的了 ⇒ declared 不再重复带 enabled（少一个没用字段）
        const 声明 = (当前组?.models ?? []).map((m) => ({ name: m.name, contextWindowTokens: m.contextWindowTokens }))
        return json(200, {
          current,
          currentSource: source,
          // 当前模型声明了图片输入没有（模型级 > 提供方级；未声明 = false）——Web 发送闸用它提示。
          currentVision: visionForModel(activeProvider(用户配置), current) ?? llmRef().supportsVision,
          default: defaultModel,
          models: flat,
          /** 分组目录（按提供方）：`{id,name,baseUrl,active,models[],failure?}`——UI 据此画分组选择器。 */
          groups,
          /** 当前那条的声明清单（带窗口）——选择器画徽章用，不必再问一次 /provider。 */
          declared: 声明,
          providerCount: 当前组?.probedCount ?? 0,
          /** 当前那条的失败（**只有它失败才写**；别家的失败在各组的 failure 里）——老字段，保持兼容。 */
          ...(当前组?.failure === undefined ? {} : { failure: 当前组.failure }),
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/session-model',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { session?: unknown; model?: unknown; provider?: unknown }
        if (typeof wanted.model !== 'string' || wanted.model.trim() === '') {
          return json(400, { error: '缺 model（非空模型名）', code: 'bad-request' })
        }
        const model = wanted.model.trim()
        let sessionFile: string | undefined
        if (typeof wanted.session === 'string' && wanted.session !== '') {
          try {
            sessionFile = resolveSession(wanted.session)
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
          }
        }
        /**
         * **换提供方**（spec/session-model.md 演进节，2026-09-19 用户实测驱动）：
         * 提供方与模型是**一次选择的两半**（对齐 dsh 的 `ModelSelection { provider, model }`）——
         * 「先切提供方、再切模型」那两步在界面上不存在。给了 `provider` 就顺带把它设为当前
         * （写 `activeProviderId` + 热替换连接），与 `POST /provider {op:'activate'}` 同一条路。
         */
        const 用户配置 = await loadUserConfig(configFilePath(configDir()))
        if (typeof wanted.provider === 'string' && wanted.provider !== '') {
          const 目标 = (用户配置.providers ?? []).find((p) => p.id === wanted.provider)
          if (目标 === undefined) return json(404, { error: '没有这个提供方', code: 'not-found' })
          if (目标.enabled === false) return json(409, { error: '这个提供方已关闭：先打开它，或切到别的提供方', code: 'disabled' })
          if (activeProvider(用户配置)?.id !== 目标.id) {
            const cfgFile = configFilePath(configDir())
            await saveUserConfig(cfgFile, { ...用户配置, activeProviderId: 目标.id })
            applyActive(目标.id, 用户配置.providers ?? [])
          }
        }
        /**
         * 成员资格：**advisory（只作参考），不再硬拒**（spec/session-model.md 演进节）。
         *
         * 改前的口径是「清单取到 = 验过 ⇒ 不在里面就 400 `model-unavailable`」。它把用户卡死过：
         * 目录探不到时列表只剩一项（用户根本没得选），而目录探到了也不代表不能试——
         * dsh 那条注释说得更准：*catalog membership is advisory, so a route serving a model
         * it stopped advertising is missing from the groups yet perfectly usable*。
         *
         * 现在：**选择一律记下**，只如实回报「在不在目录里」（`found`）；真正的把关交给**下一次请求**——
         * 上游不支持会当场报错（流内错误帧那条已经会 fail loud），不再在选的时候替用户猜。
         */
        let providerModels: string[] | undefined
        try {
          providerModels = await llmRef().listModels()
        } catch {
          providerModels = undefined
        }
        // `found` = 这个模型**在不在**目录里（含用户手抄的声明清单）——**只如实回报，不据此拒绝**
        // （理由见上面那段：成员资格是 advisory；改前拿它硬拒，把「目录探不到时唯一能选的那一项」
        //  也一起拒掉了，用户看到的就是「切不了」）。
        const 声明 = (activeProvider(用户配置)?.models ?? [])
          .filter((m) => m.enabled !== false).map((m) => m.name)
        const found = providerModels === undefined ? null : providerModels.includes(model) || 声明.includes(model)
        // ① 落日志（真相）② 存默认（新会话起点）
        let seq: number | undefined
        if (sessionFile !== undefined) {
          // 单写者：会话在跑时它的日志归 run 写，这里再写就是两个写者 ⇒ 明拒（spec 的如实记）。
          // **用注册表判**（R10）：它比 `channels`/`runningLogs` 更早置位（后者要等 `onSessionLog`），
          // 否则"刚 /chat 就改名"这段窗口拦不住——而 `/running` 已经是注册表口径，两边必须同一份事实。
          if (runningOf(sessionFile) || channels.has(sessionFile)) {
            return json(409, { error: '该会话正在跑：等这一轮结束再切（切换是给下一个请求用的）', code: 'busy' })
          }
          if (!existsSync(sessionFile)) {
            return json(404, { error: `会话文件不存在：${String(wanted.session)}`, code: 'not-found' })
          }
          try {
            // 读身份 → 取号 → append 是读改写，整段进写入闸（issue #27）：两条并发切档不能各写一条。
            await withSessionLog(sessionFile, async (log) => {
              seq = log.nextSeq()
              await log.append({
                sessionId: log.state.sessionId ?? String(wanted.session).replace(/\.jsonl$/u, ''),
                seq,
                ts: new Date().toISOString(),
                type: 'session/model-changed',
                model,
              })
            })
          } catch (error) {
            // 这一处自己拼了状态码，所以分类要在这里再走一次（其余端点由派发兜底统一分类）。
            // 命中 = 这不是「写日志失败」而是**已知领域状态**（事件过大 / 写者忙 / 日志坏了）——
            // 改前一律 500 internal，而 500 的语义是服务端 bug（issue #28）。
            const 分类 = classifiedErrorResponse(error)
            if (分类 !== undefined) return 分类
            return json(500, { error: `写会话日志失败：${error instanceof Error ? error.message : String(error)}`, code: 'internal' })
          }
        }
        let defaultSaved = true
        try {
          const settingsFile = globalSettingsFile(configDir())
          await saveSettings(settingsFile, setSetting(await loadSettings(settingsFile), SETTING_MODEL_DEFAULT, model))
        } catch {
          defaultSaved = false // 选择已落日志（真相在），默认没存上要如实说
        }
        return json(200, {
          model,
          checked: providerModels !== undefined,
          /** **在不在目录里**：true/false = 目录取到了、这就是答案；null = 目录取不到，不知道（**不猜**）。 */
          found,
          ...(typeof wanted.provider === 'string' && wanted.provider !== '' ? { provider: wanted.provider } : {}),
          session: typeof wanted.session === 'string' ? wanted.session : null,
          ...(seq === undefined ? {} : { seq }),
          defaultSaved,
        }, NOSNIFF)
      },
    },
    {
      method: 'ANY',
      path: '/provider',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const cfgFile = configFilePath(configDir())
        const masked = (user: Awaited<ReturnType<typeof loadUserConfig>>) => ({
          providers: (user.providers ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            baseUrl: p.baseUrl,
            model: p.model ?? '',
            contextWindowTokens: p.contextWindowTokens ?? '',
            // 模型清单（决策 64）：**密钥以外全给**——界面上要就地编辑/排序/开关，遮了就没法编辑。
            // 决策 92 起**整条都回**（`inputTypes` / 旧位 `vision` / `charsPerToken`）：面板把模型清单
            // 当整表回传，少回一个字段 = 保存那一下把它静默抹掉（改前 `vision` 就是这么丢的）。
            models: (p.models ?? []).map((m) => ({
              name: m.name,
              contextWindowTokens: m.contextWindowTokens ?? '',
              enabled: m.enabled !== false,
              ...(m.vision === undefined ? {} : { vision: m.vision }),
              ...(m.inputTypes === undefined ? {} : { inputTypes: m.inputTypes }),
              ...(m.charsPerToken === undefined ? {} : { charsPerToken: m.charsPerToken }),
            })),
            enabled: p.enabled !== false,
            // 提供方级视觉兜底（决策 92）：模型行「图片」没显式声明时随它——面板要能如实画出这一档
            ...(p.vision === undefined ? {} : { vision: p.vision }),
            apiKeySet: typeof p.apiKey === 'string' && p.apiKey !== '',
            apiKeyHint: typeof p.apiKey === 'string' && p.apiKey.length > 4 ? p.apiKey.slice(-4) : '',
          })),
          activeProviderId: activeProvider(user)?.id ?? '',
          configFile: cfgFile,
          // 跑着的这个进程实际在用什么（env 优先、且解析发生在启动/热替换时）
          runningBaseUrl: llmRef().baseUrl,
          runningModel: llmRef().model,
          envOverride: ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL'].filter((k) => (env[k] ?? '') !== ''),
          userConfigEmpty: (user.providers ?? []).length === 0,
          projectDotenv: existsSync(join(projectRoot(), '.env')),
        })
        // 测连通：拿**表单里那份**（或指定/当前的条目）真打一次；密钥留空 ⇒ 用存着的那把
        if (url.pathname === '/provider/test') {
          if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
          const raw = await request.text()
          let body: unknown
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
          const req = (typeof body === 'object' && body !== null ? body : {}) as { id?: unknown; baseUrl?: unknown; apiKey?: unknown }
          const saved = await loadUserConfig(cfgFile)
          const byId = typeof req.id === 'string' ? (saved.providers ?? []).find((p) => p.id === req.id) : undefined
          const baseUrl = typeof req.baseUrl === 'string' && req.baseUrl.trim() !== ''
            ? req.baseUrl.trim()
            : (byId?.baseUrl ?? activeProvider(saved)?.baseUrl ?? llmRef().baseUrl)
          const apiKey = typeof req.apiKey === 'string' && req.apiKey !== ''
            ? req.apiKey
            : (byId?.apiKey ?? activeProvider(saved)?.apiKey)
          if (!/^https?:\/\//.test(baseUrl)) return json(400, { error: 'baseUrl 必须以 http:// 或 https:// 开头', code: 'bad-request' })
          const probe = llmRef().withConfig({ baseUrl, ...(apiKey !== undefined ? { apiKey } : {}) })
          const started = Date.now()
          try {
            const models = await probe.listModels()
            return json(200, { ok: true, models: models.length, ms: Date.now() - started, baseUrl }, NOSNIFF)
          } catch (error) {
            // 失败如实转出 provider 的原话（这是「能不能通」的答案本身）
            return json(200, { ok: false, ms: Date.now() - started, baseUrl, error: error instanceof Error ? error.message : String(error) }, NOSNIFF)
          }
        }
        if (method === 'GET') return json(200, masked(await loadUserConfig(cfgFile)), NOSNIFF)
        if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as {
          op?: unknown; id?: unknown; name?: unknown; baseUrl?: unknown; apiKey?: unknown
          model?: unknown; contextWindowTokens?: unknown; clearApiKey?: unknown
          models?: unknown; enabled?: unknown
        }
        const user = await loadUserConfig(cfgFile)
        const list = [...(user.providers ?? [])]
        const findAt = (id: unknown) => list.findIndex((p) => p.id === id)
        const badUrl = (v: string) => v !== '' && !/^https?:\/\//.test(v)
        const badWin = (v: string) => v !== '' && (!/^[0-9]+$/.test(v) || Number(v) <= 0)
        try {
          if (req.op === 'remove') {
            const at = findAt(req.id)
            if (at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
            list.splice(at, 1)
            // 删掉的正是当前那条 ⇒ 当前改成第一条（**一条规则**：不做"空 id 悬着"）
            const nextActive = user.activeProviderId === req.id ? (list[0]?.id ?? undefined) : user.activeProviderId
            await saveUserConfig(cfgFile, { ...user, providers: list, ...(nextActive !== undefined ? { activeProviderId: nextActive } : {}) })
            if (user.activeProviderId === req.id) applyActive(nextActive, list)
            return json(200, { op: 'remove', ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
          }
          if (req.op === 'activate') {
            const at = findAt(req.id)
            if (at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
            // 关掉的提供方不能被设为当前（决策 64）：开关一关就该真的挡住，否则那个开关只是装饰。
            // 语义与「不许注销当前工作区」同款：**先切到别处再关**，不给「切过去再自动开回来」的魔法。
            if (list[at]!.enabled === false) {
              return json(409, { error: '这个提供方已关闭：先打开它，或切到别的提供方', code: 'disabled' })
            }
            await saveUserConfig(cfgFile, { ...user, activeProviderId: list[at]!.id })
            applyActive(list[at]!.id, list)
            return json(200, { op: 'activate', ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
          }
          // 增/改：给了 id 就是改那条，没给就是新增
          const at = req.id === undefined ? -1 : findAt(req.id)
          if (req.id !== undefined && at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
          const prev = at >= 0 ? list[at]! : undefined
          const baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl.trim() : (prev?.baseUrl ?? '')
          if (baseUrl === '') return json(400, { error: 'baseUrl 必填', code: 'bad-request' })
          if (badUrl(baseUrl)) return json(400, { error: 'baseUrl 必须以 http:// 或 https:// 开头', code: 'bad-request' })
          const win = typeof req.contextWindowTokens === 'string' ? req.contextWindowTokens.trim() : (prev?.contextWindowTokens ?? '')
          if (badWin(win)) return json(400, { error: '上下文窗口必须是正整数（token 数）', code: 'bad-request' })
          const name = typeof req.name === 'string' && req.name.trim() !== '' ? req.name.trim() : (prev?.name ?? providerNameOf(baseUrl))
          // 密钥：只有明确给新值或明确清除时才动它（没提到就保持——「保存一次把密钥抹了」不可能发生）
          const apiKey = req.clearApiKey === true ? undefined
            : typeof req.apiKey === 'string' && req.apiKey !== '' ? req.apiKey
              : prev?.apiKey
          const model = typeof req.model === 'string' ? req.model.trim() : (prev?.model ?? '')
          // 模型清单（决策 64）：**整表替换**（增/删/改/排序/开关都是同一件事——页面把新的整表发上来）。
          // 服务端只归一化与校验：没有 `models` 键 = 不动它（老客户端/只改地址的调用不该把清单抹了）。
          const models = 'models' in req ? normalizeProviderModels(req.models) : (prev?.models ?? [])
          // 关闭档（决策 64）：只有明确给 false 才关（缺省保持——`enabled: undefined` 不是「关」）
          const enabled = req.enabled === false ? false : (req.enabled === true ? undefined : prev?.enabled)
          // **正在用的那条不许关**（与 activate 那条守卫成对）：关掉当前提供方之后，
          // 「当前是谁」就没有诚实的答案了（回落第一条 = 悄悄替用户改了连接）。先切到别处再关。
          if (enabled === false && prev !== undefined && (user.activeProviderId ?? list[0]?.id) === prev.id) {
            return json(409, { error: '这是当前在用的提供方：先切到别处再关', code: 'busy' })
          }
          const entry = {
            id: prev?.id ?? `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name,
            baseUrl,
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(model !== '' ? { model } : {}),
            ...(win !== '' ? { contextWindowTokens: win } : {}),
            ...(models.length > 0 ? { models } : {}),
            ...(enabled === false ? { enabled: false } : {}),
          }
          if (at >= 0) list[at] = entry
          else list.push(entry)
          // 新增的第一条自动成为当前（否则新配完还得再点一下）
          const activeId = user.activeProviderId ?? entry.id
          await saveUserConfig(cfgFile, { ...user, providers: list, activeProviderId: activeId })
          if (activeId === entry.id) applyActive(entry.id, list)
          return json(200, { op: at >= 0 ? 'update' : 'add', id: entry.id, ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
      },
    },
    {
      method: 'ANY',
      path: '/provider/test',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const cfgFile = configFilePath(configDir())
        const masked = (user: Awaited<ReturnType<typeof loadUserConfig>>) => ({
          providers: (user.providers ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            baseUrl: p.baseUrl,
            model: p.model ?? '',
            contextWindowTokens: p.contextWindowTokens ?? '',
            // 模型清单（决策 64）：**密钥以外全给**——界面上要就地编辑/排序/开关，遮了就没法编辑。
            // 决策 92 起**整条都回**（`inputTypes` / 旧位 `vision` / `charsPerToken`）：面板把模型清单
            // 当整表回传，少回一个字段 = 保存那一下把它静默抹掉（改前 `vision` 就是这么丢的）。
            models: (p.models ?? []).map((m) => ({
              name: m.name,
              contextWindowTokens: m.contextWindowTokens ?? '',
              enabled: m.enabled !== false,
              ...(m.vision === undefined ? {} : { vision: m.vision }),
              ...(m.inputTypes === undefined ? {} : { inputTypes: m.inputTypes }),
              ...(m.charsPerToken === undefined ? {} : { charsPerToken: m.charsPerToken }),
            })),
            enabled: p.enabled !== false,
            // 提供方级视觉兜底（决策 92）：模型行「图片」没显式声明时随它——面板要能如实画出这一档
            ...(p.vision === undefined ? {} : { vision: p.vision }),
            apiKeySet: typeof p.apiKey === 'string' && p.apiKey !== '',
            apiKeyHint: typeof p.apiKey === 'string' && p.apiKey.length > 4 ? p.apiKey.slice(-4) : '',
          })),
          activeProviderId: activeProvider(user)?.id ?? '',
          configFile: cfgFile,
          // 跑着的这个进程实际在用什么（env 优先、且解析发生在启动/热替换时）
          runningBaseUrl: llmRef().baseUrl,
          runningModel: llmRef().model,
          envOverride: ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL'].filter((k) => (env[k] ?? '') !== ''),
          userConfigEmpty: (user.providers ?? []).length === 0,
          projectDotenv: existsSync(join(projectRoot(), '.env')),
        })
        // 测连通 = 接入前探测（spec/provider-probe.md，`G7-10`）：拿**表单里那份**（或指定条目）真打一次。
        // 只列得出模型**不算通**——网关可以公开列模型而 key 可能没额度；还要一次最小补全真出话。
        if (url.pathname === '/provider/test') {
          if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
          const raw = await request.text()
          let body: unknown
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON', code: 'bad-request' })
          }
          const req = (typeof body === 'object' && body !== null ? body : {}) as {
            id?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown; vision?: unknown
          }
          const saved = await loadUserConfig(cfgFile)
          const byId = typeof req.id === 'string' ? (saved.providers ?? []).find((p) => p.id === req.id) : undefined
          const baseUrl = typeof req.baseUrl === 'string' && req.baseUrl.trim() !== ''
            ? req.baseUrl.trim()
            : (byId?.baseUrl ?? activeProvider(saved)?.baseUrl ?? llmRef().baseUrl)
          const apiKey = typeof req.apiKey === 'string' && req.apiKey !== ''
            ? req.apiKey
            : (byId?.apiKey ?? activeProvider(saved)?.apiKey)
          if (!/^https?:\/\//.test(baseUrl)) return json(400, { error: 'baseUrl 必须以 http:// 或 https:// 开头', code: 'bad-request' })
          // 探哪个型号：**点名**的 > 这条提供方声明的 > 它清单里第一个启用的（都没有 ⇒ 只探清单，报告里说清原因）
          const 型号 = (typeof req.model === 'string' && req.model.trim() !== '' ? req.model.trim() : undefined)
            ?? (byId?.model !== undefined && byId.model !== '' ? byId.model : (byId?.models ?? []).find((m) => m.enabled !== false)?.name)
          const t0 = Date.now()
          const report = await probeProvider(llmRef(), { baseUrl, apiKey, vision: req.vision === true, ...(型号 !== undefined ? { model: 型号 } : {}) })
          return json(200, { ok: report.modelsOk && report.completionOk, baseUrl, ms: Date.now() - t0, ...report }, NOSNIFF)
        }
        if (method === 'GET') return json(200, masked(await loadUserConfig(cfgFile)), NOSNIFF)
        if (method !== 'POST') return json(405, { error: 'method not allowed', code: 'method-not-allowed' })
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const req = (typeof body === 'object' && body !== null ? body : {}) as {
          op?: unknown; id?: unknown; name?: unknown; baseUrl?: unknown; apiKey?: unknown
          model?: unknown; contextWindowTokens?: unknown; clearApiKey?: unknown
          models?: unknown; enabled?: unknown
        }
        const user = await loadUserConfig(cfgFile)
        const list = [...(user.providers ?? [])]
        const findAt = (id: unknown) => list.findIndex((p) => p.id === id)
        const badUrl = (v: string) => v !== '' && !/^https?:\/\//.test(v)
        const badWin = (v: string) => v !== '' && (!/^[0-9]+$/.test(v) || Number(v) <= 0)
        try {
          if (req.op === 'remove') {
            const at = findAt(req.id)
            if (at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
            list.splice(at, 1)
            // 删掉的正是当前那条 ⇒ 当前改成第一条（**一条规则**：不做"空 id 悬着"）
            const nextActive = user.activeProviderId === req.id ? (list[0]?.id ?? undefined) : user.activeProviderId
            await saveUserConfig(cfgFile, { ...user, providers: list, ...(nextActive !== undefined ? { activeProviderId: nextActive } : {}) })
            if (user.activeProviderId === req.id) applyActive(nextActive, list)
            return json(200, { op: 'remove', ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
          }
          if (req.op === 'activate') {
            const at = findAt(req.id)
            if (at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
            // 关掉的提供方不能被设为当前（决策 64）：开关一关就该真的挡住，否则那个开关只是装饰。
            // 语义与「不许注销当前工作区」同款：**先切到别处再关**，不给「切过去再自动开回来」的魔法。
            if (list[at]!.enabled === false) {
              return json(409, { error: '这个提供方已关闭：先打开它，或切到别的提供方', code: 'disabled' })
            }
            await saveUserConfig(cfgFile, { ...user, activeProviderId: list[at]!.id })
            applyActive(list[at]!.id, list)
            return json(200, { op: 'activate', ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
          }
          // 增/改：给了 id 就是改那条，没给就是新增
          const at = req.id === undefined ? -1 : findAt(req.id)
          if (req.id !== undefined && at < 0) return json(404, { error: '没有这个提供方', code: 'not-found' })
          const prev = at >= 0 ? list[at]! : undefined
          const baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl.trim() : (prev?.baseUrl ?? '')
          if (baseUrl === '') return json(400, { error: 'baseUrl 必填', code: 'bad-request' })
          if (badUrl(baseUrl)) return json(400, { error: 'baseUrl 必须以 http:// 或 https:// 开头', code: 'bad-request' })
          const win = typeof req.contextWindowTokens === 'string' ? req.contextWindowTokens.trim() : (prev?.contextWindowTokens ?? '')
          if (badWin(win)) return json(400, { error: '上下文窗口必须是正整数（token 数）', code: 'bad-request' })
          const name = typeof req.name === 'string' && req.name.trim() !== '' ? req.name.trim() : (prev?.name ?? providerNameOf(baseUrl))
          // 密钥：只有明确给新值或明确清除时才动它（没提到就保持——「保存一次把密钥抹了」不可能发生）
          const apiKey = req.clearApiKey === true ? undefined
            : typeof req.apiKey === 'string' && req.apiKey !== '' ? req.apiKey
              : prev?.apiKey
          const model = typeof req.model === 'string' ? req.model.trim() : (prev?.model ?? '')
          // 模型清单（决策 64）：**整表替换**（增/删/改/排序/开关都是同一件事——页面把新的整表发上来）。
          // 服务端只归一化与校验：没有 `models` 键 = 不动它（老客户端/只改地址的调用不该把清单抹了）。
          const models = 'models' in req ? normalizeProviderModels(req.models) : (prev?.models ?? [])
          // 关闭档（决策 64）：只有明确给 false 才关（缺省保持——`enabled: undefined` 不是「关」）
          const enabled = req.enabled === false ? false : (req.enabled === true ? undefined : prev?.enabled)
          // **正在用的那条不许关**（与 activate 那条守卫成对）：关掉当前提供方之后，
          // 「当前是谁」就没有诚实的答案了（回落第一条 = 悄悄替用户改了连接）。先切到别处再关。
          if (enabled === false && prev !== undefined && (user.activeProviderId ?? list[0]?.id) === prev.id) {
            return json(409, { error: '这是当前在用的提供方：先切到别处再关', code: 'busy' })
          }
          const entry = {
            id: prev?.id ?? `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name,
            baseUrl,
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(model !== '' ? { model } : {}),
            ...(win !== '' ? { contextWindowTokens: win } : {}),
            ...(models.length > 0 ? { models } : {}),
            ...(enabled === false ? { enabled: false } : {}),
          }
          if (at >= 0) list[at] = entry
          else list.push(entry)
          // 新增的第一条自动成为当前（否则新配完还得再点一下）
          const activeId = user.activeProviderId ?? entry.id
          await saveUserConfig(cfgFile, { ...user, providers: list, activeProviderId: activeId })
          if (activeId === entry.id) applyActive(entry.id, list)
          return json(200, { op: at >= 0 ? 'update' : 'add', id: entry.id, ...masked(await loadUserConfig(cfgFile)) }, NOSNIFF)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
      },
    },
  ]
}
