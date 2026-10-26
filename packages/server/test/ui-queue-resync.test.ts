import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { SessionEvent } from '@daluo/core/internal'

/**
 * **待发队列的「一次拉回」**（`P1-77` 收口，2026-10-23）。
 *
 * 缺陷对象（两处，同一根因：把队列当成**只有自己会改**的东西）：
 * ① 队列面板只在「自己点的那几下」（`queueOp` 里直接重取）和「投递」时刷新 ——
 *    别人改的那条**是事件**（`session/inbox.ts` 里 `inbox/queued|edited|removed|requeued` 一个动作一条），
 *    但 `render()` 只认 `message/user` 的 `inboxId` ⇒ 另一个标签页/设备撤掉的项一直挂在面板上。
 * ② `/events` 的 `EventSource` 断线会**自动重连**（带 `Last-Event-ID` 补帧），但补的是**事件**：
 *    「此刻的队列/运行态」本来就有独立入口（`/queue` 读日志 fold 态、`/running` 读进程内运行态），
 *    而页面在重连后一次都没有回去问 ⇒ 断线期间的变化要等下一次事件才对齐。
 *
 * 判据落在**纯函数出口**（`page.js` 的 `queue-sync` 区段，`new Function` 求值），不是「源码里恰好有那行」：
 * 每条都带变异对照（改坏了必须红）。
 */

const UI = readFileSync(new URL('../src/ui/page.js', import.meta.url), 'utf8')

/** 去注释（注释里提到名字不算表态——假绿的经典来源）。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 切片：从 `起标记` 到其后第一个 `收尾`。都找不到就抛（别静默返回空串）。 */
function slice(src: string, 起标记: string, 收尾: string): string {
  const 起 = src.indexOf(起标记)
  if (起 < 0) throw new Error(`找不到起点：${起标记}`)
  const 止 = src.indexOf(收尾, 起 + 起标记.length)
  if (止 < 0) throw new Error(`找不到收尾：${收尾}`)
  return src.slice(起, 止 + 收尾.length)
}

/** `queue-sync` 纯函数区段（判据求值的就是这段**发出去的字节**）。 */
function 队列区段(source = UI): string {
  const 起 = source.indexOf('/* queue-sync:start')
  const 止 = source.indexOf('/* queue-sync:end */')
  if (起 < 0 || 止 < 0) throw new Error('找不到 queue-sync 区段')
  return source.slice(起, 止)
}

type 判定 = (ev: { type: string; inboxId?: string }) => boolean

/** 区段必须**恰好一处**且真能求值成函数（标记重复/切出半截都当场红）。 */
function load队列可能变了(source = UI): 判定 {
  expect(source.indexOf('/* queue-sync:start'), '标记必须恰好一处').toBe(source.lastIndexOf('/* queue-sync:start'))
  const code = 队列区段(source)
  expect(code.length, '切出来的必须是真源码').toBeGreaterThan(200)
  return new Function(`${code}\nreturn 队列可能变了`)() as 判定
}

/** 一段函数体里「A 是否排在 B 之前」（用来钉接线顺序，纯文本谓词便于喂变异样本）。 */
export function 先于(body: string, a: string, b: string): boolean {
  const i = body.indexOf(a)
  const j = body.indexOf(b)
  return i >= 0 && j >= 0 && i < j
}

describe('待发队列：一次拉回（P1-77）', () => {
  it('★ 纯函数：投递 + 四种 inbox 动作都算「队列可能变了」，别的类型不算', () => {
    const 变了吗 = load队列可能变了()
    // ① 投递：带 inboxId 的 message/user（`session/inbox.ts` 的投递回执与消息同一条事件）
    expect(变了吗({ type: 'message/user', inboxId: 'i-1' }), '投递 ⇒ 队列少一条').toBe(true)
    // ② 队列本身的四个动作（别人做的也只有这四条事件）
    for (const t of ['inbox/queued', 'inbox/edited', 'inbox/removed', 'inbox/requeued']) {
      expect(变了吗({ type: t }), `${t} ⇒ 队列变了`).toBe(true)
    }
    // ③ 不动队列的类型（用户直接发的消息没有 inboxId；过程事件与队列无关）
    expect(变了吗({ type: 'message/user' }), '直接发的用户消息不动队列').toBe(false)
    for (const t of ['assistant/delta', 'message/assistant', 'tool-call', 'tool/result', 'ask/requested', 'session/created']) {
      expect(变了吗({ type: t }), `${t} 不该触发重取`).toBe(false)
    }
    // ④ **前缀匹配不算数**：词表是闭合的四个名字，不是「以 inbox/ 开头」
    expect(变了吗({ type: 'inbox/nope' }), '不认识的 inbox/* 不该触发（否则词表加了新类型会静默连坐）').toBe(false)
  })

  it('★ 词表不另抄一份：函数里列的 `inbox/*` 与事件联合里的**同源**（新加一条必须当场决定刷不刷）', () => {
    // 联合取 schema 本身（单一真相），不看源码文本
    const 联合里 = (SessionEvent as unknown as { options: { shape: { type: { value: string } } }[] }).options
      .map((o) => o.shape.type.value).filter((t) => t.startsWith('inbox/')).sort()
    expect(联合里.length, '联合里确实有 inbox/* 事件').toBeGreaterThan(0)
    const 区段 = stripComments(队列区段())
    const 函数里 = [...区段.matchAll(/'inbox\/[a-z-]+'/g)].map((m) => m[0].slice(1, -1)).sort()
    expect(函数里, '两处词表必须一致（缺一个 ⇒ 那条队列动作不刷新；多一个 ⇒ 拼错的名字静默失效）').toEqual(联合里)
  })

  it('★ 变异对照：放宽成前缀匹配 / 砍成只看投递，两种改坏都必须红', () => {
    const 原 = `return ev.type === 'inbox/queued' || ev.type === 'inbox/edited' ||
      ev.type === 'inbox/removed' || ev.type === 'inbox/requeued'`
    expect(队列区段(), '变异锚点必须命中（否则下面两条阴性是假的）').toContain(原)
    const 放宽 = UI.replace(原, "return ev.type.indexOf('inbox/') === 0")
    expect(放宽, '变异必须真的改到源码').not.toBe(UI)
    expect(load队列可能变了(放宽)({ type: 'inbox/nope' }), '前缀匹配 ⇒ 不认识的类型也触发').toBe(true)
    const 砍掉 = UI.replace(原, 'return false')
    expect(load队列可能变了(砍掉)({ type: 'inbox/removed' }), '只认投递 ⇒ 别人撤掉的项永远不下面板').toBe(false)
  })

  it('★ 接线：`render()` 在**事件入口**就问一次队列（单点，不是每个分支各写一遍）', () => {
    const 体 = stripComments(slice(UI, 'function render(ev) {', '\n  }\n'))
    expect(体, '入口处按「队列可能变了」重取').toContain('if (队列可能变了(ev)) loadQueue()')
    // 单点：原来 `message/user` 分支里那份内联重取必须**并进这一处**（两份表达式会各自漂）
    expect(体.match(/loadQueue\(\)/g)?.length, 'render 体里只留一处 loadQueue()').toBe(1)
    // 放在最前：后面每个分支都 return 走了（系统注入那条、兜底那条），写在分支里就会漏
    expect(先于(体, 'if (队列可能变了(ev)) loadQueue()', "if (ev.type === 'message/user')"), '重取先于分支').toBe(true)
  })

  it('★ 接线：`/events` **每连上一次**（首连与重连同一条路）就回去问 queue + 运行态', () => {
    const 体 = stripComments(slice(UI, 'es.onopen = function () {', '\n    }\n'))
    expect(体, '连上后一次拉回队列（/queue 读的就是日志 fold 态）').toContain('loadQueue()')
    expect(体, '连上后重新探运行态（跑着的回合要接回 /live）').toContain('探运行态(name)')
    // 换会话后旧订阅的 onopen 不该动新会话的面板（与其它异步回调同一条纪律），且它必须是**第一句**
    expect(体, '当前会话已换就什么都不做').toContain('if (current !== name) return')
    expect(先于(体, 'if (current !== name) return', 'loadQueue()'), '换会话守卫先于两次拉取').toBe(true)
    expect(先于(体, 'if (current !== name) return', '探运行态(name)'), '换会话守卫先于探运行态').toBe(true)
  })

  it('★ 拉取点只有三处：连上 / 事件说队列变了 / 运行态变了（多一处就是第二条真相）', () => {
    // `loadQueue()` 的调用点（定义处不计）：`es.onopen`、`render()` 的那一处、`setRunning()` 的一处
    expect(UI.match(/loadQueue\(\)/g)?.length, 'loadQueue 定义 + 三个调用点').toBe(4)
    // subscribe **自己**不再单独拉（拉取点在 onopen 里，两条路上各写一份就会各自漂）
    const 订阅 = stripComments(slice(UI, 'function subscribe(name, jumpSeq) {', '\n  }\n'))
    expect(订阅.match(/loadQueue\(\)/g)?.length, 'subscribe 里只有 onopen 那一处').toBe(1)
    expect(UI.match(/探运行态\(/g)?.length, '探运行态：定义 + onopen 一处调用').toBe(2)
  })

  it('★ 变异对照：onopen 里去掉 `loadQueue()` ⇒ 「连上就拉回队列」那条必须红', () => {
    const 原 = slice(UI, 'es.onopen = function () {', '\n    }\n')
    expect(原, '变异锚点必须命中').toContain('loadQueue()')
    const 变异 = 原.replace('      loadQueue()\n', '')
    expect(变异, '变异必须真的改到源码').not.toBe(原)
    const 体 = stripComments(变异)
    expect(体.includes('loadQueue()'), '去掉之后体里就没有它了').toBe(false)
    expect(先于(体, 'if (current !== name) return', '探运行态(name)'), '探运行态还在（这条变异只动队列那半）').toBe(true)
  })
})
