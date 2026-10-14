/**
 * **工作区文件变更订阅**（`G2-40`，spec/file-watch.md）。
 *
 * **要解决什么**：文件在磁盘上变了，而**页面不知道**。今天唯一的探针是「会话事件来了就主动
 * 再看一眼」（`page.js` 的 `scheduleVersionProbe`）—— 它只覆盖「**模型**动了文件」这一种原因；
 * 用户在编辑器里存盘、后台进程写产物、`git checkout` 换分支，页面只能一直显示旧内容。
 * 上游（opencode `sandbox-server/src/modules/file-system.ts:390-470`，见
 * `.scratch/agent-gap-research/I-sandbox-stack.md` §2.3）给的是同一件事：**真需要的是「磁盘变了」这个事实本身**。
 *
 * **形态**（三件，缺一件就不成立）：
 * ① **一个根一条 OS 监听**，多个订阅者扇出 —— 订阅者各有各的 `taskId` 与**自己的 seq 游标**
 *    （断线重连 = 按 seq 续取；取不到就如实报「断档」，不假装补齐）；
 * ② **去抖**：一个根一把定时器，最后一个原始事件之后静默 `debounceMs` 才发 —— 一次保存
 *    macOS 能给来 4~8 个事件、`npm install` 更是一串，逐条转发等于把抖动原样灌给前端；
 * ③ **忽略清单**：`.git`/`node_modules`/… 的抖动在**盘面**就掐掉，不让它进待定表。
 */
import { readdirSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs'
import { basename, join, sep } from 'node:path'

/** 一条变更（投递给订阅者的形状）。 */
export interface 文件变更 {
  /** 订阅内**单调递增**；断线重连按它续取。 */
  seq: number
  /** 这条变更属于哪个任务（订阅时给的隔离键，原样带回 —— 多订阅者别串台）。 */
  taskId: string
  /** 相对根的 posix 路径；`''` = 「根上有事但平台没给出名字」（见 §未命名事件）。 */
  path: string
  /** 磁盘上**现在**是这样：`change` = 在（新出现的也算）、`unlink` = 不在了。 */
  kind: 'change' | 'unlink'
  at: number
}

/** 盘面级的固定过滤（每个订阅者一视同仁）：这些目录的抖动对**任何**消费方都没有信息量。 */
export const 缺省忽略: readonly string[] = ['.git', 'node_modules', '.venv', 'target', '.daluo', '*.class', '*.tmp-*', '.DS_Store']

/** 一条相对路径是否落在清单里（**按段**匹配，`*` 是段内通配）。 */
export function 被忽略(相对路径: string, 忽略清单: readonly string[]): boolean {
  if (相对路径 === '') return false
  const 段们 = 相对路径.split('/')
  return 忽略清单.some((模式) => 段们.some((段) => 段匹配(段, 模式)))
}

function 段匹配(段: string, 模式: string): boolean {
  if (!模式.includes('*')) return 段 === 模式
  const 源 = 模式.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${源}$`).test(段)
}

/** 平台分隔符 → posix（`fs.watch` 在 Windows 上给的是反斜杠）。 */
export function 转posix(路径: string): string {
  return sep === '/' ? 路径 : 路径.split(sep).join('/')
}

/** 一个目录监听句柄：盘面怎么实现的（`mode`）、以及它**没看全**什么（`truncated`）。 */
export interface 目录监听 {
  close(): void
  /** `递归` = 一条 OS 监听盖住整棵树；`逐目录` = 递归不可用时每层一条（Linux 老内核对递归报 ENOSYS/EINVAL）。 */
  mode: '递归' | '逐目录'
  /** 实际挂了几条 OS 监听（逐目录模式下就是目录数）——**如实可观测**，不是内部细节。 */
  dirs: number
  /** 逐目录模式撞上目录数上限 ⇒ `true`（那部分子树的变更**收不到**，消费方据此知道要退回轮询）。 */
  truncated: boolean
}

/** 盘面适配器（可注入：判据用假的驱动去抖与扇出，不必跟内核时序赛跑）。 */
export type 起监听 = (根: string, 收到: (相对路径: string) => void, 忽略: readonly string[]) => 目录监听

/** 逐目录模式的目录数上限：超了就标 `truncated`，不静默挂上万条监听把 inotify 用光。 */
export const 目录监听上限 = 1024

/**
 * 真实适配器：**优先递归**（Node ≥ 22 在 macOS/Windows/Linux 都支持），不可用才退回逐目录。
 *
 * 退回分支**不是死代码**：递归监听在内核/文件系统不支持时报 `ENOSYS`/`EINVAL`/`EPERM`
 * （网络盘、老内核、容器里的怪挂载都见过），那时逐目录是这个功能唯一的活路。
 */
export function 真实监听(根: string, 收到: (相对路径: string) => void, 忽略: readonly string[]): 目录监听 {
  try {
    // **macOS 递归监听起手必报一条伪事件**：`filename === basename(根)`（Node 的 FSEvents 后端
    // 把「被监听的根自己」也算一次；实测 `RAW change "probe-pA2vAj"`，随后才是真路径）。
    // 它不带任何内容信息、每次订阅都响一次 ⇒ 在**这一层**掐掉，不让它变成一条假变更。
    // 代价（如实记）：根下真有一个与根同名的条目时，它的第一条事件会被当成这条伪事件丢掉 ——
    // 那一次保存仍会由随后的 `change` 事件补齐（同一次保存几乎总有多条）。
    const 根名 = basename(根)
    const w = fsWatch(根, { recursive: true, persistent: false }, (_事件, 名) => {
      const 相对 = 名 === null || 名 === undefined ? '' : 转posix(String(名))
      if (相对 === 根名) return
      收到(相对)
    })
    return { close: () => w.close(), mode: '递归', dirs: 1, truncated: false }
  } catch {
    return 逐目录监听(根, 收到, 忽略)
  }
}

function 逐目录监听(根: string, 收到: (相对路径: string) => void, 忽略: readonly string[]): 目录监听 {
  const 监听们 = new Map<string, FSWatcher>()
  let truncated = false
  const 挂 = (相对: string): void => {
    if (监听们.size >= 目录监听上限) { truncated = true; return }
    try {
      const w = fsWatch(join(根, 相对), { persistent: false }, (_事件, 名) => {
        const 名相对 = 名 === null || 名 === undefined ? '' : 转posix(String(名))
        const 子 = 相对 === '' ? 名相对 : `${相对}/${名相对}`
        收到(子)
        // 新目录要补监听（否则 `mkdir -p a/b` 之后 a/b 里的改动收不到）——**只补这一层**，
        // 递归发现交给下一次事件（每次事件一次 readdir，代价与目录增删同阶）。
        if (子 !== '' && !被忽略(子, 忽略)) 补(子)
      })
      监听们.set(相对, w)
    } catch { /* 目录没了/没权限：跳过（下一次事件或下一次遍历再说） */ }
  }
  const 补 = (相对: string): void => {
    if (监听们.has(相对)) return
    let 是目录 = false
    try { 是目录 = statSync(join(根, 相对)).isDirectory() } catch { 是目录 = false }
    if (!是目录) return
    挂(相对)
    for (const 子 of 列子目录(join(根, 相对))) 补(相对 === '' ? 子 : `${相对}/${子}`)
  }
  补('')
  return {
    close: () => { for (const w of 监听们.values()) { try { w.close() } catch { /* 已关 */ } } 监听们.clear() },
    mode: '逐目录',
    get dirs() { return 监听们.size },
    get truncated() { return truncated },
  }
}

/** 列一层子目录（**不跟随软链**：跟随就是环，环就是挂死；`withFileTypes` 的 isDirectory 对软链天然为 false）。 */
function 列子目录(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

/** 订阅参数。 */
export interface 订阅参数 {
  root: string
  /** 隔离键（本仓用会话名）：投递出去的每条变更都原样带着它。 */
  taskId: string
  /**
   * **投递**侧的忽略清单（缺省 = {@link 缺省忽略}）。
   * 注意：缺省忽略那几条在**盘面**就掐掉了 —— 这里加长的清单只影响**这个订阅者**收到的内容，
   * 收窄的清单**拿不回**盘面已掐掉的那些（想连 `.git` 一起看是另一件事，没有消费方要求前不做）。
   */
  ignores?: readonly string[]
  /** 静默窗口（ms）：最后一个原始事件之后安静这么久才投递。缺省 300（与上游 chokidar `awaitWriteFinish` 同档）。 */
  debounceMs?: number
}

/** 一次取增量的结果：`断档` 为真表示「你要的起点已经从保留窗口里滑出去了」，调用方应整块重取。 */
export interface 取增量 {
  events: 文件变更[]
  断档: boolean
  /** 当前水位（下一次 `since` 传它即可）。 */
  seq: number
  mode: '递归' | '逐目录'
  dirs: number
  truncated: boolean
}

export interface 订阅句柄 {
  readonly taskId: string
  /** 按 seq 取增量（`since` 缺省 0 = 从头；只在保留窗口内）。 */
  取(since?: number): 取增量
  /** 实时投递；返回退订函数。 */
  on(收到: (e: 文件变更) => void): () => void
  /** 观测面：这个订阅挂了几条 OS 监听（共享同一个根的订阅者不会各挂一条）。 */
  状态(): { root: string; dirs: number; mode: '递归' | '逐目录'; truncated: boolean; 订阅者数: number }
  close(): void
}

/** 每个订阅自己的保留窗口（条数）：够断线重连续上，又不会把整棵树的变更史留在内存里。 */
export const 订阅保留条数 = 512
/** 缺省静默窗口（ms）。 */
export const 缺省去抖毫秒 = 300

interface 内部订阅 {
  taskId: string
  ignores: readonly string[]
  seq: number
  保留: 文件变更[]
  监听者们: Set<(e: 文件变更) => void>
  活: boolean
}

interface 根状态 {
  root: string
  监听: 目录监听
  订阅者们: Set<内部订阅>
  待定: Set<string>
  定时器: ReturnType<typeof setTimeout> | undefined
  去抖毫秒: number
}

/**
 * 订阅集：按 **根** 复用盘面监听（N 个订阅者 = 1 条 OS 监听），按订阅扇出去抖后的变更。
 */
export class 文件订阅集 {
  readonly #根们 = new Map<string, 根状态>()
  readonly #起监听: 起监听
  readonly #缺省去抖: number
  #已关 = false

  constructor(选项: { watch?: 起监听; debounceMs?: number } = {}) {
    this.#起监听 = 选项.watch ?? 真实监听
    this.#缺省去抖 = 选项.debounceMs ?? 缺省去抖毫秒
  }

  订阅(参数: 订阅参数): 订阅句柄 {
    if (this.#已关) throw new Error('订阅集已关闭')
    const 去抖毫秒 = 参数.debounceMs ?? this.#缺省去抖
    const 状态 = this.#根们.get(参数.root) ?? this.#建根(参数.root, 去抖毫秒)
    const 订: 内部订阅 = { taskId: 参数.taskId, ignores: 参数.ignores ?? 缺省忽略, seq: 0, 保留: [], 监听者们: new Set(), 活: true }
    状态.订阅者们.add(订)
    return {
      taskId: 参数.taskId,
      取: (since = 0) => {
        const 保留 = 订.保留
        const 最早 = 保留.length === 0 ? 订.seq + 1 : 保留[0]!.seq
        /**
         * 断档两档，都得报（如实记在 spec）：①起点**滑出**保留窗口（`since + 1 < 最早`）；
         * ②起点**在我的水位之前**（`since > 订.seq`）——seq 是**订阅内**的游标，
         * 重连 = 新订阅（水位从 0 起）⇒ 旧游标在这里无意义，除了「正好等于我的水位」，
         * 一律报断档让调用方整块重取，**不假装跨订阅能续上**。
         */
        const 断档 = since + 1 < 最早 || since > 订.seq
        return {
          events: 保留.filter((e) => e.seq > since),
          断档,
          seq: 订.seq,
          mode: 状态.监听.mode,
          dirs: 状态.监听.dirs,
          truncated: 状态.监听.truncated,
        }
      },
      on: (收到) => {
        订.监听者们.add(收到)
        return () => { 订.监听者们.delete(收到) }
      },
      状态: () => ({ root: 状态.root, dirs: 状态.监听.dirs, mode: 状态.监听.mode, truncated: 状态.监听.truncated, 订阅者数: 状态.订阅者们.size }),
      close: () => { 退订(状态, 订); this.#若空了就收(状态) },
    }
  }

  /** 已建了几个根（= 几条盘面监听）。 */
  根数(): number { return this.#根们.size }

  close(): void {
    this.#已关 = true
    for (const 状态 of this.#根们.values()) {
      if (状态.定时器 !== undefined) clearTimeout(状态.定时器)
      状态.监听.close()
      状态.订阅者们.clear()
    }
    this.#根们.clear()
  }

  #建根(root: string, 去抖毫秒: number): 根状态 {
    // 先挂监听再建状态：回调闭包引用的是 `let 状态`（盘面回调是异步的，赋值一定先发生；
    // 测试里的假监听**可能同步**回调，所以 `#收到` 只碰 `状态` 自己、不碰 `状态.监听`）。
    let 状态: 根状态
    const 监听 = this.#起监听(root, (相对) => this.#收到(状态, 相对), 缺省忽略)
    状态 = { root, 监听, 订阅者们: new Set(), 待定: new Set(), 定时器: undefined, 去抖毫秒 }
    this.#根们.set(root, 状态)
    return 状态
  }

  /** 盘面来了一个事件：盘面级过滤 → 记待定 → 重置静默窗口。 */
  #收到(状态: 根状态, 相对: string): void {
    if (相对 !== '' && 被忽略(相对, 缺省忽略)) return
    状态.待定.add(相对)
    if (状态.定时器 !== undefined) clearTimeout(状态.定时器)
    状态.定时器 = setTimeout(() => { void this.#静默到了(状态) }, 状态.去抖毫秒)
  }

  async #静默到了(状态: 根状态): Promise<void> {
    状态.定时器 = undefined
    const 待定 = [...状态.待定]
    状态.待定.clear()
    if (待定.length === 0) return
    const at = Date.now()
    for (const 相对 of 待定) {
      const kind: 文件变更['kind'] = 相对 !== '' && !存在(join(状态.root, 相对)) ? 'unlink' : 'change'
      for (const 订 of 状态.订阅者们) {
        if (!订.活) continue
        if (相对 !== '' && 被忽略(相对, 订.ignores)) continue
        投递(订, { seq: 订.seq + 1, taskId: 订.taskId, path: 相对, kind, at })
      }
    }
  }

  #若空了就收(状态: 根状态): void {
    if (状态.订阅者们.size > 0 || !this.#根们.get(状态.root)) return
    if (状态.定时器 !== undefined) clearTimeout(状态.定时器)
    状态.监听.close()
    this.#根们.delete(状态.root)
  }
}

function 退订(状态: 根状态, 订: 内部订阅): void {
  订.活 = false
  状态.订阅者们.delete(订)
}

function 投递(订: 内部订阅, e: 文件变更): void {
  订.seq = e.seq
  订.保留.push(e)
  if (订.保留.length > 订阅保留条数) 订.保留.splice(0, 订.保留.length - 订阅保留条数)
  for (const 收到 of [...订.监听者们]) {
    try { 收到(e) } catch { /* 一个订阅者的回调炸了不该带走别人 */ }
  }
}

function 存在(path: string): boolean {
  try { statSync(path); return true } catch { return false }
}
