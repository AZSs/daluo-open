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
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { realpathSync } from 'node:fs'

import { MOD_SOURCE_EXTENSIONS, 编译mod } from './compile.ts'
import { 发现插件包s, 读插件包, type PluginPackage } from './packages.ts'
import { createModBandStore, type ModBandStore } from './store.ts'
import { 跑mod, type ModInstance } from './sandbox.ts'

export { MOD_SOURCE_EXTENSIONS }

function 单行原因(s: string, max = 300): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

export interface 加载结果 {
  商店: ModBandStore
  实例s: Map<string, ModInstance>
  装上: string[]
  坏掉: { 文件: string; 原因: string }[]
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
}): 加载结果 {
  const 商店 = createModBandStore()
  const 实例s = new Map<string, ModInstance>()
  const 装上: string[] = []
  const 定时器s = new Map<string, ReturnType<typeof setTimeout>>()
  const 坏掉: { 文件: string; 原因: string }[] = []
  const 日志 = input.日志 ?? ((level, 文本) => { if (level !== 'log') console.warn(文本) })
  const store根 = join(input.dir, '.daluo-store')
  const 工作区 = input.workspace
  const 在区内 = (p: string): string => {
    if (工作区 === undefined || 工作区 === '') throw new Error('mods 没有工作区，$.fs 不可用')
    if (typeof p !== 'string' || p === '' || isAbsolute(p)) throw new Error('$.fs 路径必须是工作区相对路径')
    const abs = resolve(工作区, p)
    const 相对 = relative(工作区, abs)
    if (相对.startsWith('..') || isAbsolute(相对)) throw new Error('$.fs 路径越界')
    return abs
  }
  const fsHost = (op: string, p: string, text?: string): string => {
    const abs = 在区内(p)
    if (op === 'exists') return existsSync(abs) ? '1' : ''
    if (op === 'list') {
      const real = realpathSync(abs)
      const 相对 = relative(realpathSync(工作区!), real)
      if (相对.startsWith('..') || isAbsolute(相对)) throw new Error('$.fs 路径越界')
      return JSON.stringify(readdirSync(real).sort().slice(0, 200))
    }
    if (op === 'read') {
      const real = realpathSync(abs)
      const 相对 = relative(realpathSync(工作区!), real)
      if (相对.startsWith('..') || isAbsolute(相对)) throw new Error('$.fs 路径越界')
      const buf = readFileSync(real)
      if (buf.length > 262_144) throw new Error('$.fs 读文件超过 262144 字节')
      return buf.toString('utf8')
    }
    if (op === 'stat') {
      const st = statSync(abs)
      return JSON.stringify({ size: st.size, isFile: st.isFile(), isDirectory: st.isDirectory() })
    }
    if (op === 'write') {
      const body = text ?? ''
      if (body.length > 262_144) throw new Error('$.fs 写文件超过 262144 字符')
      writeFileSync(abs, body, 'utf8')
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
    return { 商店, 实例s, 装上, 坏掉 }
  }
  try {
    const 根 = 读插件包(input.dir)
    if (根 !== undefined) {
      包s.push(根)
    } else {
      const scan = 发现插件包s(input.dir)
      for (const b of scan.bad) {
        const 原因 = 单行原因(`插件包坏了：${b.reason}`)
        坏掉.push({ 文件: basename(b.dir), 原因 })
        商店.记坏(basename(b.dir), 原因)
        日志('warn', `插件包 ${b.dir} 加载失败：${原因}`)
      }
      包s.push(...scan.packages)
    }
  } catch (e) {
    const 原因 = 单行原因(`插件包扫描失败：${e instanceof Error ? e.message : String(e)}`)
    坏掉.push({ 文件: basename(input.dir), 原因 })
    商店.记坏(basename(input.dir), 原因)
    日志('warn', 原因)
  }
  const 清定时器 = (): void => { for (const t of 定时器s.values()) clearTimeout(t); 定时器s.clear() }
  if (包s.length === 0) return { 商店, 实例s, 装上, 坏掉, 清定时器 }

  const 已用id = new Set<string>()
  const 装一个 = (pkg: PluginPackage, 文件: string): void => {
    let id = basename(文件)
    if (已用id.has(id)) id = `${pkg.name}/${id}`
    已用id.add(id)
    for (const w of pkg.warnings) 日志('warn', `插件包 ${pkg.name}：${w}`)

    let 源码: string
    try {
      if (!statSync(文件).isFile()) return
      源码 = readFileSync(文件, 'utf8')
    } catch (e) {
      坏掉.push({ 文件: id, 原因: 单行原因(`读不到：${e instanceof Error ? e.message : String(e)}`) })
      return
    }
    let 编译后: string
    try {
      编译后 = 编译mod(源码, basename(文件))
    } catch (e) {
      const 原因 = 单行原因(`编译失败：${e instanceof Error ? e.message : String(e)}`)
      坏掉.push({ 文件: id, 原因 })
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
      坏掉.push({ 文件: id, 原因 })
      商店.记坏(id, 原因)
      日志('warn', `mod ${id} 加载失败：${原因}`)
      return
    }
    if (!r.注册了) return
    if (r.实例 !== undefined) 实例s.set(id, r.实例)
    if (r.实例 !== undefined && r.after !== undefined) {
      for (const [键, spec] of Object.entries(r.after)) {
        const 触发 = (): void => { try { r.实例?.触发定时器(键) } catch { /* 失败只进诊断面 */ } }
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
  }

  for (const pkg of 包s) {
    const 模块s = pkg.mods.length > 0 ? pkg.mods : 包内源码s(pkg.dir)
    for (const 文件 of 模块s) 装一个(pkg, 文件)
  }
  return { 商店, 实例s, 装上, 坏掉, 清定时器 }
}
