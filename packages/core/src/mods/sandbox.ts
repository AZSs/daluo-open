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
  /** mod 说「我变了，重新拉一次」——一期宿主只在加载时拉一次，故这是 no-op（spec 决策 4′）。 */
  失效: () => void
  /** mod 的日志（写宿主的诊断面；不进模型上下文）。 */
  日志: (level: 'log' | 'warn' | 'error', 文本: string) => void
}

export interface 跑mod的结果 {
  树?: ModTreeNode
  /** mod 抛了没？抛了什么（入口据此记一条「这个 mod 坏了」，而不是让整个 TUI 崩）。 */
  错误?: string
  /** 有没有调用 `register`（只有调了的才算一个 mod，与 wave 同口径）。 */
  注册了: boolean
}

/**
 * **引导脚本**（在 context 内跑一次）：把能力面与元素构造器都**造在 context 自己这一侧**。
 *
 * 为什么是字符串而不是宿主对象：宿主函数带进来的 `.constructor` 就是宿主的 `Function`，
 * 那句话是绕开一切 `codeGeneration` 限制的万能钥匙（第一轮审查 P1-3 的实测）。
 */
const 引导 = `
globalThis.__out = { band: null, logs: [] }
globalThis.module = { exports: {} }
globalThis.exports = globalThis.module.exports
var $ = {
  mod: { id: __modId },
  ui: {
    设状态带: function (t) { globalThis.__out.band = t },
    失效: function () {}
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
globalThis.__on = function (名) {
  globalThis.__out.logs.push({ level: 'warn', text: __modId + ': 一期不支持事件钩子（注册了 ' + String(名) + '）——只做状态带' })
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
globalThis.Text.elementType = 'Text'
globalThis.Box.elementType = 'Box'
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
function 一句话(e: unknown): string {
  if (typeof e === 'object' && e !== null) {
    const m = (e as { message?: unknown }).message
    if (typeof m === 'string' && m !== '') return m
  }
  return String(e)
}

/**
 * 跑一个 mod 的源码。`源码` 必须是**已编译好的 CommonJS 形态**（`compile.ts` 把 TSX/TS/ESM 逐文件转成 CJS，
 * 见 spec 决策 3）；这里不认源码形态。
 */
/** 收尾 JSON 的字符上限：再大就丢弃（避免宿主在 timeout 外解析一个巨型字符串）。 */
export const MOD_MAX_RESULT_CHARS = 2_000_000

export function 跑mod(源码: string, host: ModHost, 文件名 = 'mod.js'): 跑mod的结果 {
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
      var band = __out.band === undefined ? null : __out.band
      return JSON.stringify(
        { called: called, defaultName: d, band: band, logs: __out.logs.slice(-50), error: err },
        function (k, v) { return typeof v === "function" ? undefined : v }
      )
    })()
  `
  let 结果字符串: unknown
  try {
    // ① 引导（把所有能力面造在 context 内）
    ;(context as { __modId?: unknown }).__modId = 文件名
    runInContext(引导, context, 选项)
    // ② 模块体（**必须**走 runInContext：超时只在这一层生效）
    runInContext(源码, context, 选项)
    // ③ register($, on) + 产出导出，一次跨入
    结果字符串 = runInContext(收尾, context, 选项)
  } catch (e) {
    错误 = 一句话(e)
  }
  // ④ 宿主侧只解析**自己的**字符串/对象，不再碰 context
  let 数据: { called?: unknown; defaultName?: unknown; band?: unknown; logs?: unknown; error?: unknown } = {}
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
  let 树: ModTreeNode | undefined
  if (数据.band !== null && 数据.band !== undefined) {
    try {
      树 = 校验树(数据.band)
      host.设状态带(树)
    } catch (e) {
      错误 ??= 一句话(e)
    }
  }
  return { ...(树 === undefined ? {} : { 树 }), ...(错误 === undefined ? {} : { 错误 }), 注册了 }
}
