/**
 * **隔离 manager 的父进程客户端**（spec/mods-isolation.md 阶段 1）。
 *
 * 执行全部在子进程里（loader + vm）；父进程只做两件事：
 * ①把请求写成 JSON 行；②把子进程回来的**渲染态帧**镜像进本地 store——surface 照旧订阅它。
 *
 * 阶段 1 的边界：toast/open/prompt/noun 尚未镜像（文档明写）；命令/事件/钩子已异步。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { 调用结果 } from '../sandbox.ts'
import { createModBandStore } from '../store.ts'
import type { ModTreeNode } from '../tree.ts'
import type { 子到父, 隔离帧 } from './protocol.ts'

export interface IsolatedModManagerOptions {
  readonly dir: string
  /** 覆盖 host 入口（缺省：`DALUO_MODS_HOST` 或源码路径）。 */
  readonly host?: string
  readonly workspace?: string
  readonly fsWrite?: 'workspace' | 'deny'
}

export interface IsolatedModManager {
  readonly dir: string
  readonly pid: number | undefined
  readonly 就绪: Promise<void>
  /** 没有 CC mod 的宿主：立即完成。 */
  readonly cc就绪: Promise<void>
  /** 子进程异常退出的原因（undefined = 还活着/正常关闭）。 */
  readonly 退出原因: string | undefined
  readonly 装上: readonly string[]
  readonly 坏掉: readonly { 文件: string; 原因: string }[]
  启动(): Promise<void>
  快照(): readonly string[]
  订阅(f: () => void): () => void
  版本(): number
  树s(): ReadonlyMap<string, ModTreeNode>
  面板s(): ReadonlyMap<string, ModTreeNode>
  状态行s(): readonly string[]
  状态行详情s(): readonly { id: string; 文本: string }[]
  命令s(): ReturnType<ReturnType<typeof createModBandStore>['命令s']>
  命令ids(): readonly string[]
  面板树s(): readonly { id: string; tree: ModTreeNode }[]
  提示s(): readonly string[]
  提示镜像s(): ReturnType<ReturnType<typeof createModBandStore>['提示镜像s']>
  提示详情s(): ReturnType<ReturnType<typeof createModBandStore>['提示详情s']>
  打开s(): ReturnType<ReturnType<typeof createModBandStore>['打开s']>
  mods(): string[]
  prompt请求s(): readonly import('../store.ts').ModPromptRequest[]
  名词事件s(): readonly { 发件: string; 名: string; payload: unknown }[]
  取走名词事件s(): readonly { 发件: string; 名: string; payload: unknown }[]
  取走prompt请求(seq?: number): Promise<readonly import('../store.ts').ModPromptRequest[]>
  事件(id: string, kind: 'press' | 'submit' | 'select', key: string, value?: unknown): Promise<调用结果>
  运行命令(id: string, name: string, args?: string): Promise<调用结果>
  钩子(名: string, payload?: unknown, opts?: { 收当前轮?: (reason: string) => void }): Promise<readonly { id: string; 结果s: readonly unknown[]; 错误?: string }[]>
  关闭(): Promise<void>
}

const 请求超时毫秒 = 30_000

export function createIsolatedModManager(opts: IsolatedModManagerOptions): IsolatedModManager {
  const 商店 = createModBandStore()
  let 子: ChildProcessWithoutNullStreams | undefined
  let 退出原因: string | undefined
  let 已关闭 = false
  let 序号 = 0
  const 名词s: { 发件: string; 名: string; payload: unknown }[] = []
  let 装上: readonly string[] = []
  let 坏掉: readonly { 文件: string; 原因: string }[] = []
  const 待回 = new Map<number, { resolve: (v: { value: unknown; unsupportedPrompt?: boolean }) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  let 就绪resolve: (() => void) | undefined
  let 就绪reject: ((e: Error) => void) | undefined
  const 就绪 = new Promise<void>((resolve, reject) => { 就绪resolve = resolve; 就绪reject = reject })
  // 没人 await 时也不要让未处理拒绝炸掉宿主（surface 会在自己的 await 上看到同一个错误）
  void 就绪.catch(() => {})

  const 应用帧 = (帧: 隔离帧): void => {
    装上 = 帧.装上
    坏掉 = 帧.坏掉
    // 镜像：先清空再灌入（阶段 1 用全量帧；版本会多涨几次，surface 只关心最终态）
    商店.关闭()
    for (const [id, tree] of 帧.树s) 商店.设(id, tree)
    for (const [id, tree] of 帧.面板s) 商店.设面板(id, tree)
    for (const s of 帧.状态s) 商店.设状态(s.id, s.文本)
    for (const c of 帧.命令s) 商店.设命令s(c.id, c.commands)
    for (const b of 帧.坏掉) 商店.记坏(b.文件, b.原因)
    商店.镜像提示s(帧.提示s)
    商店.镜像打开s(帧.打开s)
    商店.镜像prompt请求s(帧.prompt请求s)
  }

  const 拒绝所有 = (e: Error): void => {
    for (const [id, p] of 待回) {
      clearTimeout(p.timer)
      p.reject(e)
      待回.delete(id)
    }
  }

  /**
   * 主机入口：桌面端会先把 host 脚本单独打包成 `mods-host.mjs` 并用 `DALUO_MODS_HOST` 注入绝对路径
   * （main.cjs 是 CJS，`import.meta.url` 为空，不能靠它定位）；CLI/测试走源码默认路径。
   */
  const host = opts.host ?? process.env.DALUO_MODS_HOST ?? (() => {
    const 此处 = typeof import.meta.url === 'string' ? import.meta.url : ''
    if (此处 !== '') return fileURLToPath(new URL('../../../scripts/mods-host.ts', 此处))
    // 兜底：从当前工作目录找（仓内直跑）
    return join(process.cwd(), 'packages', 'core', 'scripts', 'mods-host.ts')
  })()
  const 配置 = {
    dir: opts.dir,
    ...(opts.workspace === undefined ? {} : { workspace: opts.workspace }),
    ...(opts.fsWrite === undefined ? {} : { fsWrite: opts.fsWrite }),
  }
  /**
   * 最小 env（只留路径/临时目录/语言）：不把父进程的 token 等环境变量继承给子进程。
   * `--max-old-space-size` = spec 决策 3 的资源上限。
   */
  const 子环境: NodeJS.ProcessEnv = {}
  for (const k of ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL']) {
    const v = process.env[k]
    if (v !== undefined) 子环境[k] = v
  }
  // 桌面端 `process.execPath` 是 Electron：不加这个开关，子进程会被当成「加载一个 App」而不是跑 Node 脚本
  if (process.versions.electron !== undefined) 子环境.ELECTRON_RUN_AS_NODE = '1'
  子 = spawn(process.execPath, ['--max-old-space-size=256', host, JSON.stringify(配置)], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: 子环境,
  })
  const 进程 = 子!
  进程.stdin.on('error', (e) => {
    // 子进程死后写 pipe 会 EPIPE：不接会以未捕获异常崩掉**父进程**
    const 错 = new Error(`隔离宿主 stdin 失败：${e.message}`)
    退出原因 ??= 错.message
    拒绝所有(错)
  })
  进程.stderr.setEncoding('utf8')
  进程.stderr.on('data', (块: string) => { process.stderr.write(块) })

  const 行 = createInterface({ input: 进程.stdout })
  行.on('line', (文本) => {
    let 帧: 子到父
    try {
      帧 = JSON.parse(文本) as 子到父
    } catch {
      return
    }
    if ('type' in 帧 && 帧.type === 'ready') {
      try { 应用帧(帧.frame) } catch (e) {
        退出原因 ??= `隔离帧不合法：${e instanceof Error ? e.message : String(e)}`
        就绪reject?.(new Error(退出原因))
        return
      }
      就绪resolve?.()
      return
    }
    if ('type' in 帧 && 帧.type === 'frame') {
      应用帧(帧.frame)
      return
    }
    if ('type' in 帧 && 帧.type === 'noun') {
      名词s.push({ 发件: 帧.发件, 名: 帧.名, payload: 帧.payload })
      if (名词s.length > 64) 名词s.splice(0, 名词s.length - 64)
      return
    }
    if ('type' in 帧 && 帧.type === 'fatal') {
      退出原因 = `隔离宿主 fatal：${帧.error}`
      就绪reject?.(new Error(退出原因))
      拒绝所有(new Error(退出原因))
      return
    }
    if ('id' in 帧) {
      const p = 待回.get(帧.id)
      if (p === undefined) return
      clearTimeout(p.timer)
      待回.delete(帧.id)
      if (帧.ok) {
        应用帧(帧.frame)
        p.resolve({ value: 帧.result, ...(帧.未支持提示词 === true ? { unsupportedPrompt: true } : {}) })
      } else {
        p.reject(new Error(帧.error))
      }
    }
  })

  进程.once('exit', (码) => {
    if (!已关闭) 退出原因 ??= `隔离宿主退出（code=${String(码)}）`
    const e = new Error(退出原因)
    就绪reject?.(e)
    拒绝所有(e)
  })
  进程.once('error', (e) => {
    退出原因 ??= `隔离宿主启动失败：${e.message}`
    就绪reject?.(new Error(退出原因))
    拒绝所有(new Error(退出原因))
  })

  /**
   * **显式串行**：子进程逐行同步处理，父侧排队让「并发 1」成为契约（不是偶然），
   * 也避免多个请求各自计时互相抢预算。
   */
  let 队列: Promise<unknown> = Promise.resolve()
  const 请求 = (体: Record<string, unknown>): Promise<{ value: unknown; unsupportedPrompt?: boolean }> => {
    const 任务 = 队列.then(async () => {
      await 就绪
      // 被信号杀死时 exitCode 是 null、signalCode 才非空——用「退出原因」判活
      if (子 === undefined || 退出原因 !== undefined) throw new Error(退出原因 ?? '隔离宿主已退出')
      if (!子.stdin.writable) throw new Error('隔离宿主 stdin 已关闭')
      序号 += 1
      const id = 序号
      return await new Promise<{ value: unknown; unsupportedPrompt?: boolean }>((resolve, reject) => {
        const timer = setTimeout(() => {
          待回.delete(id)
          // **超时 = 宿主失联**：杀掉子进程，别让已判超时的调用继续改父状态
          退出原因 ??= '隔离宿主请求超时（父进程侧 30s 保护）'
          try { 子!.kill('SIGKILL') } catch { /* 已退 */ }
          拒绝所有(new Error(退出原因))
        }, 请求超时毫秒)
        待回.set(id, { resolve, reject, timer })
        子!.stdin.write(`${JSON.stringify({ id, ...体 })}\n`)
      })
    })
    队列 = 任务.then(() => undefined, () => undefined)
    return 任务
  }

  return {
    get pid() { return 子?.pid },
    get 退出原因() { return 退出原因 },
    get 就绪() { return 就绪 },
    get cc就绪() { return Promise.resolve() },
    get 装上() { return 装上 },
    get 坏掉() { return 坏掉 },
    启动: () => 就绪,
    快照: 商店.快照,
    订阅: 商店.订阅,
    版本: 商店.版本,
    树s: 商店.树s,
    面板s: 商店.面板s,
    状态行s: 商店.状态行s,
    状态行详情s: 商店.状态详情s,
    命令s: 商店.命令s,
    命令ids: (): readonly string[] => [...new Set([...装上, ...商店.命令s().map((c) => c.id)])].sort(),
    get dir() { return opts.dir },
    mods: () => [...商店.树s().keys()],
    面板树s: (): readonly { id: string; tree: ModTreeNode }[] =>
      [...商店.面板s().entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, tree]) => ({ id, tree })),
    提示s: 商店.提示s,
    提示镜像s: 商店.提示镜像s,
    提示详情s: 商店.提示详情s,
    打开s: 商店.打开s,
    prompt请求s: 商店.prompt请求s,
    名词事件s: () => [...名词s],
    取走名词事件s: () => {
      const 取 = [...名词s]
      名词s.length = 0
      return 取
    },
    取走prompt请求: async (seq?: number) => {
      const 回 = await 请求({ op: '取走prompt请求', ...(seq === undefined ? {} : { seq }) })
      return 回.value as readonly import('../store.ts').ModPromptRequest[]
    },
    事件: async (id, kind, key, value) => (await 请求({ op: '事件', 名: id, kind, key, ...(value === undefined ? {} : { value }) })).value as 调用结果,
    运行命令: async (id, name, args) => {
      const 回 = await 请求({ op: '运行命令', modId: id, name, ...(args === undefined ? {} : { args }) })
      return 回.value as 调用结果
    },
    钩子: async (名, payload) => (await 请求({ op: '钩子', 名, ...(payload === undefined ? {} : { payload }) })).value as readonly { id: string; 结果s: readonly unknown[]; 错误?: string }[],
    关闭: async () => {
      已关闭 = true
      if (子 !== undefined && 退出原因 === undefined) {
        try {
          await Promise.race([
            请求({ op: '关闭' }),
            new Promise((r) => { setTimeout(r, 1000) }),
          ])
        } catch { /* 已退出 */ }
        try { 子.kill('SIGKILL') } catch { /* 已退 */ }
      }
      商店.关闭()
    },
  }
}
