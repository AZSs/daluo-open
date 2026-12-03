/**
 * **mod 发现与加载**（`X-03`，spec/mods.md 决策 5）。
 *
 * **破坏性（2026-12-01）**：不再从 `<configHome>/mods` 扫散文件。入口是**插件包**：
 * - root 自身有 manifest（`.claude-plugin/plugin.json` 或 `plugin.json`）→ root 是一个包；
 * - 否则扫 root 下一层带 manifest 的目录，每个是一个包；
 * - 包内 `mods` / `hooks.json modules` 声明优先；没声明就发现包根目录的源码文件。
 *
 * 三条纪律不变：只有 register 的才算 mod；坏一个不拖垮别人；没有包 ⇒ 空（常态）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'

import { 编译Cc入口 } from './cc/compile.ts'
import { 启动CcMod, type CcFacts, type CcRuntime } from './cc/runtime.ts'
import { MOD_SOURCE_EXTENSIONS, 编译mod入口 } from './compile.ts'
import { 发现插件包s, 读插件包, type PluginPackage } from './packages.ts'
import { createModBandStore, type ModBandStore, type 提示命令 } from './store.ts'
import { 读命令md } from './command-md.ts'
import { 跑mod, type ModInstance } from './sandbox.ts'

export { MOD_SOURCE_EXTENSIONS }

import { 诊断单行 } from './diagnostics.ts'

function 单行原因(s: string, max = 300): string {
  return 诊断单行(s, max)
}

export interface 加载结果 {
  商店: ModBandStore
  实例s: Map<string, ModInstance>
  装上: string[]
  坏掉: { 文件: string; 原因: string }[]
  /** 本轮真实产出的 id（装上 + 坏掉 + 命令面包名）：热重载存活集只能来自它。 */
  本次ids: string[]
  /** CC 社区 modules 的运行时（hooks.json 的 modules；不走自有 vm 沙箱）。 */
  ccs: Map<string, CcRuntime>
  /** classic shell hooks（hooks.json 的 hooks，type=command）。 */
  shell钩子s: readonly { 事件: string; 命令: string; 超时秒?: number; asyncRewake?: boolean; 包根: string }[]
  /** 等所有 CC 运行时启动完成（失败记进坏掉）。 */
  cc就绪: Promise<void>
  /** 还在启动的 CC 数（>0 时事件派发要等）。 */
  cc待启数: () => number
  /** 清掉所有宿主定时器（manager.dispose 用）。 */
  清定时器?: () => void
}

/** 包根目录下、直接属于该包的源码文件（不递归）。 */
function 包内源码s(dir: string): string[] {
  try {
    return readdirSync(dir)
      .sort()
      .map((f) => join(dir, f))
      .filter((p) => {
        if (!MOD_SOURCE_EXTENSIONS.some((ext) => p.endsWith(ext))) return false
        try { return statSync(p).isFile() } catch { return false }
      })
  } catch {
    return []
  }
}

export function 加载mods(input: {
  dir: string
  /** mod 的 `$.fs` 基点（工作区根）；缺省 = `$.fs` 不可用。 */
  workspace?: string
  日志?: (level: 'log' | 'warn' | 'error', 文本: string) => void
  /** `$.turn.abort` 的宿主动作（manager 逐帧传入）。 */
  收当前轮?: (reason: string) => void
  /** `$.fs` 写权限档（AC-41）：缺省可写工作区；`deny` = 只读。 */
  fsWrite?: 'workspace' | 'deny'
  /** 复用既有 store（热重载用：订阅者与快照缓存不能换对象）。 */
  商店?: ModBandStore
  /** CC 桥需要的事实（session/usage 等；缺省给安全默认）。 */
  ccFacts?: CcFacts
  /** CC 请求重绘（blit/invalidate）；由 manager 注入。 */
  cc请求重绘?: (id: string) => void
  /** `$.process.run` 的命令白名单（argv[0] 的 basename）。 */
  ccProcessAllow?: readonly string[]
  /** 跨 mod noun 广播（AC-38）：定时回调帧里产生的事件交给 manager 转发。 */
  广播名词?: (发送者: string, 事件s: readonly { 名: string; payload: unknown }[]) => void
}): 加载结果 {
  const 商店 = input.商店 ?? createModBandStore()
  const 实例s = new Map<string, ModInstance>()
  const 装上: string[] = []
  const 定时器s = new Map<string, ReturnType<typeof setTimeout>>()
  const 坏掉: { 文件: string; 原因: string }[] = []
  /** 本轮真实产出的 id（装上 + 坏掉 + 命令面包名）：热重载的存活集只能来自它。 */
  const 本次ids: string[] = []
  const 原日志 = input.日志 ?? ((level: 'log' | 'warn' | 'error', 文本: string) => { if (level !== 'log') console.warn(文本) })
  const 日志 = (level: 'log' | 'warn' | 'error', 文本: string): void => 原日志(level, 诊断单行(文本))
  const store根 = join(input.dir, '.daluo-store')
  const 工作区 = input.workspace
  /** 写权限档（AC-41）：非法值 **fail-closed** 当只读，并出声（不静默变成可写）。 */
  const 写档 = ((): 'workspace' | 'deny' => {
    if (input.fsWrite === undefined || input.fsWrite === 'workspace') return 'workspace'
    if (input.fsWrite === 'deny') return 'deny'
    日志('warn', `未知的 fsWrite 档：${String(input.fsWrite)}，按只读处理`)
    return 'deny'
  })()
  const 越界相对 = (相对: string): boolean => 相对 === '..' || 相对.startsWith(`..${sep}`) || isAbsolute(相对)
  const 在区内 = (p: string): string => {
    if (工作区 === undefined || 工作区 === '') throw new Error('mods 没有工作区，$.fs 不可用')
    if (typeof p !== 'string' || p === '' || isAbsolute(p)) throw new Error('$.fs 路径必须是工作区相对路径')
    const abs = resolve(工作区, p)
    if (越界相对(relative(工作区, abs))) throw new Error('$.fs 路径越界')
    return abs
  }
  /** 真实路径复检：工作区里的 symlink 指向外面时，词法检查通过、写读会落到区外。 */
  const 真路径 = (abs: string, 允许不存在 = false): string => {
    const 区 = realpathSync(工作区!)
    const 复检 = (real: string): string => {
      if (越界相对(relative(区, real))) throw new Error('$.fs 路径越界')
      return real
    }
    try {
      return 复检(realpathSync(abs))
    } catch (e) {
      if (!允许不存在) throw e
      const 父 = dirname(abs)
      const 真父 = 父 === abs ? 父 : realpathSync(父)
      return 复检(join(真父, basename(abs)))
    }
  }
  const fsHost = (op: string, p: string, text?: string): string => {
    const abs = 在区内(p)
    if (op === 'exists') {
      if (!existsSync(abs)) return ''
      // 指向区外的 symlink 当「不存在」处理（查询不该把区外路径暴露成 true）
      try { return 真路径(abs) === '' ? '' : '1' } catch { return '' }
    }
    if (op === 'list') {
      const real = 真路径(abs)
      return JSON.stringify(readdirSync(real).sort().slice(0, 200))
    }
    if (op === 'read') {
      const real = 真路径(abs)
      // 先看大小再读：超大文件在拒绝前不该先吃满内存
      if (statSync(real).size > 262_144) throw new Error('$.fs 读文件超过 262144 字节')
      const buf = readFileSync(real)
      if (buf.length > 262_144) throw new Error('$.fs 读文件超过 262144 字节')
      return buf.toString('utf8')
    }
    if (op === 'stat') {
      const st = statSync(真路径(abs))
      return JSON.stringify({ size: st.size, isFile: st.isFile(), isDirectory: st.isDirectory() })
    }
    if (op === 'write') {
      if (写档 === 'deny') throw new Error('工作区写权限已关闭（只读档）')
      // **写路径永不跟随符号链接**：末段悬空 symlink 会在区外创建文件（AC-41 验收 P1）
      try {
        if (lstatSync(abs).isSymbolicLink()) throw new Error('$.fs 不跟随符号链接写入')
      } catch (e) {
        if (e instanceof Error && e.message.includes('不跟随符号链接')) throw e
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
      const body = text ?? ''
      // 读按字节、写也按字节（按字符会把 262144 个 CJK 写成 ~786KB，读不回来）
      const 字节 = Buffer.byteLength(body, 'utf8')
      if (字节 > 262_144) throw new Error('$.fs 写文件超过 262144 字节')
      writeFileSync(真路径(abs, true), body, 'utf8')
      return ''
    }
    throw new Error(`$.fs 不认识的操作：${op}`)
  }

  const 包s: PluginPackage[] = []
  try {
    readdirSync(input.dir)
  } catch (e) {
    if (existsSync(input.dir)) {
      日志('warn', `mods 目录读不了（按没有 mod 继续）：${e instanceof Error ? e.message : String(e)}`)
    }
    return { 商店, 实例s, 装上, 坏掉, 本次ids, ccs: new Map(), shell钩子s: [], cc就绪: Promise.resolve(), cc待启数: () => 0 }
  }
  const 收扫描 = (scan: ReturnType<typeof 发现插件包s>): void => {
    for (const b of scan.bad) {
      const 原因 = 单行原因(`插件包坏了：${b.reason}`)
      坏掉.push({ 文件: 诊断单行(basename(b.dir)), 原因 })
      商店.记坏(basename(b.dir), 原因)
      日志('warn', `插件包 ${b.dir} 加载失败：${原因}`)
    }
    包s.push(...scan.packages)
  }
  try {
    const 根 = 读插件包(input.dir)
    if (根 !== undefined) {
      包s.push(根)
      日志('log', `root 自身是插件包（${根.name}）：其子目录不再作为插件包扫描`)
    } else {
      收扫描(发现插件包s(input.dir))
    }
  } catch (e) {
    // **坏 root manifest 不能拖垮子包**（对抗验收 P2）：root 记坏，子目录照常发现
    const 原因 = 单行原因(`插件包扫描失败：${e instanceof Error ? e.message : String(e)}`)
    坏掉.push({ 文件: 诊断单行(basename(input.dir)), 原因 })
    商店.记坏(basename(input.dir), 原因)
    日志('warn', 原因)
    try { 收扫描(发现插件包s(input.dir)) } catch { /* 子包扫描自己也坏就到此为止 */ }
  }
  const 清定时器 = (): void => { for (const t of 定时器s.values()) clearTimeout(t); 定时器s.clear() }
  const shell钩子s: { 事件: string; 命令: string; 超时秒?: number; asyncRewake?: boolean; 包根: string }[] = []
  const ccs = new Map<string, CcRuntime>()
  const cc计数 = { n: 0 }
  const cc任务s: Promise<void>[] = []
  if (包s.length === 0) return { 商店, 实例s, 装上, 坏掉, 本次ids, ccs, shell钩子s, cc就绪: Promise.resolve(), cc待启数: () => 0, 清定时器 }

  const 已用id = new Set<string>()
  /** 包名 → 命令面 id：两个包同名时**保留第一个**并告警（不许后一个静默覆盖） */
  const 命令包名 = new Set<string>()
  const 装一个 = (pkg: PluginPackage, 文件: string): void => {
    let id = basename(文件)
    if (已用id.has(id)) id = `${pkg.name}/${id}`
    // 同名包 + 同 basename 仍可能撞：加序号直到唯一（否则后装的会覆盖前者的实例/树）
    let n = 2
    const 基 = id
    while (已用id.has(id)) { id = `${基}~${String(n)}`; n += 1 }
    已用id.add(id)
    // 热重载：先清这个 id 的旧面，再按本轮产出重建（不再报树/编译失败/不 register 都不会留残骸）
    商店.设(id, undefined)
    商店.设面板(id, undefined)
    商店.设状态(id, undefined)
    商店.设命令s(id, {})

    let 编译后: string
    try {
      if (!statSync(文件).isFile()) return
      // 入口打包：相对 import 内联；包外/symlink 逃逸与裸模块在编译期判定
      编译后 = 编译mod入口(文件, pkg.dir)
    } catch (e) {
      const 原因 = 单行原因(`编译失败：${e instanceof Error ? e.message : String(e)}`)
      坏掉.push({ 文件: 诊断单行(id), 原因 })
      本次ids.push(id)
      商店.记坏(id, 原因)
      日志('warn', `mod ${id} 加载失败：${原因}`)
      return
    }

    const store文件 = join(store根, `${id.replace(/[\\/]/g, '__')}.json`)
    let 初始store = '{}'
    try {
      if (existsSync(store文件)) {
        const raw = readFileSync(store文件, 'utf8')
        if (raw.length <= 65_536) {
          JSON.parse(raw)
          初始store = raw
        }
      }
    } catch {
      日志('warn', `mod ${id} 的 store 读不了（按空 store 继续）`)
    }
    let 上次store = ''
    const r = 跑mod(编译后, {
      设状态带: (tree) => 商店.设(id, tree),
      设面板: (tree) => 商店.设面板(id, tree),
      设状态行: (文本) => 商店.设状态(id, 文本),
      提示: (文本, ttlMs) => 商店.设提示(id, 文本, ttlMs),
      设打开: (opts) => 商店.设打开(id, opts),
      设命令s: (cmds) => 商店.设命令s(id, cmds),
      设prompt: (req) => 商店.设prompt(id, req),
      收当前轮: input.收当前轮,
      失效: () => 商店.失效(),
      存store: (store) => {
        try {
          const text = JSON.stringify(store)
          if (text === 上次store || text.length > 65_536) return
          mkdirSync(dirname(store文件), { recursive: true })
          const tmp = `${store文件}.tmp`
          writeFileSync(tmp, text, 'utf8')
          renameSync(tmp, store文件)
          上次store = text
        } catch (e) {
          日志('warn', `mod ${id} 的 store 写不了：${e instanceof Error ? e.message : String(e)}`)
        }
      },
      日志,
    }, id, 初始store, fsHost)
    if (r.错误 !== undefined) {
      const 原因 = 单行原因(r.错误)
      // 坏 mod 的声明不进命令面/状态带：它执行不了，列出来只会点出「没有这个 mod」
      商店.设命令s(id, {})
      商店.设(id, undefined)
      商店.设面板(id, undefined)
      坏掉.push({ 文件: 诊断单行(id), 原因 })
      本次ids.push(id)
      商店.记坏(id, 原因)
      日志('warn', `mod ${id} 加载失败：${原因}`)
      return
    }
    if (!r.注册了) return
    if (r.实例 !== undefined) 实例s.set(id, r.实例)
    if (r.实例 !== undefined && r.after !== undefined) {
      for (const [键, spec] of Object.entries(r.after)) {
        const 触发 = (): void => {
          try {
            const 帧 = r.实例?.触发定时器(键)
            if (帧?.错误 !== undefined) 日志('warn', `mod ${id} 的定时回调出错：${帧.错误}`)
            if (帧?.名词事件s !== undefined && 帧.名词事件s.length > 0) input.广播名词?.(id, 帧.名词事件s)
          } catch (e) {
            日志('warn', `mod ${id} 的定时回调失败：${e instanceof Error ? e.message : String(e)}`)
          }
        }
        if (spec.repeat === true) {
          const t = setInterval(触发, spec.ms)
          t.unref?.()
          定时器s.set(`${id}:${键}`, t as unknown as ReturnType<typeof setTimeout>)
        } else {
          const t = setTimeout(() => {
            定时器s.delete(`${id}:${键}`)
            触发()
          }, spec.ms)
          t.unref?.()
          定时器s.set(`${id}:${键}`, t)
        }
      }
    }
    装上.push(id)
    本次ids.push(id)
  }

  for (const pkg of 包s) {
    // 包级 warning 只打一次（原来在每个文件里打，多文件时重复）
    for (const w of pkg.warnings) 日志('warn', `插件包 ${pkg.name}：${w}`)
    /**
     * **CC `commands/*.md` → 提示词命令**（AC-35）：命令面可见（id = 包名），执行时展开模板
     * 交给 `$.prompt.fill+submit`。解析失败/重名只告警，不拖垮同包其它命令。
     */
    const 命令表 = Object.create(null) as Record<string, 提示命令>
    for (const 文件 of pkg.commands) {
      try {
        const 命令 = 读命令md(文件, readFileSync(文件, 'utf8'))
        if (命令 === undefined) {
          日志('warn', `插件包 ${pkg.name}：命令 ${basename(文件)} 解析失败（缺正文/文件名不合法/未闭合 frontmatter），已跳过`)
          continue
        }
        if (Object.prototype.hasOwnProperty.call(命令表, 命令.name)) {
          日志('warn', `插件包 ${pkg.name}：命令重名 ${命令.name}，保留第一个`)
          continue
        }
        命令表[命令.name] = { description: 命令.description, ...(命令.argumentHint === undefined ? {} : { argumentHint: 命令.argumentHint }), ...(命令.arguments === undefined ? {} : { arguments: 命令.arguments }), prompt: 命令.prompt }
      } catch (e) {
        日志('warn', `插件包 ${pkg.name}：命令 ${basename(文件)} 读不了：${e instanceof Error ? e.message : String(e)}`)
      }
    }
    if (Object.keys(命令表).length > 0) {
      if (命令包名.has(pkg.name)) {
        日志('warn', `插件包 ${pkg.name}：命令面 id 重名（另一个包已占用），本包命令不加载`)
      } else {
        命令包名.add(pkg.name)
        本次ids.push(pkg.name)
        商店.设提示命令s(pkg.name, 命令表)
      }
    }
    /**
     * **显式声明优先**（对抗验收 P1）：manifest 声明过 mods/modules 但有效项为 0 时，
     * 不能回退去扫包根全部源码——那会让「声明」形同虚设，也让越界声明变成「加载了别的东西」。
     */
    const 模块s = pkg.declared ? pkg.mods : 包内源码s(pkg.dir)
    for (const 文件 of 模块s) 装一个(pkg, 文件)
  }
  const 装Cc = (pkg: PluginPackage, 文件: string): void => {
    let id = basename(文件)
    if (已用id.has(id)) id = `${pkg.name}/${id}`
    let n = 2
    const 基 = id
    while (已用id.has(id)) { id = `${基}~${String(n)}`; n += 1 }
    已用id.add(id)
    商店.设(id, undefined)
    商店.设面板(id, undefined)
    商店.设状态(id, undefined)
    商店.设命令s(id, {})
    cc计数.n += 1
    const 任务 = (async () => {
      const 命令表: Record<string, { description: string }> = {}
      const 环境 = new Map<string, string>()
      const 工具表: unknown[] = []
      const cc相对路径 = (p: string): string => {
        if (!isAbsolute(p)) return p
        const 区 = 工作区
        if (区 === undefined || 区 === '') throw new Error('mods 没有工作区，$.fs 不可用')
        // 工作区与 session cwd 可能分别是 /tmp 与 /private/tmp（macOS 符号链接）：
        // 先各自 realpath，再做 relative——词法 relative 会把同一目录判成越界。
        const 真 = 真路径(p, true)
        const 相对 = relative(realpathSync(区), 真)
        if (相对 === '..' || 相对.startsWith(`..${sep}`) || isAbsolute(相对)) throw new Error('$.fs 路径越界')
        return 相对 === '' ? '.' : 相对 // 工作区根本身
      }
      const 事实: CcFacts = {
        sessionId: input.ccFacts?.sessionId ?? '',
        cwd: input.ccFacts?.cwd ?? input.workspace ?? process.cwd(),
        ...(input.ccFacts?.usage === undefined ? {} : { usage: input.ccFacts.usage }),
        ...(input.ccFacts?.promptSubmit === undefined ? {} : { promptSubmit: input.ccFacts.promptSubmit }),
        ...(input.ccFacts?.commandRegister === undefined ? {} : { commandRegister: input.ccFacts.commandRegister }),
        onStatus: (文本: string) => { 商店.设状态(id, 文本) },
        onToast: (文本, ms) => { 商店.设提示(id, 文本, ms) },
        onLog: (文本) => { 日志('log', `[cc:${id}] ${文本}`) },
        fs: {
          // CC 的 `$.fs` 收**绝对路径**（它的 host 用 rootedAt(cwd, path)）；我们的 fsHost 只收工作区相对路径。
          // 这里把工作区内的绝对路径折成相对；区外仍由 fsHost 的 realpath 复核拒绝。
          read: async (p) => fsHost('read', cc相对路径(p)),
          write: async (p, t) => { fsHost('write', cc相对路径(p), t) },
          // CC 的 list 是**条目对象**（name/kind/size/isLink），stat 是 {kind,size,mtimeMs}——
          // 不是我们自有 mods 的 `string[]` / `isFile` 形状；官方面板靠 kind 识别 analysis 目录。
          list: async (p) => {
            const abs = 在区内(cc相对路径(p))
            const 真 = 真路径(abs)
            return readdirSync(真, { withFileTypes: true }).slice(0, 200).map((e) => {
              const 子 = join(abs, e.name)
              let isLink = false
              try { isLink = lstatSync(子).isSymbolicLink() } catch { /* 已消失 */ }
              try {
                const st = statSync(join(真, e.name))
                return { name: e.name, kind: st.isDirectory() ? 'dir' as const : st.isFile() ? 'file' as const : 'other' as const, size: st.size, ...(isLink ? { isLink: true } : {}) }
              } catch {
                return { name: e.name, kind: 'other' as const, size: 0, ...(isLink ? { isLink: true } : {}) }
              }
            })
          },
          exists: async (p) => fsHost('exists', cc相对路径(p)) === '1',
          stat: async (p) => {
            const st = statSync(真路径(在区内(cc相对路径(p))))
            return { kind: st.isDirectory() ? 'dir' as const : st.isFile() ? 'file' as const : 'other' as const, size: st.size, mtimeMs: st.mtimeMs }
          },
        },
        commandRegister: (spec) => {
          const s = (typeof spec === 'object' && spec !== null ? spec : {}) as Record<string, unknown>
          const 名 = typeof s.name === 'string' ? s.name : ''
          if (名 !== '') { 命令表[名] = { description: typeof s.description === 'string' ? s.description : '' }; 商店.设命令s(id, { ...命令表 }) }
        },
        // open 请求由 manager 按单/多 pane 决定 key（避免复合 id 与单 pane 冲突）
        onOpen: () => { input.cc请求重绘?.(id) },
        onBlit: () => { input.cc请求重绘?.(id) },
        env: {
          get: (k: string) => 环境.get(k),
          set: (k: string, v: string) => { if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string' && v.length < 8192) 环境.set(k, v) },
        },
        http: {
          fetch: async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
            let u: URL
            try { u = new URL(url) } catch { throw new Error('$.http.fetch URL 不合法') }
            if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('$.http.fetch 只允许 http(s)')
            const res = await fetch(u, { method: init?.method ?? 'GET', headers: init?.headers, body: init?.body, signal: AbortSignal.timeout(30_000) })
            const 声明 = Number(res.headers.get('content-length') ?? '')
            if (Number.isFinite(声明) && 声明 > 4_000_000) throw new Error('$.http.fetch 响应超过 4MB')
            // **流式读、边读边判上限**：先 res.text() 再判会让 10GB 响应在拒绝前打爆内存
            const 读 = res.body?.getReader()
            if (读 === undefined) {
              const 文本 = await res.text()
              if (文本.length > 4_000_000) throw new Error('$.http.fetch 响应超过 4MB')
              return { status: res.status, text: 文本 }
            }
            const 块s: Uint8Array[] = []
            let 字节 = 0
            for (;;) {
              const { done, value } = await 读.read()
              if (done) break
              if (value === undefined) continue
              字节 += value.byteLength
              if (字节 > 4_000_000) { try { await 读.cancel() } catch { /* 已结束 */ } throw new Error('$.http.fetch 响应超过 4MB') }
              块s.push(value)
            }
            const 合并 = new Uint8Array(字节)
            let 偏移 = 0
            for (const b of 块s) { 合并.set(b, 偏移); 偏移 += b.byteLength }
            return { status: res.status, text: new TextDecoder().decode(合并) }
          },
        },
        nounEvent: (名: string, payload: unknown) => { input.广播名词?.(id, [{ 名, payload }]) },
        tool: { register: (spec: unknown) => { 工具表.push(spec) }, list: () => [...工具表] },
        process: {
          run: async (argv, opts) => {
            const 允许 = new Set(input.ccProcessAllow ?? ['git', 'du', 'find', 'sleep', 'node', 'sh', 'bash'])
            if (!Array.isArray(argv) || argv.length === 0 || argv.length > 64) throw new Error('$.process.run 需要 1..64 个 argv')
            if (argv.some((a) => typeof a !== 'string' || a.length > 8192)) throw new Error('$.process.run 的 argv 必须是非空短字符串')
            const 命令 = argv[0]!
            if (命令.includes('/') || 命令.includes('\\')) throw new Error(`$.process.run 只接受白名单里的命令名：${命令}`)
            if (!允许.has(命令)) throw new Error(`$.process.run 命令不在白名单：${命令}`)
            const cwd = opts?.cwd === undefined ? (工作区 ?? process.cwd()) : 在区内(opts.cwd)
            const 超时 = Math.max(1000, Math.min(120_000, opts?.timeoutMs ?? 30_000))
            const env: NodeJS.ProcessEnv = {}
            for (const k of ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL']) if (process.env[k] !== undefined) env[k] = process.env[k]
            if (opts?.env !== undefined) for (const [k, v] of Object.entries(opts.env)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string' && v.length < 8192) env[k] = v
            return await new Promise((resolve, reject) => {
              const 子 = spawn(命令, argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
              let 输出 = ''
              let 错误 = ''
              let 超时了 = false
              const 收 = (块: Buffer, 目标: 'out' | 'err'): void => {
                const 文本 = 块.toString('utf8')
                if (目标 === 'out') { if (输出.length < 1_000_000) 输出 += 文本.slice(0, 1_000_000 - 输出.length) }
                else if (错误.length < 1_000_000) 错误 += 文本.slice(0, 1_000_000 - 错误.length)
              }
              子.stdout.on('data', (b: Buffer) => 收(b, 'out'))
              子.stderr.on('data', (b: Buffer) => 收(b, 'err'))
              const 计时 = setTimeout(() => { 超时了 = true; 子.kill('SIGKILL') }, 超时)
              子.once('error', (e) => { clearTimeout(计时); reject(new Error(`$.process.run 启动失败：${e.message}`)) })
              子.once('close', (code, signal) => { clearTimeout(计时); resolve({ code, signal, stdout: 输出, stderr: 错误, timedOut: 超时了 }) })
            })
          },
        },
        onClose: (paneId: string) => { 商店.设面板(id, undefined); if (paneId !== '') 商店.设面板(`${id}#${paneId}`, undefined); input.cc请求重绘?.(id) },
      }
      // 社区入口先编译成自包含 ESM（无扩展名 import / TS），再交给运行时
      const 源码 = 编译Cc入口(文件, pkg.dir)
      const rt = await 启动CcMod({ modId: id, modulePath: 文件, moduleSource: 源码, facts: 事实, 日志 })
      ccs.set(id, rt)
      装上.push(id)
      本次ids.push(id)
    })().catch((e: unknown) => {
      const 原因 = 单行原因(`CC mod 启动失败：${e instanceof Error ? e.message : String(e)}`)
      坏掉.push({ 文件: 诊断单行(id), 原因 })
      本次ids.push(id)
      商店.记坏(id, 原因)
      日志('warn', `CC mod ${id} 加载失败：${原因}`)
    }).finally(() => { cc计数.n -= 1 })
    cc任务s.push(任务)
  }
  for (const pkg of 包s) {
    for (const 文件 of pkg.community) 装Cc(pkg, 文件)
    for (const h of pkg.shellHooks) shell钩子s.push({ ...h, 包根: pkg.dir })
  }

  return {
    商店, 实例s, 装上, 坏掉, 本次ids, ccs, shell钩子s,
    cc就绪: Promise.all(cc任务s).then(() => undefined),
    cc待启数: () => cc计数.n,
    清定时器: () => { 清定时器(); for (const rt of ccs.values()) rt.释放(); ccs.clear() },
  }
}
