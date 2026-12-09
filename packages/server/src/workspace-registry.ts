/**
 * 工作区自动登记（拆 `server.ts` 第 26 刀）：`shouldAutoRegister` / `tempRoots` / `ensureActiveRootRegistered`。
 *
 * **搬运动机**：这三条是一条完整的小事——「当前活动根要不要进注册表」——它**不碰**载体的任何状态，
 * 只读设置与注册表文件；而它连着一次真实事故（见下），值得单独一个文件。
 *
 * **事故背景**（判据为什么这么写，原话保留）：
 * 启动时用的根不一定会被登记，于是它只活在 `activeRoot` 里——用户一切走就再也回不来
 * （实测：切到 proj2 之后 `/workspaces` 只剩 proj2）。自动登记让「打开过的工作区」与菜单一致。
 * 但**临时工作区不该进注册表**（`mkdtemp()` 的目录注定变死根）。第一版只认 `$TMPDIR`，
 * 漏了 `/tmp`（macOS 上那是另一个目录、realpath 后 `/private/tmp`）——本机实测又攒了 4 条。
 * 所以「系统临时目录」在这里是**一组**，`/var/tmp` 不收（按 FHS 它跨重启保留，不属于「注定变死根」那一类）。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { tmpdir } from 'node:os'
import { dirname, sep } from 'node:path'
import { findWorkspaceByRoot, globalWorkspaceRegistryFile, WorkspaceLog, type WorkspaceCreateResult } from '@daluo/core/internal'
import { projectNameOf, realpathOrUndefined } from './project.ts'

/**
 * 自动登记只收**非系统临时目录**里的根。
 *
 * **这条规则是事故换来的**（2026-09-17）：本机真实 `~/.config/daluo/workspaces.jsonl` 里攒了
 * **143 个 `daluo-status-*` 死根**，全是测试拿 `mkdtemp()` 起的服务 + `GET /sessions?grouped=1`
 * 自动登记活动根攒出来的 —— 临时目录登进注册表**注定**变死根（目录随测试消失），
 * 而它会把侧栏铺成一屏「（目录不在了）」。所以：**注册表只在工作区里收持久目录**，
 * 临时根照旧能用（会话、切根都正常），只是**不留档**。
 *
 * 纯函数、显式入参（`tmpRoots` 由调用方 realpath 后传），判据直接喂两种输入。
 *
 * **2026-09-18 补**：入参从「一个 tmpRoot」改成**一组**，因为 `$TMPDIR` 与 `/tmp` 是**两个不同的目录**
 * （macOS 上 `tmpdir()` 给 `/var/folders/…/T`，而 `/tmp` 是 `/private/tmp`）。只认前者时，
 * `daluo serve --cwd /tmp/x` 这种自己起的临时工作区照样进注册表——**本机实测又攒了 4 条**
 * （`/private/tmp/daluo-{dock,git,planchip,nochip}-ws`，全是我活体验证的脚手架目录）。
 * 事故当年的样本恰好是 `mkdtemp()`（走 `$TMPDIR`），所以判据一直绿：**样本只覆盖了半个形状**。
 */
export function shouldAutoRegister(root: string, tmpRoots: readonly string[] | undefined): boolean {
  if (tmpRoots === undefined || tmpRoots.length === 0) return true
  return !tmpRoots.some((t) => {
    if (t === '') return false
    const withSep = t.endsWith(sep) ? t : t + sep
    return root === t || root.startsWith(withSep)
  })
}

/**
 * 系统临时目录（**复数**）：`$TMPDIR`（`tmpdir()` 的口径，测试的 `mkdtemp()` 落在这里）
 * **加上** `/tmp` —— 后者在 macOS 上是另一个目录（realpath 后 `/private/tmp`），
 * 自起的临时工作区（`--cwd /tmp/...`）都落在那里。
 *
 * `/var/tmp` **不收进来**：按 FHS 它跨重启保留，不属于「注定变死根」的那一类。
 */
export async function tempRoots(): Promise<string[]> {
  const out: string[] = []
  for (const p of [tmpdir(), '/tmp']) {
    const real = await realpathOrUndefined(p)
    if (real !== undefined && !out.includes(real)) out.push(real)
  }
  return out
}

/**
 * 给新登记的工作区挑一个**全局唯一**的显示名（GitHub #147）。
 *
 * 缺省仍是 basename；同一 basename 已存在时用 `same (父目录名)` 区分，仍撞再加 `(2)/(3)…`。
 * 标题唯一是 `foldWorkspaceEvent` 的硬约束——这里负责在调用 `create` 前消解冲突，
 * 不能把用户一次合法的目录切换变成 500。
 */
export function uniqueWorkspaceTitle(
  workspaces: readonly { readonly title: string }[],
  root: string,
): string {
  const 已用 = new Set(workspaces.map((w) => w.title))
  const 基础 = projectNameOf(root).trim() || root
  if (!已用.has(基础)) return 基础
  const 父 = projectNameOf(dirname(root)).trim() || root
  const 带父 = `${基础} (${父})`
  if (!已用.has(带父)) return 带父
  for (let n = 2; ; n++) {
    const 候选 = `${基础} (${String(n)})`
    if (!已用.has(候选)) return 候选
  }
}

/**
 * 同一份注册表文件的**进程内可重入写链**。所有会改注册表的入口都必须走这里：
 * 四条工作区写路由、`GET /workspaces` 与 `GET /sessions` 的自动登记。
 *
 * 为什么不用各模块自己的 promise 队列：它们在同一个进程里，却看不到彼此的队列；
 * 自动登记插进 rename 的「预判重名 → 写入」之间，会把本该 409 的重名冒成 500（GitHub #146 复审）。
 * 可重入：外层持锁时再调 `ensureActiveRootRegistered` 不能自己等自己。
 */
const 写链 = new Map<string, Promise<unknown>>()
const 当前写上下文 = new AsyncLocalStorage<ReadonlySet<string>>()
export function withWorkspaceWrite<T>(file: string, task: () => Promise<T>): Promise<T> {
  const 已持 = 当前写上下文.getStore()
  if (已持?.has(file) === true) return task()
  const 执行 = async (): Promise<T> => {
    const 集 = new Set(已持 ?? [])
    集.add(file)
    return 当前写上下文.run(集, task)
  }
  const 前 = 写链.get(file) ?? Promise.resolve()
  const run = 前.then(执行, 执行)
  const tail = run.then(() => undefined, () => undefined)
  写链.set(file, tail)
  void tail.then(() => { if (写链.get(file) === tail) 写链.delete(file) })
  return run
}

/**
 * 登记一个工作区；**标题冲突时重新读最新注册表再试**（GitHub #147 的并发窗口）。
 *
 * `uniqueWorkspaceTitle` 的读取在 `WorkspaceLog.create` 的锁外：两个进程/两个请求同时登记同名根时，
 * 可能都选中同一个标题，后到者被 fold 拒。这里只在「title 已被占用」上重试；其他错误原样抛，
 * 不把真正的坏账本/坏路径吞成一次重试。
 */
export async function createWorkspaceWithUniqueTitle(
  file: string,
  root: string,
): Promise<WorkspaceCreateResult> {
  let 最后错误: Error | undefined
  for (let 尝试 = 0; 尝试 < 32; 尝试++) {
    const log = await WorkspaceLog.restore(file)
    const existing = findWorkspaceByRoot(log.state, root)
    if (existing !== undefined) {
      return { workspaceId: existing.workspaceId, root: existing.root, title: existing.title, created: false }
    }
    const 尝试标题 = uniqueWorkspaceTitle(log.state.workspaces, root)
    try {
      return await log.create({ root, title: 尝试标题 })
    } catch (error) {
      最后错误 = error instanceof Error ? error : new Error(String(error))
      // 不用错误文案正则判冲突：重读盘上最新态，只有「同 root 已被别人登记」或
      // 「刚选的标题已被别人占用」才是可重试的并发冲突；坏账本/坏路径原样抛。
      const 最新 = await WorkspaceLog.restore(file).catch(() => undefined)
      if (最新 === undefined) throw 最后错误
      const 已登记 = findWorkspaceByRoot(最新.state, root)
      if (已登记 !== undefined) {
        return { workspaceId: 已登记.workspaceId, root: 已登记.root, title: 已登记.title, created: false }
      }
      if (!最新.state.workspaces.some((w) => w.title === 尝试标题)) throw 最后错误
    }
  }
  throw 最后错误 ?? new Error(`登记工作区失败：${root}`)
}

/**
 * 把**当前活动根**补进工作区登记表（幂等：`WorkspaceLog.create` 对同 root 不重复写）。
 *
 * 为什么需要：启动时用的根（`--cwd`/设置/cwd 决定的那个）**不一定会被登记**，
 * 于是它只活在 `activeRoot` 里——用户一旦切到别的项目，菜单/侧栏里就再也找不到它了
 * （实测：切换到 proj2 之后 `/workspaces` 只剩 proj2，回不去）。自动登记让「打开过的工作区」
 * 与菜单一致，也让「切回去」永远可行。
 *
 * `configDir` 是**注入口**（同 `DaluoServerOptions.configHome`）：测试不注入的话，这一句写的
 * 就是用户真实的注册表——上面那条事故的机制正是它。
 */
export async function ensureActiveRootRegistered(root: string, configDir: string): Promise<void> {
  try {
    const real = await realpathOrUndefined(root)
    if (real === undefined) return
    if (!shouldAutoRegister(real, await tempRoots())) return
    const file = globalWorkspaceRegistryFile(configDir)
    await withWorkspaceWrite(file, () => createWorkspaceWithUniqueTitle(file, real))
  } catch {
    // 登记失败不该拦住列工作区（它是便利，不是真相）：列表照旧
  }
}
