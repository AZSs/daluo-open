/**
 * 工作区选择器的**数据面**（`spec/settings.md` 决策 2/4）：五条端点全部走既有 HTTP 薄层
 * （`lib/api.ts`：同源凭据 / 非 2xx 抛服务端原话 / JSON 解析），这里不另拼 fetch、不另造错误口径。
 *
 * 端点字面量（逐条对旧页 `page.js`；行号 = `git show HEAD:packages/server/src/ui/page.js`）：
 *   · `GET  /workspaces`             → `page.js:1430`（`toggleWorkspaceMenu` 的已登记根列表）
 *   · `POST /workspaces/unregister`  → `page.js:1448`（菜单里的「移除登记」）
 *   · `POST /workspace {path}`       → `page.js:1477`（菜单一步切根）/ `page.js:3538`（picker 选中）
 *   · `GET  /fs-dirs[?path=]`        → `page.js:3524`（picker 逐层浏览）
 *   · `GET  /workspace`              → `page.js:3758`（`loadWorkspace`：root/name/roots/lastActive/registered）
 *
 * 服务端契约（行号来自 `packages/server/src/server.ts`）：
 *   · `GET  /workspace`            :2011-2030 → `{root, name, roots, lastActive, registered}`
 *   · `GET  /workspaces`           :2032-2062 → `{active, workspaces: [{workspaceId, name, root, active, exists}]}`
 *   · `GET  /fs-dirs`              :2064-2081 → `{path, parent?, dirs: [{name, path}], truncated}`（`project.ts:109 listChildDirs`）
 *   · `POST /workspace`            :2083-2133 → 200 `{root, name, workspaceId, registered}`；有会话在跑 409 `{error, code:'busy'}`；越界/不存在 400/404
 *   · `POST /workspaces/unregister` :2135 起（`{workspaceId}`；当前工作区 409）
 *
 * `WorkspaceApi` 做成接口：`data.ts` 的编排只依赖它，判据注入假 api 就能覆盖
 * 「失败」「回执不认」「切不动」这三条最容易漂的路径，不需要 jsdom。
 */
import { ApiError, getJson, postJson } from '../lib/api.ts'

export interface WorkspaceApi {
  loadWorkspace(): Promise<unknown>
  loadWorkspaces(): Promise<unknown>
  listDirs(path: string): Promise<unknown>
  switchTo(root: string): Promise<unknown>
  unregister(workspaceId: string): Promise<unknown>
}

/** 真实现：全是既有薄层函数，端点字面量见文件头。 */
export const workspaceApi: WorkspaceApi = {
  loadWorkspace: () => getJson<unknown>('/workspace'),
  loadWorkspaces: () => getJson<unknown>('/workspaces'),
  // 空 path **不带**查询参数（旧页 `page.js:3524` 的 `path ? '?path=' : ''`）：服务端缺省取第一个允许根。
  // 两个分支各写成字面量开头：`check-web-endpoints` 才能静态认出 `/fs-dirs`（否则整条都算「动态、未覆盖」）。
  listDirs: (path) =>
    path === '' ? getJson<unknown>('/fs-dirs') : getJson<unknown>(`/fs-dirs?path=${encodeURIComponent(path)}`),
  switchTo: (root) => postJson<unknown>('/workspace', { path: root }),
  unregister: (workspaceId) => postJson<unknown>('/workspaces/unregister', { workspaceId }),
}

/** 服务端原话（`ApiError.message` 就是 `{error}` 原文；非 `Error` 才 `String` 化）。 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `（code）` 那一段：有 code 用 code，否则 `HTTP <status>`（旧页 `page.js:3528` 的同款兜底）。 */
export function errorTag(error: unknown): string {
  return error instanceof ApiError ? (error.code ?? `HTTP ${error.status}`) : ''
}

/** 回执形状的统一入口：不是**对象**就 null（数组也不算回执；调用方如实报「回执不认」，不当空态）。 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
