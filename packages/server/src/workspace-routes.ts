/**
 * 工作区面的服务端路由（spec/web-ui.md 的工作区菜单 / 目录选择器；拆分第 4 刀）。
 *
 * 五条：
 * - `GET /workspace` —— 当前根 + 可选浏览根 + 上次活动的根；
 * - `GET /workspaces` —— 可切换的根 = **已登记 ∪ 当前**（当前那个不在登记表里也要出现）；
 * - `GET /fs-dirs` —— 目录选择器逐层浏览（只认 `pickerRoots`）；
 * - `POST /workspace` —— 切根（**先登记、再写设置、最后切换**，任一步失败不留半截状态）；
 * - `POST /workspaces/unregister` —— 注销一条登记（**当前**那条不许注销）。
 *
 * **搬运动机**（拆 `server.ts`）：宿主能力（工作区生命周期 / 会话 fork-archive / 流式分页）
 * 要落在这块上，先把它从载体里腾出来——本模块只认「当前根 + 配置目录 + 切根动作」，
 * 与 `/chat`、SSE、工具装配都不相干。搬的是**声明**：`activeRoot` 是载体里的 `let`
 * （切根会变），所以只收 getter；切根本身（关旧根资源、重建）仍归载体。
 *
 * **一条纪律**：`GET /workspaces` 里的 `workspaceId` 必须回——菜单的「移除登记」按 id 认人；
 * 活动根合成的那个条目 id 用 `'active'` 占位，页面对它不给移除动作。
 */
import { existsSync } from 'node:fs'

import {
  SETTING_ACTIVE_WORKSPACE_ROOT,
  SETTING_PICKER_ROOTS,
  WorkspaceLog,
  findWorkspaceByRoot,
  globalSettingsFile,
  globalWorkspaceRegistryFile,
  loadSettings,
  saveSettings,
  setSetting,
  stringListSetting,
  stringSetting,
} from '@daluo/core/internal'

import { fileErrorStatus } from './files.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import { listChildDirs, pickerRoots, projectNameOf, realpathOrUndefined, resolvePickableDir, switchableRoots } from './project.ts'
import type { RouteDef } from './routes.ts'

export interface WorkspaceRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 用户级配置目录。 */
  readonly configDir: () => string
  /** 切根：关掉旧根的外部资源后重建（载体持有）。 */
  readonly switchRoot: (target: string) => Promise<void>
  /** 把活动根补进登记表（幂等；不登记就「切走之后再也回不去」）。 */
  readonly ensureRegistered: (root: string) => Promise<void>
  /** 在跑的任务数（`RunRegistry` 口径）——切根会拆掉它正在用的外部资源。 */
  readonly runningCount: () => number
  /** 挂起的询问数——它比注册表**更晚**置位，所以两样都要看（只认它就有"刚 /chat 就切项目"的窗口）。 */
  readonly pendingAsks: () => number
}

export function workspaceRoutes(deps: WorkspaceRoutesDeps): RouteDef[] {
  const { root, configDir, switchRoot, ensureRegistered, runningCount, pendingAsks } = deps
  return [
    {
      method: 'GET',
      path: '/workspace',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const settings = await loadSettings(globalSettingsFile(configDir()))
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        const real = await realpathOrUndefined(root())
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        return json(200, {
          root: root(),
          name: projectNameOf(root()),
          roots,
          lastActive: stringSetting(settings, SETTING_ACTIVE_WORKSPACE_ROOT) ?? null,
          registered: real !== undefined && findWorkspaceByRoot(log.state, real) !== undefined,
        }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/workspaces',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        await ensureRegistered(root())
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const real = await realpathOrUndefined(root())
        // `workspaceId` **必须回**：菜单里「移除登记」要靠它（`workspace/unregistered` 按 id 认人）。
        // 活动根合成的那个条目不是登记项（id 用 'active' 占位）⇒ 页面对它**不给**移除动作。
        const 已登记 = log.state.workspaces.map((w) => ({ workspaceId: w.workspaceId, name: w.title, root: w.root }))
        // **把活动根并进来**（启动时用 `cwd`/设置的那个根不一定会被登记）：菜单里否则连「当前」都不出现，
        // 而它是用户最该看到的一项。列表语义 = 「可切换的根」= 已登记 ∪ 当前。
        const 合并 = real === undefined || 已登记.some((w) => w.root === real)
          ? 已登记
          : [{ workspaceId: 'active', name: projectNameOf(root()), root: real }, ...已登记] // 用**规范路径**（登记表里存的也是它，比较才一致）
        return json(200, {
          active: root(),
          workspaces: 合并.map((w) => ({
            workspaceId: w.workspaceId,
            name: w.name,
            root: w.root,
            active: real !== undefined && w.root === real,
            exists: existsSync(w.root), // 目录可能被删/被移走：菜单里如实标出来，别点了才发现
          })),
        }, NOSNIFF)
      },
    },
    {
      method: 'GET',
      path: '/fs-dirs',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const settings = await loadSettings(globalSettingsFile(configDir()))
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        try {
          return json(200, await listChildDirs(roots, url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'POST',
      path: '/workspace',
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
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { path?: unknown }
        if (typeof wanted.path !== 'string') return json(400, { error: '缺 path（要切换到的目录）', code: 'bad-request' })
        // 有会话在跑就**明拒**：切根会关掉它正在用的外部资源（LSP/MCP/索引），
        // 与其把它拆一半，不如让用户知道「等它结束再切」（上游那条「不近似」的同一种态度）。
        // **判据含注册表**（R10）：`channels` 要等 `onSessionLog` 才置位，只认它就有"刚 /chat 就切项目"
        // 这段窗口——而 `/running` 已经是注册表口径，两边必须同一份事实。
        if (pendingAsks() > 0 || runningCount() > 0) {
          return json(409, { error: '有会话在跑：切项目会拆掉它正在用的资源，等它结束再切', code: 'busy' })
        }
        const settingsFile = globalSettingsFile(configDir())
        const settings = await loadSettings(settingsFile)
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        // 登记过的工作区**一律可切**（菜单里摆着的就必须能点——见 `switchableRoots` 的由来；
        // 浏览仍只认 pickerRoots）。注意注册表要在这里**再读一次**（下面登记时也会读），
        // 因为「可切集合」依赖它，读一次就够。
        const registry = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        let target: string
        try {
          target = await resolvePickableDir(switchableRoots(roots, registry.state.workspaces.map((w) => w.root)), wanted.path)
        } catch (error) {
          const { status, body: errBody } = fileErrorStatus(error)
          return json(status, errBody, NOSNIFF)
        }
        // 顺序有讲究：**先登记、再写设置、最后切换**——任何一步失败都不会留下「记住了但没登记」的半截状态
        const log = registry
        const created = await log.create({ root: target, title: projectNameOf(target) })
        await saveSettings(settingsFile, setSetting(settings, SETTING_ACTIVE_WORKSPACE_ROOT, target))
        await switchRoot(target)
        return json(200, {
          root: root(),
          name: projectNameOf(root()),
          workspaceId: created.workspaceId,
          registered: true,
        }, NOSNIFF)
      },
    },
    {
      method: 'POST',
      path: '/workspaces/unregister',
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
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { workspaceId?: unknown }
        if (typeof wanted.workspaceId !== 'string' || wanted.workspaceId === '') {
          return json(400, { error: '缺 workspaceId（要注销的登记项，见 GET /workspaces）', code: 'bad-request' })
        }
        const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const entry = log.state.workspaces.find((w) => w.workspaceId === wanted.workspaceId)
        if (entry === undefined) return json(404, { error: '没有这条登记（可能已经注销过）', code: 'not-found' })
        const real = await realpathOrUndefined(root())
        if (real !== undefined && entry.root === real) {
          return json(409, { error: '这是当前工作区：先切到别处再注销', code: 'busy' })
        }
        await log.unregister(entry.workspaceId)
        return json(200, { workspaceId: entry.workspaceId, root: entry.root }, NOSNIFF)
      },
    },
  ]
}
