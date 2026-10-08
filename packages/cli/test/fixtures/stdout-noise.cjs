/**
 * 「某个依赖库在运行期往 stdout 打了一行日志」的替身 —— `G9-06` 的 e2e **消费方**
 * （spec/cli-stdout-guard.md，上游出处：`.scratch/agent-gap-research/G-cc-codex-opencode.md:172`）。
 *
 * 为什么需要它：仓内 `packages/core/src` 与 `packages/server/src` 里 `console.log` **0 命中**
 * ⇒ 「脏行」在仓内**没有**可改的落点，只能来自外部（依赖库 / 插件 / 将来的遗漏点）。
 * 本文件就是对那类外部代码的**忠实替身**：它不 import 任何本仓模块、只是往 stdout 写一行。
 *
 * 用法：`NODE_OPTIONS=--require=<本文件>` 起 `daluo run`。
 *
 * ⚠️ **为什么用轮询而不是固定 sleep**：守卫的安装时刻取决于 CLI 里几个 `await import` 的耗时
 * （不确定），所以「睡 N 毫秒再打日志」这种写法会在慢机器上打到守卫**之前**——那行就落到 stdout，
 * 判据会以一种**看起来像实现坏了**的方式红掉。轮询「`process.stdout.write` 是否已被接管」把
 * 不确定性消掉：**守卫一装上就立刻打**，此时必然过守卫。
 *
 * ⚠️ 没装守卫的那些档（`text`）走 `beforeExit` 兜底 —— 它在「事件循环排空」时触发、**早于 stdio 关闭**，
 * 所以那行确实会落到 stdout（这正是 e2e 里阴性对照要看到的现象）。
 * 两个分支都**不依赖时序**。
 */
const NOISE = '[daluo-vendor] 这是一行依赖库日志（不是 JSON）'

const initial = process.stdout.write
let fired = false
function emit() {
  if (fired) return
  fired = true
  console.log(NOISE)
}

// ① 结构化档：守卫一旦接管 stdout 就打（必然被它处理）。
// ⚠️ `unref()` 是**必须**的：没有它，「守卫**没**装上」时这个重复定时器会让事件循环
// **永不排空** ⇒ 子进程挂到测试超时 ⇒ 判据以「超时」而不是「断言失败」现形（本仓明令：
// 超时不算判据抓住人，与「崩出来的红」同类）。挂上 `unref()` 之后，同样的情形会走 ② 的
// `beforeExit` 兜底，以**干净的断言红**现形。
const poll = setInterval(() => {
  if (process.stdout.write !== initial) {
    clearInterval(poll)
    emit()
  }
}, 5)
poll.unref()

// ② 没有守卫的档（text）：事件循环排空时打（emit 是同步的 ⇒ 不会让 beforeExit 循环触发）。
process.on('beforeExit', () => {
  clearInterval(poll)
  emit()
})
