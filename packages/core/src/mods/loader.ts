/**
 * **mod 发现与加载**（`X-03`，spec/mods.md 决策 5）。
 *
 * 只从一个目录读：`<configHome>/mods/*`（源码扩展名见 `MOD_SOURCE_EXTENSIONS`；TSX/TS/ESM 先编译成 CJS）。为什么不从插件目录读：
 * 本仓的插件是 **cordis 插件**（`.ts` 源码直跑），而 mod 是**另一种形态**（声明式 UI 的模块），
 * 两者生命周期不同（插件在装配期装载，mod 要在会话活着的整个期间被调用）。塞进插件目录会让
 * 「装一个插件」顺带获得 UI 权限——那不该是默认效果。**独立目录 = 独立开关**。
 *
 * 三条纪律：
 * - **只有导出 `register` 的文件才算一个 mod**（与 wave 同口径）：`.js` 里的纯工具模块不注册、不占名额；
 * - 单个 mod 坏掉**不拖垮别的**（记录 + `⚠` 行，继续加载下一个）；
 * - 目录不存在 ⇒ **什么都不做**（没有 mod 是常态，不是错误）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { MOD_SOURCE_EXTENSIONS, 编译mod } from './compile.ts'
import { createModBandStore, type ModBandStore } from './store.ts'
import { 跑mod, type ModInstance } from './sandbox.ts'

/** 认的**源码**扩展名（TSX/TS/ESM 由 `compile.ts` 逐文件转成 CJS，见 spec 决策 3）。 */
export { MOD_SOURCE_EXTENSIONS }

/**
 * **诊断原因统一成一行**（对抗审查 P1-3）：esbuild 的报错是 `Transform failed...\n<file>:<line>...`，
 * 原样进状态带会**一条坏 mod 占两行**，撑破 `MOD_BAND_MAX_LINES=2` 的高度预算。
 * 只归一空白、截断超长；不吞信息（文件/行列还在）。
 */
function 单行原因(s: string, max = 300): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

export interface 加载结果 {
  商店: ModBandStore
  /** 注册成功的 mod 实例（交互回传用；纯工具模块不进）。 */
  实例s: Map<string, ModInstance>
  /** 装上的 mod（文件名）。 */
  装上: string[]
  /** 坏掉的（文件名 → 原因）。 */
  坏掉: { 文件: string; 原因: string }[]
}

/**
 * 从目录加载全部 mod。**同步**（TUI 启动时一次，几十个文件也只是读盘 + 跑一遍 register）。
 *
 * `日志` 给宿主的诊断面（缺省丢进 `console.warn` —— 不进模型上下文）。
 */
export function 加载mods(input: {
  dir: string
  日志?: (level: 'log' | 'warn' | 'error', 文本: string) => void
}): 加载结果 {
  const 商店 = createModBandStore()
  const 实例s = new Map<string, ModInstance>()
  const 装上: string[] = []
  const 坏掉: { 文件: string; 原因: string }[] = []
  const 日志 = input.日志 ?? ((level, 文本) => { if (level !== 'log') console.warn(文本) })
  /** `$.store` 的落盘根：隐藏子目录（loader 只认源码扩展名，不会把 json 当 mod）。 */
  const store根 = join(input.dir, '.daluo-store')
  let 文件s: string[]
  try {
    文件s = readdirSync(input.dir)
  } catch (e) {
    // 目录不存在 ⇒ 没有 mod（常态，不报错）。
    // 目录**在但读不了**（权限 / 路径其实是个文件）是配置问题：说一句，不静默当成「没装 mod」。
    if (existsSync(input.dir)) {
      日志('warn', `mods 目录读不了（按没有 mod 继续）：${e instanceof Error ? e.message : String(e)}`)
    }
    return { 商店, 实例s, 装上, 坏掉 }
  }
  for (const 名 of 文件s.sort()) {
    if (!MOD_SOURCE_EXTENSIONS.some((ext) => 名.endsWith(ext))) continue
    /**
     * **读盘与 `stat` 都要包住**（第一轮审查 P1-3）：悬空软链 / 名字在 `readdir` 与 `stat` 之间被删
     * 都会让 `statSync` 抛——那会**整个 TUI 起不来**，而一个坏 mod 不该有这种权。
     */
    let 源码: string
    try {
      if (!statSync(join(input.dir, 名)).isFile()) continue
      源码 = readFileSync(join(input.dir, 名), 'utf8')
    } catch (e) {
      坏掉.push({ 文件: 名, 原因: 单行原因(`读不到：${e instanceof Error ? e.message : String(e)}`) })
      continue
    }
    /**
     * **编译失败只坏它自己**（与运行时错误同一档）：记一条原因 + `⚠` 行，继续下一个。
     * 不把整目录判死——写错一个 `.tsx` 不该让别的 mod 也消失。
     */
    let 编译后: string
    try {
      编译后 = 编译mod(源码, 名)
    } catch (e) {
      const 原因 = 单行原因(`编译失败：${e instanceof Error ? e.message : String(e)}`)
      坏掉.push({ 文件: 名, 原因 })
      商店.记坏(名, 原因)
      日志('warn', `mod ${名} 加载失败：${原因}`)
      continue
    }
    const store文件 = join(store根, `${名}.json`)
    let 初始store = '{}'
    try {
      if (existsSync(store文件)) {
        const raw = readFileSync(store文件, 'utf8')
        if (raw.length <= 65_536) JSON.parse(raw) // 只验可解析；坏文件按空 store
        初始store = raw
      }
    } catch {
      日志('warn', `mod ${名} 的 store 读不了（按空 store 继续）`)
      初始store = '{}'
    }
    let 上次store = ''
    const r = 跑mod(编译后, {
      设状态带: (tree) => 商店.设(名, tree),
      设面板: (tree) => 商店.设面板(名, tree),
      设状态行: (文本) => 商店.设状态(名, 文本),
      提示: (文本, ttlMs) => 商店.设提示(名, 文本, ttlMs),
      设打开: (opts) => 商店.设打开(名, opts),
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
          日志('warn', `mod ${名} 的 store 写不了：${e instanceof Error ? e.message : String(e)}`)
        }
      },
      日志,
    }, 名, 初始store)
    if (r.错误 !== undefined) {
      const 原因 = 单行原因(r.错误)
      坏掉.push({ 文件: 名, 原因 })
      商店.记坏(名, 原因)
      日志('warn', `mod ${名} 加载失败：${原因}`)
      continue
    }
    if (!r.注册了) continue // 纯工具模块：不算一个 mod（与 wave 同口径）
    if (r.实例 !== undefined) 实例s.set(名, r.实例)
    装上.push(名)
  }
  return { 商店, 实例s, 装上, 坏掉 }
}
