/**
 * Web UI 的第一片（spec/web-ui.md）：把 `/` 的占位页换成**能用**的页面。
 *
 * 三条纪律：①单文件 + 零构建 + **零外部请求**（CSP 兜住）；②渲染一律 `textContent`（零 innerHTML，
 * 事件正文里有工具输出与文件内容）；③**只显示已经真跑的东西**——本页每一样都在 spec 的表里点名端点。
 */
import { escapeHtml } from './copy.ts'

/** 页面骨架（样式与对 `/ui.js` 的引用；不放内联脚本，好让 CSP 收紧到 `script-src 'self'`）。 */
export function uiHtml(cwd: string, themeCss = ''): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>daluo</title>
<style>
:root{--fg:#1f2328;--muted:#656d76;--line:#d0d7de;--soft:#f6f8fa;--accent:#0969da;--warn:#9a6700;--radius:8px}
.btn{border:1px solid var(--line);background:var(--bg,#fff);color:var(--accent);border-radius:var(--radius);padding:.18rem .7rem;font-size:12px;cursor:pointer;text-decoration:none}
.btn:hover{background:var(--soft)}
.btn[disabled]{opacity:.45;cursor:default}
.spacer{flex:1}
.chip{background:var(--soft);border:1px solid var(--line);border-radius:999px;padding:.05rem .5rem;font:12px ui-monospace,monospace;color:var(--muted)}
.traj{font:12px/1.7 ui-monospace,monospace}
.traj-turn{margin:.7rem 0 .2rem;font-weight:600}
.traj-step{margin:.2rem 0 .2rem .9rem;color:var(--muted)}
.traj-cell{display:flex;gap:.5rem;padding:.08rem 0 .08rem 1.1rem}
.traj-kind{min-width:6.8rem;color:var(--fg)}
.traj-seq{color:var(--muted)}
.traj-ref{color:var(--accent)}
*{box-sizing:border-box}
body{margin:0;height:100vh;display:flex;flex-direction:column;font:14px/1.6 ui-sans-serif,system-ui,sans-serif;color:var(--fg)}
header{padding:.6rem 1rem;border-bottom:1px solid var(--line);display:flex;gap:.6rem;align-items:center;flex-wrap:nowrap;min-width:0}
#ws{max-width:26rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#title{font:12px ui-monospace,monospace}
header b{font-size:1rem}
main{flex:1;display:flex;min-height:0}
aside{width:17rem;border-right:1px solid var(--line);overflow:auto;padding:.5rem;background:var(--soft);display:flex;flex-direction:column;gap:.4rem}
.wsgroup{display:flex;align-items:baseline;gap:.4rem;padding:.1rem .35rem;min-width:0}
.wstitle{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wscount{font-size:11px;color:var(--muted)}
.filter{width:100%;padding:.3rem .5rem;border:1px solid var(--line);border-radius:6px;font-size:12px;background:var(--bg,#fff)}
.sesspath{font-size:11px;color:var(--muted);padding:.1rem .35rem}
aside button.sess{display:block;width:100%;text-align:left;border:0;background:none;padding:.35rem .5rem;border-radius:6px;font-size:13px;cursor:pointer;color:var(--fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
aside button.sess .age{font-size:11px;color:var(--muted);margin-left:.35rem}
aside button.sess .fn{display:block;font:11px ui-monospace,monospace;color:var(--muted);overflow:hidden;text-overflow:ellipsis}
aside button.sess:hover{background:var(--hover,#eaeef2)}
aside button.sess.active{background:var(--active,#ddf4ff);font-weight:600}
section{flex:1;display:flex;flex-direction:column;min-width:0}
#stream{flex:1;overflow:auto;padding:1rem;display:flex;flex-direction:column;gap:.6rem}
.msg{max-width:52rem;padding:.5rem .75rem;border-radius:8px;white-space:pre-wrap;word-break:break-word}
.msg.user{background:var(--user,#ddf4ff);margin-left:auto}
.msg.assistant{background:var(--soft);border:1px solid var(--line)}
.tool{margin:.4rem 0;border-left:3px solid var(--line);padding-left:.6rem}
.tool-name{font:12px ui-monospace,monospace;color:var(--muted)}
pre{margin:.2rem 0;padding:.4rem;border:1px solid var(--line);border-radius:6px;overflow:auto;font:12px ui-monospace,monospace;max-height:14rem;white-space:pre-wrap}
.usage,.meta,.note{font-size:12px;color:var(--muted)}
.note{font-style:italic}
#ask{border-top:1px solid var(--warn);background:var(--warnbg,#fff8c5);padding:.6rem;display:none;gap:.6rem;align-items:center}
#ask.on{display:flex}
#ask.stale{border-top-color:var(--line);background:var(--soft)}
#ask.stale button{display:none}
#ask .q{flex:1;font-size:13px}
#ask button{border:1px solid var(--line);border-radius:6px;padding:.25rem .8rem;cursor:pointer}
form{border-top:1px solid var(--line);padding:.6rem;display:flex;gap:.5rem}
textarea{flex:1;resize:none;height:4.5rem;padding:.5rem;border:1px solid var(--line);border-radius:8px;font:14px ui-sans-serif,system-ui,sans-serif}
button.primary{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:0 1rem;font-weight:600;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
/* 暗色：一套 token 覆盖即可换肤（主题接缝只覆盖 token——见 theme.ts 的安全边界） */
:root[data-theme="dark"]{--fg:#e6edf3;--muted:#8b949e;--line:#30363d;--soft:#161b22;--accent:#58a6ff;--bg:#0d1117;--hover:#21262d;--active:#1f6feb33;--user:#1f6feb33;--warnbg:#3d2c00}
body{background:var(--bg,#fff)}
</style></head>
<body>
<header>
  <b>daluo</b><span class="chip" id="ws" title="${escapeHtml(cwd)}">${escapeHtml(cwd)}</span><span class="meta" id="title"></span>
  <span class="spacer"></span>
  <button class="btn" id="theme" title="跟随系统 / 亮 / 暗">主题：系统</button>
  <button class="btn" id="mode" hidden>看轨迹</button>
  <a class="btn" id="export" hidden download>导出此会话</a>
</header>
<main>
  <aside>
    <div class="wsgroup"><span class="wstitle" id="ws-title"></span><span class="wscount" id="ws-count"></span></div>
    <input class="filter" id="filter" type="search" placeholder="筛选会话…" aria-label="筛选会话">
    <div id="sessions"></div>
  </aside>
  <section>
    <div id="stream"><div class="note">左栏选一个会话，或在下面直接提问——事件流会实时显示（读、改、跑命令都会出现在这里）。</div></div>
    <div id="ask"><span class="q" id="ask-q"></span><button id="ask-allow">允许</button><button id="ask-deny">拒绝</button></div>
    <form id="composer"><textarea id="prompt" placeholder="问点什么，或让它去改代码（Enter 发送，Shift+Enter 换行）"></textarea><button class="primary" id="send">发送</button></form>
  </section>
</main>
<style id="user-theme">${escapeHtml(themeCss)}</style>
<script src="/ui.js"></script>
</body></html>`
}

/**
 * 客户端脚本。**不用模板字符串**（避免与外层 TS 模板字面量互转义），全单引号 + 拼接；
 * **零 innerHTML**（一律 createElement + textContent）——事件正文里有工具输出与文件内容。
 */
export const UI_JS = `(function () {
  'use strict'
  var $ = function (id) { return document.getElementById(id) }
  var current = null, es = null, seen = null, tools = null, askId = null

  /** 相对时间（对齐 dsh 侧栏的 27d / 29d / 1mo 那种读法）。 */
  function age(ms) {
    var s = (Date.now() - ms) / 1000
    if (s < 90) return '刚刚'
    if (s < 3600) return Math.round(s / 60) + 'm'
    if (s < 86400) return Math.round(s / 3600) + 'h'
    if (s < 2592000) return Math.round(s / 86400) + 'd'
    return Math.round(s / 2592000) + 'mo'
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined) n.textContent = text   // 一律走 textContent：不拼 HTML 字符串（唯一的 XSS 面）
    return n
  }
  function short(s, n) { s = String(s === null || s === undefined ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s }
  function stream() { return $('stream') }
  function atBottom() { var s = stream(); return s.scrollHeight - s.scrollTop - s.clientHeight < 60 }
  function scroll() { var s = stream(); s.scrollTop = s.scrollHeight }
  function add(node) { var was = atBottom(); stream().appendChild(node); if (was) scroll() }
  function note(text) { add(el('div', 'note', text)) }

  var mode = 'events'   // events | trajectory

  /** 轨迹视图（spec/trajectory.md）：投影由服务端**重算**（可丢弃），这里只渲染。
   *  每格只显示种类与 seq 区间——正文由事件流/分页取，两处不可能不一致。 */
  function renderTrajectory(t) {
    stream().textContent = ''
    if (!t.turns.length && !t.preamble.length) return note('这个会话还没有可显示的轨迹')
    var wrap = el('div', 'traj')
    function cellRow(c) {
      var row = el('div', 'traj-cell')
      row.appendChild(el('span', 'traj-kind', c.kind))
      row.appendChild(el('span', 'traj-seq', 'seq ' + c.fromSeq + (c.toSeq !== c.fromSeq ? '→' + c.toSeq : '')))
      if (c.ref) row.appendChild(el('span', 'traj-ref', c.ref))
      return row
    }
    t.preamble.forEach(function (c) { wrap.appendChild(cellRow(c)) })
    t.turns.forEach(function (turn, i) {
      wrap.appendChild(el('div', 'traj-turn', '回合 ' + (i + 1) + '   seq ' + turn.fromSeq + '-' + turn.toSeq))
      var head = el('div', 'traj-step')
      head.appendChild(el('span', '', '（' + turn.cells.length + ' 个顺带格 · ' + turn.steps.length + ' 步）'))
      wrap.appendChild(head)
      turn.cells.forEach(function (c) { wrap.appendChild(cellRow(c)) })
      turn.steps.forEach(function (s, j) {
        wrap.appendChild(el('div', 'traj-step', '步 ' + (j + 1) + '   seq ' + s.fromSeq + '-' + s.toSeq))
        s.cells.forEach(function (c) { wrap.appendChild(cellRow(c)) })
      })
    })
    stream().appendChild(wrap)
    scroll()
  }

  function toggleMode() {
    if (!current) return
    mode = mode === 'events' ? 'trajectory' : 'events'
    $('mode').textContent = mode === 'events' ? '看轨迹' : '看事件流'
    if (mode === 'events') return subscribe(current)   // 回到事件流：重放（断线重连=重放，同一套）
    fetch('/trajectory?session=' + encodeURIComponent(current))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) { if (!res.ok) return note('轨迹取不到：' + (res.j.error || '')); renderTrajectory(res.j) })
      .catch(function (e) { note('轨迹取不到：' + e) })
  }

  function loadSessions() {
    return fetch('/sessions').then(function (r) { return r.json() }).then(function (j) {
      var box = $('sessions'); box.textContent = ''
      var all = j.sessions || []
      // 侧栏分组头：本服务只服务**一个工作区**（cwd），所以这里是「工作区 + 其下会话」的一级分组，
      // 不是跨工作区浏览（那要服务端能读别的 root，另案）
      var cwd = $('ws').title || ''
      $('ws-title').textContent = cwd.split('/').filter(Boolean).pop() || cwd
      var q = ($('filter').value || '').trim()
      // 筛选同时匹配**标题与文件名**（用户记得的是标题，不一定记得 s-1789…）
      var list = q ? all.filter(function (r) {
        return (r.name + ' ' + (r.title || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0
      }) : all
      $('ws-count').textContent = q ? list.length + '/' + all.length : (all.length ? String(all.length) : '')
      if (!list.length) {
        box.appendChild(el('div', 'sesspath', all.length ? '（没有匹配「' + q + '」的会话）' : '这个工作区还没有会话——在下面提问就会创建第一个'))
        return
      }
      list.forEach(function (row) {
        var b = el('button', 'sess' + (row.name === current ? ' active' : ''))
        b.title = row.name          // 文件名做 tooltip（daluo chat --resume 要用的就是它）
        b.appendChild(el('span', '', row.title || row.name))   // 有标题优先显示标题（对齐 dsh 的侧栏）
        if (row.lastActiveMs) b.appendChild(el('span', 'age', age(row.lastActiveMs)))
        if (row.title) b.appendChild(el('span', 'fn', row.name))
        b.onclick = function () { subscribe(row.name) }
        box.appendChild(b)
      })
    })
  }

  function subscribe(name) {
    current = name
    if (es) es.close()
    stream().textContent = ''
    seen = new Set(); tools = new Map(); hideAsk()
    $('export').hidden = true; $('export').removeAttribute('href') // 换会话时先回到「没有可导出的」状态
    $('title').textContent = name
    // M2-13：逐字节真相。**选中会话前不带 href、也不显示**——空壳/死链是 spec 明令不做的形态
    var exp = $('export')
    exp.href = '/sessions/export?session=' + encodeURIComponent(name)
    exp.hidden = false
    $('mode').hidden = false
    loadSessions()
    es = new EventSource('/events?session=' + encodeURIComponent(name))  // 断线自动带 Last-Event-ID 重连
    es.onmessage = function (m) {
      var ev
      try { ev = JSON.parse(m.data) } catch (e) { return }
      if (seen.has(ev.seq)) return
      seen.add(ev.seq)
      render(ev)
    }
    es.addEventListener('note', function (m) { note(m.data) })
  }

  /**
   * 审批条：**先确认这个会话此刻在跑**（问 /running），不在跑就只说明、不给按钮——
   * 重放历史会话时，历史里的 ask/requested 早已失效，弹一条注定 409 的审批条是误导。
   * （本注释在 template literal 里：**不能出现反引号**——它会提前闭合模板。这条踩过一次。）
   */
  function showAsk(id, question) {
    var session = current
    $('ask-q').textContent = '需要你拍板：' + question
    $('ask').className = 'on'
    $('ask-allow').disabled = true; $('ask-deny').disabled = true
    fetch('/running?session=' + encodeURIComponent(session)).then(function (r) { return r.json() }).then(function (j) {
      if (current !== session || askId !== id) return  // 期间换了会话/已收起
      if (j.running === true) { askId = id; $('ask').className = 'on' }
      else {
        askId = null
        $('ask-q').textContent = '（历史审批，已失效）' + question
        $('ask').className = 'on stale'
      }
    }).catch(function () { askId = id })
    $('ask-allow').disabled = false; $('ask-deny').disabled = false
  }
  function hideAsk() { askId = null; $('ask').className = '' }
  function answer(allow) {
    if (!askId || !current) return
    var id = askId
    hideAsk()
    fetch('/answer', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: current, id: id, allow: allow }) })
      .then(function (r) { if (!r.ok) return r.json().then(function (j) { note('应答未被接受：' + (j.error || r.status)) }) })
      .catch(function (e) { note('应答失败：' + e) })
  }

  function render(ev) {
    if (ev.type === 'message/user') { var u = el('div', 'msg user'); u.appendChild(el('div', '', ev.content)); return add(u) }
    if (ev.type === 'message/assistant') {
      var block = el('div', 'msg assistant')
      ;(ev.content || []).forEach(function (part) {
        if (part.type === 'text') block.appendChild(el('div', '', part.text))
        else if (part.type === 'tool-call') {
          var card = el('div', 'tool')
          card.appendChild(el('div', 'tool-name', part.toolName))
          card.appendChild(el('pre', '', short(JSON.stringify(part.input), 1200)))
          var out = el('pre', '', '…')
          card.appendChild(out)
          tools.set(part.toolCallId, out)
          block.appendChild(card)
        }
      })
      if (ev.usage) block.appendChild(el('div', 'usage', 'tokens: ' + (ev.usage.promptTokens || 0) + ' → ' + (ev.usage.completionTokens || 0)))
      return add(block)
    }
    if (ev.type === 'tool/result') {
      var text = typeof ev.output === 'string' ? ev.output : JSON.stringify(ev.output)
      var target = tools.get(ev.toolCallId)
      if (target) target.textContent = short(text, 4000)
      else add(el('div', 'meta', 'tool/result: ' + short(text, 200)))
      return
    }
    if (ev.type === 'ask/requested' && ev.kind === 'permission') return showAsk(ev.id, ev.question)  // M2-12：就地拍板
    if (ev.type === 'ask/answered') return hideAsk()
    if (ev.type === 'session/created' || ev.type === 'assistant/delta') return
    add(el('div', 'meta', metaOf(ev)))
  }

  function metaOf(ev) {
    if (ev.type === 'todo/update') return 'todo ×' + ((ev.todos || []).length)
    if (ev.type === 'goal/set') return '目标：' + short(ev.objective, 120) + '（' + ev.status + '）'
    if (ev.type === 'goal/cleared') return '目标已清空'
    if (ev.type === 'plan/mode') return '计划模式：' + (ev.planMode ? '开' : '关')
    if (ev.type === 'compaction/summary') return '上下文压缩（长会话自愈）'
    if (ev.type === 'verify/verdict') return '独立验证：' + ev.verdict
    if (ev.type === 'subagent/start') return '子代理起：' + (ev.description || '')
    if (ev.type === 'workflow/start') return 'workflow：' + (ev.name || '')
    if (ev.type === 'inbox/queued') return '入队（' + ev.placement + '）：' + short(ev.content, 120)
    if (ev.type === 'feedback/recorded') return '反馈：' + (ev.rating || ev.category || '')
    return ev.type
  }

  function send(e) {
    if (e) e.preventDefault()
    var prompt = $('prompt').value.trim()
    if (!prompt || $('send').disabled) return
    $('prompt').value = ''
    sending = true; syncSend()
    // **先订阅再发**：会话文件此刻还不存在也没关系（服务端会等它出现），
    // 于是这一轮的读文件/改代码/跑命令能实时出现在右边，而不是等整轮跑完才「啪」地出现。
    var name = 's-' + Date.now() + '.jsonl'
    subscribe(name)
    note('已发送，等待第一帧…')
    fetch('/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: prompt, logFile: name, sessionId: name.replace(/\\.jsonl$/, '') }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) note('失败：' + (res.j.error || '见服务端输出'))
        else note('本轮结束' + (res.j.reply ? '：' + short(res.j.reply, 200) : ''))
      })
      .catch(function (err) { note('请求失败：' + err) })
      .then(function () { sending = false; syncSend(); loadSessions() })
  }

  function syncSend() { $('send').disabled = sending || $('prompt').value.trim() === '' }
  var sending = false
  $('prompt').oninput = syncSend
  syncSend()
  $('composer').onsubmit = send
  $('prompt').onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey) send(e) }
  // 主题三态：跟随系统 / 亮 / 暗（偏好存 localStorage；写进用户配置是下一笔，不顺手造半截配置面）
  var THEMES = ['system', 'light', 'dark']
  function applyTheme(pref) {
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    $('theme').textContent = '主题：' + (pref === 'system' ? '系统' : pref === 'dark' ? '暗' : '亮')
  }
  var themePref = localStorage.getItem('daluo.theme') || 'system'
  applyTheme(themePref)
  $('theme').onclick = function () {
    themePref = THEMES[(THEMES.indexOf(themePref) + 1) % THEMES.length]
    localStorage.setItem('daluo.theme', themePref)
    applyTheme(themePref)
  }
  $('filter').oninput = loadSessions
  $('mode').onclick = toggleMode
  $('ask-allow').onclick = function () { answer(true) }
  $('ask-deny').onclick = function () { answer(false) }
  loadSessions()
})()
`
