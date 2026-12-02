/**
 * **mod 沙箱**（`X-03`，spec/mods.md 决策 1）：`node:vm` 独立 context 里跑插件代码。
 *
 * **最要紧的一条（第一轮审查 P1-3 实测推翻了我的第一版）**：能力面**不能是宿主函数**。
 * 第一版把 `$.ui.设状态带`（宿主的函数）直接放进 context —— 于是
 * `$.ui.设状态带.constructor('return process')()` 拿到的是**宿主 realm 的 `Function`**，
 * `codeGeneration:false` 管不着它（那个标志只管 context 自己的 `Function`）。探针实测返回
 * `process.version`。所以现在：**context 里只有一个空对象 `{}`**，`$` / `Text` / `Box` / `console` /
 * `module` 全部由**在 context 内执行的引导脚本**创建，宿主只递一段字符串。
 *
 * 三条纪律：
 * 1. **没有 `process` / `Buffer` / `require` / `node:*`**，也没有**宿主函数**（见上）。
 * 2. **微任务与定时器拿掉**：`vm` 的 `timeout` 只掐同步段，`Promise.resolve().then(() => { while(true){} })`
 *    会把死循环送到 timeout 之外（实测卡死宿主）。一期没有异步能力，整体删掉最干净。
 * 3. **每次跨入都走 `runInContext`**：模块体、`register`、以及之后的回调都在这一层里跑。
 *
 * **这是进程内隔离，不是安全边界**：context 里仍有 `Object.prototype` 之类的内置，恶意 mod 仍能做
 * 一堆事（污染自己的 realm、耗尽内存）。它挡的是「没有恶意、也没用技巧」的误用。
 * 要真隔离得子进程 + 序列化，本版不做（spec 边界里写明）。
 */
import { createContext, runInContext } from 'node:vm'

import { 校验树, type ModTreeNode } from './tree.ts'

/** 一次 mod 调用的墙钟预算（`runInContext` 的 timeout）。 */
export const MOD_CALL_TIMEOUT_MS = 100

export interface ModHost {
  /** mod 报出「我的状态带应该是这棵树」。 */
  设状态带: (tree: ModTreeNode | undefined) => void
  /** mod 报出「我的面板应该是这棵树」（可选：只画状态带的宿主可以不接）。 */
  设面板?: (tree: ModTreeNode | undefined) => void
  /** 一行常驻状态（`$.ui.status`；undefined = 清掉）。 */
  设状态行?: (文本: string | undefined) => void
  /** 一次性短提示（`$.ui.toast`）；宿主负责 TTL 与展示。 */
  提示?: (文本: string, ttlMs?: number) => void
  /** `$.command.register` 的整份声明。 */
  设命令s?: (commands: Record<string, { description: string }>) => void
  /** `$.prompt.fill/submit` 的一次性请求（surface 消费后即删，不重放）。 */
  设prompt?: (req: { kind: 'fill'; text: string } | { kind: 'submit'; text?: string }) => void
  /** `$.turn.abort(reason)`（AC-34）：宿主收当前轮；没有进行中的轮时宿主自行 no-op。 */
  收当前轮?: (reason: string) => void
  /** `$.ui.open({focus,rows})`：请求打开/聚焦自己的面板。 */
  设打开?: (opts: { focus: boolean; rows?: number }) => void
  /** `$.store` 的整份快照（宿主判重后落盘）。 */
  存store?: (store: Record<string, unknown>) => void
  /** mod 说「我变了，重新拉一次」——一期宿主只在加载时拉一次，故这是 no-op（spec 决策 4′）。 */
  失效: () => void
  /** mod 的日志（写宿主的诊断面；不进模型上下文）。 */
  日志: (level: 'log' | 'warn' | 'error', 文本: string) => void
}

export interface 调用结果 {
  树?: ModTreeNode
  面板?: ModTreeNode
  /** 这一帧里 `$.noun.event` 发出的事件（宿主据此跨 mod 广播，AC-38）。 */
  名词事件s?: readonly 名词事件[]
  /** CC command.run 的回执文本（自有 mods 不用）。 */
  文本?: string
  错误?: string
}

/** `$.noun.event` 的跨 mod 转发单位（payload 已保证 JSON 可序列化）。 */
export interface 名词事件 {
  readonly 名: string
  readonly payload: unknown
}

/** 加载后仍活着的 mod：回调表在 context 内，宿主只能经 `调用`（带 timeout）触达。 */
export interface 钩子结果 {
  /** 每条 handler 的返回值（JSON 化；`next()` 返回 `{}`）。 */
  结果s: readonly unknown[]
  /** 这批 handler 里发出的 noun 事件（AC-38，宿主据此跨 mod 广播）。 */
  名词事件s?: readonly 名词事件[]
  /** 这批 handler 链结束后要交给**下一个 mod** 的载荷（AC-40；没有写回就是原载荷）。 */
  最终载荷?: unknown
  错误?: string
}

export interface ModInstance {
  readonly 文件名: string
  /** 触发一次交互（`press` 等）。返回值是这次调用后的树；**不是函数透传**。 */
  调用(kind: 'press' | 'submit' | 'select', key: string, value?: unknown): 调用结果
  /** 派发一次生命周期事件（`session.start` / `turn.*` / `tool.call`…）。 */
  事件(名: string, payload?: unknown): 钩子结果
  /** 按当前树里还存在的 key 剪掉回调/类型表（控件整个移除后不能再触发）。 */
  剪枝(键s: readonly string[]): void
  /** 宿主定时器到点：执行 after 回调并应用其输出（返回值带这一帧的 noun 事件）。 */
  触发定时器(id: string): 调用结果
  /** 把另一个 mod 发来的 noun 事件送进本 context 的监听（AC-38）。 */
  名词事件(名: string, payload: unknown): 调用结果
  /** `$.command.register` 的 `run(args)`：一次 `runInContext`（5s 预算）并应用其输出。 */
  运行命令(name: string, args?: string): 调用结果
  /** 释放（当前没有定时器/进程，占位给以后的 `$.clock`）。 */
  销毁(): void
}

export interface 跑mod的结果 {
  树?: ModTreeNode
  面板?: ModTreeNode
  after?: Record<string, { ms: number; repeat?: boolean }>
  /** mod 抛了没？抛了什么（入口据此记一条「这个 mod 坏了」，而不是让整个 TUI 崩）。 */
  错误?: string
  /** 有没有调用 `register`（只有调了的才算一个 mod，与 wave 同口径）。 */
  注册了: boolean
  /** 注册成功的 mod 保留 context，交互时用；纯工具模块没有。 */
  实例?: ModInstance
}

/**
 * **引导脚本**（在 context 内跑一次）：把能力面与元素构造器都**造在 context 自己这一侧**。
 *
 * 为什么是字符串而不是宿主对象：宿主函数带进来的 `.constructor` 就是宿主的 `Function`，
 * 那句话是绕开一切 `codeGeneration` 限制的万能钥匙（第一轮审查 P1-3 的实测）。
 */
const 引导 = `
globalThis.__out = { band: null, pane: null, status: null, toast: null, open: null, prompt: null, turnAbort: null, noun出: [], after: Object.create(null), afterSeq: 0, nounHooks: Object.create(null), nounCount: 0, commands: Object.create(null), commandsDirty: false, loading: true, closed: false, invalidated: false, store: null, logs: [], callbacks: Object.create(null), staged: Object.create(null), stagedKinds: Object.create(null), kinds: Object.create(null), hooks: Object.create(null), hookCount: 0 }
globalThis.module = { exports: {} }
globalThis.exports = globalThis.module.exports
// 相对 import 已在打包期内联；裸模块名仍会 require(...) —— 这里给出可读错误（沙箱不开模块解析）
globalThis.require = function (spec) {
  throw new Error('没有 require：相对 import 需是**字面量**（打包期才会内联）；裸模块不能用 ' + String(spec))
}
globalThis.require.resolve = function (spec) {
  throw new Error('没有 require.resolve（沙箱不开模块解析）：' + String(spec))
}
;globalThis.__out.store = (function () {
  var st = Object.create(null)
  try {
    var raw = globalThis.__initStore === undefined ? '{}' : String(globalThis.__initStore)
    var parsed = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (var k in parsed) if (Object.prototype.hasOwnProperty.call(parsed, k)) st[k] = parsed[k]
    }
  } catch (e) {}
  return st
})()
/**
 * store 帧快照（对抗审查 P1-1）：一次跨入可能超时/被丢弃，而它已经写过 $.store。
 * 若把这份半截 store 留到下一帧，下一次成功帧会把它一起交给宿主落盘——「命令没执行成功，
 * 但它的副作用被持久化了」。所以每次跨入前快照、成功帧 commit、失败/丢弃帧 rollback。
 */
globalThis.__storeSnapshot = function () { globalThis.__out.__store0 = JSON.stringify(globalThis.__out.store) }
globalThis.__storeCommit = function () { delete globalThis.__out.__store0 }
globalThis.__storeRollback = function () {
  if (typeof globalThis.__out.__store0 === 'string') {
    try { globalThis.__out.store = JSON.parse(globalThis.__out.__store0) } catch (e) {}
  }
  delete globalThis.__out.__store0
}
/**
 * **整帧快照**（AC-38 验收 P1-2）：丢弃帧不能只回滚 store——命令/钩子/noun 监听也是
 * 这一帧里写进去的，留下就是「幽灵监听 / 幽灵命令」。快照在帧首做，成功帧 commit，失败帧 rollback。
 */
globalThis.__frameSnapshot = function () {
  var o = globalThis.__out
  var 复制映射数组 = function (m) { var r = Object.create(null); for (var k in m) r[k] = m[k].slice(); return r }
  var 复制命令 = function (m) { var r = Object.create(null); for (var k in m) r[k] = { description: m[k].description, fn: m[k].fn }; return r }
  var 复制定时 = function (m) { var r = Object.create(null); for (var k in m) r[k] = m[k]; return r }
  o.__snap = {
    band: o.band, pane: o.pane, status: o.status, toast: o.toast, open: o.open,
    prompt: o.prompt, turnAbort: o.turnAbort, closed: o.closed, invalidated: o.invalidated,
    commandsDirty: o.commandsDirty,
    hooks: 复制映射数组(o.hooks), nounHooks: 复制映射数组(o.nounHooks), commands: 复制命令(o.commands),
    hookCount: o.hookCount, nounCount: o.nounCount, after: 复制定时(o.after), afterSeq: o.afterSeq
  }
  __storeSnapshot()
}
globalThis.__frameRollback = function () {
  var o = globalThis.__out
  var s = o.__snap
  if (s) {
    o.band = s.band; o.pane = s.pane; o.status = s.status; o.toast = s.toast; o.open = s.open
    o.prompt = s.prompt; o.turnAbort = s.turnAbort; o.closed = s.closed; o.invalidated = s.invalidated
    o.commandsDirty = s.commandsDirty
    o.hooks = s.hooks; o.nounHooks = s.nounHooks; o.commands = s.commands
    o.hookCount = s.hookCount; o.nounCount = s.nounCount; o.after = s.after; o.afterSeq = s.afterSeq
    delete o.__snap
  }
  o.prompt = null; o.turnAbort = null; o.open = null; o.noun出 = []
  o.staged = Object.create(null); o.stagedKinds = Object.create(null); o.logs = []
  __storeRollback()
}
globalThis.__frameCommit = function () {
  delete globalThis.__out.__snap
  __storeCommit()
}
var __fsHostRef = globalThis.__fsHost
delete globalThis.__fsHost
/**
 * 宿主桥接只回一个**字符串**（ok/error 都是 JSON 文本）；context 自己造 Error。
 * 直接让宿主异常穿进来时，catch 到的是宿主 realm 的 Error：
 * e.constructor.constructor 就是宿主 Function，codeGeneration:false 管不到（P0）。
 */
function __fsCall(op, p, text) {
  if (typeof __fsHostRef !== 'function') throw new Error('mods 没有工作区，$.fs 不可用')
  var raw = __fsHostRef(op, String(p), text === undefined ? undefined : String(text))
  var r = JSON.parse(String(raw))
  if (r === null || r.ok !== true) throw new Error(String(r && r.error ? r.error : '$.fs 失败'))
  return r.value
}
var $ = {
  mod: { id: __modId },
  turn: {
    abort: function (reason) {
      globalThis.__out.turnAbort = reason === undefined || reason === null ? 'mod-abort' : String(reason).slice(0, 200)
    }
  },
  prompt: {
    fill: function (text) {
      if (typeof text !== 'string') throw new Error('$.prompt.fill 需要字符串')
      if (text.length > 100000) throw new Error('$.prompt.fill 文本超过 100000 字符')
      globalThis.__out.prompt = { kind: 'fill', text: text }
    },
    submit: function () {
      // 同帧先 fill 后 submit：在沙箱内就合并成「提交这段文本」（免得早先的 fill 被覆盖掉）
      var p = globalThis.__out.prompt
      globalThis.__out.prompt = p && p.kind === 'fill' ? { kind: 'submit', text: p.text } : { kind: 'submit' }
    }
  },
  command: {
    register: function (name, opts) {
      var n = String(name)
      if (n === '' || n.length > 64) throw new Error('命令名必须 1..64 字符')
      // 命令面用空白切 token（/mods <id> <命令> [参数…]）：名字里带空白就永远调不到
      if (/\\s/.test(n)) throw new Error('命令名不能含空白')
      if (globalThis.__out.commands[n] !== undefined) throw new Error('命令重复：' + n)
      if (Object.keys(globalThis.__out.commands).length >= 32) throw new Error('一个 mod 最多 32 个命令')
      var o = opts && typeof opts === 'object' ? opts : {}
      if (o.run !== undefined && typeof o.run !== 'function') throw new Error('$.command.run 需要函数')
      globalThis.__out.commands[n] = { description: typeof o.description === 'string' ? o.description.slice(0, 200) : '', fn: typeof o.run === 'function' ? o.run : null }
      globalThis.__out.commandsDirty = true
      return n
    }
  },
  noun: {
    on: function (name, fn) {
      if (typeof fn !== 'function') throw new Error('$.noun.on 需要函数')
      var k = String(name)
      if (globalThis.__out.nounCount >= 16) throw new Error('一个 mod 最多 16 个 noun 监听')
      if (!globalThis.__out.nounHooks[k]) globalThis.__out.nounHooks[k] = []
      globalThis.__out.nounCount += 1
      globalThis.__out.nounHooks[k].push(fn)
      return function () {
        var arr = globalThis.__out.nounHooks[k]
        if (!arr) return
        var i = arr.indexOf(fn)
        if (i < 0) return
        arr.splice(i, 1)
        globalThis.__out.nounCount -= 1
      }
    },
    event: function (name, payload) {
      var k = String(name)
      var 载荷 = payload === undefined ? null : payload
      // 先校验再派发：非法 payload 不该先产生本地副作用（AC-38 验收 P2）
      var 文本
      try {
        文本 = JSON.stringify(载荷, function (key, v) {
          if (typeof v === 'function' || typeof v === 'symbol') throw new Error('不能 JSON 化')
          return v
        })
      } catch (e) { throw new Error('$.noun.event 的 payload 不能 JSON 化') }
      if (typeof 文本 !== "string") throw new Error('$.noun.event 的 payload 不能 JSON 化')
      if (文本.length > 65536) throw new Error('$.noun.event 的 payload 超过 65536 字符')
      // 复制一份再派发：监听里退订/新增不会让这次遍历跳项
      var hs = (globalThis.__out.nounHooks[k] || []).slice()
      for (var i = 0; i < hs.length; i++) {
        try { hs[i](载荷) } catch (e) {}
      }
      // 跨 mod 广播（AC-38）：本 mod 的监听已同步跑过；把事件记进帧，宿主在这些帧应用后转发给其它 mod。
      globalThis.__out.noun出.push({ 名: k, payload: 载荷 })
    }
  },
  clock: {
    now: function () { return Date.now() },
    after: function (ms, fn) {
      if (typeof fn !== 'function') throw new Error('$.clock.after 需要函数')
      if (globalThis.__out.loading !== true) throw new Error('$.clock.after 只能在 register 里注册')
      var 等 = Math.min(3600000, Math.max(200, Math.round(Number(ms) || 0)))
      if (globalThis.__out.afterSeq >= 8) throw new Error('一个 mod 最多 8 个一次性定时器')
      var id = 'a' + (++globalThis.__out.afterSeq)
      globalThis.__out.after[id] = { ms: 等, fn: fn }
      return id
    },
    every: function (ms, fn) {
      if (typeof fn !== 'function') throw new Error('$.clock.every 需要函数')
      if (globalThis.__out.loading !== true) throw new Error('$.clock.every 只能在 register 里注册')
      var 等 = Math.min(3600000, Math.max(200, Math.round(Number(ms) || 0)))
      if (globalThis.__out.afterSeq >= 8) throw new Error('一个 mod 最多 8 个定时器')
      var id = 'a' + (++globalThis.__out.afterSeq)
      globalThis.__out.after[id] = { ms: 等, fn: fn, repeat: true }
      return id
    }
  },
  fs: {
    exists: function (p) { return __fsCall('exists', String(p)) },
    list: function (p) { return JSON.parse(__fsCall('list', String(p))) },
    read: function (p) { return __fsCall('read', String(p)) },
    stat: function (p) { return JSON.parse(__fsCall('stat', String(p))) },
    write: function (p, text) { return __fsCall('write', String(p), String(text)) }
  },
  store: {
    get: function (k) {
      var key = String(k)
      return Object.prototype.hasOwnProperty.call(globalThis.__out.store, key) ? globalThis.__out.store[key] : undefined
    },
    set: function (k, v) {
      var key = String(k)
      if (key === '' || key.length > 128) throw new Error('store key 必须 1..128 字符')
      var text
      try { text = JSON.stringify(v) } catch (e) { throw new Error('store 值不能 JSON 化') }
      if (typeof text !== 'string') throw new Error('store 值不能 JSON 化')
      if (text.length > 8192) throw new Error('store 单值超过 8192 字符')
      var next = Object.assign(Object.create(null), globalThis.__out.store)
      next[key] = v
      if (JSON.stringify(next).length > 65536) throw new Error('store 总量超过 65536 字符')
      globalThis.__out.store = next
    },
    delete: function (k) {
      var key = String(k)
      var next = Object.assign(Object.create(null), globalThis.__out.store)
      delete next[key]
      globalThis.__out.store = next
    }
  },
  ui: {
    设状态带: function (t) { globalThis.__out.band = t },
    设面板: function (t) {
      if (t === null) { globalThis.__out.pane = null; globalThis.__out.closed = true }
      else { globalThis.__out.pane = t }
    },
    /** 一行常驻状态（wave 的 $.ui.status）；传 null/空串 = 清掉。 */
    status: function (t) { globalThis.__out.status = t === null || t === undefined ? null : String(t).slice(0, 500) },
    关闭: function () { globalThis.__out.pane = null; globalThis.__out.closed = true },
    close: function () { globalThis.__out.pane = null; globalThis.__out.closed = true },
    open: function (opts) {
      var o = opts && typeof opts === 'object' ? opts : {}
      var rows = typeof o.rows === 'number' && isFinite(o.rows) ? Math.max(1, Math.min(20, Math.round(o.rows))) : undefined
      globalThis.__out.open = rows === undefined ? { focus: o.focus === true } : { focus: o.focus === true, rows: rows }
    },
    blit: function (opts) {
      var o = opts && typeof opts === 'object' ? opts : {}
      globalThis.__out.pane = { type: 'Raster', cells: o.cells, columns: o.columns, rows: o.rows, ...(typeof o.alt === 'string' ? { alt: o.alt } : {}) }
    },
    打开: function (opts) {
      var o = opts && typeof opts === 'object' ? opts : {}
      var rows = typeof o.rows === 'number' && isFinite(o.rows) ? Math.max(1, Math.min(20, Math.round(o.rows))) : undefined
      globalThis.__out.open = rows === undefined ? { focus: o.focus === true } : { focus: o.focus === true, rows: rows }
    },
    失效: function () { globalThis.__out.invalidated = true },
    invalidate: function () { globalThis.__out.invalidated = true },
    日志: function () { globalThis.__out.logs.push({ level: 'log', text: Array.prototype.join.call(arguments, ' ') }) },
    log: function () { globalThis.__out.logs.push({ level: 'log', text: Array.prototype.join.call(arguments, ' ') }) },
    /** 短暂提示：一次性（读走就清），宿主负责 TTL。 */
    提示: function (t, opts) {
      var o = opts && typeof opts === 'object' ? opts : {}
      var s = String(t).replace(/\\n/g, ' ').slice(0, 500)
      if (s === '') return
      var ttl = typeof o.ttlMs === 'number' && isFinite(o.ttlMs) ? o.ttlMs : undefined
      globalThis.__out.toast = ttl === undefined ? { text: s } : { text: s, ttlMs: ttl }
    },
    toast: function (t, opts) {
      var o = opts && typeof opts === 'object' ? opts : {}
      var s = String(t).replace(/\\n/g, ' ').slice(0, 500)
      if (s === '') return
      var ttl = typeof o.ttlMs === 'number' && isFinite(o.ttlMs) ? o.ttlMs : undefined
      globalThis.__out.toast = ttl === undefined ? { text: s } : { text: s, ttlMs: ttl }
    }
  },
  log: function () { globalThis.__out.logs.push({ level: 'log', text: Array.prototype.join.call(arguments, ' ') }) },
  warn: function () { globalThis.__out.logs.push({ level: 'warn', text: Array.prototype.join.call(arguments, ' ') }) }
}
globalThis.$ = $
/**
 * __on **必须在 context 内造**：它是 register($, on) 的第二个实参。
 * 第一版把它做成宿主函数塞进来，mod 用 on.constructor("return process")() 就拿到了宿主 process
 * （对抗审查实测 v26.4.0）——与 $ 那条 P1-3 是同一个逃逸面。
 */
globalThis.__on = function (名, 处理) {
  if (typeof 处理 !== 'function') return
  var k = String(名)
  if (!globalThis.__out.hooks[k]) globalThis.__out.hooks[k] = []
  if (globalThis.__out.hookCount >= 32) throw new Error('一个 mod 最多注册 32 条钩子')
  globalThis.__out.hookCount += 1
  globalThis.__out.hooks[k].push(处理)
}
/**
 * **合并一帧**：staged 里函数 ⇒ 设置；null ⇒ 删除；没出现的 key 保留原回调。
 * 为什么不做「按当前树剪枝」：一次点击可能只更新 band、没重画面板，按帧 key 剪会把仍存在的
 * 面板按钮回调也清掉（实测回调直接消失）。失败帧不 commit ⇒ 旧回调不受污染。
 */
globalThis.__pruneCallbacks = function (keys) {
  var keep = Object.create(null)
  for (var i = 0; i < keys.length; i++) keep[keys[i]] = 1
  for (var k in globalThis.__out.callbacks) { if (!keep[k]) delete globalThis.__out.callbacks[k] }
  for (var k2 in globalThis.__out.kinds) { if (!keep[k2]) delete globalThis.__out.kinds[k2] }
}
globalThis.__mergeCallbacks = function (allowed) {
  var keep = Object.create(null)
  for (var i = 0; i < allowed.length; i++) keep[allowed[i]] = 1
  var s = globalThis.__out.staged
  for (var k in s) {
    // 只提交**当前树里真的有**的控件（否则 handler 里造个 Button 就能塞进回调表）
    if (!keep[k]) continue
    if (typeof s[k] === 'function') globalThis.__out.callbacks[k] = s[k]
    else delete globalThis.__out.callbacks[k]
    if (globalThis.__out.stagedKinds[k]) globalThis.__out.kinds[k] = globalThis.__out.stagedKinds[k]
    else delete globalThis.__out.kinds[k]
  }
}
globalThis.Text = function (text, props) {
  var o = { type: 'Text', text: String(text) }
  if (props) { if (typeof props.color === 'string') o.color = props.color; if (props.bold === true) o.bold = true; if (props.dimColor === true) o.dimColor = true }
  return o
}
globalThis.Box = function (props, children) {
  var o = { type: 'Box' }
  if (props && (props.flexDirection === 'row' || props.flexDirection === 'column')) o.flexDirection = props.flexDirection
  o.children = Array.isArray(children) ? children : (children === undefined ? [] : [children])
  return o
}
globalThis.Button = function (props) {
  props = props || {}
  var k = props.key === undefined ? '' : String(props.key)
  var o = { type: 'Button', key: k, label: props.label === undefined ? '' : String(props.label) }
  if (props.variant === 'primary' || props.variant === 'secondary') o.variant = props.variant
  // 回调**只留在 context 内**：树里不带函数，宿主只拿 key。
  // **允许覆盖**：稳定 key 在 onPress 里重画面板是正常模式；同一棵树内重复由 校验树 判。
  // 没有 onPress 就必须**清掉**同 key 的旧回调：否则重渲染成一个「看起来不可点」的按钮，
  // 客户端仍能触发上一帧的闭包（对抗复核 P2）。
  globalThis.__out.stagedKinds[k] = 'press'
  if (typeof props.onPress === 'function') globalThis.__out.staged[k] = props.onPress
  else globalThis.__out.staged[k] = null
  return o
}
globalThis.Progress = function (props) {
  props = props || {}
  var o = { type: 'Progress', label: props.label === undefined ? '' : String(props.label) }
  if (typeof props.value === 'number') o.value = props.value
  if (typeof props.max === 'number') o.max = props.max
  if (typeof props.valueText === 'string') o.valueText = props.valueText
  return o
}
globalThis.Code = function (props) {
  props = props || {}
  var o = { type: 'Code', source: props.source === undefined ? undefined : String(props.source) }
  if (typeof props.language === 'string') o.language = props.language
  if (typeof props.path === 'string') o.path = props.path
  if (props.format === 'diff') o.format = 'diff'
  if (props.wrap === 'wrap' || props.wrap === 'truncate-end') o.wrap = props.wrap
  return o
}
globalThis.Link = function (props) {
  props = props || {}
  var o = { type: 'Link', href: props.href === undefined ? undefined : String(props.href) }
  if (typeof props.label === 'string') o.label = props.label
  return o
}
globalThis.Input = function (props) {
  props = props || {}
  var k = props.key === undefined ? '' : String(props.key)
  var o = { type: 'Input', key: k }
  if (typeof props.label === 'string') o.label = props.label
  if (typeof props.placeholder === 'string') o.placeholder = props.placeholder
  if (typeof props.value === 'string') o.value = props.value
  globalThis.__out.stagedKinds[k] = 'submit'
  if (typeof props.onSubmit === 'function') globalThis.__out.staged[k] = props.onSubmit
  else globalThis.__out.staged[k] = null
  return o
}
globalThis.Select = function (props) {
  props = props || {}
  var k = props.key === undefined ? '' : String(props.key)
  var o = { type: 'Select', key: k, options: props.options || [] }
  if (typeof props.label === 'string') o.label = props.label
  if (typeof props.value === 'string') o.value = props.value
  globalThis.__out.stagedKinds[k] = 'select'
  if (typeof props.onSelect === 'function') globalThis.__out.staged[k] = props.onSelect
  else globalThis.__out.staged[k] = null
  return o
}
globalThis.Svg = function (props) {
  props = props || {}
  var o = { type: 'Svg', source: props.source, alt: props.alt }
  if (typeof props.width === 'number') o.width = props.width
  if (typeof props.height === 'number') o.height = props.height
  return o
}
globalThis.Raster = function (props) {
  props = props || {}
  var o = { type: 'Raster', cells: props.cells, columns: props.columns, rows: props.rows }
  if (typeof props.alt === 'string') o.alt = props.alt
  return o
}
globalThis.Markdown = function (props) {
  props = props || {}
  return { type: 'Markdown', text: props.text }
}
globalThis.Text.elementType = 'Text'
globalThis.Box.elementType = 'Box'
globalThis.Button.elementType = 'Button'
globalThis.Progress.elementType = 'Progress'
globalThis.Code.elementType = 'Code'
globalThis.Link.elementType = 'Link'
globalThis.Input.elementType = 'Input'
globalThis.Select.elementType = 'Select'
globalThis.Svg.elementType = 'Svg'
globalThis.Markdown.elementType = 'Markdown'
globalThis.Raster.elementType = 'Raster'
function __flatten(out, v) {
  if (Array.isArray(v)) { for (var i = 0; i < v.length; i++) __flatten(out, v[i]) }
  else if (v !== null && v !== undefined && v !== false && v !== true) out.push(v)
}
globalThis.__daluo = {
  Fragment: { elementType: 'Fragment' },
  h: function (type, props) {
    var name = type && type.elementType ? type.elementType : type
    var kids = []
    for (var i = 2; i < arguments.length; i++) __flatten(kids, arguments[i])
    if (name === 'Fragment') return { type: 'Box', children: kids }
    if (name === 'Button') return globalThis.Button(props || {})
    if (name === 'Progress') return globalThis.Progress(props || {})
    if (name === 'Code') return globalThis.Code(props || {})
    if (name === 'Link') return globalThis.Link(props || {})
    if (name === 'Input') return globalThis.Input(props || {})
    if (name === 'Select') return globalThis.Select(props || {})
    if (name === 'Svg') return globalThis.Svg(props || {})
    if (name === 'Markdown') return globalThis.Markdown(props || {})
    if (name === 'Raster') return globalThis.Raster(props || {})
    var o = { type: name }
    if (props) { for (var k in props) { if (k !== 'children') o[k] = props[k] } }
    if (name === 'Text') { o.text = kids.join('') } else { o.children = kids }
    return o
  }
}
globalThis.console = { log: $.log, warn: $.warn, error: $.warn }
delete globalThis.Promise
delete globalThis.queueMicrotask
delete globalThis.setTimeout
delete globalThis.setInterval
`

/** 把不可信值转成一句人话（跨 realm 的 `instanceof Error` 是假 —— 只读结构）。 */
/** 应用 `$.ui` 的状态面（status / close / invalidate）；三个入口共用。 */
function 应用ui状态(host: ModHost, 数据: { status?: unknown; toast?: unknown; store?: unknown; commands?: unknown; open?: unknown; prompt?: unknown; turnAbort?: unknown; closed?: unknown; invalidated?: unknown }): void {
  if (typeof 数据.store === 'object' && 数据.store !== null && !Array.isArray(数据.store)) {
    host.存store?.(数据.store as Record<string, unknown>)
  }
  if (typeof 数据.turnAbort === 'string' && 数据.turnAbort !== '') host.收当前轮?.(数据.turnAbort)
  if (typeof 数据.prompt === 'object' && 数据.prompt !== null) {
    const p = 数据.prompt as { kind?: unknown; text?: unknown }
    if (p.kind === 'fill' && typeof p.text === 'string') host.设prompt?.({ kind: 'fill', text: p.text })
    else if (p.kind === 'submit') host.设prompt?.({ kind: 'submit', ...(typeof p.text === 'string' ? { text: p.text } : {}) })
  }
  if (数据.commands !== undefined) {
    const cmds = 数据.commands
    if (typeof cmds === 'object' && cmds !== null && !Array.isArray(cmds)) {
      /**
       * **宿主只留声明，不碰 handler**：context 里的 `fn` 是另一个 realm 的函数，
       * 让它落进 store 等于把沙箱对象带出沙箱（`JSON.stringify` 会静默丢函数，之后
       * `commands` 快照里出现不一致的键）。声明面只收 `description`。
       */
      const 表 = Object.create(null) as Record<string, { description: string }>
      for (const [名, 值] of Object.entries(cmds as Record<string, unknown>)) {
        const 说 = typeof 值 === 'object' && 值 !== null ? (值 as { description?: unknown }).description : undefined
        表[名] = { description: typeof 说 === 'string' ? 说 : '' }
      }
      host.设命令s?.(表)
    }
  }
  if (typeof 数据.toast === 'object' && 数据.toast !== null) {
    const t = 数据.toast as { text?: unknown; ttlMs?: unknown }
    if (typeof t.text === 'string') host.提示?.(t.text, typeof t.ttlMs === 'number' ? t.ttlMs : undefined)
  }
  if (数据.status === null || typeof 数据.status === 'string') {
    host.设状态行?.(数据.status === null ? undefined : 数据.status)
  }
  if (typeof 数据.open === 'object' && 数据.open !== null) {
    const o = 数据.open as { focus?: unknown; rows?: unknown }
    host.设打开?.({ focus: o.focus === true, ...(typeof o.rows === 'number' ? { rows: o.rows } : {}) })
  }
  if (数据.closed === true) host.设面板?.(undefined)
  if (数据.invalidated === true) host.失效?.()
}

function 一句话(e: unknown): string {
  if (typeof e === 'object' && e !== null) {
    const m = (e as { message?: unknown }).message
    if (typeof m === 'string' && m !== '') return m
  }
  return String(e)
}

/** 帧里的 `noun出` → 宿主侧事件列表（形状不对的条目直接丢）。 */
function 读名词事件s(数据: { noun出?: unknown }): 名词事件[] {
  const 出: 名词事件[] = []
  if (!Array.isArray(数据.noun出)) return 出
  for (const x of 数据.noun出) {
    if (typeof x !== 'object' || x === null) continue
    const r = x as { 名?: unknown; payload?: unknown }
    if (typeof r.名 === 'string' && r.名 !== '') 出.push({ 名: r.名, payload: r.payload })
  }
  return 出
}

/**
 * **失败帧的 store 回滚**：超时/产出被丢弃的跨入可能已经写过 `$.store`。
 * 不回滚的话，下一次成功帧会把这些「没执行完的副作用」一起交给宿主落盘。
 */
/** 成功帧的 store 提交（丢掉快照，保留本帧写入）。 */
function 提交store(context: ReturnType<typeof createContext>): void {
  try { runInContext('__frameCommit()', context, { timeout: 100 }) } catch { /* 同上 */ }
}

/**
 * **丢弃一帧**（超时 / 产出过大 / JSON 解析失败）：AC-32 的「丢弃」必须是整帧丢弃。
 * 只回滚 store 不够——`status`/`toast`/`open`/`closed`/`invalidated` 每次成功帧都会被
 * 无条件带回并应用，半截帧留下的值会在下一次任意帧里「复活」到屏上。
 */
function 丢弃帧(context: ReturnType<typeof createContext>): void {
  // 整帧回滚：UI 状态、命令/钩子/noun 监听、定时器与 store 一起回到帧首
  try {
    runInContext('__frameRollback()', context, { timeout: 100 })
  } catch { /* 实例已坏就让它坏 */ }
}

/** 宿主定时器到点：在 context 内执行并应用（单次 5s 预算）。 */
function 触发定时回调(
  context: ReturnType<typeof createContext>,
  选项: { timeout: number; filename: string },
  host: ModHost,
  id: string,
): 调用结果 {
  const 脚本 = `
    (function (id) {
      var h = __out.after[id]
      if (!h) return "{}"
      if (!h.repeat) delete __out.after[id]
      __out.staged = Object.create(null); __out.stagedKinds = Object.create(null)
      __out.closed = false; __out.invalidated = false
      __frameSnapshot()
      var err = ""
      try { h.fn() } catch (e) { err = String(e && e.message ? e.message : e) }
      return JSON.stringify({
        band: __out.band === undefined ? null : __out.band,
        pane: __out.pane === undefined ? null : __out.pane,
        status: __out.status,
        toast: (function () { var t = __out.toast; __out.toast = null; return t })(),
        open: (function () { var o = __out.open; __out.open = null; return o })(),
        prompt: (function () { var p = __out.prompt; __out.prompt = null; return p })(), noun出: (function () { var a = __out.noun出; __out.noun出 = []; return a })(), turnAbort: (function () { var r = __out.turnAbort; __out.turnAbort = null; return r })(),
        store: __out.store,
        closed: __out.closed,
        invalidated: __out.invalidated,
        logs: __out.logs.splice(0, __out.logs.length),
        error: err
      }, function (k, v) { return typeof v === "function" ? undefined : v })
    })(${JSON.stringify(id)})
  `
  let 字符串: unknown
  try {
    字符串 = runInContext(脚本, context, { ...选项, timeout: MOD_HOOK_TIMEOUT_MS })
  } catch (e) {
    丢弃帧(context)
    host.日志('warn', `mod ${选项.filename} 的定时回调失败：${一句话(e)}`)
    return {}
  }
  if (typeof 字符串 !== 'string' || 字符串.length > MOD_MAX_RESULT_CHARS) {
    丢弃帧(context)
    return {}
  }
  let 数据: { band?: unknown; pane?: unknown; status?: unknown; toast?: unknown; open?: unknown; store?: unknown; noun出?: unknown; closed?: unknown; invalidated?: unknown; logs?: unknown; error?: unknown }
  try { 数据 = JSON.parse(字符串) as typeof 数据 } catch {
    丢弃帧(context)
    return {}
  }
  应用ui状态(host, 数据)
  提交store(context)
  const 日志s = Array.isArray(数据.logs) ? (数据.logs as { level?: unknown; text?: unknown }[]) : []
  for (const l of 日志s) host.日志(l.level === 'warn' ? 'warn' : l.level === 'error' ? 'error' : 'log', typeof l.text === 'string' ? l.text : String(l.text))
  const 键s = new Set<string>()
  try {
    if (数据.band !== null && 数据.band !== undefined) host.设状态带(校验树(数据.band, 键s))
    if (数据.pane !== null && 数据.pane !== undefined) host.设面板?.(校验树(数据.pane, 键s))
    // 定时回调里新画的 Button 也要能按（否则永远「没有这个回调」）
    提交回调(context, 选项, 键s)
  } catch (e) {
    host.日志('warn', `mod ${选项.filename} 的定时回调树不合法：${一句话(e)}`)
  }
  const 事件s = 读名词事件s(数据)
  const 错误 = typeof 数据.error === 'string' && 数据.error !== '' ? 数据.error : undefined
  return { ...(事件s.length === 0 ? {} : { 名词事件s: 事件s }), ...(错误 === undefined ? {} : { 错误 }) }
}

/** 按「当前仍显示的控件 key」剪枝；失败不影响本次结果。 */
function 剪枝回调(
  context: ReturnType<typeof createContext>,
  选项: { timeout: number; filename: string },
  键s: readonly string[],
): void {
  try {
    runInContext(`__pruneCallbacks(${JSON.stringify([...键s])})`, context, 选项)
  } catch {
    // 剪枝是清理动作，失败不该把一次成功的交互判坏
  }
}

/** 把本帧 staged 合并进回调表；失败不影响本次结果。 */
function 提交回调(
  context: ReturnType<typeof createContext>,
  选项: { timeout: number; filename: string },
  键s: ReadonlySet<string>,
): void {
  try {
    runInContext(`__mergeCallbacks(${JSON.stringify([...键s])})`, context, 选项)
  } catch {
    // 提交是清理动作，失败不该把一次成功的交互判坏
  }
}

/**
 * 跑一个 mod 的源码。`源码` 必须是**已编译好的 CommonJS 形态**（`compile.ts` 把 TSX/TS/ESM 逐文件转成 CJS，
 * 见 spec 决策 3）；这里不认源码形态。
 */
/** 钩子入站载荷的字符上限（AC-40 验收 P2-4）：防上游把 2MB 的载荷接力给下游。 */
export const MOD_MAX_HOOK_PAYLOAD_CHARS = 262_144

/** 一次钩子派发的预算（spec：每条 5 秒）。 */
export const MOD_HOOK_TIMEOUT_MS = 5000

/** 收尾 JSON 的字符上限：再大就丢弃（避免宿主在 timeout 外解析一个巨型字符串）。 */
export const MOD_MAX_RESULT_CHARS = 2_000_000

export function 跑mod(源码: string, host: ModHost, 文件名 = 'mod.js', 初始store = '{}', fsHost?: (op: string, path: string, text?: string) => string): 跑mod的结果 {
  let 错误: string | undefined
  // **context 里只有一个空对象**：没有任何宿主函数/对象能从这里爬到宿主 realm
  const context = createContext({}, { codeGeneration: { strings: false, wasm: false } })
  const 选项 = { timeout: MOD_CALL_TIMEOUT_MS, filename: 文件名 }
  /**
   * **收尾必须整段在 context 内跑**（对抗复核 P1）：宿主在 `runInContext` 之外读 context 值时，
   * 一个 Proxy 的 `length` getter 或污染过的 `Array.prototype[Symbol.iterator]` 就能把宿主挂死
   * （实测 `EXIT=124`）。所以：
   * - register 的探测与调用、日志搬运、树导出、序列化，全在一次带 timeout 的跨入里；
   * - 宿主只接一个 **JSON 字符串**，再 `JSON.parse` 成自己 realm 的纯数据。
   * 这样 `校验树` 面对的是宿主对象，不碰任何 context getter。
   */
  const 收尾 = `
    (function () {
      __out.staged = Object.create(null); __out.stagedKinds = Object.create(null)
      var m = module.exports
      // CJS 函数导出只在函数名就是 register 时才当 mod（否则纯工具函数会被 $ 调用并计入装上）
      var r = typeof m === "function"
        ? (m.name === "register" ? m : null)
        : (m && m.register)
      var d = (m && typeof m === "object" && typeof m.default === "function") ? String(m.default.name) : ""
      var called = false
      var err = ""
      if (typeof r === "function") {
        called = true
        // register 抛错也把 logs/半成品树带回去：它们是诊断这件事的唯一线索
        try { r($, __on) } catch (e) { err = String(e && e.message ? e.message : e) }
      }
      // 加载期结束：之后的命令/交互/钩子都不许再注册 $.clock（宿主只在加载期排定时器）
      __out.loading = false
      __out.commandsDirty = false
      var band = __out.band === undefined ? null : __out.band
      var pane = __out.pane === undefined ? null : __out.pane
      return JSON.stringify(
        { called: called, defaultName: d, band: band, pane: pane, status: __out.status, toast: (function () { var t = __out.toast; __out.toast = null; return t })(), open: (function () { var o = __out.open; __out.open = null; return o })(), prompt: (function () { var p = __out.prompt; __out.prompt = null; return p })(), noun出: (function () { var a = __out.noun出; __out.noun出 = []; return a })(), turnAbort: (function () { var r = __out.turnAbort; __out.turnAbort = null; return r })(), store: __out.store, commands: __out.commands, after: (function () { var o = {}; for (var k in __out.after) o[k] = { ms: __out.after[k].ms, repeat: __out.after[k].repeat === true }; return o })(), closed: __out.closed, invalidated: __out.invalidated, logs: __out.logs.splice(0, __out.logs.length).slice(-50), error: err },
        function (k, v) { return typeof v === "function" ? undefined : v }
      )
    })()
  `
  let 结果字符串: unknown
  try {
    // ① 引导（把所有能力面造在 context 内）
    ;(context as { __modId?: unknown }).__modId = 文件名
    ;(context as { __initStore?: unknown }).__initStore = 初始store
    if (fsHost !== undefined) {
      /**
       * **不能把裸宿主函数放进 context**（对抗审查 P0）：函数对象的 `.constructor` 是宿主 realm 的
       * `Function`，`__fsHostRef.constructor('return process')()` 就绕开了 `codeGeneration:false`。
       * 把原型链摘掉（`Object.setPrototypeOf(fn, null)`）后只剩「能被直接调用」这一件事：
       * 没有 `.constructor` / `.call` / `.bind`，也拿不到任何宿主对象。
       */
      const 桥 = (op: string, path: string, text?: string): string => {
        // **只回字符串**：宿主异常（Error 对象）一旦穿进 context，e.constructor.constructor
        // 就是宿主 Function（实测可拿回 process）。错误也编码成 JSON 文本。
        try {
          return JSON.stringify({ ok: true, value: fsHost(op, path, text) })
        } catch (e) {
          return JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      }
      Object.setPrototypeOf(桥, null)
      ;(context as { __fsHost?: unknown }).__fsHost = 桥
    }
    runInContext(引导, context, 选项)
    // ② 模块体（**必须**走 runInContext：超时只在这一层生效）
    runInContext(源码, context, 选项)
    // ③ register($, on) + 产出导出，一次跨入
    结果字符串 = runInContext(收尾, context, 选项)
  } catch (e) {
    错误 = 一句话(e)
  }
  // ④ 宿主侧只解析**自己的**字符串/对象，不再碰 context
  let 数据: { called?: unknown; defaultName?: unknown; band?: unknown; pane?: unknown; status?: unknown; after?: unknown; store?: unknown; open?: unknown; closed?: unknown; invalidated?: unknown; logs?: unknown; error?: unknown } = {}
  if (typeof 结果字符串 === 'string') {
    if (结果字符串.length > MOD_MAX_RESULT_CHARS) {
      错误 ??= `mod 产出过大（超过 ${String(MOD_MAX_RESULT_CHARS)} 字符），已丢弃`
    } else {
      try {
        数据 = JSON.parse(结果字符串) as typeof 数据
      } catch (e) {
        错误 ??= 一句话(e)
      }
    }
  }
  if (typeof 数据.error === 'string' && 数据.error !== '') 错误 ??= 数据.error
  const 注册了 = 数据.called === true
  const 日志s = Array.isArray(数据.logs) ? (数据.logs as { level?: unknown; text?: unknown }[]) : []
  for (const l of 日志s) {
    const 级别 = l.level === 'warn' ? 'warn' : l.level === 'error' ? 'error' : 'log'
    host.日志(级别, typeof l.text === 'string' ? l.text : String(l.text))
  }
  /**
   * `export default function register` 看起来像 mod，但加载层只认**具名** `register`。
   * 只在 default 的函数名就是 `register` 时报坏——否则会误伤「纯工具模块」（spec 决定 6）。
   */
  if (!注册了 && 数据.defaultName === 'register') {
    错误 ??= '只支持具名 register（export function register）；default 导出不会被装载'
  }
  const 键s = new Set<string>()
  let 树: ModTreeNode | undefined
  let 面板: ModTreeNode | undefined
  let 校验失败 = false
  try {
    // **先两棵都校验，再应用**：跨树同 key 报错时不能出现「band 已进 store、pane 失败」的半应用
    if (数据.band !== null && 数据.band !== undefined) 树 = 校验树(数据.band, 键s)
    if (数据.pane !== null && 数据.pane !== undefined) 面板 = 校验树(数据.pane, 键s)
  } catch (e) {
    错误 ??= 一句话(e)
    树 = undefined
    面板 = undefined
    校验失败 = true
  }
  if (树 !== undefined) host.设状态带(树)
  if (面板 !== undefined) host.设面板?.(面板)
  // 只有本帧通过校验才提交回调：失败帧不能污染上一帧的按钮闭包
  if (!校验失败) 提交回调(context, 选项, 键s)
  应用ui状态(host, 数据)
  const 实例: ModInstance | undefined = 注册了
    ? {
        文件名,
        调用: (kind, key, value) => 调用mod(context, 选项, host, kind, key, value),
        事件: (名, payload) => 触发钩子(context, 选项, host, 名, payload),
        剪枝: (键s) => 剪枝回调(context, 选项, 键s),
        触发定时器: (id) => 触发定时回调(context, 选项, host, id),
        名词事件: (名, payload) => 触发名词回调(context, 选项, host, 名, payload),
        运行命令: (name, args) => 运行命令mod(context, 选项, host, name, args),
        销毁: () => {},
      }
    : undefined
  return { ...(树 === undefined ? {} : { 树 }), ...(面板 === undefined ? {} : { 面板 }), ...(数据.after === undefined ? {} : { after: 数据.after as Record<string, { ms: number; repeat?: boolean }> }), ...(错误 === undefined ? {} : { 错误 }), 注册了, ...(实例 === undefined ? {} : { 实例 }) }
}

/**
 * 触发一次交互（`press`）。**整段在 context 内跑**：回调表、执行、产出序列化同 timeout；
 * 宿主只接 `{ band, pane, logs, error }` 的 JSON，不碰任何 context 函数。
 */
function 调用mod(
  context: ReturnType<typeof createContext>,
  选项: { timeout: number; filename: string },
  host: ModHost,
  kind: 'press' | 'submit' | 'select',
  key: string,
  value: unknown,
): 调用结果 {
  /**
   * **参数内联成字符串字面量，不写 context 属性**（对抗复核实测 P1）：
   * 写 `context.__调用参数 = ...` 发生在 `runInContext` 之外——mod 定义一个 setter 死循环就能
   * 把宿主挂死，getter-only / writable:false 则让事件端点 500。内联后这一切都在 timeout 内。
   */
  const 参数 = JSON.stringify({ kind, key, value: value === undefined ? null : value })
  const 脚本 = `
    (function (参数文本) {
      __out.staged = Object.create(null); __out.stagedKinds = Object.create(null)
      __out.closed = false; __out.invalidated = false
      __frameSnapshot()
      var a = JSON.parse(参数文本)
      var cb = __out.callbacks[a.key]
      var err = ""
      if (typeof cb !== "function") {
        err = "没有这个回调：" + a.key
      } else if (__out.kinds[a.key] !== a.kind) {
        err = "事件类型不匹配：" + a.key + " 是 " + String(__out.kinds[a.key]) + "，不是 " + a.kind
      } else {
        try { cb(a.value === null ? undefined : a.value) } catch (e) { err = String(e && e.message ? e.message : e) }
      }
      var 命令变了 = __out.commandsDirty === true
      __out.commandsDirty = false
      return JSON.stringify(
        {
          band: __out.band === undefined ? null : __out.band,
          pane: __out.pane === undefined ? null : __out.pane,
          status: __out.status,
          toast: (function () { var t = __out.toast; __out.toast = null; return t })(),
          open: (function () { var o = __out.open; __out.open = null; return o })(),
          prompt: (function () { var p = __out.prompt; __out.prompt = null; return p })(), noun出: (function () { var a = __out.noun出; __out.noun出 = []; return a })(), turnAbort: (function () { var r = __out.turnAbort; __out.turnAbort = null; return r })(),
          store: __out.store,
          commands: 命令变了 ? __out.commands : undefined,
          closed: __out.closed,
          invalidated: __out.invalidated,
          logs: __out.logs.splice(0, __out.logs.length),
          error: err
        },
        function (k, v) { return typeof v === "function" ? undefined : v }
      )
    })(${JSON.stringify(参数)})
  `
  let 字符串: unknown
  try {
    字符串 = runInContext(脚本, context, 选项)
  } catch (e) {
    丢弃帧(context)
    return { 错误: 一句话(e) }
  }
  if (typeof 字符串 !== 'string' || 字符串.length > MOD_MAX_RESULT_CHARS) {
    丢弃帧(context)
    return { 错误: `交互产出过大（超过 ${String(MOD_MAX_RESULT_CHARS)} 字符）或不是字符串` }
  }
  let 数据: { band?: unknown; pane?: unknown; status?: unknown; after?: unknown; store?: unknown; commands?: unknown; open?: unknown; noun出?: unknown; closed?: unknown; invalidated?: unknown; logs?: unknown; error?: unknown }
  try {
    数据 = JSON.parse(字符串) as typeof 数据
  } catch (e) {
    丢弃帧(context)
    return { 错误: 一句话(e) }
  }
  let 错误 = typeof 数据.error === 'string' && 数据.error !== '' ? 数据.error : undefined
  const 键s = new Set<string>()
  let 树: ModTreeNode | undefined
  let 面板: ModTreeNode | undefined
  let 校验失败 = false
  try {
    // **先两棵都校验，再应用**：跨树同 key 报错时不能出现「band 已进 store、pane 失败」的半应用
    if (数据.band !== null && 数据.band !== undefined) 树 = 校验树(数据.band, 键s)
    if (数据.pane !== null && 数据.pane !== undefined) 面板 = 校验树(数据.pane, 键s)
  } catch (e) {
    错误 ??= 一句话(e)
    树 = undefined
    面板 = undefined
    校验失败 = true
  }
  if (树 !== undefined) host.设状态带(树)
  if (面板 !== undefined) host.设面板?.(面板)
  // 只有本帧通过校验才提交回调：失败帧不能污染上一帧的按钮闭包
  if (!校验失败) 提交回调(context, 选项, 键s)
  应用ui状态(host, 数据)
  提交store(context)
  const 日志s = Array.isArray(数据.logs) ? (数据.logs as { level?: unknown; text?: unknown }[]) : []
  for (const l of 日志s) {
    const 级别 = l.level === 'warn' ? 'warn' : l.level === 'error' ? 'error' : 'log'
    host.日志(级别, typeof l.text === 'string' ? l.text : String(l.text))
  }
  const 事件s = 读名词事件s(数据)
  return { ...(树 === undefined ? {} : { 树 }), ...(面板 === undefined ? {} : { 面板 }), ...(事件s.length === 0 ? {} : { 名词事件s: 事件s }), ...(错误 === undefined ? {} : { 错误 }) }
}


/**
 * **执行一条 mod 命令**（`$.command.register(name, { run })`，spec AC-32）。
 *
 * 与交互/钩子同一条纪律：整段在一次带 `timeout` 的 `runInContext` 里跑，宿主只接 JSON 字符串；
 * 回调表与 handler 都留在 context 内。预算用钩子级 5s——命令是用户主动触发的动作，不是渲染帧。
 */
function 运行命令mod(
  context: ReturnType<typeof createContext>,
  选项: { timeout: number; filename: string },
  host: ModHost,
  name: string,
  args?: string,
): 调用结果 {
  const 参数 = JSON.stringify({ name, args: args ?? '' })
  const 脚本 = `
    (function (参数文本) {
      __out.staged = Object.create(null); __out.stagedKinds = Object.create(null)
      __out.closed = false; __out.invalidated = false
      __frameSnapshot()
      var a = JSON.parse(参数文本)
      var c = __out.commands[a.name]
      var err = ""
      if (c === undefined) {
        err = "没有这条命令：" + a.name + "（用 /mods " + String(__modId) + " 看可用的）"
      } else if (typeof c.fn !== "function") {
        err = "命令没有可执行实现：" + a.name
      } else {
        try { c.fn(a.args) } catch (e) { err = String(e && e.message ? e.message : e) }
      }
      // 命令里也可能再 register（动态命令面）：执行后再看有没有变
      var 命令变了 = __out.commandsDirty === true
      __out.commandsDirty = false
      return JSON.stringify(
        {
          band: __out.band === undefined ? null : __out.band,
          pane: __out.pane === undefined ? null : __out.pane,
          status: __out.status,
          toast: (function () { var t = __out.toast; __out.toast = null; return t })(),
          open: (function () { var o = __out.open; __out.open = null; return o })(),
          prompt: (function () { var p = __out.prompt; __out.prompt = null; return p })(), noun出: (function () { var a = __out.noun出; __out.noun出 = []; return a })(), turnAbort: (function () { var r = __out.turnAbort; __out.turnAbort = null; return r })(),
          store: __out.store,
          commands: 命令变了 ? __out.commands : undefined,
          closed: __out.closed,
          invalidated: __out.invalidated,
          logs: __out.logs.splice(0, __out.logs.length),
          error: err
        },
        function (k, v) { return typeof v === "function" ? undefined : v }
      )
    })(${JSON.stringify(参数)})
  `
  let 字符串: unknown
  try {
    字符串 = runInContext(脚本, context, { ...选项, timeout: MOD_HOOK_TIMEOUT_MS })
  } catch (e) {
    // 超时帧必须整帧丢弃（store/status/树/命令变更都不许留到下一次）
    丢弃帧(context)
    return { 错误: 一句话(e) }
  }
  if (typeof 字符串 !== 'string' || 字符串.length > MOD_MAX_RESULT_CHARS) {
    丢弃帧(context)
    return { 错误: `命令产出过大（超过 ${String(MOD_MAX_RESULT_CHARS)} 字符）或不是字符串` }
  }
  let 数据: { band?: unknown; pane?: unknown; status?: unknown; toast?: unknown; open?: unknown; store?: unknown; commands?: unknown; noun出?: unknown; closed?: unknown; invalidated?: unknown; logs?: unknown; error?: unknown }
  try {
    数据 = JSON.parse(字符串) as typeof 数据
  } catch (e) {
    丢弃帧(context)
    return { 错误: 一句话(e) }
  }
  let 错误 = typeof 数据.error === 'string' && 数据.error !== '' ? 数据.error : undefined
  const 键s = new Set<string>()
  let 树: ModTreeNode | undefined
  let 面板: ModTreeNode | undefined
  let 校验失败 = false
  try {
    if (数据.band !== null && 数据.band !== undefined) 树 = 校验树(数据.band, 键s)
    if (数据.pane !== null && 数据.pane !== undefined) 面板 = 校验树(数据.pane, 键s)
  } catch (e) {
    错误 ??= 一句话(e)
    树 = undefined
    面板 = undefined
    校验失败 = true
  }
  if (树 !== undefined) host.设状态带(树)
  if (面板 !== undefined) host.设面板?.(面板)
  // 命令可能画出新控件：只在整帧通过校验后提交回调
  if (!校验失败) 提交回调(context, 选项, 键s)
  应用ui状态(host, 数据)
  提交store(context)
  const 日志s = Array.isArray(数据.logs) ? (数据.logs as { level?: unknown; text?: unknown }[]) : []
  for (const l of 日志s) {
    const 级别 = l.level === 'warn' ? 'warn' : l.level === 'error' ? 'error' : 'log'
    host.日志(级别, typeof l.text === 'string' ? l.text : String(l.text))
  }
  const 事件s = 读名词事件s(数据)
  return { ...(树 === undefined ? {} : { 树 }), ...(面板 === undefined ? {} : { 面板 }), ...(事件s.length === 0 ? {} : { 名词事件s: 事件s }), ...(错误 === undefined ? {} : { 错误 }) }
}

/**
 * **派发一次生命周期事件**（spec 决策 9）：**每条 handler 独立一次 runInContext / 独立 5 秒预算**。
 * 这样一条死循环只失败它自己：前面的结果/日志/树都保留，后面的 handler 照常跑。
 * 超时那一条的树残留会被清掉（否则下一次派发会把半截树重新应用）。
 */
function 触发钩子(
  context: ReturnType<typeof createContext>,
  选项: { timeout: number; filename: string },
  host: ModHost,
  名: string,
  payload: unknown,
): 钩子结果 {
  let 参数: string
  try {
    参数 = JSON.stringify(payload ?? null)
  } catch (e) {
    return { 结果s: [], 错误: `事件 payload 不能 JSON 化：${一句话(e)}` }
  }
  if (参数.length > MOD_MAX_HOOK_PAYLOAD_CHARS) {
    return { 结果s: [], 错误: `事件 payload 超过 ${String(MOD_MAX_HOOK_PAYLOAD_CHARS)} 字符` }
  }
  let 数量 = 0
  try {
    数量 = Number(runInContext(`(__out.hooks[${JSON.stringify(名)}] || []).length`, context, 选项))
  } catch (e) {
    return { 结果s: [], 错误: 一句话(e) }
  }
  if (!Number.isFinite(数量) || 数量 <= 0) return { 结果s: [] }

  const 结果s: unknown[] = []
  const 错s: string[] = []
  const 事件s: 名词事件[] = []
  // 链式载荷：next({...}) 改写的值对**后续** handler 可见（AC-40）
  let 载荷文本 = 参数
  for (let i = 0; i < 数量; i += 1) {
    const 本次载荷 = 载荷文本
    const 脚本 = `
      (function (事件名, 载荷文本, 序号) {
        __out.staged = Object.create(null); __out.stagedKinds = Object.create(null)
        __out.nextSet = false; __out.nextValue = null
        __frameSnapshot()
        var hs = __out.hooks[事件名] || []
        var h = hs[序号]
        if (typeof h !== "function") return JSON.stringify({ missing: true })
        var 载荷 = JSON.parse(载荷文本)
        var out
        try {
          var r = h(载荷, function next(v) {
            var 值 = v === undefined ? {} : v
            var 文本
            try {
              文本 = JSON.stringify(值, function (key, x) {
                if (typeof x === 'function' || typeof x === 'symbol') throw new Error('不能 JSON 化')
                return x
              })
            } catch (e) { throw new Error('next 的值不能 JSON 化') }
            if (typeof 文本 !== "string") throw new Error('next 的值不能 JSON 化')
            if (文本.length > 65536) throw new Error('next 的值超过 65536 字符')
            // **存快照而不是活引用**：否则 next(o) 之后改 o 就能绕过上面的校验（AC-40 验收 P1-2）
            globalThis.__out.nextValue = JSON.parse(文本)
            globalThis.__out.nextSet = true
            return {}
          })
          var v = null
          try { v = r === undefined ? null : JSON.parse(JSON.stringify(r)) } catch (e) { v = null }
          out = { ok: true, value: v }
        } catch (e) {
          out = { ok: false, error: String(e && e.message ? e.message : e) }
        }
        var 命令变了 = __out.commandsDirty === true
        __out.commandsDirty = false
        return JSON.stringify(
          {
            out: out,
            nextSet: __out.nextSet === true,
            next: __out.nextValue,
            band: __out.band === undefined ? null : __out.band,
            pane: __out.pane === undefined ? null : __out.pane,
            status: __out.status,
            toast: (function () { var t = __out.toast; __out.toast = null; return t })(),
            open: (function () { var o = __out.open; __out.open = null; return o })(),
            prompt: (function () { var p = __out.prompt; __out.prompt = null; return p })(), noun出: (function () { var a = __out.noun出; __out.noun出 = []; return a })(), turnAbort: (function () { var r = __out.turnAbort; __out.turnAbort = null; return r })(),
            store: __out.store,
            commands: 命令变了 ? __out.commands : undefined,
            closed: __out.closed,
            invalidated: __out.invalidated,
            logs: __out.logs.splice(0, __out.logs.length)
          },
          function (k, v) { return typeof v === "function" ? undefined : v }
        )
      })(${JSON.stringify(名)}, ${JSON.stringify(本次载荷)}, ${String(i)})
    `
    let 字符串: unknown
    try {
      字符串 = runInContext(脚本, context, { ...选项, timeout: MOD_HOOK_TIMEOUT_MS })
    } catch (e) {
      错s.push(一句话(e))
      // 超时帧整帧丢弃：树/store/status 都不许留到下一次派发
      丢弃帧(context)
      continue
    }
    if (typeof 字符串 !== 'string' || 字符串.length > MOD_MAX_RESULT_CHARS) {
      错s.push('钩子产出过大或不是字符串')
      丢弃帧(context)
      continue
    }
    let 数据: { out?: unknown; nextSet?: unknown; next?: unknown; band?: unknown; pane?: unknown; status?: unknown; open?: unknown; store?: unknown; commands?: unknown; noun出?: unknown; closed?: unknown; invalidated?: unknown; logs?: unknown }
    try {
      数据 = JSON.parse(字符串) as typeof 数据
    } catch (e) {
      错s.push(一句话(e))
      丢弃帧(context)
      continue
    }
    const 单条 = (typeof 数据.out === 'object' && 数据.out !== null ? 数据.out : {}) as { ok?: unknown; value?: unknown; error?: unknown }
    if (单条.ok === true) 结果s.push(单条.value)
    else 错s.push(typeof 单条.error === 'string' ? 单条.error : 'handler 失败')
    // next 改写只影响后续 handler 看到的载荷；宿主行为不看它（tool.call 仍只按 deny）
    if (数据.nextSet === true) {
      try {
        载荷文本 = JSON.stringify(数据.next ?? null)
      } catch {
        // next 值已在 context 内校验过；这里兜底不改载荷
      }
    }

    应用ui状态(host, 数据)
    for (const e of 读名词事件s(数据)) 事件s.push(e)
    提交store(context)
    const 日志s = Array.isArray(数据.logs) ? (数据.logs as { level?: unknown; text?: unknown }[]) : []
    for (const l of 日志s) {
      const 级别 = l.level === 'warn' ? 'warn' : l.level === 'error' ? 'error' : 'log'
      host.日志(级别, typeof l.text === 'string' ? l.text : String(l.text))
    }
    const 键s = new Set<string>()
    let 树: ModTreeNode | undefined
    let 面板: ModTreeNode | undefined
    let 校验失败 = false
    try {
      if (数据.band !== null && 数据.band !== undefined) 树 = 校验树(数据.band, 键s)
      if (数据.pane !== null && 数据.pane !== undefined) 面板 = 校验树(数据.pane, 键s)
    } catch (e) {
      错s.push(一句话(e))
      校验失败 = true
    }
    if (!校验失败) {
      if (树 !== undefined) host.设状态带(树)
      if (面板 !== undefined) host.设面板?.(面板)
      // 只有这一帧真的报了树才提交回调；否则会把「没进树的 Button」也提交进去
      if (树 !== undefined || 面板 !== undefined) 提交回调(context, 选项, 键s)
    }
  }
  let 最终载荷: unknown
  try { 最终载荷 = JSON.parse(载荷文本) } catch { 最终载荷 = undefined }
  return { 结果s, 最终载荷, ...(事件s.length === 0 ? {} : { 名词事件s: 事件s }), ...(错s.length === 0 ? {} : { 错误: 错s.join('; ') }) }
}

/**
 * **跨 mod noun 广播的接收端**（spec AC-38）：把别的 mod 发来的事件送进本 context 的 noun 监听。
 * 与命令/钩子同一条纪律：整段一次 `runInContext`（5s），宿主只收 JSON；失败整帧丢弃。
 */
function 触发名词回调(
  context: ReturnType<typeof createContext>,
  选项: { timeout: number; filename: string },
  host: ModHost,
  名: string,
  payload: unknown,
): 调用结果 {
  let 参数: string
  try {
    参数 = JSON.stringify(payload ?? null)
  } catch (e) {
    return { 错误: `noun payload 不能 JSON 化：${一句话(e)}` }
  }
  const 脚本 = `
    (function (事件名, 载荷文本) {
      __out.staged = Object.create(null); __out.stagedKinds = Object.create(null)
      __out.closed = false; __out.invalidated = false
      __frameSnapshot()
      var hs = (__out.nounHooks[事件名] || []).slice()
      var 载荷 = JSON.parse(载荷文本)
      var err = ""
      for (var i = 0; i < hs.length; i++) {
        try { hs[i](载荷) } catch (e) { err = String(e && e.message ? e.message : e) }
      }
      return JSON.stringify({
        band: __out.band === undefined ? null : __out.band,
        pane: __out.pane === undefined ? null : __out.pane,
        status: __out.status,
        toast: (function () { var t = __out.toast; __out.toast = null; return t })(),
        open: (function () { var o = __out.open; __out.open = null; return o })(),
        prompt: (function () { var p = __out.prompt; __out.prompt = null; return p })(), noun出: (function () { var a = __out.noun出; __out.noun出 = []; return a })(),
        turnAbort: (function () { var r = __out.turnAbort; __out.turnAbort = null; return r })(),
        store: __out.store,
        closed: __out.closed,
        invalidated: __out.invalidated,
        logs: __out.logs.splice(0, __out.logs.length),
        error: err
      }, function (k, v) { return typeof v === "function" ? undefined : v })
    })(${JSON.stringify(名)}, ${JSON.stringify(参数)})
  `
  let 字符串: unknown
  try {
    字符串 = runInContext(脚本, context, { ...选项, timeout: MOD_HOOK_TIMEOUT_MS })
  } catch (e) {
    丢弃帧(context)
    return { 错误: 一句话(e) }
  }
  if (typeof 字符串 !== 'string' || 字符串.length > MOD_MAX_RESULT_CHARS) {
    丢弃帧(context)
    return { 错误: 'noun 监听产出过大或不是字符串' }
  }
  let 数据: { band?: unknown; pane?: unknown; status?: unknown; toast?: unknown; open?: unknown; store?: unknown; noun出?: unknown; closed?: unknown; invalidated?: unknown; logs?: unknown; error?: unknown }
  try {
    数据 = JSON.parse(字符串) as typeof 数据
  } catch (e) {
    丢弃帧(context)
    return { 错误: 一句话(e) }
  }
  let 错误 = typeof 数据.error === 'string' && 数据.error !== '' ? 数据.error : undefined
  const 键s = new Set<string>()
  let 树: ModTreeNode | undefined
  let 面板: ModTreeNode | undefined
  let 校验失败 = false
  try {
    if (数据.band !== null && 数据.band !== undefined) 树 = 校验树(数据.band, 键s)
    if (数据.pane !== null && 数据.pane !== undefined) 面板 = 校验树(数据.pane, 键s)
  } catch (e) {
    错误 ??= 一句话(e)
    树 = undefined
    面板 = undefined
    校验失败 = true
  }
  if (树 !== undefined) host.设状态带(树)
  if (面板 !== undefined) host.设面板?.(面板)
  if (!校验失败) 提交回调(context, 选项, 键s)
  应用ui状态(host, 数据)
  提交store(context)
  const 日志s = Array.isArray(数据.logs) ? (数据.logs as { level?: unknown; text?: unknown }[]) : []
  for (const l of 日志s) {
    const 级别 = l.level === 'warn' ? 'warn' : l.level === 'error' ? 'error' : 'log'
    host.日志(级别, typeof l.text === 'string' ? l.text : String(l.text))
  }
  const 事件s = 读名词事件s(数据)
  return { ...(树 === undefined ? {} : { 树 }), ...(面板 === undefined ? {} : { 面板 }), ...(事件s.length === 0 ? {} : { 名词事件s: 事件s }), ...(错误 === undefined ? {} : { 错误 }) }
}
