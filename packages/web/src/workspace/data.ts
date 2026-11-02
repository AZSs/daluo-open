/**
 * 工作区选择器的**编排**（纯逻辑 + 注入式 api）：旧页 `toggleWorkspaceMenu` / `loadPicker` /
 * `choosePicker` / `switchWorkspaceTo` 的行为面（`page.js:1424-1496 / 3498-3549`）。
 *
 * 三条纪律：
 *   1. **失败如实**：读不到就是「读不到：<服务端原话>（code）」，回执不认就是「回执不认」——
 *      绝不折成 `dirs: []` 让界面说「这里没有子目录」（那是把故障画成事实）。
 *   2. `location.reload()` **不藏在纯函数里**：切换成功只回 `{ok: true, reload: true}`，
 *      真正的整页重载由 hook 做（旧页 `page.js:1479/3546` 的语义一样，位置不同）。
 *   3. 文案逐字对旧页：菜单切根失败 `切不过去：…`、picker 选中失败 `切不了：…`、移除失败 `移除失败：…`。
 */
import { errorMessage, errorTag, type WorkspaceApi } from './api.ts'
import {
  menuRows,
  parseDirListing,
  parseSwitchReceipt,
  parseWorkspace,
  parseWorkspaces,
  type DirListing,
  type WorkspaceMenuRow,
} from './model.ts'

export interface MenuLoad {
  rows: WorkspaceMenuRow[]
  /** `''` = 正常；非空 = 如实的一句话（画在菜单里）。 */
  note: string
}

/** 打开菜单：`GET /workspaces` → 菜单行（旧页 `page.js:1430-1475`）。 */
export async function loadMenu(api: WorkspaceApi): Promise<MenuLoad> {
  try {
    const entries = parseWorkspaces(await api.loadWorkspaces())
    if (entries === null) return { rows: [], note: '读不到工作区列表：回执不认' }
    return { rows: menuRows(entries), note: '' }
  } catch (error) {
    return { rows: [], note: `读不到工作区列表：${errorMessage(error)}` }
  }
}

/** 「浏览目录…」的起点：当前工作区根；拿不到就回 `''`（服务端缺省第一个允许根，旧页 page.js:3524 同款）。 */
export async function activeWorkspaceRoot(api: WorkspaceApi): Promise<string> {
  try {
    return parseWorkspace(await api.loadWorkspace())?.root ?? ''
  } catch {
    return ''
  }
}

export interface DirLoad {
  /** `null` = 这一层没读到（失败/回执不认）——**不是**空目录。 */
  listing: DirListing | null
  note: string
}

/** 读一层目录：`GET /fs-dirs?path=`（旧页 `loadPicker` `page.js:3519-3534`）。 */
export async function loadDirs(api: WorkspaceApi, path = ''): Promise<DirLoad> {
  try {
    const listing = parseDirListing(await api.listDirs(path))
    if (listing === null) return { listing: null, note: '读不到：回执不认（HTTP 200）' }
    return { listing, note: '' }
  } catch (error) {
    // 旧页 page.js:3528：`读不到：<error>（<code || HTTP status>）`
    return { listing: null, note: `读不到：${errorMessage(error)}${suffixOf(error)}` }
  }
}

export interface SwitchOutcome {
  ok: boolean
  /** 成功才为 true：整页重载由调用方（hook）执行，纯函数不碰浏览器。 */
  reload: boolean
  note: string
}

/** 菜单里一步切根：`POST /workspace {path}`（旧页 `switchWorkspaceTo` `page.js:1477-1486`）。 */
export async function switchToRoot(api: WorkspaceApi, root: string): Promise<SwitchOutcome> {
  try {
    const receipt = parseSwitchReceipt(await api.switchTo(root))
    // 200 但回执不认：**不 reload**——宁可说「切不过去」，也不假装切好了（重载了就更查不出）
    if (receipt === null) return { ok: false, reload: false, note: '切不过去：回执不认（HTTP 200）' }
    return { ok: true, reload: true, note: '' }
  } catch (error) {
    // 旧页这里**不带 code**（`page.js:1480`：'切不过去：' + (res.j.error || '未知错误')）
    return { ok: false, reload: false, note: `切不过去：${errorMessage(error)}` }
  }
}

/** picker 里「选中此目录」：`POST /workspace {path}`（旧页 `choosePicker` `page.js:3536-3549`）。 */
export async function chooseDir(api: WorkspaceApi, path: string): Promise<SwitchOutcome> {
  if (path === '') return { ok: false, reload: false, note: '' } // 旧页 page.js:3536：还没读到目录就点 = 没反应
  try {
    const receipt = parseSwitchReceipt(await api.switchTo(path))
    if (receipt === null) return { ok: false, reload: false, note: '切不了：回执不认（HTTP 200）' }
    return { ok: true, reload: true, note: '' }
  } catch (error) {
    // 旧页 page.js:3542：`切不了：<error>（<code || HTTP status>）`（两处前缀不同是旧页原样，别统一）
    return { ok: false, reload: false, note: `切不了：${errorMessage(error)}${suffixOf(error)}` }
  }
}

export interface UnregisterOutcome {
  ok: boolean
  note: string
}

/** 菜单「移除登记」：`POST /workspaces/unregister {workspaceId}`（旧页 `page.js:1448-1464`）。 */
export async function unregisterRoot(api: WorkspaceApi, workspaceId: string): Promise<UnregisterOutcome> {
  try {
    await api.unregister(workspaceId)
    return { ok: true, note: '' }
  } catch (error) {
    return { ok: false, note: `移除失败：${errorMessage(error)}` }
  }
}

/** `（code）` 后缀（含前导括号）；非 `ApiError` 没有分类就回空串（旧页 `.catch` 只写 error 原文）。 */
function suffixOf(error: unknown): string {
  const tag = errorTag(error)
  return tag === '' ? '' : `（${tag}）`
}
