// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `traj-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
export var TRAJ_KIND = {
  'user': ['USER', 'kt-user'], 'assistant-text': ['ASSISTANT', 'kt-assistant'], 'tool-call': ['TOOL', 'kt-tool'],
  'subagent': ['SUBAGENT', 'kt-sub'], 'workflow': ['WORKFLOW', 'kt-sub'], 'team': ['TEAM', 'kt-sub'],
  'compaction': ['COMPACTION', 'kt-sys'], 'ask': ['ASK', 'kt-sys'], 'inbox': ['INBOX', 'kt-sys'],
  'feedback': ['FEEDBACK', 'kt-sys'], 'goal': ['GOAL', 'kt-sys'], 'todo': ['TODO', 'kt-sys'], 'event': ['EVENT', 'kt-sys']
}
/** kind → [徽章文字, 样式档]（认不出的 kind 也要有徽章——轨迹不许静默丢行）。 */
export function trajKind(kind) { return TRAJ_KIND[kind] || [String(kind).toUpperCase(), 'kt-sys'] }
/**
 * 投影 → 平铺的行（preamble + 每回合[回合首行的 cells 与各 step 的 cells]，顺序即发生序）。
 * turnStart 只标在回合的**第一行**上（dsh 的 data-turn-start：那条 2px 分隔线与左上角 Turn 标签）。
 */
export function flatTrajRows(t) {
  var rows = []
  ;(t.preamble || []).forEach(function (c) { rows.push(trajRow(c, null, false)) })
  ;(t.turns || []).forEach(function (turn, ti) {
    var cells = turn.cells.concat((turn.steps || []).reduce(function (acc, st) { return acc.concat(st.cells) }, []))
    cells.forEach(function (c, ci) { rows.push(trajRow(c, ti + 1, ci === 0)) })
  })
  return rows
}
export function trajRow(c, turn, turnStart) {
  var k = trajKind(c.kind)
  // ts/durationMs 逐字来自投影（服务端算的实测值，见 spec/web-ui.md 决策 53）；
  // 缺就**不给**——导轨的时间投影据此把这一行排除在外，而不是编一个位置出来。
  return { kind: c.kind, badge: k[0], cls: k[1], label: c.label || '', seq: c.fromSeq, toSeq: c.toSeq,
           ref: c.ref || '', turn: turn, turnStart: turnStart,
           ts: typeof c.ts === 'string' ? c.ts : '', durationMs: typeof c.durationMs === 'number' ? c.durationMs : null }
}
/** 关键词过滤（大小写不敏感；空词返回全部）。**只看呈现字段**，不碰正文。 */
export function filterTrajRows(rows, q) {
  var kw = String(q || '').trim().toLowerCase()
  if (kw === '') return rows
  return rows.filter(function (r) {
    return (r.label + ' ' + r.kind + ' ' + r.badge + ' ' + r.ref + ' seq' + r.seq).toLowerCase().indexOf(kw) >= 0
  })
}
/**
 * 泳道（dsh 'timeline.ts' 的 'laneFor'：工具=2 / 消息=1 / 其余=0）+ 颜色档。
 * 色档取自 dsh 的 '.span[data-timeline-span=…]'：user=业务蓝、context=绿、message=紫、tool=琥珀、
 * 兜底=label-secondary 灰。我们把"上下文/元数据"（goal/todo/压缩/审批/入队/反馈）归到绿那一档。
 */
export function trajLane(r) {
  if (r.kind === 'tool-call' || r.kind === 'subagent' || r.kind === 'workflow' || r.kind === 'team') return 2
  if (r.kind === 'assistant-text') return 1
  return 0
}
export function trajTone(r) {
  if (r.kind === 'user') return 'k1'
  if (r.kind === 'assistant-text') return 'k3'
  if (r.kind === 'tool-call' || r.kind === 'subagent' || r.kind === 'workflow' || r.kind === 'team') return 'k4'
  if (r.kind === 'event') return 'k0'
  return 'k2'
}
/**
 * 导轨数据：**按事件序**把每行投影成一根条（dsh 还有 duration/time 两种投影——我们的投影里没有时间戳，
 * 所以只有序投影；工具栏上 dsh 那个 Duration 开关因此不适用，记在 spec 的未对齐里）。
 * left/width 都是**百分比**（相对总行数），条与条之间留 1% 缝，所以连着的同类事件看起来是一串短条。
 */
export function trajRail(rows, mode) {
  var m = mode === 'duration' || mode === 'time' || mode === 'actual' ? mode : 'sequence'
  var bars = [], boundaries = []
  if (m === 'sequence') {
    // 序投影：等宽、无空档（每行一格）——dsh 的 spans = [i, i+1)。
    var n = rows.length || 1
    var step = 100 / n
    bars = rows.map(function (r, i) {
      return { lane: trajLane(r), cls: trajTone(r), left: i * step, width: Math.max(step - 1, 0.4), index: i, seq: r.seq }
    })
    rows.forEach(function (r, i) { if (r.turnStart && i > 0) boundaries.push(i * step) })
    return { lanes: ['输入', '模型', '工具'], bars: bars, boundaries: boundaries, mode: m }
  }
  // 时间三态（dsh 的 deriveTimedTimeline）：
  //   · time    = 真实时间轴上的**标记**（条宽归零 → 最小宽，空档如实留着）
  //   · duration= 只按**记录时长**排（把空档**压缩掉**）⇒ 看清"谁占了多少干活时间"
  //   · actual  = 真实时间轴 + 按记录时长的**宽度**（空档留着）⇒ 看清"实际发生在什么时候、各花多久"
  var timed = rows.map(function (r, i) {
    var t = Date.parse(r.ts)
    if (!r.ts || !isFinite(t)) return null
    var d = typeof r.durationMs === 'number' && r.durationMs >= 0 ? r.durationMs : 0
    return { row: r, i: i, start: t, end: t + d, lane: trajLane(r), cls: trajTone(r), seq: r.seq }
  }).filter(function (x) { return x !== null })
  if (timed.length === 0) return { lanes: ['输入', '模型', '工具'], bars: [], boundaries: [], mode: m } // 没有时间就没有时间轴（不编）
  var compress = m === 'duration'          // 只有 duration 压缩空档（dsh 的 compressIdle）
  var widthByDuration = m !== 'time'       // time 是标记，条宽归零
  var sorted = timed.slice().sort(function (a, b) { return a.start - b.start || a.end - b.end })
  var removed = 0, coveredUntil = null
  sorted.forEach(function (sp) {
    if (compress && coveredUntil !== null && sp.start > coveredUntil) removed += sp.start - coveredUntil
    sp.offset = removed
    coveredUntil = coveredUntil === null ? sp.end : Math.max(coveredUntil, sp.end)
  })
  var min = Math.min.apply(null, timed.map(function (x) { return x.start - x.offset }))
  var max = Math.max.apply(null, timed.map(function (x) { return (widthByDuration ? x.end : x.start) - x.offset }))
  var span = Math.max(max - min, 1)
  var pct = function (v) { return ((v - min) / span) * 100 }
  bars = timed.map(function (x) {
    var left = pct(x.start - x.offset)
    var right = widthByDuration ? pct(x.end - x.offset) : left
    return { lane: x.lane, cls: x.cls, left: left, width: Math.max(right - left, 0.4), index: x.i, seq: x.seq }
  })
  rows.forEach(function (r, i) {
    if (!r.turnStart || i === 0) return
    var t = Date.parse(r.ts)
    if (!r.ts || !isFinite(t)) return
    var hit = timed.filter(function (x) { return x.i === i })[0]
    if (hit !== undefined) boundaries.push(pct((hit.start - hit.offset)))
  })
  return { lanes: ['输入', '模型', '工具'], bars: bars, boundaries: boundaries, mode: m }
}
/** 有没有任何一行带时间戳（没有 ⇒ 时间三种投影不可用，工具栏那颗开关就不摆——不摆假选择）。 */
export function trajHasTime(rows) {
  for (var i = 0; i < rows.length; i += 1) { if (rows[i].ts && isFinite(Date.parse(rows[i].ts))) return true }
  return false
}
/** 聚焦：点导轨上的一根条 ⇒ 只有它的那一行在窗口内（其余行淡出）。null = 不过滤。 */
export function trajInFocus(index, focus) { return focus === null || index === focus }

/** 工具栏计数（dsh 的 Turns/Calls 计数器）：回合数与工具调用格数。 */
export function trajCounts(rows) {
  var turns = 0, calls = 0
  rows.forEach(function (r) { if (r.turnStart) turns += 1; if (r.kind === 'tool-call') calls += 1 })
  return { turns: turns, calls: calls, rows: rows.length }
}
