/**
 * 工作区面的服务端路由（spec/web-ui.md 的工作区菜单 / 目录选择器；拆分第 4 刀）。
 *
 * 七条：
 * - `GET /workspace` —— 当前根 + 可选浏览根 + 上次活动的根；
 * - `GET /workspaces` —— 可切换的根 = **已登记 ∪ 当前**（当前那个不在登记表里也要出现）；
 * - `GET /fs-dirs` —— 目录选择器逐层浏览（只认 `pickerRoots`）；
 * - `POST /workspace` —— 切根（按**路径**；先登记、再写设置、最后切换，任一步失败不留半截状态）；
 * - `POST /workspace/select` —— 切根（按 **workspaceId**；实体面第 1 刀，见下）；
 * - `POST /workspaces/rename` —— 改工作区显示名（实体面第 1 刀）；
 * - `POST /workspaces/unregister` —— 注销一条登记（**当前**那条不许注销）。
 *
 * **搬运动机**（拆 `server.ts`）：宿主能力（工作区生命周期 / 会话 fork-archive / 流式分页）
 * 要落在这块上，先把它从载体里腾出来——本模块只认「当前根 + 配置目录 + 切根动作」，
 * 与 `/chat`、SSE、工具装配都不相干。搬的是**声明**：`activeRoot` 是载体里的 `let`
 * （切根会变），所以只收 getter；切根本身（关旧根资源、重建）仍归载体。
 *
 * **一条纪律**：`GET /workspaces` 里的 `workspaceId` 必须回——菜单的「移除登记」按 id 认人；
 * 活动根合成的那个条目 id 用 `'active'` 占位，页面对它不给移除动作。
 *
 * ## 实体面第 1 刀：为什么要有 `select` / `rename`
 *
 * 上游 `workspace-controller` 的「多工作区管理」= 建 / 改名 / 删 / 排序，本仓的**实体层**早就齐了
 * （`WorkspaceLog` 的 `create` / `rename` / `reorder` / `unregister`，校验统一由 `foldWorkspaceEvent`
 * 裁决——重名、空名、悬空 id 全在那里拒）。缺的是**宿主 API 面**：改名与排序没有路由，
 * 而「切根」只有**按路径**一条（`POST /workspace`）。
 *
 * 按路径切有个菜单做不到的事：**用户点的是列表里的那一项**，不是一条路径。两者不等价的三种情形：
 * ① 注册表存的是 realpath，菜单上显示的可能是它，用户手里也可能是符号链接写法；
 * ② root 已不存在的死条目——按路径切会说「没有这个目录」，按 id 切才能说「这一项的工作区没了」；
 * ③ 菜单里的 `'active'` 占位条目根本不对应一条路径。
 * ⇒ `select` 的入参是 **id**，越界判定仍复用 `resolvePickableDir`（只按 id 认人、不放松任何一条包含判定）。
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
  setSetting,
  updateSettings,
  stringListSetting,
  stringSetting,
} from '@daluo/core/internal'

import { classifiedErrorResponse } from './error-classify.ts'
import { fileErrorStatus } from './files.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import { listChildDirs, pickerRoots, projectNameOf, realpathOrUndefined, resolvePickableDir, switchableRoots } from './project.ts'
import type { RouteDef } from './routes.ts'
import { createWorkspaceWithUniqueTitle, withWorkspaceWrite } from './workspace-registry.ts'
import type { PublicTrustPolicy } from './trust.ts'

export interface WorkspaceRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 用户级配置目录。 */
  readonly configDir: () => string
  /** 切根：关掉旧根的外部资源后重建（载体持有）。 */
  readonly switchRoot: (target: string) => Promise<void>
  /**
   * **运行中切根的许可**（`spec/web-transport-public-deploy.md` 二，见 `切根许可`）：对外模式默认拒。
   * 门在两条切根 handler 的**最前面**——登记 / 写设置都在它之后，拒绝时一个字节不动。
   */
  readonly switchAllowed: () => { ok: true } | { ok: false; reason: string }
  /** 把活动根补进登记表（幂等；不登记就「切走之后再也回不去」）。 */
  readonly ensureRegistered: (root: string) => Promise<void>
  /** 在跑的任务数（`RunRegistry` 口径）——切根会拆掉它正在用的外部资源。 */
  readonly runningCount: () => number
  /** 挂起的询问数——它比注册表**更晚**置位，所以两样都要看（只认它就有"刚 /chat 就切项目"的窗口）。 */
  readonly pendingAsks: () => number
}

/**
 * **运行中切根的许可**（`spec/web-transport-public-deploy.md` 二，2026-12-02，下游审查清单 #9）：
 * 对外模式（声明了公开源）默认**拒**——活动根是进程级的（`server.ts` 的 `activeRoot` 是装配闭包里的 `let`），
 * 一次切根全进程换根，别的会话的后续轮次就换到新根；下游按「一任务一进程」接入，约定只能约束「自己别调」，
 * 约束不了任何拿到 Bearer 的调用方。显式开闸：`DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1`。
 * 本机 / 桌面形态里切根是正常功能（用户在界面里选项目），照常允许。
 *
 * 旋钮只认 `1` / `0` / 空，其它值 **装配即抛**（与其它旋钮同规矩：写错了不该因为「当前用不上」被吞掉）。纯函数，判据直接喂输入。
 */
export function 切根许可(
  配置env: Record<string, string | undefined>,
  trust: PublicTrustPolicy | undefined,
): { ok: true } | { ok: false; reason: string } {
  const raw = 配置env.DALUO_SERVE_ALLOW_WORKSPACE_SWITCH
  const value = raw?.trim() ?? ''
  if (value !== '' && value !== '0' && value !== '1') {
    throw new Error(`DALUO_SERVE_ALLOW_WORKSPACE_SWITCH 非法：'${raw}' —— 只认 1（允许运行中切根）或 0`)
  }
  if (trust === undefined) return { ok: true }
  if (value === '1') return { ok: true }
  return {
    ok: false,
    reason:
      '对外模式下不提供运行中切换工作区：活动根是进程级的，一次切换会让本进程里其它会话的后续轮次换到新根'
      + '（一个任务一个进程）。确实需要切换请设 DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1',
  }
}

/** 门（两条切根 handler 共用）：拒在登记 / 写设置**之前**，拒绝时不留半截状态。 */
function 切根门(deps: WorkspaceRoutesDeps): Response | undefined {
  const 许可 = deps.switchAllowed()
  return 许可.ok ? undefined : json(403, { error: 许可.reason, code: 'forbidden' })
}

/**
 * 注册表写失败的统一映射：重读最新态，若 id 已不在活跃表 ⇒ 404（并发已注销/改名目标消失）；
 * 否则交给统一分类（写锁超时 ⇒ 409 busy）；分类不认识才让调用方继续上抛（500 internal）。
 */
async function 并发写错误(error: unknown, file: string, workspaceId: string, title?: string): Promise<Response | undefined> {
  const 最新 = await WorkspaceLog.restore(file).catch(() => undefined)
  if (最新 !== undefined && !最新.state.workspaces.some((w) => w.workspaceId === workspaceId)) {
    return json(404, { error: '没有这条工作区（可能已并发注销；见 GET /workspaces）', code: 'not-found' })
  }
  if (title !== undefined && 最新 !== undefined) {
    const 占用 = 最新.state.workspaces.find((w) => w.workspaceId !== workspaceId && w.title === title)
    if (占用 !== undefined) {
      return json(409, { error: `这个名字已被占用：${title}（另一项是 ${占用.root}）`, code: 'conflict' })
    }
  }
  return classifiedErrorResponse(error)
}

export function workspaceRoutes(deps: WorkspaceRoutesDeps): RouteDef[] {
  const { root, configDir, switchRoot, ensureRegistered, runningCount, pendingAsks } = deps
  /**
   * 四条写路由**进程内串行**：切根改的是 `root()` 这个进程级 let，而 rename/unregister 的
   * 「先查快照、再写注册表」无法单独原子化。串起来之后，`unregister` 的当前根检查与 `switchRoot`
   * 不会交错（GitHub #146 复审：独立快照曾让并发 select+unregister 注销掉当前根）。
   */
  const 串行写 = <T>(任务: () => Promise<T>): Promise<T> =>
    withWorkspaceWrite(globalWorkspaceRegistryFile(configDir()), 任务)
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
        const 登记项 = real === undefined ? undefined : findWorkspaceByRoot(log.state, real)
        return json(200, {
          root: root(),
          // 已登记时用注册表标题：改名/同名消歧之后，头部、菜单、select 回执必须是同一个名字。
          name: 登记项?.title ?? projectNameOf(root()),
          roots,
          lastActive: stringSetting(settings, SETTING_ACTIVE_WORKSPACE_ROOT) ?? null,
          registered: 登记项 !== undefined,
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
      run: (request, ctx) => 串行写(async () => {
        // 门（spec/web-transport-public-deploy.md 二）：对外模式下根是进程级的——默认拒，且在**读 body / 登记 / 写设置之前**
        const 拒 = 切根门(deps)
        if (拒 !== undefined) return 拒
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
        //
        // **切之前先登记「正要离开的那个根」**（2026-11 补的真缺陷）：此前只 `create(target)`，
        // 于是旧根只在「恰好先调过 `GET /workspaces`」时才被登记。菜单正常流程会是那个顺序，
        // 但任何别的入口（脚本、直接 POST、界面刷新时机不同）都能让旧根**从列表里消失**——
        // 用户切过去就再也切不回来，且列表上看不出「你刚才还在那儿」。这正是 `ensureRegistered`
        // 存在的理由（它自己的注释写着「不登记就切走之后再也回不去」），只是切根路径没调它。
        await ensureRegistered(root())
        // `ensureRegistered` 会另起 `WorkspaceLog` 写同一份账本 ⇒ 这里必须重新 restore。
        // 标题选择也在锁外，两个并发登记同名根可能撞标题；helper 在冲突后从盘上重读再选下一个。
        const created = await createWorkspaceWithUniqueTitle(globalWorkspaceRegistryFile(configDir()), target)
        await updateSettings(settingsFile, (当前) => setSetting(当前, SETTING_ACTIVE_WORKSPACE_ROOT, target))
        await switchRoot(target)
        return json(200, {
          root: root(),
          name: created.title,
          workspaceId: created.workspaceId,
          registered: true,
        }, NOSNIFF)
      }),
    },
    {
      method: 'POST',
      path: '/workspace/select',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: (request, ctx) => 串行写(async () => {
        // 门（同上）：按 id 切根也在「id 存不存在」之前拒——拒绝时不泄漏任何状态
        const 拒 = 切根门(deps)
        if (拒 !== undefined) return 拒
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { workspaceId?: unknown }
        if (typeof wanted.workspaceId !== 'string' || wanted.workspaceId === '') {
          return json(400, { error: '缺 workspaceId（要切换到的那一项，见 GET /workspaces）', code: 'bad-request' })
        }
        // `'active'` 是 `GET /workspaces` 给「当前根未登记」合成的占位 id。菜单里摆着就必须能点
        // （与 `switchableRoots` 那条「不许有假 affordance」同一个态度）：它切到**当前根**，
        // 已经在那儿 ⇒ 直接回现状，**不重建资源**（重建会白白关掉 LSP/MCP 再连一次）。
        if (wanted.workspaceId === 'active') {
          // `'active'` 只在该根**未登记**时才是合成占位；已登记就回真实 id/title，
          // 否则改名/同名消歧后这里会回一个与菜单不一致的旧 basename（GitHub #147 复审）。
          const real = await realpathOrUndefined(root())
          const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
          const 当前 = real === undefined ? undefined : findWorkspaceByRoot(log.state, real)
          return json(200, {
            root: root(),
            name: 当前?.title ?? projectNameOf(root()),
            workspaceId: 当前?.workspaceId ?? 'active',
            registered: 当前 !== undefined,
          }, NOSNIFF)
        }
        const settingsFile = globalSettingsFile(configDir())
        const settings = await loadSettings(settingsFile)
        const registry = await WorkspaceLog.restore(globalWorkspaceRegistryFile(configDir()))
        const entry = registry.state.workspaces.find((w) => w.workspaceId === wanted.workspaceId)
        // **404 而不是 400**：id 的取值域由 `GET /workspaces` 给出，来路不明的 id 是「没有这一项」，
        // 与 `unregister` 同口径（那条也是 404）。已注销的 id 同样落在 404——`state.workspaces` 不含量。
        if (entry === undefined) {
          return json(404, { error: '没有这条工作区（可能已注销；见 GET /workspaces）', code: 'not-found' })
        }
        // 与按路径切**同一条**忙碌守卫（顺序也一致：先判忙碌再看目录，免得给「先等它跑完」的人
        // 一个「目录没了」的误导）。**判据含注册表**（R10）：`channels` 要等 `onSessionLog` 才置位。
        if (pendingAsks() > 0 || runningCount() > 0) {
          return json(409, { error: '有会话在跑：切项目会拆掉它正在用的资源，等它结束再切', code: 'busy' })
        }
        const roots = await pickerRoots(stringListSetting(settings, SETTING_PICKER_ROOTS))
        // 越界判定**复用**同一条解析路径（`switchableRoots` = 浏览根 ∪ 登记根 ⇒ 登记过的一律可切）。
        // 这里最容易走偏的做法是「既然 id 可信就直接切」——那会让「目录已被删/被移走」的死条目
        // 切进一个不存在的根，之后每个端点都在半坏状态里。宁可 404 明拒。
        let target: string
        try {
          target = await resolvePickableDir(switchableRoots(roots, registry.state.workspaces.map((w) => w.root)), entry.root)
        } catch (error) {
          const { status, body: errBody } = fileErrorStatus(error)
          return json(status, errBody, NOSNIFF)
        }
        // 顺序与按路径切一致：**先写设置、最后切换**（登记已经存在，不必再 create）
        await updateSettings(settingsFile, (当前) => setSetting(当前, SETTING_ACTIVE_WORKSPACE_ROOT, target))
        await switchRoot(target)
        return json(200, {
          root: root(), name: entry.title, workspaceId: entry.workspaceId, registered: true,
        }, NOSNIFF)
      }),
    },
    {
      method: 'POST',
      path: '/workspaces/rename',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: (request, ctx) => 串行写(async () => {
        const raw = await request.text()
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return json(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const wanted = (typeof body === 'object' && body !== null ? body : {}) as { workspaceId?: unknown; title?: unknown }
        if (typeof wanted.workspaceId !== 'string' || wanted.workspaceId === '') {
          return json(400, { error: '缺 workspaceId（要改名的那一项，见 GET /workspaces）', code: 'bad-request' })
        }
        if (typeof wanted.title !== 'string') return json(400, { error: '缺 title（新的显示名）', code: 'bad-request' })
        const title = wanted.title.trim()
        // 空名在这里就拒（不靠 `rename` 抛异常变成 500）：**前端得到的是「名字不能为空」，不是内部错误**
        if (title === '') return json(400, { error: 'title 不能为空', code: 'bad-request' })
        const file = globalWorkspaceRegistryFile(configDir())
        const log = await WorkspaceLog.restore(file)
        const entry = log.state.workspaces.find((w) => w.workspaceId === wanted.workspaceId)
        if (entry === undefined) return json(404, { error: '没有这条工作区（可能已注销；见 GET /workspaces）', code: 'not-found' })
        /**
         * **重名 ⇒ 409，而且必须在调用前判**（`G10-25` 的纪律：边界用可表达的类型写出来）。
         *
         * `log.rename` 已经会拒重名（`foldWorkspaceEvent` 那一条），但它是**抛 `Error`**——
         * 直接穿到端点层就成了 500「internal」：界面只能说「保存失败」，说不出「这名字被占了」。
         * 所以这里按注册表现状先判一次，**只为了让状态码说真话**；语义裁决仍归 fold
         * （自查漏掉的拒因会以异常露出 = fail loud，不会静默通过）。
         */
        const 冲突 = log.state.workspaces.find((w) => w.workspaceId !== wanted.workspaceId && w.title === title)
        if (冲突 !== undefined) {
          return json(409, { error: `这个名字已被占用：${title}（另一项是 ${冲突.root}）`, code: 'conflict' })
        }
        try {
          await log.rename(entry.workspaceId, title)
        } catch (error) {
          return (await 并发写错误(error, file, entry.workspaceId, title)) ?? (() => { throw error })()
        }
        return json(200, { workspaceId: entry.workspaceId, name: title }, NOSNIFF)
      }),
    },
    {
      method: 'POST',
      path: '/workspaces/unregister',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: (request, ctx) => 串行写(async () => {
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
        const file = globalWorkspaceRegistryFile(configDir())
        const log = await WorkspaceLog.restore(file)
        const entry = log.state.workspaces.find((w) => w.workspaceId === wanted.workspaceId)
        if (entry === undefined) return json(404, { error: '没有这条登记（可能已经注销过）', code: 'not-found' })
        const real = await realpathOrUndefined(root())
        if (real !== undefined && entry.root === real) {
          return json(409, { error: '这是当前工作区：先切到别处再注销', code: 'busy' })
        }
        try {
          await log.unregister(entry.workspaceId)
        } catch (error) {
          return (await 并发写错误(error, file, entry.workspaceId)) ?? (() => { throw error })()
        }
        return json(200, { workspaceId: entry.workspaceId, root: entry.root }, NOSNIFF)
      }),
    },
  ]
}
