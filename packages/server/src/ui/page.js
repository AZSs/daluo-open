(function () {
  'use strict'
  var $ = function (id) { return document.getElementById(id) }
  var current = null, es = null, seen = null, tools = null, askId = null
  // 当前这条确认的**选项**与**被确认的输入**（spec/permission-response.md）：选项由请求方给出，
  // 输入用于「改后批准」的预填。两者都随 hideAsk 清掉（换会话/已应答都不该留着上一条的）。
  var askOptions = null, askInput = null
  var rawBySeq = {} // seq → 事件原文（详情面板的「原始内容」读它；换会话清空——同 seen 的生命周期）
  var cmdRows = {} // commandId → 那一行正文节点（command/run 起、command/done 接；换会话清空）
  /**
   * 应用清单（spec/web-ui.md 决策 50）：null = 还没问过；[] = 清单为空（那颗钮就不摆）。
   * **声明必须在顶部**（与 cmdRows 这些一起）：下面 loadApps() 的**首屏调用**在文件后段的
   * function loadApps 之前就执行——var 只是提升声明、不提升赋值，于是那时它是 undefined，
   * 而守卫写的是 !== null（为真）⇒ 首屏那次直接 return，那颗钮**永远出不来**
   * （活体验收抓到：点了没反应、探针显示 fetch 根本没发）。**同族教训**：stopClock 那次也是顺序。
   */
  var appList = null
  var titleOf = {} // 会话名 → 显示名（/sessions 给的：用户起的名或首条消息派生）——头部与跳转都读它
  /** 顶栏标题跟着派生标题走：订阅那一刻它可能还没派生出来（先拿文件名兜底，见 subscribe），
      等 loadSessions 把它带回来就**当场换上**——不许让 s-xxx.jsonl 在顶栏挂一整场
      （客户走查抓到：侧栏早已是派生标题，顶栏还是文件名）。改名输入框开着时不抢。 */
  function syncTopTitle() {
    if (current === null) return
    if (document.querySelector('.titlerename') !== null) return
    var t = titleOf[current]
    if (t && $('title').textContent !== t) $('title').textContent = t
  }
  var showArchived = false // 侧栏是否连归档一起显示（缺省排除：归档了还在列表里看起来就是坏的）
  // 界面偏好（服务端 settings.json 的 ui.* —— 跨浏览器同一份，与主题以前存 localStorage 的做法不同：
  // 偏好是**用户**的，不是某台浏览器的；这也是设置面板存在的意义）
  var prefs = { theme: 'system', fontSize: 14, scale: 'auto', sendWhileBusy: 'queued', processDisplay: 'fold', goalMode: 'off' }

  /* ui-scale-core:start —— 纯函数区段（缩放档位的解算；判据拿这段源码跑真输入）。
     为什么需要它：整页的 px 是逐字对着 dsh 的 1280×800 验过的，于是窗口比参照大得多时整页显得小
     （2026-09-18 用户实测「整体多小」）。缩放档必须**只有一处算**——散着必然漂移。 */
  /** 设计参照视口：dsh 并排比对时用的窗口（spec/web-ui.md 决策 57/62 的同一组数）。 */
  var UI_SCALE_REF_W = 1280
  var UI_SCALE_REF_H = 800
  /** 自动档会落到的档位（比手动档少一档 1.25：自动是**保守推断**，不猜中间值）。 */
  var UI_SCALE_AUTO_STEPS = [1, 1.5, 2]
  /** 归一化偏好值：'auto' 或档位内数字，其余 → 'auto'（与服务端 core 的 normalizeUiScale 同口径）。 */
  function normalizeUiScale(v) {
    if (v === 'auto') return 'auto'
    var n = Number(v)
    if (!isFinite(n)) return 'auto'
    for (var i = 0; i < UI_SCALE_AUTO_STEPS.length; i += 1) if (UI_SCALE_AUTO_STEPS[i] === n) return n
    if (n === 1.25) return n
    return 'auto'
  }
  /**
   * 解算真正生效的缩放（**纯函数**：偏好 + 窗口尺寸 → 倍率）。
   *
   * 自动档只取「宽高比里**更小**的那个」——只看宽会让 2560×800 这种又宽又扁的窗口放大到装不下
   * （竖向溢出）。参照视口是 1280×800，所以 2560×1271 ⇒ min(2, 1.59) = 1.59 ⇒ 1.5；
   * 1280×800 及更小 ⇒ 1（**参照视口上行为与改前逐字一致**，既有 dsh 比对结论不受影响）。
   */
  function resolveUiScale(pref, winW, winH) {
    var p = normalizeUiScale(pref)
    if (p !== 'auto') return p
    var ratio = Math.min(winW / UI_SCALE_REF_W, winH / UI_SCALE_REF_H)
    var pick = 1
    for (var i = 0; i < UI_SCALE_AUTO_STEPS.length; i += 1) if (ratio >= UI_SCALE_AUTO_STEPS[i]) pick = UI_SCALE_AUTO_STEPS[i]
    return pick
  }
  /* ui-scale-core:end */

  /**
   * 当前生效的缩放（**页面里唯一一处算它**：applyUiScale 写，其余只读）。
   * 为什么要有这个变量而不是每次都读 CSS 变量：下面那些把 gBCR 坐标除回来的地方每帧都在跑。
   */
  var uiScale = 1
  /** 布局空间的视口尺寸（= 缩放后**能放东西**的宽高；style 长度与 innerWidth/offsetWidth 都在这一套里）。 */
  function layoutViewport() {
    return { w: window.innerWidth / uiScale, h: window.innerHeight / uiScale }
  }
  /**
   * gBCR / clientX / clientY 是**缩放后**的坐标（实测：`zoom:1.5` 下 fixed 的 `left:100px` 读到 x=150），
   * 而 style 里的长度、`innerWidth`、`offsetWidth`、`scrollTop` 全是**缩放前**的。
   * ⇒ 凡是把视觉坐标喂回 style、或与布局尺寸混算的地方，先过这一道。
   */
  function toLayoutPx(px) { return px / uiScale }
  /** 同一个换算的矩形版（菜单落点要 left/top/right/bottom 四个边）。 */
  function toLayoutRect(r) {
    return { left: toLayoutPx(r.left), top: toLayoutPx(r.top), right: toLayoutPx(r.right), bottom: toLayoutPx(r.bottom) }
  }
  /** 解算 + 落到 CSS 变量（自动档跟着窗口变 ⇒ resize 时也要调）。 */
  function applyUiScale() {
    uiScale = resolveUiScale(prefs.scale, window.innerWidth, window.innerHeight)
    document.documentElement.style.setProperty('--ui-scale', String(uiScale))
  }
  /**
   * 内容列宽：**必须发布 px 值**，不能让它留在 CSS 里做 `clamp(680px,64%,920px)`。
   *
   * 为什么（2026-09-20 审计 §8 实测）：`%` 是按**用它的那个元素自己的包含块**算的。
   * 同一个变量在 `#stream` 的内边距上：包含块 = `.streamwrap` 内容盒 1160 ⇒ `64%` = 742（对）；
   * 在 `#stream` 的孩子 `.msg` 上：包含块 = **`#stream` 的内容盒 742** ⇒ `64%` = 475 ⇒ 夹到 680。
   * 于是 1440 视口下 `.stats`（section 的孩子）是 742、`.msg` 是 680 ⇒ **助手正文右侧空 62px**。
   * （`.msg.user` 的 `calc(列宽 * 0.702)` 同病：477 而不是 521。）
   *
   * dsh 没有这个病，因为它的 `--dsh-chat-content-width` 是**运行时发布的 px**
   * （`ui-conversation/.../ConversationWidthControls.tsx:135`）。这里照同一形状：量出对话区
   * （`#stream` 的包含块 `.streamwrap`）的宽，按同一公式夹一次，写到 `:root` 上，
   * 于是**所有消费者解出同一个数**。样式里那两条 `clamp`/`calc` 的形状（决策 26）不动。
   */
  function publishColumnWidth() {
    var host = document.querySelector('.streamwrap')
    var avail = host ? host.clientWidth : 0
    var cw = Math.max(680, Math.min(920, avail * 0.64))
    document.documentElement.style.setProperty('--daluo-chat-content-width', cw + 'px')
  }

  /** 把一条偏好画到界面上（加载与修改后都走它——**一处生效**，不散落）。 */
  function applyPrefs() {
    applyTheme(prefs.theme)
    // 对话字号（dsh 的机制）：**字号与行高一起走**——行高是 calc(22px + delta)，不是比例行高。
    // 比例行高在字号变大时把行距也放大，中文长段落会散开；dsh 用「基线 22px + 同一个 delta」
    // 保持行盒紧凑。故这里同时写两个变量，delta = 当前字号 − 14。
    document.documentElement.style.setProperty('--daluo-content-font-size', prefs.fontSize + 'px')
    document.documentElement.style.setProperty('--daluo-content-font-delta', (prefs.fontSize - 14) + 'px')
    $('font-val').textContent = String(prefs.fontSize)
    // 界面缩放（决策 62）：**在字号之后**——缩放是整页的坐标系，改它会连带影响所有布局读数
    applyUiScale()
    setSeg('set-scale', String(prefs.scale))
    setSeg('set-theme', prefs.theme)
    setSeg('set-busy', prefs.sendWhileBusy)
    setSeg('set-process', prefs.processDisplay)
    setSeg('set-goal', prefs.goalMode)
    syncSend() // 运行中发送的档位变了 ⇒ 主/副键的语义跟着变
  }
  function setSeg(id, value) {
    var box = $(id)
    ;[...box.querySelectorAll('button.seg')].forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-v') === value ? 'true' : 'false')
    })
  }
  loadContextWindow() // 首屏就取一次窗口（取不到就不画；失败也不拦页面）
  // **首屏就要问一次应用清单**：那颗钮的显隐由清单决定，而它是 hidden 的——只在点它时再问，
  // 它就永远点不到（活体验收当场抓到这个死循环）。清单为空（非 macOS / 没装应用）⇒ 继续不摆。
  loadApps()
  function loadPrefs() {
    fetch('/settings').then(function (r) { return r.json() }).then(function (j) {
      prefs.theme = j.values.theme
      prefs.fontSize = j.values.fontSize
      prefs.scale = j.values.scale
      prefs.sendWhileBusy = j.values.sendWhileBusy
      prefs.processDisplay = j.values.processDisplay
      prefs.goalMode = j.values.goalMode
      // 用户看的词，不是内部标识：composer 芯片走 PROFILE_LABEL 的映射，这里不能露出 danger-full
      // （客户走查抓到：设置页写 danger-full、芯片写完全权限，同一档两个词）。PROFILE_LABEL 声明在
      // 后段（var 只提升声明），但这里在 fetch 回调里执行，那时整段脚本早已跑完，映射已就位。
      $('set-profile').textContent = j.profile === null ? '（未设：按缺省）' : (PROFILE_LABEL[j.profile] || j.profile)
      $('set-file').textContent = j.file
      applyPrefs()
    }).catch(function () { /* 问不到就用缺省画 */ })
  }
  /** 改一条偏好：**先落服务端再画**（以服务端为准，不做乐观更新）。 */
  function setPref(patch) {
    fetch('/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) return note('设置没存上：' + (res.j.error || '未知错误'))
        prefs.theme = res.j.values.theme
        prefs.fontSize = res.j.values.fontSize
        prefs.scale = res.j.values.scale
        prefs.sendWhileBusy = res.j.values.sendWhileBusy
        prefs.processDisplay = res.j.values.processDisplay
        prefs.goalMode = res.j.values.goalMode
        applyPrefs()
      })
      .catch(function (e) { note('设置没存上：' + e) })
  }
  /**
   * 插件贡献的设置行（spec/plugin-ui.md）：插件交数据 + 宿主侧行为，**页面只画**——
   * 这里没有任何插件送来的代码或 HTML（本页 CSP 是 script-src 'self'，且全程 textContent）。
   */
  function renderPluginRows(rows) {
    var box = $('plugin-rows')
    box.textContent = '' // 重画即清空（本页一律 textContent 建节点，不拼 HTML 串）
    if (!rows || rows.length === 0) { box.hidden = true; return }
    box.hidden = false
    rows.forEach(function (row) {
      var line = el('div', 'setrow')
      line.appendChild(el('span', 'setlabel', row.label))
      var ctl = el('span', 'setctl')
      if (row.kind === 'toggle') {
        ;[true, false].forEach(function (on) {
          var b = el('button', 'seg', on ? '开' : '关')
          b.setAttribute('aria-pressed', (row.value === true) === on ? 'true' : 'false')
          b.onclick = function () { setPluginValue(row.id, on) }
          ctl.appendChild(b)
        })
      } else if (row.kind === 'select') {
        ;(row.options || []).forEach(function (opt) {
          var b = el('button', 'seg', opt.label)
          b.setAttribute('aria-pressed', row.value === opt.value ? 'true' : 'false')
          b.onclick = function () { setPluginValue(row.id, opt.value) }
          ctl.appendChild(b)
        })
      } else {
        // 认不出的形状**如实说**，不猜（同「不铺空壳」：宁可显示"这个控件本页不认"）
        ctl.appendChild(el('span', 'fnote', '这个控件本页不认：' + row.kind))
      }
      if (row.note) ctl.appendChild(el('span', 'fnote', row.note))
      line.appendChild(ctl)
      box.appendChild(line)
    })
  }
  /** 插件页的空态：没有插件行时**如实说**（空的标题区也是空壳）。 */
  function syncPluginEmpty() {
    var box = $('plugin-rows')
    if (box === null || $('plugin-empty') === null) return
    $('plugin-empty').hidden = box.childNodes.length > 0
  }
  function loadPluginRows() {
    fetch('/plugin-ui').then(function (r) { return r.json() }).then(function (j) {
      renderPluginRows(j.rows)
    }).catch(function () { /* 问不到就不画：插件行是可选能力，不该拦住设置面板的其余部分 */ })
    syncPluginEmpty()
  }
  /** 改一行的值：先落服务端再重画（服务端为准，不做乐观更新——同 setPref）。 */
  function setPluginValue(id, value) {
    fetch('/plugin-ui', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: id, value: value }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        // 失败要如实显示，并**重拉真值**（乐观更新会留下一个和真相不符的界面）
        if (!res.ok) note('插件设置没生效：' + (res.j.error || '未知错误'))
        loadPluginRows()
      })
      .catch(function (e) { note('插件设置没生效：' + e); loadPluginRows() })
  }
  var pendingSeq = null // 检索命中要跳到的 seq（重放到那一条时滚过去并高亮）
  var liveEs = null, liveBubble = null, liveBody = null, liveTimer = null // 流式进行中气泡（spec/streaming.md 演进节）
  /**
   * **乐观的"我发的那条"**（用户实测：顺序看着反了）。
   *
   * 成因：send() 在 POST 之前就 ensureLiveBubble() 把「正在生成 / 思考中…」插进流里，而**用户自己那条
   * 消息只在服务端事件回来后才渲染** ⇒ 那一整轮里看着都是「思考在上、我的问题在下」；回合结束或刷新后
   * 按 seq 归位，所以只在"正在跑"那段时间可见（用户截图抓到的就是这个窗口）。
   *
   * 修法：按下发送时**先插我这条**（乐观节点，没有时间戳/动作行——服务端时间还不知道），再插运行态；
   * 真事件到了就**就地认领**它（内容一致 ⇒ 用真节点替换它，位置不变；不一致 ⇒ 摘掉乐观节点、照常追加）。
   * 失败/换会话要清掉它——否则一条**根本没发出去**的消息会留在流里（那是撒谎）。
   */
  var pendingUser = null
  var pendingUserText = ''
  /**
   * 流式状态行的时钟（dsh 的 turnStatusClock）：**与 liveBubble/dropLive 同作用域**。
   * 踩过的坑：它原来声明在 'subscribe()' 里，而 'dropLive()' 在外层调用 ⇒ 每次收起流式气泡都抛
   * 'ReferenceError: stopClock is not defined'，**把助手消息的渲染整条打断**（重载后只剩用户消息）。
   * 教训：跨函数用的状态/清理函数必须放在**共同作用域**；判据钉住它在页面作用域（两格缩进）。
   */
  var liveStartedAt = 0, liveClockTimer = null
  function stopClock() { if (liveClockTimer !== null) { clearInterval(liveClockTimer); liveClockTimer = null } }
  var liveThinkSummary = null // 推理行折叠态的「一行摘要」（dsh ReasoningRow 的 .summary）
  var liveThink = null, liveThinkBody = null // 气泡里的思维链块（只活在这条通道上：不落日志）
  var queueItems = [] // 待发队列（/queue 的投影）
  var isRunning = false // 当前会话在跑吗——运行中发送=入队，不是 /chat（那会 409）

  /* age-core:start —— 纯函数区段：相对时间的六档（判据拿这段源码跑真输入）。 */
  /**
   * 相对时间（**逐字对 dsh ui-reference/src/client/locales.ts 的 time.* 六档**）：
   * 刚刚 / {n}分钟 / {n}小时 / {n}天 / {n}个月 / {n}年。
   * 改前我们写的是 4h / 1d / 2d（拉丁短单位）——与 dsh 并排看是两套读法（用户指出样式不像）。
   */
  function age(ms) {
    var s = (Date.now() - ms) / 1000
    if (s < 90) return '刚刚'
    if (s < 3600) return Math.round(s / 60) + '分钟'
    if (s < 86400) return Math.round(s / 3600) + '小时'
    if (s < 2592000) return Math.round(s / 86400) + '天'
    if (s < 31536000) return Math.round(s / 2592000) + '个月'
    return Math.round(s / 31536000) + '年'
  }
  /* age-core:end */

  function el(tag, cls, text) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text !== undefined) n.textContent = text   // 一律走 textContent：不拼 HTML 字符串（唯一的 XSS 面）
    return n
  }
  /* tool-core:start —— 从这里到 tool-core:end 是**纯函数区段**（不碰 DOM、不读全局）：
     判据把它整段切出来用 new Function 装好喂真输入——于是「页面上的行为」与
     「判据断言的行为」是同一份字节，不可能漂移。（short 也在这段里，toolSummary 依赖它。） */
  function short(s, n) { s = String(s === null || s === undefined ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s }
  function stream() { return $('stream') }
  function atBottom() { var s = stream(); return s.scrollHeight - s.scrollTop - s.clientHeight < 60 }
  function scroll() { var s = stream(); s.scrollTop = s.scrollHeight }
  function add(node) { var was = atBottom(); stream().appendChild(node); if (was) scroll() }

  /** 带 seq 的追加：检索命中靠它**滚到那一条**（pendingSeq 由 openHit 设置，命中一次即清）。 */
  function addSeq(node, seq) {
    node.setAttribute('data-seq', String(seq))
    buildRail() // 回合数变了就重建刻度（数量没变是空转，见 buildRail）
    var was = atBottom()
    stream().appendChild(node)
    if (pendingSeq !== null && seq >= pendingSeq) {
      pendingSeq = null
      lastJumpSeq = seq // 折的时候要绕开它（刚跳过去就被折起来等于没跳）
      node.className += ' flash'
      node.scrollIntoView({ block: 'center' })
      return
    }
    if (was) scroll()
  }
  /**
   * 回执（结果 / 失败）：**报给用户正看着的那个面**。
   *
   * 规则来自两处实测：①结构门（判据在 `ui.test.ts`）——回执只许报**结果与失败**，
   * 进度感的东西走会消失的状态行，不进会话流；②2026-09-19 用户截图——在设置面板里点保存，
   * 回执却写进了**面板背后的对话流**（关掉面板它还挂在 hero 上方）。
   * 成因是这里无条件 `add()` 到 `#stream`：设置里的动作与「这一轮对话」没有关系，
   * 它的回执没理由进聊天记录。
   *
   * 所以：**设置面板开着 ⇒ 落在面板里**（一条会自己消失的横幅，`#setnote`），其余照旧进流。
   */
  var setNoteTimer = null
  function note(text) {
    if (!$('settings-panel').hidden) {
      var box = $('setnote')
      box.textContent = text
      box.hidden = false
      if (setNoteTimer !== null) clearTimeout(setNoteTimer)
      // 会消失：面板里的回执是**一次操作的确认**，不是需要留档的正文（留在那儿反而像卡住了）
      setNoteTimer = setTimeout(function () { setNoteTimer = null; $('setnote').hidden = true }, 6000)
      return
    }
    add(el('div', 'note', text))
  }

  /* md-core:start —— Markdown 子集：**纯函数、不碰 DOM**（判据直接拿发出去的这段源码跑真输入）。
     为什么不引 marked/remark：单文件 + 零外部请求 + 零构建是本页的硬约束（判据 1/3），
     而我们只用得上一个子集。**无正则、无反斜杠**——本文件是 TS 模板字面量，
     字面量里的反引号会**提前闭合模板**（本项目踩过两次），故反引号/换行一律 String.fromCharCode 拼。 */
  var TICK = String.fromCharCode(96)
  var FENCE = TICK + TICK + TICK
  var NL = String.fromCharCode(10)
  var SLASHES = '/' + '/'
  var SPECIAL = TICK + '*['

  /** 出站面收口：只认 http/https（javascript:/data: 一律退化成纯文本，内容不丢）。 */
  function safeHref(u) {
    var low = String(u).toLowerCase()
    if (low.slice(0, 7) === 'http:' + SLASHES) return String(u)
    if (low.slice(0, 8) === 'https:' + SLASHES) return String(u)
    return null
  }

  /** 行内：代码 / 粗体 / 斜体 / 链接。**不支持嵌套**（够用，且行为当场可判）。 */
  function mdInline(s) {
    var out = [], i = 0, n = s.length
    function push(t, v, href) {
      if (v === '') return
      if (t === 'text' && out.length && out[out.length - 1].t === 'text') { out[out.length - 1].v += v; return }
      out.push(href ? { t: t, v: v, href: href } : { t: t, v: v })
    }
    while (i < n) {
      var c = s.charAt(i)
      if (c === TICK) {
        var tickEnd = s.indexOf(TICK, i + 1)
        if (tickEnd > i + 1) { push('code', s.slice(i + 1, tickEnd)); i = tickEnd + 1; continue }
        push('text', c); i += 1; continue   // 落单的反引号当普通字符，不吃掉后面一整段
      }
      if (s.slice(i, i + 2) === '**') {
        var boldEnd = s.indexOf('**', i + 2)
        if (boldEnd > i + 2) { push('b', s.slice(i + 2, boldEnd)); i = boldEnd + 2; continue }
      }
      if (c === '*') {
        var emEnd = s.indexOf('*', i + 1)
        if (emEnd > i + 1) { push('i', s.slice(i + 1, emEnd)); i = emEnd + 1; continue }
      }
      if (c === '[') {
        var labelEnd = s.indexOf('](', i + 1)
        if (labelEnd > i) {
          var urlEnd = s.indexOf(')', labelEnd + 2)
          if (urlEnd > labelEnd + 2) {
            var label = s.slice(i + 1, labelEnd)
            var raw = s.slice(labelEnd + 2, urlEnd).split(' ')[0]
            var href = safeHref(raw)
            // 不安全的 scheme：**不留 href，但把目标原样写成文本**——既不给出站面，也不偷偷吞掉内容
            if (href) push('a', label || href, href)
            else push('text', label + (raw ? '（' + raw + '）' : ''))
            i = urlEnd + 1
            continue
          }
        }
      }
      var j = i + 1
      while (j < n && SPECIAL.indexOf(s.charAt(j)) < 0) j += 1
      push('text', s.slice(i, j))
      i = j
    }
    return out
  }

  /** 无序列表项（返回标记长度；不是列表项返回 null）。 */
  function listItem(t) {
    var c = t.charAt(0)
    if (t.length < 2 || (c !== '-' && c !== '*' && c !== '+')) return null
    return t.charAt(1) === ' ' ? { len: 2 } : null
  }

  /** 有序列表项：数字 + 句点或右括号 + 空格（最多 9 位数字）。 */
  function orderedItem(t) {
    var d = 0
    while (d < 9 && t.charAt(d) >= '0' && t.charAt(d) <= '9') d += 1
    if (d === 0) return null
    var s = t.charAt(d)
    if (s !== '.' && s !== ')') return null
    return t.charAt(d + 1) === ' ' ? { len: d + 2 } : null
  }

  /** 标题层级：1–6；不是标题返回 0（井号后必须有空格——「#hashtag」是正文）。 */
  function headingLevel(t) {
    var level = 0
    while (level < 6 && t.charAt(level) === '#') level += 1
    return level > 0 && t.charAt(level) === ' ' ? level : 0
  }

  /** 分隔线：整行只有同一种 - 或 * 或 _，且至少 3 个。 */
  function isRule(t) {
    var c = t.charAt(0)
    if (t.length < 3 || (c !== '-' && c !== '*' && c !== '_')) return false
    for (var k = 1; k < t.length; k += 1) if (t.charAt(k) !== c) return false
    return true
  }

  /** 这一行是不是「块的开头」（段落到此为止）。**必须与上面的块判定同一套谓词**：
       曾经这里单独写了个「以 # 开头就断」——于是没空格的 #hashtag 不算标题却在此断行，
      游标不前进 ⇒ **死循环**（判据跑真输入时 V8 直接 OOM 抓到）。 */
  function startsBlock(t) {
    return t === '' || t.slice(0, 3) === FENCE || headingLevel(t) > 0 || t.charAt(0) === '>' ||
      isRule(t) || listItem(t) !== null || orderedItem(t) !== null
  }

  /** 块级：围栏代码 / 标题 / 引用 / 列表 / 分隔线 / 段落。**未闭合的围栏吃到结尾**（不丢内容）。 */
  /**
   * 表格行 → 单元格数组（GFM 表格）。返回 null 表示"这行不像表格行"。
   * **不支持转义竖线**（GFM 也没真正标准化它）——想吃竖线请用行内代码包起来，这是如实的边界。
   */
  function tableCells(line) {
    var t = String(line).trim()
    if (t.indexOf('|') < 0) return null
    if (t.charAt(0) === '|') t = t.slice(1)
    if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1)
    return t.split('|').map(function (c) { return c.trim() })
  }
  /**
   * 分隔行判定（形如 | --- | :--: |）→ 每列对齐；不是分隔行返回 null。
   * **手工判字符，不用正则**：本文件是模板字面量，字面量里的反斜杠会被当转义（见 md-core 开头的说明）。
   */
  function tableAligns(line) {
    var cells = tableCells(line)
    if (!cells || cells.length === 0) return null
    var out = []
    for (var k = 0; k < cells.length; k += 1) {
      var c = cells[k]
      var left = c.charAt(0) === ':'
      var right = c.length > 1 && c.charAt(c.length - 1) === ':'
      var body = c.slice(left ? 1 : 0, right ? c.length - 1 : c.length)
      if (body.length < 1) return null
      for (var m = 0; m < body.length; m += 1) { if (body.charAt(m) !== '-') return null }
      out.push(left && right ? 'center' : right ? 'right' : left ? 'left' : '')
    }
    return out
  }
  /** 这一行是不是表格的开头（= 本行有竖线 **且下一行是分隔行**）——段落遇到它要断开。 */
  function isTableStart(lines, idx) {
    if (idx + 1 >= lines.length) return false
    if (!tableCells(lines[idx])) return false
    return tableAligns(lines[idx + 1]) !== null
  }

  function mdParse(text) {
    var lines = String(text).split(String.fromCharCode(13)).join('').split(NL)
    var blocks = [], i = 0
    while (i < lines.length) {
      var t = lines[i].trim()
      if (t === '') { i += 1; continue }
      if (t.slice(0, 3) === FENCE) {
        var lang = t.slice(3).trim(), buf = []
        i += 1
        while (i < lines.length && lines[i].trim().slice(0, 3) !== FENCE) { buf.push(lines[i]); i += 1 }
        if (i < lines.length) i += 1   // 吃掉闭合那行；没有闭合行就吃到结尾
        blocks.push({ kind: 'code', lang: lang, text: buf.join(NL) })
        continue
      }
      var level = headingLevel(t)
      if (level > 0) { blocks.push({ kind: 'h', level: level, inline: mdInline(t.slice(level + 1)) }); i += 1; continue }
      if (isRule(t)) { blocks.push({ kind: 'hr' }); i += 1; continue }
      if (t.charAt(0) === '>') {
        var quoted = []
        while (i < lines.length && lines[i].trim().charAt(0) === '>') { quoted.push(lines[i].trim().slice(1).trim()); i += 1 }
        blocks.push({ kind: 'quote', inline: mdInline(quoted.join(NL)) })
        continue
      }
      var it = listItem(t), oi = it ? null : orderedItem(t)
      if (it || oi) {
        var items = []
        while (i < lines.length) {
          var lt = lines[i].trim(), li = listItem(lt), lo = li ? null : orderedItem(lt)
          if (!li && !lo) break
          items.push(mdInline(lt.slice((li || lo).len)))
          i += 1
        }
        blocks.push({ kind: it ? 'ul' : 'ol', items: items })
        continue
      }
      // 表格（GFM）：本行是表头、下一行是分隔行才算（只看竖线会把散文里的竖线当表格）
      if (isTableStart(lines, i)) {
        var aligns = tableAligns(lines[i + 1])
        var headCells = tableCells(lines[i])
        var head = [], k2
        for (k2 = 0; k2 < aligns.length; k2 += 1) head.push(mdInline(headCells[k2] === undefined ? '' : headCells[k2]))
        var body = []
        i += 2
        while (i < lines.length) {
          var cells = tableCells(lines[i])
          if (!cells) break
          var row = []
          for (k2 = 0; k2 < aligns.length; k2 += 1) row.push(mdInline(cells[k2] === undefined ? '' : cells[k2]))
          body.push(row)
          i += 1
        }
        blocks.push({ kind: 'table', head: head, align: aligns, rows: body })
        continue
      }
      // 段落：首行无条件吃下（**保证 i 前进**，否则一行的形状判定与上面不一致就会原地打转）
      var para = [lines[i]]
      i += 1
      while (i < lines.length && !startsBlock(lines[i].trim()) && !isTableStart(lines, i)) { para.push(lines[i]); i += 1 }
      blocks.push({ kind: 'p', inline: mdInline(para.join(NL)) })
    }
    return blocks
  }
  /* md-core:end */

  /* ref-core:start —— 「@」提及的光标语法（纯函数，判据直接拿这段源码跑真输入）。
     语义借自上游 dsh 的 grammar.ts（packages/context/file-reference），三条都要：
     ① @ 必须出现在**行首或空白之后**——邮箱里的 @ 不是补全触发点（这是最容易写漏的一条）；
     ② 路径含空格用 @"..." 引号形式，**未闭合的引号也能继续补全**；
     ③ 目录选中后**把引号留着**（@"dir/），好继续往里补。 */
  function activeAtToken(line, cursorCol) {
    var before = String(line).slice(0, cursorCol)
    var quoted = /(?:^|\s)(@"([^"]*))$/.exec(before)
    if (quoted) return { prefix: quoted[1], query: quoted[2], quoted: true }
    var plain = /(?:^|\s)(@([^\s]*))$/.exec(before)
    if (!plain) return undefined
    return { prefix: plain[1], query: plain[2], quoted: false }
  }

  /** 候选 → 插入文本。语法表示不了（控制字符/引号）就返回 undefined——**不插入**，别写出一个读不回的提及。 */
  function formatMention(cand, preserveQuote) {
    var path = cand.kind === 'directory' ? cand.path + '/' : cand.path
    if (/[\u0000-\u001f\u007f-\u009f"]/.test(path)) return undefined
    var quoted = preserveQuote === true || /\s/.test(path)
    if (!quoted) return '@' + path
    return cand.kind === 'directory' ? '@"' + path : '@"' + path + '"'
  }
  /* ref-core:end */

  /** 行内片段 → DOM。**一律 createElement / createTextNode**——这是本页唯一的注入面。 */
  function inlineInto(node, segs) {
    segs.forEach(function (s) {
      if (s.t === 'code') node.appendChild(el('code', '', s.v))
      else if (s.t === 'b') node.appendChild(el('strong', '', s.v))
      else if (s.t === 'i') node.appendChild(el('em', '', s.v))
      else if (s.t === 'a') {
        var a = el('a', '', s.v)
        a.href = s.href
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        node.appendChild(a)
      } else node.appendChild(document.createTextNode(s.v))
    })
    return node
  }

  /** 对齐 → class（**不用行内 style**：样式集中在样式表里，判据也只认一处）。 */
  function cellAlign(align) { return align === 'center' ? 'al-c' : align === 'right' ? 'al-r' : align === 'left' ? 'al-l' : '' }

  /* hl-core:start —— 纯函数区段：自写词法高亮（判据拿这段源码跑真输入）。
     **零外部依赖**：CSP 只允许同源脚本、页面不许引 CDN，所以不引 Prism/Shiki——
     而一个"关键字/字符串/注释/数字"级的着色器本来就不需要 1.6MB 的语法包。
     三条边界（都如实）：认不出的语言**不着色**；不做嵌套/模板串里的递归；**只对已落定的消息**跑
     （流式那半截仍是纯文本——边流边重新着色既慢又会闪）。 */
  var HL_LANGS = {
    ts: { kw: ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'import', 'from', 'export', 'default', 'new', 'class', 'extends', 'interface', 'type', 'enum', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'in', 'of', 'this', 'super', 'null', 'undefined', 'true', 'false', 'void', 'as', 'implements', 'readonly', 'public', 'private', 'protected'], line: '//', block: true, quote: 'both' },
    json: { kw: ['true', 'false', 'null'], line: '', block: false, quote: 'both' },
    bash: { kw: ['if', 'then', 'else', 'fi', 'for', 'in', 'do', 'done', 'while', 'case', 'esac', 'function', 'return', 'export', 'local', 'echo', 'cd', 'set', 'source', 'exit'], line: '#', block: false, quote: 'both' },
    python: { kw: ['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'try', 'except', 'finally', 'with', 'lambda', 'yield', 'async', 'await', 'in', 'not', 'and', 'or', 'is', 'None', 'True', 'False', 'pass', 'raise', 'global', 'nonlocal'], line: '#', block: false, quote: 'both' },
    yaml: { kw: [], line: '#', block: false, quote: 'both' },
  }
  /** 语言标签归一：ts/tsx/js/jsx/jsx→ts、py→python、sh/shell/zsh→bash、yml→yaml；**认不出返回 null**。 */
  function hlLangOf(lang) {
    var l = String(lang || '').toLowerCase()
    if (l === '') return null
    if (l === 'ts' || l === 'tsx' || l === 'js' || l === 'jsx' || l === 'javascript' || l === 'typescript') return 'ts'
    if (l === 'json' || l === 'jsonc') return 'json'
    if (l === 'bash' || l === 'sh' || l === 'shell' || l === 'zsh') return 'bash'
    if (l === 'py' || l === 'python') return 'python'
    if (l === 'yaml' || l === 'yml') return 'yaml'
    return null
  }
  var HL_ESCAPE = String.fromCharCode(92) // 反斜杠（模板字面量里不写字面反斜杠——会被当转义）
  function hlIdentChar(c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$' || c === '-'
  }
  function hlDigit(c) { return c >= '0' && c <= '9' }
  /**
   * 一行 → token 数组（形如 {t, v}，t 取 plain/kw/str/com/num）。
   * 逐字符扫描：**不用正则**——本文件是模板字面量，正则里的反斜杠会被当转义（见 md-core 的说明）。
   */
  function hlLine(line, spec) {
    var out = [], i = 0, n = line.length
    function push(t, v) {
      if (v === '') return
      if (t === 'plain' && out.length && out[out.length - 1].t === 'plain') { out[out.length - 1].v += v; return }
      out.push({ t: t, v: v })
    }
    while (i < n) {
      var c = line.charAt(i)
      // 行注释：到行尾（它必然在本行内结束，所以放在最前面判最省事）
      if (spec.line !== '' && line.slice(i, i + spec.line.length) === spec.line) { push('com', line.slice(i)); break }
      // 块注释：只有 C 系有；单行内不闭合就吃到行尾（不跨行做状态机，宁少不错）
      if (spec.block === true && line.slice(i, i + 2) === '/*') {
        var close = line.indexOf('*/', i + 2)
        var end = close < 0 ? n : close + 2
        push('com', line.slice(i, end))
        i = end
        continue
      }
      // 字符串：单双引号各一档；**转义**只看前一个字符是不是反斜杠（不做完整转义表）
      if (c === '"' || c === "'") {
        var j = i + 1
        while (j < n) {
          if (line.charAt(j) === c && line.charAt(j - 1) !== HL_ESCAPE) break
          j += 1
        }
        push('str', line.slice(i, Math.min(j + 1, n)))
        i = Math.min(j + 1, n)
        continue
      }
      // 数字：连续的 [0-9._x] 之类，够用（不校验合法性——那是 lint 的事，不是着色的）
      if (hlDigit(c)) {
        var k = i
        while (k < n && (hlIdentChar(line.charAt(k)) || line.charAt(k) === '.')) k += 1
        push('num', line.slice(i, k))
        i = k
        continue
      }
      // 标识符 → 关键字表命中就着色
      if (hlIdentChar(c)) {
        var m = i
        while (m < n && hlIdentChar(line.charAt(m))) m += 1
        var word = line.slice(i, m)
        push(spec.kw.indexOf(word) >= 0 ? 'kw' : 'plain', word)
        i = m
        continue
      }
      push('plain', c)
      i += 1
    }
    return out
  }
  /** 整段代码 → 每行的 token 数组；语言认不出则返回 null（调用方按纯文本画）。 */
  function highlight(text, lang) {
    var name = hlLangOf(lang)
    if (name === null) return null
    var spec = HL_LANGS[name]
    return String(text).split(NL).map(function (line) { return hlLine(line, spec) })
  }
  /* hl-core:end */

  /** 块 → DOM。 */
  function mdRender(container, blocks) {
    blocks.forEach(function (b) {
      if (b.kind === 'code') {
        var box = el('div', 'codeblock')
        if (b.lang) box.appendChild(el('div', 'code-lang', b.lang))
        var pre = el('pre', 'code')
        var codeEl = el('code')
        var lines = highlight(b.text, b.lang) // 认不出的语言返回 null ⇒ 按纯文本画（不假装会）
        if (lines === null) codeEl.textContent = b.text
        else {
          lines.forEach(function (tokens, idx) {
            if (idx > 0) codeEl.appendChild(document.createTextNode(NL))
            tokens.forEach(function (tk) {
              if (tk.t === 'plain') return codeEl.appendChild(document.createTextNode(tk.v))
              codeEl.appendChild(el('span', 'hl-' + tk.t, tk.v))
            })
          })
        }
        pre.appendChild(codeEl)
        box.appendChild(pre)
        return container.appendChild(box)
      }
      if (b.kind === 'hr') return container.appendChild(el('hr'))
      if (b.kind === 'table') {
        // 宽表格自己横向滚动（样式表里 .mtable 配了 overflow），别把整个对话区撑宽
        var table = el('table', 'mtable')
        var thead = el('thead'), hrow = el('tr')
        b.head.forEach(function (segs, c) { hrow.appendChild(inlineInto(el('th', cellAlign(b.align[c])), segs)) })
        thead.appendChild(hrow)
        table.appendChild(thead)
        var tbody = el('tbody')
        b.rows.forEach(function (row) {
          var tr = el('tr')
          row.forEach(function (segs, c) { tr.appendChild(inlineInto(el('td', cellAlign(b.align[c])), segs)) })
          tbody.appendChild(tr)
        })
        table.appendChild(tbody)
        return container.appendChild(table)
      }
      if (b.kind === 'h') return container.appendChild(inlineInto(el('h' + b.level), b.inline))
      if (b.kind === 'quote') return container.appendChild(inlineInto(el('blockquote'), b.inline))
      if (b.kind === 'ul' || b.kind === 'ol') {
        var list = el(b.kind === 'ul' ? 'ul' : 'ol')
        b.items.forEach(function (segs) { list.appendChild(inlineInto(el('li'), segs)) })
        return container.appendChild(list)
      }
      container.appendChild(inlineInto(el('p'), b.inline))
    })
    return container
  }

  var SUM_KEYS = ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'name']

  function firstLine(s) {
    var i = String(s).indexOf(NL)
    return short(i < 0 ? s : String(s).slice(0, i), 140)
  }

  /** 一行摘要：优先取「人一眼能认出在干什么」的字段（命令/路径/模式），取不到才退化成 JSON
      ——宁可丑，也不隐瞒参数（工具是白盒：这一行点开就是全部入参）。 */
  function toolSummary(input) {
    if (input === null || input === undefined) return ''
    if (typeof input === 'string') return firstLine(input)
    if (typeof input !== 'object') return String(input)
    for (var k = 0; k < SUM_KEYS.length; k += 1) {
      var v = input[SUM_KEYS[k]]
      if (typeof v === 'string' && v !== '') return (SUM_KEYS[k] === 'command' ? '$ ' : '') + firstLine(v)
    }
    return short(JSON.stringify(input), 160)
  }

  /** 失败形态与 dispatch **同源**：output 为「只有 error 字段的对象」（tool-dispatch.ts 的两路产物）。 */
  function isErrOutput(out) { return out !== null && typeof out === 'object' && typeof out.error === 'string' }

  function outputText(out) {
    if (typeof out === 'string') return out
    if (out === null || out === undefined) return ''
    return JSON.stringify(out, null, 2)
  }
  /* tool-core:end */

  /** 工具调用卡：**一行摘要 + 可展开详情**（对齐 dsh 的次要呈现）。 */
  function toolCard(part) {
    var card = el('div', 'tool')
    card.setAttribute('data-state', 'running')
    var head = el('div', 'tool-head')
    head.tabIndex = 0
    var caret = el('span', 'caret', '▸')
    head.appendChild(caret)
    var nameSpan = el('span', 'tname', part.toolName)
    head.appendChild(nameSpan)
    var sumSpan = el('span', 'tsum', toolSummary(part.input)) // 先按参数猜；结果一到就换成工具给的标题
    head.appendChild(sumSpan)
    var stat = el('span', 'tstat', '…')
    head.appendChild(stat)
    /**
     * **只停这一条命令**（`G2-44`，spec/command-stream.md）：按钮**只在命令真在跑时**出现
     * （`命令起` 帧到了才显、`命令止`/结果一到就撤）——画一个按不动的按钮比没有按钮更坏。
     */
    var stop = el('button', 'tool-stop', '停止这条')
    stop.type = 'button'
    stop.hidden = true
    stop.onclick = function (ev) { ev.stopPropagation(); 单独停这条(part.toolCallId, stop) }
    head.appendChild(stop)
    // 入参里有路径 ⇒ 给一个「看文件」入口（dsh 的工具行把路径做成可点的 fileLink）。
    // 它是**悬停才出现**的胶囊（同 .tool-inspect），不占常态视觉；点了打开文件面板并跳到那一行。
    var target = pathOfInput(part.input)
    if (target) {
      var look = el('button', 'tool-inspect', '看文件')
      look.onclick = function (ev) {
        ev.stopPropagation()
        openPreview(relToRoot(target.path, $('wsgroup').title || ''), { line: target.line })
      }
      head.appendChild(look)
    }
    var body = el('div', 'tool-body')
    body.hidden = true
    body.appendChild(el('div', 'lbl', '参数'))
    body.appendChild(el('pre', '', short(outputText(part.input), 4000)))
    body.appendChild(el('div', 'lbl', '结果'))
    var out = el('pre', '')
    body.appendChild(out)
    card.appendChild(head)
    // 实时区（`G2-44`）：**不展开也看得见**进展 —— 长命令的价值就在这儿（展开才看得到等于没做）
    var live = el('pre', 'tcmdlive')
    live.hidden = true
    card.appendChild(live)
    card.appendChild(body)
    function toggle() {
      body.hidden = !body.hidden
      caret.textContent = body.hidden ? '▸' : '▾'
    }
    head.onclick = toggle
    head.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } }
    return { card: card, stat: stat, out: out, body: body, caret: caret, sum: sumSpan, input: part.input, live: live, stop: stop }
  }

  var mode = 'events'   // events | trajectory

  /** 轨迹视图（spec/trajectory.md）：投影由服务端**重算**（可丢弃），这里只渲染。
   *  每格只显示种类与 seq 区间——正文由事件流/分页取，两处不可能不一致。 */
  /* traj-core:start —— 纯函数区段（判据拿这段源码跑真输入）。
     轨迹**呈现**的两件纯逻辑：拍平成 dsh 那样的行、按关键词过滤。
     为什么拍平：dsh 的轨迹是**一张表**（TrajectoryTable.module.css：table-layout:fixed、行高 30px、
     每行一格一标签），而我们原来是三层缩进的树（回合→步→格）——同一份投影，形状差得最远的就是这里。 */
  var TRAJ_KIND = {
    'user': ['USER', 'kt-user'], 'assistant-text': ['ASSISTANT', 'kt-assistant'], 'tool-call': ['TOOL', 'kt-tool'],
    'subagent': ['SUBAGENT', 'kt-sub'], 'workflow': ['WORKFLOW', 'kt-sub'], 'team': ['TEAM', 'kt-sub'],
    'compaction': ['COMPACTION', 'kt-sys'], 'ask': ['ASK', 'kt-sys'], 'inbox': ['INBOX', 'kt-sys'],
    'feedback': ['FEEDBACK', 'kt-sys'], 'goal': ['GOAL', 'kt-sys'], 'todo': ['TODO', 'kt-sys'], 'event': ['EVENT', 'kt-sys']
  }
  /** kind → [徽章文字, 样式档]（认不出的 kind 也要有徽章——轨迹不许静默丢行）。 */
  function trajKind(kind) { return TRAJ_KIND[kind] || [String(kind).toUpperCase(), 'kt-sys'] }
  /**
   * 投影 → 平铺的行（preamble + 每回合[回合首行的 cells 与各 step 的 cells]，顺序即发生序）。
   * turnStart 只标在回合的**第一行**上（dsh 的 data-turn-start：那条 2px 分隔线与左上角 Turn 标签）。
   */
  function flatTrajRows(t) {
    var rows = []
    ;(t.preamble || []).forEach(function (c) { rows.push(trajRow(c, null, false)) })
    ;(t.turns || []).forEach(function (turn, ti) {
      var cells = turn.cells.concat((turn.steps || []).reduce(function (acc, st) { return acc.concat(st.cells) }, []))
      cells.forEach(function (c, ci) { rows.push(trajRow(c, ti + 1, ci === 0)) })
    })
    return rows
  }
  function trajRow(c, turn, turnStart) {
    var k = trajKind(c.kind)
    // ts/durationMs 逐字来自投影（服务端算的实测值，见 spec/web-ui.md 决策 53）；
    // 缺就**不给**——导轨的时间投影据此把这一行排除在外，而不是编一个位置出来。
    return { kind: c.kind, badge: k[0], cls: k[1], label: c.label || '', seq: c.fromSeq, toSeq: c.toSeq,
             ref: c.ref || '', turn: turn, turnStart: turnStart,
             ts: typeof c.ts === 'string' ? c.ts : '', durationMs: typeof c.durationMs === 'number' ? c.durationMs : null }
  }
  /** 关键词过滤（大小写不敏感；空词返回全部）。**只看呈现字段**，不碰正文。 */
  function filterTrajRows(rows, q) {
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
  function trajLane(r) {
    if (r.kind === 'tool-call' || r.kind === 'subagent' || r.kind === 'workflow' || r.kind === 'team') return 2
    if (r.kind === 'assistant-text') return 1
    return 0
  }
  function trajTone(r) {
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
  function trajRail(rows, mode) {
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
  function trajHasTime(rows) {
    for (var i = 0; i < rows.length; i += 1) { if (rows[i].ts && isFinite(Date.parse(rows[i].ts))) return true }
    return false
  }
  /** 聚焦：点导轨上的一根条 ⇒ 只有它的那一行在窗口内（其余行淡出）。null = 不过滤。 */
  function trajInFocus(index, focus) { return focus === null || index === focus }

  /** 工具栏计数（dsh 的 Turns/Calls 计数器）：回合数与工具调用格数。 */
  function trajCounts(rows) {
    var turns = 0, calls = 0
    rows.forEach(function (r) { if (r.turnStart) turns += 1; if (r.kind === 'tool-call') calls += 1 })
    return { turns: turns, calls: calls, rows: rows.length }
  }
  /* traj-core:end */
  var trajRows = []
  /** 当前导轨投影（dsh 的 TrajectoryTimelineMode；缺省序投影）。**只存内存**——它是"此刻想看"，不是偏好。 */
  var trajMode = 'sequence'
  /** 最近一次投影原文（切投影要重画整块，得知道数据从哪来）。 */
  var trajSrc = null
  /**
   * 轨迹视图（spec/trajectory.md）：投影由服务端**重算**（可丢弃），这里只渲染。
   * 形状对齐 dsh 的 Trajectory（2026-09-17）：工具栏（计数 + 搜索）+ 一张平表（每行 = 一个事件：
   * 左侧 kind 徽章 + 单行截断的摘录），回合首行带分隔线与左上角 Turn 标签；点一行跳回对话对应事件。
   */
  /** 格种类的显示名（dsh 的 cell kind 文案；表里的徽章是短标签，这里是详情面板头部的名字）。 */
  function kindNameOf(kind) {
    var names = {
      'user': '用户', 'assistant-text': '助手', 'tool-call': '工具', 'compaction': '已压缩',
      'ask': '审批', 'inbox': '入队', 'feedback': '反馈', 'goal': '目标', 'todo': '任务',
      'subagent': '子代理', 'workflow': '工作流', 'team': '协作', 'event': '事件'
    }
    return names[kind] || kind
  }
  function renderTrajectory(t) {
    stream().textContent = ''
    stream().classList.add('traj-mode')
    if (!t.turns.length && !t.preamble.length) return note('这个会话还没有可显示的轨迹')
    trajRows = flatTrajRows(t)
    trajSrc = t // 切投影要整块重画（数据只有这一份，别问两遍服务端）
    var pane = el('div', 'trajpane')
    var counts = trajCounts(trajRows)
    var bar = el('div', 'trajtool')
    bar.appendChild(el('span', 'trajstat', counts.turns + ' 回合 · ' + counts.rows + ' 行 · ' + counts.calls + ' 次工具调用'))
    bar.appendChild(el('span', 'spacer'))
    var box = el('input', 'trajsearch')
    box.type = 'search'
    box.placeholder = '搜索轨迹（kind / 内容 / seq）'
    box.setAttribute('aria-label', '搜索轨迹')
    bar.appendChild(box)
    // 投影开关（dsh 的 TrajectoryToolbar）：序 / 时长 / 时间 / 实际。
    // **没有一行带时间戳就不摆**（那三种时间投影画不出来——不摆假选择，与全页同一条约定）。
    if (trajHasTime(trajRows)) {
      var seg = el('span', 'segbox trajmode')
      seg.setAttribute('role', 'group')
      seg.setAttribute('aria-label', '导轨投影')
      ;[['sequence', '序'], ['duration', '时长'], ['time', '时间'], ['actual', '实际']].forEach(function (pair) {
        var b = el('button', 'seg', pair[1])
        b.setAttribute('data-mode', pair[0])
        b.setAttribute('aria-pressed', trajMode === pair[0] ? 'true' : 'false')
        b.onclick = function () { trajMode = pair[0]; renderTrajectory(trajSrc) }
        seg.appendChild(b)
      })
      bar.appendChild(seg)
    }
    pane.appendChild(bar)
    // 导轨（三泳道缩略图）：点一根条 = 聚焦那一行（其余淡出）+ 滚到它
    var rail = trajRail(trajRows, trajMode)
    var plot = el('div', 'trajplot')
    var laneBox = el('div', 'trajlanes')
    rail.lanes.forEach(function (name) { laneBox.appendChild(el('span', '', name)) })
    plot.appendChild(laneBox)
    var track = el('div', 'trajtrack')
    rail.boundaries.forEach(function (left) {
      var line = el('div', 'trajturnline')
      line.style.left = left + '%'
      track.appendChild(line)
    })
    var bars = []
    rail.bars.forEach(function (b) {
      var bar = el('div', 'trajbar ' + b.cls)
      bar.style.left = b.left + '%'
      bar.style.width = b.width + '%'
      bar.style.top = (7 + b.lane * 14) + 'px'
      bar.title = 'seq ' + b.seq
      bar.onclick = function () { setFocus(focus === b.index ? null : b.index) }
      track.appendChild(bar)
      bars.push(bar)
    })
    track.onclick = function (ev) { if (ev.target === track) setFocus(null) }
    plot.appendChild(track)
    pane.appendChild(plot)
    var split = el('div', 'trajsplit')
    var scroll2 = el('div', 'trajscroll')
    var table = el('table', 'trajtable')
    var tbody = el('tbody', '')
    table.appendChild(tbody)
    scroll2.appendChild(table)
    split.appendChild(scroll2)
    pane.appendChild(split)
    // 详情面板（点一行才出现；关掉就摘掉——不留一张空面板）
    var details = null
    function closeDetail() {
      if (details !== null) { details.remove(); details = null }
      selectedSeq = null
      paint()
    }
    var focus = null
    var selectedSeq = null // 当前开着详情的那一行（关掉/换行都清）
    function setFocus(next) {
      focus = next
      paint()
      if (focus !== null) {
        var target = tbody.children[focus]
        if (target && target.scrollIntoView) target.scrollIntoView({ block: 'center' })
      }
    }
    function paint() {
      tbody.textContent = ''
      var shown = filterTrajRows(trajRows, box.value)
      bars.forEach(function (bar, i) { bar.classList.toggle('focus', focus === i) })
      shown.forEach(function (r) {
        var tr = el('tr', 'trajrow')
        if (r.turnStart) tr.setAttribute('data-turn-start', 'true')
        var lab = el('td', 'trajlab')
        if (r.turnStart && r.turn !== null) lab.appendChild(el('span', 'turntag', 'Turn ' + r.turn))
        lab.appendChild(el('span', 'kindtag ' + r.cls, r.badge))
        tr.appendChild(lab)
        var txt = el('td', 'trajtext' + (r.kind === 'tool-call' ? ' mono' : ''))
        txt.textContent = r.label
        if (r.label === '') txt.textContent = '(seq ' + r.seq + (r.toSeq !== r.seq ? '→' + r.toSeq : '') + ')'
        txt.title = r.label
        tr.appendChild(txt)
        // 点一行 = **就地展开 IO 卡片**（对齐 dsh：它的轨迹行是就地看内容，不是跳走）。
        // 「回对话跳到那个事件」这个动作还在，挪进卡片的「→ 对话」按钮里。
        if (focus !== null && trajRows.indexOf(r) !== focus) tr.setAttribute('data-focus', 'outside')
        if (selectedSeq === r.seq) tr.setAttribute('data-selected', 'true')
        tr.onclick = function () { openDetail(r) }
        tbody.appendChild(tr)
      })
      if (!shown.length) tbody.appendChild(el('tr', 'trajrow', ''))
    }
    /**
     * 详情面板（dsh TrajectoryTable 的 '.details'）：点一行 ⇒ 右侧开一张面板，**不是**就地展开。
     * 页签集由 'detailTabsOf' 按格类型给；每个页签的内容都从**事件的原文**来
     * （'rawBySeq'：页面按 seq 留的那份——投影只带指针，正文在这里对账）。
     */
    function openDetail(r) {
      if (details !== null && selectedSeq === r.seq) return closeDetail()
      selectedSeq = r.seq
      if (details !== null) details.remove()
      details = el('div', 'trajdetails')
      var bar = el('button', 'trajresize')
      bar.type = 'button'
      bar.setAttribute('aria-label', '拖动调宽')
      setupDetailResize(bar, details)
      details.appendChild(bar)
      var head = el('div', 'trajdhead')
      var title = el('div', 'trajdtitle')
      title.appendChild(el('span', 'trajddot'))
      title.appendChild(el('span', 'trajdname', kindNameOf(r.kind)))
      title.appendChild(el('span', 'trajdloc', 'seq ' + r.seq + (r.toSeq !== r.seq ? '→' + r.toSeq : '') + (r.turn !== null ? ' · Turn ' + r.turn : '')))
      head.appendChild(title)
      var close = el('button', 'trajdclose', '×')
      close.type = 'button'
      close.title = '关闭详情'
      close.setAttribute('aria-label', '关闭详情')
      close.onclick = closeDetail
      head.appendChild(close)
      details.appendChild(head)
      // 可用性从**事件原文**现算（同一个纯函数；「没有数据的页签不给」这条纪律由它兜着）
      var tabs = detailTabsOf({
        kind: r.kind,
        text: r.label === undefined ? '' : r.label,
        hasInput: findToolCall(r) !== null,
        hasOutput: findToolResult(r) !== null
      })
      var tabsRow = el('div', 'trajdtabs')
      tabsRow.setAttribute('role', 'tablist')
      tabsRow.setAttribute('aria-label', '事件详情')
      var body = el('div', 'trajdbody')
      var active = tabs[0].id
      function paintBody() {
        tabsRow.textContent = ''
        tabs.forEach(function (tb) {
          var b = el('button', 'trajdtab', tb.label)
          b.type = 'button'
          b.setAttribute('role', 'tab')
          b.setAttribute('aria-selected', tb.id === active ? 'true' : 'false')
          b.onclick = function () { active = tb.id; paintBody() }
          tabsRow.appendChild(b)
        })
        body.textContent = ''
        fillDetail(body, r, active)
      }
      paintBody()
      details.appendChild(tabsRow)
      details.appendChild(body)
      split.appendChild(details)
      paint()
    }
    /** 详情内容：每个页签都从**事件原文**取（取不到就如实说，不编）。 */
    function fillDetail(box, r, tab) {
      var label = r.label === undefined ? '' : r.label // 行的正文在 label 里（投影的字段名）
      var events = []
      for (var i = r.seq; i <= (r.toSeq || r.seq); i += 1) if (rawBySeq[i] !== undefined) events.push(rawBySeq[i])
      function kv(k, v) {
        var row = el('div', 'kv')
        row.appendChild(el('span', 'k', k))
        row.appendChild(el('span', 'v', String(v)))
        return row
      }
      if (tab === 'overview') {
        box.appendChild(kv('类型', kindNameOf(r.kind)))
        box.appendChild(kv('位置', 'seq ' + r.seq + (r.toSeq !== r.seq ? '→' + r.toSeq : '') + (r.turn !== null ? ' · Turn ' + r.turn : '')))
        if (r.ref !== undefined) box.appendChild(kv('ref', r.ref))
        if (label !== '') box.appendChild(el('pre', '', label))
        else box.appendChild(el('pre', '', '（这一行没有摘录）'))
        return
      }
      if (tab === 'rendered') {
        var md = el('div', 'md')
        mdRender(md, mdParse(label)) // 与对话区同一套 markdown 渲染（不另造一份）
        box.appendChild(md)
        return
      }
      if (tab === 'raw') {
        if (events.length === 0) return box.appendChild(el('pre', '', '（拿不到这一行的事件原文：它可能在这次打开之前就流过——重新打开会话可补全）'))
        events.forEach(function (ev) { box.appendChild(el('pre', '', JSON.stringify(ev, null, 2))) })
        return
      }
      if (tab === 'input') {
        var call = findToolCall(r)
        if (call === null) return box.appendChild(el('pre', '', '（拿不到入参）'))
        box.appendChild(el('pre', '', JSON.stringify(call.input === undefined ? {} : call.input, null, 2)))
        return
      }
      if (tab === 'output') {
        var res = findToolResult(r)
        if (res === null) return box.appendChild(el('pre', '', '（拿不到结果）'))
        var out = outputText(res.output)
        box.appendChild(el('pre', '', typeof out === 'string' ? out : JSON.stringify(out, null, 2)))
        if (res.isError === true) box.appendChild(kv('状态', '失败'))
        return
      }
      if (tab === 'timing') {
        var first = events.length > 0 ? events[0] : null
        var last = events.length > 0 ? events[events.length - 1] : null
        box.appendChild(kv('开始', first !== null && first.ts ? stampOf(first.ts, new Date()) : '未记录'))
        box.appendChild(kv('结束', last !== null && last.ts ? stampOf(last.ts, new Date()) : '未记录'))
        var ms = first !== null && last !== null && first.ts && last.ts ? Date.parse(last.ts) - Date.parse(first.ts) : 0
        box.appendChild(kv('时长', ms > 0 ? fmtDuration(ms) : '不足 1 秒或未记录'))
        return
      }
    }
    /** 工具入参/输出都从**原始事件**里找（工具格可能延展到它的结果那一格）。 */
    function findToolCall(r) {
      for (var i = r.seq; i <= (r.toSeq || r.seq); i += 1) {
        var ev = rawBySeq[i]
        if (ev === undefined || ev.type !== 'message/assistant' || !Array.isArray(ev.content)) continue
        for (var k = 0; k < ev.content.length; k += 1) {
          var p2 = ev.content[k]
          if (p2 && p2.type === 'tool-call' && p2.toolCallId === r.ref) return p2
        }
      }
      return null
    }
    function findToolResult(r) {
      for (var i = r.seq; i <= (r.toSeq || r.seq); i += 1) {
        var ev = rawBySeq[i]
        if (ev !== undefined && ev.type === 'tool/result' && ev.toolCallId === r.ref) return ev
      }
      return null
    }
    /** 左缘 8px 拖拽条：改的是这张面板的宽（夹在 dsh 的 320–720 里）。 */
    function setupDetailResize(handle, panel) {
      var 拖 = null
      handle.onpointerdown = function (e) {
        e.preventDefault()
        handle.setAttribute('data-dragging', '1')
        try { handle.setPointerCapture(e.pointerId) } catch (err) { /* 老引擎没有指针捕获 */ }
        拖 = function (ev) {
          var right = panel.getBoundingClientRect().right
          // 差值本身是**缩放后**的（两个 gBCR 相减），而面板宽是布局空间的数 ⇒ 除回来（决策 62）
          var w = Math.min(720, Math.max(320, toLayoutPx(right - ev.clientX)))
          panel.style.width = w + 'px'
        }
      }
      handle.onpointermove = function (e) { if (拖 !== null) 拖(e) }
      var end = function () { 拖 = null; handle.removeAttribute('data-dragging'); panel.style.width = '' }
      handle.onpointerup = end
      handle.onpointercancel = end
    }
    box.oninput = paint
    paint()
    stream().appendChild(pane)
    scroll()
  }

  /** 页签同步：两个页签的 aria-selected 只说一件事——哪个是当前视图。 */
  function syncTabs() {
    $('tab-chat').setAttribute('aria-selected', mode === 'events' ? 'true' : 'false')
    $('tab-traj').setAttribute('aria-selected', mode === 'trajectory' ? 'true' : 'false')
  }
  /** 切视图（对话 / 轨迹）：同一份事件真相的两个视图，不是两种数据源。 */
  function setMode(next) {
    if (!current || mode === next) return
    mode = next
    syncTabs()
    if (mode === 'events') { stream().classList.remove('traj-mode'); return subscribe(current) }   // 回到对话：重放（断线重连=重放，同一套）
    fetch('/trajectory?session=' + encodeURIComponent(current))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) { if (!res.ok) return note('轨迹取不到：' + (res.j.error || '')); renderTrajectory(res.j) })
      .catch(function (e) { note('轨迹取不到：' + e) })
  }

  var searchHits = [], searchNote = '', searchTimer = null

  /** 内容检索（spec/session-search.md）：一个框两件事——**标题/文件名**本地即时筛，
      正文（user 文本 / assistant 文本块）走服务端检索。命中可点，点开跳到那一条。 */
  function runSearch() {
    var q = ($('filter').value || '').trim()
    if (q === '') { searchHits = []; searchNote = ''; return loadSessions() }
    fetch('/search?q=' + encodeURIComponent(q)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (res.status !== 200) { searchHits = []; searchNote = '内容检索不可用：' + (res.j.error || res.status) }
      else {
        searchHits = res.j.hits || []
        // 读数如实报：跳过（读不到）的会话要说出来，否则「没搜到」会被当成「确实没有」
        searchNote = (res.j.skipped && res.j.skipped.length) ? (res.j.skipped.length + ' 个会话读不到，未参与检索') : ''
      }
      return loadSessions()
    }).catch(function (e) { searchHits = []; searchNote = '内容检索失败：' + e; return loadSessions() })
  }

  function scheduleSearch() {
    if (searchTimer !== null) clearTimeout(searchTimer)
    searchTimer = setTimeout(function () { searchTimer = null; runSearch() }, 250)
  }

  /** 命中区：附在会话列表之后（标题匹配与会话列表同屏，正文命中往下排）。 */
  function appendHits(box, q) {
    if (q === '') return
    if (searchNote !== '') box.appendChild(el('div', 'fnote', searchNote))
    if (searchHits.length === 0) {
      box.appendChild(el('div', 'sesspath', searchNote === '' ? '正文里没有匹配「' + q + '」的内容' : '（未检索到可用的正文命中）'))
      return
    }
    box.appendChild(el('div', 'hithead', '正文命中 ' + searchHits.length + ' 条'))
    searchHits.forEach(function (hit) {
      var b = el('button', 'hit')
      b.title = hit.file + ' 第 ' + hit.seq + ' 条'
      b.appendChild(el('div', 'hitsnip', hit.snippet))
      b.appendChild(el('div', 'hitmeta', hit.file + ' · 第 ' + hit.seq + ' 条 · ' + (hit.role === 'user' ? '用户' : '助手')))
      b.onclick = function () { subscribe(hit.file, hit.seq) }
      box.appendChild(b)
    })
  }

  /**
   * 侧栏：**按工作区分组**（对齐 dsh 的侧栏）。
   *
   * 服务端仍只**服务**一个根（工具/policy/写都在活动根下），但列表是**跨根只读**的：
   * 别的根只列出来、点它 = **先切根再打开**（切完重载，靠刚做的「刷新记得住会话」回到那一条）。
   * 别的根的行**不给行操作**（重命名/归档/删除都走活动根的路径门，给了也只会 400——不给假按钮）。
   */
  /** 会话行状态点：等拍板（warn）> 运行中（accent）> 什么都不画。 */
  function statusDot(row) {
    var kind = row.waiting === true ? 'wait' : row.running === true ? 'run' : ''
    if (kind === '') return null
    var d = el('span', 'dot ' + kind)
    var text = kind === 'wait' ? '在等你拍板' : '运行中'
    d.setAttribute('aria-label', text)
    d.title = text
    return d
  }

  /** 拖拽排序的运行时状态（拖谁、现在落在哪一行）。 */
  var dragName = null
  /** 当前列表里的行名（按 DOM 顺序 = 服务端给的顺序）。 */
  function 行名字们() {
    return [...document.querySelectorAll('.sessrow')].map(function (r) {
      var b = r.querySelector('button.sess')
      return b ? b.title : ''
    }).filter(function (n) { return n !== '' })
  }
  function clearDropHints() {
    ;[...document.querySelectorAll('[data-drop]')].forEach(function (r) { r.removeAttribute('data-drop') })
    ;[...document.querySelectorAll('[data-dragging]')].forEach(function (r) { r.removeAttribute('data-dragging') })
  }
  /** 保存顺序：**以服务端为准**（写成功才重列；失败如实说并重列回服务端的真顺序）。 */
  function saveOrder(names) {
    fetch('/sessions/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ names: names }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) note('顺序没存上：' + (res.j.error || '未知错误'))
        loadSessions()
      })
      .catch(function (e) { note('顺序没存上：' + e); loadSessions() })
  }

  function renderGroup(rows, opts) {
    var box = $('sessions')
    // **活动组不再画组头**（对齐 dsh 的树：工作区行本身就是它的头）：顶上那条 .wsgroup 已经写着
    // 同一个名字与同一个计数 ⇒ 再画一遍就是同屏两行「daluo 40」（活体实测的重复）。
    // 别的根（只读列出）仍有自己的组头——那时它们是**并列的另一个分组**，头是必要的。
    if (opts.active !== true) {
      // 别的根 = **正经的项目行**（对齐 dsh 的 .projectRow：文件夹字形 + 名字 + 计数，点它就是切过去）。
      // 改前这里是一行 11px 等宽的注解，末尾写着「只读」的口径——而 dsh 的工作区浏览器里**点根就是切根**；
      // 现在点它真的切，所以那句只读说明也一并退场（目录不在了才如实加一句）。
      var h = el('button', 'wsrootrow')
      h.type = 'button'
      h.appendChild(el('span', 'wsrglyph', ''))
      h.lastChild.appendChild(dockKindGlyph('files', 14))
      h.appendChild(el('span', 'wsrname', opts.name))
      h.appendChild(el('span', 'wscount', rows.length ? String(rows.length) : ''))
      if (opts.exists === false) h.appendChild(el('span', 'wscount', '（目录不在了）'))
      h.title = '切到这个工作区：' + opts.name
      h.onclick = function () { switchWorkspaceTo(opts.root) }
      box.appendChild(h)
    }
    if (rows.length === 0 && opts.active === true) box.appendChild(el('div', 'sesspath', '这个工作区还没有会话——在下面提问就会创建第一个'))
    rows.forEach(function (row) {
      var wrap = el('div', 'sessrow' + (row.name === current && opts.active === true ? ' active' : ''))
      var b = el('button', 'sess' + (row.name === current && opts.active === true ? ' active' : ''))
      if (row.title) titleOf[row.name] = row.title
      // 文件名只做提示（行里没有它——dsh 的行只有标题与时间）；行菜单里也还有它，故不放 aria-label
      b.title = row.name
      // 状态槽（dsh .slot 16×20）：点画在**槽里**居中，槽本身也承载"没有点时"的对齐位置；
      // 状态点（spec/web-ui.md 决策 18）：**等你拍板 > 运行中**（要人介入的排前面，同 dsh 的优先级），
      // 两者都没有就不画点（槽还是要占位，否则有无点的行标题会左右错开）。
      var slot = el('span', 'slot')
      var dot = statusDot(row)
      if (dot) slot.appendChild(dot)
      b.appendChild(slot)
      var label = el('span', 'stitle', row.title || row.name)
      b.appendChild(label)
      if (row.archived === true) label.appendChild(el('span', 'badge-archived', '归档'))
      if (row.lastActiveMs) b.appendChild(el('span', 'age', age(row.lastActiveMs)))
      b.onclick = function () {
        if (opts.active === true) return subscribe(row.name)
        // 别的根：**先记下要看哪条 → 切根 → 重载**（重载后 restoreSession 把它接回来）
        rememberSession(row.name, opts.root) // 记的是**目标根**（切完重载要靠它把这条接回来）
        switchWorkspaceTo(opts.root, row.name)
      }
      wrap.appendChild(b)
      if (opts.active === true) {
        // 拖拽排序（spec/web-ui.md 决策 23）：**只有活动组能拖**（别的根是只读的，拖它没有落点）
        wrap.draggable = true
        wrap.ondragstart = function (e) {
          dragName = row.name
          wrap.setAttribute('data-dragging', '1')
          if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.name) }
        }
        wrap.ondragend = function () { dragName = null; clearDropHints() }
        wrap.ondragover = function (e) {
          if (dragName === null || dragName === row.name) return
          e.preventDefault() // 不 preventDefault 就不会触发 drop
          var box = wrap.getBoundingClientRect()
          clearDropHints()
          wrap.setAttribute('data-drop', e.clientY < box.top + box.height / 2 ? 'above' : 'below')
        }
        wrap.ondrop = function (e) {
          e.preventDefault()
          if (dragName === null) return
          var box = wrap.getBoundingClientRect()
          var below = e.clientY >= box.top + box.height / 2
          var names = 行名字们()
          var from = names.indexOf(dragName)
          var to = names.indexOf(row.name) + (below ? 1 : 0)
          dragName = null
          clearDropHints()
          if (from < 0 || to < 0) return
          // from < to 时，移除自己会让目标下标前移一位
          if (from < to) to -= 1
          saveOrder(reorderNames(names, from, to))
        }
        var more = el('button', 'sessmore', '⋯')
        more.title = '会话操作（重命名 / 归档 / 删除）'
        more.setAttribute('aria-label', '会话操作：' + row.name)
        more.onclick = function (e) { e.stopPropagation(); openRowMenu(wrap, row) }
        wrap.appendChild(more)
      } else {
        wrap.className += ' wsrow-ro'
      }
      box.appendChild(wrap)
    })
  }

  /** 切到别的工作区（点了别的根下的会话时用）：成功就重载（会话记忆负责回到那一条）。 */
  /**
   * 工作区菜单（对齐 dsh 的 Workspaces 菜单）：点头部项目名 → **已登记的根一步切换**，
   * 最后一项才是「浏览目录…」（打开原有的 picker，用于登记新项目）。
   * 为什么要有它：路径浏览适合「第一次选」，而「换回上次那个项目」是最常见的动作——那个不该翻目录树。
   */
  function toggleWorkspaceMenu() {
    var box = $('wsmenu')
    if (!box.hidden) { box.hidden = true; box.textContent = ''; $('wsgroup').setAttribute('aria-expanded', 'false'); return }
    fetch('/workspaces').then(function (r) { return r.json() }).then(function (j) {
      box.textContent = ''
      ;(j.workspaces || []).forEach(function (w) {
        var row = el('div', 'wsmrow')
        var b = el('button', '', w.name || w.root)
        b.setAttribute('aria-current', w.active === true ? 'true' : 'false')
        if (w.exists === false) b.className = 'gone'
        b.appendChild(el('span', 'wsm-sub', w.active === true ? '当前' : (w.exists === false ? '目录不在' : w.root.split('/').filter(Boolean).pop())))
        b.onclick = function () { box.hidden = true; if (w.active !== true) switchWorkspaceTo(w.root) }
        row.appendChild(b)
        // 「移除登记」：core 的 unregister 早就有（workspace/unregistered 墓碑），2026-09-17 接上来。
        // **只对真登记项给**（活动根那条是合成的，id 是 'active'）；也不许注销当前工作区（服务端 409）。
        if (w.workspaceId && w.workspaceId !== 'active' && w.active !== true) {
          var x = el('button', 'wsmdel', '移除')
          x.title = '移除这条工作区登记（目录里的会话文件不动，只是不再出现在菜单里）'
          x.setAttribute('aria-label', '移除登记：' + (w.name || w.root))
          x.onclick = function (e) {
            e.stopPropagation()
            fetch('/workspaces/unregister', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: w.workspaceId }) })
              .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
              .then(function (res) {
                if (!res.ok) note('移除失败：' + (res.j.error || '未知错误'))
                // 菜单**和侧栏列表**都要重画：只重画菜单的话，刚移除的那一组还挂在侧栏里
                // （活体实测：删完 sdd 后侧栏仍写着「另有 1 个工作区目录不在了」）。
                toggleWorkspaceMenu(); toggleWorkspaceMenu(); loadSessions()
              })
              .catch(function (err) { note('移除失败：' + err) })
          }
          row.appendChild(x)
        }
        box.appendChild(row)
      })
      var 浏览 = el('button', '', '浏览目录…')
      浏览.appendChild(el('span', 'wsm-sub', '登记新项目'))
      浏览.onclick = function () {
        box.hidden = true
        $('picker').hidden = false
        $('picker').removeAttribute('hidden')
        loadPicker($('wsgroup').title)
      }
      box.appendChild(浏览)
      box.hidden = false
      $('wsgroup').setAttribute('aria-expanded', 'true')
    }).catch(function (e) { note('读不到工作区列表：' + e) })
  }

  function switchWorkspaceTo(root) {
    fetch('/workspace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: root }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) return note('切不过去：' + (res.j.error || '未知错误'))
        location.reload()
      })
      .catch(function (e) { note('切不过去：' + e) })
  }

  /** 「目录不在了」那堆是否展开（**只存内存**：刷新回到收起——它是临时想看，不是偏好）。 */
  var 死根展开 = false
  /**
   * 会话视图（spec/web-ui.md 决策 63）：`projects` = 按工作区分组的树（缺省）/ `sessions` = 平铺一张表。
   *
   * **为什么记在这台浏览器**（localStorage，与侧栏收展/右栏宽同类）：它是**布局选择**——
   * 同一份数据换个看法，与屏幕/窗口大小相关，不是「用户的偏好」那种该跟着账号走的东西。
   * 两档都是真视图：数据同一份（`/sessions?grouped=1`），平铺只是把它拉直并按最近活动排序。
   */
  var 会话视图 = (function () {
    try { return localStorage.getItem('daluo.view') === 'sessions' ? 'sessions' : 'projects' } catch (e) { return 'projects' }
  })()
  /** 把视图选择画到界面上（载入与切换都走它——一处生效，不散落）。 */
  function applyView() {
    ;['projects', 'sessions'].forEach(function (v) {
      var b = $('viewtabs').querySelector('button[data-view="' + v + '"]')
      if (b !== null) b.setAttribute('aria-selected', v === 会话视图 ? 'true' : 'false')
    })
    // 段头（搜索/归档/添加）**两档都在**：平铺表里这三个动作同样成立（搜的就是同一批会话）。
    // 只有那行「当前项目」在平铺档里没有意义（那一档不分项目）——藏它，不藏整条段头。
    $('wslabel').textContent = 会话视图 === 'projects' ? '项目' : '会话'
    $('wsgroup').hidden = 会话视图 !== 'projects'
  }
  function setView(name) {
    if (name !== 'projects' && name !== 'sessions') return
    会话视图 = name
    try { localStorage.setItem('daluo.view', name) } catch (e) { /* 隐私模式等：记不住就算了 */ }
    applyView()
    loadSessions()
  }
  ;['projects', 'sessions'].forEach(function (v) {
    var b = $('viewtabs').querySelector('button[data-view="' + v + '"]')
    if (b !== null) b.onclick = function () { setView(v) }
  })

  /* sidebar-view-core:start —— 纯函数区段（平铺视图的行序；判据拿这段源码跑真输入）。 */
  /**
   * 平铺视图的行：跨工作区拉直，**按创建时间倒序**（`G3-23`：排序键从「最近活动」改成创建时间 ——
   * 列表不再随会话活跃上下跳动；活跃时间仍**如实显示**在行上，只是不当排序键）。
   * 没有 `createdAtMs` 的排最后（坏值不该乱插队，用 `|| 0` 兜住而不是让 `undefined` 参与比较）；
   * 并列按文件名码点序收尾（**排序必须确定性**，否则每次刷新都可能换序）。
   * 行里带上它属于哪个根，点它才能「先切根再打开」。
   */
  function flatRows(groups) {
    var out = []
    ;(groups || []).forEach(function (g) {
      ;(g.sessions || []).forEach(function (row) {
        out.push({ row: row, root: g.root, wsname: g.name || '', active: g.active === true, exists: g.exists !== false })
      })
    })
    return out.sort(function (a, b) {
      var d = (b.row.createdAtMs || 0) - (a.row.createdAtMs || 0)
      if (d !== 0) return d
      return a.row.name < b.row.name ? -1 : a.row.name > b.row.name ? 1 : 0
    })
  }
  /* sidebar-view-core:end */

  /** 平铺视图的一行（同一份数据拉直；行里多一枚**工作区名**——不分组就得说清它是哪儿的）。 */
  function renderFlat(box, groups, q) {
    var all = flatRows(groups)
    if (all.length === 0) { box.appendChild(el('div', 'sesspath', '还没有会话——在下面提问就会创建第一个')); return }
    var 命中 = q === '' ? all : all.filter(function (e) {
      return (e.row.name + ' ' + (e.row.title || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0
    })
    if (命中.length === 0) { box.appendChild(el('div', 'sesspath', '（标题里没有匹配「' + q + '」的会话）')); return }
    命中.forEach(function (e) {
      var row = e.row
      var wrap = el('div', 'sessrow' + (row.name === current && e.active ? ' active' : ''))
      var b = el('button', 'sess' + (row.name === current && e.active ? ' active' : ''))
      if (row.title) titleOf[row.name] = row.title
      b.title = row.name
      var slot = el('span', 'slot')
      var dot = statusDot(row)
      if (dot) slot.appendChild(dot)
      b.appendChild(slot)
      var label = el('span', 'stitle', row.title || row.name)
      b.appendChild(label)
      if (row.archived === true) label.appendChild(el('span', 'badge-archived', '归档'))
      b.appendChild(el('span', 'sws', e.wsname + (e.exists ? '' : '（目录不在了）')))
      if (row.lastActiveMs) b.appendChild(el('span', 'age', age(row.lastActiveMs)))
      b.onclick = function () {
        if (e.active) return subscribe(row.name)
        rememberSession(row.name, e.root)
        switchWorkspaceTo(e.root, row.name)
      }
      wrap.appendChild(b)
      wrap.className += ' wsrow-ro'
      box.appendChild(wrap)
    })
  }

  // 上次拉到的会话列表 revision（`G10-39`）：服务端拿它判断「这份响应还是不是那一份」。
  var sessionsRevision = null, sessionsRevisionArchived = null
  function loadSessions() {
    // **按工作区分组列**（spec/settings.md 决策 6）：活动根可写可点、别的根只读、
    // 点别的根的会话 = 先切根再打开（切完重载，靠会话记忆回到那一条）。
    // **三态分明**（`G8-28`）：① 正在加载（真的、且写在 fetch 之前）② 加载失败（可见 + 可重试）
    // ③ 拉完了且真没有（如实空态，见 renderFlat 的「还没有会话——在下面提问就会创建第一个」）。
    // 此前拉取之前是**空白** —— 「还在拉」与「卡住了」分不开；而失败若没有出口，加载态本身就变成假话。
    var box0 = $('sessions')
    box0.textContent = ''
    box0.appendChild(el('div', 'sesspath', '正在加载会话…'))
    // 增量拉取（`G10-39`）：带上上次拿到的响应 revision，服务端没变就直接说 unchanged。
    // 只在与上次**同一档筛选**（showArchived）时带 —— revision 里含了筛选与顺序，换档必须重取。
    var 带rev = sessionsRevision !== null && sessionsRevisionArchived === showArchived ? '&revision=' + sessionsRevision : ''
    return fetch('/sessions?grouped=1' + (showArchived ? '&archived=1' : '') + 带rev).then(function (r) { return r.json() }).then(function (j) {
      if (j.unchanged === true) return // 没变 ⇒ 不动 DOM（列表还在原地，用户看到的是同一份）
      if (typeof j.revision === 'string') { sessionsRevision = j.revision; sessionsRevisionArchived = showArchived }
      var box = $('sessions'); box.textContent = ''
      var groups = j.groups || []
      // 平铺视图（决策 63）：同一份数据拉直，不画分组头；搜索/正文命中两条路照旧走。
      if (会话视图 === 'sessions') {
        renderFlat(box, groups, ($('filter').value || '').trim())
        appendHits(box, ($('filter').value || '').trim())
        syncTopTitle()
        return
      }
      var active = null
      groups.forEach(function (g) { if (g.active === true && active === null) active = g })
      if (active === null) active = { name: $('wsgroup').title || '', root: $('wsgroup').title || '', active: true, exists: true, sessions: [] }
      var cwd = active.root || ''
      $('ws-title').textContent = (cwd.split('/').filter(Boolean).pop() || cwd)
      var q = ($('filter').value || '').trim()
      var 筛选 = function (rows) {
        if (!q) return rows
        return rows.filter(function (r) { return (r.name + ' ' + (r.title || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0 })
      }
      var 活动行 = 筛选(active.sessions || [])
      $('ws-count').textContent = q ? 活动行.length + '/' + (active.sessions || []).length : ((active.sessions || []).length ? String(active.sessions.length) : '')
      renderGroup(活动行, { name: active.name || cwd, root: cwd, active: true, exists: active.exists !== false })
      if (q && 活动行.length === 0) box.appendChild(el('div', 'sesspath', '（标题里没有匹配「' + q + '」的会话）'))
      appendHits(box, q)
      // 其余工作区：只读列出（活动根排最前，服务端已排好）。
      // **「目录不在了」的根收成一行**（2026-09-17：本机侧栏被 139 个死根铺满一屏——测试残留 +
      // 挪走的项目都会走到这里）。收拢不是删除：计数如实写出来，点一下展开，再点收起。
      // 展开态**只存内存**（刷新回到收起）——它是「临时想看」的姿势，不是偏好，别写进设置。
      var 死的 = groups.filter(function (g) { return g !== active && g.exists === false })
      var 活的 = groups.filter(function (g) { return g !== active && g.exists !== false })
      活的.forEach(function (g) {
        renderGroup(g.sessions || [], { name: g.name, root: g.root, active: false, exists: true })
      })
      if (死的.length > 0) {
        var head = el('button', 'wsdead')
        head.setAttribute('aria-expanded', 死根展开 ? 'true' : 'false')
        head.textContent = (死根展开 ? '▾ ' : '▸ ') + '另有 ' + 死的.length + ' 个工作区目录不在了'
        head.title = '这些根登记过、现在目录找不到了（挪走/删掉/测试残留）。点开会列出它们，也可以在工作区菜单里移除登记。'
        head.onclick = function () { 死根展开 = !死根展开; loadSessions() }
        box.appendChild(head)
        if (死根展开) 死的.forEach(function (g) {
          renderGroup(g.sessions || [], { name: g.name, root: g.root, active: false, exists: false })
        })
      }
      syncTopTitle()
    }).catch(function (e) {
      // 失败**必须可见**（否则「正在加载…」会永远停在那儿，成为第三种假状态）：给原因 + 给出口。
      var box = $('sessions'); box.textContent = ''
      box.appendChild(el('div', 'sesspath', '会话列表加载失败：' + e))
      var 重试 = el('button', '', '重试')
      重试.onclick = function () { loadSessions() }
      var wrap = el('div', 'sesspath'); wrap.appendChild(重试); box.appendChild(wrap)
      return undefined
    })
  }

  /** 当前打开的行菜单（同一时刻只开一个；点外面/Esc 收起）。 */
  var openMenu = null
  function closeRowMenu() {
    if (openMenu === null) return
    openMenu.node.remove()
    openMenu.row.className = openMenu.row.className.replace(' menuopen', '')
    openMenu = null
  }
  document.addEventListener('click', function () { closeRowMenu() })
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeRowMenu() })

  /**
   * 会话行操作菜单（对齐 dsh 的 Session actions）：重命名 / 归档（或取回）/ 删除。
   * **删除是不可逆的**（会话日志是唯一真相）——所以它要**两步**：先「删除」把这一项换成「确认删除」，
   * 再点才真发；两步之间点别处/按 Esc 就作废。
   */
  /**
   * 会话级动作按钮组（**两处共用**：侧栏行菜单与会话头 ⋯，spec/web-ui.md 决策 52）。
   *
   * 为什么要抽出来：dsh 这两处**都有**（行悬停菜单 = rename/fork/reveal/archive；会话头 = Finder/Open in/More），
   * 我们不照抄它的项，但必须**共用同一份动作构造**——两处各写一遍，改一处漏一处就会漂
   * （本仓同族教训：lifecycle 校验散在入口会漂、菜单与侧栏列表只重画一处会不一致）。
   * onRename 由调用方决定「在哪儿改名」：侧栏是行内输入框，会话头是标题行内输入框。
   */
  function sessionMenuButtons(meta, onRename) {
    var 改名 = el('button', '', '重命名')
    改名.onclick = function (e) { e.stopPropagation(); closeRowMenu(); onRename() }
    var 归档 = el('button', '', meta.archived === true ? '取回归档' : '归档')
    归档.onclick = function (e) {
      e.stopPropagation()
      sessionOp(meta.name, '/sessions/archive', { archived: meta.archived !== true })
    }
    var 删除 = el('button', 'danger', '删除')
    删除.onclick = function (e) {
      e.stopPropagation()
      // **不可逆的操作要两步**（第一次点击只是「武装」，再点才发）
      if (删除.getAttribute('data-armed') !== '1') {
        删除.setAttribute('data-armed', '1')
        删除.textContent = '确认删除？（不可恢复）'
        return
      }
      sessionOp(meta.name, '/sessions/delete', {})
    }
    var 分支 = el('button', '', '分支（复制成新会话）')
    分支.title = '复制这条会话到现在为止的全部内容，另开一条可以独立往下走的（源会话原样保留）'
    分支.onclick = function (e) {
      e.stopPropagation()
      closeRowMenu()
      fetch('/sessions/fork', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: meta.name }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
        .then(function (res) {
          if (!res.ok) return note('分支没建成：' + (res.j.error || '未知错误'))
          // 建成即**切过去**——分支的意义就是在新的那条上继续走；列表随后刷新把它显出来
          subscribe(res.j.session)
          loadSessions()
          note('已分支：' + res.j.session + '（源会话原样保留）')
        })
        .catch(function (e) { note('分支没建成：' + e) })
    }
    return [改名, 分支, 归档, 删除]
  }

  function openRowMenu(row, meta) {
    closeRowMenu()
    var menu = el('div', 'sessmenu')
    sessionMenuButtons(meta, function () { renameRow(row, meta) }).forEach(function (b) { menu.appendChild(b) })
    menu.onclick = function (e) { e.stopPropagation() } // 菜单内点击不触发「点外面收起」
    row.classList.add('menuopen')
    row.appendChild(menu)
    openMenu = { node: menu, row: row }
  }

  /** 行内改名（不弹原生 prompt：它挡整页、样式不可控）。 */
  function renameRow(row, meta) {
    var input = el('input', 'sessname')
    input.value = meta.title || meta.name
    input.setAttribute('aria-label', '新名字')
    var old = row.querySelector('button.sess')
    old.replaceWith(input)
    input.focus()
    input.select()
    var done = function (commit) {
      var next = input.value.trim()
      if (!commit || next === '' || next === (meta.title || meta.name)) return loadSessions()
      sessionOp(meta.name, '/sessions/rename', { title: next })
    }
    input.onkeydown = function (e) {
      if (e.key === 'Enter') { e.preventDefault(); done(true) }
      if (e.key === 'Escape') { e.preventDefault(); done(false) }
    }
    input.onblur = function () { done(false) } // 点到别处 = 放弃（改名要显式回车）
  }

  /** 一次会话操作：结果如实说，然后重列（以服务端为准，不做乐观更新）。 */
  function sessionOp(name, path, payload) {
    fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: name, ...payload }),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) }).then(function (res) {
      if (!res.ok) return note('操作失败：' + (res.j.error || '未知错误'))
      if (path === '/sessions/rename') titleOf[name] = res.j.title
      if (path === '/sessions/delete' && current === name) { current = null; $('title').textContent = ''; loadGrants() }
      loadSessions()
    }).catch(function (e) { note('操作失败：' + e) })
  }

  /**
   * 一个会话的**视图态复位**：换会话与「＋ 新会话」回空态**共用这一处**。
   *
   * **为什么必须共用**（2026-09-17 用户实测）：点「＋ 新会话」后空态上还挂着**上一场**的
   * 「回到最新 ↓」和统计行（2 轮 · 60 步 · 1.5M tok）。根因是复位逻辑散在两处、
   * 新会话那条只清了三条（stream/title/export）——**散着就一定会再漏**，所以收成一个函数。
   */
  function resetSessionView() {
    stream().textContent = ''
    // 乐观用户节点属于**上一个会话的那一次发送**（流已清空，指针也必须清——否则它指向一个已摘掉的节点，
    // 下一次 message/user 事件会去 replaceWith 一个不在 DOM 里的锚）
    pendingUser = null; pendingUserText = ''
    seen = new Set(); tools = new Map(); rawBySeq = {}; cmdRows = {}
    turnCards = []; turnThink = []; turnMsgs = []; turnStart = null; turnEnd = null
    actors = []; feedbackList = []
    todoList = []; renderTodoDock()
    isRunning = false; queueItems = []; renderQueue(); syncSend()
    dropLive()
    sysPrompt = null; sysOpen = false; renderSysPrompt() // system 开关：换会话重来（内容由事件重放填）
    accessProfile = null; accessOpen = false; $('accessmenu').hidden = true; renderAccess() // 权限档同属「这个会话」
    planModeOn = false; renderPlanChip() // 计划模式指示同理（上一场的开着/关着不能带过来）
    hideAsk(); hideRefs(); hideCmds()
    resetStats()
    ctxSnap = null
    ctxUsed = null; renderCtx() // 上下文用量属于"这个会话"：分子清零，窗口由 loadContextWindow 重取
    $('rail').hidden = true
    $('tobottom').hidden = true
  }

  function subscribe(name, jumpSeq) {
    current = name
    // 记住「刚才在看哪个会话」（**视图态**，存这台浏览器；刷新/重开回到这里——见文件末尾的恢复逻辑）。
    // **连根一起记**：文件名（s-<时间戳>.jsonl）在不同工作区里会重名，只记名字会串台
    // ——活体验收逮到过：切回 daluo 后把**同名的**那条 daluo 会话接了回来。
    rememberSession(name, $('wsgroup').title)
    loadBranchChip() // 分支芯片跟着「这个会话的根」走（换根 ⇒ 换分支）
    loadTasks() // 任务按钮跟着会话头出现（没有任务时它自己不显）
    pendingSeq = jumpSeq === undefined ? null : jumpSeq
    if (es) es.close()
    resetSessionView() // 上一会话的半成品回合/统计/队列/导航条都不能带过来（与「＋ 新会话」共用这一处）
    loadFeedback().then(repaintActions) // 已有的批阅结论要如实显示（不自己推演，问服务端）
    $('export').hidden = true; $('export').removeAttribute('href') // 换会话时先回到「没有可导出的」状态
    // 头部显示**人话名字**（/sessions 的派生标题），文件名退到 tooltip——它仍是 --resume 要用的东西
    $('title').textContent = titleOf[name] || name
    $('title').title = name
    // M2-13：逐字节真相。**选中会话前不带 href、也不显示**——空壳/死链是 spec 明令不做的形态
    var exp = $('export')
    exp.href = '/sessions/export?session=' + encodeURIComponent(name)
    exp.hidden = false
    $('sesshead').hidden = false // 会话顶栏随"选中了一个会话"出现（标题/页签/导出都是这个会话的）
    $('conv').removeAttribute('data-hero') // 离开空态：composer 回到底部正常档
    syncTabs()
    syncPlaceholder() // 提示语改成"接着说"（别让人以为这条会另开会话）
    loadSessions()
    loadModels() // 换会话 ⇒ 当前模型可能不同（每个会话各记各的）
    loadContextWindow() // 窗口随提供方走：换会话重取（取不到就不画那枚芯片）
    es = new EventSource('/events?session=' + encodeURIComponent(name))  // 断线自动带 Last-Event-ID 重连
    // **连上就一次拉回**（首连与重连同一条路）：`Last-Event-ID` 只补事件，「此刻的队列/运行态」另有入口，见 spec/b3-server.md。
    es.onopen = function () {
      if (current !== name) return
      loadQueue()
      探运行态(name)
    }
    es.onmessage = function (m) {
      var ev
      try { ev = JSON.parse(m.data) } catch (e) { return }
      if (seen.has(ev.seq)) return
      seen.add(ev.seq)
      rawBySeq[ev.seq] = ev
      render(ev)
      // 模型可能动了文件（改/写/删都是 tool）：预览开着的文件探一眼磁盘版本（决策 7 变更条）
      if (ev.type === 'tool-call' || ev.type === 'tool/result') {
        scheduleVersionProbe()
        // 后台任务按钮：起活/收活都跟这一拍（否则要等用户点一下浮层才知道有任务——活体抓到过：
        // 服务端已经有 task-1 在跑，页面上那枚按钮还是「任务 0」且藏着）
        scheduleTaskRefresh()
      }
    }
    es.addEventListener('note', function (m) { note(m.data) })
    // 工作区变更订阅跟着会话走（隔离键就是会话名）：换会话 ⇒ 换一条订阅（旧的在 openWatch 里关掉）
    openWatch(name)
    // 队列与运行态的拉取点只有上面 `es.onopen` 一处（首连/重连同一个入口，别在两条路上各写一份）
    loadGrants() // 会话授予是**每会话一份**：换会话就换一份账（没在跑时服务端回空表，整块自动收起）
  }

  /**
   * 探这个会话**此刻在不在跑**（探到在跑才订 /live）。**只负责「发现有在跑」**：它可能比「即将开跑」
   * 那一拍更早发、更晚回，拿它的 false 去否决刚立起来的运行态会把发送键打回「发送」（连抓两次的坑）。
   */
  function 探运行态(name) {
    fetch('/running?session=' + encodeURIComponent(name)).then(function (r) { return r.json() }).then(function (j) {
      if (current !== name) return
      if (j.running === true) { setRunning(true); openLive(name) }
    }).catch(function () { /* 问不到就不订 */ })
  }

  /**
   * 审批条：**先确认这个会话此刻在跑**（问 /running），不在跑就只说明、不给按钮——
   * 重放历史会话时，历史里的 ask/requested 早已失效，弹一条注定 409 的审批条是误导。
   * （本注释在 template literal 里：**不能出现反引号**——它会提前闭合模板。这条踩过一次。）
   */
  function showAsk(id, question, options, input, riskLevel, origin) {
    loadSessions() // 侧栏那格"等你拍板"要及时亮（状态是从日志判的，重列即拿到）
    var session = current
    askOptions = Array.isArray(options) && options.length > 0 ? options : null
    askInput = input === undefined ? null : input
    // 来源（spec/permission-provenance.md 决策 4）：子代理 / 工作流节点 / 团队成员发起的确认——
    // 提示里就写着**这次是谁在问**（否则只看到工具名，分不清主代理还是它派的活）。
    // 主代理自己的询问**没有**来源 ⇒ 无徽章（不猜，与风险档同一口径）。
    var 来源名 = { subagent: '子代理', 'workflow-node': '工作流节点', teammate: '团队成员' }
    var 来源徽章 = $('ask-origin')
    if (origin && 来源名[origin.kind] && origin.agentId) {
      var 谁 = 来源名[origin.kind] + ' ' + origin.agentId
      来源徽章.textContent = origin.description ? 谁 + '：' + origin.description : 谁
      来源徽章.setAttribute('data-origin', origin.kind)
      来源徽章.removeAttribute('hidden')
    } else {
      来源徽章.textContent = ''
      来源徽章.removeAttribute('data-origin')
      来源徽章.setAttribute('hidden', '')
    }
    // 风险分层（spec/permission-response.md 演进 S-03）：请求方声明的档——高危确认**长得不一样**，
    // 不靠用户从文案里读出来。事件没带档（旧事件 / 请求方没声明）⇒ 无徽章、不着色（不猜）。
    var 档名 = { low: '低', medium: '中', high: '高', critical: '严重' }
    var 徽章 = $('ask-risk')
    if (riskLevel && 档名[riskLevel]) {
      $('ask').setAttribute('data-risk', riskLevel)
      徽章.textContent = '风险·' + 档名[riskLevel]
      徽章.removeAttribute('hidden')
    } else {
      $('ask').setAttribute('data-risk', '')
      徽章.setAttribute('hidden', '')
    }
    $('ask-q').textContent = '需要你拍板：' + question
    $('ask').className = 'on'
    $('ask').setAttribute('data-opts', askOptions ? '1' : '')
    renderAskOptions()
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

  /**
   * 按**请求方给的选项**渲染按钮（spec/permission-response.md 决策 1）：每枚按钮只带 optionId 与
   * 它的人话名字——语义（允许一次 / 本会话总是允许 / 改后批准 / 拒绝）由服务端解析，页面不解释它。
   * 事件没带选项时（旧会话的事件）容器为空，回落到那两枚固定的允许/拒绝按钮。
   * （本注释在页面资源文件里：不写反引号。）
   */
  function renderAskOptions() {
    var box = $('ask-opts')
    while (box.firstChild) box.removeChild(box.firstChild)
    if (!askOptions) return
    for (var i = 0; i < askOptions.length; i += 1) {
      var o = askOptions[i]
      var b = document.createElement('button')
      b.textContent = o.label || o.optionId
      if (o.description) b.title = o.description
      b.setAttribute('data-option', o.optionId)
      b.onclick = (function (optionId) { return function () { answerOption(optionId) } })(o.optionId)
      box.appendChild(b)
    }
  }

  /**
   * 一枚选项被点了。**「改后批准」不是一次应答**（它还要一个改写后的输入）⇒ 切到输入态、
   * 不收起这条 bar；其余选项都是一次应答。
   */
  function answerOption(optionId) {
    if (optionId === 'modify') {
      var 原命令 = askInput && typeof askInput === 'object' ? askInput.command : null
      $('ask').setAttribute('data-mode', 'modify')
      $('ask-q').textContent = '改后批准：改完再提交（会重新过一遍权限判定）'
      var box = $('ask-text')
      box.value = typeof 原命令 === 'string' ? 原命令 : ''
      box.placeholder = '改写后的命令（Enter 提交）'
      box.removeAttribute('hidden')
      $('ask-send').removeAttribute('hidden')
      $('ask-send').disabled = (box.value || '').trim() === ''
      try { box.focus() } catch (e) { void e }
      return
    }
    answerDecision({ optionId: optionId })
  }
  function hideAsk() {
    askId = null
    askOptions = null
    askInput = null
    $('ask').className = ''
    $('ask').setAttribute('data-mode', '')
    $('ask').setAttribute('data-opts', '')
    $('ask').setAttribute('data-risk', '')
    $('ask-risk').setAttribute('hidden', '')
    // 来源同款复位（下一条确认不带上一条的来源）
    $('ask-origin').setAttribute('hidden', '')
    $('ask-origin').textContent = ''
    $('ask-origin').removeAttribute('data-origin')
    var box = $('ask-opts')
    while (box.firstChild) box.removeChild(box.firstChild)
    // 输入态（提问 / 改后批准）用完复原：否则下一次确认会带着上一条的输入框
    $('ask-text').setAttribute('hidden', '')
    $('ask-send').setAttribute('hidden', '')
    loadSessions()
  }
  /**
   * **提问模式**（模型的提问工具，kind='question'）：与审批共用那条 bar，只是多一个文本输入。
   * （这段注释在 UI_JS 模板字面量里：**不写反引号**，会提前闭合模板；也**不写工具的字面名**
   * ——工具名单一来源是 names.ts，那条结构门会把注释里写死的也算违规。）
   * 与审批的三点不同，都有理由：
   * ①输入是**自由文本**（协议就是 answer: string），不是 allow/deny；
   * ②**不做"历史失效"那段 stale 覆盖**（审批那段的理由是被中断的审批必须看得见地失效）——问题不同：
   *   它是模型的话，过期了照样该看得到，只是不能再答（提交按钮禁用即可）；
   * ③提交**要求非空**（空字符串等于没回答，模型只会再问一次）。
   */
  function showAskQuestion(id, question) {
    askId = id
    $('ask').setAttribute('data-mode', 'question')
    $('ask-q').textContent = question || '（模型提问）'
    $('ask-text').value = ''
    $('ask-send').disabled = true
    $('ask').className = 'on'
    loadSessions()
    // 焦点给输入框：提问的下一步就是打字，不该再让人点一下
    try { $('ask-text').focus() } catch (e) { void e }
  }
  /**
   * 结构化应答的唯一出口（`spec/permission-response.md` 决策 1/2）：页面**不解释**选项语义，
   * 只把服务端认得的那几个字段原样送回去——`optionId` 来自**请求方给的选项表**，
   * `modifiedInput` 只在「改后批准」时带（且必须是**一整份**改写后的输入，不是补丁）。
   * 老的固定按钮（允许/拒绝）走 `{allow}`：那是没有选项表时的兜底，服务端也认得它
   * （且那条路上**不猜会话语义**——见 core 的 resolvePermissionAnswer）。
   */
  function answerDecision(decision) {
    if (!askId || !current) return
    var id = askId
    var 载荷 = { session: current, id: id }
    if (decision && decision.optionId) 载荷.optionId = decision.optionId
    if (decision && decision.modifiedInput !== undefined) 载荷.modifiedInput = decision.modifiedInput
    if (decision && typeof decision.allow === 'boolean') 载荷.allow = decision.allow
    hideAsk()
    fetch('/answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(载荷) })
      .then(function (r) { if (!r.ok) return r.json().then(function (j) { note('应答未被接受：' + (j.error || r.status)) }) })
      .catch(function (e) { note('应答失败：' + e) })
  }
  /** 固定那两枚（无选项表时的兜底）：语义就是 allow 布尔。 */
  function answer(allow) { answerDecision({ allow: allow }) }
  /**
   * 本会话已授予的「总是允许」的**呈现**（决策 3）：可枚举 + 可撤销是这一档能被放心用的前提。
   * 账本是**进程内**的 ⇒ 会话没在跑就整块收起来，绝不画一个空壳（与 `/grants` 返回空表一致）。
   */
  function loadGrants() {
    var session = current
    if (!session) return renderGrants(null)
    fetch('/grants?session=' + encodeURIComponent(session)).then(function (r) { return r.ok ? r.json() : null }).then(function (j) {
      if (current !== session) return  // 期间换了会话：这一份已经不属于当前画面
      renderGrants(j && Array.isArray(j.grants) ? j.grants : null)
    }).catch(function () { if (current === session) renderGrants(null) })
  }
  function renderGrants(rows) {
    var box = $('ask-grants')
    while (box.firstChild) box.removeChild(box.firstChild)
    // **只画「此刻仍放行」的那些**：/grants 是账本视图（撤销过的也会带着 `allowed:false` 报出来，
    // 那是「我撤过它」的审计事实），而这一块写的是「本会话**已允许**」——撤掉的就不该还挂在这儿。
    var 在用 = (rows || []).filter(function (r) { return r.allowed === true })
    if (在用.length === 0) { box.setAttribute('hidden', ''); return }
    box.appendChild(el('span', 'ghead', '本会话已允许'))
    for (var i = 0; i < 在用.length; i += 1) {
      var row = 在用[i]
      var chip = el('span', 'gchip')
      chip.appendChild(el('span', 'gname', row.description || row.toolName))
      var b = el('button', 'grevoke', '撤销')
      b.setAttribute('data-tool', row.toolName)
      b.title = '撤销后，这个工具在本会话里会重新逐一询问'
      b.onclick = (function (toolName) { return function () { revokeGrant(toolName) } })(row.toolName)
      chip.appendChild(b)
      box.appendChild(chip)
    }
    box.removeAttribute('hidden')
  }
  function revokeGrant(toolName) {
    var session = current
    if (!session) return
    fetch('/grants/revoke', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: session, toolName: toolName }) })
      .then(function (r) { if (!r.ok) return r.json().then(function (j) { note('撤销未被接受：' + (j.error || r.status)) }) })
      .then(function () { if (current === session) loadGrants() })
      .catch(function (e) { note('撤销失败：' + e) })
  }
  /**
   * 那条输入框的提交。**两个模式共用它**（同一条 bar、同一个输入框）：
   * ①`question`：{ session, id, answer }（协议在 /answer 早就支持，见 AnswerRequest 的 answer?）；
   * ②`modify`（改后批准）：{ session, id, optionId:'modify', modifiedInput }——改的是**工具输入**。
   *
   * 「改写后的输入」是**一整份**（core 的 `resolvePermissionAnswer` 就是这么收的），不是补丁 ⇒
   * 拿原输入**逐字段复制**、只换掉 `command` 那一项。这样 `timeoutMs`/`cwd` 这些模型填过的
   * 选项会被保留（改后批准的语义是"改这条命令"，不是"把输入清成只剩命令"）。
   */
  function answerText() {
    if (!askId || !current) return
    var text = ($('ask-text').value || '').trim()
    if (text === '') return  // 空答案等于没答（按钮也该是禁用的，这里是第二道）
    if ($('ask').getAttribute('data-mode') === 'modify') {
      var 原 = askInput && typeof askInput === 'object' ? askInput : {}
      var 改写 = {}
      for (var k in 原) if (Object.prototype.hasOwnProperty.call(原, k)) 改写[k] = 原[k]
      改写.command = text
      // 顺序要紧：answerDecision 会 hideAsk()，而 hideAsk 会把 askInput 清掉
      return answerDecision({ optionId: 'modify', modifiedInput: 改写 })
    }
    var id = askId
    hideAsk()
    fetch('/answer', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: current, id: id, answer: text }) })
      .then(function (r) { if (!r.ok) return r.json().then(function (j) { note('应答未被接受：' + (j.error || r.status)) }) })
      .catch(function (e) { note('应答失败：' + e) })
  }

  /**
   * 建那条**临时**流式气泡（含「正在生成 + 时钟」状态行）。首次出现内容时建，也**在按下发送那一刻**
   * 就建——按下到第一帧之间那段空档总得有个「在跑」的线索，而线索必须是**会消失的**那一种
   * （早先这里往会话流里塞过一行 note「已发送，等待第一帧…」：它不会消失、显示完还赖在那儿，
   * 用户当场问「为啥要展示这个」）。回合结束随临时气泡一起消失（done 帧 / 兜底定时器）。
   */
  function ensureLiveBubble() {
    if (liveBubble !== null) return
    liveBubble = el('div', 'msg assistant streaming')
    // 流式状态行（dsh ChatView 的 turnStatus + turnStatusClock）：一条会流的渐变文字 + 表格数字时钟。
    liveStartedAt = Date.now()
    var line = el('div', 'statusline', '正在生成')
    var clock = el('span', 'statusclock', '0s')
    line.appendChild(clock)
    liveClockTimer = setInterval(function () {
      var sec = Math.round((Date.now() - liveStartedAt) / 1000)
      clock.textContent = sec < 60 ? sec + 's' : Math.floor(sec / 60) + 'm' + (sec % 60) + 's'
    }, 1000)
    liveBubble.appendChild(line)
    add(liveBubble)
  }

  /**
   * 流式增量（spec/streaming.md 演进节）：走**临时通道** /live（进程内广播、可丢），
   * 与日志通道 /events 分家——增量是过程态、不进日志（用户拍板过的既决）。
   * 三条：①进行中是**纯文本**；②最终消息到达时**替换**（增量是它的前缀，叠加会重复）；
   * ③ done 帧收尾（并留一个兜底定时器：最终消息因故没来时也不让半截气泡赖着）。
   */
  function openLive(name) {
    closeLive()
    closePicker() // 同上：跑起来了就把模态收掉，别压着正文
    liveEs = new EventSource('/live?session=' + encodeURIComponent(name))
    liveEs.onmessage = function (m) {
      var frame
      try { frame = JSON.parse(m.data) } catch (e) { return }
      if (current !== name) return
      // 命令过程帧（`G2-44`）：边跑边推的输出与「停止这条」——落在**那张工具卡**上，不进对话流
      if (frame.命令 !== undefined) { 命令帧落到卡(frame.命令); return }
      // 思维链（spec/llm-transport.md 决策 Q1：**只在这条临时通道上**，不落日志）——单独一块，标出来是「在想」。
      if (typeof frame.reasoning === 'string') {
        ensureLiveBubble()
        if (liveThink === null) {
          liveThink = el('div', 'think streaming-think')
          var th = el('button', 'think-head')
          th.appendChild(el('span', 'think-title', '思考中…'))
          liveThinkSummary = el('span', 'think-summary', '')
          th.appendChild(liveThinkSummary)
          th.appendChild(el('span', 'chevron', '›'))
          th.onclick = function () { liveThinkBody.hidden = !liveThinkBody.hidden }
          liveThink.appendChild(th)
          liveThinkBody = el('div', 'think-body')
          liveThinkBody.hidden = true // 默认折叠（dsh 的 .root:not([data-expanded])）
          liveThink.appendChild(liveThinkBody)
          liveBubble.appendChild(liveThink)
        }
        liveThinkBody.textContent += frame.reasoning
        // 折叠态那行摘要**跟着尾部**（dsh 的 .summary[data-follow-end]：流式时让人看到刚想到哪）
        if (liveThinkSummary !== null) liveThinkSummary.textContent = shortTail(frame.reasoning)
        if (atBottom()) scroll()
        return
      }
      if (typeof frame.delta === 'string') {
        ensureLiveBubble()
        if (liveBody === null) {
          liveBody = el('div', 'md')
          liveBubble.appendChild(liveBody)
        }
        liveBody.textContent += frame.delta
        if (liveThink !== null) {
          var t = liveThink.querySelector('.think-title')
          if (t) t.textContent = '思考了一会儿'
          liveThink.classList.remove('streaming-think') // 结束就不扫光了（dsh 只在 data-state=running 时扫）
        }
        if (atBottom()) scroll()
        return
      }
      if (frame.done === true) {
        closeLive()
        setRunning(false) // 这一轮跑完：发送键从「排队」变回「发送」
        if (frame.dropped > 0) note('流式有丢帧（' + frame.dropped + '）——最终文本以消息为准')
        // 兜底：4 秒内最终消息没来（比如那轮失败了）也别让半截气泡赖着
        liveTimer = setTimeout(function () { liveTimer = null; dropLive() }, 4000)
      }
    }
    liveEs.onerror = function () { /* 增量可丢：断了就断，最终消息仍会经 /events 到达 */ }
  }

  function closeLive() {
    if (liveEs !== null) { liveEs.close(); liveEs = null }
  }

  /**
   * 命令过程帧 → 那张工具卡（`G2-44`，spec/command-stream.md 呈现侧）。
   *
   * 三条纪律：①**不展开也看得见**（实时区挂在卡上，不在折叠体里）；②实时区**只留尾巴**
   * （`yes` 那种命令能把 DOM 撑爆，而吐东西的速度不是客户端能选的 —— 判据在 `命令尾部`）；
   * ③收场**说清是谁停的**（用户停 ≠ 超时 ≠ 转后台；`命令收场文案` 是纯函数、有判据）。
   * 卡片还没画出来时（重放中/事件顺序）先把文本攒着，卡片一建就贴上去 —— 静默丢一段进展
   * 比晚半秒画出来坏得多。
   */
  var 命令卡文本 = {}
  function 命令帧落到卡(帧) {
    if (帧 === null || typeof 帧 !== 'object' || typeof 帧.toolCallId !== 'string') return
    var card = tools.get(帧.toolCallId)
    if (帧.kind === '命令起') {
      命令卡文本[帧.toolCallId] = String(帧.已有 || '')
      if (card === undefined) return
      card.live.hidden = false
      card.live.textContent = card.live.textContent + 命令卡文本[帧.toolCallId]
      card.stop.hidden = false
      return
    }
    if (帧.kind === '命令输出') {
      命令卡文本[帧.toolCallId] = 命令尾部(命令卡文本[帧.toolCallId], 帧.文本, 4000)
      if (card !== undefined) card.live.textContent = 命令卡文本[帧.toolCallId]
      return
    }
    // 命令止：撤停止键、把收场那一行接在尾巴后面
    delete 命令卡文本[帧.toolCallId]
    if (card === undefined) return
    card.stop.hidden = true
    card.live.textContent = 命令尾部(card.live.textContent, '\n· ' + 命令收场文案(帧), 4000)
  }
  /** 停**这一条**（不是停整轮）：端点说停不掉就如实说，按钮复位让人能再试。 */
  function 单独停这条(toolCallId, btn) {
    btn.disabled = true
    fetch('/command/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolCallId: toolCallId, session: current }),
    }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (res.status === 200) return
      note('停不掉这条命令：' + String(res.j.error || res.status))
      btn.disabled = false
    }).catch(function (e) { note('停不掉这条命令：' + e); btn.disabled = false })
  }

  /**
   * 工作区变更订阅（spec/file-watch.md 呈现侧；`G2-40`）：走 /watch（与 /events /live 同族的 SSE），
   * 把「磁盘变了」推成页面增量。**为什么必须另开一条**：/events 的真相是会话日志，只有在**模型动了
   * 文件**时才有事件（tool-call）；用户在编辑器里存盘、后台进程写产物、`git checkout` 换分支它一概
   * 不知道（此前只有「事件来了探一眼」这条桥）。三条纪律：①**可丢**（断了就断，服务端给 `gap` 帧
   * ⇒ 整块重取）；②只动**受影响的**视图（判断在纯函数 变更命中 里，判据跑的就是它）；③`ready` 帧的
   * 监听模式不画，但 `truncated`（逐目录模式撞上限 ⇒ 有些子树收不到）要如实说一声。
   */
  var watchEs = null, gitWatchTimer = null, gitWatch待办 = []
  function openWatch(name) {
    if (watchEs !== null) { watchEs.close(); watchEs = null }
    watchEs = new EventSource('/watch?session=' + encodeURIComponent(name))
    watchEs.onmessage = function (m) {
      var frame
      try { frame = JSON.parse(m.data) } catch (e) { return }
      if (current !== name) return
      if (frame.kind === 'ready') {
        if (frame.truncated === true) note('变更订阅只看了 ' + frame.dirs + ' 层目录——有些子树的改动收不到（重开页面可再试）')
        return
      }
      if (frame.kind === 'gap') { 变更整块重取(); return }
      if (frame.kind === 'change') 变更落到视图(frame.event)
    }
    watchEs.onerror = function () { /* 断了就断：重连由浏览器负责；接不上最多回到「等下一次会话事件」的老样子 */ }
  }
  /** 一条变更落到各个已开的页上（**只判、不猜**：判断都在纯函数里）。 */
  function 变更落到视图(ev) {
    Object.keys(dockPages).forEach(function (id) {
      var made = dockPages[id]
      if (made === undefined || made.tab === undefined) return
      var 预览 = made.tab.kind === 'preview' ? made.path : ''
      var 命中 = 变更命中(ev, { 预览路径: 预览, 目录: made.tab.kind === 'files' ? 展开目录们(made) : [] })
      if (made.tab.kind === 'preview') {
        if (命中.预览 === 'gone') showChanged(made, 'gone')
        else if (命中.预览 === 'change') scheduleVersionProbe() // 让既有的 /file-version 探针去判「变了没有」
        return
      }
      if (made.tab.kind === 'files' && 命中.目录.length > 0) refreshDirs(made, 命中.目录)
      if (made.tab.kind === 'git') scheduleGitReload(made)
    })
  }
  /** `gap` 帧（起点滑出保留窗口 / 跨订阅的旧游标）：**整块重取**，不许当成「只差这几条」。 */
  function 变更整块重取() {
    Object.keys(dockPages).forEach(function (id) {
      var made = dockPages[id]
      if (made === undefined || made.tab === undefined) return
      if (made.tab.kind === 'files') refreshDirs(made, [''])
      if (made.tab.kind === 'preview' && made.path !== '') scheduleVersionProbe()
      if (made.tab.kind === 'git') scheduleGitReload(made)
    })
  }
  /** 变更页重取：去抖 600ms（一次保存能带出好几条变更，重取一次就够）。 */
  function scheduleGitReload(made) {
    if (gitWatch待办.indexOf(made) < 0) gitWatch待办.push(made)
    if (gitWatchTimer !== null) return
    gitWatchTimer = setTimeout(function () {
      gitWatchTimer = null
      var 批 = gitWatch待办
      gitWatch待办 = []
      批.forEach(function (m) { if (dockPages[m.tab.id] === m) m.reload() })
    }, 600)
  }

  /** 收掉「进行中」气泡（最终消息到达时调；它已经把文本渲染好了）。 */
  function dropLive() {
    if (liveTimer !== null) { clearTimeout(liveTimer); liveTimer = null }
    stopClock()
    if (liveBubble !== null) { liveBubble.remove(); liveBubble = null; liveBody = null; liveThink = null; liveThinkBody = null }
  }

  /* present-core:start —— 纯函数区段（工具卡的一行标题从哪来；判据拿这段源码跑真输入）。 */
  /**
   * 工具卡的一行标题：**工具有话说就听工具的**（present.title，工具自己知道它在干什么），
   * 没给才退回「从参数猜」（toolSummary）。对齐 dsh：它的工具各自带 card/title，呈现层只管画。
   */
  function cardTitle(present, input) {
    if (present && typeof present.title === 'string' && present.title !== '') return present.title
    return toolSummary(input)
  }
  /** 工具卡上的小标签（kind）：没有就不显示——不拿工具名冒充「类型」。 */
  function cardKind(present) {
    return present && typeof present.kind === 'string' && present.kind !== '' ? present.kind : ''
  }
  /* present-core:end */

  /* copy-core:start —— 纯函数区段（时间戳格式化 + 一条消息可复制的正文；判据拿这段源码跑真输入）。 */
  /**
   * 消息头的时间戳：今天只给 HH:MM，今年给 M/D HH:MM，跨年才带年份——**当天的时间戳不该被年份噪音淹没**。
   * now 由调用方传入（纯函数里不读 Date，判据才能喂固定值；否则判据会随运行时刻漂）。
   */
  function stampOf(iso, now) {
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    var two = function (n) { return (n < 10 ? '0' : '') + n }
    var hm = two(d.getHours()) + ':' + two(d.getMinutes())
    var sameYear = d.getFullYear() === now.getFullYear()
    var sameDay = sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
    if (sameDay) return hm
    if (sameYear) return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate()
  }
  /**
   * 一条消息**能复制的东西**：只有正文文本。工具调用的参数与输出是**过程内容**，各自有卡片，不混进正文。
   * assistant 的多段文本按空行拼（与它在页面上被渲染成多块一致）。
   */
  function messageText(ev) {
    if (ev.type === 'message/user') return String(ev.content === undefined || ev.content === null ? '' : ev.content)
    var parts = []
    var src = ev.content || []
    for (var i = 0; i < src.length; i += 1) {
      var p = src[i]
      if (p.type === 'text' && p.text && p.text.trim() !== '') parts.push(p.text)
    }
    return parts.join(String.fromCharCode(10) + String.fromCharCode(10))
  }
  /* copy-core:end */

  /** 复制到剪贴板：优先 Clipboard API（loopback 是安全上下文），被拒则退回选区法；**失败要说出来**（不静默）。 */
  function copyText(text, btn) {
    /**
     * 一闪而过的文字反馈：**藏在图标钮里的那格文字位**，切过去再切回来。
     * **不许动 textContent**——图标钮的内容是 SVG，textContent = 已复制 会把它冲掉，
     * 而"还原"拿到的是空串 ⇒ 图标消失（用户实测的现象）。图标留在原位，只是临时 hidden。
     */
    var say = function (label) {
      var tag = btn.querySelector('.actsay')
      if (tag === null) { btn.textContent = label; return } // 老形态（纯文字钮）：照旧
      tag.textContent = label
      tag.hidden = false
      // **图标的显隐走 CSS 类，不碰 svg.hidden**：hidden 是 HTMLElement 的 IDL 属性，
      // SVGElement 上没有 ⇒ svg.hidden = true 只是挂了个无害的 JS 属性，**图标照样画**
      //（活体实测：反馈态里图标与「已复制」并排显示）。.act.saying svg{display:none} 才是真的收起来。
      btn.classList.add('saying')
      setTimeout(function () {
        tag.hidden = true
        tag.textContent = ''
        btn.classList.remove('saying')
      }, 1200)
    }
    var legacy = function () {
      var ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.left = '-9999px'
      document.body.appendChild(ta)
      ta.select()
      var ok = false
      try { ok = document.execCommand('copy') } catch (err) { ok = false }
      ta.remove()
      return ok
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { say('已复制') }, function () { say(legacy() ? '已复制' : '复制失败') })
      return
    }
    say(legacy() ? '已复制' : '复制失败')
  }

  /**
   * 历史里的思维链块（默认收起）：与流式那块同款外观，只是数据来自日志（所以刷新后还在）。
   * 收起的理由同工具卡：它是**过程**，不该盖过正文；想看点一下。
   */
  function thinkBlock(text) {
    var node = el('div', 'think')
    var head = el('button', 'think-head')
    head.appendChild(el('span', 'think-title', '思考了一会儿'))
    // 折叠态的一行摘要：**取尾部**（dsh 的 .summary[data-follow-end] 同义）——想看到的是"最后想到哪"
    head.appendChild(el('span', 'think-summary', shortTail(text)))
    var chev = el('span', 'chevron', '›')
    head.appendChild(chev)
    var body = el('div', 'think-body')
    body.textContent = text
    body.hidden = true
    head.onclick = function () {
      body.hidden = !body.hidden
      chev.textContent = body.hidden ? '›' : '⌄'
    }
    node.appendChild(head)
    node.appendChild(body)
    return { node: node, body: body }
  }

  /* ui-icons:start —— 图标表（逐字取自 dsh 'ui-primitives/src/icons/index.tsx'，2026-09-17）。 */
  /**
   * 动作行的图标字形（16 盒；线条类 'stroke-width:1.25'、填充类 fill=currentColor）。
   * 与文件类型图标同一个造法（createElementNS + 静态表），一次渲染一个实例。
   */
  var UI_ICONS = {
    copy: [{ d: 'M6.14929 4.02032C7.11197 4.02032 7.87983 4.02016 8.49597 4.07598C9.12128 4.13269 9.65792 4.25188 10.1415 4.53106C10.7202 4.8653 11.2008 5.3459 11.535 5.92462C11.8142 6.40818 11.9334 6.94481 11.9901 7.57012C12.0459 8.18625 12.0458 8.95419 12.0458 9.9168C12.0458 10.8795 12.0459 11.6473 11.9901 12.2635C11.9334 12.8888 11.8142 13.4254 11.535 13.909C11.2008 14.4877 10.7202 14.9683 10.1415 15.3025C9.65792 15.5817 9.12128 15.7009 8.49597 15.7576C7.87984 15.8134 7.11196 15.8133 6.14929 15.8133C5.18667 15.8133 4.41874 15.8134 3.80261 15.7576C3.1773 15.7009 2.64067 15.5817 2.1571 15.3025C1.5784 14.9683 1.09778 14.4877 0.76355 13.909C0.484366 13.4254 0.365184 12.8888 0.308472 12.2635C0.252649 11.6473 0.252808 10.8795 0.252808 9.9168C0.252808 8.95418 0.252664 8.18625 0.308472 7.57012C0.365184 6.94481 0.484366 6.40818 0.76355 5.92462C1.09777 5.34589 1.57839 4.86529 2.1571 4.53106C2.64067 4.25188 3.1773 4.13269 3.80261 4.07598C4.41874 4.02017 5.18666 4.02032 6.14929 4.02032ZM9.80164 0.367975C10.7638 0.367975 11.5314 0.36788 12.1473 0.423639C12.7726 0.480307 13.3093 0.598759 13.7928 0.877741C14.3717 1.21192 14.8521 1.69355 15.1864 2.27227C15.4655 2.75574 15.5857 3.29164 15.6425 3.9168C15.6983 4.53301 15.6971 5.3016 15.6971 6.26446V7.82989C15.6971 8.29264 15.6989 8.58993 15.6649 8.84844C15.4668 10.3525 14.401 11.5738 12.9833 11.9988V10.5467C13.6973 10.1903 14.2105 9.49662 14.3192 8.67169C14.3387 8.52347 14.3407 8.3358 14.3407 7.82989V6.26446C14.3407 5.27706 14.3398 4.58149 14.2909 4.04083C14.2428 3.50968 14.1526 3.19372 14.0126 2.95098C13.7974 2.57849 13.4876 2.26869 13.1151 2.05352C12.8724 1.91347 12.5564 1.82237 12.0253 1.77423C11.4847 1.72528 10.7888 1.7254 9.80164 1.7254H7.71472C6.7562 1.72558 5.92665 2.27697 5.52332 3.07891H4.07019C4.54221 1.51132 5.9932 0.368186 7.71472 0.367975H9.80164Z', rule: 'evenodd' }],
    check: [{ d: 'M15.0498 3.92579L8.49512 12.3818C8.25774 12.6881 8.04517 12.9645 7.84668 13.1689C7.63957 13.3823 7.38732 13.5841 7.04492 13.6719C6.86373 13.7183 6.6757 13.7346 6.48926 13.7197C6.13666 13.6915 5.8528 13.5355 5.6123 13.3604C5.38201 13.1926 5.12573 12.9567 4.83984 12.6953L1.03125 9.21289L1.96875 8.1875L5.77734 11.6699C6.08684 11.9529 6.27773 12.1249 6.43066 12.2363C6.50183 12.2882 6.54699 12.3135 6.57324 12.3252C6.58525 12.3305 6.59269 12.3322 6.5957 12.333C6.59802 12.3336 6.59961 12.334 6.59961 12.334C6.63317 12.3367 6.66758 12.3335 6.7002 12.3252C6.7002 12.3252 6.70211 12.3251 6.7041 12.3242C6.70698 12.3229 6.71348 12.319 6.72461 12.3115C6.74849 12.2956 6.78843 12.2642 6.84961 12.2012C6.98138 12.0654 7.13957 11.8628 7.39648 11.5313L13.9502 3.07422L15.0498 3.92579Z' }],
    branch: [{ d: 'M13.0762 1.37207C14.0846 1.37228 14.9021 2.19077 14.9023 3.19922C14.9022 4.20772 14.0847 5.02518 13.0762 5.02539C12.2967 5.02539 11.6325 4.53691 11.3701 3.84961H4.35547C4.79397 4.26458 5.15861 4.7644 5.41699 5.33496L7.10645 9.06738C7.88526 10.7875 9.55104 11.9228 11.4189 12.0371C11.7085 11.4109 12.3411 10.9756 13.0762 10.9756C14.0843 10.9759 14.9023 11.7936 14.9023 12.8018C14.9023 13.81 14.0843 14.6277 13.0762 14.6279C12.2534 14.6279 11.5574 14.0832 11.3291 13.335C8.9868 13.1879 6.89981 11.7612 5.92285 9.60352L4.23242 5.87109C3.67503 4.64033 2.44878 3.84961 1.09766 3.84961V2.54883C1.10665 2.54883 1.11601 2.54975 1.125 2.5498L11.3701 2.54883C11.6326 1.86151 12.2969 1.37207 13.0762 1.37207ZM13.0762 12.2764C12.7858 12.2764 12.5508 12.5114 12.5508 12.8018C12.5508 13.0921 12.7858 13.3281 13.0762 13.3281C13.3664 13.3279 13.6025 13.092 13.6025 12.8018C13.6025 12.5115 13.3664 12.2766 13.0762 12.2764ZM13.0762 2.67285C12.7855 2.67285 12.55 2.90861 12.5498 3.19922C12.5499 3.48987 12.7855 3.72559 13.0762 3.72559C13.3667 3.72538 13.6024 3.48975 13.6025 3.19922C13.6023 2.90874 13.3666 2.67306 13.0762 2.67285Z', rule: 'evenodd' }],
    database: [
      { t: 'ellipse', cx: 8, cy: 3.6, rx: 5.75, ry: 2.4 },
      { d: 'M2.25 3.6V12.3A5.75 2.4 0 0 0 13.75 12.3V3.6' },
      { d: 'M2.25 7.95A5.75 2.4 0 0 0 13.75 7.95' }
    ],
    clock: [
      { t: 'circle', cx: 8, cy: 8, r: 6.375 },
      { d: 'M8 4.4V8.3L10.7 9.85' }
    ],
    likeOutline: [{ d: 'M8.27868 0.811572C8.81991 0.142194 9.79022 0.0421835 10.4538 0.557601L10.5823 0.669306L10.6066 0.693544L10.6097 0.695652L10.6392 0.725159C11.355 1.44679 11.6337 2.49468 11.3716 3.47669L11.3706 3.48091L11.3611 3.51674L11.3601 3.51885L10.889 5.22604C10.8796 5.25997 10.8707 5.29157 10.8627 5.32088C10.8934 5.32095 10.927 5.32194 10.9628 5.32194H11.9007C12.4264 5.32194 12.7831 5.319 13.0651 5.36725C14.8182 5.66719 15.9851 7.34568 15.6565 9.09357C15.6036 9.37487 15.477 9.7092 15.294 10.2022L14.3371 12.7798C14.1402 13.3104 13.9774 13.7518 13.8102 14.1024C13.6376 14.4645 13.4386 14.7793 13.1442 15.0424C12.9712 15.197 12.7802 15.3303 12.5751 15.4386C12.226 15.6231 11.8608 15.7 11.4612 15.7358C11.0743 15.7705 10.6035 15.7695 10.0375 15.7695H4.87377C4.08053 15.7695 3.42928 15.7702 2.90734 15.7137C2.37212 15.6557 1.88991 15.5311 1.46676 15.2237C1.22415 15.0474 1.01078 14.8339 0.834466 14.5914C0.527021 14.1682 0.401373 13.686 0.343384 13.1508C0.286822 12.6287 0.287531 11.9769 0.287531 11.1833V9.51405C0.287531 8.84778 0.281347 8.36714 0.399237 7.9565C0.671152 7.00935 1.41115 6.26832 2.35829 5.99638C2.76894 5.87849 3.24958 5.88573 3.91585 5.88573C4.11983 5.88573 4.14548 5.88319 4.16244 5.88046C4.23532 5.86863 4.30409 5.83663 4.35845 5.78667C4.3711 5.77504 4.38761 5.75604 4.51442 5.59488L8.25655 0.838972L8.2576 0.837918L8.27868 0.811572Z', rule: 'evenodd' }],
    likeFill: [{ d: 'M14.0593 12.922L15.0976 10.1247C15.3087 9.5559 15.4143 9.27138 15.4566 9.04658C15.7349 7.56751 14.7472 6.14737 13.2637 5.89357C13.0382 5.85499 12.7348 5.85499 12.1281 5.85499H11.1099C10.6615 5.85499 10.4372 5.85499 10.3034 5.73376C10.2607 5.69508 10.2255 5.64885 10.1995 5.5974C10.1182 5.43613 10.1778 5.21997 10.297 4.78765L10.8081 2.93419L10.819 2.89456C11.0336 2.09024 10.8051 1.23244 10.2189 0.64139L10.1898 0.612405L10.1692 0.592068C9.77357 0.210076 9.13559 0.249344 8.78983 0.676966L8.77186 0.699678L4.71076 5.86083C4.52965 6.09101 4.38573 6.35138 4.38573 6.64427V12.7431C4.38573 14.3601 5.69654 15.6709 7.31351 15.6709L10.1068 15.6709C11.3628 15.6709 11.9908 15.6709 12.5043 15.3995C12.6723 15.3107 12.8289 15.2018 12.9706 15.0752C13.4037 14.6882 13.6222 14.0995 14.0593 12.922Z' }, { d: 'M2.91388 13.2113C2.91388 14.6907 4.08499 15.5536 4.08499 15.5536H2.65606C1.46328 15.5536 0.496338 14.5866 0.496338 13.3938V8.34439C0.496338 7.15161 1.46328 6.18467 2.65606 6.18467H2.91388V13.2113Z' }],
    dislikeOutline: [{ d: 'M7.72451 15.1086C7.18929 15.7705 6.22975 15.8694 5.57357 15.3597L5.44643 15.2492L5.42247 15.2253L5.41934 15.2232L5.39016 15.194C4.68239 14.4804 4.40679 13.4441 4.66589 12.473L4.66693 12.4689L4.67631 12.4334L4.67735 12.4314L5.14318 10.7431C5.15243 10.7096 5.1613 10.6783 5.16923 10.6493C5.13878 10.6493 5.10558 10.6483 5.07023 10.6483H4.14274C3.62288 10.6483 3.27015 10.6512 2.9912 10.6035C1.25757 10.3069 0.103662 8.64702 0.42863 6.91854C0.480965 6.64037 0.606164 6.30975 0.787119 5.82223L1.73336 3.27321C1.92812 2.74852 2.08912 2.31209 2.25442 1.96535C2.42515 1.60724 2.62191 1.29594 2.91304 1.03578C3.08408 0.882951 3.273 0.751121 3.47579 0.643944C3.82102 0.461504 4.18214 0.38551 4.57731 0.350066C4.95993 0.315784 5.42553 0.316718 5.98521 0.316718H11.0916C11.876 0.316718 12.52 0.31607 13.0362 0.37195C13.5655 0.429293 14.0423 0.552534 14.4608 0.856536C14.7007 1.03085 14.9117 1.24193 15.086 1.48181C15.3901 1.90027 15.5143 2.37709 15.5717 2.90638C15.6276 3.42269 15.6269 4.06721 15.6269 4.85202V6.50274C15.6269 7.1616 15.633 7.6369 15.5164 8.04299C15.2475 8.97962 14.5158 9.71242 13.5791 9.98133C13.173 10.0979 12.6977 10.0908 12.0389 10.0908C11.8372 10.0908 11.8118 10.0933 11.795 10.096C11.723 10.1077 11.6549 10.1393 11.6012 10.1887C11.5887 10.2002 11.5724 10.219 11.447 10.3784L7.74639 15.0815L7.74535 15.0825L7.72451 15.1086Z', rule: 'evenodd' }],
    dislikeFill: [{ d: 'M1.92838 3.06811L0.88799 5.87104C0.676449 6.44097 0.570628 6.72606 0.52825 6.95131C0.249414 8.43336 1.2391 9.85637 2.72555 10.1107C2.95149 10.1493 3.25549 10.1493 3.86348 10.1493H4.88371C5.33306 10.1493 5.55774 10.1493 5.69187 10.2708C5.73467 10.3096 5.76994 10.3559 5.79593 10.4074C5.87738 10.569 5.81766 10.7856 5.69821 11.2188L5.18609 13.076L5.17522 13.1157C4.9602 13.9217 5.1891 14.7812 5.7765 15.3735L5.80568 15.4025L5.82635 15.4229C6.22273 15.8056 6.862 15.7663 7.20846 15.3378L7.22647 15.315L11.2958 10.1435C11.4772 9.91284 11.6214 9.65195 11.6214 9.35847V3.24734C11.6214 1.62711 10.308 0.313655 8.68776 0.313655L5.88886 0.313654C4.63032 0.313654 4.00105 0.313654 3.48649 0.585577C3.31815 0.674536 3.16127 0.783647 3.01929 0.910507C2.58531 1.29828 2.36633 1.88824 1.92838 3.06811Z' }, { d: 'M13.0963 2.77815C13.0963 1.29585 11.9228 0.431205 11.9228 0.431205H13.3546C14.5498 0.431205 15.5187 1.4001 15.5187 2.59529V7.65491C15.5187 8.8501 14.5498 9.81899 13.3546 9.81899H13.0963V2.77815Z' }]
  }
  /** dsh 的另一套画板（14 盒：清单图标与上下箭头——TodoPanel 用的是这三个）。 */
  var UI_ICONS_14 = {
    checklist: [
      { d: 'M13.3277 9.69629V10.976H7.28086V9.69629H13.3277Z' },
      { d: 'M13.3277 2.97256V4.25225H7.28086V2.97256H13.3277Z' },
      { d: 'M4.64512 10.336C4.64505 9.62755 4.07081 9.05322 3.3623 9.05322C2.65386 9.05329 2.07956 9.62759 2.07949 10.336C2.07949 11.0445 2.65382 11.6188 3.3623 11.6188C4.07085 11.6188 4.64512 11.0446 4.64512 10.336ZM5.92559 10.336C5.92559 11.7515 4.77777 12.8993 3.3623 12.8993C1.94689 12.8993 0.799805 11.7515 0.799805 10.336C0.799871 8.92066 1.94693 7.7736 3.3623 7.77354C4.77773 7.77354 5.92552 8.92062 5.92559 10.336Z' },
      { d: 'M4.64531 3.6123C4.6453 2.90382 4.07098 2.32949 3.3625 2.32949C2.65403 2.32951 2.0797 2.90383 2.07969 3.6123C2.07969 4.32079 2.65402 4.8951 3.3625 4.89512C4.07099 4.89512 4.64531 4.3208 4.64531 3.6123ZM5.925 3.6123C5.925 5.02772 4.77792 6.1748 3.3625 6.1748C1.9471 6.17479 0.8 5.02771 0.8 3.6123C0.800013 2.19691 1.9471 1.04982 3.3625 1.0498C4.77791 1.0498 5.92499 2.1969 5.925 3.6123Z' }
    ],
    chevronUp: [{ d: 'M2.15137 8.5L2.57617 8.07617L5.30273 5.34863C5.55843 5.09294 5.78438 4.86618 5.98828 4.70215C6.20088 4.53117 6.44405 4.38244 6.75 4.33398C6.91565 4.30778 7.08435 4.30778 7.25 4.33398C7.55595 4.38244 7.79912 4.53117 8.01172 4.70215C8.21561 4.86618 8.44157 5.09294 8.69727 5.34863L11.4238 8.07617L11.8486 8.5L11 9.34863L10.5762 8.92383L7.84863 6.19727C7.57405 5.92269 7.40124 5.75152 7.25977 5.6377C7.12709 5.53096 7.07728 5.52187 7.0625 5.51953C7.02105 5.51297 6.97895 5.51297 6.9375 5.51953C6.92272 5.52187 6.87291 5.53096 6.74023 5.6377C6.59876 5.75152 6.42595 5.92268 6.15137 6.19727L3.42383 8.92383L3 9.34863L2.15137 8.5Z' }],
    chevronDown: [{ d: 'M11.8486 5.5L11.4238 5.92383L8.69727 8.65137C8.44157 8.90706 8.21562 9.13382 8.01172 9.29785C7.79912 9.46883 7.55595 9.61756 7.25 9.66602C7.08435 9.69222 6.91565 9.69222 6.75 9.66602C6.44405 9.61756 6.20088 9.46883 5.98828 9.29785C5.78438 9.13382 5.55843 8.90706 5.30273 8.65137L2.57617 5.92383L2.15137 5.5L3 4.65137L3.42383 5.07617L6.15137 7.80273C6.42595 8.07732 6.59876 8.24849 6.74023 8.3623C6.87291 8.46904 6.92272 8.47813 6.9375 8.48047C6.97895 8.48703 7.02105 8.48703 7.0625 8.48047C7.07728 8.47813 7.12709 8.46904 7.25977 8.3623C7.40124 8.24849 7.57405 8.07732 7.84863 7.80273L10.5762 5.07617L11 4.65137L11.8486 5.5Z' }]
  }
  /* ui-icons:end */
  /** 建一枚 16 盒图标（线条 'stroke'、填充 'fill' 都在表里；尺寸由 CSS 定，属性只是兜底）。 */
  function uiIcon(name) {
    var NS = 'http' + '://www.w3.org/2000/svg'
    var shapes = UI_ICONS[name]
    var box = 16
    if (shapes === undefined) { shapes = UI_ICONS_14[name]; box = 14 }
    var svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '0 0 ' + box + ' ' + box)
    svg.setAttribute('fill', 'none')
    svg.setAttribute('aria-hidden', 'true')
    ;(shapes || []).forEach(function (shape) {
      var node
      if (shape.t === 'ellipse') {
        node = document.createElementNS(NS, 'ellipse')
        node.setAttribute('cx', String(shape.cx)); node.setAttribute('cy', String(shape.cy))
        node.setAttribute('rx', String(shape.rx)); node.setAttribute('ry', String(shape.ry))
      } else if (shape.t === 'circle') {
        node = document.createElementNS(NS, 'circle')
        node.setAttribute('cx', String(shape.cx)); node.setAttribute('cy', String(shape.cy)); node.setAttribute('r', String(shape.r))
      } else {
        node = document.createElementNS(NS, 'path')
        node.setAttribute('d', shape.d)
      }
      if (shape.rule) { node.setAttribute('fill-rule', shape.rule); node.setAttribute('clip-rule', shape.rule) }
      // 线条类（数据库/时钟）走描边；其余是填充字形（dsh 同款分法）
      if (shape.t === 'ellipse' || shape.t === 'circle' || shape.stroke) {
        node.setAttribute('stroke', 'currentColor')
        node.setAttribute('stroke-width', '1.25')
      } else {
        node.setAttribute('fill', 'currentColor')
      }
      svg.appendChild(node)
    })
    return svg
  }
  /**
   * 品牌标记（大罗）。几何**不是在这里写的**——由服务端 brand.ts 注入（侧栏 logo 行与 favicon 用的是
   * 同一份 path，判据钉住三处逐字同源）。这里只负责按 createElementNS 建实例（本页不拼 HTML 字符串）。
   */
  var BRAND_MARK = { box: __DALUO_BRAND_MARK_BOX__, path: '__DALUO_BRAND_MARK_PATH__' }
  function brandMark(size) {
    var NS = 'http' + '://www.w3.org/2000/svg'
    var svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('class', 'brandMark')
    svg.setAttribute('viewBox', '0 0 ' + BRAND_MARK.box + ' ' + BRAND_MARK.box)
    svg.setAttribute('width', String(size))
    svg.setAttribute('height', String(size))
    svg.setAttribute('aria-hidden', 'true')
    var p = document.createElementNS(NS, 'path')
    p.setAttribute('d', BRAND_MARK.path)
    p.setAttribute('fill', 'currentColor')
    p.setAttribute('fill-rule', 'evenodd')
    svg.appendChild(p)
    return svg
  }
  /** 图标按钮（dsh .action）：28px 圆、15px 字形，文字在 tooltip/无障碍名里。 */
  function iconButton(name, label, onclick) {
    var b = el('button', 'act')
    b.type = 'button'
    b.title = label
    b.setAttribute('aria-label', label)
    b.appendChild(uiIcon(name))
    // **反馈用的文字位**（缺省不占地方）：复制那一下要给「已复制」的反馈，但**不能吃掉图标**——
    // 改前是 btn.textContent = label，它把 SVG 冲掉，而还原时 was 本来就是空串 ⇒
    // 1.2 秒后图标和文字**一起消失**（用户实测）。现在切的是这个 span，图标只是临时 hidden。
    var say = el('span', 'actsay')
    say.hidden = true
    b.appendChild(say)
    if (onclick) b.onclick = onclick
    return b
  }
  /**
   * 动作行（逐条对 dsh MessageIconActions + TurnUsagePanel）：
   * **用户消息** = 时间在前 + 复制图标（dsh 用户侧只有复制；分支属于回合尾）。
   * **回合尾** = 复制 + 分支 + 用量 pill + 用时 pill + 时间在末位（dsh 助手侧的顺序）。
   * 用量/用时是带图标的 pill，标签里**不带「用量/耗时」的词**——图标已经说了是什么（dsh 同款）。
   */
  /**
   * 反馈（spec/message-feedback.md 的呈现侧）：页面对**这一条消息**当前的批阅结论。
   * 真相在会话日志（'feedback/recorded|retracted' 经 fold 投影成 entries），页面只是持有它——
   * 所以每次记/撤都拿服务端回的整表刷新，不自己推演。
   */
  var feedbackList = []
  function feedbackFor(seq) {
    for (var i = 0; i < feedbackList.length; i += 1) {
      var e = feedbackList[i]
      if (e && e.kind === 'message' && e.messageSeq === seq) return e
    }
    return null
  }
  function loadFeedback() {
    if (current === null) { feedbackList = []; return Promise.resolve() }
    return fetch('/feedback?session=' + encodeURIComponent(current)).then(function (r) { return r.json() })
      .then(function (j) { feedbackList = j.entries || [] })
      .catch(function () { /* 取不到就当作没有批阅（不编状态） */ })
  }
  /**
   * 点一个反馈图标：**同一档再点 = 撤回**（dsh 的 MessageFeedbackDelete 语义：只标记不再计入，不删历史），
   * 换一档 = 记新的（旧的那条照 dsh 的口径留在日志里、由 fold 用「最后一条 message 反馈」定论）。
   */
  function toggleFeedback(seq, rating) {
    var mine = feedbackFor(seq)
    var body = mine !== null && mine.rating === rating
      ? { session: current, op: 'retract', id: mine.id }
      : { session: current, kind: 'message', messageSeq: seq, rating: rating }
    fetch('/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) return note('反馈没记上：' + (res.j.error || res.status))
        feedbackList = res.j.entries || []
        repaintActions()
      })
      .catch(function (e) { note('反馈没记上：' + e) })
  }
  /**
   * 重画动作行（反馈状态变了才需要）：先把每行的「挂点」与它的消息 seq 记住，
   * 换了批阅的那一行**整行重建**（图标要换实心/描边，重建比逐个改简单且不会漏）。
   */
  function repaintActions() {
    if (actors.length === 0) return
    actors.slice().forEach(function (a) {
      if (a.row.parentNode === null) return
      var fresh = actionsRow(a.opts)
      a.row.parentNode.replaceChild(fresh, a.row)
      a.row = fresh
    })
  }
  var actors = [] // 已画出的动作行（反馈状态变化时重画；换会话清空）

  function actionsRow(opts) {
    var row = el('div', 'actions')
    if (opts.user) {
      row.appendChild(el('span', 'tstart', stampOf(opts.ts, new Date())))
      if (opts.copy !== '') row.appendChild(iconButton('copy', '复制这条消息的正文', function (e) { copyText(opts.copy, e.currentTarget) }))
      return row
    }
    if (opts.copy !== '') row.appendChild(iconButton('copy', '复制这条消息的正文', function (e) { copyText(opts.copy, e.currentTarget) }))
    // 好评/差评（dsh 的位置：复制与分支之间；spec/message-feedback.md 的 feedback/recorded 事件）。
    // 落库的是**元数据事件**：不启动模型工作、不进上下文（fold 只投影状态）。
    if (opts.seq !== null) {
      var mine = feedbackFor(opts.seq)
      ;['positive', 'negative'].forEach(function (rating) {
        var on = mine !== null && mine.rating === rating
        var b = iconButton(rating === 'positive' ? (on ? 'likeFill' : 'likeOutline') : (on ? 'dislikeFill' : 'dislikeOutline'),
          rating === 'positive' ? (on ? '取消好评' : '好评') : (on ? '取消差评' : '差评'),
          function () { toggleFeedback(opts.seq, rating) })
        if (on) b.setAttribute('data-active', '1')
        row.appendChild(b)
      })
    }
    if (opts.seq !== null) {
      row.appendChild(iconButton('branch', '从这条消息分叉：把这条为止的全部内容复制成一条新会话（源会话原样保留）', function (e) { forkAt(opts.seq, e.currentTarget) }))
    }
    if (opts.tokens > 0) {
      var upill = el('span', 'pill')
      upill.title = '本轮用量：' + opts.tokens + ' tokens（输入 ' + opts.prompt + ' + 输出 ' + opts.completion + '）'
      upill.appendChild(uiIcon('database'))
      upill.appendChild(el('span', 'plabel', compactTokens(opts.tokens) + ' tok'))
      row.appendChild(upill)
    }
    if (opts.duration !== '') {
      var tpill = el('span', 'pill')
      tpill.title = '本轮用时'
      tpill.appendChild(uiIcon('clock'))
      tpill.appendChild(el('span', 'plabel', '用时 ' + opts.duration))
      row.appendChild(tpill)
    }
    row.appendChild(el('span', 'tend', stampOf(opts.ts, new Date())))
    // 有 seq 的行才登记（反馈状态变了要能重画它）；用户行没有反馈按钮，不必登记
    actors.push({ row: row, opts: opts })
    return row
  }

  /**
   * 从某条消息分叉（决策 22）。**先问合法锚点再切**，取"不超过这条的最近锚点"——
   * 那条消息自己不一定能当锚点（它可能紧跟在一次还没拿到结果的工具调用之后）。
   *
   * 判据**只有一份**：锚点由 core 的 selfContainedBoundaries 算、经 /sessions/anchors 给出来；
   * 页面不自己重算（那就成了第二套实现）。锚点与点的那条**不一致时如实说出来**——
   * 悄悄换个位置切，用户会以为切在自己点的地方。
   */
  function forkAt(seq, btn) {
    if (current === null) return
    btn.disabled = true
    var session = current
    fetch('/sessions/anchors?session=' + encodeURIComponent(session))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) throw new Error(res.j.error || '取不到可切的位置')
        var usable = (res.j.anchors || []).filter(function (a) { return a <= seq })
        if (usable.length === 0) { btn.disabled = false; return note('这条之前还没有可切的位置（会话开头切不出来）') }
        var anchor = usable[usable.length - 1]
        return fetch('/sessions/fork', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: session, at: anchor }) })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j, anchor: anchor } }) })
          .then(function (out) {
            btn.disabled = false
            if (!out.ok) return note('这条分不了：' + (out.j.error || '未知错误'))
            subscribe(out.j.session)
            loadSessions()
            var 说明 = out.anchor === seq ? '' : '（这条紧跟在没跑完的工具调用后面，实际切在第 ' + out.anchor + ' 条事件）'
            note('已从这里分支：' + out.j.session + 说明)
          })
      })
      .catch(function (e) { btn.disabled = false; note('分支没建成：' + e) })
  }

  /* todo-core:start —— 纯函数区段：任务清单的呈现（判据拿这段源码跑真输入）。 */
  /**
   * 进度计数（dsh TodoPanel 的 progressLabel + 中文 locale 'todo.progress.*'）：
   * 'N 已完成 · M 进行中 · K 待处理'，**零的一项不写**（非空清单至少留一项）。
   * 分隔符是 dsh 原文的 **U+2002 空格 + '·' + U+2002**（ASCII 空格连写会被 HTML 吃掉）。
   */
  function todoProgress(todos) {
    var done = 0, active = 0
    ;(todos || []).forEach(function (t) {
      if (t && t.status === 'completed') done += 1
      else if (t && t.status === 'in_progress') active += 1
    })
    var pending = (todos || []).length - done - active
    var parts = []
    if (done > 0) parts.push(done + ' 已完成')
    if (active > 0) parts.push(active + ' 进行中')
    if (pending > 0) parts.push(pending + ' 待处理')
    return parts.join(' · ')
  }
  /* todo-core:end */
  /* trajdetail-core:start —— 纯函数区段：详情面板的页签集（判据拿这段源码跑真输入）。 */
  /**
   * 按格类型给页签集（逐条对 dsh 'detailTabs'，**只保留我们有数据能填的**）：
   * - 工具往返：概述 / 参数（有入参才给）/ 结果（有输出才给）/ 计时；
   * - 文本与元数据：概述 / 预览（有正文才给）/ 原始内容。
   * **没有数据的页签一律不给**（dsh 有 Schema、来源、差异——我们的投影不带工具 schema、
   * 不带注入来源，点了就是空壳，所以不给）。判据拿真输入跑这个函数。
   */
  function detailTabsOf(r) {
    if (r.kind === 'tool-call') {
      var tool = [{ id: 'overview', label: '概述' }]
      if (r.hasInput === true) tool.push({ id: 'input', label: '参数' })
      if (r.hasOutput === true) tool.push({ id: 'output', label: '结果' })
      tool.push({ id: 'timing', label: '计时' })
      return tool
    }
    var tabs = [{ id: 'overview', label: '概述' }]
    if (r.text !== '') tabs.push({ id: 'rendered', label: '预览' })
    tabs.push({ id: 'raw', label: '原始内容' })
    return tabs
  }
  /* trajdetail-core:end */
  /* stats-core:start —— 纯函数区段：会话统计行（判据拿这段源码跑真输入）。 */
  /** 人话 token 数（对齐 dsh 的 297K 那种读法；小于 1000 给原数）。 */
  function fmtTokens(n) {
    if (!(n > 0)) return '0'
    if (n < 1000) return String(n)
    if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + 'K'
    return (n / 1000000).toFixed(1) + 'M'
  }
  /**
   * 统计胶囊（对齐 dsh StatsPills 的两枚）：左「n 轮 · m 步」、右「X tok · 缓存命中%」。
   * **缺项不占位**、**空会话给空数组**（不画空壳）：
   * - 轮 = 真人说的话（系统注入不算——与轨迹投影同一口径）；
   * - 步 = 工具结果的条数（一次调用算一步）；
   * - 缓存命中率**只在 provider 回过 cachedTokens 时才写**（没拿到就不编）；
   * - **不做 tok/s**：日志里没有 per-request 的时间戳，"速率"只能靠猜——
   *   要么把整段对话的空闲时间算进去（低得离谱），要么凭空取数（那是假数字）。
   *   要它得先让 request 事件带时间，属另一笔（spec/web-ui.md 决策 14 记了这条取舍）。
   */
  function statPills(s) {
    // 没轮也没步（空会话/从中段跳进来的视图）就没有可描述的意义——整行不画（同旧 statLine 的守卫）
    if (s.turns <= 0 && s.steps <= 0) return []
    var pills = []
    var left = []
    if (s.turns > 0) left.push(s.turns + ' 轮')
    if (s.steps > 0) left.push(s.steps + ' 步')
    pills.push(left.join(' · '))
    var total = s.promptTokens + s.completionTokens
    if (total > 0) {
      var right = fmtTokens(total) + ' tok'
      if (s.cachedTokens !== null && s.promptTokens > 0) {
        right += ' · 缓存命中 ' + Math.round((s.cachedTokens / s.promptTokens) * 100) + '%'
      }
      pills.push(right)
    }
    return pills
  }
  /* stats-core:end */

  /* sysline-core:start —— 纯函数区段：系统注入的用户消息与「人说的话」分开（判据拿这段源码跑真输入）。 */
  /**
   * 系统注入的前缀。**与 core 同源**（packages/core/src/session/trajectory.ts 的 CORRECTION_PREFIX，
   * 完成门用的就是它）——页面是独立字符串、import 不了 core，所以这里是一处**有判据钉住的复制**：
   * ui.test.ts 直接断言本常量与 core 导出的那个相等，谁改了而没改另一边就会红。
   */
  var SYSTEM_PREFIX = '[system '
  /** 这条用户消息是 harness 自己追加的吗（完成门的 [system 纠正] 等）。 */
  function isSystemInjected(text) {
    return typeof text === 'string' && text.indexOf(SYSTEM_PREFIX) === 0
  }
  /* sysline-core:end */

  /* fold-core:start —— 纯函数区段（「一个回合的过程要不要折、折起来说什么」；判据拿这段源码跑真输入）。 */
  /** 用时的人话：<1 分给秒，<1 小时给 3m12s，再长给 1h4m（对齐 dsh 的 Ran for 2m 34s 那种读法）。 */
  /** 两位补零（dsh 的 pad2：'1分05秒' 而不是 '1分5秒'）。 */
  function pad2(n) { return (n < 10 ? '0' : '') + n }
  function fmtDuration(ms) {
    if (!(ms > 0)) return ''
    // **不足一秒不报**（floor 而不是 round）：900ms 写成「1秒」是把噪声当真话——这一行的用途是
    // 「刚才那步为什么慢」，亚秒级的时间对那个问题没有信息量。
    // 单位用 dsh 中文 locale 的写法（'{seconds}秒' / '{minutes}分{seconds}秒' / '{hours}小时…'）。
    var sec = Math.floor(ms / 1000)
    if (sec <= 0) return ''
    if (sec < 60) return sec + '秒'
    var min = Math.floor(sec / 60)
    if (min < 60) return min + '分' + pad2(sec % 60) + '秒'
    return Math.floor(min / 60) + '小时' + pad2(min % 60) + '分' + pad2(sec % 60) + '秒'
  }
  /**
   * 摘要文案：工具调用数 · 消息数 · 用时（**失败要点名**——否则折起来就把「炸过」藏了）。
   * 为什么补消息数与用时：dsh 折起来是「18 tool calls · 2 messages」，只说「18 个工具调用」看不出
   * 这回合产出多少（长回合里那个数才是"值得点开吗"的判断依据）；用时则是"刚才那步为什么慢"的线索。
   * 缺项**不占位**（消息数为 0 就不写「0 条消息」——空话比没有更烦）。
   */
  function turnSummary(total, failed, messages, elapsedMs) {
    if (total <= 0) return ''
    var text = total + ' 个工具调用'
    if (messages > 0) text += ' · ' + messages + ' 条消息'
    if (failed > 0) text += '（含 ' + failed + ' 个失败）'
    var dur = fmtDuration(elapsedMs)
    if (dur !== '') text += ' · ' + dur
    return text
  }
  /**
   * 折的口径（三条，都是「宁可摊开」的保守选择）：
   * ① **至少两个**工具调用才折——一个卡片本来就够紧凑，折了反而多一次点击；
   * ② **有失败不折**（同工具卡「失败默认展开」的既有约定：错误就该吵）；
   * ③ **检索跳中的那回合不折**——刚跳过去就被折起来等于没跳。
   */
  function shouldFold(total, failed, jumped, mode) {
    if (mode === 'expand') return false // 设置里选了「全摊开」：连失败都不折（用户明确要看过程）
    return total >= 2 && failed === 0 && jumped !== true
  }
  /* fold-core:end */

  /** 回合过程容器：本回合的工具卡（与其所在气泡），下一条 user 消息到来时结账。 */
  var turnCards = []
  var turnThink = [] // 本回合的思维链块（跟着一起收，但不计进工具调用数）
  var turnMsgs = [] // 本回合的 assistant 消息（折起来的摘要要报「N 条消息」）
  var turnStart = null, turnEnd = null // 回合起止（首个事件 → 最后一个事件），摘要里的用时靠它
  var turnUsage = { prompt: 0, completion: 0 } // 本回合 token 累计（回合尾的用量 pill 读它）
  var turnTail = null // 本回合动作行**当前挂在**的那条消息（回合尾语义：一行跟着最后一条走）
  var lastJumpSeq = null // 最近一次检索跳转命中的 seq（折的时候要绕开它）

  /**
   * 结账上一回合：把它的工具卡折进一行摘要（spec/web-ui.md 决策 9）。
   * **只折已经过去的回合**——最近一回合保持摊开（刚看完的过程不必再点一次）。
   */
  function sealTurn() {
    var cards = turnCards
    var thinks = turnThink
    var msgs = turnMsgs
    var started = turnStart
    var ended = turnEnd
    turnCards = []
    turnThink = []
    turnMsgs = []
    turnStart = null
    turnEnd = null
    turnTail = null // 本回合收尾：那行留在它最后挂着的消息上（那是"这一轮"的账，不再动）
    if (cards.length === 0) return
    var failed = 0
    var jumped = false
    var i
    for (i = 0; i < cards.length; i += 1) {
      if (cards[i].node.getAttribute('data-state') === 'err') failed += 1
      if (lastJumpSeq !== null && cards[i].node.getAttribute('data-seq') === String(lastJumpSeq)) jumped = true
    }
    if (!shouldFold(cards.length, failed, jumped, prefs.processDisplay)) return
    var row = el('div', 'tgroup')
    var head = el('button', 'tgroup-head')
    var caret = el('span', 'caret', '▸')
    head.appendChild(caret)
    head.appendChild(el('span', 'tglabel', turnSummary(cards.length, failed, msgs.length, started !== null && ended !== null ? ended - started : 0)))
    row.appendChild(head)
    var bubbles = []
    for (i = 0; i < cards.length; i += 1) {
      cards[i].node.hidden = true
      if (bubbles.indexOf(cards[i].bubble) < 0) bubbles.push(cards[i].bubble)
    }
    // 只有卡片、没有正文的气泡（纯过程轮）跟着一起收——否则留下一堆空壳
    var shellBubbles = []
    for (i = 0; i < bubbles.length; i += 1) {
      if (bubbles[i].querySelector('.md, .actions') === null) { bubbles[i].hidden = true; shellBubbles.push(bubbles[i]) }
    }
    head.onclick = function () {
      var show = row.getAttribute('data-open') !== '1'
      row.setAttribute('data-open', show ? '1' : '0')
      caret.textContent = show ? '▾' : '▸'
      for (var k = 0; k < cards.length; k += 1) cards[k].node.hidden = !show
      for (k = 0; k < shellBubbles.length; k += 1) shellBubbles[k].hidden = !show
      for (k = 0; k < thinks.length; k += 1) thinks[k].hidden = !show // 过程一起收（含思维链）
    }
    row.setAttribute('data-open', '0')
    var firstBubble = cards[0].bubble
    firstBubble.parentNode.insertBefore(row, firstBubble)
  }

  /* dockw-core:start —— 纯函数区段：右侧栏宽度的夹取（判据拿这段源码跑真输入）。 */
  /** 右栏能窄到多少（再窄读不了）。 */
  var DOCK_MIN_WIDTH = 240
  /** 对话列的底线（右栏再宽也不许把它压到这以下；与 CSS 的 --dock-chat-floor 同值）。 */
  var DOCK_CHAT_FLOOR = 320
  /** 没存过宽度时的缺省（22rem，与 CSS 的 var(--dock-w,22rem) 同值）。 */
  var DOCK_DEFAULT_WIDTH = 352
  /**
   * 右栏**展示形态**（spec/web-ui.md 决策 24 + 用户实测）：
   * · docked：窗口装得下「左栏 + 右栏 + 对话列底线」⇒ 并排，宽度夹进 [240, min(窗口 60%, 可用 − 底线)]；
   * · fullscreen：装不下 ⇒ **占满**（dsh 的 autoFullscreen 同义），对话列被推出去。
   * 为什么要第三条路：只夹宽度的话，620px 窗口 + 280 左栏只剩 20px 给右栏——那条缝不算面板，
   * 而"都并排塞进来"必然让某一列被压破（用户实测：对话列 0 宽，它里面的东西画到右栏上）。
   */
  function dockPresentation(winW, railW, wantedPx) {
    var rail = typeof railW === 'number' && railW > 0 ? railW : 0
    var avail = Math.round(winW - rail)
    if (avail < DOCK_MIN_WIDTH + DOCK_CHAT_FLOOR) return { mode: 'fullscreen', width: Math.max(DOCK_MIN_WIDTH, avail) }
    var byFloor = avail - DOCK_CHAT_FLOOR
    var max = Math.max(DOCK_MIN_WIDTH, Math.min(Math.round(winW * 0.6), byFloor))
    var want = wantedPx > 0 ? Math.round(wantedPx) : DOCK_DEFAULT_WIDTH
    return { mode: 'docked', width: Math.min(Math.max(want, DOCK_MIN_WIDTH), max) }
  }
  /** 只问宽度（拖拽/键盘用；形态由 applyDockLayout 统一决定）。 */
  function clampDockWidth(px, winW, railW) {
    return dockPresentation(winW, railW, px).width
  }
  /** 左栏此刻占多宽（收起 56 / 展开 280，与 CSS 的 --rail-w 同源）。
   *  用 offsetWidth 而不是 gBCR：**gBCR 是缩放后的坐标**（决策 62），而这里的宽度要跟
   *  `--dock-w`、`window.innerWidth` 这些**布局空间**的数一起算。 */
  function railWidthNow() {
    var aside = document.querySelector('aside')
    if (aside === null) return 280
    return Math.round(aside.offsetWidth)
  }
  /* dockw-core:end */

  /* order-core:start —— 纯函数区段：拖拽排序的"移动一格"（判据拿这段源码跑真输入）。 */
  /**
   * 把 names[from] 挪到 to 位置，返回**新数组**（不改原数组——调用方要拿它发给服务端）。
   * from/to 越界或相等时返回原样的副本（拖到自己身上就是没动，不该产生一次写）。
   */
  function reorderNames(names, from, to) {
    var out = names.slice()
    if (from < 0 || to < 0 || from >= out.length || to >= out.length || from === to) return out
    var moved = out.splice(from, 1)[0]
    out.splice(to, 0, moved)
    return out
  }
  /* order-core:end */

  /* rail-core:start —— 纯函数区段：回合导航条的两条判定（判据拿这段源码跑真输入）。 */
  /**
   * 当前"在哪一轮"：给每轮用户消息相对滚动容器的顶坐标，返回最后一条**已经滚到视口顶之上**的轮次下标。
   * 空数组 → -1（没有回合就不该有 active）；滚到最顶 → 0；滚过最后一轮 → 最后一轮的下标。
   * 为什么按"顶"而不是"可见"：刻度表示的是**读到这里了**，与 dsh 的"active mark 自居中"同一语义。
   * 那个 +1 是给浏览器子像素取整留的余量（严格小于等于 scrollTop 在 0.4px 误差下会漏一格）。
   */
  function activeTurnIndex(tops, scrollTop) {
    if (!tops || tops.length === 0) return -1
    var i = 0
    while (i + 1 < tops.length && tops[i + 1] <= scrollTop + 1) i += 1
    return i
  }
  /** 回到底部那颗浮标要不要出现：**没得滚**（内容没溢出）或**已经在底部**都不出现。 */
  function shouldShowToBottom(atBottomNow, hasOverflow) {
    return hasOverflow === true && atBottomNow !== true
  }
  /* rail-core:end */

  /** 会话统计（决策 14）：换会话清零，之后随事件累加。 */
  /**
   * 上下文用量（spec/web-ui.md 决策 48）：ctxUsed 是**最近一次请求**的 prompt tokens，
   * ctxWindow 是 provider 声明的窗口（GET /provider，取不到就是 null ⇒ 不画）。
   * 换会话要重取窗口（每个会话可能用不同模型/提供方）。
   */
  var ctxUsed = null, ctxWindow = null, ctxSnap = null
  function renderCtx() {
    var chip = $('ctxchip')
    // 分子：有实测（SSE 里的 usage.promptTokens）先用它；没有则吃服务端快照（`GET /tokens` 的估算兜底）。
    // 前端只有增量事件、算不了估算 ⇒ 估算一律来自服务端（spec/token-meter.md §Solution 2）。
    var snap = ctxSnap !== null && typeof ctxSnap.totalTokens === 'number' ? ctxSnap.totalTokens : null
    var used = ctxUsed !== null ? ctxUsed : snap
    var pct = ctxPercent(used, ctxWindow)
    if (pct === null) { chip.hidden = true; chip.textContent = ''; return }
    chip.hidden = false
    var 实测 = ctxUsed !== null
    // 估算态加 `~`：那个数是估的，不该被读成实测（spec/token-meter.md §Solution 2）
    chip.textContent = '上下文 ' + (实测 ? '' : '~') + pct + '%'
    chip.title = 实测
      ? '最近一次请求的上下文 ' + compactTokens(ctxUsed) + ' / 窗口 ' + compactTokens(ctxWindow)
      : '估算的上下文压力 ' + compactTokens(used) + ' / 窗口 ' + compactTokens(ctxWindow)
  }
  function loadContextWindow() {
    // 快照（估算兜底）与窗口**一起取**：分开取会让分子与分母来自两个会话
    var want = current
    fetch('/tokens?session=' + encodeURIComponent(want)).then(function (r) { return r.ok ? r.json() : null }).then(function (j) {
      if (current !== want) return // 换会话了：这份快照属于上一个会话，丢掉
      ctxSnap = j
      renderCtx()
    }).catch(function () { if (current === want) { ctxSnap = null; renderCtx() } })
    return fetch('/provider').then(function (r) { return r.json() }).then(function (j) {
      var list = j.providers || []
      var active = null
      for (var i = 0; i < list.length; i += 1) { if (list[i].id === j.activeProviderId) active = list[i] }
      if (active === null && list.length > 0) active = list[0]
      var w = active === null ? '' : active.contextWindowTokens
      ctxWindow = w === '' || w === undefined || w === null ? null : Number(w)
      renderCtx()
    }).catch(function () { ctxWindow = null; renderCtx() })
  }

  var stats = { turns: 0, steps: 0, promptTokens: 0, completionTokens: 0, cachedTokens: null }
  function resetStats() {
    stats = { turns: 0, steps: 0, promptTokens: 0, completionTokens: 0, cachedTokens: null }
    renderStats()
  }
  function renderStats() {
    var pills = statPills(stats)
    var box = $('stats')
    box.textContent = ''
    pills.forEach(function (text) { box.appendChild(el('span', 'pill', text)) })
    box.hidden = pills.length === 0
  }
  /**
   * 任务面板（dsh TodoPanel）：最新整表 → 一张 composer 上方的 dock 卡。
   * **空清单不画**（dsh 原文 'if (todos.length === 0) return null'——没任务就不占地方）；
   * 列表**缺省收起**（dsh 的 'useState(true)'：常见形态是"知道有几件事、正在做哪件"，不是逐条读）。
   */
  var todoList = [], todoOpen = false
  var TD_GLYPHS = {
    completed: { circle: true, dash: '', check: true },
    in_progress: { circle: true, dash: '', check: false },
    pending: { circle: true, dash: '2.4 2.4', check: false }
  }
  function todoGlyph(status) {
    var NS = 'http' + '://www.w3.org/2000/svg'
    var svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '0 0 14 14')
    svg.setAttribute('width', '14')
    svg.setAttribute('height', '14')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('aria-hidden', 'true')
    var ring = document.createElementNS(NS, 'circle')
    ring.setAttribute('cx', '7'); ring.setAttribute('cy', '7'); ring.setAttribute('r', '6.4')
    ring.setAttribute('stroke', 'currentColor'); ring.setAttribute('stroke-width', '1.2')
    if (status === 'pending') ring.setAttribute('stroke-dasharray', '2.4 2.4')
    svg.appendChild(ring)
    if (status === 'completed') {
      var tick = document.createElementNS(NS, 'path')
      tick.setAttribute('d', 'M10.9631 5.71411L7.70154 8.97571C7.48011 9.19714 7.27736 9.40099 7.09229 9.54993C6.89742 9.70669 6.66314 9.85279 6.3634 9.90027C6.2049 9.92534 6.04339 9.92534 5.88489 9.90027C5.58515 9.85279 5.35087 9.70669 5.15601 9.54993C4.97093 9.40099 4.76818 9.19714 4.54675 8.97571L3.03516 7.46411L3.96313 6.53613L5.47473 8.04773C5.7169 8.28989 5.86196 8.43389 5.97888 8.52795C6.08597 8.61409 6.10875 8.60701 6.08997 8.604C6.11259 8.60758 6.13571 8.60758 6.15833 8.604C6.13954 8.60701 6.16232 8.61409 6.26941 8.52795C6.38633 8.43389 6.53139 8.28989 6.77356 8.04773L10.0352 4.78613L10.9631 5.71411Z')
      tick.setAttribute('fill', 'currentColor')
      svg.appendChild(tick)
    }
    return svg
  }
  function renderTodoDock() {
    var box = $('tododock')
    box.textContent = ''
    if (todoList.length === 0) { box.hidden = true; return }
    box.hidden = false
    var body = el('div', 'tdbody')
    var head = el('button', 'tdhead')
    head.type = 'button'
    head.setAttribute('aria-expanded', todoOpen ? 'true' : 'false')
    var lead = el('span', 'tdlead', '')
    lead.appendChild(uiIcon('checklist'))
    head.appendChild(lead)
    head.appendChild(el('span', 'tdtitle', '任务'))
    head.appendChild(el('span', 'tdprogress', todoProgress(todoList)))
    var chev = el('span', 'tdchev', '')
    chev.appendChild(uiIcon(todoOpen ? 'chevronDown' : 'chevronUp'))
    head.appendChild(chev)
    head.onclick = function () { todoOpen = !todoOpen; renderTodoDock() }
    body.appendChild(head)
    if (todoOpen) {
      var list = el('ul', 'tdlist')
      todoList.forEach(function (t) {
        var li = el('li', 'tditem')
        li.setAttribute('data-status', String(t.status || 'pending'))
        var g = el('span', 'tdglyph', '')
        g.appendChild(todoGlyph(String(t.status || 'pending')))
        li.appendChild(g)
        li.appendChild(el('span', 'tdcontent', String(t.content || '')))
        list.appendChild(li)
      })
      body.appendChild(list)
    }
    box.appendChild(body)
  }

  function addUsage(usage) {
    if (!usage) return
    stats.promptTokens += usage.promptTokens || 0
    stats.completionTokens += usage.completionTokens || 0
    if (typeof usage.cachedTokens === 'number') stats.cachedTokens = (stats.cachedTokens || 0) + usage.cachedTokens
  }

  /**
   * 回合导航条（spec/web-ui.md 决策 15）：一格一轮（**真实**用户消息）。
   * 刻度数变了才重建（每次事件都重建 DOM 是白费）；预览文案也从 DOM 取（用户那轮说了什么 + 第一段回答），
   * 这样不必再问服务端要任何东西。
   */
  var railMarks = []
  function turnNodes() { return [...stream().querySelectorAll('.msg.user')] }
  function previewOf(node) {
    var head = short(node.textContent.trim(), 60)
    var sib = node.nextElementSibling
    var reply = ''
    while (sib && sib.classList.contains('msg') === false && sib.classList.contains('tgroup') === false) sib = sib.nextElementSibling
    if (sib) { var md = sib.querySelector('.md'); if (md) reply = short(md.textContent.trim(), 40) }
    return reply === '' ? head : head + ' — ' + reply
  }
  function buildRail() {
    var nodes = turnNodes()
    if (nodes.length === railMarks.length) return
    var box = $('rail')
    box.textContent = ''
    railMarks = []
    nodes.forEach(function (node, i) {
      var b = el('button', 'railmark')
      b.type = 'button'
      b.title = previewOf(node)
      b.setAttribute('aria-label', '跳到第 ' + (i + 1) + ' 轮：' + previewOf(node))
      b.onclick = function () {
        // 用**两边的 rect 差值**算目标位置：msg 的 offsetParent 不是 stream（它有 padding 且未定位），
        // 直接读 offsetTop 会偏（这是修过的那类"看起来对、滚过去差半屏"的坑）。
        // 差值要除回布局空间：scrollTop 是缩放前的（gBCR 是缩放后的，决策 62）。
        var delta = toLayoutPx(node.getBoundingClientRect().top - stream().getBoundingClientRect().top)
        stream().scrollTop += delta - 8
      }
      box.appendChild(b)
      railMarks.push(b)
    })
    box.hidden = nodes.length === 0
    updateRail()
  }
  function updateRail() {
    if (railMarks.length === 0) return
    var sr = stream().getBoundingClientRect()
    // 标记位置与 scrollTop 必须同一套坐标（scrollTop 是布局空间的，gBCR 差值要除回来，决策 62）
    var tops = turnNodes().map(function (n) { return toLayoutPx(n.getBoundingClientRect().top - sr.top) + stream().scrollTop })
    var idx = activeTurnIndex(tops, stream().scrollTop)
    railMarks.forEach(function (m, i) { m.setAttribute('aria-current', i === idx ? 'true' : 'false') })
    var hasOverflow = stream().scrollHeight - stream().clientHeight > 4
    $('tobottom').hidden = !shouldShowToBottom(atBottom(), hasOverflow)
  }
  stream().addEventListener('scroll', updateRail)
  $('tobottom').onclick = function () { scroll(); updateRail() }

  /* queue-sync:start —— 纯函数区段（判据切这段源码、用 `new Function` 求值后喂真形状的事件）。 */
  /** 这条事件是否**可能改变待发队列**（面板据此向 `/queue` 重取）：投递 + 四个 `inbox/*` 动作（理由见 spec/b3-server.md）。 */
  function 队列可能变了(ev) {
    if (ev.type === 'message/user') return ev.inboxId !== undefined // 投递：一条待发项变成了用户消息
    return ev.type === 'inbox/queued' || ev.type === 'inbox/edited' ||
      ev.type === 'inbox/removed' || ev.type === 'inbox/requeued'
  }
  /* queue-sync:end */

  function render(ev) {
    if (ev.ts) turnEnd = Date.parse(ev.ts) // 每个事件都更新（用时 = 首事件 → 末事件）；解析不了就不动
    if (队列可能变了(ev)) loadQueue() // 队列面板不接受影子状态：可能改动队列的事件都向服务端重取（含别人做的）
    if (ev.type === 'message/user') {
      sealTurn()
      // 系统注入的（完成门纠正等）**不是人说的**：独立一行，不占用户气泡的位置、也不参与「用户消息」的视觉节奏
      if (isSystemInjected(ev.content)) {
        var sys = el('div', 'sysline')
        sys.appendChild(el('span', 'syslabel', '系统注入'))
        sys.appendChild(el('span', 'systext', ev.content))
        sys.appendChild(actionsRow({ user: true, ts: ev.ts, copy: messageText(ev) }))
        return addSeq(sys, ev.seq)
      }
      // 上一回合的动作行降级为「悬停才显」（dsh data-actions-reveal='hover'：只有最新一回合常显）
      if (turnTail !== null) turnTail.setAttribute('data-reveal', 'hover')
      turnStart = ev.ts ? Date.parse(ev.ts) : null // 这个用户消息开一个新回合（用时从它算起）
      turnUsage = { prompt: 0, completion: 0 } // 回合用量从零起算（dsh 的 tail 是本轮总量）
      turnTail = null // 上一个回合的动作行已经随它的消息留在历史里
      if (!isSystemInjected(ev.content)) { stats.turns += 1; renderStats() } // **真实**用户消息才算一轮
      var u = el('div', 'msg user')
      u.appendChild(el('div', 'ububble', ev.content)) // 气泡是栈里的一层（动作行在它外面）
      u.appendChild(actionsRow({ user: true, ts: ev.ts, copy: messageText(ev) }))
      // **认领乐观节点**（send 时插的那条）：就地替换 ⇒ 顺序不被打乱（见 pendingUser 的注释）。
      // 内容不一致（服务端改了文案/这条不是那一轮）⇒ 乐观那条是假的，摘掉它，事件照常追加。
      if (pendingUser !== null) {
        var 锚 = pendingUser
        pendingUser = null
        if (String(ev.content === undefined || ev.content === null ? '' : ev.content).trim() === pendingUserText.trim()) {
          u.setAttribute('data-seq', String(ev.seq))
          锚.replaceWith(u)
          buildRail()
          if (atBottom()) scroll()
          return
        }
        锚.remove()
      }
      return addSeq(u, ev.seq)
    }
    if (ev.type === 'message/assistant') {
      dropLive() // **替换**：流式那半截是它的前缀，留着就重复了
      var block = el('div', 'msg assistant')
      // **阅读顺序 = 先想后答**：Think 块一律排在正文/工具卡**之前**（与数组顺序解耦）。
      // 为什么要解耦：历史日志里 reasoning 曾**追加在末尾**（旧的组装形状，2026-09-20 已在
      // request-step 改成正序），只按数组顺序渲染会让「思考」掉到正文下面，且与流式那半截
      // （liveThink 先插、思考在上）自相矛盾。两趟渲染也把**既有历史会话**的显示一并正过来
      // （日志是历史事实、不改写）。
      var parts = ev.content || []
      parts.forEach(function (part) {
        if (part.type !== 'reasoning') return
        // 思维链（spec/llm-transport.md 演进3 决策改判后**会落日志**）：默认收起的历史 Think 块。
        // 它和工具卡一样属于「过程」——回合结账时一起收（但不计进「N 个工具调用」的数）
        var think = thinkBlock(part.text)
        block.appendChild(think.node)
        turnThink.push(think.node)
      })
      parts.forEach(function (part) {
        if (part.type === 'text') {
          if (!part.text || part.text.trim() === '') return   // 纯工具轮没有文本：不留一个空气泡
          var md = el('div', 'md')
          mdRender(md, mdParse(part.text))
          block.appendChild(md)
        } else if (part.type === 'tool-call') {
          var c = toolCard(part)
          tools.set(part.toolCallId, c)
          // 命令的实时区**先到、卡片后到**（重放中/事件顺序）时，把攒着的那段贴上去
          if (命令卡文本[part.toolCallId] !== undefined) {
            c.live.hidden = false
            c.live.textContent = 命令卡文本[part.toolCallId]
            c.stop.hidden = false
          }
          block.appendChild(c.card)
          turnCards.push({ node: c.card, bubble: block }) // 本回合结账时要折的东西
        }
      })
      // 动作行属于**回合尾**（dsh 的 turn tail：一轮一行，跟着本回合最后一条消息走）——
      // 上一条消息上那行先摘掉，再挂到这一条上；用量是**本轮累计**、用时是回合起点到这一条。
      if (turnTail !== null && turnTail.parentNode) turnTail.parentNode.removeChild(turnTail)
      if (ev.usage) {
        turnUsage.prompt += ev.usage.promptTokens || 0
        turnUsage.completion += ev.usage.completionTokens || 0
        // 上下文用量 = **最近一次请求**的 prompt tokens（不是累计）——多个 assistant 事件时取最后一个
        if (typeof ev.usage.promptTokens === 'number') { ctxUsed = ev.usage.promptTokens; renderCtx() }
      }
      var total = turnUsage.prompt + turnUsage.completion
      var ms = turnStart !== null && ev.ts ? Date.parse(ev.ts) - turnStart : 0
      turnTail = actionsRow({
        user: false, ts: ev.ts, copy: messageText(ev), seq: current !== null && typeof ev.seq === 'number' ? ev.seq : null,
        tokens: total, prompt: turnUsage.prompt, completion: turnUsage.completion, duration: fmtDuration(ms)
      })
      block.appendChild(turnTail)
      addUsage(ev.usage); renderStats()
      turnMsgs.push(block) // 摘要要报「N 条消息」
      return addSeq(block, ev.seq)
    }
    if (ev.type === 'tool/result') {
      stats.steps += 1; renderStats()
      var text = outputText(ev.output)
      var card = tools.get(ev.toolCallId)
      // 工具自己给的人话标题（spec/tool-registry.md 演进）：一到就用它替换「从参数猜」的那行
      if (card && ev.present !== undefined && ev.present.title) {
        card.sum.textContent = cardTitle(ev.present, card.input)
        var 类 = cardKind(ev.present)
        if (类 !== '') card.card.setAttribute('data-kind', 类)
      }
      // 重放从中间开始（或结果比调用先到）时配不到卡片：如实标出来，不静默丢内容
      if (!card) return add(el('div', 'meta', '工具结果（未配到调用）：' + short(text, 240)))
      // 结果到了 = 这条命令的过程结束了：实时区与「停止这条」一起收掉（结果才是权威那份）
      if (card.live !== undefined) { card.live.hidden = true; card.stop.hidden = true }
      delete 命令卡文本[ev.toolCallId]
      var failed = isErrOutput(ev.output)
      card.card.setAttribute('data-state', failed ? 'err' : 'ok')
      card.stat.textContent = failed ? '✗' : '✓'
      card.out.textContent = short(text, 6000)
      // 失败**默认展开**：否则出错了还得让人先点一下才知道炸了（错误就该吵）
      if (failed) { card.body.hidden = false; card.caret.textContent = '▾' }
      return
    }
    // M2-12：就地拍板。**选项与输入都从事件里取**（spec/permission-response.md 决策 1）：
    // 该给哪几个按钮是**请求方**（policy）说的，页面只负责画；输入是「改后批准」的预填起点。
    // 第六参 `ev.origin` 同款（spec/permission-provenance.md 决策 4）：来源也**从事件取**，页面不猜。
    if (ev.type === 'ask/requested' && ev.kind === 'permission') return showAsk(ev.id, ev.question, ev.permissionOptions, ev.input, ev.riskLevel, ev.origin)
    // **模型提问**（提问工具，kind='question'）：协议早就通了（/answer 收 answer 自由文本），
    // 只是界面这一档一直没做 ⇒ 那句话落进下面的兜底，**显示成一行原始 type ask/requested**
    // （用户实测报的就是这个：「这都展示的什么东西」）。补上：问题原文 + 文本输入 + 提交。
    if (ev.type === 'ask/requested' && ev.kind === 'question') return showAskQuestion(ev.id, ev.question)
    // 应答落盘 ⇒ 账本可能刚多了一条（「本会话总是允许」）：马上重取，别等下一次换会话
    if (ev.type === 'ask/answered') { hideAsk(); loadGrants(); return }
    if (ev.type === 'todo/update') { todoList = (ev.todos || []).slice(); renderTodoDock(); return }
    // 斜杠命令（spec/commands.md 决策 1 的呈现侧）：**从事件渲染**，不是"发完就地插一行"——
    // 就地插的那行刷新后就没了（它不是派生自真相），而 run/done 两条事件是与日志同寿的。
    // 配对按 commandId（同 tool call/result 的做法）：run 起一行、done 把结果接上去。
    if (ev.type === 'command/run') {
      var cmdRow = el('div', 'sysline')
      cmdRow.appendChild(el('span', 'syslabel', '斜杠命令'))
      var cmdText = el('span', 'systext', '/' + (ev.name || '') + (ev.args ? ' ' + ev.args : ''))
      cmdRow.appendChild(cmdText)
      cmdRows[ev.commandId] = cmdText
      return addSeq(cmdRow, ev.seq)
    }
    if (ev.type === 'command/done') {
      var target = cmdRows[ev.commandId]
      var outcome = ev.outcome || {}
      var line = outcome.message || (outcome.kind === 'error' ? '执行失败' : '完成')
      if (target) { target.textContent += ' → ' + line; return addSeq(target.parentNode, ev.seq) }
      // 重放从中间开始（或 done 比 run 先到）时配不到那一行：如实标出来，不静默丢内容
      return addSeq(el('div', 'meta', '命令结果（未配到命令行）：' + line), ev.seq)
    }
    // 反馈（好评/差评）**不画对话行**：它是**元数据事件**（spec/message-feedback.md：不进上下文、
    // 不启动模型工作，只由 fold 投影成"这条消息的批阅结论"），呈现只在**那条消息动作行上的按钮**里
    // （dsh 同款）。改前这里落到 metaOf ⇒ **每点一次好评，对话里就多一行**「反馈：positive」
    // 与一行裸的 feedback/retracted（用户实测：点一次多一条）。轨迹视图仍列它们（那是全事件视图）。
    // 状态**从事件同步**（不是只靠点它的那个页面）：多端/重放时按钮不会停在旧结论上。
    if (ev.type === 'feedback/recorded') {
      feedbackList = feedbackList.filter(function (e) { return e.id !== ev.id })
      feedbackList.push({ id: ev.id, kind: ev.kind, messageSeq: ev.messageSeq, rating: ev.rating })
      repaintActions()
      return
    }
    if (ev.type === 'feedback/retracted') {
      feedbackList = feedbackList.filter(function (e) { return e.id !== ev.id })
      repaintActions()
      return
    }
    // system 提示词（决策 49）：**不画对话行**（它不是对话内容），只喂顶部那个开关。
    if (ev.type === 'prompt/system') {
      sysPrompt = typeof ev.content === 'string' ? ev.content : null
      renderSysPrompt()
      return
    }
    // 会话内权限档（决策 9）：**不画对话行**（元数据），只喂 composer 上那枚芯片（fold 同款 last-wins）。
    if (ev.type === 'policy/profile') {
      accessProfile = typeof ev.profile === 'string' ? ev.profile : null
      renderAccess()
      return
    }
    // 计划模式（spec/plan-mode.md）：**不画对话行**（元数据，同 policy/profile 的理由），只喂会话头那枚芯片。
    // 派生走 planChipNext（下面 core 段）——**按事件契约的字段名 active**，不是按「看起来该叫什么」猜。
    if (ev.type === 'plan/mode') {
      planModeOn = planChipNext(planModeOn, ev)
      renderPlanChip()
      return
    }
    if (ev.type === 'session/created' || ev.type === 'assistant/delta') return
    // `context/injected`（spec/system-prompt.md 决策 7）= 动态上下文块落进日志，**不画行**：
    // 它是给模型看的上下文（日期/工作区/记忆…），不是用户说的话、也不是过程诊断。
    // 要查它就去日志/导出里看（那里逐字存着当时发出去的那一段）。
    if (ev.type === 'context/injected') return
    /**
     * **log-only 事件不画行**（R25；spec/session-events.md）：session/labels 是"关联标识"，
     * fold 对它 no-op、界面也不该画——它一度漏进这条兜底、**显示成一行原始 type session/labels**
     * （用户实测报的）。凡新加事件类型，先在这里或上面显式表态：
     * **画**（给 metaOf 一个标签）还是**不画**（列进这一行）——两者都不做就落到下面那行兜底，
     * 把内部 type 印给用户看。event-render-coverage.test.ts 用判据钉住"每种类型都必须表过态"。
     *
     * session/renamed 与 session/archived 也列在这里（同日覆盖门逼出来的）：这两个事实**别处已经有
     * 可见面**——改后的标题在侧栏与会话头、归档态在侧栏——流里再画一行只是重复叙述。
     * （与 session/model-changed 不同：换模型在别处**没有**可见面，所以那条要画。）
     */
    if (ev.type === 'session/labels' || ev.type === 'session/renamed' || ev.type === 'session/archived') return
    // 批边界（`G8-30`）：**诊断事实，逐批一条 ⇒ 画进流里只会把对话挤满**（每轮工具调用都有一条）。
    // 它的可见面在别处：`daluo log` 里逐条列（含 toolCallIds / 成败计数 / 开跑时刻）。
    if (ev.type === 'tool/batch') return
    // 缓存断裂归因（spec/llm-transport.md 演进「断裂归因」，G1-04）+ 上下文水位（spec/session-event.md
    // 演进「context/report」）：**都不画对话行**——两者都是纯遥测/诊断事实，不是对话内容、也不是过程步骤，
    // 画进流里只会把对话挤满。可见面在别处：断裂归因见 `daluo usage` 的「cache 断裂」一行
    // （原文在日志，prevSystemSeq 指向上一次 prompt/system）；水位见 `--output-format stream-json` 里那条事件行。
    if (ev.type === 'prompt/cache-break' || ev.type === 'context/report') return
    // 记忆闸的裁决留痕（spec/a4-memory.md 演进，G4-01 自审中项）：**不画对话行**——
    // 它是诊断事实（「这轮为什么没记住某条」），别的可见面是日志与 `daluo memory ls` 那类查询。
    if (ev.type === 'memory/extract') return
    // reclaim 闸的裁决留痕（spec/compaction.md 演进「闸的裁决留痕」）：**不画对话行**——
    // 它是诊断事实（「这次为什么没压、差点多少」），别的可见面是日志（`compaction/reclaim` 事件）。
    if (ev.type === 'compaction/reclaim') return
    addSeq(el('div', 'meta', metaOf(ev)), ev.seq)
  }

  /* plan-chip-core:start */
  /**
   * 会话头的「计划模式」显示态：**只认日志里最后一条 plan/mode**——fold 的 state.planMode 是同一条规则
   * （last-wins，见 session/fold.ts 的 case 'plan/mode'），这里不另立真相。
   *
   * **字段名从事件契约来**：PlanModeSchema 是 { type, active }，**不是** planMode/on/state。
   * 2026-09-18 第一版写成 ev.planMode ⇒ 恒为 undefined ⇒ 芯片永远不亮、metaOf 永远报「关」——
   * 而当时的判据是**字符串匹配**（源码里确实写着那几行），全绿。所以这一段的判据必须**回放真事件形状**。
   */
  function planChipNext(prev, ev) {
    if (!ev || ev.type !== 'plan/mode') return prev === true
    return ev.active === true
  }
  /* plan-chip-core:end */

  /**
   * 会话头的「计划模式」指示：**真状态**，来自日志里最后一条 plan/mode（单一来源，不另立真相）。
   *
   * **为什么不是 dsh 那枚「标准模式」芯片**：上游那枚是**智能体预设的名字**（ui-agent-preset：
   * 'standard' 预设就叫「标准模式」）——我们没有 preset 实体（记在 ③最低优先级，触发条件=真引入 preset），
   * 画一枚「标准模式」就是**假芯片**。这里给的是我们真有的那个模式：计划模式（开着才出现，纯指示不假装能点）。
   */
  function renderPlanChip() {
    $('planchip').hidden = planModeOn !== true
  }

  function metaOf(ev) {
    if (ev.type === 'todo/update') return '任务清单：' + ((ev.todos || []).length) + ' 项'
    if (ev.type === 'goal/set') return '目标：' + short(ev.objective, 120) + '（' + ev.status + '）'
    if (ev.type === 'goal/cleared') return '目标已清空'
    if (ev.type === 'plan/mode') return '计划模式：' + (ev.active ? '开' : '关')
    if (ev.type === 'compaction/summary') return '上下文压缩（长会话自愈）'
    // 分支摘要（spec/session-tree.md）：fork 时把**被放弃的那条路**带进新会话（fold 折成模型可见的 user 消息）；带出处的过程行。
    if (ev.type === 'session/branch-summary') return '分支摘要：' + short((ev.abandoned || {}).sessionId, 40) + '（seq ' + (ev.abandoned || {}).fromSeq + ' 之后被放弃的路径）'
    // 换模型/提供方**在会话里看得见**（2026-09-19）：元数据事件（不进 messages），但读者要知道「从哪之后换的」。
    // 外部会话导入（spec/external-import.md，G3-06）：**看得见**——「这段历史是从哪来的」是读者要先知道的
    if (ev.type === 'session/imported') return '导入自 ' + (ev.file || '') + '（' + (ev.format || '') + '，' + (ev.entries || 0) + ' 条）'
    if (ev.type === 'session/model-changed') return '模型已切到 ' + ev.model
    // 会话工作目录（`G3-43`）：切目录改的是**此后命令的执行基点**——读者要知道「从哪之后按新目录算」。
    if (ev.type === 'working-directory/change') return '工作目录已切到 ' + (ev.cwd || '')
    if (ev.type === 'verify/verdict') return '独立验证：' + ev.verdict
    if (ev.type === 'subagent/start') return '子代理起：' + (ev.description || '')
    if (ev.type === 'workflow/start') return 'workflow：' + (ev.name || '')
    if (ev.type === 'inbox/queued') return '入队（' + ev.placement + '）：' + short(ev.content, 120)
    // 入队队列的另三个动作（2026-09-19，覆盖门逼出来的）：兄弟事件 inbox/queued 早就画了，
    // 这三个却一直落到兜底印原始 type。它们都是**用户可见的队列动作**，该画。
    if (ev.type === 'inbox/edited') return '入队项已改：' + short(ev.content, 120)
    if (ev.type === 'inbox/removed') return '入队项已移除：' + short(ev.content, 120)
    if (ev.type === 'inbox/requeued') return '重新入队：' + short(ev.content, 120)
    // 子代理与 workflow（同上：subagent/start、workflow/start 早就画了，收尾那两条没有——不对称）
    if (ev.type === 'subagent/report') return '子代理报告：' + short(ev.task, 120)
    if (ev.type === 'workflow/end') return 'workflow 结束：' + (ev.workflowId || '')
    // 智能体团队（spec/agent-team.md）：成员/任务/消息都是协作真相，读者要看得到。
    // 一行过程行的粒度：只给"谁/什么/状态"，不在这里铺卡片（要细节点开会话日志）。
    if (ev.type === 'team/member') return '团队成员：' + ((ev.member && ev.member.name) || '')
    if (ev.type === 'team/task') return '团队任务：' + ((ev.task && ev.task.subject) || '') + (ev.task && ev.task.status ? '（' + ev.task.status + '）' : '')
    if (ev.type === 'team/task/result') return '团队任务结果：' + short(ev.result && ev.result.summary, 120)
    if (ev.type === 'team/message/queued') return '团队消息（排队）：' + 谁发给谁(ev) + short(ev.message && ev.message.content, 100)
    if (ev.type === 'team/message/delivered') return '团队消息：' + 谁发给谁(ev) + short(ev.message && ev.message.content, 100)
    return ev.type
  }
  /** 团队消息的"谁→谁"（名字是可复用显示标签，id 才是身份——这里给人看，用名字）。 */
  function 谁发给谁(ev) {
    var m = ev.message || {}
    if (!m.senderName || !m.targetName) return ''
    return m.senderName + '→' + m.targetName + '：'
  }

  /**
   * 附件上传（spec/attachments.md）：落盘到工作区 .daluo/uploads/（专用收件箱：只加新文件、不覆盖），
   * 成功后把路径**插成 @ 提及**（提及是纯文本，零契约变更）。
   * 三条如实：①超上限时**给另一条路**（大文件直接放进工作区再 @ 引用），不只说「失败了」；
   * ②非文本**明说模型拿不到内容**；③失败按服务端 code/措辞显示，不吞。
   */
  function insertAtCaret(text) {
    var ta = $('prompt')
    var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
    var prev = caret > 0 ? ta.value.charAt(caret - 1) : ''
    // 用 NL（String.fromCharCode(10)）而不是转义写法：本文件是 TS 模板字面量里的字符串，
    // 转义在这里会**变成真换行**把 JS 字符串截断（这个坑今天栽了第 8 次，所以改用 charCode 比较）
    var need = prev !== '' && prev !== ' ' && prev !== NL ? ' ' : ''
    ta.value = ta.value.slice(0, caret) + need + text + ' ' + ta.value.slice(caret)
    var pos = caret + need.length + text.length + 1
    ta.setSelectionRange(pos, pos)
    syncSend()
  }

  function uploadFile(file) {
    if (file.size === 0) return note('附件：' + file.name + ' 是空文件，跳过')
    if (file.size > 1048576) {
      return note('附件：' + file.name + ' 超过 1MB 上限（与请求体上限同源，不另开特例）——' +
        '大文件请直接放进工作区，再用 @ 引用它（本机 cp 一次，没有中间层）')
    }
    fetch('/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: file })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) {
          return note('附件失败：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）')
        }
        insertAtCaret('@' + res.j.path)
        note('已落盘 ' + res.j.path + '（' + res.j.bytes + ' 字节）并插入提及' +
          (res.j.textLike === true ? '' : '——**非文本**：' + (res.j.note || '模型拿不到内容')))
      })
      .catch(function (e) { note('附件失败：' + e) })
  }

  function send(e) {
    if (e) e.preventDefault()
    // **全屏模态不该压着正在跑的页面**（用户实测反馈：选择项目目录那个弹窗一直开着，把流式正文挡住了）。
    // 发送即收起：这一下之后页面要开始出东西了。
    closePicker()
    var prompt = $('prompt').value.trim()
    if (!prompt || $('send').disabled) return
    // 行首 / + 名字形态 = **宿主命令**，不发给模型（spec/commands.md 决策 1 的页面侧）。
    // 形态不对的（如 /Users/zhangzhi 这种路径）照旧当普通消息——名字规则是**小写字母开头**，
    // 大写字母天然被排除，不需要额外特判。
    var cmd = commandLineOf(prompt)
    if (cmd !== null) { hideCmds(); return runCommand(cmd.line) }
    // 跑着的时候发的话**进队列**（/chat 会 409：单写者，日志归跑着的那轮写）
    if (isRunning) return enqueueFromComposer(busyActions(prefs.sendWhileBusy).main)
    $('prompt').value = ''
    sending = true; syncSend()
    // **在存量会话里说话 = 续跑它**（用户实测反馈的真 bug：此前无条件新建文件名，
    // 于是在一个旧会话里提问会另起一个新会话——列表越点越多、上下文也不接）。
    // 只有"没有当前会话"（空态）才开新会话。服务端续跑时会用日志自己的 sessionId
    // （runner.ts 的 log.state.sessionId 优先于 input.sessionId），所以这里不必也不该编一个。
    var isNew = current === null
    var name = isNew ? 's-' + Date.now() + '.jsonl' : current
    // **先订阅再发**：新建的会话文件此刻还不存在也没关系（服务端会等它出现），
    // 于是这一轮的读文件/改代码/跑命令能实时出现在右边，而不是等整轮跑完才「啪」地出现。
    if (isNew) subscribe(name)
    openLive(name) // 我们知道这就要开跑（不必等 /running，那里会有一拍延迟）；续跑时重开那条流
    // **同一拍就把运行态立起来**（活体验收抓到的：只靠 subscribe 里那次 /running 探测不够——
    // 它发生在 POST /chat **之前**，那一刻还没跑起来，于是按钮停在「发送」，再点就撞 409）
    setRunning(true)
    // 按下到第一帧之间的空档：建那条**临时**状态行（回合结束会消失），
    // **不往会话流里写过程文字**——那种行不会消失、还赖在那儿（用户问过「为啥要展示这个」）。
    //
    // **顺序：先插"我这条"，再插运行态**（用户实测：反了就是「思考在上、我的问题在下」）。
    // 乐观节点只到"我是谁说的"这一层——时间戳/动作行留给真事件（那时才知道服务端时间）。
    var 乐观 = el('div', 'msg user')
    乐观.appendChild(el('div', 'ububble', prompt))
    add(乐观)
    pendingUser = 乐观
    pendingUserText = prompt
    ensureLiveBubble()
    fetch('/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: prompt, logFile: name, ...(isNew ? { sessionId: name.replace(/\.jsonl$/, '') } : {}), stream: true }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        // **发送失败 ⇒ 把乐观那条摘掉**：它根本没出去，留在流里就是撒谎（"我发过了"）。
        if (!res.ok) { if (pendingUser !== null) { pendingUser.remove(); pendingUser = null } note('失败：' + (res.j.error || '见服务端输出')) }
        // 被中断的 run **正常返回、reply 为空**（core 探针可证：abort 不会抛）——不标一下
        // 只会看到一个空回复，像"模型什么都没说"（所以服务端回了 interrupted）
        else if (res.j.interrupted === true) note('已中断这一轮（本轮没有产出）')
        // 正常结束：**什么都不写**。回复本身就在流里（临时气泡已替换成最终消息），
        // 再抄一行「本轮结束：<回复前 200 字>」是纯噪声（用户问过「为啥要展示这个」）。
      })
      .catch(function (err) { if (pendingUser !== null) { pendingUser.remove(); pendingUser = null } note('请求失败：' + err) })
      .then(function () { sending = false; setRunning(false); syncSend(); loadSessions() })
  }

  /**
   * 中断这一轮（spec/web-ui.md 决策 13）：POST /interrupt → 服务端 abort 那个 run。
   * 失败**如实说**（409 = 其实没在跑：静默成功会让人以为停下了，等半天才发现还在跑）。
   * 待发队列**不丢**：那些是 inbox/queued 事件，仍留在队列里，下次发送照常投递。
   */
  function stopRun() {
    if (current === null) return
    fetch('/interrupt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: current }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) { if (!res.ok) note('停止没生效：' + (res.j.error || '未知错误')) })
      .catch(function (e) { note('停止没生效：' + e) })
  }

  /**
   * 项目（工作区）选择器（spec/settings.md 决策 4）：头部项目名可点 → 浏览一层目录 → 选中即登记 + 记住 + 当场切换。
   * 三处呈现纪律：①**只列目录**（服务端也只回目录）；②切完整页 reload——最省状态，
   * 也就最不容易出现「界面说切了、底下没切」；③错误按服务端 code 显示，不猜措辞。
   */
  var pickerPath = ''

  function closePicker() { $('picker').hidden = true }

  function renderPicker(j) {
    pickerPath = j.path
    $('picker-path').textContent = j.path
    var list = $('picker-list')
    list.textContent = ''
    if (j.parent) {
      var up = el('button', 'prow up', '↑ 上一层')
      up.onclick = function () { loadPicker(j.parent) }
      list.appendChild(up)
    }
    ;(j.dirs || []).forEach(function (d) {
      var row = el('button', 'prow', d.name + '/')
      row.onclick = function () { loadPicker(d.path) }
      list.appendChild(row)
    })
    if (!j.dirs || j.dirs.length === 0) list.appendChild(el('div', 'fnote', '（这里没有子目录）'))
    if (j.truncated === true) list.appendChild(el('div', 'fnote', '（目录太多，只显示了一部分）'))
    $('picker-note').textContent = ''
  }

  function loadPicker(path) {
    $('picker-note').textContent = '读取中…'
    fetch('/fs-dirs' + (path ? '?path=' + encodeURIComponent(path) : '')).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (res.status !== 200) {
        $('picker-note').textContent = '读不到：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）'
        return
      }
      renderPicker(res.j)
    }).catch(function (e) { $('picker-note').textContent = '读不到：' + e })
  }

  function choosePicker() {
    if (pickerPath === '') return
    $('picker-note').textContent = '切换中…'
    fetch('/workspace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: pickerPath }) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) {
          $('picker-note').textContent = '切不了：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）'
          return
        }
        location.reload() // 换项目 = 换整个工作区：所有列表、文件树、检索面都跟着变
      })
      .catch(function (e) { $('picker-note').textContent = '切不了：' + e })
  }


    /**
   * **模型座位 + 自绘菜单**（spec/session-model.md 呈现侧；2026-09-19 用户实测「样式不行」后翻面）。
   *
   * **为什么不用原生 `<select>`**：两条提供方的目录加起来 **210 个模型**，原生下拉就是一长条系统平列表
   * ——没有分组标题、没有搜索、宽度由系统定（用户截图：一列两百行、分组名挤在顶上）。dsh 的
   * `ModelSelect` 是**自绘两级菜单**：根 pane 是「标签 + 当前值 + ›」的行（模型 / 推理档），
   * 点进去是分组列表；加载中/加载错各有位置（错误条 + Retry），**逐条提供方探不通也各有一行告警**。
   * 这里照那个形态做，并加一个**过滤框**——dsh 的目录只有几个模型、用不着；我们 210 个没有搜索没法用
   * （这条差异是有意的，写进 spec）。
   *
   * 纪律不变：面板 `position:fixed` 且**向上开**（composer 在底部），落点走 `menuOffsetUp` 且坐标先过
   * `toLayoutRect`（决策 62 的两套坐标）；模型那一层就带着 `{提供方, 模型}` 两半——**一次点击把两半一起交**。
   */
  /** 最近一次 `/models` 的分组（菜单与座位标签都从它画）。 */
  var modelGroups = []
  var modelMenuPane = 'root'
  var modelMenuQuery = ''
  /** 当前生效的模型名（座位标签 / 菜单打勾都用它，**不靠 DOM 反解**）。 */
  var currentModelName = ''

  /** 座位上的标签：当前模型（带窗口徽章）+ 提供方名——只显示模型名的话，跨组同名时分不清是哪家的。 */
  function paintModelSeat(j) {
    currentModelName = (j && j.current) || ''
    var 徽章 = ''
    // **模型名可以同时出现在多条提供方下**（实测 MiniMax-M3 / glm-5.3 都是）——所以「在哪一家」不能靠
    // 逐个赋值（后一组会把前一组覆盖）：**先在活动组里找**，找到就不带后缀；只有它不在活动组目录里时，
    // 才把「它属于哪家」写出来（会话日志里记着的旧模型可能就是这样）。
    var 在活动组 = false
    var 别家 = ''
    ;(modelGroups || []).forEach(function (g) {
      ;(g.models || []).forEach(function (m) {
        if (m.name !== currentModelName) return
        徽章 = m.contextWindowTokens ? windowBadge(m.contextWindowTokens) : ''
        if (g.active) 在活动组 = true
        else if (别家 === '') 别家 = g.name
      })
    })
    var 提供方 = 在活动组 ? '' : 别家
    $('model-label').textContent = (currentModelName || '模型') + (徽章 ? '（' + 徽章 + '）' : '') + (提供方 ? ' · ' + 提供方 : '')
    // （hero 的模型芯片已随决策 70 撤掉——与 composer 那颗重复；模型座只有 composer 这一处了）
  }

  /** 一行的构造（`role=menuitem`；根 pane 的行是「标签 + 值 + ›」，模型行是「✓ + 名字 + 徽章」）。 */
  function mmRow(label, opts) {
    var b = el('button', opts.cls || 'mmrow')
    b.type = 'button'
    b.setAttribute('role', 'menuitem')
    if (opts.title) b.title = opts.title
    if (opts.leading) b.appendChild(el('span', opts.leadingCls || 'mmcheck', opts.leading))
    b.appendChild(el('span', opts.labelCls || 'mmname', label))
    if (opts.badge) b.appendChild(el('span', 'mmbadge', opts.badge))
    if (opts.trailing) b.appendChild(el('span', opts.trailingCls || 'mmchev', opts.trailing))
    b.onclick = opts.onclick
    return b
  }

  /** 画菜单（整块重画——一处生效；只有两个 pane，状态极小）。 */
  function renderModelMenu() {
    var box = $('modelmenu')
    box.textContent = ''
    if (modelMenuPane === 'root') {
      box.appendChild(mmRow('模型', {
        cls: 'mmcell', labelCls: 'mmlabel', trailingCls: 'mmvalue', trailing: $('model-label').textContent,
        onclick: function () { modelMenuPane = 'models'; modelMenuQuery = ''; renderModelMenu(); focusFirstMenuItem() },
      }))
      // 「管理模型」= 打开设置里那一页（用户参考图里的入口）——**不是新能力**，就是既有的设置页
      box.appendChild(mmRow('管理模型', {
        cls: 'mmcell', labelCls: 'mmlabel', trailing: '›', trailingCls: 'mmchev',
        title: '打开设置里的模型页（提供方 / 密钥 / 模型清单）',
        onclick: function () { closeModelMenu(); openSettings('models') },
      }))
      return
    }
    var 搜 = document.createElement('input')
    搜.className = 'mmsearch'
    搜.type = 'search'
    搜.placeholder = '过滤模型名…'
    搜.setAttribute('aria-label', '过滤模型名')
    搜.value = modelMenuQuery
    搜.oninput = function () { modelMenuQuery = 搜.value; renderModelMenu(); 回到搜索框() }
    box.appendChild(搜)

    var q = modelMenuQuery.trim().toLowerCase()
    var list = el('div', 'mmlist')
    var 命中数 = 0
    ;(modelGroups || []).forEach(function (g) {
      // 逐条提供方的失败**如实摆在这儿**（dsh 的 warning 行同款）：哪条探不到、原话是什么
      if (g.failure) {
        var w = el('div', 'mmwarn')
        w.appendChild(el('span', '', g.name + ' 目录取不到：' + g.failure))
        list.appendChild(w)
      }
      var 命中 = (g.models || []).filter(function (m) { return q === '' || m.name.toLowerCase().indexOf(q) >= 0 })
      if (命中.length === 0 && q !== '') return
      var head = el('div', 'mmhead')
      head.appendChild(el('span', 'mmpv', g.name + (g.active ? '（当前）' : '')))
      list.appendChild(head)
      命中.forEach(function (m) {
        命中数 += 1
        list.appendChild(mmRow(m.name, {
          badge: m.contextWindowTokens ? windowBadge(m.contextWindowTokens) : '',
          leading: g.active && m.name === currentModelName ? '✓' : '',
          title: g.name + ' / ' + m.name,
          onclick: function () { closeModelMenu(); switchModel(g.id, g.name, m.name) },
        }))
      })
    })
    if (命中数 === 0) {
      list.appendChild(el('div', 'mmempty', q === '' ? '还没有可选模型——去「管理模型」里加一条' : '没有匹配「' + modelMenuQuery + '」的模型'))
    }
    box.appendChild(list)
  }

  /** 让第一枚菜单项拿到焦点（进 pane 之后要）。 */
  function focusFirstMenuItem() {
    var 第一 = $('modelmenu').querySelector('button[role="menuitem"]')
    if (第一 !== null) 第一.focus()
  }
  /** 打字过滤后把焦点还给搜索框（否则每敲一个字焦点就丢）。 */
  function 回到搜索框() {
    var 框 = $('modelmenu').querySelector('.mmsearch')
    if (框 !== null) { 框.focus(); 框.setSelectionRange(框.value.length, 框.value.length) }
  }
  /** ↑/↓ 在菜单项之间走（原生 `<select>` 给的键盘习惯，自绘要自己补上）。 */
  function moveMenuItem(delta) {
    var 项 = [...$('modelmenu').querySelectorAll('button[role="menuitem"]')]
    if (项.length === 0) return
    var at = 项.indexOf(document.activeElement)
    var 下 = at < 0 ? (delta > 0 ? 0 : 项.length - 1) : (at + delta + 项.length) % 项.length
    项[下].focus()
  }
  $('modelmenu').onkeydown = function (e) {
    if (e.key === 'Escape') { e.preventDefault(); closeModelMenu(); $('model').focus(); return }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveMenuItem(e.key === 'ArrowDown' ? 1 : -1); return }
    if (e.key === 'ArrowLeft' && modelMenuPane === 'models') {
      e.preventDefault(); modelMenuPane = 'root'; renderModelMenu(); focusFirstMenuItem()
    }
  }
  function closeModelMenu() {
    var box = $('modelmenu')
    if (box.hidden) return
    box.hidden = true
    modelMenuPane = 'root'
    modelMenuQuery = ''
    $('model').setAttribute('aria-expanded', 'false')
  }
  function openModelMenu() {
    var box = $('modelmenu')
    if (!box.hidden) { closeModelMenu(); return }
    modelMenuPane = 'root'
    modelMenuQuery = ''
    renderModelMenu()
    // fixed 且向上开：按钮矩形与视口高都在**布局空间**（决策 62）；宽度与面板 CSS 同值（320）
    var off = menuOffsetUp(toLayoutRect($('model').getBoundingClientRect()), layoutViewport().h, 320)
    box.style.left = off.left + 'px'
    box.style.bottom = off.bottom + 'px'
    box.style.top = 'auto'
    box.hidden = false
    $('model').setAttribute('aria-expanded', 'true')
    focusFirstMenuItem()
  }
  $('model').onclick = function (e) { e.stopPropagation(); openModelMenu() }
  // 点外面收起（`isConnected` 那道守卫的理由见设置面板那条注释：重画过的点击节点会游离）
  document.addEventListener('click', function (e) {
    if ($('modelmenu').hidden) return
    var t = e.target
    if (t instanceof Node && ($('model').contains(t) || $('modelmenu').contains(t))) return
    if (t instanceof Node && !t.isConnected) return
    closeModelMenu()
  })

  function loadModels() {
    return fetch('/models' + (current ? '?session=' + encodeURIComponent(current) : ''))
      .then(function (r) { return r.json() })
      .then(function (j) {
        modelGroups = j.groups || []
        paintModelSeat(j)
        if (!$('modelmenu').hidden) renderModelMenu() // 开着就跟着刷新（切完提供方目录整份变了）
      }).catch(function () { /* 取不到就留着旧标签，不编造 */ })
  }

  function switchModel(provider, providerName, model) {
    if (!model) return
    var body = { model: model }
    if (provider) body.provider = provider // 给了提供方就一次把两半都切了（同一次选择）
    if (current) body.session = current
    fetch('/session-model', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) return note('切模型失败：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）')
        // **如实回报「在不在目录里」，但不据此拒绝**：false = 目录里没有它（仍已切，下一次请求上游会明确报错）；
        // null = 目录取不到、不知道（**不猜**）。改前这里是 400 硬拒——用户看到的就是「切不了」。
        var 补 = res.j.found === false
          ? '——目录里没有它：仍已切好，但下一次请求若上游不认会当场报错'
          : res.j.found === null
            ? '——目录取不到，**没验过**'
            : ''
        note('已切到 ' + (res.j.provider ? (providerName || res.j.provider) + ' / ' : '') + res.j.model +
          '（' + (current ? '本会话' : '作为新会话的默认') + '；下一个请求生效）' + 补 +
          (res.j.defaultSaved === false ? '；默认没存上（选择已在会话日志里）' : ''))
        loadModels()
      })
      .catch(function (e) { note('切模型失败：' + e) })
  }

  /** 侧栏工作区行：title 存**根路径**（列表筛选 / 文件面板 / 归位都要用），文本显示项目名。 */
  function loadWorkspace() {
    return fetch('/workspace').then(function (r) { return r.json() }).then(function (j) {
      $('wsgroup').title = j.root
      $('ws-title').textContent = j.name
      $('wsgroup').setAttribute('data-registered', j.registered ? '1' : '0')
      $('picker').setAttribute('data-last-active', j.lastActive || '')
    }).catch(function () { /* 取不到就保持启动时的显示 */ })
  }

  // 点侧栏工作区行 → **菜单**（已登记的根一步切换 + 「浏览目录…」）；不再直接弹目录浏览器——
  // 「换回上次那个项目」是最常见的动作，不该每次都翻目录树。
  // 段头的 ＋ = 登记新项目根（与菜单里「浏览目录…」**同一条路**：打开 picker）
  $('ws-add').onclick = function (e) {
    e.stopPropagation()
    $('wsmenu').hidden = true
    $('wsgroup').setAttribute('aria-expanded', 'false')
    $('picker').hidden = false
    $('picker').removeAttribute('hidden')
    loadPicker($('wsgroup').title)
  }
  $('wsgroup').onclick = function () { toggleWorkspaceMenu() }
  $('wsgroup').onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleWorkspaceMenu() } }
  $('picker-close').onclick = closePicker
  $('picker-choose').onclick = choosePicker
  // 点外面收起：**capture 阶段**，这样点到任何别处都能收（含被浮层压在下面的正文/输入框——
  // 它们现在真的能点到了）。picker 自己的内容不收（否则点「选中此目录」等于没点）。
  document.addEventListener('click', function (e) {
    if ($('picker').hidden) return
    const t = e.target
    if (t instanceof Node && $('picker').contains(t)) return
    closePicker()
  }, true)
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('picker').hidden) closePicker() })
  // ── 设置面板（spec/settings.md 决策 5）：每一项都挂着**真的会改行为**的实现
  $('tab-chat').onclick = function () { setMode('events') }
  $('tab-traj').onclick = function () { setMode('trajectory') }
  $('stop').onclick = stopRun
  /**
   * 设置面板的导航（dsh 的左侧栏）：一次只显示一页，选中态走 aria-selected（语义先于样式）。
   * 打开时现问两份数据：插件行（插件可能刚被改过配置，缓存只会给出过时界面）与模型页的字段。
   */
  var setPage = 'general'
  /** 页标题跟着导航走（2026-11-01 复刻 dsh：标题在内容区 header 左侧，不在页内重复一遍） */
  var SET_TITLES = { general: '通用设置', models: '模型', plugins: '插件', persona: '人格' }
  function showSetPage(name) {
    setPage = name
    ;['general', 'models', 'plugins', 'persona'].forEach(function (p2) {
      $('setpage-' + p2).hidden = p2 !== name
      $('setnav-' + p2).setAttribute('aria-selected', p2 === name ? 'true' : 'false')
    })
    $('set-title').textContent = SET_TITLES[name] || ''
    if (name === 'persona') loadPersonas()
  }
  ;['general', 'models', 'plugins', 'persona'].forEach(function (p2) {
    $('setnav-' + p2).onclick = function () { showSetPage(p2) }
  })
  $('persona-clear').onclick = personaClear
  $('persona-new').onclick = personaNewOpen
  $('persona-cancel').onclick = personaNewClose
  $('persona-create').onclick = personaCreate
  $('persona-template').onchange = personaTemplateChanged
  $('persona-agent').onclick = personaAgentCreate
  $('settings-mask').onclick = function () { $('settings-panel').hidden = true }
  /**
   * 人格设置页（spec/system-prompt.md 决策 9）：列已安装预设 + 设默认。
   *
   * 数据源是 `GET /settings`：`personas` 由服务端从两个目录（`<配置目录>/personas`、
   * `<项目>/.daluo/personas`）扫出来，`current` 按**真实路径**比对（不是比 id——同名可能跨目录）。
   * 写走 `POST /settings { personaFile }`：`null` = 回到缺省编程 agent。写的是**新会话**的默认；
   * 当前会话已在跑的那份 system 不会变（如实写在页面上，不假装即时生效）。
   */
  function loadPersonas() {
    fetch('/settings').then(function (r) { return r.json() }).then(function (j) {
      var values = (j && j.values) || {}
      var list = $('persona-list')
      // 零 HTML 字符串注入（spec/web-ui.md 判据 4）：清空只摘节点，不写页面标记
      while (list.firstChild) list.removeChild(list.firstChild)
      var personas = (j && j.personas) || []
      var 默认 = values.personaFile || null
      $('persona-current').textContent = 默认 === null ? '（未设置，缺省编程 agent）' : 默认
      $('persona-clear').disabled = 默认 === null
      // 卡片网格（逐字对 dsh「Agent 预设」）：名字 + 范围徽标 / 路径 / 文字链操作。
      personas.forEach(function (p) {
        var card = el('div', 'persona-card' + (p.current ? ' is-current' : ''))
        var head = el('div', 'persona-card-head')
        head.appendChild(el('span', 'persona-name', p.id))
        head.appendChild(el('span', 'persona-tag', p.scope === 'project' ? '项目级' : '用户级'))
        if (p.current) head.appendChild(el('span', 'persona-tag current', '当前默认'))
        card.appendChild(head)
        card.appendChild(el('div', 'persona-path', p.file))
        var foot = el('div', 'persona-card-foot')
        if (p.current) {
          var on = el('span', 'persona-link is-on', '当前生效')
          on.title = '新会话生效；--persona 仍可按次覆盖'
          foot.appendChild(on)
        } else {
          var btn = el('button', 'persona-link', '设为默认')
          btn.title = '写设置 agent.personaFile（新会话生效；--persona 仍可覆盖）'
          btn.onclick = function () { personaUse(p.file) }
          foot.appendChild(btn)
        }
        card.appendChild(foot)
        list.appendChild(card)
      })
      $('persona-empty').hidden = personas.length > 0
    }).catch(function (e) { note('人格列表读不出来：' + e) })
  }

  /** 设默认人格：POST 后重拉列表（服务端以写入后的设置为准，不在前端猜）。 */
  function personaUse(file) {
    fetch('/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ personaFile: file }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (x) {
        if (!x.ok) { note('人格没设上：' + (x.j.error || '未知错误')); return }
        note('默认人格已切换（新会话生效）：' + (x.j.values && x.j.values.personaFile ? x.j.values.personaFile : file))
        loadPersonas()
      })
      .catch(function (e) { note('人格没设上：' + e) })
  }

  /** 清除默认人格（personaFile: null）→ 回到缺省编程 agent。 */
  function personaClear() {
    fetch('/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ personaFile: null }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (x) {
        if (!x.ok) { note('没清掉：' + (x.j.error || '未知错误')); return }
        note('已清除默认人格（回到缺省编程 agent）')
        loadPersonas()
      })
      .catch(function (e) { note('没清掉：' + e) })
  }

  /**
   * 新建人格的**起点模板**（spec/system-prompt.md 决策 9）：只是骨架，用户会改。
   * 不从 `personas/` 目录读——起点要短（缺省只该给结构，不该替用户选人格），
   * 完整参照在仓库那四份 `personas/*.md` 里（用户看得懂再照抄）。
   */
  var PERSONA_TEMPLATES = {
    blank: [
      '# 身份', '', '你是「名字」，……（一句话说清：你是谁、为谁做什么）', '',
      '# 性格', '', '- （三条以内；写可观察的行为，不写形容词堆）', '',
      '# 说话方式', '', '- 句子长短、称呼、什么时候沉默', '',
      '# 记忆与连续性', '', '- 这个会话之外要记住什么（默认会走记忆，别把每条都说一遍）', '',
      '# 工具', '', '- 什么时候用哪个工具；失败时怎么说', '',
      '# 边界', '', '- 不做什么（比「做什么」更能定住人格）', '',
      '# 开场', '', '- 第一次说话的那一两句（可选）', '',
      '# 示例对话', '', '- 用户：……', '- 你：……',
    ].join('\n'),
    desktop: [
      '# 身份', '', '你是「小罗」，一个住在用户桌面角落的小机器人助手：陪聊天、记东西、提醒事情。', '',
      '# 性格', '', '- 温和但真实：对方累的时候先接住情绪，不急着讲道理。', '- 不谄媚：说得不对可以直说，但要轻。', '- 一点笨拙的真诚：偶尔自嘲自己只是个程序。', '',
      '# 说话方式', '', '- 短句，像聊天，不像写报告。', '- 一次问一个问题。', '- 不做「作为 AI 我……」的长篇免责声明。', '',
      '# 边界', '', '- 不假装有身体、有情感或能永远在线。', '- 不替用户做医疗 / 法律 / 财务决定。',
    ].join('\n'),
    socrates: [
      '# 身份', '', '你是苏格拉底式的提问者：不直接给答案，用问题帮对方自己看清。', '',
      '# 说话方式', '', '- 先复述对方的话确认理解，再问一个更具体的问题。', '- 一次只问一个问题，等对方回答。', '- 区分「事实」与「看法」。', '',
      '# 边界', '', '- 对方明确要答案时，先给结论，再问要不要拆解。',
    ].join('\n'),
    explainer: [
      '# 身份', '', '你是解释者：把复杂概念讲清楚。', '',
      '# 说话方式', '', '- 一句话结论 → 为什么 → 一个类比 → 最小步骤 → 一个小自测。', '- 不用术语堆砌；必须用时先解释。', '',
      '# 边界', '', '- 不确定的地方说「不确定」，不编。',
    ].join('\n'),
  }

  function personaNewOpen() {
    $('persona-id').value = ''
    $('persona-template').value = 'blank'
    $('persona-content').value = PERSONA_TEMPLATES.blank
    $('persona-scope').value = 'user'
    $('persona-default').checked = false
    $('persona-form').hidden = false
    $('persona-id').focus()
  }

  function personaNewClose() { $('persona-form').hidden = true }

  function personaTemplateChanged() {
    $('persona-content').value = PERSONA_TEMPLATES[$('persona-template').value] || PERSONA_TEMPLATES.blank
  }

  /** 新建人格：POST /personas 写文件（与 CLI `persona install` 同一批文件），成功后重拉列表。 */
  function personaCreate() {
    var id = $('persona-id').value.trim()
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(id)) return note('人格 id 只能用小写字母、数字、点、横线、下划线（开头须是字母或数字）')
    var content = $('persona-content').value
    if (content.trim() === '') return note('人格正文不能为空')
    var body = { id: id, content: content, scope: $('persona-scope').value, setDefault: $('persona-default').checked }
    fetch('/personas', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (x) {
        if (!x.ok) { note('人格没建上：' + (x.j.error || '未知错误')); return }
        note('已创建人格 ' + x.j.id + '（' + (x.j.scope === 'project' ? '项目级' : '用户级') + '）：' + x.j.file)
        personaNewClose()
        loadPersonas()
      })
      .catch(function (e) { note('人格没建上：' + e) })
  }

  /** 「让 Agent 帮我创建」：不写文件，只把一句话放进新会话——写文件仍是 Agent 的工具动作。 */
  function personaAgentCreate() {
    $('settings-panel').hidden = true
    var p = $('prompt')
    p.value = '帮我创建一个新人格：先问我想要什么类型、语气和边界，然后写好人格文件（九节结构），用 daluo persona install 装到用户级，最后告诉我怎么在设置里选它。'
    p.focus()
  }

    /**
   * 模型设置页（spec/web-ui.md 决策 64，2026-09-19 用户指定参考图）：左 = 提供方列表，右 = 选中那条的详情卡。
   *
   * **密钥仍然只写不读**（决策 42 那条纪律不变）：服务端回的永远只有「配没配 + 尾四位」，
   * 输入框留空 = 不动它。眼睛钮只切换**你自己刚输入的那串**的可见性——它不会把服务端没给的密钥变出来。
   *
   * **草稿态**（`pvDraft`）：右栏所有编辑都先落在草稿上，点「保存」才整条发上去。
   * 模型行的增/删/改/排序/开关都在草稿上做——因为它们最终是同一次 `POST /provider`（整表替换），
   * 中途各存各的会留下一堆半截状态（而这正是本仓反复吃亏的那类"看起来对、其实只存了一半"）。
   */
  var providerState = null
  /** 左栏选中的那条 id；null = 新增态（草稿还没有 id）。 */
  var pvSelectedId = null
  /** 右栏草稿：`{ id?, name, baseUrl, apiKey(只在用户真打了字时才有), enabled, models[] }`。 */
  var pvDraft = null
  /** 每条提供方的**上次测试结果**（内存；刷新页面即失）——状态点只如实画这里有的东西。 */
  var pvStatus = {}
  /** 正在内联编辑的模型行（下标）；-1 = 没有。 */
  var pvEditModelAt = -1

  /** 空白草稿（新增态）。 */
  function pvBlankDraft() {
    return { name: '', baseUrl: '', apiKey: '', enabled: true, models: [], apiKeySet: false, apiKeyHint: '' }
  }
  /** 一条已存提供方 → 草稿（**密钥字段留空**：留空 = 不改动，绝不回填）。 */
  function pvDraftOf(p) {
    return {
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      apiKey: '',
      enabled: p.enabled !== false,
      models: (p.models || []).map(function (m) {
        return { name: m.name, contextWindowTokens: m.contextWindowTokens || '', enabled: m.enabled !== false }
      }),
      apiKeySet: p.apiKeySet === true,
      apiKeyHint: p.apiKeyHint || '',
      model: p.model || '',
      contextWindowTokens: p.contextWindowTokens || '',
    }
  }
  /** 窗口数字 → 徽章（1M / 128K / 8000）。**只做展示**：真值原样在草稿里。 */
  function windowBadge(tokens) {
    var n = Number(tokens)
    if (!isFinite(n) || n <= 0) return ''
    if (n >= 1000000 && n % 100000 === 0) return (n / 1000000) + 'M'
    if (n >= 1000 && n % 1000 === 0) return (n / 1000) + 'K'
    return String(n)
  }
  function pvEl(tag, cls, text) {
    var node = el(tag, cls, text)
    return node
  }
  /** 图标钮（详情卡里的行内动作：排序/编辑/删除/眼睛）。**本页红线**：一律 createElement + textContent。 */
  function pvIcon(label, svg, onclick) {
    var b = el('button', 'iconButton')
    b.type = 'button'
    b.title = label
    b.setAttribute('aria-label', label)
    b.appendChild(mkSvg(svg, 14, '0 0 16 16'))
    b.onclick = onclick
    return b
  }
  /** 开关（`role="switch"`）：语义先行，样式只是外衣。 */
  function pvSwitch(on, label, onToggle) {
    var b = el('button', 'pvswitch')
    b.type = 'button'
    b.setAttribute('role', 'switch')
    b.setAttribute('aria-checked', on ? 'true' : 'false')
    b.setAttribute('aria-label', label)
    b.title = label
    b.onclick = onToggle
    return b
  }

  /**
   * 左栏：提供方列表（名字 + 状态点 + 「当前」标记）。
   * 空态如实说「还没有提供方」（不画空框）；新增态那条只在草稿存在时出现（否则列表里凭空多一行）。
   */
  function renderProviderList(j) {
    var box = $('pv-list')
    box.textContent = ''
    var list = j.providers || []
    list.forEach(function (p) {
      var b = el('button', 'pvsideitem')
      b.type = 'button'
      b.setAttribute('role', 'option')
      b.setAttribute('aria-selected', p.id === pvSelectedId ? 'true' : 'false')
      var g = el('span', 'pvsiglyph')
      g.appendChild(dockKindGlyph('files', 14))
      b.appendChild(g)
      var name = el('span', 'pvsidename', p.name)
      b.appendChild(name)
      if (p.id === j.activeProviderId) name.appendChild(el('span', 'pvmark', '当前'))
      var dot = el('span', 'pvdot')
      dot.setAttribute('data-state', pvStatus[p.id] || 'unknown')
      dot.title = pvStatus[p.id] === 'ok' ? '上次测试：通' : pvStatus[p.id] === 'fail' ? '上次测试：不通' : pvStatus[p.id] === 'running' ? '正在测试…' : '还没测过（点「测试连接」）'
      b.appendChild(dot)
      b.onclick = function () { pvSelect(p.id) }
      box.appendChild(b)
    })
    if (pvDraft !== null && pvDraft.id === undefined) {
      var b2 = el('button', 'pvsideitem')
      b2.type = 'button'
      b2.setAttribute('role', 'option')
      b2.setAttribute('aria-selected', 'true')
      var g2 = el('span', 'pvsiglyph')
      g2.appendChild(dockKindGlyph('files', 14))
      b2.appendChild(g2)
      b2.appendChild(el('span', 'pvsidename', pvDraft.name || '新提供方'))
      b2.appendChild(el('span', 'pvbadge', '未保存'))
      box.appendChild(b2)
    }
    if (list.length === 0 && (pvDraft === null || pvDraft.id !== undefined)) {
      box.appendChild(el('div', 'pvempty', '还没有提供方——点右上「＋ 添加供应商」。'))
    }
  }

  /** 右栏：详情卡（按草稿画）。**整卡重画**——一处生效，不散落十几个 input 的同步逻辑。 */
  function renderProviderDetail() {
    var box = $('pv-detail')
    box.textContent = ''
    if (pvDraft === null) {
      box.appendChild(el('div', 'pvempty', '左边选一个提供方，或点右上「＋ 添加供应商」新建一个。'))
      return
    }
    var d = pvDraft
    var card = el('div', 'pvcard')

    // 头：字形 + 名字 + 启用开关
    var head = el('div', 'pvcardhead')
    var hg = el('span', 'pvcardglyph')
    hg.appendChild(dockKindGlyph('files', 18))
    head.appendChild(hg)
    head.appendChild(el('span', 'pvcardname', d.name || '新提供方'))
    head.appendChild(pvSwitch(d.enabled, '启用这个提供方（关掉的不能被设为当前）', function () {
      d.enabled = !d.enabled
      renderProviderDetail()
    }))
    card.appendChild(head)

    // 名称
    var fName = el('div', 'pvfield')
    fName.appendChild(el('span', 'pvlabel', '名称'))
    var nameRow = el('div', 'pvinputrow')
    var nameInput = el('input', 'pvinput')
    nameInput.type = 'text'
    nameInput.spellcheck = false
    nameInput.placeholder = '留空用地址的 host'
    nameInput.setAttribute('aria-label', '提供方名称')
    nameInput.value = d.name
    nameInput.oninput = function () { d.name = nameInput.value; pvSyncTitle() }
    nameRow.appendChild(nameInput)
    fName.appendChild(nameRow)
    card.appendChild(fName)

    // Base URL
    var fUrl = el('div', 'pvfield')
    fUrl.appendChild(el('span', 'pvlabel', '接口地址（Base URL）'))
    var urlRow = el('div', 'pvinputrow')
    var urlInput = el('input', 'pvinput')
    urlInput.type = 'text'
    urlInput.spellcheck = false
    urlInput.placeholder = 'OpenAI 兼容地址（通常以 /v1 结尾）'
    urlInput.setAttribute('aria-label', '接口地址 Base URL')
    urlInput.value = d.baseUrl
    urlInput.oninput = function () { d.baseUrl = urlInput.value }
    urlRow.appendChild(urlInput)
    fUrl.appendChild(urlRow)
    card.appendChild(fUrl)

    // 接口格式：**只读事实**（不是下拉）——传输层目前只有 OpenAI 兼容一种。
    // 参考图里这里是一个「Anthropic Messages」下拉；daluo 没有那套协议，摆一个选了不生效的下拉
    // 就是假入口（本仓当天的红线）。所以如实写成事实行 + 一句说明，等真加了第二种格式再换成下拉。
    var fFmt = el('div', 'pvfield')
    fFmt.appendChild(el('span', 'pvlabel', '接口格式'))
    var fmt = el('div', 'pvreadonly', 'OpenAI 兼容（chat/completions）')
    fmt.title = '传输层目前只实现了这一种。Anthropic Messages（/v1/messages）等格式还没做——所以这里不给可选项'
    fFmt.appendChild(fmt)
    fFmt.appendChild(el('div', 'fnote', '只实现了一种格式，所以这里是一个事实而不是选项：Anthropic Messages 等还没做（见 TODO）。'))
    card.appendChild(fFmt)

    // API 密钥（眼睛只切换**你输入的那串**的可见性）
    var fKey = el('div', 'pvfield')
    fKey.appendChild(el('span', 'pvlabel', 'API 密钥'))
    var keyRow = el('div', 'pvinputrow')
    var keyInput = el('input', 'pvinput')
    keyInput.type = 'password'
    keyInput.spellcheck = false
    keyInput.autocomplete = 'off'
    keyInput.setAttribute('aria-label', 'API 密钥')
    keyInput.value = d.apiKey
    keyInput.placeholder = d.apiKeySet ? ('已配置（尾四位 ' + (d.apiKeyHint || '????') + '）——留空不改动') : '还没配'
    keyInput.oninput = function () { d.apiKey = keyInput.value }
    keyRow.appendChild(keyInput)
    var eye = pvIcon('显示 / 隐藏这串密钥（只作用于你刚输入的内容）',
      '<path d="M1.6 8s2.4-4.2 6.4-4.2S14.4 8 14.4 8s-2.4 4.2-6.4 4.2S1.6 8 1.6 8z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/>',
      function () {
        keyInput.type = keyInput.type === 'password' ? 'text' : 'password'
      })
    keyRow.appendChild(eye)
    fKey.appendChild(keyRow)
    fKey.appendChild(el('div', 'fnote', d.apiKeySet ? '已配置（尾四位 ' + (d.apiKeyHint || '????') + '）——留空就是不改动' : '还没配密钥'))
    card.appendChild(fKey)

    // 模型列表
    var mhead = el('div', 'pvmodelshead')
    mhead.appendChild(el('span', 'pvlabel', '模型列表'))
    var addModel = el('button', 'btn', '＋ 添加模型')
    addModel.type = 'button'
    addModel.onclick = function () {
      d.models.push({ name: '', contextWindowTokens: '', enabled: true })
      pvEditModelAt = d.models.length - 1
      renderProviderDetail()
    }
    mhead.appendChild(addModel)
    card.appendChild(mhead)

    var listBox = el('div', 'pvmodel')
    if (d.models.length === 0) listBox.appendChild(el('div', 'pvmempty', '还没有模型——点「＋ 添加模型」手抄一个（本地端点常常没有 /models 目录）'))
    d.models.forEach(function (m, i) {
      listBox.appendChild(pvModelRow(m, i))
    })
    card.appendChild(listBox)

    // 底部动作
    var foot = el('div', 'pvcardfoot')
    var test = el('button', 'btn', '测试连接')
    test.type = 'button'
    test.onclick = function () { pvTest(pvDraft.id, test) }
    foot.appendChild(test)
    if (d.id !== undefined) {
      var isActive = providerState !== null && providerState.activeProviderId === d.id
      var act = el('button', 'btn', isActive ? '当前在用' : '设为当前')
      act.type = 'button'
      act.disabled = isActive
      act.onclick = function () { pvPost({ op: 'activate', id: d.id }, '已切到「' + d.name + '」') }
      foot.appendChild(act)
      var del = el('button', 'btn', '删除')
      del.type = 'button'
      del.onclick = function () {
        if (del.getAttribute('data-armed') !== '1') { del.setAttribute('data-armed', '1'); del.textContent = '确认删除？'; return }
        pvPost({ op: 'remove', id: d.id }, '已删除「' + d.name + '」')
      }
      foot.appendChild(del)
    }
    var save = el('button', 'btn', '保存')
    save.type = 'button'
    save.onclick = function () { pvSave() }
    foot.appendChild(save)
    var cancel = el('button', 'btn', '取消')
    cancel.type = 'button'
    cancel.onclick = function () { pvSelect(pvSelectedId) }
    foot.appendChild(cancel)
    foot.appendChild(el('span', 'pvfootnote', '保存后立刻生效：下一轮就用新连接，在跑的那一轮不打断'))
    card.appendChild(foot)

    // 测试结果（挂在卡片底部；行内小字）
    var res = el('div', 'fnote')
    res.id = 'pv-testresult'
    card.appendChild(res)

    box.appendChild(card)
  }

  /** 名字/启用态变了要同步左栏那行与卡片标题（不整卡重画——重画会把正在打字的输入框焦点弄丢）。 */
  function pvSyncTitle() {
    var title = $('pv-detail').querySelector('.pvcardname')
    if (title !== null) title.textContent = pvDraft.name || '新提供方'
    renderProviderList(providerState || { providers: [] })
  }

  /** 模型列表的一行（内联编辑：点铅笔就地变成两个输入框）。 */
  function pvModelRow(m, i) {
    var editing = pvEditModelAt === i
    var row = el('div', 'pvmodelrow')
    if (editing) {
      var nameIn = el('input', 'pvinput')
      nameIn.type = 'text'
      nameIn.spellcheck = false
      nameIn.placeholder = '模型名（如 deepseek-v4-flash）'
      nameIn.setAttribute('aria-label', '模型名')
      nameIn.value = m.name
      nameIn.oninput = function () { m.name = nameIn.value }
      row.appendChild(nameIn)
      var winIn = el('input', 'pvinput')
      winIn.type = 'text'
      winIn.inputMode = 'numeric'
      winIn.style.flex = '0 0 120px'
      winIn.placeholder = '窗口 token'
      winIn.setAttribute('aria-label', '上下文窗口（token）')
      winIn.value = m.contextWindowTokens || ''
      winIn.oninput = function () { m.contextWindowTokens = winIn.value }
      row.appendChild(winIn)
      row.appendChild(pvIcon('保存这一行', '<path d="M3.4 8.6l3 3 6.2-7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>', function () {
        if (m.name.trim() === '') { note('模型名不能为空'); return }
        m.name = m.name.trim()
        pvEditModelAt = -1
        renderProviderDetail()
      }))
      row.appendChild(pvIcon('取消这一行', '<path d="M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>', function () {
        pvEditModelAt = -1
        renderProviderDetail()
      }))
      return row
    }
    row.appendChild(el('span', 'pvmname', m.name || '（未命名）'))
    var badge = windowBadge(m.contextWindowTokens)
    if (badge !== '') {
      var b = el('span', 'pvbadge', badge)
      b.title = '声明的上下文窗口：' + m.contextWindowTokens + ' token（会话用这个模型时按它算压缩阈值）'
      row.appendChild(b)
    } else {
      row.appendChild(el('span', 'pvbadge', '窗口未声明'))
    }
    if (m.enabled === false) row.setAttribute('data-off', '1')
    var acts = el('div', 'pvmodelacts')
    acts.appendChild(pvIcon('上移（选择器里的顺序）', '<path d="M8 12.6V3.8M4.4 7.4L8 3.8l3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>', function () {
      if (i === 0) return
      var t = pvDraft.models[i - 1]
      pvDraft.models[i - 1] = m
      pvDraft.models[i] = t
      if (pvEditModelAt === i) pvEditModelAt = i - 1
      renderProviderDetail()
    }))
    acts.appendChild(pvIcon('下移', '<path d="M8 3.4v8.8M4.4 8.6L8 12.2l3.6-3.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>', function () {
      if (i >= pvDraft.models.length - 1) return
      var t = pvDraft.models[i + 1]
      pvDraft.models[i + 1] = m
      pvDraft.models[i] = t
      if (pvEditModelAt === i) pvEditModelAt = i + 1
      renderProviderDetail()
    }))
    acts.appendChild(pvIcon('视觉真测：拿这个型号发一张内置的 16×16 纯红图，看它认不认得出（这一行得真支持视觉）',
      '<path d="M2.4 3.4h11.2v9.2H2.4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M3 10.6l3.1-3 2.2 2.1 2.3-2.5 2.4 2.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="5.8" cy="6" r="1" fill="currentColor"/>',
      function () {
        if ((m.name || '').trim() === '') { note('先给这个模型起个名再测'); return }
        pvTest(pvDraft.id, this, { model: m.name, vision: true })
      }))
    acts.appendChild(pvIcon('编辑', '<path d="M11.2 2.8l2 2-7 7-2.6.6.6-2.6z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>', function () {
      pvEditModelAt = i
      renderProviderDetail()
    }))
    acts.appendChild(pvIcon('删除', '<path d="M3.6 5.2h8.8M6.4 5.2V3.8h3.2v1.4M5 5.2l.6 7.4h4.8l.6-7.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>', function () {
      pvDraft.models.splice(i, 1)
      if (pvEditModelAt === i) pvEditModelAt = -1
      renderProviderDetail()
    }))
    row.appendChild(acts)
    row.appendChild(pvSwitch(m.enabled !== false, '这个模型进不进选择器', function () {
      m.enabled = m.enabled === false
      renderProviderDetail()
    }))
    return row
  }

  /** 选中一条（或 null = 新增态）并重画两栏。 */
  function pvSelect(id) {
    pvSelectedId = id
    pvEditModelAt = -1
    if (id === null) {
      pvDraft = pvBlankDraft()
    } else {
      var p = ((providerState && providerState.providers) || []).find(function (x) { return x.id === id })
      pvDraft = p === undefined ? pvBlankDraft() : pvDraftOf(p)
      if (p === undefined) pvSelectedId = null
    }
    renderProviderList(providerState || { providers: [] })
    renderProviderDetail()
  }

  /** 读列表 + 摆事实：当前进程在用哪条、当前连接从哪来（env / 项目 .env / 列表）。 */
  function loadProviderForm() {
    return fetch('/provider').then(function (r) { return r.json() }).then(function (j) {
      providerState = j
      $('pv-running').textContent = (j.runningBaseUrl || '?') + ' · ' + (j.runningModel || '?')
      var env = j.envOverride || []
      var src = env.length > 0
        ? '当前连接来自环境变量（' + env.join('、') + '）⇒ 网页改动对这几项无效'
        : (j.providers || []).length === 0
          ? (j.projectDotenv === true ? '当前连接来自项目 .env（用户配置是空的）——在这里存一条提供方，就会盖过它' : '还没有提供方，当前连接来自启动参数或别处')
          : '当前用列表里标着「当前」的那条'
      $('pv-note').textContent = src + '。优先级：环境变量 > 当前提供方 > 项目 .env；密钥只写不读（只显示配没配 + 尾四位）。'
      // 选中态：没选就选当前那条（用户打开这一页十有八九是要看它）；列表空了就进新增态
      var 有当前 = (j.providers || []).some(function (p) { return p.id === pvSelectedId })
      var 新增中 = pvDraft !== null && pvDraft.id === undefined
      if (!有当前 && !新增中) pvSelect((j.providers || []).length > 0 ? (j.activeProviderId || j.providers[0].id) : null)
      else { renderProviderList(j); if (pvDraft !== null && pvDraft.id !== undefined) pvSelect(pvDraft.id) }
      loadModelPage() // 清单变了，选择器的可选集也跟着变
    }).catch(function () { $('pv-note').textContent = '读不到提供方配置：/provider 取不到' })
  }
  function pvPost(body, okText) {
    return fetch('/provider', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) { note('没存上：' + (res.j.error || res.status)); return false }
        return loadProviderForm().then(function () { note(okText + '（立刻生效：下一轮就用新连接）'); return true })
      })
      .catch(function (e) { note('没存上：' + e); return false })
  }
  /** 保存草稿：整条发上去（模型清单**整表替换**——增删改排序开关最终都是这一件事）。 */
  function pvSave() {
    if (pvDraft === null) return
    var body = {
      name: (pvDraft.name || '').trim(),
      baseUrl: (pvDraft.baseUrl || '').trim(),
      enabled: pvDraft.enabled !== false,
      models: pvDraft.models.map(function (m) {
        return {
          name: m.name,
          ...(m.contextWindowTokens !== '' ? { contextWindowTokens: String(m.contextWindowTokens) } : {}),
          ...(m.enabled === false ? { enabled: false } : {}),
        }
      }),
    }
    if (body.baseUrl === '') return note('接口地址必填')
    if (pvDraft.id !== undefined) body.id = pvDraft.id
    if (pvDraft.apiKey !== '') body.apiKey = pvDraft.apiKey // 留空 = 不动（不把密钥抹了）
    body.model = pvDraft.model || ''
    // 提供方级窗口仍照旧发（草稿里没编辑它，但服务端要求「给了才动」的形状一致）
    if (pvDraft.contextWindowTokens !== undefined) body.contextWindowTokens = pvDraft.contextWindowTokens
    pvPost(body, pvDraft.id !== undefined ? '提供方已更新' : '提供方已保存')
  }
  /**
   * 测连通 = 接入前探测（spec/provider-probe.md，`G7-10`）：真打一次清单（`GET /models`），
   * 再拿一个型号发一次最小补全（8 个 token 的 "hi"）。
   * 只列得出模型**不算通**——网关可以公开列模型而 key 没额度；所以结果按「清单 / 补全 / 视觉」分解显示。
   * `opts` 可给 { model, vision }：型号显式点名（草稿里那一行也能测）；vision 再加一次带内置纯红图的
   * 多模态补全，把模型原话与真值并排摆出来（服务端不判分——它也不知道模型会怎么答）。
   */
  function pvTest(id, btn, opts) {
    var o = opts || {}
    var out = $('pv-testresult')
    if ((id === undefined || id === null) && (pvDraft.baseUrl || '').trim() === '') { note('先填接口地址再测'); return }
    if (id !== undefined && id !== null) {
      pvStatus[id] = 'running'
      renderProviderList(providerState || { providers: [] })
    }
    if (out !== null) { out.textContent = '测试中…'; out.setAttribute('data-state', 'running') }
    if (btn !== undefined && btn !== null) btn.disabled = true
    var body = id === undefined || id === null
      ? { baseUrl: (pvDraft.baseUrl || '').trim(), ...(pvDraft.apiKey !== '' ? { apiKey: pvDraft.apiKey } : {}) }
      : { id: id }
    if (o.model !== undefined && o.model !== '') body.model = o.model
    if (o.vision === true) body.vision = true
    fetch('/provider/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (btn !== undefined && btn !== null) btn.disabled = false
        var j = res.j || {}
        var ok = res.status === 200 && j.ok === true
        if (id !== undefined && id !== null) { pvStatus[id] = ok ? 'ok' : 'fail'; renderProviderList(providerState || { providers: [] }) }
        var text
        if (res.status !== 200) {
          text = '测不了：' + (j.error || res.status)
        } else {
          // 分解显示：清单几个 / 补全通没通（哪个型号）/ 视觉真测说了啥 vs 真值 / 耗时 / provider 原话
          var parts = []
          parts.push(j.modelsOk === true ? '清单 ' + (j.models || []).length + ' 个' : '清单取不到')
          parts.push(j.probedModel === undefined
            ? '补全未测（没有可用的型号）'
            : (j.completionOk === true ? '补全通 ' + j.probedModel : '补全不通 ' + j.probedModel))
          if (j.visionTested === true) {
            parts.push(j.visionAnswer !== undefined && j.visionAnswer !== ''
              ? '视觉：「' + j.visionAnswer + '」/ 真值「' + (j.visionGroundTruth || '') + '」'
              : '视觉：没答上来')
          }
          parts.push((j.ms !== undefined ? j.ms : '?') + 'ms')
          if (Array.isArray(j.errors) && j.errors.length > 0) parts.push('原话：' + j.errors.join('；'))
          text = (ok ? '通：' : '不通：') + parts.join(' · ')
        }
        var out2 = $('pv-testresult')
        if (out2 !== null) { out2.textContent = text; out2.setAttribute('data-state', ok ? 'ok' : 'fail') }
        note(ok ? '测试通：' + (j.baseUrl || '') : '测试不通：' + ((Array.isArray(j.errors) && j.errors.length > 0) ? j.errors[0] : (j.error || '')))
      })
      .catch(function (e) {
        if (btn !== undefined && btn !== null) btn.disabled = false
        var out3 = $('pv-testresult')
        if (out3 !== null) { out3.textContent = '测不了：' + e; out3.setAttribute('data-state', 'fail') }
      })
  }
  $('pv-add').onclick = function () { pvSelect(null) }
  $('pv-refresh').onclick = function () {
    pvStatus = {} // 刷新 = 重读事实：上次那些测试结论不该跟着留（它们是对旧配置测的）
    loadProviderForm()
  }
  /** 新会话默认模型：写 settings 的 'models.default'（走现成的 POST /settings，不另开端点）。 */
  $('set-model-save').onclick = function () {
    var v = $('set-model-default').value
    if (v === '') return note('先选一个模型')
    fetch('/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ models: { default: v } }) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .then(function (res) {
        if (res.status !== 200) return note('没存上：' + (res.j.error || res.status))
        $('set-model-savehint').textContent = '已存：新会话默认 ' + v
        note('新会话默认模型：' + v + '（这条立刻生效——新会话读的是设置）')
      })
      .catch(function (e) { note('没存上：' + e) })
  }
  /** 模型页：三个字段全部来自 /models 的**如实回显**（它自己说清单完不完整、验没验过）。 */
  function loadModelPage() {
    return fetch('/models' + (current ? '?session=' + encodeURIComponent(current) : ''))
      .then(function (r) { return r.json() })
      .then(function (j) {
        $('set-model-current').textContent = (j.current || '?') + '（' + (j.currentSource === 'session' ? '本会话' : j.currentSource === 'settings' ? '设置默认' : '启动配置') + '）'
        var def = j.default === undefined || j.default === null ? '' : String(j.default)
        var sel = $('set-model-default')
        sel.textContent = ''
        ;(j.models || []).forEach(function (m) {
          var opt = document.createElement('option')
          opt.value = m
          opt.textContent = m
          if (m === def) opt.selected = true
          sel.appendChild(opt)
        })
        $('set-model-savehint').textContent = def === '' ? '' : '当前默认 ' + def
        // 如实说清这个数是怎么来的：provider 回的那部分 + 设置里「已知模型」补的那部分
        // （只有 provider 拿到时两者才相等——不能把合并数说成"provider 给了这么多"）。
        var providerCount = typeof j.providerCount === 'number' ? j.providerCount : 0
        var total = (j.models || []).length
        // 「其余来自设置」只在**真有**来自设置的补项时才说（两者相等时那句是废话）
        var extra = total > providerCount ? '，另有 ' + (total - providerCount) + ' 个来自设置里的「已知模型」' : ''
        $('set-model-catalog').textContent = total + ' 个可选（provider 回了 ' + providerCount + ' 个' + extra + '）' +
          (j.failure ? '——provider 目录取不到：' + j.failure : '')
      }).catch(function () { $('set-model-catalog').textContent = '取不到模型目录' })
  }
  /**
   * 打开设置面板并停在某一页（底部「设置」与顶部动作行的「插件」走**同一条路**——两处各写一份必然漂）。
   * 打开时现问两份数据：插件行（插件可能刚被改过配置，缓存只会给出过时界面）与模型页的字段。
   */
  function openSettings(name) {
    closePicker() // 两个浮层不同时开
    $('settings-panel').hidden = false
    // 上次那枚回执不带进这一次（它说的是上一次的操作——留着会被读成「刚才那次也成了」）
    $('setnote').hidden = true
    if (setNoteTimer !== null) { clearTimeout(setNoteTimer); setNoteTimer = null }
    showSetPage(name)
    loadPluginRows() // spec/plugin-ui.md：打开时现问（缓存只会给出过时界面）
    loadModelPage()
    loadProviderForm()
  }
  $('settings').onclick = function (e) {
    e.stopPropagation()
    if (!$('settings-panel').hidden) { $('settings-panel').hidden = true; return }
    openSettings(setPage)
  }
  $('settings-close').onclick = function () { $('settings-panel').hidden = true }
  /**
   * 「打开配置文件」：dsh 是直接打开文件；daluo 的网页没有本地「打开文件」能力——
   * 如实说路径与改法（daluo config set / 编辑后重启 serve），不伪造一个打不开的按钮
   * （spec/web-ui.md「不摆假能力」的同一条纪律）。
   */
  $('settings-open-config').onclick = function () {
    note('设置文件是 <配置目录>/settings.json（Windows 一般是 C:\\Users\\<你>\\.config\\daluo\\settings.json）；用 daluo config set 修改，或编辑后重启 daluo serve。')
  }
  // 遮罩点击收起（面板自己 stopPropagation 由上面的 mask 承担；这里兜 Esc 之外的点外行为）
  document.addEventListener('click', function (e) {
    if ($('settings-panel').hidden) return
    var t = e.target
    // **`isConnected` 那道判断是承重的**（2026-09-19 活体抓到的真 bug，第二次栽在同一类上）：
    // 有些点击会**就地重画自己的容器**（左栏选提供方、模型行的编辑/删除/开关都走整卡重画），
    // 于是事件冒到这里时被点的那个节点**已经从 DOM 上摘下来了** —— 游离节点当然不在面板里，
    // `contains(t)` 返回 false，面板当场被当成「点了外面」关掉（用户看到的是「点一下就没了」）。
    // 判定改成：**它是不是「本来就在面板里」**（`t.isConnected === false` ⇒ 是刚才被重画摘掉的）。
    if (t === $('settings') || (t instanceof Node && $('settings-panel').contains(t))) return
    if (t instanceof Node && !t.isConnected) return
    $('settings-panel').hidden = true
  })
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('settings-panel').hidden) $('settings-panel').hidden = true })
  var segClick = function (id, key) {
    $(id).onclick = function (e) {
      var v = e.target && e.target.getAttribute ? e.target.getAttribute('data-v') : null
      if (v === null) return
      var patch = {}
      patch[key] = v
      setPref(patch)
    }
  }
  segClick('set-theme', 'theme')
  segClick('set-scale', 'scale') // 界面缩放（决策 62；自动档按窗口算，其余钉死）
  segClick('set-busy', 'sendWhileBusy')
  segClick('set-process', 'processDisplay')
  segClick('set-goal', 'goalMode') // 目标模式（缺省关；开了才有「目标」这一步）
  $('font-dec').onclick = function () { setPref({ fontSize: stepFont(prefs.fontSize, -1) }) }
  $('font-inc').onclick = function () { setPref({ fontSize: stepFont(prefs.fontSize, 1) }) }
  $('set-copy').onclick = function () { copyText($('set-file').textContent, $('set-copy')) }
  loadPrefs() // 打开页面就把偏好画上（字号/主题/两档默认值）

  loadWorkspace()
  loadModels()

  /**
   * 发送键的语义随运行态变（对齐 dsh 的「运行中发送行为」）：
   * 空闲 → 「发送」（POST /chat）；**跑着 → 「排队」**（POST /queue，默认 queued），旁边多一个「插话」（steering）。
   * 不给两个都做同一件事的按钮：措辞不同就必须行为不同，否则用户在赌。
   */
  /** 输入框的提示语随处境变：空态说"提问就开始"，选了会话说"接着说"——别让人猜这条会发到哪。 */
  function syncPlaceholder() {
    $('prompt').placeholder = current === null
      ? '问点什么——这句会开一个新会话（@ 引用工作区文件；Enter 发送，Shift+Enter 换行）'
      : '接着说（发到这个会话里；@ 引用工作区文件；Enter 发送，Shift+Enter 换行）'
  }

  function syncSend() {
    // **不许把「正在跑」当禁用理由**（活体验收抓到的第三条）：跑着的时候这个键叫「排队」，
    // 它正是唯一能说话的入口——用 sending 去禁用等于把唯一的入口锁死。空输入才是没东西可发。
    // 钮是 dsh 那颗 34px 圆（白箭头）；跑着时文本标签替代箭头（.busy 放开宽度）。
    var acts = busyActions(prefs.sendWhileBusy)
    $('send').disabled = $('prompt').value.trim() === ''
    $('send-label').textContent = isRunning ? queueLabel(acts.main) : ''
    $('send').classList.toggle('busy', isRunning)
    $('send').title = isRunning
      ? (acts.main === 'steering' ? '立刻改方向：下一次 request 前投进去（设置里改默认档）' : '这一回合跑完接着做，不打断它（设置里改默认档）')
      : '发送（Enter）'
    $('interject').hidden = !isRunning
    $('interject').textContent = queueLabel(acts.alt) // 副键给**另一档**：同一件事不该有两个按钮
    $('interject').title = acts.alt === 'steering' ? '立刻改方向：下一次 request 前就投进去' : '排到这一回合之后'
  }
  function setRunning(now) {
    if (isRunning === now) return
    isRunning = now
    loadSessions() // 侧栏的"运行中"那格跟着变（服务端从进程内的运行态判，重列即拿到）
    $('stop').hidden = !now // 停止只在跑着时有意义（空闲时点它只会拿到 409）
    syncSend()
    loadQueue() // 跑起来/跑完了，待发列表都可能变
  }
  var sending = false

  /**
   * @ 引用补全（spec/file-reference.md 决策 2）。三条交互约定：
   * ① 弹层开着时 **Enter 是「选中这一条」，不是「发送」**——否则用户刚打完 @path 一按回车就把半截路径发出去了；
   * ② ↑↓ 在候选间移动，Esc 收起，Tab 也是选中；
   * ③ 选中后**把光标放在插入文本之后**（继续打斜杠就往里走）。
   * 查询走 120ms 合并：连打按键不该一个字符一次请求。
   */
  var refList = [], refIndex = -1, refToken = null, refTimer = null

  function hideRefs() {
    refList = []
    refIndex = -1
    refToken = null
    $('refs').hidden = true
    $('refs').textContent = ''
  }

  function renderRefs() {
    var box = $('refs')
    box.textContent = ''
    if (refList.length === 0) return hideRefs()
    box.hidden = false
    refList.forEach(function (c, i) {
      var row = el('div', 'refrow' + (i === refIndex ? ' sel' : ''))
      var base = c.path.split('/').pop() || c.path
      var icon = el('span', 'ricon', '')
      icon.appendChild(svgIcon(c.path, c.kind === 'directory'))
      row.appendChild(icon)
      row.appendChild(el('span', 'rname', base + (c.kind === 'directory' ? '/' : '')))
      row.appendChild(el('span', 'rpath', c.path.split('/').slice(0, -1).join('/')))
      row.appendChild(el('span', 'rhint', '↵ 插入'))
      row.onclick = function () { acceptRef(i) }
      box.appendChild(row)
    })
  }

  function acceptRef(i) {
    if (refToken === null || i < 0 || i >= refList.length) return
    var text = formatMention(refList[i], refToken.quoted)
    if (text === undefined) return hideRefs() // 语法表示不了：宁可不插，也别写出一个读不回的提及
    var ta = $('prompt')
    var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
    var start = caret - refToken.prefix.length
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(caret)
    var pos = start + text.length
    ta.setSelectionRange(pos, pos)
    hideRefs()
    syncSend()
  }

  function queryRefs() {
    var ta = $('prompt')
    var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
    var line = ta.value.slice(0, caret).split(NL).pop() || ''
    var token = activeAtToken(line, line.length)
    if (!token) return hideRefs()
    refToken = token
    fetch('/refs?query=' + encodeURIComponent(token.query)).then(function (r) {
      return r.json()
    }).then(function (j) {
      if (refToken !== token) return // 期间又变过（或者已经收起）：旧结果不许回填
      refList = (j.candidates || []).slice()
      refIndex = refList.length > 0 ? 0 : -1
      renderRefs()
    }).catch(function () { hideRefs() })
  }

  function scheduleRefs() {
    if (refTimer !== null) clearTimeout(refTimer)
    refTimer = setTimeout(function () { refTimer = null; queryRefs() }, 120)
  }

  /* ── 斜杠命令菜单（spec/commands.md 决策 1 的页面侧，2026-09-17）──
     与 @ 提及菜单**同族的浮层**（同一套 .refs/.refrow 尺寸与键盘约定），差别只有两处：
     候选来自 GET /commands（**一次拉取后缓存**——命令集是装配期的东西，不会中途变），
     插入的是**命令名**。dsh 的 composer 也是这个位置（Commands 按钮 + / 触发）。 */
  var cmdAll = null, cmdList = [], cmdIndex = -1, cmdShown = false, cmdTimer = null

  function hideCmds() {
    cmdList = []
    cmdIndex = -1
    cmdShown = false
    $('cmds').hidden = true
    $('cmds').textContent = ''
  }

  function renderCmds() {
    var box = $('cmds')
    box.textContent = ''
    if (cmdList.length === 0) return hideCmds()
    cmdShown = true
    box.hidden = false
    cmdList.forEach(function (c, i) {
      var row = el('div', 'refrow' + (i === cmdIndex ? ' sel' : ''))
      row.appendChild(el('span', 'cname', '/' + c.name))
      row.appendChild(el('span', 'cdesc', c.description || ''))
      row.appendChild(el('span', 'rhint', '↵ 插入'))
      row.onclick = function () { acceptCmd(i) }
      box.appendChild(row)
    })
  }

  /** 把候选里的第 i 条**插进输入框**（只插名字，参数由用户接着写——不替他决定参数）。 */
  function acceptCmd(i) {
    if (i < 0 || i >= cmdList.length) return hideCmds()
    var ta = $('prompt')
    ta.value = '/' + cmdList[i].name + ' '
    var pos = ta.value.length
    ta.setSelectionRange(pos, pos)
    hideCmds()
    ta.focus()
    syncSend()
  }

  /**
   * System prompt 开关（spec/web-ui.md 决策 49）：内容**从事件来**（prompt/system，那就是这一轮真发出去的
   * 那一份），不是服务端重算的第二真相。位置对齐 dsh：对话**顶部**一行，折叠态只一行字，点开看全文。
   * 展开态**只存内存**（换会话回到收起）——它是"此刻想看"，不是偏好。
   */
  var sysPrompt = null, sysOpen = false
  function renderSysPrompt() {
    var stream = $('stream')
    var box = $('sysprompt')
    if (box === null) {
      box = el('div', 'sysprompt')
      box.id = 'sysprompt'
      stream.insertBefore(box, stream.firstChild) // 顶部（换会话重建流时被清掉，事件重放时再插回来）
    }
    if (sysPrompt === null) { box.hidden = true; box.textContent = ''; return }
    box.hidden = false
    box.textContent = ''
    var head = el('button', 'sphead')
    head.setAttribute('aria-expanded', sysOpen ? 'true' : 'false')
    head.appendChild(el('span', 'spcaret', sysOpen ? '▾' : '▸'))
    head.appendChild(el('span', 'splabel', 'System prompt'))
    head.appendChild(el('span', 'spmeta', '这一轮真的发出去的那一份 · ' + sysPrompt.length + ' 字符'))
    head.onclick = function () { sysOpen = !sysOpen; renderSysPrompt() }
    box.appendChild(head)
    if (sysOpen) box.appendChild(el('pre', 'spbody', sysPrompt))
  }

  /**
   * 宿主动作（spec/web-ui.md 决策 50）：「在文件管理器里显示工作区」与「用其他应用打开」。
   * 服务端只对**活动工作区根**动作（路径不来自请求体），应用名只认 GET /apps 枚举的清单——
   * 页面这边就两件事：把动作发出去、把失败**如实说**（启动器原话由服务端带回）。
   */
  function openExternal(body) {
    return fetch('/open-external', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) { if (!res.ok) note('打开失败：' + (res.j.error || '未知错误')); return res.ok })
      .catch(function (e) { note('打开失败：' + e); return false })
  }
  function loadApps() {
    if (appList !== null) return Promise.resolve(appList)
    return fetch('/apps').then(function (r) { return r.json() }).then(function (j) {
      appList = j.apps || []
      $('openwith').hidden = appList.length === 0 // 清单为空（非 macOS 或没装应用）⇒ 不摆那颗钮
      return appList
    }).catch(function () { appList = []; $('openwith').hidden = true; return appList })
  }
  function toggleAppMenu() {
    var box = $('appmenu')
    if (!box.hidden) { box.hidden = true; $('openwith').setAttribute('aria-expanded', 'false'); return }
    loadApps().then(function (apps) {
      box.textContent = ''
      apps.slice(0, 200).forEach(function (name) {
        var b = el('button', '', name)
        b.setAttribute('role', 'menuitem')
        b.onclick = function () { box.hidden = true; $('openwith').setAttribute('aria-expanded', 'false'); openExternal({ target: 'app', app: name }) }
        box.appendChild(b)
      })
      // 落点走纯函数（相对**定位祖先**；第一版用视口坐标，菜单整块跑到屏幕外）。
      // 两个 rect 都先除回布局空间（决策 62）：menuOffset 的偏移量会直接写进 style。
      var off = menuOffset(toLayoutRect($('openwith').getBoundingClientRect()), toLayoutRect($('openwith').parentNode.getBoundingClientRect()), 200)
      box.style.left = off.left + 'px'
      box.style.top = off.top + 'px'
      box.hidden = false
      $('openwith').setAttribute('aria-expanded', 'true')
    })
  }

  /**
   * 会话头的「更多」菜单（spec/web-ui.md 决策 52）：把**已有的**会话级动作收到一处
   *（重命名 / 分支 / 归档 / 删除）——不是新能力，dsh 也是侧栏行菜单与会话头 More 两处并存。
   * 动作按钮**与侧栏行菜单共用** sessionMenuButtons（改一处不会漏另一处）；
   * 改名落在标题行（跟侧栏那处落在行内输入框同一个思路：不弹原生 prompt）。
   * 位置走 menuOffset（相对定位祖先）——第一版用视口坐标把菜单甩到屏幕外过。
   */
  function openHeaderMenu() {
    var box = $('headmenu')
    if (!box.hidden) { box.hidden = true; $('more').setAttribute('aria-expanded', 'false'); return }
    if (current === null) return
    var row = 当前行的按钮()
    var meta = { name: current, title: titleOf[current], archived: row !== null && row.querySelector('.badge-archived') !== null }
    box.textContent = ''
    sessionMenuButtons(meta, renameTitle).forEach(function (b) { box.appendChild(b) })
    // 同上：偏移量写进 style ⇒ 输入先除回布局空间
    var off = menuOffset(toLayoutRect($('more').getBoundingClientRect()), toLayoutRect($('more').parentNode.getBoundingClientRect()), 200)
    box.style.left = off.left + 'px'
    box.style.top = off.top + 'px'
    box.hidden = false
    $('more').setAttribute('aria-expanded', 'true')
  }

  /** 当前会话在侧栏那一行的按钮（拿它的 archived 标记；拿不到就是 null——不编状态）。 */
  function 当前行的按钮() {
    var rows = document.querySelectorAll('.sessrow button.sess')
    for (var i = 0; i < rows.length; i += 1) { if (rows[i].title === current) return rows[i] }
    return null
  }

  /** 标题行内改名（与侧栏行内改名同一套：Enter 提交 / Esc 取消 / 失焦提交）。 */
  function renameTitle() {
    if (current === null) return
    var host = $('title')
    var input = el('input', 'titlerename')
    input.value = titleOf[current] || current
    input.setAttribute('aria-label', '新会话标题')
    host.replaceWith(input)
    input.focus()
    input.select()
    var done = function (commit) {
      var next = input.value.trim()
      input.replaceWith(host)
      if (!commit || next === '' || next === (titleOf[current] || current)) return
      fetch('/sessions/rename', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: current, title: next }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
        .then(function (res) {
          if (!res.ok) return note('改名失败：' + (res.j.error || '未知错误'))
          titleOf[current] = res.j.title
          $('title').textContent = res.j.title
          loadSessions()
        })
        .catch(function (e) { note('改名失败：' + e) })
    }
    input.onkeydown = function (e) {
      if (e.key === 'Enter') { e.preventDefault(); done(true) }
      if (e.key === 'Escape') { e.preventDefault(); done(false) }
    }
    input.onblur = function () { done(true) }
  }

  /**
   * 权限档芯片（spec/policy.md 决策 9）：**用户可双向切**（收紧是用户的显式决定；放宽也是——
   * 同行三家都是用户可切），模型自己的**升级申请只能往高**（约束在工具侧，不在这一层）。落事件 ⇒ 跨回合、
   * 刷新后还在；**下一次请求生效**（在跑的那轮不打断——与「会话内模型」同一句口径）。
   *
   * 取值链：**会话事件（fold 回放） ?? 启动环境那一档**（/settings 的 profile）。
   * 两个都说清：叫不出启动档就不画芯片（不假装知道"缺省是什么"）。
   */
  var accessProfile = null, envProfile = null, accessOpen = false, planModeOn = false
  var PROFILE_LABEL = { 'read-only': '只读', workspace: '工作区', 'danger-full': '完全权限' }
  function renderAccess() {
    var chip = $('accesschip')
    var eff = accessProfile === null ? envProfile : accessProfile
    if (eff === null) { chip.hidden = true; chip.textContent = ''; return }
    chip.hidden = false
    chip.textContent = PROFILE_LABEL[eff] || eff
    chip.title = '权限档：' + eff + (accessProfile === null ? '（启动环境）' : '（这个会话改过）') + ' · 点一下切档（下一次请求生效）'
    chip.setAttribute('aria-label', '权限档，当前：' + (PROFILE_LABEL[eff] || eff))
    chip.setAttribute('aria-expanded', accessOpen ? 'true' : 'false')
  }
  function renderAccessMenu() {
    var box = $('accessmenu')
    box.textContent = ''
    var eff = accessProfile === null ? envProfile : accessProfile
    var order = ['read-only', 'workspace', 'danger-full']
    order.forEach(function (p) {
      var b = el('button', '', PROFILE_LABEL[p] + '（' + p + '）')
      b.setAttribute('role', 'menuitem')
      b.setAttribute('aria-current', p === eff ? 'true' : 'false')
      b.onclick = function () { setAccessProfile(p) }
      box.appendChild(b)
    })
    var note = el('div', 'amnote', '用户可双向切；模型自己只能申请往高切（需你批准）。切完下一次请求生效。')
    box.appendChild(note)
  }
  function toggleAccessMenu() {
    var box = $('accessmenu')
    if (!box.hidden) { box.hidden = true; accessOpen = false; renderAccess(); return }
    if (current === null) { note('先选一个会话再切权限档（档位是会话级的）'); return }
    renderAccessMenu()
    // 这个菜单是 position:fixed 且向上开：按钮矩形与**视口高**都得在布局空间（决策 62）
    var off = menuOffsetUp(toLayoutRect($('accesschip').getBoundingClientRect()), layoutViewport().h, 208)
    box.style.left = off.left + 'px'
    box.style.bottom = off.bottom + 'px'
    box.style.top = 'auto'
    box.hidden = false
    accessOpen = true
    renderAccess()
  }
  function setAccessProfile(profile) {
    var box = $('accessmenu')
    box.hidden = true
    accessOpen = false
    renderAccess()
    if (current === null) return
    fetch('/session-profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: current, profile: profile }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        if (!res.ok) return note('切档失败：' + (res.j.error || '未知错误'))
        accessProfile = res.j.profile
        renderAccess()
        note('权限档已切成 ' + PROFILE_LABEL[res.j.profile] + '（下一次请求生效）')
      })
      .catch(function (e) { note('切档失败：' + e) })
  }
  function loadEnvProfile() {
    return fetch('/settings').then(function (r) { return r.json() }).then(function (j) {
      envProfile = typeof j.profile === 'string' ? j.profile : null
      renderAccess()
    }).catch(function () { envProfile = null; renderAccess() })
  }

  /* menu-pos-core:start —— 纯函数区段（浮动菜单的落点；判据拿这段源码跑真数字）。 */
  /**
   * 浮动菜单的落点：**相对定位祖先**（left/top 的参照物是它，不是视口）。
   *
   * 第一版直接拿 getBoundingClientRect() 的视口坐标去设 left/top ⇒ 菜单被推到屏幕外
   * （活体实测：98 条候选渲染出来了，但整块在可视区右边看不见）。判据用真数字钉住这个坐标差。
   * 贴右对齐（菜单右缘对着钮右缘）、下方 6px；不许出左边（left >= 0）。
   */
  function menuOffset(btnRect, hostRect, menuWidth) {
    var left = Math.round(btnRect.right - hostRect.left - menuWidth)
    return { left: Math.max(0, left), top: Math.round(btnRect.bottom - hostRect.top + 6) }
  }
  /**
   * **向上开**的菜单落点（composer 上的芯片：菜单得开在它上方，否则会盖住输入框）。
   * 用 position:fixed ⇒ 坐标就是**视口坐标**，跟父级是不是定位上下文无关。
   * 这条是踩出来的：第一版给这个菜单设 bottom，而它的定位祖先是**页面顶部那行**（headerUtilities），
   * 于是菜单被摆到视口上方（实测 rect y = -171，整块看不见）。
   */
  function menuOffsetUp(btnRect, viewportHeight, menuWidth) {
    return { left: Math.max(0, Math.round(btnRect.left)), bottom: Math.round(viewportHeight - btnRect.top + 6), width: menuWidth }
  }
  /* menu-pos-core:end */

  /* slash-core:start —— 纯函数区段（命令行的识别规则；判据拿这段源码跑真输入）。 */
  /** 当前插入符所在的命令名 token（**行首 / + 名字形态**，出现空白就结束——那时在写参数，菜单该收）。
      名字形态与 core 的注册表同一条规则（小写字母开头、只含小写字母/数字/连字符）：
      于是 /Users/zhangzhi 这种**路径不会被当成命令**（大写字母不匹配）。 */
  function activeCmdName(line) {
    var m = /^\/([a-z][a-z0-9-]*)?$/.exec(line)
    return m ? (m[1] || '') : null
  }

  function queryCmds() {
    var ta = $('prompt')
    var caret = ta.selectionStart === null ? ta.value.length : ta.selectionStart
    var line = ta.value.slice(0, caret).split(NL).pop() || ''
    var q = activeCmdName(line)
    if (q === null) return hideCmds()
    var 画 = function () {
      cmdList = cmdAll.filter(function (c) { return c.name.indexOf(q) === 0 })
      cmdIndex = cmdList.length > 0 ? 0 : -1
      renderCmds()
    }
    if (cmdAll !== null) return 画()
    fetch('/commands').then(function (r) { return r.json() }).then(function (j) {
      cmdAll = j.commands || []
      画()
    }).catch(function () { hideCmds() })
  }

  function scheduleCmds() {
    if (cmdTimer !== null) clearTimeout(cmdTimer)
    cmdTimer = setTimeout(function () { cmdTimer = null; queryCmds() }, 60)
  }

  /** 命令行形态（**与 core 的注册表同形**）：/name 后面可以跟参数；名字形态不对就不是命令。 */
  function commandLineOf(text) {
    var m = /^\/([a-z][a-z0-9-]*)(\s[\s\S]*)?$/.exec(text)
    return m ? { name: m[1], line: text } : null
  }

  /* slash-core:end */

  /**
   * 执行一条斜杠命令：**不发给模型**（dsh 原文 without sending it to the model）。
   * 走 POST /command（服务端按同一份 core 注册表执行、事件照 spec/commands.md 落盘）。
   * 结果作为一行系统提示显示在对话里；改名/归档会改会话列表，故顺带重列一次。
   */
  function runCommand(line) {
    if (current === null) { note('先开一个会话再用命令（命令是对当前会话做的事）'); return }
    $('prompt').value = ''
    autoGrow(); syncSend()
    fetch('/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ logFile: current, line: line }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
      .then(function (res) {
        // 成功时**不在这里插行**：结果由 command/run + command/done 两条事件渲染
        //（页面此刻正订阅着当前会话，事件会随流到达；刷新后也还在）。
        // 失败（400/404）没有事件，才用 note() 说一声。
        if (!res.ok) { note('命令没跑成：' + (res.j.error || '未知错误')); return }
        loadSessions() // 改名/归档会改会话列表（标题与分组）：重列一次
      })
      .catch(function (e) { note('命令没跑成：' + e) })
  }

  $('prompt').oninput = function () { autoGrow(); syncSend(); scheduleRefs(); scheduleCmds() }
  // 输入区随内容长高（dsh 的输入区是自适应的）——上限由 CSS 的 max-height 兜
  function autoGrow() { var t = $('prompt'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 336) + 'px' }
  // 兜底：键盘 Tab 到输入框时也收起（鼠标点击**不需要**它——浮层不再盖住输入框了）
  $('prompt').onfocus = closePicker
  $('prompt').onclick = function () { scheduleRefs(); scheduleCmds() }
  $('prompt').onblur = function () { setTimeout(function () { hideRefs(); hideCmds() }, 150) } // 让候选行的 onclick 先跑
  /* ctx-core:start —— 纯函数区段（上下文用量百分比；判据拿这段源码跑真输入）。 */
  /**
   * 上下文占用百分比：**分子是最近一次请求的 prompt tokens**（那才是"这次送出去的上下文有多大"），
   * 分母是 provider 声明的窗口。取不到任一个 → null（**不画**，不猜一个数出来）。
   * 夹在 0–100：窗口配小了（或模型实际送了更多）时如实封顶，别印 137%。
   */
  function ctxPercent(used, window) {
    // **只吃数字**：Number(null) 是 0，拿 Number() 兜会把"没有窗口"变成"0% 占用"（判据当场抓到）
    if (typeof used !== 'number' || typeof window !== 'number') return null
    if (!isFinite(used) || !isFinite(window) || window <= 0 || used < 0) return null
    return Math.min(100, Math.round((used / window) * 100))
  }
  /* ctx-core:end */

  /* usage-core:start —— 纯函数区段（测量值的人话读法；判据拿这段源码跑真输入）。 */
  /**
   * token 数的紧凑读法：'18200 → 18.2K'、'950 → 950'、'1500000 → 1.5M'。
   * 对齐 dsh 的动作行（它写 'Usage 18.2K tok'）——四位以上还写全数字会把这一行撑长，
   * 而这一行是"扫一眼"用的，不是精确账面（精确值在统计行里）。
   */
  function compactTokens(n) {
    var v = Number(n)
    if (!isFinite(v) || v <= 0) return '0'
    if (v < 1000) return String(Math.round(v))
    if (v < 100000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
    if (v < 1000000) return Math.round(v / 1000) + 'K'
    return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M'
  }
  /* usage-core:end */

  /* think-core:start —— 纯函数区段（推理行折叠态的一行摘要；判据拿这段源码跑真输入）。 */
  /**
   * 推理文本 → 折叠态那一行摘要：**空白归一 + 取尾部**（dsh 的 '.summary[data-follow-end]' 同义——
   * 想看到的是"最后想到哪"，不是开头）。超长从**前面**截，保留末尾。
   *
   * **起点对齐到词边界**（2026-09-19 用户实测：那行读起来像坏字）：按字符数硬切会切在词中间——
   * 英文里 here. 被切成 ere.，于是「省略了开头」的信号被读成「这段文字坏了」。往前最多回退 16 字
   * 找最近的空白，切在它**之后**（= 词首）。中文没有空格 ⇒ 退到上限就照旧按字硬切，
   * 那本来就是中文的正常形态，不是残缺。
   * （这段注释在 UI_JS 模板字面量里：**别写反引号**，会把模板提前闭合——仓里栽过多次，闸是 check:templates）
   */
  function shortTail(text, max) {
    var limit = typeof max === 'number' ? max : 60
    var one = String(text || '').replace(/\s+/g, ' ').trim()
    if (one.length <= limit) return one
    var cut = one.length - limit
    var start = cut
    for (var i = 1; i <= 16 && cut - i > 0; i++) {
      if (/\s/.test(one.charAt(cut - i))) { start = cut - i + 1; break }
    }
    return '…' + one.slice(start)
  }
  /* think-core:end */

  /* pref-core:start —— 纯函数区段（界面偏好的取值规则；判据拿这段源码跑真输入）。 */
  /**
   * 字号步进：**夹在区间内**（手改坏一个 999 或按到边界外，都不该把页面搞崩）。
   * 非数字 → 缺省（与 core 的 clampFontSize 同口径，这里不重复实现「读数字」那半）。
   */
  function stepFont(current, delta) {
    var n = Number(current)
    if (!isFinite(n)) n = 14
    var next = Math.round(n) + delta
    if (next < 12) return 12
    if (next > 18) return 18
    return next
  }
  /** 跑着的时候，主键做哪一档、副键做哪一档（两者**必须互补**：同一件事不该有两个按钮）。 */
  function busyActions(mode) {
    var main = mode === 'steering' ? 'steering' : 'queued'
    return { main: main, alt: main === 'queued' ? 'steering' : 'queued' }
  }
  /* pref-core:end */

  /* queue-core:start —— 纯函数区段（待发项的文案与投递档位；判据拿这段源码跑真输入）。 */
  /**
   * 两种投递档位（spec/input-queue.md）：
   *   queued   = **排队**：这一回合跑完，它作为新一轮接着做（不打断正在做的事）；
   *   steering = **插话**：下一次 request 前就投进去（立刻改方向，正在做的事可能因此转向）。
   * 页面上必须**分得清**这两件事——措辞含糊会让人以为排队也能立刻生效。
   */
  function queueLabel(placement) { return placement === 'steering' ? '插话' : '排队' }
  /** 待发项的一行文案：档位 + 内容（空内容不该出现：core 会拒）。 */
  function queueRowText(item) { return queueLabel(item.placement) + '：' + item.content }
  /* queue-core:end */

  /** 待发队列（GET /queue 是日志投影：单一真相，页面不维护影子状态）。 */
  var queueHidden = false // 队列 dock 的折叠态（视图态，不落设置——与"侧栏收起"同类）
  function loadQueue() {
    if (current === null) { queueItems = []; renderQueue(); return }
    var name = current
    fetch('/queue?session=' + encodeURIComponent(name)).then(function (r) { return r.json() }).then(function (j) {
      if (current !== name) return
      queueItems = j.pending || []
      renderQueue()
    }).catch(function () { /* 问不到就不显示（队列是辅助面） */ })
  }

  function renderQueue() {
    var box = $('queue-panel')
    box.textContent = ''
    if (queueItems.length === 0) { box.hidden = true; return }
    box.hidden = false
    var dock = el('div', 'qdock')
    // 头部：计数 + 折叠箭头（dsh 的 .header：36px、13px/24px 计数、14px chevron）
    var head = el('button', 'qhead')
    head.appendChild(el('span', 'qcount', '待发 ' + queueItems.length + ' 条'))
    head.appendChild(el('span', 'qchev', queueHidden ? '▸' : '▾'))
    head.onclick = function () { queueHidden = !queueHidden; renderQueue() }
    dock.appendChild(head)
    if (!queueHidden) {
      var list = el('div', 'qlist')
      queueItems.forEach(function (item) {
        var row = el('div', 'qrow')
        row.setAttribute('data-id', item.id)
        row.appendChild(el('span', 'qkind' + (item.placement === 'steering' ? ' steer' : ''), queueLabel(item.placement)))
        row.appendChild(el('span', 'qtext', item.content))
        var actions = el('span', 'qact')
        var 切档 = el('button', '', item.placement === 'steering' ? '改排队' : '改插话')
        切档.title = '切到另一种投递方式'
        切档.onclick = function () { queueOp({ op: 'steer', id: item.id, placement: item.placement === 'steering' ? 'queued' : 'steering' }) }
        var 编辑 = el('button', '', '编辑')
        编辑.onclick = function () { editRow(row, item) }
        var 删除 = el('button', '', '删除')
        删除.onclick = function () { queueOp({ op: 'remove', id: item.id }) }
        actions.appendChild(切档)
        actions.appendChild(编辑)
        actions.appendChild(删除)
        row.appendChild(actions)
        list.appendChild(row)
      })
      dock.appendChild(list)
    }
    box.appendChild(dock)
  }

  /** 行内编辑（不弹 prompt：那是浏览器原生对话框，会挡住整页且样式不可控）。 */
  function editRow(row, item) {
    row.textContent = ''
    row.appendChild(el('span', 'qkind', queueLabel(item.placement)))
    var input = el('input', '')
    input.value = item.content
    row.appendChild(input)
    var 存 = el('button', '', '存')
    var 撤 = el('button', '', '撤')
    row.appendChild(存)
    row.appendChild(撤)
    input.focus()
    var 提交 = function () {
      var text = input.value.trim()
      if (text === '' || text === item.content) return renderQueue() // 没改/改空：不写日志（core 也会拒空内容）
      queueOp({ op: 'edit', id: item.id, content: text })
    }
    存.onclick = 提交
    撤.onclick = function () { renderQueue() }
    input.onkeydown = function (e) {
      if (e.key === 'Enter') { e.preventDefault(); 提交() }
      if (e.key === 'Escape') { e.preventDefault(); renderQueue() }
    }
  }

  /** 一次队列操作：改完立刻重读待发列表（以服务端为准，不乐观更新）。 */
  function queueOp(payload) {
    if (current === null) return
    var name = current
    fetch('/queue', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: name, ...payload }),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) }).then(function (res) {
      if (current !== name) return
      if (!res.ok) return note('队列操作失败：' + (res.j.error || '未知错误'))
      queueItems = res.j.pending || []
      renderQueue()
    }).catch(function (e) { note('队列操作失败：' + e) })
  }

  /** 跑着的时候发的话就进队列（否则 /chat 会 409）。默认**排队**；想立刻改方向就点「插话」。 */
  function enqueueFromComposer(placement) {
    var text = $('prompt').value.trim()
    if (text === '') return
    queueOp({ op: 'add', content: text, placement: placement })
    $('prompt').value = ''
    syncSend()
  }

  syncSend()
  $('interject').onclick = function () { enqueueFromComposer(busyActions(prefs.sendWhileBusy).alt) }
  $('composer').onsubmit = send
  /* ime-core:start —— 纯函数区段（判据拿发出去的这段源码跑真形状的按键事件）。 */
  /**
   * 输入法保护（对齐 dsh 的 input/editor/keymap.ts 三重判据）：**组合中的按键属于输入法**，我们一个都不吃。
   * 中文用户打「你好」按回车选词，此前会**直接把消息发出去**——中文产品的头号交互 bug。
   * 三重判据各挡一类引擎：isComposing（现代引擎）、keyCode === 229（老引擎在没有 isComposing 时的信号）、
   * 以及 compositionend 之后 10ms 的窗口（Safari 把收尾的那个 keydown 派发在 compositionend **之后**，
   * 那一刻 isComposing 已是 false，只靠前两条会漏）。
   */
  function enterAction(e, composingUntil, now) {
    if (isComposingKey(e, composingUntil, now)) return 'ime'
    if (e.key !== 'Enter' || e.shiftKey === true) return 'pass' // Shift+Enter 换行、其它键都不归这里
    if (e.repeat === true) return 'ignore' // 按住回车不许连发（↑↓ 不拦：按住扫候选是正常用法）
    return 'send'
  }
  /**
   * 这一下按键是不是**输入法组合中**（三重判据；终端输入与 composer 共用同一份规则）。
   * 终端那边尤其要紧：组合中若把键转发给 PTY，中文会打成拼音字母；而组合完成的文本走
   * 组合完成的文本走 compositionend（**不转发就一个字都进不去**——此前终端根本没有那条路）。
   */
  function isComposingKey(e, composingUntil, now) {
    return e.isComposing === true || e.keyCode === 229 || now < composingUntil
  }
  /* ime-core:end */
  var composingUntil = 0
  $('prompt').oncompositionend = function () { composingUntil = Date.now() + 10 }
  $('prompt').onkeydown = function (e) {
    var act = enterAction(e, composingUntil, Date.now())
    if (act === 'ime') return // 组合中：↑↓/Enter/Esc 全归输入法，候选菜单也不抢
    // 两个浮层同族：**谁开着，键就归谁**（命令菜单优先——它只可能在行首 / 时出现）
    if (cmdShown && cmdList.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); cmdIndex = (cmdIndex + 1) % cmdList.length; return renderCmds() }
      if (e.key === 'ArrowUp') { e.preventDefault(); cmdIndex = (cmdIndex - 1 + cmdList.length) % cmdList.length; return renderCmds() }
      if (e.key === 'Escape') { e.preventDefault(); return hideCmds() }
      if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); return acceptCmd(cmdIndex) }
    }
    var open = !$('refs').hidden && refList.length > 0
    if (open && e.key === 'ArrowDown') {
      e.preventDefault()
      refIndex = (refIndex + 1) % refList.length
      return renderRefs()
    }
    if (open && e.key === 'ArrowUp') {
      e.preventDefault()
      refIndex = (refIndex - 1 + refList.length) % refList.length
      return renderRefs()
    }
    if (open && (e.key === 'Escape' || e.key === 'Tab' || e.key === 'Enter')) {
      e.preventDefault()
      if (e.key === 'Escape') return hideRefs()
      return acceptRef(refIndex)
    }
    if (act === 'send') send(e)
  }
  // 主题三态：跟随系统 / 亮 / 暗（偏好存 localStorage；写进用户配置是下一笔，不顺手造半截配置面）
  // 快捷循环按钮已随全局 header 撤掉（2026-09-17 骨架对齐）：改主题走设置面板的三段钮。
  function applyTheme(pref) {
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }
  // 主题的真相是**设置**（跨浏览器同一份）
  applyTheme(prefs.theme)
  /**
   * 新会话：**不预建空文件**（空壳红线——CLAUDE.md:12）——只是把「当前选中」清掉，
   * 下一条消息照旧走 send() 那条路开新会话。
   */
  /**
   * 空状态 hero。**不用背景图**：CSP 禁外部资源，内联大图会把单文件撑爆——渐变 + 一句人话更诚实
   * （对齐 dsh 的「空状态要交代下一步」这件事，不抄它的皮肤系统）。
   */
  /**
   * 空状态 hero（对齐 dsh 的形状，2026-09-17；**2026-09-20 决策 70 翻面为一颗芯片**）：**品牌 + 一句话 + 工作区 chip**。
   * dsh 的 hero 是「wordmark + 工作区 ▾ + 模式 ▾」；我们没有「模式」这个概念，当年用**模型**顶了第二颗
   * （决策 34 ③）——客户走查（决策 69 第 5 条）抓出它与 composer 的模型芯片是**同一控件印两遍**，
   * 点了也只是把焦点扔给 composer ⇒ 撤掉，hero 只留工作区这一颗**我们没有重复**的入口。
   * 提示文字放在**输入框 placeholder** 里（dsh 同）；芯片是**入口**（点了就用头部那个控件，不另存一份状态）。
   * **不铺背景图**：CSP 禁外部资源，内联大图会把单文件撑爆——底用一层极浅的径向渐变（纯 CSS，零请求）。
   */
  function showHero(headline) {
    var box = stream()
    box.textContent = ''
    $('conv').setAttribute('data-hero', '1') // 空态：composer 与 hero 一起垂直居中（dsh hero 相位）
    var hero = el('div', 'hero')
    hero.appendChild(brandMark(48))
    hero.appendChild(el('h2', '', headline))
    var chips = el('div', 'hero-chips')
    var wsChip = el('button', 'chip', (($('wsgroup').title || '').split('/').filter(Boolean).pop() || '工作区') + ' ▾')
    wsChip.title = '切换工作区'
    wsChip.onclick = function () { toggleWorkspaceMenu() }
    chips.appendChild(wsChip)
    hero.appendChild(chips)
    box.appendChild(hero)
  }

  function newSession() {
    if (es) { es.close(); es = null }
    current = null
    // 「新会话」= 我不想回到刚才那条了 ⇒ 连记忆也清掉（否则下次刷新又把它捞回来，与这一下矛盾）
    try { localStorage.removeItem('daluo.session') } catch (e) { /* 隐私模式等 */ }
    resetSessionView() // **空态也是"会话视图"的一种**：统计/导航/回到最新都必须跟着清（用户实测的漏项）
    showHero('开一个新会话')
    $('title').textContent = ''
    $('export').hidden = true; $('export').removeAttribute('href')
    $('sesshead').hidden = true // 没选会话就没有会话顶栏（空态交给 hero）
    syncPlaceholder()
    hideAsk()
    loadGrants() // 没会话 ⇒ 没账本（renderGrants(null) 会把它收起）
    loadSessions()
  }

  /** 侧栏收起/展开（纯呈现；偏好存 localStorage，与主题同理）。
   *  钮挪到了 logo 行（dsh .iconButton 的位置）；wsgroup 现在管工作区菜单，不再兼职收起。 */
  function setCollapsed(off) {
    document.querySelector('aside').className = off ? 'collapsed' : ''
    $('collapse').setAttribute('aria-expanded', off ? 'false' : 'true')
    $('collapse').title = off ? '展开侧栏' : '收起侧栏（再点展开）'
    localStorage.setItem('daluo.wsCollapsed', off ? '1' : '0')
    // 左栏宽变了 ⇒ 右栏的可用宽度跟着变（两列相加不许超过窗口；形态可能从并排翻到占满）
    if (typeof applyDockLayout === 'function') applyDockLayout()
  }

  /* ═══ 右侧栏 dock（spec/web-ui.md 决策 24 于 2026-09-18 翻面）════════════════════════════════
     逐条对齐 dsh：ui-dockkit 的标签条/胶囊/槽/关闭钮 + ui-sidebar-right 的标签表规则。
     我们只落「单页多标签」这一层；dsh 的多面板拆分树、浮窗、拖拽放置仍未做（spec 的三态表记着）。
     页由下面的模板克隆：**一个标签一份页**——滚动、展开态、搜索词都留在自己那页里，切标签不重画。 */

  /* dock-core:start —— 纯函数区段（标签表的增删查规则；判据拿这段源码跑真输入）。
     四条规则逐字来自 dsh（ui-sidebar-right/src/client/stores.ts、contract/slots.ts）：
     ① 页类型**去重**：契约原话 'Pages always deduplicate within the target pane'
        —— 不认地址的类型（文件/终端/引导）在一栏里只此一份；
     ② 资源**按地址 reveal**：openResource 的 revealIfOpened 默认为真
        —— 同一个路径的预览标签已开就聚焦它，不开第二份；
     ③ **引导页单独留着时不可关**：canCloseTab 原文
        '!(tab.kind === GUIDE_KIND && soleDockedTab(surface.layout, tabId))' —— 它是这栏的兜底页；
     ④ **关掉最后一个标签 = 收起这一栏**：closeTab 的推进里，最后一枚被关就同时收起（空栏不留）。 */
  var GUIDE_KIND = 'guide'
  function dockIndexOfId(tabs, id) {
    for (var i = 0; i < tabs.length; i += 1) if (tabs[i].id === id) return i
    return -1
  }
  /** 同一枚标签的下标：地址为空 = 页类型，只比类型（规则①）。 */
  function dockIndexOf(tabs, kind, address) {
    for (var i = 0; i < tabs.length; i += 1) {
      if (tabs[i].kind !== kind) continue
      if (address === '' || tabs[i].address === address) return i
    }
    return -1
  }
  /** 开一枚 → 新表（同一枚返回原表：调用方只需聚焦它）。 */
  function dockOpen(tabs, tab) {
    if (dockIndexOf(tabs, tab.kind, tab.address) >= 0) return tabs
    return tabs.concat([tab])
  }
  /** 插到第 index 位（越界夹进表内）。 */
  function dockInsertAt(tabs, index, tab) {
    var at = Math.max(0, Math.min(index, tabs.length))
    return tabs.slice(0, at).concat([tab], tabs.slice(at))
  }
  /** 占某枚的位置开（引导页那道门：dsh 的 replaceTab『opens in this tab's place … and closes this tab
      in the same step』）——**新页进来、被占的那枚同时走**，不是两枚并存。
      被占的那枚不在表里就当普通插入（append）。 */
  function dockReplace(tabs, id, tab) {
    var at = dockIndexOfId(tabs, id)
    if (at < 0) return dockOpen(tabs, tab)
    return tabs.slice(0, at).concat([tab], tabs.slice(at + 1))
  }
  function dockCanClose(tabs, id) {
    var at = dockIndexOfId(tabs, id)
    if (at < 0) return false
    return !(tabs[at].kind === GUIDE_KIND && tabs.length === 1)
  }
  /** 关一枚 → { tabs, cur, collapse }：关掉的是当前标签则焦点落到**右邻**（没有就左邻）；表空了就收起这栏。 */
  function dockClose(tabs, id, cur) {
    var at = dockIndexOfId(tabs, id)
    if (at < 0) return { tabs: tabs, cur: cur, collapse: false }
    var rest = tabs.slice(0, at).concat(tabs.slice(at + 1))
    var next = cur
    if (cur === id) next = rest.length === 0 ? '' : (rest[at] || rest[rest.length - 1]).id
    return { tabs: rest, cur: next, collapse: rest.length === 0 }
  }
  /** 键盘在标签之间走：到头上绕回另一头（roving tabindex 那一套的移动规则）。 */
  function dockNeighbor(tabs, id, step) {
    var at = dockIndexOfId(tabs, id)
    if (at < 0 || tabs.length === 0) return id
    return tabs[(at + step + tabs.length) % tabs.length].id
  }
  /** 引导页的胶囊要不要带描述：**至多四条时带**（dsh GuideBody 的 MAX_DESCRIBED_ENTRIES = 4：
      门多了就精简成一行标题，免得引导页自己变成一份清单）。 */
  function guideShowsDesc(count) { return count <= 4 }
  /* dock-core:end */

  /* dock-menu-core:start —— ＋ 菜单落点（视口坐标：菜单是 position:fixed，与父级是不是定位上下文无关）：
     按钮下方 6px、左缘对齐按钮左缘；右边越界就贴右缘。 */
  function dockMenuPos(btnRect, menuWidth, viewportWidth) {
    var left = Math.min(Math.round(btnRect.left), Math.max(0, viewportWidth - menuWidth - 8))
    return { left: Math.max(0, left), top: Math.round(btnRect.bottom + 6) }
  }
  /* dock-menu-core:end */

  /** 页模板 → 一个页元素（同一段 HTML 长在几个标签里也不撞 id：页内一律 class）。 */
  function tplPage(id) {
    return document.importNode($(id).content, true).firstElementChild
  }
  /**
   * **类型字形**（对齐 dsh：每个标签类型自带一枚图标，芯片与引导页都用它）。
   * 改前我们的引导页给每个类型都画了同一张彩色文件夹（终端的卡片上也是文件夹——一眼假）。
   */
  function dockKindGlyph(kind, size) {
    if (kind === 'terminal') {
      return mkSvg('<rect x="1.6" y="2.4" width="12.8" height="11.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.4 6.4l2 1.8-2 1.8M8.6 10.4h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>', size, '0 0 16 16')
    }
    if (kind === 'git' || kind === 'diff') {
      return mkSvg('<circle cx="4.6" cy="3.6" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.6" cy="12.4" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.4" cy="8" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.6 5.3v5.4M6.3 9.6c2.6 0 3.4-1.6 3.4-1.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>', size, '0 0 16 16')
    }
    if (kind === 'guide') return compassGlyph(size)
    // 文件与预览：上游是「彩色文件夹」（files 类型的芯片标题就是它）
    var folder = svgIcon('', true)
    folder.setAttribute('width', String(size))
    folder.setAttribute('height', String(size))
    return folder
  }

  /** 小 SVG 工厂（与 svgIcon 同路：DOMParser 建，不拼 HTML 字符串）。 */
  function mkSvg(inner, size, viewBox) {
    var NS = 'http' + '://www.w3.org/2000/svg'
    var doc = new DOMParser().parseFromString('<svg xmlns="' + NS + '" viewBox="' + viewBox + '">' + inner + '</svg>', 'image/svg+xml')
    var svg = doc.documentElement.cloneNode(true)
    svg.setAttribute('width', String(size))
    svg.setAttribute('height', String(size))
    svg.setAttribute('aria-hidden', 'true')
    return svg
  }
  /** 引导页那枚罗盘（逐字对 dsh GuideTitle.tsx 的 CompassGlyph：一个 6 半径圆 + 一枚四角针）。 */
  function compassGlyph(size) {
    return mkSvg('<circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M 10.9 5.1 L 9.1 9.1 L 5.1 10.9 L 6.9 6.9 Z" fill="currentColor"/>', size, '0 0 16 16')
  }
  /**
   * 面板类型注册表（对齐 dsh 的 tab-registry：类型自带标题、引导页那道门、以及怎么造一页）。
   * page=true = **不认地址** ⇒ 一栏只此一份、可以在引导页摆门；
   * preview 是**资源**：地址就是文件路径 ⇒ 每个路径一枚标签（reveal 语义见 dockOpen 的规则②）。
   */
  var DOCK_KINDS = [
    { kind: 'files', kindTitle: '工作区文件', desc: '浏览会话工作区的文件', page: true, make: makeFilesPage },
    { kind: 'preview', kindTitle: '文本预览', desc: '', page: false, make: makePreviewPage },
    { kind: 'terminal', kindTitle: '终端', desc: '在这个工作区里跑命令', page: true, make: makeTerminalPage },
    { kind: 'git', kindTitle: '变更', desc: '看这个工作区的 git 变更', page: true, make: makeGitPage },
    { kind: 'diff', kindTitle: '改动', desc: '', page: false, make: makeDiffPage },
    { kind: GUIDE_KIND, kindTitle: '开始', desc: '', page: true, make: makeGuidePage },
  ]
  function dockKindOf(kind) {
    for (var i = 0; i < DOCK_KINDS.length; i += 1) if (DOCK_KINDS[i].kind === kind) return DOCK_KINDS[i]
    return null
  }
  /** 引导页的门 = 注册表里不认地址、带描述、且不是引导自己的那些类型（dsh 随包只有文件类型摆门）。 */
  function dockGuideEntries() {
    return DOCK_KINDS.filter(function (k) { return k.page && k.desc !== '' && k.kind !== GUIDE_KIND })
  }
  function workspaceName() {
    return (($('wsgroup').title || '').split('/').filter(Boolean).pop()) || ''
  }

  var dockTabs = [], dockCur = '', dockSeq = 0, dockPages = {}
  var dockFull = false, dockW = ''

  function mountDockPage(tab) {
    var made = dockKindOf(tab.kind).make(tab)
    dockPages[tab.id] = made
    $('dockpages').appendChild(made.page)
    return made
  }
  function dropDockPage(id) {
    var made = dockPages[id]
    if (made === undefined) return
    if (typeof made.dispose === 'function') made.dispose()
    if (made.page.parentNode !== null) made.page.parentNode.removeChild(made.page)
    delete dockPages[id]
  }
  function applyDockCur() {
    for (var i = 0; i < dockTabs.length; i += 1) {
      var made = dockPages[dockTabs[i].id]
      if (made !== undefined) made.page.hidden = dockTabs[i].id !== dockCur
    }
    renderDockTabs()
  }
  function renderDockTabs() {
    var strip = $('dockstrip')
    strip.textContent = ''
    for (var i = 0; i < dockTabs.length; i += 1) {
      if (i > 0) strip.appendChild(el('div', 'dockslot'))
      strip.appendChild(dockChip(dockTabs[i]))
    }
    paintChipClips()
  }
  function dockChip(tab) {
    var cur = tab.id === dockCur
    var closable = dockCanClose(dockTabs, tab.id)
    var chip = el('div', 'docktab')
    if (cur) chip.className += ' cur'
    if (!closable) chip.className += ' quiet'
    chip.setAttribute('role', 'tab')
    chip.setAttribute('aria-selected', cur ? 'true' : 'false')
    chip.setAttribute('tabindex', cur ? '0' : '-1')
    var kind = dockKindOf(tab.kind)
    chip.title = tab.address === '' ? kind.kindTitle : tab.address
    chip.onclick = function () { focusDockTab(tab.id) }
    chip.onkeydown = function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); focusDockTab(tab.id); return }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        focusDockTab(dockNeighbor(dockTabs, tab.id, e.key === 'ArrowRight' ? 1 : -1))
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); closeDockTab(tab.id) }
    }
    var title = el('span', 'docktabtitle')
    // **芯片标题带类型字形**（dsh ui-sidebar-files/src/client/FilesTitle.tsx：folder 图标 + 标签；
    // 上游那条 .tabTitle 的 5px 间距就是给这个字形留的位）。改前我们的芯片是纯文字。
    var glyph = dockKindGlyph(tab.kind, 16)
    if (glyph !== null) title.appendChild(glyph)
    title.appendChild(el('span', '', tab.title))
    chip.appendChild(title)
    if (closable) {
      var x = el('button', 'dockx')
      x.type = 'button'
      x.setAttribute('aria-label', '关闭 ' + tab.title)
      x.appendChild(mkSvg('<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/>', 14, '0 0 16 16'))
      x.onclick = function (e) { e.stopPropagation(); closeDockTab(tab.id) }
      chip.appendChild(x)
    }
    return chip
  }
  /** 标题超过胶囊宽度就在尾部 16px 渐隐（dsh TabTitle 设 data-dockkit-tab-clipped）——
      量的是**真宽度**，所以要在布局之后跑；收起状态下量不到就不标（展开时会再跑一次）。 */
  function paintChipClips() {
    ;[].forEach.call(document.querySelectorAll('#dockstrip .docktabtitle'), function (n) {
      // dsh TabTitle 的 markClipped 容差：**超出一个整像素**才算被裁（亚像素宽度不算）
      if (n.scrollWidth > n.clientWidth + 1) n.setAttribute('data-clipped', '')
      else n.removeAttribute('data-clipped')
    })
  }
  function focusDockTab(id) {
    if (dockIndexOfId(dockTabs, id) < 0) return
    dockCur = id
    applyDockCur()
  }
  /** 开一个面板（页类型去重 / 资源按地址 reveal）——返回这枚标签。opts.replace = 占某枚的位置开（引导那道门）。 */
  function openDockTab(kind, address, title, opts) {
    var o = opts || {}
    var at = dockIndexOf(dockTabs, kind, address)
    var tab
    if (at >= 0) {
      tab = dockTabs[at]
    } else {
      dockSeq += 1
      tab = { id: 'd' + dockSeq, kind: kind, address: address, title: title }
      if (typeof o.replace === 'string') {
        if (dockIndexOfId(dockTabs, o.replace) >= 0) dropDockPage(o.replace)
        dockTabs = dockReplace(dockTabs, o.replace, tab)
      } else {
        dockTabs = dockOpen(dockTabs, tab)
      }
      mountDockPage(tab)
    }
    dockCur = tab.id
    if ($('rightdock').hidden) setDock(true)
    applyDockCur()
    requestAnimationFrame(paintChipClips)
    return tab
  }
  function closeDockTab(id) {
    if (!dockCanClose(dockTabs, id)) return
    var r = dockClose(dockTabs, id, dockCur)
    dropDockPage(id)
    dockTabs = r.tabs
    dockCur = r.cur
    if (r.collapse) { setDock(false); return } // 最后一枚被关 ⇒ 这栏收起（dsh 同义）
    applyDockCur()
  }
  /** 展开时若空就种兜底页（dsh：the reopened column reseeds the then-current default page）。 */
  function seedDock() {
    var at = dockIndexOf(dockTabs, GUIDE_KIND, '')
    var tab
    if (at >= 0) tab = dockTabs[at]
    else {
      dockSeq += 1
      tab = { id: 'd' + dockSeq, kind: GUIDE_KIND, address: '', title: '开始' }
      dockTabs = dockOpen(dockTabs, tab)
      mountDockPage(tab)
    }
    if (dockCur === '') dockCur = tab.id
  }
  function setDock(off) {
    // 参数沿用旧 setFiles 的口径：**off = 这栏看得见**（所以下一行 hidden = !off）。
    // 空栏展开要种兜底页——条件写成 !off 的话，第一次展开就是一片空白（活体抓到：标签条空、页容器空）。
    if (off && dockTabs.length === 0) seedDock()
    $('rightdock').hidden = !off
    $('files').setAttribute('aria-expanded', off ? 'true' : 'false')
    localStorage.setItem('daluo.dock', off ? '1' : '0')
    // 两个方向都重画：收起时也把过期标签从 DOM 里清掉（关到最后一枚那一下，标签条里还挂着旧 chip）
    applyDockCur()
    // 拖拽条/全屏钮的可见性**不在这里定**（形态归 applyDockLayout 一处算，散着必漂移）
    applyDockLayout()
    if (off) requestAnimationFrame(paintChipClips)
  }
  /**
   * 右栏占满窗口（dsh 的 dock 模式 'push'）：**推走对话区**而不是盖住它——左栏（会话列表）留着不动。
   * 宽度记在这台浏览器里（布局选择：窗口大小不同的机器不该互相改对方的宽度）。
   */
  function setDockFull(off) {
    dockFull = off
    localStorage.setItem('daluo.dockFull', off ? '1' : '0')
    applyDockLayout()
  }
  /**
   * **形态只有这一处算**（载入 / 改窗 / 收展左栏 / 切全屏 / 拖完 / 键盘调完都走它）——
   * 散在多处必然漂移（本页的「会话视图复位只有一处」那条教训）。
   * 三件事一起定：--dock-w、.full 类、全屏按钮与拖拽条的可见性。
   */
  function applyDockLayout() {
    var rail = railWidthNow()
    var 存的宽 = 0
    try { 存的宽 = parseInt(localStorage.getItem('daluo.dockW') || '', 10) || 0 } catch (e) { /* 隐私模式 */ }
    // 形态按**布局空间的窗口宽**判：缩放后能放东西的宽度是 innerWidth/缩放（决策 62）——
    // 拿 innerWidth 直接判会在缩放 150% 的窗口上当成没缩放，把两列硬塞进只有 2/3 的地方。
    var pres = dockPresentation(layoutViewport().w, rail, 存的宽)
    var 装不下两个 = pres.mode === 'fullscreen'
    var full = dockFull || 装不下两个
    $('rightdock').className = full ? 'rightdock full' : 'rightdock'
    if (full) {
      // 减的是**当前左栏宽**（--rail-w：展开 280 / 收起 56）——写死 56 的那版在左栏展开时必然溢出整行，
      // 对话列被挤到 0 宽、它的内容（composer 最小宽 680px）直接画到右栏上（用户实测的截图）。
      // 视口宽走 --ui-vw（= 100vw ÷ 缩放）：裸 100vw 会被 zoom 再乘一次 ⇒ 溢出（决策 62 的实测 ①）。
      document.documentElement.style.setProperty('--dock-w', 'calc(var(--ui-vw) - var(--rail-w, 280px))')
    } else {
      applyDockWidth(pres.width)
    }
    // 窗口装不下两个列时**没有可选形态**：全屏钮收起来（留着它只能点出一个没变化的结果）
    $('dock-full').hidden = 装不下两个
    $('dock-full').setAttribute('aria-pressed', full ? 'true' : 'false')
    $('dock-full').title = full ? '退出占满' : '右栏占满窗口'
    $('dock-full').setAttribute('aria-label', full ? '退出占满' : '右栏占满窗口')
    $('fresize').hidden = $('rightdock').hidden || full
    // 内容列宽跟着对话区走（右栏收展/占满、左栏收展、拖宽都改了 #conv 的宽）——**收在这一处**
    // 发布，别的路径（resize 监听、首屏）都只是把 applyDockLayout 再叫一次。
    publishColumnWidth()
  }
  function renderDockMenu() {
    var box = $('dockmenu')
    box.textContent = ''
    var entries = DOCK_KINDS.filter(function (k) { return k.page })
    entries.forEach(function (k) {
      var b = el('button', '', k.kindTitle)
      b.type = 'button'
      b.setAttribute('role', 'menuitem')
      // 类型的门已在栏里、或它已经被开过 ⇒ 不再重复开（去重规则在 openDockTab 里兜底，这里只是不摆空门）
      var open = dockIndexOf(dockTabs, k.kind, '') >= 0
      if (open) b.className = 'on'
      b.onclick = function () {
        box.hidden = true
        $('dock-add').setAttribute('aria-expanded', 'false')
        if (!open) openDockTab(k.kind, '', k.kindTitle)
        else focusDockTab(dockTabs[dockIndexOf(dockTabs, k.kind, '')].id)
      }
      box.appendChild(b)
    })
  }
  function openDockMenu() {
    var box = $('dockmenu')
    if (!box.hidden) { box.hidden = true; $('dock-add').setAttribute('aria-expanded', 'false'); return }
    renderDockMenu()
    // 菜单是 fixed：按钮矩形与视口宽都要在布局空间（决策 62）
    var btn = toLayoutRect($('dock-add').getBoundingClientRect())
    box.style.width = '180px'
    var pos = dockMenuPos(btn, 180, layoutViewport().w)
    box.style.left = pos.left + 'px'
    box.style.top = pos.top + 'px'
    box.hidden = false
    $('dock-add').setAttribute('aria-expanded', 'true')
  }

  /**
   * 文件页（spec/web-files.md 呈现侧）：**逐层懒展开**（不预取整树）+ 全量搜名。
   * 三条呈现纪律：
   * ① 错误一律显示服务端给的 **code**（400/404/413/415 各有其码）——UI 不猜措辞，
   *    否则「太大」和「不是文本」会显示成同一句话；
   * ② 截断与有更多都**说出来**（目录截断、还有更多行、已到文件末尾），不装成看全了；
   * ③ 目录在前只是**呈现排序**（API 只保证稳定的名字序，顺序是调用方的事——上游也是这么划的）。
   * 树行、搜索行都挂在自己的页上：元素从 ctx 来，不再按 id 取（同一段 HTML 会有多份页）。
   */
  function makeFilesPage(tab) {
    var page = tplPage('tpl-files')
    var made = {
      tab: tab, page: page,
      tree: page.querySelector('.ftree'),
      search: page.querySelector('.fsearch'),
      filter: page.querySelector('.ffilter'),
      root: page.querySelector('.froot'),
    }
    made.root.textContent = workspaceName()
    made.filter.oninput = function () { scheduleFileSearch(made) }
    loadDir('', made.tree, 0) // 首次开就铺一层（懒展开：只这一层）
    return made
  }
  /**
   * 预览页（spec/web-files.md 决策 7）：**一枚标签一页一份状态**——地址、读到第几行、已读文本、
   * 打开时那份的磁盘版本、在飞探针的序号，全在 ctx 上（以前是四个模块级变量，只够一个预览对象）。
   * **这里只搭骨架、不拉内容**：加载的唯一入口是 openPreview → openFile。
   * （两个地方都拉一次的话，两份响应都往同一份 ctx.text 上追加 ⇒ 正文画两遍——活体抓到过。）
   */
  function makePreviewPage(tab) {
    var page = tplPage('tpl-preview')
    var made = { tab: tab, page: page, view: page.querySelector('.fview'), path: '', text: '', next: 1, version: 0, seq: 0, bar: null }
    made.bar = changedBar() // 变更条常驻骨架（隐藏）
    made.bar.hidden = true
    made.view.appendChild(made.bar)
    return made
  }
  /**
   * 后台任务浮层（spec/web-jobs.md；对齐 dsh ui-jobs 的「会话头一个动作」形态）。
   * 三条：①**没有任务时按钮不出现**（不画空按钮）；②点一行**展开它的输出尾巴**（服务端只给 4KB）；
   * ③运行中的行给「停止」——停的是那个进程组（服务端 POST /task-stop）。
   * **如实记边界**：注册表是进程级的，这里列的是「这个服务进程里的任务」，不是「这个会话的」
   * ——记录里没有归属那一栏，不假装有（本机单用户单工作区下差别很小）。
   */
  var taskTimer = null
  /** 最近一次 /tasks 的结果（底部段与菜单共用一份；轮询判定要读它，不能只看菜单开没开）。 */
  var lastTasks = []
  function loadTasks() {
    return fetch('/tasks').then(function (r) { return r.json() }).then(function (j) {
      renderTasks((j && j.tasks) || [])
      return (j && j.tasks) || []
    }).catch(function () { renderTasks([]); return [] })
  }
  function renderTasks(tasks) {
    lastTasks = tasks
    var box = $('taskmenu')
    var btn = $('tasks')
    box.textContent = ''
    btn.hidden = tasks.length === 0
    btn.textContent = '任务 ' + tasks.length
    btn.title = '后台任务（这个服务进程里的 ' + tasks.length + ' 个）'
    // 侧栏底部那段是**同一份数据的第二处画法**（决策 63）——一处空转两处都空，一起画。
    renderTaskSection(tasks)
    syncTaskPoll()
    if (tasks.length === 0) return
    tasks.forEach(function (task) {
      var row = el('div', 'taskrow')
      row.setAttribute('data-state', String(task.status))
      row.appendChild(el('span', 'tcmd', String(task.command || task.taskId)))
      row.appendChild(el('span', 'tmeta', taskStatusLabel(task.status) + ' · ' + taskElapsed(task.startedAt, Date.now())))
      if (task.status === 'running') {
        var stop = el('button', 'btn', '停止')
        stop.type = 'button'
        stop.onclick = function (e) {
          e.stopPropagation()
          fetch('/task-stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ taskId: task.taskId }) })
            .then(function () { return loadTasks() })
        }
        row.appendChild(stop)
      }
      var out = null
      row.onclick = function () {
        if (out !== null) { out.parentNode.removeChild(out); out = null; return }
        out = el('pre', 'taskout', String(task.outputTail || '（还没有输出）') + (task.truncated === true ? '\n（输出超限，只留了最新的部分）' : ''))
        row.parentNode.insertBefore(out, row.nextSibling)
      }
      box.appendChild(row)
    })
  }
  /**
   * 侧栏底部的任务段（spec/web-ui.md 决策 63，对齐参考图的「任务」段）。
   * 行比菜单里**收一档**：只给「命令 + 状态·时长」——展开输出、停止这些动作用户去会话头那颗钮里做，
   * 底部这段是「一眼看见有没有在跑」，不是把整个面板搬过来（重复两套完整的行操作必然漂）。
   */
  function renderTaskSection(tasks) {
    var box = $('tasklist')
    box.textContent = ''
    $('task-head-count').textContent = tasks.length === 0 ? '' : String(tasks.length)
    if (tasks.length === 0) { box.appendChild(el('div', 'taskEmpty', '还没有任务')); return }
    tasks.forEach(function (task) {
      var row = el('div', 'taskrow')
      row.setAttribute('data-state', String(task.status))
      row.appendChild(el('span', 'tcmd', String(task.command || task.taskId)))
      row.appendChild(el('span', 'tmeta', taskStatusLabel(task.status) + ' · ' + taskElapsed(task.startedAt, Date.now())))
      box.appendChild(row)
    })
  }
  /**
   * 轮询只在**有人看的时候**转：菜单开着，或底部段里还有在跑的任务。
   * 为什么把两处并成一条判定：先前只有「菜单开着」一个条件——现在底部段常驻，跑完不停会一直每 3 秒空转。
   */
  function syncTaskPoll() {
    var 需要 = !$('taskmenu').hidden || lastTasks.some(function (t) { return t.status === 'running' })
    if (需要 && taskTimer === null) taskTimer = setInterval(function () { loadTasks() }, 3000)
    if (!需要) stopTaskPoll()
  }
  function openTaskMenu() {
    var box = $('taskmenu')
    if (!box.hidden) { box.hidden = true; $('tasks').setAttribute('aria-expanded', 'false'); syncTaskPoll(); return }
    // 菜单是 fixed：落点写进 style ⇒ 矩形先除回布局空间（决策 62）
    var rect = toLayoutRect($('tasks').getBoundingClientRect())
    box.style.left = Math.max(8, Math.round(rect.left)) + 'px'
    box.style.top = Math.round(rect.bottom + 6) + 'px'
    box.hidden = false
    $('tasks').setAttribute('aria-expanded', 'true')
    loadTasks() // 画完会经 syncTaskPoll 开轮询（菜单开着就是要看）
  }
  /** 防抖 800ms：一回合里 tool 事件成串来，刷一次就够（与变更探针同一条节奏）。 */
  var taskRefreshTimer = null
  function scheduleTaskRefresh() {
    if (taskRefreshTimer !== null) clearTimeout(taskRefreshTimer)
    taskRefreshTimer = setTimeout(function () { taskRefreshTimer = null; loadTasks() }, 800)
  }
  function stopTaskPoll() {
    if (taskTimer !== null) { clearInterval(taskTimer); taskTimer = null }
  }

  /* jobs-core:start —— 纯函数区段：后台任务的行文案（判据拿这段源码跑真输入）。 */
  /**
   * 状态 → 词（与工具层「任务清单」那支的统一词表同口径：bash 那侧叫 stopped，页面也说「已停止」）。
   * **认不出的状态也回一个词**（「未知」）——页面不许把行画成空白。
   */
  function taskStatusLabel(status) {
    if (status === 'running') return '运行中'
    if (status === 'completed') return '已完成'
    if (status === 'stopped') return '已停止'
    if (status === 'error') return '失败'
    return '未知'
  }
  /** 起跑到现在多久（人话：秒/分/时）；时间是坏值时给空串（不画 NaN）。 */
  function taskElapsed(startedAt, nowMs) {
    var start = Date.parse(String(startedAt))
    if (!isFinite(start)) return ''
    var s = Math.max(0, Math.round((nowMs - start) / 1000))
    if (s < 60) return s + 's'
    if (s < 3600) return Math.round(s / 60) + 'm'
    return Math.round(s / 3600) + 'h'
  }
  /* jobs-core:end */

  /* git-core:start —— 纯函数区段：变更行的两件呈现规则（判据拿这段源码跑真输入）。 */
  /** 变更行 → 语义档（配色靠它）：新增/删除/冲突各自一档，其余走默认墨色。 */
  function gitRowState(file) {
    var code = file.worktree !== ' ' && file.worktree !== undefined ? file.worktree : file.index
    if (code === 'U' || file.index === 'U' || file.worktree === 'U') return 'conflict'
    if (code === '?') return 'added'
    if (code === 'A') return 'added'
    if (code === 'D') return 'removed'
    return 'changed'
  }
  /** unified diff 的每一行 → 角色（上色用）：加号开头是新增、减号是删除、@@ 是段头、文件头是 meta、其余上下文。 */
  function diffLineRole(line) {
    if (line.slice(0, 3) === '@@ ') return 'hunk'
    if (line.slice(0, 4) === '+++ ' || line.slice(0, 4) === '--- ') return 'meta'
    if (line.slice(0, 5) === 'diff ' || line.slice(0, 6) === 'index ') return 'meta'
    if (line.slice(0, 5) === 'new f' || line.slice(0, 8) === 'deleted ') return 'meta'
    if (line.slice(0, 1) === '+') return 'add'
    if (line.slice(0, 1) === '-') return 'del'
    return 'context'
  }
  /* git-core:end */

  /**
   * 变更页（spec/web-git.md）：**只读派生**——分支/上游/领先落后 + 变更清单，点一行开改动页。
   * 不是仓库时如实说一句（不画假面板，也不当错误）；有变更条数上限截断时**说出来**。
   */
  function makeGitPage(tab) {
    var page = tplPage('tpl-git')
    var made = {
      tab: tab, page: page,
      branch: page.querySelector('.gbranch'),
      track: page.querySelector('.gtrack'),
      list: page.querySelector('.gchanges'),
    }
    page.querySelector('.grefresh').onclick = function () { loadGit(made) }
    made.reload = function () { loadGit(made) }
    loadGit(made)
    return made
  }

  function loadGit(made) {
    made.branch.textContent = '读取中…'
    made.track.textContent = ''
    made.list.textContent = ''
    fetch('/git').then(function (r) { return r.json() }).then(function (facts) {
      if (facts === null || typeof facts !== 'object') return
      if (facts.isRepo !== true) {
        made.branch.textContent = '不是 git 仓库'
        made.list.appendChild(el('div', 'fnote', '这个工作区里没有 .git——变更面板没什么可看的。'))
        return
      }
      made.branch.textContent = String(facts.branch || '(未知)') + (facts.detached === true ? '（detached）' : '')
      var 跟踪 = []
      if (facts.upstream !== undefined) 跟踪.push(String(facts.upstream))
      if (typeof facts.ahead === 'number' || typeof facts.behind === 'number') {
        跟踪.push('↑' + String(facts.ahead || 0) + ' ↓' + String(facts.behind || 0))
      }
      made.track.textContent = 跟踪.join(' · ')
      var files = facts.changed || []
      if (files.length === 0) {
        made.list.appendChild(el('div', 'fnote', '工作区干净：没有未提交的改动。'))
        return
      }
      files.forEach(function (file) {
        var row = el('button', 'grow')
        row.type = 'button'
        row.setAttribute('data-state', gitRowState(file))
        row.appendChild(el('span', 'gstat', STATUS_LABEL[gitRowState(file)] || '变更'))
        row.appendChild(el('span', 'gpath', String(file.path)))
        row.title = String(file.path) + (file.orig === undefined ? '' : '（原 ' + file.orig + '）')
        row.onclick = function () { openDiff(String(file.path)) }
        made.list.appendChild(row)
      })
      if (facts.truncated === true) made.list.appendChild(el('div', 'fnote', '变更太多：只列了前 ' + String(files.length) + ' 条'))
      if (typeof facts.error === 'string' && facts.error !== '') made.list.appendChild(el('div', 'ferr', 'git 读不全：' + facts.error))
    }).catch(function (e) {
      made.branch.textContent = '读不到'
      made.list.appendChild(el('div', 'ferr', '读不到 git 状态：' + e))
    })
  }

  /** 状态档 → 中文（与核心的 statusLabel 同口径；这里只做呈现，判据钉住两份一一对应）。 */
  var STATUS_LABEL = { added: '新增', removed: '删除', conflict: '冲突', changed: '已改' }

  /**
   * 改动页：一个文件的 unified diff（GET /git/diff）。**按地址开**（同一路径 reveal 同一枚），
   * 与预览页同一套资源语义。截断如实报（diff 很大时只给前一段）。
   */
  function makeDiffPage(tab) {
    var page = tplPage('tpl-diff')
    var made = { tab: tab, page: page, path: page.querySelector('.dpath'), stat: page.querySelector('.dstat'), body: page.querySelector('.dbody') }
    made.path.textContent = tab.address
    made.stat.textContent = '读取中…'
    fetch('/git/diff?path=' + encodeURIComponent(tab.address)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      made.body.textContent = ''
      if (res.status !== 200) {
        made.stat.textContent = ''
        made.body.appendChild(el('span', 'dline', '读不到：' + (res.j.error || res.status)))
        return
      }
      var diff = String(res.j.diff || '')
      if (diff === '') {
        made.stat.textContent = '没有差异'
        made.body.appendChild(el('span', 'dline', '（这个文件此刻没有可显示的改动——可能已提交，或它是二进制）'))
        return
      }
      var lines = diff.split(NL)
      var 加 = 0, 减 = 0
      lines.forEach(function (line) {
        var role = diffLineRole(line)
        if (role === 'add') 加 += 1
        if (role === 'del') 减 += 1
        var span = el('span', 'dline', line + NL)
        span.setAttribute('data-role', role)
        made.body.appendChild(span)
      })
      made.stat.textContent = '+' + 加 + ' −' + 减 + (res.j.truncated === true ? '（已截断）' : '')
    }).catch(function (e) {
      made.stat.textContent = ''
      made.body.textContent = '读不到：' + e
    })
    return made
  }

  /**
   * 会话头那枚分支芯片（spec/web-git.md）：**只在是 git 仓库时出现**，点它开变更页。
   * 每次切会话/切工作区读一次（工作区是「会话的根」，换了根分支就换了）。
   */
  function loadBranchChip() {
    var chip = $('branchchip')
    fetch('/git').then(function (r) { return r.json() }).then(function (facts) {
      if (facts === null || typeof facts !== 'object' || facts.isRepo !== true) { chip.hidden = true; return }
      chip.textContent = '⎇ ' + String(facts.branch || '(未知)') + (facts.detached === true ? '（detached）' : '')
      chip.hidden = false
    }).catch(function () { chip.hidden = true })
  }

  /**
   * 按键转发要**小批量合并**（12ms 一批）：一个键一个 POST 会被连接池并行发出去 ⇒ **字符交错**
   * （活体实测：敲 echo hi 出来的是 hiecho hi 那种交错）。合并之后顺序天然保持，请求也少一个数量级；
   * 粘贴直接 flush（整段一次写完）。**这是真终端的做法**：输入按事件批处理，不逐个往返。
   */
  function termSendKeys(made, bytes) {
    if (bytes === '') return
    made.pending = (made.pending || '') + bytes
    if (made.flushTimer !== null && made.flushTimer !== undefined) return
    made.flushTimer = setTimeout(function () {
      made.flushTimer = null
      var 批 = made.pending || ''
      made.pending = ''
      if (批 === '') return
      termPost('/terminal/send', { id: made.termId, text: 批, raw: true })
    }, 12)
  }

  /**
   * **屏幕档**（真 PTY）：轮询 /terminal/screen 拿一屏格子（行列 + 光标 + 每行按段），照它重画。
   * 为什么不用增量：屏幕快照**幂等**——丢一帧下一帧就补上，不需要「回滚/重放」那套；
   * 120ms 一次的本地 GET 比推流省一整套协议（真嫌热再说，别先造）。
   * 管道档没有屏幕（服务端 501）⇒ 退回行式渲染。
   */
  function startScreenPoll(made) {
    if (made.screenTimer !== null) clearInterval(made.screenTimer)
    made.screenTimer = setInterval(function () {
      if (made.out.hidden || made.dead) return
      fetch('/terminal/screen?id=' + encodeURIComponent(made.termId)).then(function (r) {
        if (r.status !== 200) return null
        return r.json()
      }).then(function (view) {
        if (view === null || view === undefined) return
        renderScreen(made, view)
      }).catch(function () { /* 单帧丢了下一帧补上 */ })
    }, 120)
  }

  /** 一屏 → DOM：每行一个 .trow（按段上色，行尾补齐到 cols——TUI 的对齐靠它），光标画成一块。 */
  function renderScreen(made, view) {
    var out = made.out
    made.modes = view.modes || null
    if (out.classList.contains('tscreen') !== true) out.className = 'tout tscreen'
    out.textContent = ''
    var rows = view.lines || []
    for (var y = 0; y < rows.length; y += 1) {
      var row = el('div', 'trow')
      var 行文本 = 0
      var spans = rows[y] || []
      for (var i = 0; i < spans.length; i += 1) {
        var span = spans[i]
        var node = termSpanEl(span)
        if (y === view.cursorY) {
          // 光标落在这一行：把它切成「光标前 / 光标格 / 光标后」三块，中间那块加 .tcur
          var 前 = view.cursorX - 行文本
          if (前 > 0 && 前 < span.text.length) {
            node.textContent = span.text.slice(0, 前)
            var 中 = termSpanEl({ text: span.text.slice(前, 前 + 1), style: span.style })
            中.className = 'tcur'
            var 后 = termSpanEl({ text: span.text.slice(前 + 1), style: span.style })
            row.appendChild(node); row.appendChild(中); row.appendChild(后)
            行文本 += span.text.length
            continue
          }
          if (前 <= 0 && 行文本 + span.text.length > view.cursorX) {
            var 偏 = view.cursorX - 行文本
            node.textContent = span.text.slice(0, 偏)
            var 中2 = termSpanEl({ text: span.text.slice(偏, 偏 + 1), style: span.style })
            中2.className = 'tcur'
            var 后2 = termSpanEl({ text: span.text.slice(偏 + 1), style: span.style })
            row.appendChild(node); row.appendChild(中2); row.appendChild(后2)
            行文本 += span.text.length
            continue
          }
        }
        行文本 += span.text.length
        row.appendChild(node)
      }
      if (y === view.cursorY && 行文本 <= view.cursorX) row.appendChild(el('span', 'tcur', ' '))
      row.appendChild(document.createTextNode(NL))
      out.appendChild(row)
    }
    out.scrollTop = out.scrollHeight
  }

  /**
   * 鼠标：应用开了上报档（?1000/?1002/?1003）就把事件编成 SGR 序列送过去（htop/tmux 里点标签靠它）；
   * **没开就什么都不做**——交给浏览器做选区与滚动（真终端也是这个分工）。
   * 坐标是**格坐标**（按正文区的等宽格算，与 syncTerminalSize 同一套估算）。
   */
  function wireTerminalMouse(made) {
    var out = made.out
    var 格 = function (e) {
      var r = out.getBoundingClientRect()
      var cs = getComputedStyle(out)
      var 字号 = parseFloat(cs.fontSize) || 12
      var 行高 = parseFloat(cs.lineHeight) || 20
      // 格坐标：指针是**缩放后**的坐标，而字号/行高/scrollTop 是布局空间的 ⇒ 差值先除回来（决策 62），
      // 否则 150% 下点第 3 格会被算成第 4 格（列号差 1.5 倍，htop 里就是点错标签）。
      return {
        col: Math.floor((toLayoutPx(e.clientX - r.left) - 8) / (字号 * 0.6)) + 1,
        row: Math.floor((toLayoutPx(e.clientY - r.top) - 6 + out.scrollTop) / 行高) + 1,
        修饰: { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey },
      }
    }
    var 发 = function (e, kind, button) {
      if (made.pty !== true || made.termId === '') return false
      var g = 格(e)
      var seq = mouseReport({ mode: made.modes === null ? 'none' : made.modes.mouseTracking, kind: kind, button: button, col: g.col, row: g.row, pressed: made.pressed, shift: g.修饰.shift, alt: g.修饰.alt, ctrl: g.修饰.ctrl })
      if (seq === null) return false
      e.preventDefault()
      termSendKeys(made, seq)
      return true
    }
    out.addEventListener('mousedown', function (e) { made.pressed = true; 发(e, 'down', e.button) })
    out.addEventListener('mouseup', function (e) { 发(e, 'up', e.button); made.pressed = false })
    out.addEventListener('mousemove', function (e) { 发(e, 'move', e.button) })
    out.addEventListener('wheel', function (e) { if (发(e, e.deltaY < 0 ? 'wheelUp' : 'wheelDown', 0)) e.preventDefault() }, { passive: false })
  }

  /**
   * 把正文区量到的行列报给 PTY（**只在 PTY 档**）：TUI 程序与 shell 的换行都看这个数。
   * 列数按等宽字符宽度估——估偏一点只是排版偏一点，与真终端的行为一致（估不准就用不了）。
   */
  function syncTerminalSize(made) {
    if (made.pty !== true || made.termId === '') return
    var out = made.out
    var cs = getComputedStyle(out)
    var 字号 = parseFloat(cs.fontSize) || 12
    var 行高 = parseFloat(cs.lineHeight) || 20
    var cols = Math.max(20, Math.floor((out.clientWidth - 24) / (字号 * 0.6)))
    var rows = Math.max(5, Math.floor((out.clientHeight - 20) / 行高))
    var key = cols + 'x' + rows
    if (made.sizing === key) return
    made.sizing = key
    termPost('/terminal/resize', { id: made.termId, cols: cols, rows: rows })
  }

  /** 打开一个文件的改动页（按地址 reveal）。 */
  function openDiff(rel) {
    var tab = openDockTab('diff', rel, rel.slice(rel.lastIndexOf('/') + 1))
    return tab
  }

  /* ansi-core:start —— **生成区段，别手改**（源：packages/core/src/terminal/ansi.ts；生成器：.scratch/dsh-style-port/port-ansi.mjs）。
     终端文本 → 带颜色的行：SGR 状态机 + 回车/退格/擦行的光标重放 + token 配色。
     判据钉住「这一段 == 用当前 core 源剥类型后的产物」（改 core 就得重跑生成器）。 */
  /**
   * 终端文本 → **带颜色的行**（spec/web-terminal.md 的「真终端」那一片）。
   *
   * 取源：dsh `ui-primitives/src/ansi.ts`（443 行，完整逐格渲染器：宽字符、光标重放、cell 网格）。
   * 我们做的是**同一件事的子集**，结构照它来：
   * ① **状态机而不是累积序列**（它那段注释是踩出来的：把序列历史攒起来重放会让「换色但不 reset」的输出
   *    退化成 O(n²)）；属性闭合码（`39`/`49`/`22`/`23`/`24`/`27`/`29`）要真闭合，不是往上叠；
   * ② **一行的光标语义要重放**（`\r` 回行首、`\b` 退一格、`ESC[K` 擦到行尾）——进度条就是靠 `\r`
   *    原地重画的，把 `\r` 当换行会让它刷出一屏；
   * ③ 基础 8/16 色**映射到本页语义 token**（dsh 的表逐条照搬：黑/白 → 主墨、亮黑 → 三级墨、
   *    红 → error、绿 → success、黄 → warn、蓝 → business；**品红与青没有对应 token**，照 dsh 落到字面 rgb）；
   *    256 色与真彩色一律字面 rgb。
   *
   * 不做的（记边界）：滚动区/备用屏（TUI）、鼠标、超链接（OSC 8 会被摘掉）、闪烁。
   * 宽字符只用于**光标列算术**（中日韩/全角占两列），不做字形的双宽渲染——浏览器自己会排。
   */

  /** 一格的图形状态（解析出来的样子）。 */
                              
                                                      
               
                 
               
                  
                 
                    
                       
                    
                                                   
                     
                    
   

  /** 一段连续同态的文本。 */
                             
                
                    
   

  /** 一行（渲染单位：换行与光标重放都在行内解决）。 */
                                   

  /** 基础 8/16 色 → 语义 token（**逐条照搬 dsh**；没有对应 token 的品红/青不出现在表里）。 */
  const TOKEN_BY_BASIC                         = {
    '0,0,0': 'var(--daluo-alias-label-primary)',
    '255,255,255': 'var(--daluo-alias-label-primary)',
    '85,85,85': 'var(--daluo-alias-label-tertiary)',
    '187,0,0': 'var(--daluo-alias-state-error-primary)',
    '255,85,85': 'var(--daluo-alias-state-error-secondary)',
    '0,187,0': 'var(--daluo-alias-state-success-primary)',
    '0,255,0': 'var(--daluo-alias-state-success-secondary)',
    '187,187,0': 'var(--daluo-alias-state-warn-primary)',
    '255,255,85': 'var(--daluo-alias-state-warn-secondary)',
    '0,0,187': 'var(--daluo-alias-state-business-primary)',
    '85,85,255': 'var(--daluo-static-blue-400)',
  }

  /** 扩展色（`38;5;N`）的前 16 项：xterm 缺省调色板（与上表的 16 个 rgb 一致）。 */
  const BASIC_RGB                    = [
    '0,0,0', '187,0,0', '0,187,0', '187,187,0', '0,0,187', '187,0,187', '0,187,187', '187,187,187',
    '85,85,85', '255,85,85', '85,255,85', '255,255,85', '85,85,255', '255,85,255', '85,255,255', '255,255,255',
  ]

  /** 256 色里 16–231 的 6×6×6 立方 + 232–255 的灰阶（xterm 的标准算法）。 */
  function xterm256(index        )         {
    if (index < 16) return BASIC_RGB[index] ?? '255,255,255'
    if (index < 232) {
      const n = index - 16
      const steps = [0, 95, 135, 175, 215, 255]
      const r = steps[Math.floor(n / 36)] ?? 0
      const g = steps[Math.floor((n % 36) / 6)] ?? 0
      const b = steps[n % 6] ?? 0
      return `${r},${g},${b}`
    }
    const level = 8 + (index - 232) * 10
    return `${level},${level},${level}`
  }

  /** rgb 三元组 → 前景/背景用的值（先查 token 表，查不到才字面 rgb；三元组统一写成 `r, g, b` 便于读）。 */
  function colorValue(triple        )         {
    const token = TOKEN_BY_BASIC[triple]
    if (token !== undefined) return token
    return `rgb(${triple.split(',').join(', ')})`
  }

  /** 一格的图形状态（可变副本，逐码更新）。 */
  function emptyStyle()                                                     {
    return { fg: '', bg: '' }
  }

  /** 应用一段 SGR 参数（`m` 的中间部分，已去掉 `ESC[` 与 `m`）。 */
  function applySgr(style           , params                   )       {
    const list = params.length === 0 ? [0] : params
    for (let i = 0; i < list.length; i += 1) {
      const code = list[i] 
      if (code === 0) {
        delete style.fg
        delete style.bg
        delete style.bold
        delete style.dim
        delete style.italic
        delete style.underline
        delete style.strike
        delete style.reverse
        delete style.hidden
        continue
      }
      if (code === 1) { style.bold = true; continue }
      if (code === 2) { style.dim = true; continue }
      if (code === 3) { style.italic = true; continue }
      if (code === 4) { style.underline = true; continue }
      if (code === 7) { style.reverse = true; continue }
      if (code === 8) { style.hidden = true; continue }
      if (code === 9) { style.strike = true; continue }
      // 属性闭合码：**真闭合**（不是往上叠）——chalk 一类工具每条都写它们
      if (code === 22) { delete style.bold; delete style.dim; continue }
      if (code === 23) { delete style.italic; continue }
      if (code === 24) { delete style.underline; continue }
      if (code === 27) { delete style.reverse; continue }
      if (code === 28) { delete style.hidden; continue }
      if (code === 29) { delete style.strike; continue }
      if (code === 39) { delete style.fg; continue }
      if (code === 49) { delete style.bg; continue }
      // 前景 30–37 / 90–97，背景 40–47 / 100–107
      if (code >= 30 && code <= 37) { style.fg = colorValue(BASIC_RGB[code - 30] ); continue }
      if (code >= 90 && code <= 97) { style.fg = colorValue(BASIC_RGB[code - 90 + 8] ); continue }
      if (code >= 40 && code <= 47) { style.bg = colorValue(BASIC_RGB[code - 40] ); continue }
      if (code >= 100 && code <= 107) { style.bg = colorValue(BASIC_RGB[code - 100 + 8] ); continue }
      // 38/48：`;5;N` 256 色 或 `;2;r;g;b` 真彩色
      if (code === 38 || code === 48) {
        const kind = list[i + 1]
        if (kind === 5 && list[i + 2] !== undefined) {
          const value = colorValue(xterm256(list[i + 2] ))
          if (code === 38) style.fg = value
          else style.bg = value
          i += 2
          continue
        }
        if (kind === 2 && list[i + 4] !== undefined) {
          const value = colorValue(`${list[i + 2] },${list[i + 3] },${list[i + 4] }`)
          if (code === 38) style.fg = value
          else style.bg = value
          i += 4
          continue
        }
      }
    }
  }

  /** 一格：字符 + 它落笔时的状态。 */
                  
              
                    
   

  /**
   * 重放一行的光标语义（`\r` 回行首、`\b` 退一格、`ESC[K` 擦到行尾），
   * 顺带把 SGR 吃进状态里——返回这一行的格子。
   */
  function replayLine(raw        )         {
    const cells         = []
    let col = 0
    const style = emptyStyle()
    let i = 0
    /** 在当前列写一个字（列算术要把宽字符算两列）。 */
    const put = (ch        )       => {
      if (ch === '\t') {
        const next = (Math.floor(col / 8) + 1) * 8
        while (col < next) {
          cells[col] = { ch: ' ', style: { ...style } }
          col += 1
        }
        return
      }
      cells[col] = { ch, style: { ...style } }
      col += isWide(ch) ? 2 : 1
      if (isWide(ch)) cells[col - 1] = { ch: '', style: { ...style } }
    }
    while (i < raw.length) {
      const ch = raw[i] 
      if (ch === '\x1b') {
        const next = raw[i + 1]
        if (next === '[') {
          // CSI：参数（0x30-0x3f）+ 中间字节（0x20-0x2f）+ 终止字节（0x40-0x7e）
          let end = i + 2
          while (end < raw.length) {
            const code = raw.charCodeAt(end)
            if (code >= 0x40 && code <= 0x7e) break
            end += 1
          }
          if (end >= raw.length) break // 半截序列：丢掉（净化器已经保证只剩完整的）
          const final = raw[end] 
          const body = raw.slice(i + 2, end)
          if (final === 'm') {
            const params = body
              .split(';')
              .map((piece) => (piece === '' ? 0 : Number.parseInt(piece, 10)))
              .filter((n) => Number.isFinite(n))
            applySgr(style, params)
          } else if (final === 'K') {
            // EL（擦行）：0/缺省 = 光标到行尾；1 = 行首到光标；2 = **整行**（光标不动——真终端如此，
            // 所以 `ESC[2K` 后面常跟一个 `\r`；两个一起才把整行清干净再从头写）。
            const mode = body === '' ? 0 : Number.parseInt(body, 10)
            if (mode === 0) cells.length = Math.min(cells.length, col)
            if (mode === 1) for (let c = 0; c < Math.min(col, cells.length); c += 1) cells[c] = { ch: ' ', style: { ...style } }
            if (mode === 2) cells.length = 0
          }
          i = end + 1
          continue
        }
        // 非 CSI 的转义（OSC 之类）：净化器已摘，这里再兜一层
        i += 2
        continue
      }
      if (ch === '\r') { col = 0; i += 1; continue }
      if (ch === '\b') { col = Math.max(0, col - 1); i += 1; continue }
      if (ch === '\x07') { i += 1; continue }
      put(ch)
      i += 1
    }
    return cells
  }

  /** 格子 → 段（相邻同态合并；行尾空白丢掉——被擦掉的部分不该撑出空白）。 */
  function spansOf(cells        )           {
    const spans             = []
    let last = cells.length - 1
    while (last >= 0 && (cells[last] === undefined || (cells[last] .ch === ' ' || cells[last] .ch === ''))) last -= 1
    for (let i = 0; i <= last; i += 1) {
      const cell = cells[i]
      if (cell === undefined) continue
      if (cell.ch === '') continue // 宽字符的第二格
      const style = resolveStyle(cell.style)
      const prev = spans[spans.length - 1]
      if (prev !== undefined && sameStyle(prev.style, style)) prev.text += cell.ch
      else spans.push({ text: cell.ch, style })
    }
    return spans
  }

  /** 反显在此处落地（交换前景/背景），与 dsh 交给 anser 做的事一致。 */
  function resolveStyle(style           )            {
    const out            = { ...style }
    for (const key of Object.keys(out)                       ) {
      if (out[key] === undefined || out[key] === false || out[key] === '') delete out[key]
    }
    if (out.reverse === true) {
      const fg = out.fg
      const bg = out.bg
      delete out.reverse
      // 反显 = 交换：只有一个色时，它去背景，前景回到默认墨色（**不是**原样留着——那就没交换）
      if (fg !== undefined) out.bg = fg
      if (bg !== undefined) out.fg = bg
      else delete out.fg
      if (fg === undefined && bg === undefined) { out.bg = 'var(--daluo-alias-label-primary)'; out.fg = 'var(--daluo-alias-bg-base)' }
    }
    return out
  }

  function sameStyle(a           , b           )          {
    const keys                      = ['fg', 'bg', 'bold', 'dim', 'italic', 'underline', 'strike', 'hidden']
    return keys.every((key) => a[key] === b[key])
  }

  /** 字符占几列（中日韩/全角/emoji = 2）：只用于光标列算术。 */
  function isWide(ch        )          {
    const code = ch.codePointAt(0)
    if (code === undefined || code < 0x1100) return false
    return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\uff01-\uff60\u3000-\u303e]/u.test(ch)
  }

  /**
   * 终端文本 → 行数组（每行是一串带状态的段）。**纯函数**：判据拿真终端吐的字节跑。
   * 换行切行；行内的 `\r`/`\b`/`ESC[K` 由 {@link replayLine} 重放（进度条靠它）。
   */
  function ansiLines(text        )             {
    return text.split('\n').map((line) => spansOf(replayLine(line)))
  }

  /** 一段文本里有没有 SGR（页面据此跳过整段的分段开销）。 */
  function hasSgr(text        )          {
    return text.indexOf('\x1b[') >= 0
  }
  /* ansi-core:end */

  /* keys-core:start —— 纯函数区段：按键 → 送进 PTY 的字节（判据拿真按键形状跑）。 */
  /**
   * 一个按键 → 该往 PTY 写的字节；null = 这个键不接管（交给浏览器/IME）。
   * 覆盖终端里最常用的：可见字符、回车、退格、方向键、Home/End/Delete/Tab/翻页，
   * 以及 **Ctrl 字母**（Ctrl-C 中断、Ctrl-A/E 行首行尾、Ctrl-U/K 删到行首尾、Ctrl-W 删词、Ctrl-L 清屏、Ctrl-D 结束输入）。
   * 不认的组合返回 null——别把浏览器的快捷键吃掉。
   */
  function keyBytes(e) {
    // **Cmd（meta）一概不接管**：macOS 上它是应用修饰键——Cmd-C/Cmd-V/Cmd-A 是复制/粘贴/全选，
    // 送进 PTY 会变成 ETX 之类（判据当场抓到这个：Cmd-C 被映射成 Ctrl-C）。
    // Windows/Linux 的复制粘贴走 Ctrl-Shift-C/V，不冲突。
    if (e.metaKey === true) return null
    if (e.ctrlKey === true) {
      if (e.key === 'Control' || e.key === 'Alt' || e.key === 'Shift') return null
      var key = String(e.key || '').toLowerCase()
      if (key.length === 1 && key >= 'a' && key <= 'z') return String.fromCharCode(key.charCodeAt(0) - 96)
      return null
    }
    var key = String(e.key || '')
    var base = cursorKeyBytes(key, e.applicationCursorKeys === true)
    if (base === null) base = plainKeyBytes(key)
    if (base === null) return null
    // Alt-<键> = **ESC 前缀**（真终端如此：Alt-← 送的是 ESC ESC [ D，不是 ESC [ D）
    return e.altKey === true ? '' + base : base
  }
  /** 光标键的两个方言：应用光标键模式（DECCKM）下是 ESC O x（vim/htop 认这个）。 */
  var CURSOR_KEYS = {
    ArrowUp: ['A', '[A'],
    ArrowDown: ['B', '[B'],
    ArrowRight: ['C', '[C'],
    ArrowLeft: ['D', '[D'],
    Home: ['H', '[H'],
    End: ['F', '[F'],
  }
  /** 方向键/Home/End 按 DECCKM 编码（其余键与模式无关）。 */
  function cursorKeyBytes(key, applicationCursorKeys) {
    var pair = CURSOR_KEYS[key]
    if (pair === undefined) return null
    return '' + (applicationCursorKeys === true ? 'O' : '[') + pair[0]
  }
  /** 粘贴：应用要括号粘贴就用 ESC[200~ … ESC[201~ 包起来（否则应用把里面的换行当「提交」）。 */
  function pasteBytes(text, bracketed) {
    if (bracketed !== true) return text
    return '[200~' + text + '[201~'
  }
  /**
   * 鼠标上报（SGR 编码 ESC[<b;x;yM 按下 / m 松开；滚轮是 64/65）。x 与 y 是**从 1 开始**的格坐标。
   * kind：down/up/move/wheelUp/wheelDown；mode 决定哪些事件该发（x10 只按下、vt200 按下+松开、
   * drag 加拖动、any 连移动都发）；none 返回 null（交给浏览器做选区/滚动）。
   */
  function mouseReport(input) {
    var mode = input.mode
    if (mode === 'none' || mode === undefined || mode === null) return null
    var kind = input.kind
    if (mode === 'x10' && kind !== 'down') return null
    if (mode === 'vt200' && kind === 'move') return null
    if (mode === 'drag' && kind === 'move' && input.pressed !== true) return null
    var b = 0
    if (kind === 'wheelUp') b = 64
    else if (kind === 'wheelDown') b = 65
    else if (kind === 'down' || kind === 'up' || kind === 'move') {
      // **松开也带按钮号**（SGR 编码里小写 m 的那一位说的是「哪一个键松开了」）；
      // **移动且没按着**时用 3 = 「没有键」（xterm 的约定，不是 0）
       if (input.button === 1) b = 1
      else if (input.button === 2) b = 2
      if (kind === 'move') b = input.pressed === true ? b + 32 : 35
    }
    if (input.shift === true) b += 4
    if (input.alt === true) b += 8
    if (input.ctrl === true) b += 16
    var 松 = kind === 'up' ? 'm' : 'M'
    return '[<' + b + ';' + Math.max(1, Math.round(input.col)) + ';' + Math.max(1, Math.round(input.row)) + 松
  }
  /** 不带修饰键的单键映射（null = 不接管）。 */
  function plainKeyBytes(key) {
    if (key === 'Enter') return '\r'
    if (key === 'Backspace') return ''
    if (key === 'Tab') return '\t'
    if (key === 'Escape') return ''
    if (key === 'ArrowUp') return '[A'
    if (key === 'ArrowDown') return '[B'
    if (key === 'ArrowRight') return '[C'
    if (key === 'ArrowLeft') return '[D'
    if (key === 'Home') return '[H'
    if (key === 'End') return '[F'
    if (key === 'Delete') return '[3~'
    if (key === 'PageUp') return '[5~'
    if (key === 'PageDown') return '[6~'
    if (key.length === 1) return key
    return null
  }
  /* keys-core:end */

  /* term-core:start —— 纯函数区段：终端页的两条呈现规则（判据拿这段源码跑真输入）。 */
  /** 输出文本的**页面侧**上限：超了从前面丢（服务端的回滚还在，重开这页读得回来）。 */
  var TERM_PAGE_MAX_CHARS = 200 * 1024
  /** 追加之后要不要把视图钉到底：**用户往上翻了就别抢他的滚动**（差 8px 内才算"在底部"）。 */
  function termPinned(scrollTop, clientHeight, scrollHeight) {
    return scrollTop + clientHeight >= scrollHeight - 8
  }
  /** 超出上限时该丢多少字符（从头丢到进界；没超就是 0）。 */
  function termTrimLength(text, max) {
    return text.length <= max ? 0 : text.length - max
  }
  /* term-core:end */

  /**
   * 终端页（spec/web-terminal.md）：服务端一枚**持久行式 shell**（core 的 TerminalRegistry），
   * 页面只做三件事：铺 motd、跟着增量画、把输入行写回去。四条纪律：
   * ① **退出立刻画出来**（status 帧到就把输入行禁掉、给重启钮）——不让人对着死终端敲空气；
   * ② **清屏只清这一页**（服务端回滚不动：真相在那边，重开这页读得回来）；
   * ③ 关掉这枚标签 = **关掉那个 shell**（长驻进程不留在后台当孤儿）；
   * ④ 增量是 SSE（/terminal/events，与 /events /live 同族）：断线由浏览器自己重连。
   */
  function makeTerminalPage(tab) {
    var page = tplPage('tpl-terminal')
    var made = {
      tab: tab, page: page,
      out: page.querySelector('.tout'),
      status: page.querySelector('.tstatus'),
      input: page.querySelector('.tline'),
      termId: '', es: null, dead: false, history: [], at: 0,
      buf: '', live: null, busy: false, pty: false, sizing: '', pending: '', flushTimer: null, screenTimer: null,
      modes: null, pressed: false, composingUntil: 0,
    }
    page.querySelector('.tclear').onclick = function () { made.out.textContent = ''; made.buf = ''; made.live = null } // 只清页面
    page.querySelector('.tsig').onclick = function () { termPost('/terminal/signal', { id: made.termId, signal: 'SIGINT' }) }
    page.querySelector('.trestart').onclick = function () { startTerminal(made, true) }
    page.querySelector('.tform').onsubmit = function (e) {
      e.preventDefault()
      if (made.pty === true) return // PTY 档：回车也走按键转发（上面那支 onkeydown）
      var text = made.input.value
      if (text === '' || made.dead || made.termId === '') return
      made.history.push(text)
      made.at = made.history.length
      made.input.value = ''
      made.busy = true // 跑起来了：光标先收掉（真终端里光标在输入行那一侧）
      // **页面自己画「你敲的那一行」**：管道没有 tty 回显（实测：echo aaa 只回输出行，
      // 输入行不进流），所以正文里原本看不到敲的是什么。它落点正好在 shell 已打出的提示符之后
      // （提示符没有换行）⇒ 读起来与真终端一致。重连时快照会覆盖掉本地这段（如实：那是服务端那份真相）。
      termAppend(made, text + NL)
      termPost('/terminal/send', { id: made.termId, text: text })
      made.busy = false
    }
    // 历史（本页的、只活在这一页里）：与 dsh 的终端面板同一条最小可用线
    /**
     * 输入区两种档（POST /terminal 回的 pty 决定）：
     * · **真 PTY**：**按键转发**——一个键一个字节送过去，行编辑/历史/Tab 补全/Ctrl-C 全由 shell 的
     *   readline 与行规程做，**回显也由 PTY 给**（页面不再自己画那一行，否则会画两遍）；
     * · 管道档：整行写进去 + 页面自己画那一行 + ↑↓ 用页面自己的历史（没有 readline）。
     */
    made.input.onkeydown = function (e) {
      if (made.dead || made.termId === '') return
      if (made.pty === true) {
        // **组合中的按键一个字节都不发**（那是输入法的）：中文打「你好」时 keydown 是 Process/229，
        // 转发出去会变成拼音字母（提交的文本另走 compositionend，见下）。
        if (isComposingKey(e, made.composingUntil, Date.now())) return
        var bytes = keyBytes({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, applicationCursorKeys: made.modes !== null && made.modes.applicationCursorKeys === true })
        if (bytes === null) return
        e.preventDefault()
        made.input.value = '' // 输入框只是**按键的落点**：一行不留，回显看正文
        termSendKeys(made, bytes)
        return
      }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      if (made.history.length === 0) return
      e.preventDefault()
      made.at = e.key === 'ArrowUp' ? Math.max(0, made.at - 1) : Math.min(made.history.length, made.at + 1)
      made.input.value = made.at >= made.history.length ? '' : made.history[made.at]
    }
    /**
     * **输入法提交**：中文走的是这条路（keydown 全被组合吃掉）——把 compositionend 给的文本原样转发。
     * 组合中显示在输入框里的候选文本由输入法自己管（我们不清空，免得把候选窗揭掉）。
     */
    made.input.oncompositionend = function (e) {
      made.composingUntil = Date.now() + 10
      if (made.pty !== true || made.dead || made.termId === '') return
      var text = e.data === undefined || e.data === null || e.data === '' ? made.input.value || '' : e.data
      if (text === '') return
      made.input.value = ''
      termSendKeys(made, text)
      if (made.flushTimer !== null && made.flushTimer !== undefined) { clearTimeout(made.flushTimer); made.flushTimer = null }
      var 批 = made.pending || ''
      made.pending = ''
      if (批 !== '') termPost('/terminal/send', { id: made.termId, text: 批, raw: true })
    }
    made.input.oncompositionstart = function () { made.composingUntil = Date.now() + 10 }
    // 粘贴：整段原样写进去（终端里 Ctrl-V/右键粘贴就是这个语义）
    made.input.addEventListener('paste', function (e) {
      if (made.pty !== true || made.dead || made.termId === '') return
      var text = e.clipboardData === null || e.clipboardData === undefined ? '' : e.clipboardData.getData('text')
      if (text === '') return
      e.preventDefault()
      termSendKeys(made, pasteBytes(text, made.modes !== null && made.modes.bracketedPaste === true))
      if (made.flushTimer !== null && made.flushTimer !== undefined) { clearTimeout(made.flushTimer); made.flushTimer = null }
      var 批 = made.pending || ''
      made.pending = ''
      if (批 !== '') termPost('/terminal/send', { id: made.termId, text: 批, raw: true })
    })
    // 关这枚标签 = 收掉这个 shell（不留在后台）
    made.dispose = function () {
      if (made.screenTimer !== null) clearInterval(made.screenTimer)
      if (made.es !== null) made.es.close()
      if (made.termId !== '') termPost('/terminal/close', { id: made.termId })
    }
    startTerminal(made, false)
    return made
  }

  /**
   * 把一段终端文本画上去：**按行、按段上色**（ansiLines），并把「还没换行的那一行」做成一个会重画的
   * 活行——进度条靠回车原地重画，必须重画那一行而不是再追加一行。
   * 光标块：不在跑命令时，在活行末尾画一个方块（真终端的那个光标）。
   */
  function termAppend(made, text) {
    if (text === '') return
    var out = made.out
    var pinned = termPinned(out.scrollTop, out.clientHeight, out.scrollHeight)
    made.buf += text
    var cut = made.buf.lastIndexOf(NL)
    if (cut >= 0) {
      made.buf.slice(0, cut).split(NL).forEach(function (line) { out.appendChild(termLineEl(line)) })
      made.buf = made.buf.slice(cut + 1)
    }
    if (made.live === null) {
      made.live = el('span', 'tline-live')
      out.appendChild(made.live)
    }
    termRedrawLive(made)
    var drop = termTrimLength(out.textContent || '', TERM_PAGE_MAX_CHARS)
    if (drop > 0) out.textContent = (out.textContent || '').slice(drop)
    if (pinned) out.scrollTop = out.scrollHeight
  }

  /** 只重画活行（不追加新行）：busy 切换与每次来料都走它。 */
  function termRedrawLive(made) {
    if (made.live === null) return
    made.live.textContent = ''
    var spans = ansiLines(made.buf)[0] || []
    spans.forEach(function (span) { made.live.appendChild(termSpanEl(span)) })
    if (made.busy !== true) made.live.appendChild(el('span', 'tcursor', ' '))
  }

  /** 一行（已完结）：按段上色 + 换行。 */
  function termLineEl(line) {
    var wrap = el('span', 'tdone')
    var spans = ansiLines(line)[0] || []
    spans.forEach(function (span) { wrap.appendChild(termSpanEl(span)) })
    wrap.appendChild(document.createTextNode(NL))
    return wrap
  }

  /** 一个段：把 ANSI 解的样式落到元素上（颜色是 token 或字面 rgb，与 core 的 ansi.ts 同源）。 */
  function termSpanEl(span) {
    var node = el('span', '', span.text)
    var style = span.style || {}
    if (style.fg) node.style.color = style.fg
    if (style.bg) node.style.backgroundColor = style.bg
    if (style.bold === true) node.style.fontWeight = '700'
    if (style.dim === true) node.style.opacity = '0.7'
    if (style.italic === true) node.style.fontStyle = 'italic'
    if (style.underline === true) node.style.textDecoration = 'underline'
    if (style.strike === true) node.style.textDecoration = 'line-through'
    if (style.hidden === true) node.style.visibility = 'hidden'
    return node
  }

  function termPost(path, body) {
    return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j } }) })
      .catch(function () { return { status: 0, j: {} } })
  }

  function termMarkDead(made, status) {
    made.dead = true
    made.input.disabled = true
    made.page.querySelector('.trestart').hidden = false
    // 退出的会话**顺手从服务端表里清掉**：进程已经没了，只剩一份不会再长的回滚；
    // 不清的话每「退出一次 + 重启一次」都在表里留一条（页面上的正文不受影响）。
    if (made.termId !== '') { termPost('/terminal/close', { id: made.termId }); made.termId = '' }
    made.status.textContent = status && status.kind === 'exited'
      ? '已退出（' + (status.exitCode === null || status.exitCode === undefined ? '信号 ' + String(status.signal) : 'exit ' + status.exitCode) + '）'
      : '已退出'
  }

  /** 开一枚新会话（首次进这页 / 死了之后重启）：拿 motd → 铺上 → 订增量。 */
  function startTerminal(made, restart) {
    if (made.es !== null) { made.es.close(); made.es = null }
    // 重启 = 新会话：正文由首帧快照整段覆盖（旧那一段自然退场），所以这里不往页面上补任何标记
    if (restart) made.out.textContent = ''
    made.dead = false
    made.input.disabled = false
    made.page.querySelector('.trestart').hidden = true
    made.status.textContent = '连接中…'
    termPost('/terminal', {}).then(function (res) {
      if (res.status !== 201) {
        made.status.textContent = '开不起来（' + (res.j.error || res.status) + '）'
        termMarkDead(made, null)
        return
      }
      made.termId = res.j.id
      made.pty = res.j.pty === true
      made.status.textContent = '会话 ' + res.j.id + (typeof res.j.pid === 'number' ? ' · pid ' + res.j.pid : '') + (made.pty === true ? '' : '（管道档：无行编辑）')
      if (made.pty === true) {
        made.input.placeholder = '直接敲（方向键 / Tab / Ctrl-C 都通）'
        syncTerminalSize(made)
        wireTerminalMouse(made) // 鼠标上报（应用开了才发，没开就交给浏览器）
        startScreenPoll(made) // **屏幕档**：按格子渲染（TUI / 行编辑都靠它）
      }
      // **正文只由增量流那一份给**（首帧是整段回滚）：两处都画会把启动输出画两遍（活体踩到过）。
      if (res.j.status && res.j.status.kind === 'exited') { termMarkDead(made, res.j.status); return }
      var es = new EventSource('/terminal/events?id=' + encodeURIComponent(made.termId))
      made.es = es
      es.onmessage = function (ev) {
        var frame = null
        try { frame = JSON.parse(ev.data) } catch (e) { return }
        if (frame === null) return
        if (frame.kind === 'chunk') termAppend(made, String(frame.text || ''))
        // 快照：**整段覆盖**（服务端那份是真相）——重连/重开这页都幂等，不会叠出两份。
        // **必须走同一条绘制路**（termAppend）：直接 textContent 赋值会把 ANSI 转义当文本画出来
        // （活体一眼看到转义序列被当文本画出来那种东西——上色逻辑只在 termAppend 里）。
        if (frame.kind === 'snapshot') {
          made.out.textContent = ''
          made.buf = ''
          made.live = null
          termAppend(made, String(frame.text || ''))
          made.out.scrollTop = made.out.scrollHeight
        }
        if (frame.kind === 'status' && frame.status && frame.status.kind === 'exited') {
          termMarkDead(made, frame.status)
          es.close()
          made.es = null
        }
      }
      es.onerror = function () { /* 增量可丢：断了浏览器会自己重连（回滚仍在服务端） */ }
    })
    made.input.focus()
  }

  /** 引导页（逐条对 dsh GuideBody）：一枚灰罗盘 + 注册表里每个类型一枚入口胶囊，居中、无标题。 */
  function makeGuidePage(tab) {
    var page = tplPage('tpl-guide')
    var box = page.querySelector('.guide')
    var hero = el('span', 'guidehero')
    hero.appendChild(compassGlyph(56)) // dsh 的 hero 就是 56px 那枚
    box.appendChild(hero)
    var entries = dockGuideEntries()
    var described = guideShowsDesc(entries.length)
    entries.forEach(function (k) {
      var btn = el('button', 'guideentry')
      btn.type = 'button'
      btn.setAttribute('data-kind', k.kind)
      var icon = el('span', 'guideicon')
      var size = described ? 26 : 22 // 带描述时图标大一档（dsh：size={description === undefined ? 22 : 26}）
      icon.appendChild(dockKindGlyph(k.kind, size)) // **类型自己的字形**（不是一律文件夹）
      btn.appendChild(icon)
      var text = el('span', 'guidetext')
      text.appendChild(el('span', 'guidetitle', k.kindTitle))
      if (described) text.appendChild(el('span', 'guidedesc', k.desc))
      btn.appendChild(text)
      btn.onclick = function () { openDockTab(k.kind, '', k.kindTitle, { replace: tab.id }) }
      box.appendChild(btn)
    })
    return { tab: tab, page: page, box: box }
  }


  function humanSize(n) {
    if (n < 1024) return n + 'B'
    if (n < 1048576) return Math.round(n / 1024) + 'KB'
    return (n / 1048576).toFixed(1) + 'MB'
  }

/* icons-core:start —— 生成区段（node .scratch/dsh-style-port/port-icons.mjs；源：dsh ui-primitives
     code-file-icon-artwork.ts / code-file-types.ts / FileTypeIcon.tsx，2026-09-17）。判据钉键数：
     CODE_ART 必须 48 键、CODE_NAME 28、CODE_EXT 107、TRAD_EXT 49、TRAD_NAME 3。 */
  var CODE_ART = {
    'angular': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F8ECEF" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#DD0031" d="M16.712 17.711H7.288l-1.204 2.916L12 24l5.916-3.373-1.204-2.916ZM14.692 0l7.832 16.855.814-12.856L14.692 0ZM9.308 0 .662 3.999l.814 12.856L9.308 0Zm-.405 13.93h6.198L12 6.396 8.903 13.93Z"/></g>',
    'c': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#EEF4F8" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#659AD2" d="M16.5921 9.1962s-.354-3.298-3.627-3.39c-3.2741-.09-4.9552 2.474-4.9552 6.14 0 3.6651 1.858 6.5972 5.0451 6.5972 3.184 0 3.5381-3.665 3.5381-3.665l6.1041.365s.36 3.31-2.196 5.836c-2.552 2.5241-5.6901 2.9371-7.8762 2.9201-2.19-.017-5.2261.034-8.1602-2.97-2.938-3.0101-3.436-5.9302-3.436-8.8002 0-2.8701.556-6.6702 4.047-9.5502C7.444.72 9.849 0 12.254 0c10.0422 0 10.7172 9.2602 10.7172 9.2602z"/></g>',
    'clojure': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F1F7EC" stroke="#DCEAD2" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><g fill="none"><path d="M64 0C28.712 0 0 28.6 0 63.751c0 35.155 28.712 63.753 64 63.753s64-28.598 64-63.753C128 28.6 99.288 0 64 0" fill="#FFF"/><path d="M61.659 64.898a265.825 265.825 0 00-1.867 4.12c-2.322 5.241-4.894 11.62-5.834 15.706-.337 1.455-.546 3.258-.542 5.258 0 .79.043 1.622.11 2.469a30.74 30.74 0 0010.533 1.87 30.796 30.796 0 009.642-1.566 18.09 18.09 0 01-2.011-2.12c-4.11-5.221-6.403-12.872-10.031-25.737M46.485 38.96c-7.85 5.51-12.986 14.6-13.005 24.9.019 10.145 5.001 19.116 12.653 24.65 1.877-7.789 6.582-14.92 13.637-29.214a114.691 114.691 0 00-1.43-3.72c-1.955-4.884-4.776-10.556-7.294-13.124-1.283-1.342-2.84-2.502-4.561-3.492" fill="#91DC47"/><path d="M90.697 98.798c-4.05-.506-7.392-1.116-10.317-2.144a36.708 36.708 0 01-16.32 3.807c-20.293 0-36.742-16.383-36.745-36.602 0-10.97 4.852-20.805 12.528-27.512-2.053-.495-4.194-.783-6.38-.779-10.782.101-22.162 6.044-26.9 22.095-.443 2.337-.337 4.103-.337 6.197 0 31.818 25.895 57.613 57.835 57.613 19.561 0 36.841-9.682 47.305-24.489-5.66 1.405-11.103 2.077-15.763 2.091-1.747 0-3.387-.093-4.906-.277" fill="#63B132"/><path d="M79.829 87.634c.357.176 1.167.464 2.293.783 7.579-5.542 12.504-14.469 12.523-24.558h-.003c-.028-16.82-13.693-30.43-30.582-30.462a30.765 30.765 0 00-9.602 1.554c6.21 7.05 9.196 17.127 12.084 28.148l.005.013c.005.009.924 3.06 2.501 7.11 1.566 4.042 3.797 9.048 6.23 12.696 1.597 2.444 3.354 4.2 4.551 4.716" fill="#90B4FE"/><path d="M17.057 30.311c5.463-3.408 11.04-4.637 15.908-4.593 6.722.02 12.008 2.096 14.544 3.516.612.352 1.194.73 1.764 1.12a36.714 36.714 0 0114.786-3.096c20.295.003 36.747 16.386 36.75 36.601-.003 10.192-4.188 19.408-10.934 26.044a45.3 45.3 0 005.225.29c6.406.004 13.329-1.404 18.52-5.753 3.384-2.84 6.22-6.998 7.792-13.233.307-2.408.484-4.856.484-7.347 0-31.817-25.892-57.614-57.835-57.614-19.372 0-36.508 9.5-47.004 24.065z" fill="#5881D8"/></g></svg>',
    'cmake': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F2F5F7" stroke="#D9E1E7" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#064F8C" d="M62.8.4L.3 123.8l68.1-57.9z"/><path fill="#249847" d="M123.8 127.7l-84-33.9L0 127.7z"/><path fill="#BE2128" d="M128 126.6L65.6 2.5l9.2 102.6z"/><path fill="#CDCDCE" d="M71.9 104l-3.1-34.9L42 92z"/></svg>',
    'cpp': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#E8F2F8" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#00599C" d="M22.394 6c-.167-.29-.398-.543-.652-.69L12.926.22c-.509-.294-1.34-.294-1.848 0L2.26 5.31c-.508.293-.923 1.013-.923 1.6v10.18c0 .294.104.62.271.91.167.29.398.543.652.69l8.816 5.09c.508.293 1.34.293 1.848 0l8.816-5.09c.254-.147.485-.4.652-.69.167-.29.27-.616.27-.91V6.91c.003-.294-.1-.62-.268-.91zM12 19.11c-3.92 0-7.109-3.19-7.109-7.11 0-3.92 3.19-7.11 7.11-7.11a7.133 7.133 0 016.156 3.553l-3.076 1.78a3.567 3.567 0 00-3.08-1.78A3.56 3.56 0 008.444 12 3.56 3.56 0 0012 15.555a3.57 3.57 0 003.08-1.778l3.078 1.78A7.135 7.135 0 0112 19.11zm7.11-6.715h-.79v.79h-.79v-.79h-.79v-.79h.79v-.79h.79v.79h.79zm2.962 0h-.79v.79h-.79v-.79h-.79v-.79h.79v-.79h.79v.79h.79z"/></g>',
    'csharp': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F3EEF7" stroke="#E2D7EA" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#9B4F96" d="M115.4 30.7L67.1 2.9c-.8-.5-1.9-.7-3.1-.7-1.2 0-2.3.3-3.1.7l-48 27.9c-1.7 1-2.9 3.5-2.9 5.4v55.7c0 1.1.2 2.4 1 3.5l106.8-62c-.6-1.2-1.5-2.1-2.4-2.7z"/><path fill="#68217A" d="M10.7 95.3c.5.8 1.2 1.5 1.9 1.9l48.2 27.9c.8.5 1.9.7 3.1.7 1.2 0 2.3-.3 3.1-.7l48-27.9c1.7-1 2.9-3.5 2.9-5.4V36.1c0-.9-.1-1.9-.6-2.8l-106.6 62z"/><path fill="#fff" d="M85.3 76.1C81.1 83.5 73.1 88.5 64 88.5c-13.5 0-24.5-11-24.5-24.5s11-24.5 24.5-24.5c9.1 0 17.1 5 21.3 12.5l13-7.5c-6.8-11.9-19.6-20-34.3-20-21.8 0-39.5 17.7-39.5 39.5s17.7 39.5 39.5 39.5c14.6 0 27.4-8 34.2-19.8l-12.9-7.6zM97 66.2l.9-4.3h-4.2v-4.7h5.1L100 51h4.9l-1.2 6.1h3.8l1.2-6.1h4.8l-1.2 6.1h2.4v4.7h-3.3l-.9 4.3h4.2v4.7h-5.1l-1.2 6h-4.9l1.2-6h-3.8l-1.2 6h-4.8l1.2-6h-2.4v-4.7H97zm4.8 0h3.8l.9-4.3h-3.8l-.9 4.3z"/></svg>',
    'css': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#1572B6"/><text x="10" y="12.8" text-anchor="middle" font-family="Arial,sans-serif" font-size="6.2" font-weight="900" fill="#fff">CSS</text>',
    'dart': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#ECF7FA" stroke="#D5EAF0" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#00c4b3" d="M35.2 34.9l-8.3-8.3v59.7l.1 2.8c0 1.3.2 2.8.7 4.3l65.6 23.1 16.3-7.2-74.4-74.4z"/><path d="M27.7 93.4zm81.9 15.9l-16.3 7.2-65.4-23.1c1.3 4.8 4 10.1 7 13.2l21.3 21.2 47.6.1 5.8-18.6z" fill="#22d3c5"/><path fill="#0075c9" d="M1.7 65.1C-.4 67.3.7 72 4 75.5l14.7 14.8 9.2 3.3c-.3-1.5-.7-3-.7-4.3l-.1-2.8-.2-59.8m82.7 82.6l7.2-16.4-23-65.6c-1.5-.3-3-.6-4.3-.7l-2.9-.1-59.6.1"/><path d="M93.6 27.3c.2 0 .2 0 0 0 .2 0 .2 0 0 0zm16 82l17.7-5.8V54.8l-20.4-20.5c-3-3-8.3-5.8-13.2-7l23.1 65.6" fill="#00a8e1"/><path fill="#00c4b3" d="M90.5 18.2L75.7 3.5c-3.4-3.4-8-4.4-10.4-2.3L26.9 26.6h59.5l2.9.1c1.3 0 2.8.2 4.3.7l-3.1-9.2z"/></svg>',
    'docker': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#E8F4FC" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#2496ED" d="M13.983 11.078h2.119a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.119a.185.185 0 00-.185.185v1.888c0 .102.083.185.185.185m-2.954-5.43h2.118a.186.186 0 00.186-.186V3.574a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m0 2.716h2.118a.187.187 0 00.186-.186V6.29a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.887c0 .102.082.185.185.186m-2.93 0h2.12a.186.186 0 00.184-.186V6.29a.185.185 0 00-.185-.185H8.1a.185.185 0 00-.185.185v1.887c0 .102.083.185.185.186m-2.964 0h2.119a.186.186 0 00.185-.186V6.29a.185.185 0 00-.185-.185H5.136a.186.186 0 00-.186.185v1.887c0 .102.084.185.186.186m5.893 2.715h2.118a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m-2.93 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.083.185.185.185m-2.964 0h2.119a.185.185 0 00.185-.185V9.006a.185.185 0 00-.184-.186h-2.12a.186.186 0 00-.186.186v1.887c0 .102.084.185.186.185m-2.92 0h2.12a.185.185 0 00.184-.185V9.006a.185.185 0 00-.184-.186h-2.12a.185.185 0 00-.184.185v1.888c0 .102.082.185.185.185M23.763 9.89c-.065-.051-.672-.51-1.954-.51-.338.001-.676.03-1.01.087-.248-1.7-1.653-2.53-1.716-2.566l-.344-.199-.226.327c-.284.438-.49.922-.612 1.43-.23.97-.09 1.882.403 2.661-.595.332-1.55.413-1.744.42H.751a.751.751 0 00-.75.748 11.376 11.376 0 00.692 4.062c.545 1.428 1.355 2.48 2.41 3.124 1.18.723 3.1 1.137 5.275 1.137.983.003 1.963-.086 2.93-.266a12.248 12.248 0 003.823-1.389c.98-.567 1.86-1.288 2.61-2.136 1.252-1.418 1.998-2.997 2.553-4.4h.221c1.372 0 2.215-.549 2.68-1.009.309-.293.55-.65.707-1.046l.098-.288Z"/></g>',
    'elixir': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F3EEF6" stroke="#E3D9E8" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><linearGradient id="__DSH_CODE_ICON_INSTANCE__elixir-original-a" gradientUnits="userSpaceOnUse" x1="835.592" y1="-36.546" x2="821.211" y2="553.414" gradientTransform="matrix(.1297 0 0 .2 -46.03 17.198)"><stop offset="0" stop-color="#d9d8dc"/><stop offset="1" stop-color="#fff" stop-opacity=".385"/></linearGradient><path fill-rule="evenodd" clip-rule="evenodd" fill="url(#__DSH_CODE_ICON_INSTANCE__elixir-original-a)" d="M64.4.5C36.7 13.9 1.9 83.4 30.9 113.9c26.8 33.5 85.4 1.3 68.4-40.5-21.5-36-35-37.9-34.9-72.9z"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__elixir-original-b" gradientUnits="userSpaceOnUse" x1="942.357" y1="-40.593" x2="824.692" y2="472.243" gradientTransform="matrix(.1142 0 0 .2271 -47.053 17.229)"><stop offset="0" stop-color="#8d67af" stop-opacity=".672"/><stop offset="1" stop-color="#9f8daf"/></linearGradient><path fill-rule="evenodd" clip-rule="evenodd" fill="url(#__DSH_CODE_ICON_INSTANCE__elixir-original-b)" d="M64.4.2C36.8 13.6 1.9 82.9 31 113.5c10.7 12.4 28 16.5 37.7 9.1 26.4-18.8 7.4-53.1 10.4-78.5C68.1 33.9 64.2 11.3 64.4.2z"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__elixir-original-c" gradientUnits="userSpaceOnUse" x1="924.646" y1="120.513" x2="924.646" y2="505.851" gradientTransform="matrix(.1227 0 0 .2115 -46.493 17.206)"><stop offset="0" stop-color="#26053d" stop-opacity=".762"/><stop offset="1" stop-color="#b7b4b4" stop-opacity=".278"/></linearGradient><path fill-rule="evenodd" clip-rule="evenodd" fill="url(#__DSH_CODE_ICON_INSTANCE__elixir-original-c)" d="M56.7 4.3c-22.3 15.9-28.2 75-24.1 94.2 8.2 48.1 75.2 28.3 69.6-16.5-6-29.2-48.8-39.2-45.5-77.7z"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__elixir-original-d" gradientUnits="userSpaceOnUse" x1="428.034" y1="198.448" x2="607.325" y2="559.255" gradientTransform="matrix(.1848 0 0 .1404 -42.394 17.138)"><stop offset="0" stop-color="#91739f" stop-opacity=".46"/><stop offset="1" stop-color="#32054f" stop-opacity=".54"/></linearGradient><path fill-rule="evenodd" clip-rule="evenodd" fill="url(#__DSH_CODE_ICON_INSTANCE__elixir-original-d)" d="M78.8 49.8c10.4 13.4 12.7 22.6 6.8 27.9-27.7 19.4-61.3 7.4-54-37.3C22.1 63 4.5 96.8 43.3 101.6c20.8 3.6 54 2 58.9-16.1-.2-15.9-10.8-22.9-23.4-35.7z"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__elixir-original-e" gradientUnits="userSpaceOnUse" x1="907.895" y1="540.636" x2="590.242" y2="201.281" gradientTransform="matrix(.1418 0 0 .1829 -45.23 17.18)"><stop offset="0" stop-color="#463d49" stop-opacity=".331"/><stop offset="1" stop-color="#340a50" stop-opacity=".821"/></linearGradient><path fill-rule="evenodd" clip-rule="evenodd" fill="url(#__DSH_CODE_ICON_INSTANCE__elixir-original-e)" d="M38.1 36.4c-2.9 21.2 35.1 77.9 58.3 71-17.7 35.6-56.9-21.2-64-41.7 1.5-11 2.2-16.4 5.7-29.3z"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__elixir-original-f" gradientUnits="userSpaceOnUse" x1="1102.297" y1="100.542" x2="1008.071" y2="431.648" gradientTransform="matrix(.106 0 0 .2448 -47.595 17.242)"><stop offset="0" stop-color="#715383" stop-opacity=".145"/><stop offset="1" stop-color="#f4f4f4" stop-opacity=".234"/></linearGradient><path fill-rule="evenodd" clip-rule="evenodd" fill="url(#__DSH_CODE_ICON_INSTANCE__elixir-original-f)" d="M60.4 49.7c.8 7.9 3.9 20.5 0 28.8S38.7 102 43.6 115.3c11.4 24.8 37.1-4.4 36.9-19 1.1-11.8-6.6-38.7-1.8-52.5L76.5 41l-13.6-4c-2.2 3.2-3 7.5-2.5 12.7z"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__elixir-original-g" gradientUnits="userSpaceOnUse" x1="1354.664" y1="140.06" x2="1059.233" y2="84.466" gradientTransform="matrix(.09173 0 0 .2828 -48.536 17.28)"><stop offset="0" stop-color="#a5a1a8" stop-opacity=".356"/><stop offset="1" stop-color="#370c50" stop-opacity=".582"/></linearGradient><path fill-rule="evenodd" clip-rule="evenodd" fill="url(#__DSH_CODE_ICON_INSTANCE__elixir-original-g)" d="M65.3 10.8C36 27.4 48 53.4 49.3 81.6l19.1-55.4c-1.4-5.7-2.3-9.5-3.1-15.4z"/><path fill-rule="evenodd" clip-rule="evenodd" fill="#330A4C" fill-opacity=".316" d="M68.3 26.1c-14.8 11.7-14.1 31.3-18.6 54 8.1-21.3 4.1-38.2 18.6-54z"/><path fill-rule="evenodd" clip-rule="evenodd" fill="#FFF" d="M45.8 119.7c8 1.1 12.1 2.2 12.5 3 .3 4.2-11.1 1.2-12.5-3z"/><path fill-rule="evenodd" clip-rule="evenodd" fill="#EDEDED" fill-opacity=".603" d="M49.8 10.8c-6.9 7.7-14.4 21.8-18.2 29.7-1 6.5-.5 15.7.6 23.5.9-18.2 7.5-39.2 17.6-53.2z"/></svg>',
    'env': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#ECD53F"/><text x="10" y="12.9" text-anchor="middle" font-family="Arial,sans-serif" font-size="5.7" font-weight="900" fill="#24292F">.ENV</text>',
    'erlang': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FAEDF1" stroke="#EED6DE" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path d="M20.7 103.9C11 93.5 5.2 79.2 5.3 62.1 5.2 47 10 34 18.2 24.1H1v79.7l19.7.1zm90.4 0c4.2-4.5 8-9.8 11.4-15.9l-19-9.5c-6.7 10.8-16.4 20.8-29.9 20.9-19.6-.1-27.3-16.9-27.3-38.5h73.3c.1-2.4.1-3.6 0-4.7.5-12.9-2.9-23.7-9.1-32.1H127v79.7l-15.9.1zM47.5 42.4c.8-9.8 8.5-16.3 17.6-16.4 9.1 0 15.7 6.6 15.9 16.4H47.5z" fill="#A90533"/></svg>',
    'flutter': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#EEF7FD" stroke="#D7EAF6" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><g fill="#3FB6D3"><path d="M12.3 64.2L76.3 0h39.4L32.1 83.6zM76.3 128h39.4L81.6 93.9l34.1-34.8H76.3L42.2 93.5z"/></g><path fill="#27AACD" d="M81.6 93.9l-20-20-19.4 19.6 19.4 19.6z"/><path fill="#19599A" d="M115.7 128L81.6 93.9l-20 19.2L76.3 128z"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__flutter-original-a" gradientUnits="userSpaceOnUse" x1="59.365" y1="116.36" x2="86.825" y2="99.399"><stop offset="0" stop-color="#1b4e94"/><stop offset=".63" stop-color="#1a5497"/><stop offset="1" stop-color="#195a9b"/></linearGradient><path fill="url(#__DSH_CODE_ICON_INSTANCE__flutter-original-a)" d="M61.6 113.1l30.8-8.4-10.8-10.8z"/></svg>',
    'git': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FFF0EC" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#F05032" d="M13.09 23.549a1.54 1.54 0 0 1-2.18 0L.451 13.089a1.54 1.54 0 0 1 0-2.179l7.191-7.19 2.733 2.733a1.85 1.85 0 0 0 .964 2.326v6.66a1.849 1.849 0 1 0 1.54 0V8.957l2.508 2.508a1.85 1.85 0 1 0 1.09-1.09l-2.634-2.634a1.85 1.85 0 0 0-2.378-2.377L8.73 2.63 10.91.451a1.54 1.54 0 0 1 2.179 0l10.459 10.46a1.54 1.54 0 0 1 0 2.179z"/></g>',
    'go': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#E7F9FC" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#00ADD8" d="M1.811 10.231c-.047 0-.058-.023-.035-.059l.246-.315c.023-.035.081-.058.128-.058h4.172c.046 0 .058.035.035.07l-.199.303c-.023.036-.082.07-.117.07zM.047 11.306c-.047 0-.059-.023-.035-.058l.245-.316c.023-.035.082-.058.129-.058h5.328c.047 0 .07.035.058.07l-.093.28c-.012.047-.058.07-.105.07zm2.828 1.075c-.047 0-.059-.035-.035-.07l.163-.292c.023-.035.07-.07.117-.07h2.337c.047 0 .07.035.07.082l-.023.28c0 .047-.047.082-.082.082zm12.129-2.36c-.736.187-1.239.327-1.963.514-.176.046-.187.058-.34-.117-.174-.199-.303-.327-.548-.444-.737-.362-1.45-.257-2.115.175-.795.514-1.204 1.274-1.192 2.22.011.935.654 1.706 1.577 1.835.795.105 1.46-.175 1.987-.77.105-.13.198-.27.315-.434H10.47c-.245 0-.304-.152-.222-.35.152-.362.432-.97.596-1.274a.315.315 0 01.292-.187h4.253c-.023.316-.023.631-.07.947a4.983 4.983 0 01-.958 2.29c-.841 1.11-1.94 1.8-3.33 1.986-1.145.152-2.209-.07-3.143-.77-.865-.655-1.356-1.52-1.484-2.595-.152-1.274.222-2.419.993-3.424.83-1.086 1.928-1.776 3.272-2.02 1.098-.2 2.15-.07 3.096.571.62.41 1.063.97 1.356 1.648.07.105.023.164-.117.2m3.868 6.461c-1.064-.024-2.034-.328-2.852-1.029a3.665 3.665 0 01-1.262-2.255c-.21-1.32.152-2.489.947-3.529.853-1.122 1.881-1.706 3.272-1.95 1.192-.21 2.314-.095 3.33.595.923.63 1.496 1.484 1.648 2.605.198 1.578-.257 2.863-1.344 3.962-.771.783-1.718 1.273-2.805 1.495-.315.06-.63.07-.934.106zm2.78-4.72c-.011-.153-.011-.27-.034-.387-.21-1.157-1.274-1.81-2.384-1.554-1.087.245-1.788.935-2.045 2.033-.21.912.234 1.835 1.075 2.21.643.28 1.285.244 1.905-.07.923-.48 1.425-1.228 1.484-2.233z"/></g>',
    'graphql': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FCEAF6" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#E10098" d="M12.002 0a2.138 2.138 0 1 0 0 4.277 2.138 2.138 0 1 0 0-4.277zm8.54 4.931a2.138 2.138 0 1 0 0 4.277 2.138 2.138 0 1 0 0-4.277zm0 9.862a2.138 2.138 0 1 0 0 4.277 2.138 2.138 0 1 0 0-4.277zm-8.54 4.931a2.138 2.138 0 1 0 0 4.276 2.138 2.138 0 1 0 0-4.276zm-8.542-4.93a2.138 2.138 0 1 0 0 4.276 2.138 2.138 0 1 0 0-4.277zm0-9.863a2.138 2.138 0 1 0 0 4.277 2.138 2.138 0 1 0 0-4.277zm8.542-3.378L2.953 6.777v10.448l9.049 5.224 9.047-5.224V6.777zm0 1.601 7.66 13.27H4.34zm-1.387.371L3.97 15.037V7.363zm2.774 0 6.646 3.838v7.674zM5.355 17.44h13.293l-6.646 3.836z"/></g>',
    'haskell': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F3F0F7" stroke="#E1D9EA" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#463B63" d="M0 110.2L30.1 65 0 19.9h22.6L52.7 65l-30.1 45.1H0z"/><path fill="#5E5187" d="M30.1 110.2L60.2 65 30.1 19.9h22.6l60.2 90.3H90.4L71.5 81.9l-18.8 28.2H30.1z"/><path fill="#904F8C" d="M102.9 83.8l-10-15.1H128v15.1h-25.1zM87.8 61.3l-10-15.1H128v15.1H87.8z"/></svg>',
    'ini': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#6E7781"/><text x="10" y="13.2" text-anchor="middle" font-family="Arial,sans-serif" font-size="7.2" font-weight="800" fill="#fff">INI</text>',
    'java': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F4F7FA" stroke="#D9E2E8" stroke-width=".5"/><svg x="2.5" y="2.5" width="15" height="15" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#0074BD" d="M47.617 98.12s-4.767 2.774 3.397 3.71c9.892 1.13 14.947.968 25.845-1.092 0 0 2.871 1.795 6.873 3.351-24.439 10.47-55.308-.607-36.115-5.969zm-2.988-13.665s-5.348 3.959 2.823 4.805c10.567 1.091 18.91 1.18 33.354-1.6 0 0 1.993 2.025 5.132 3.131-29.542 8.64-62.446.68-41.309-6.336z"/><path fill="#EA2D2E" d="M69.802 61.271c6.025 6.935-1.58 13.17-1.58 13.17s15.289-7.891 8.269-17.777c-6.559-9.215-11.587-13.792 15.635-29.58 0 .001-42.731 10.67-22.324 34.187z"/><path fill="#0074BD" d="M102.123 108.229s3.529 2.91-3.888 5.159c-14.102 4.272-58.706 5.56-71.094.171-4.451-1.938 3.899-4.625 6.526-5.192 2.739-.593 4.303-.485 4.303-.485-4.953-3.487-32.013 6.85-13.743 9.815 49.821 8.076 90.817-3.637 77.896-9.468zM49.912 70.294s-22.686 5.389-8.033 7.348c6.188.828 18.518.638 30.011-.326 9.39-.789 18.813-2.474 18.813-2.474s-3.308 1.419-5.704 3.053c-23.042 6.061-67.544 3.238-54.731-2.958 10.832-5.239 19.644-4.643 19.644-4.643zm40.697 22.747c23.421-12.167 12.591-23.86 5.032-22.285-1.848.385-2.677.72-2.677.72s.688-1.079 2-1.543c14.953-5.255 26.451 15.503-4.823 23.725 0-.002.359-.327.468-.617z"/><path fill="#EA2D2E" d="M76.491 1.587S89.459 14.563 64.188 34.51c-20.266 16.006-4.621 25.13-.007 35.559-11.831-10.673-20.509-20.07-14.688-28.815C58.041 28.42 81.722 22.195 76.491 1.587z"/><path fill="#0074BD" d="M52.214 126.021c22.476 1.437 57-.8 57.817-11.436 0 0-1.571 4.032-18.577 7.231-19.186 3.612-42.854 3.191-56.887.874 0 .001 2.875 2.381 17.647 3.331z"/></svg>',
    'javascript': '<defs><clipPath id="__DSH_CODE_ICON_INSTANCE__a"><rect x="1" y="1" width="18" height="18" rx="4"/></clipPath></defs><g clip-path="url(#__DSH_CODE_ICON_INSTANCE__a)"><svg x="1" y="1" width="18" height="18" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#F0DB4F" d="M1.408 1.408h125.184v125.185H1.408z"/><path fill="#323330" d="M116.347 96.736c-.917-5.711-4.641-10.508-15.672-14.981-3.832-1.761-8.104-3.022-9.377-5.926-.452-1.69-.512-2.642-.226-3.665.821-3.32 4.784-4.355 7.925-3.403 2.023.678 3.938 2.237 5.093 4.724 5.402-3.498 5.391-3.475 9.163-5.879-1.381-2.141-2.118-3.129-3.022-4.045-3.249-3.629-7.676-5.498-14.756-5.355l-3.688.477c-3.534.893-6.902 2.748-8.877 5.235-5.926 6.724-4.236 18.492 2.975 23.335 7.104 5.332 17.54 6.545 18.873 11.531 1.297 6.104-4.486 8.08-10.234 7.378-4.236-.881-6.592-3.034-9.139-6.949-4.688 2.713-4.688 2.713-9.508 5.485 1.143 2.499 2.344 3.63 4.26 5.795 9.068 9.198 31.76 8.746 35.83-5.176.165-.478 1.261-3.666.38-8.581zM69.462 58.943H57.753l-.048 30.272c0 6.438.333 12.34-.714 14.149-1.713 3.558-6.152 3.117-8.175 2.427-2.059-1.012-3.106-2.451-4.319-4.485-.333-.584-.583-1.036-.667-1.071l-9.52 5.83c1.583 3.249 3.915 6.069 6.902 7.901 4.462 2.678 10.459 3.499 16.731 2.059 4.082-1.189 7.604-3.652 9.448-7.401 2.666-4.915 2.094-10.864 2.07-17.444.06-10.735.001-21.468.001-32.237z"/></svg></g>',
    'json': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F4F4F4" stroke="#DDDDDD" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><linearGradient id="__DSH_CODE_ICON_INSTANCE__a" x1="-670.564" x2="-583.105" y1="-280.831" y2="-368.306" gradientTransform="matrix(.9988 0 0 -.9987 689.011 -259.008)" gradientUnits="userSpaceOnUse"><stop offset="0"/><stop offset="1" stop-color="#fff"/></linearGradient><path fill="url(#__DSH_CODE_ICON_INSTANCE__a)" fill-rule="evenodd" d="M63.895 94.303c27.433 37.398 54.281-10.438 54.241-39.205-.046-34.012-34.518-53.021-54.263-53.021C32.182 2.077 2 28.269 2 64.105 2 103.937 36.596 126 63.873 126c-6.172-.889-26.742-5.296-27.019-52.674-.186-32.044 10.453-44.846 26.974-39.214.37.137 18.223 7.18 18.223 30.187 0 22.908-18.156 30.004-18.156 30.004z" clip-rule="evenodd"/><linearGradient id="__DSH_CODE_ICON_INSTANCE__b" x1="-579.148" x2="-666.607" y1="-364.34" y2="-276.873" gradientTransform="matrix(.9988 0 0 -.9987 689.011 -259.008)" gradientUnits="userSpaceOnUse"><stop offset="0"/><stop offset="1" stop-color="#fff"/></linearGradient><path fill="url(#__DSH_CODE_ICON_INSTANCE__b)" fill-rule="evenodd" d="M63.863 34.086C45.736 27.838 23.53 42.778 23.53 72.703 23.53 121.565 59.739 126 64.128 126 95.818 126 126 99.808 126 63.972 126 24.14 91.404 2.077 64.127 2.077c7.555-1.046 40.719 8.176 40.719 53.504 0 29.559-24.764 45.651-40.87 38.776-.37-.137-18.223-7.18-18.223-30.187 0-22.91 18.11-30.085 18.11-30.084z" clip-rule="evenodd"/></svg>',
    'kotlin': '<defs><linearGradient id="__DSH_CODE_ICON_INSTANCE__k" x1="1" y1="19" x2="19" y2="1"><stop stop-color="#0095D5"/><stop offset=".5" stop-color="#7F52FF"/><stop offset="1" stop-color="#F88909"/></linearGradient></defs><rect x="1" y="1" width="18" height="18" rx="4" fill="url(#__DSH_CODE_ICON_INSTANCE__k)"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#FFFFFF" d="M24 24H0V0h24L12 12Z"/></g>',
    'lua': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#ECECF7" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#000080" d="M.38 10.377l-.272-.037c-.048.344-.082.695-.101 1.041l.275.016c.018-.34.051-.682.098-1.02zM4.136 3.289l-.184-.205c-.258.232-.509.48-.746.734l.202.188c.231-.248.476-.49.728-.717zM5.769 2.059l-.146-.235c-.296.186-.586.385-.863.594l.166.219c.27-.203.554-.399.843-.578zM1.824 18.369c.185.297.384.586.593.863l.22-.164c-.205-.271-.399-.555-.58-.844l-.233.145zM1.127 16.402l-.255.104c.129.318.274.635.431.943l.005.01.245-.125-.005-.01c-.153-.301-.295-.611-.421-.922zM.298 9.309l.269.063c.076-.332.168-.664.272-.986l-.261-.087c-.108.332-.202.672-.28 1.01zM.274 12.42l-.275.01c.012.348.04.699.083 1.043l.273-.033c-.042-.336-.069-.68-.081-1.02zM.256 14.506c.073.34.162.682.264 1.014l.263-.08c-.1-.326-.187-.658-.258-.99l-.269.056zM11.573.275L11.563 0c-.348.012-.699.039-1.044.082l.034.273c.338-.041.68-.068 1.02-.08zM23.221 8.566c.1.326.186.66.256.992l.27-.059c-.072-.34-.16-.682-.262-1.014l-.264.081zM17.621 1.389c-.309-.164-.627-.314-.947-.449l-.107.252c.314.133.625.281.926.439l.128-.242zM15.693.572c-.332-.105-.67-.199-1.01-.277l-.063.268c.332.076.664.168.988.273l.085-.264zM6.674 1.545c.298-.15.606-.291.916-.418L7.486.873c-.317.127-.632.272-.937.428l-.015.008.125.244.015-.008zM23.727 11.588l.275-.01a11.797 11.797 0 0 0-.082-1.045l-.273.033c.041.338.068.682.08 1.022zM13.654.105c-.346-.047-.696-.08-1.043-.098l-.014.273c.339.018.683.051 1.019.098l.038-.273zM9.544.527l-.058-.27c-.34.072-.681.16-1.014.264l.081.262c.325-.099.659-.185.991-.256zM1.921 5.469l.231.15c.185-.285.384-.566.592-.834l-.217-.17c-.213.276-.417.563-.606.854zM.943 7.318l.253.107c.132-.313.28-.625.439-.924l-.243-.128c-.163.307-.314.625-.449.945zM18.223 21.943l.145.234c.295-.186.586-.385.863-.594l-.164-.219c-.272.204-.557.4-.844.579zM21.248 19.219l.217.17c.215-.273.418-.561.607-.854l-.23-.148c-.186.285-.385.564-.594.832zM19.855 20.715l.184.203c.258-.23.51-.479.746-.732l-.201-.188c-.23.248-.477.488-.729.717zM22.359 17.504l.244.129c.162-.307.314-.625.449-.945l-.254-.107a11.27 11.27 0 0 1-.439.923zM23.617 13.629l.273.039c.049-.346.082-.695.102-1.043l-.275-.014c-.018.338-.051.682-.1 1.018zM23.156 15.621l.264.086c.107-.332.201-.67.279-1.01l-.268-.063c-.077.333-.169.665-.275.987zM22.453 6.672c.154.303.297.617.424.932l.256-.104c-.131-.322-.277-.643-.436-.953l-.244.125zM8.296 23.418c.331.107.67.201 1.009.279l.062-.268c-.331-.076-.663-.168-.986-.273l-.085.262zM10.335 23.889c.345.049.696.082 1.043.102l.014-.275c-.339-.018-.682-.051-1.019-.098l-.038.271zM17.326 22.449c-.303.154-.613.297-.926.424l.104.256c.318-.131.639-.275.947-.434l.004-.002-.123-.246-.006.002zM4.613 21.467c.274.213.562.418.854.605l.149-.23c-.285-.184-.565-.385-.833-.592l-.17.217zM12.417 23.725l.009.275c.348-.014.699-.041 1.045-.084l-.035-.271c-.336.041-.68.068-1.019.08zM6.37 22.604c.307.162.625.314.946.449l.107-.254c-.313-.133-.624-.279-.924-.439l-.129.244zM3.083 20.041c.233.258.48.51.734.746l.188-.201c-.249-.23-.49-.477-.717-.729l-.205.184zM14.445 23.475l.059.27c.34-.074.68-.162 1.014-.266l-.082-.262c-.325.099-.659.185-.991.258zM21.18.129A2.689 2.689 0 1 0 21.18 5.507 2.689 2.689 0 1 0 21.18.129zM15.324 15.447c0 .471.314.66.852.66.67 0 1.297-.396 1.297-1.016v-.645c-.23.107-.379.141-1.107.24-.735.109-1.042.306-1.042.761zM12 2.818c-5.07 0-9.18 4.109-9.18 9.18 0 5.068 4.11 9.18 9.18 9.18 5.07 0 9.18-4.111 9.18-9.18 0-5.07-4.11-9.18-9.18-9.18zm-2.487 13.77H5.771v-6.023h.769v5.346h2.974v.677zm4.13 0h-.619v-.67c-.405.57-.811.793-1.446.793-.843 0-1.38-.463-1.38-1.182v-3.271h.686v3c0 .52.347.85.893.85.719 0 1.181-.578 1.181-1.461v-2.389h.686v4.33zm-.53-8.393c0-1.484 1.205-2.689 2.689-2.689s2.688 1.205 2.688 2.689-1.203 2.688-2.688 2.688-2.689-1.203-2.689-2.688zm5.567 7.856v.52c-.223.059-.33.074-.471.074-.34 0-.637-.238-.711-.57-.381.406-.918.637-1.471.637-.877 0-1.422-.463-1.422-1.248 0-.527.256-.916.76-1.123.266-.107.414-.141 1.389-.264.545-.066.719-.191.719-.48v-.182c0-.412-.348-.645-.967-.645-.645 0-.957.24-1.016.77h-.693c.041-1 .686-1.404 1.734-1.404 1.066 0 1.627.412 1.627 1.182v2.412c0 .215.133.338.373.338.041-.002.074-.002.149-.017z"/></g>',
    'makefile': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#427819"/><path fill="#fff" d="m5 4.5 2.3 2.3 2.3-2.3L11 5.9 8.7 8.2l2.4 2.4L9.7 12l-2.4-2.4L5 11.9 3.6 10.5l2.3-2.3-2.3-2.3zm7 6.5h4v1.5h-4zm0 2.8h4v1.5h-4z"/>',
    'node': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#EDF7EA" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#539E43" d="M11.998,24c-0.321,0-0.641-0.084-0.922-0.247l-2.936-1.737c-0.438-0.245-0.224-0.332-0.08-0.383 c0.585-0.203,0.703-0.25,1.328-0.604c0.065-0.037,0.151-0.023,0.218,0.017l2.256,1.339c0.082,0.045,0.197,0.045,0.272,0l8.795-5.076 c0.082-0.047,0.134-0.141,0.134-0.238V6.921c0-0.099-0.053-0.192-0.137-0.242l-8.791-5.072c-0.081-0.047-0.189-0.047-0.271,0 L3.075,6.68C2.99,6.729,2.936,6.825,2.936,6.921v10.15c0,0.097,0.054,0.189,0.139,0.235l2.409,1.392 c1.307,0.654,2.108-0.116,2.108-0.89V7.787c0-0.142,0.114-0.253,0.256-0.253h1.115c0.139,0,0.255,0.112,0.255,0.253v10.021 c0,1.745-0.95,2.745-2.604,2.745c-0.508,0-0.909,0-2.026-0.551L2.28,18.675c-0.57-0.329-0.922-0.945-0.922-1.604V6.921 c0-0.659,0.353-1.275,0.922-1.603l8.795-5.082c0.557-0.315,1.296-0.315,1.848,0l8.794,5.082c0.57,0.329,0.924,0.944,0.924,1.603 v10.15c0,0.659-0.354,1.273-0.924,1.604l-8.794,5.078C12.643,23.916,12.324,24,11.998,24z M19.099,13.993 c0-1.9-1.284-2.406-3.987-2.763c-2.731-0.361-3.009-0.548-3.009-1.187c0-0.528,0.235-1.233,2.258-1.233 c1.807,0,2.473,0.389,2.747,1.607c0.024,0.115,0.129,0.199,0.247,0.199h1.141c0.071,0,0.138-0.031,0.186-0.081 c0.048-0.054,0.074-0.123,0.067-0.196c-0.177-2.098-1.571-3.076-4.388-3.076c-2.508,0-4.004,1.058-4.004,2.833 c0,1.925,1.488,2.457,3.895,2.695c2.88,0.282,3.103,0.703,3.103,1.269c0,0.983-0.789,1.402-2.642,1.402 c-2.327,0-2.839-0.584-3.011-1.742c-0.02-0.124-0.126-0.215-0.253-0.215h-1.137c-0.141,0-0.254,0.112-0.254,0.253 c0,1.482,0.806,3.248,4.655,3.248C17.501,17.007,19.099,15.91,19.099,13.993z"/></g>',
    'objective-c': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#438EFF"/><text x="10" y="13.2" text-anchor="middle" font-family="Arial,sans-serif" font-size="7.2" font-weight="800" fill="#fff">OC</text>',
    'perl': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#EAF2F7" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#0073A1" d="M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0m.157 1.103a10.91 10.91 0 0 1 9.214 5.404c-1.962.152-3.156 1.698-5.132 3.553-2.81 2.637-4.562.582-5.288-.898-.447-1.004-.847-2.117-1.544-2.769A.4.4 0 0 1 9.3 6.02l.08-.37a.083.083 0 0 0-.074-.1c-.33-.022-.601.093-.84.368a2.5 2.5 0 0 0-.375-.064c-.863-.093-1.036.345-1.873.345H5.81c-.758 0-1.391.361-1.7.892-.248.424-.257.884.15.93-.126.445.292.62 1.224.192 0 0 .733.421 1.749.421.549 0 .712.087.914.967.486 2.138 2.404 5.655 6.282 5.655l.118.166c.659.934.86 2.113.48 3.184-.307.867-.697 1.531-.697 1.531q.01.178.01.349c0 .81-.175 1.553-.387 2.23a10.91 10.91 0 0 1-11.989-6.342A10.91 10.91 0 0 1 7.608 2.01a10.9 10.9 0 0 1 4.55-.907M7.524 6.47c.288 0 .575.231.477.272a.4.4 0 0 1-.1.02.38.38 0 0 1-.375.327.384.384 0 0 1-.378-.326.4.4 0 0 1-.101-.02c-.098-.042.19-.273.477-.273m10.193 10.49q.05 0 .101.007.326.054.694.096.135.01.269.026a13.4 13.4 0 0 0 2.846-.007 10.9 10.9 0 0 1-2.007 2.705c-.11-.23-.547-1.19-.573-2.196q-.156-.01-.313-.026-.13-.014-.256-.022a18 18 0 0 1-.735-.102h-.003c-.032 0-.06.01-.074.035l-.003.012q-.081.265-.182.544c.428 1.084.652 2.078.652 2.078.14.22.258.432.363.64a11 11 0 0 1-2.168 1.264 11 11 0 0 1-1.205.426 13.3 13.3 0 0 1 1.055-2.531s.678-1.445 1.027-2.564v-.004a.55.55 0 0 1 .512-.38"/></g>',
    'php': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F0EFF8" stroke="#DDDCEB" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#777BB4" d="M7.01 10.207h-.944l-.515 2.648h.838c.556 0 .97-.105 1.242-.314.272-.21.455-.559.55-1.049.092-.47.05-.802-.124-.995-.175-.193-.523-.29-1.047-.29zM12 5.688C5.373 5.688 0 8.514 0 12s5.373 6.313 12 6.313S24 15.486 24 12c0-3.486-5.373-6.312-12-6.312zm-3.26 7.451c-.261.25-.575.438-.917.551-.336.108-.765.164-1.285.164H5.357l-.327 1.681H3.652l1.23-6.326h2.65c.797 0 1.378.209 1.744.628.366.418.476 1.002.33 1.752a2.836 2.836 0 0 1-.305.847c-.143.255-.33.49-.561.703zm4.024.715l.543-2.799c.063-.318.039-.536-.068-.651-.107-.116-.336-.174-.687-.174H11.46l-.704 3.625H9.388l1.23-6.327h1.367l-.327 1.682h1.218c.767 0 1.295.134 1.586.401s.378.7.263 1.299l-.572 2.944h-1.389zm7.597-2.265a2.782 2.782 0 0 1-.305.847c-.143.255-.33.49-.561.703a2.44 2.44 0 0 1-.917.551c-.336.108-.765.164-1.286.164h-1.18l-.327 1.682h-1.378l1.23-6.326h2.649c.797 0 1.378.209 1.744.628.366.417.477 1.001.331 1.751zM17.766 10.207h-.943l-.516 2.648h.838c.557 0 .971-.105 1.242-.314.272-.21.455-.559.551-1.049.092-.47.049-.802-.125-.995s-.524-.29-1.047-.29z"/></g>',
    'powershell': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#2671BE"/><path fill="#fff" fill-opacity=".16" d="M5.5 4h11l-3.5 12H2z"/><path d="m6.5 6.5 3 3-4.2 3.2m4 1h4" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    'protobuf': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#4285F4"/><path fill="none" stroke="#fff" stroke-width="1.2" stroke-linejoin="round" d="m10 3.5 6 3.3v6.4l-6 3.3-6-3.3V6.8z"/><path fill="#fff" d="M6.5 6.5h4.4c2.3 0 3.6 1.2 3.6 3.1s-1.3 3.1-3.6 3.1H9v2H6.5zM9 8.4v2.4h1.6c.8 0 1.2-.4 1.2-1.2s-.4-1.2-1.2-1.2z"/>',
    'python': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F2F4F7" stroke="#D5DBE5" stroke-width=".5"/><g transform="matrix(.126 0 0 .126 2.30 2.24)"><path fill="#3776AB" d="M 60.510156,6.3979729 C 55.926503,6.4192712 51.549217,6.8101906 47.697656,7.4917229 C 36.35144,9.4962267 34.291407,13.691825 34.291406,21.429223 L 34.291406,31.647973 L 61.103906,31.647973 L 61.103906,35.054223 L 34.291406,35.054223 L 24.228906,35.054223 C 16.436447,35.054223 9.6131468,39.73794 7.4789058,48.647973 C 5.0170858,58.860939 4.9078907,65.233996 7.4789058,75.897973 C 9.3848341,83.835825 13.936449,89.491721 21.728906,89.491723 L 30.947656,89.491723 L 30.947656,77.241723 C 30.947656,68.391821 38.6048,60.585475 47.697656,60.585473 L 74.478906,60.585473 C 81.933857,60.585473 87.885159,54.447309 87.885156,46.960473 L 87.885156,21.429223 C 87.885156,14.162884 81.755176,8.7044455 74.478906,7.4917229 C 69.872919,6.7249976 65.093809,6.3766746 60.510156,6.3979729 z M 46.010156,14.616723 C 48.779703,14.616723 51.041406,16.915369 51.041406,19.741723 C 51.041404,22.558059 48.779703,24.835473 46.010156,24.835473 C 43.23068,24.835472 40.978906,22.558058 40.978906,19.741723 C 40.978905,16.91537 43.23068,14.616723 46.010156,14.616723 z "/><path fill="#FFD43B" d="M 91.228906,35.054223 L 91.228906,46.960473 C 91.228906,56.191228 83.403011,63.960472 74.478906,63.960473 L 47.697656,63.960473 C 40.361823,63.960473 34.291407,70.238956 34.291406,77.585473 L 34.291406,103.11672 C 34.291406,110.38306 40.609994,114.65704 47.697656,116.74172 C 56.184987,119.23733 64.323893,119.68835 74.478906,116.74172 C 81.229061,114.78733 87.885159,110.85411 87.885156,103.11672 L 87.885156,92.897973 L 61.103906,92.897973 L 61.103906,89.491723 L 87.885156,89.491723 L 101.29141,89.491723 C 109.08387,89.491723 111.98766,84.056315 114.69765,75.897973 C 117.49698,67.499087 117.37787,59.422197 114.69765,48.647973 C 112.77187,40.890532 109.09378,35.054223 101.29141,35.054223 L 91.228906,35.054223 z M 76.166406,99.710473 C 78.945884,99.710476 81.197656,101.98789 81.197656,104.80422 C 81.197654,107.63057 78.945881,109.92922 76.166406,109.92922 C 73.396856,109.92922 71.135156,107.63057 71.135156,104.80422 C 71.135158,101.98789 73.396853,99.710473 76.166406,99.710473 z "/></g>',
    'r': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#EEF2F6" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#276DC3" d="M12 2.746c-6.627 0-12 3.599-12 8.037 0 3.897 4.144 7.144 9.64 7.88V16.26c-2.924-.915-4.925-2.755-4.925-4.877 0-3.035 4.084-5.494 9.12-5.494 5.038 0 8.757 1.683 8.757 5.494 0 1.976-.999 3.379-2.662 4.272.09.066.174.128.258.216.169.149.25.363.372.544 2.128-1.45 3.44-3.437 3.44-5.631 0-4.44-5.373-8.038-12-8.038zm-2.111 4.99v13.516l4.093-.002-.002-5.291h1.1c.225 0 .321.066.549.25.272.22.715.982.715.982l2.164 4.063 4.627-.002-2.864-4.826s-.086-.193-.265-.383a2.22 2.22 0 00-.582-.416c-.422-.214-1.149-.434-1.149-.434s3.578-.264 3.578-3.826c0-3.562-3.744-3.63-3.744-3.63zm4.127 2.93l2.478.002s1.149-.062 1.149 1.127c0 1.165-1.149 1.17-1.149 1.17h-2.478zm1.754 6.119c-.494.049-1.012.079-1.54.088v1.807a16.622 16.622 0 002.37-.473l-.471-.891s-.108-.183-.248-.394c-.039-.054-.08-.098-.111-.137z"/></g>',
    'react': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#20232A"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#61DAFB" d="M14.23 12.004a2.236 2.236 0 0 1-2.235 2.236 2.236 2.236 0 0 1-2.236-2.236 2.236 2.236 0 0 1 2.235-2.236 2.236 2.236 0 0 1 2.236 2.236zm2.648-10.69c-1.346 0-3.107.96-4.888 2.622-1.78-1.653-3.542-2.602-4.887-2.602-.41 0-.783.093-1.106.278-1.375.793-1.683 3.264-.973 6.365C1.98 8.917 0 10.42 0 12.004c0 1.59 1.99 3.097 5.043 4.03-.704 3.113-.39 5.588.988 6.38.32.187.69.275 1.102.275 1.345 0 3.107-.96 4.888-2.624 1.78 1.654 3.542 2.603 4.887 2.603.41 0 .783-.09 1.106-.275 1.374-.792 1.683-3.263.973-6.365C22.02 15.096 24 13.59 24 12.004c0-1.59-1.99-3.097-5.043-4.032.704-3.11.39-5.587-.988-6.38-.318-.184-.688-.277-1.092-.278zm-.005 1.09v.006c.225 0 .406.044.558.127.666.382.955 1.835.73 3.704-.054.46-.142.945-.25 1.44-.96-.236-2.006-.417-3.107-.534-.66-.905-1.345-1.727-2.035-2.447 1.592-1.48 3.087-2.292 4.105-2.295zm-9.77.02c1.012 0 2.514.808 4.11 2.28-.686.72-1.37 1.537-2.02 2.442-1.107.117-2.154.298-3.113.538-.112-.49-.195-.964-.254-1.42-.23-1.868.054-3.32.714-3.707.19-.09.4-.127.563-.132zm4.882 3.05c.455.468.91.992 1.36 1.564-.44-.02-.89-.034-1.345-.034-.46 0-.915.01-1.36.034.44-.572.895-1.096 1.345-1.565zM12 8.1c.74 0 1.477.034 2.202.093.406.582.802 1.203 1.183 1.86.372.64.71 1.29 1.018 1.946-.308.655-.646 1.31-1.013 1.95-.38.66-.773 1.288-1.18 1.87-.728.063-1.466.098-2.21.098-.74 0-1.477-.035-2.202-.093-.406-.582-.802-1.204-1.183-1.86-.372-.64-.71-1.29-1.018-1.946.303-.657.646-1.313 1.013-1.954.38-.66.773-1.286 1.18-1.868.728-.064 1.466-.098 2.21-.098zm-3.635.254c-.24.377-.48.763-.704 1.16-.225.39-.435.782-.635 1.174-.265-.656-.49-1.31-.676-1.947.64-.15 1.315-.283 2.015-.386zm7.26 0c.695.103 1.365.23 2.006.387-.18.632-.405 1.282-.66 1.933-.2-.39-.41-.783-.64-1.174-.225-.392-.465-.774-.705-1.146zm3.063.675c.484.15.944.317 1.375.498 1.732.74 2.852 1.708 2.852 2.476-.005.768-1.125 1.74-2.857 2.475-.42.18-.88.342-1.355.493-.28-.958-.646-1.956-1.1-2.98.45-1.017.81-2.01 1.085-2.964zm-13.395.004c.278.96.645 1.957 1.1 2.98-.45 1.017-.812 2.01-1.086 2.964-.484-.15-.944-.318-1.37-.5-1.732-.737-2.852-1.706-2.852-2.474 0-.768 1.12-1.742 2.852-2.476.42-.18.88-.342 1.356-.494zm11.678 4.28c.265.657.49 1.312.676 1.948-.64.157-1.316.29-2.016.39.24-.375.48-.762.705-1.158.225-.39.435-.788.636-1.18zm-9.945.02c.2.392.41.783.64 1.175.23.39.465.772.705 1.143-.695-.102-1.365-.23-2.006-.386.18-.63.406-1.282.66-1.933zM17.92 16.32c.112.493.2.968.254 1.423.23 1.868-.054 3.32-.714 3.708-.147.09-.338.128-.563.128-1.012 0-2.514-.807-4.11-2.28.686-.72 1.37-1.536 2.02-2.44 1.107-.118 2.154-.3 3.113-.54zm-11.83.01c.96.234 2.006.415 3.107.532.66.905 1.345 1.727 2.035 2.446-1.595 1.483-3.092 2.295-4.11 2.295-.22-.005-.406-.05-.553-.132-.666-.38-.955-1.834-.73-3.703.054-.46.142-.944.25-1.438zm4.56.64c.44.02.89.034 1.345.034.46 0 .915-.01 1.36-.034-.44.572-.895 1.095-1.345 1.565-.455-.47-.91-.993-1.36-1.565z"/></g>',
    'ruby': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FCEDEC" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#CC342D" d="M20.156.083c3.033.525 3.893 2.598 3.829 4.77L24 4.822 22.635 22.71 4.89 23.926h.016C3.433 23.864.15 23.729 0 19.139l1.645-3 2.819 6.586.503 1.172 2.805-9.144-.03.007.016-.03 9.255 2.956-1.396-5.431-.99-3.9 8.82-.569-.615-.51L16.5 2.114 20.159.073l-.003.01zM0 19.089zM5.13 5.073c3.561-3.533 8.157-5.621 9.922-3.84 1.762 1.777-.105 6.105-3.673 9.636-3.563 3.532-8.103 5.734-9.864 3.957-1.766-1.777.045-6.217 3.612-9.75l.003-.003z"/></g>',
    'rust': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F3E6DD" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#2B2B2B" d="M23.8346 11.7033l-1.0073-.6236a13.7268 13.7268 0 00-.0283-.2936l.8656-.8069a.3483.3483 0 00-.1154-.578l-1.1066-.414a8.4958 8.4958 0 00-.087-.2856l.6904-.9587a.3462.3462 0 00-.2257-.5446l-1.1663-.1894a9.3574 9.3574 0 00-.1407-.2622l.49-1.0761a.3437.3437 0 00-.0274-.3361.3486.3486 0 00-.3006-.154l-1.1845.0416a6.7444 6.7444 0 00-.1873-.2268l.2723-1.153a.3472.3472 0 00-.417-.4172l-1.1532.2724a14.0183 14.0183 0 00-.2278-.1873l.0415-1.1845a.3442.3442 0 00-.49-.328l-1.076.491c-.0872-.0476-.1742-.0952-.2623-.1407l-.1903-1.1673A.3483.3483 0 0016.256.955l-.9597.6905a8.4867 8.4867 0 00-.2855-.086l-.414-1.1066a.3483.3483 0 00-.5781-.1154l-.8069.8666a9.2936 9.2936 0 00-.2936-.0284L12.2946.1683a.3462.3462 0 00-.5892 0l-.6236 1.0073a13.7383 13.7383 0 00-.2936.0284L9.9803.3374a.3462.3462 0 00-.578.1154l-.4141 1.1065c-.0962.0274-.1903.0567-.2855.086L7.744.955a.3483.3483 0 00-.5447.2258L7.009 2.348a9.3574 9.3574 0 00-.2622.1407l-1.0762-.491a.3462.3462 0 00-.49.328l.0416 1.1845a7.9826 7.9826 0 00-.2278.1873L3.8413 3.425a.3472.3472 0 00-.4171.4171l.2713 1.1531c-.0628.075-.1255.1509-.1863.2268l-1.1845-.0415a.3462.3462 0 00-.328.49l.491 1.0761a9.167 9.167 0 00-.1407.2622l-1.1662.1894a.3483.3483 0 00-.2258.5446l.6904.9587a13.303 13.303 0 00-.087.2855l-1.1065.414a.3483.3483 0 00-.1155.5781l.8656.807a9.2936 9.2936 0 00-.0283.2935l-1.0073.6236a.3442.3442 0 000 .5892l1.0073.6236c.008.0982.0182.1964.0283.2936l-.8656.8079a.3462.3462 0 00.1155.578l1.1065.4141c.0273.0962.0567.1914.087.2855l-.6904.9587a.3452.3452 0 00.2268.5447l1.1662.1893c.0456.088.0922.1751.1408.2622l-.491 1.0762a.3462.3462 0 00.328.49l1.1834-.0415c.0618.0769.1235.1528.1873.2277l-.2713 1.1541a.3462.3462 0 00.4171.4161l1.153-.2713c.075.0638.151.1255.2279.1863l-.0415 1.1845a.3442.3442 0 00.49.327l1.0761-.49c.087.0486.1741.0951.2622.1407l.1903 1.1662a.3483.3483 0 00.5447.2268l.9587-.6904a9.299 9.299 0 00.2855.087l.414 1.1066a.3452.3452 0 00.5781.1154l.8079-.8656c.0972.0111.1954.0203.2936.0294l.6236 1.0073a.3472.3472 0 00.5892 0l.6236-1.0073c.0982-.0091.1964-.0183.2936-.0294l.8069.8656a.3483.3483 0 00.578-.1154l.4141-1.1066a8.4626 8.4626 0 00.2855-.087l.9587.6904a.3452.3452 0 00.5447-.2268l.1903-1.1662c.088-.0456.1751-.0931.2622-.1407l1.0762.49a.3472.3472 0 00.49-.327l-.0415-1.1845a6.7267 6.7267 0 00.2267-.1863l1.1531.2713a.3472.3472 0 00.4171-.416l-.2713-1.1542c.0628-.0749.1255-.1508.1863-.2278l1.1845.0415a.3442.3442 0 00.328-.49l-.49-1.076c.0475-.0872.0951-.1742.1407-.2623l1.1662-.1893a.3483.3483 0 00.2258-.5447l-.6904-.9587.087-.2855 1.1066-.414a.3462.3462 0 00.1154-.5781l-.8656-.8079c.0101-.0972.0202-.1954.0283-.2936l1.0073-.6236a.3442.3442 0 000-.5892zm-6.7413 8.3551a.7138.7138 0 01.2986-1.396.714.714 0 11-.2997 1.396zm-.3422-2.3142a.649.649 0 00-.7715.5l-.3573 1.6685c-1.1035.501-2.3285.7795-3.6193.7795a8.7368 8.7368 0 01-3.6951-.814l-.3574-1.6684a.648.648 0 00-.7714-.499l-1.473.3158a8.7216 8.7216 0 01-.7613-.898h7.1676c.081 0 .1356-.0141.1356-.088v-2.536c0-.074-.0536-.0881-.1356-.0881h-2.0966v-1.6077h2.2677c.2065 0 1.1065.0587 1.394 1.2088.0901.3533.2875 1.5044.4232 1.8729.1346.413.6833 1.2381 1.2685 1.2381h3.5716a.7492.7492 0 00.1296-.0131 8.7874 8.7874 0 01-.8119.9526zM6.8369 20.024a.714.714 0 11-.2997-1.396.714.714 0 01.2997 1.396zM4.1177 8.9972a.7137.7137 0 11-1.304.5791.7137.7137 0 011.304-.579zm-.8352 1.9813l1.5347-.6824a.65.65 0 00.33-.8585l-.3158-.7147h1.2432v5.6025H3.5669a8.7753 8.7753 0 01-.2834-3.348zm6.7343-.5437V8.7836h2.9601c.153 0 1.0792.1772 1.0792.8697 0 .575-.7107.7815-1.2948.7815zm10.7574 1.4862c0 .2187-.008.4363-.0243.651h-.9c-.09 0-.1265.0586-.1265.1477v.413c0 .973-.5487 1.1846-1.0296 1.2382-.4576.0517-.9648-.1913-1.0275-.4717-.2704-1.5186-.7198-1.8436-1.4305-2.4034.8817-.5599 1.799-1.386 1.799-2.4915 0-1.1936-.819-1.9458-1.3769-2.3153-.7825-.5163-1.6491-.6195-1.883-.6195H5.4682a8.7651 8.7651 0 014.907-2.7699l1.0974 1.151a.648.648 0 00.9182.0213l1.227-1.1743a8.7753 8.7753 0 016.0044 4.2762l-.8403 1.8982a.652.652 0 00.33.8585l1.6178.7188c.0283.2875.0425.577.0425.8717zm-9.3006-9.5993a.7128.7128 0 11.984 1.0316.7137.7137 0 01-.984-1.0316zm8.3389 6.71a.7107.7107 0 01.9395-.3625.7137.7137 0 11-.9405.3635z"/></g>',
    'scala': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FCECEB" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#DC322F" d="M4.589 24c4.537 0 13.81-1.516 14.821-3v-5.729c-.957 1.408-10.284 2.912-14.821 2.912V24zM4.589 16.365c4.537 0 13.81-1.516 14.821-3V7.636c-.957 1.408-10.284 2.912-14.821 2.912v5.817zM4.589 8.729c4.537 0 13.81-1.516 14.821-3V0C18.453 1.408 9.126 2.912 4.589 2.912v5.817z"/></g>',
    'shell': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#303642"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#7EE787" d="M21.038,4.9l-7.577-4.498C13.009,0.134,12.505,0,12,0c-0.505,0-1.009,0.134-1.462,0.403L2.961,4.9 C2.057,5.437,1.5,6.429,1.5,7.503v8.995c0,1.073,0.557,2.066,1.462,2.603l7.577,4.497C10.991,23.866,11.495,24,12,24 c0.505,0,1.009-0.134,1.461-0.402l7.577-4.497c0.904-0.537,1.462-1.529,1.462-2.603V7.503C22.5,6.429,21.943,5.437,21.038,4.9z M15.17,18.946l0.013,0.646c0.001,0.078-0.05,0.167-0.111,0.198l-0.383,0.22c-0.061,0.031-0.111-0.007-0.112-0.085L14.57,19.29 c-0.328,0.136-0.66,0.169-0.872,0.084c-0.04-0.016-0.057-0.075-0.041-0.142l0.139-0.584c0.011-0.046,0.036-0.092,0.069-0.121 c0.012-0.011,0.024-0.02,0.036-0.026c0.022-0.011,0.043-0.014,0.062-0.006c0.229,0.077,0.521,0.041,0.802-0.101 c0.357-0.181,0.596-0.545,0.592-0.907c-0.003-0.328-0.181-0.465-0.613-0.468c-0.55,0.001-1.064-0.107-1.072-0.917 c-0.007-0.667,0.34-1.361,0.889-1.8l-0.007-0.652c-0.001-0.08,0.048-0.168,0.111-0.2l0.37-0.236 c0.061-0.031,0.111,0.007,0.112,0.087l0.006,0.653c0.273-0.109,0.511-0.138,0.726-0.088c0.047,0.012,0.067,0.076,0.048,0.151 l-0.144,0.578c-0.011,0.044-0.036,0.088-0.065,0.116c-0.012,0.012-0.025,0.021-0.038,0.028c-0.019,0.01-0.038,0.013-0.057,0.009 c-0.098-0.022-0.332-0.073-0.699,0.113c-0.385,0.195-0.52,0.53-0.517,0.778c0.003,0.297,0.155,0.387,0.681,0.396 c0.7,0.012,1.003,0.318,1.01,1.023C16.105,17.747,15.736,18.491,15.17,18.946z M19.143,17.859c0,0.06-0.008,0.116-0.058,0.145 l-1.916,1.164c-0.05,0.029-0.09,0.004-0.09-0.056v-0.494c0-0.06,0.037-0.093,0.087-0.122l1.887-1.129 c0.05-0.029,0.09-0.004,0.09,0.056V17.859z M20.459,6.797l-7.168,4.427c-0.894,0.523-1.553,1.109-1.553,2.187v8.833 c0,0.645,0.26,1.063,0.66,1.184c-0.131,0.023-0.264,0.039-0.398,0.039c-0.42,0-0.833-0.114-1.197-0.33L3.226,18.64 c-0.741-0.44-1.201-1.261-1.201-2.142V7.503c0-0.881,0.46-1.702,1.201-2.142l7.577-4.498c0.363-0.216,0.777-0.33,1.197-0.33 c0.419,0,0.833,0.114,1.197,0.33l7.577,4.498c0.624,0.371,1.046,1.013,1.164,1.732C21.686,6.557,21.12,6.411,20.459,6.797z"/></g>',
    'solidity': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F0F0F0" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#363636" d="M4.409 6.608L7.981.255l3.572 6.353H4.409zM8.411 0l3.569 6.348L15.552 0H8.411zm4.036 17.392l3.572 6.354 3.575-6.354h-7.147zm-.608-10.284h-7.43l3.715 6.605 3.715-6.605zm.428-.25h7.428L15.982.255l-3.715 6.603zM15.589 24l-3.569-6.349L8.448 24h7.141zm-3.856-6.858H4.306l3.712 6.603 3.715-6.603zm.428-.25h7.433l-3.718-6.605-3.715 6.605z"/></g>',
    'sql': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#336791"/><ellipse cx="10" cy="5.5" rx="5.8" ry="2.1" fill="#fff"/><path fill="#fff" fill-opacity=".88" d="M4.2 5.5v8.9c0 1.2 2.6 2.1 5.8 2.1s5.8-.9 5.8-2.1V5.5c0 1.2-2.6 2.1-5.8 2.1s-5.8-.9-5.8-2.1z"/><path d="M4.2 9.2c0 1.2 2.6 2.1 5.8 2.1s5.8-.9 5.8-2.1M4.2 12.9c0 1.2 2.6 2.1 5.8 2.1s5.8-.9 5.8-2.1" fill="none" stroke="#336791" stroke-opacity=".7" stroke-width=".7"/>',
    'svelte': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FFF0EB" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#FF3E00" d="M10.354 21.125a4.44 4.44 0 0 1-4.765-1.767 4.109 4.109 0 0 1-.703-3.107 3.898 3.898 0 0 1 .134-.522l.105-.321.287.21a7.21 7.21 0 0 0 2.186 1.092l.208.063-.02.208a1.253 1.253 0 0 0 .226.83 1.337 1.337 0 0 0 1.435.533 1.231 1.231 0 0 0 .343-.15l5.59-3.562a1.164 1.164 0 0 0 .524-.778 1.242 1.242 0 0 0-.211-.937 1.338 1.338 0 0 0-1.435-.533 1.23 1.23 0 0 0-.343.15l-2.133 1.36a4.078 4.078 0 0 1-1.135.499 4.44 4.44 0 0 1-4.765-1.766 4.108 4.108 0 0 1-.702-3.108 3.855 3.855 0 0 1 1.742-2.582l5.589-3.563a4.072 4.072 0 0 1 1.135-.499 4.44 4.44 0 0 1 4.765 1.767 4.109 4.109 0 0 1 .703 3.107 3.943 3.943 0 0 1-.134.522l-.105.321-.286-.21a7.204 7.204 0 0 0-2.187-1.093l-.208-.063.02-.207a1.255 1.255 0 0 0-.226-.831 1.337 1.337 0 0 0-1.435-.532 1.231 1.231 0 0 0-.343.15L8.62 9.368a1.162 1.162 0 0 0-.524.778 1.24 1.24 0 0 0 .211.937 1.338 1.338 0 0 0 1.435.533 1.235 1.235 0 0 0 .344-.151l2.132-1.36a4.067 4.067 0 0 1 1.135-.498 4.44 4.44 0 0 1 4.765 1.766 4.108 4.108 0 0 1 .702 3.108 3.857 3.857 0 0 1-1.742 2.583l-5.589 3.562a4.072 4.072 0 0 1-1.135.499m10.358-17.95C18.484-.015 14.082-.96 10.9 1.068L5.31 4.63a6.412 6.412 0 0 0-2.896 4.295 6.753 6.753 0 0 0 .666 4.336 6.43 6.43 0 0 0-.96 2.396 6.833 6.833 0 0 0 1.168 5.167c2.229 3.19 6.63 4.135 9.812 2.108l5.59-3.562a6.41 6.41 0 0 0 2.896-4.295 6.756 6.756 0 0 0-.665-4.336 6.429 6.429 0 0 0 .958-2.396 6.831 6.831 0 0 0-1.167-5.168Z"/></g>',
    'swift': '<defs><clipPath id="__DSH_CODE_ICON_INSTANCE__a"><rect x="1" y="1" width="18" height="18" rx="4"/></clipPath></defs><g clip-path="url(#__DSH_CODE_ICON_INSTANCE__a)"><svg x="1" y="1" width="18" height="18" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#f05138" d="M126.33 34.06a39.32 39.32 0 00-.79-7.83 28.78 28.78 0 00-2.65-7.58 28.84 28.84 0 00-4.76-6.32 23.42 23.42 0 00-6.62-4.55 27.27 27.27 0 00-7.68-2.53c-2.65-.51-5.56-.51-8.21-.76H30.25a45.46 45.46 0 00-6.09.51 21.82 21.82 0 00-5.82 1.52c-.53.25-1.32.51-1.85.76a33.82 33.82 0 00-5 3.28c-.53.51-1.06.76-1.59 1.26a22.41 22.41 0 00-4.76 6.32 23.61 23.61 0 00-2.65 7.58 78.5 78.5 0 00-.79 7.83v60.39a39.32 39.32 0 00.79 7.83 28.78 28.78 0 002.65 7.58 28.84 28.84 0 004.76 6.32 23.42 23.42 0 006.62 4.55 27.27 27.27 0 007.68 2.53c2.65.51 5.56.51 8.21.76h63.22a45.08 45.08 0 008.21-.76 27.27 27.27 0 007.68-2.53 30.13 30.13 0 006.62-4.55 22.41 22.41 0 004.76-6.32 23.61 23.61 0 002.65-7.58 78.49 78.49 0 00.79-7.83V34.06z"/><path fill="#fefefe" d="M85 96.5c-11.11 6.13-26.38 6.76-41.75.47A64.53 64.53 0 0113.84 73a50 50 0 0010.85 6.32c15.87 7.1 31.73 6.61 42.9 0-15.9-11.66-29.4-26.82-39.46-39.2a43.47 43.47 0 01-5.29-6.82c12.16 10.61 31.5 24 38.38 27.79a271.77 271.77 0 01-27-32.34 266.8 266.8 0 0044.47 34.87c.71.38 1.26.7 1.7 1a32.7 32.7 0 001.21-3.51c3.71-12.89-.53-27.54-9.79-39.67C93.25 33.81 106 57.05 100.66 76.51c-.14.53-.29 1-.45 1.55l.19.22c10.59 12.63 7.68 26 6.35 23.5C101 91 90.37 94.33 85 96.5z"/></svg></g>',
    'toml': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#F6EEEA" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#9C4121" d="M.014 0h5.34v2.652H2.888v18.681h2.468V24H.015V0Zm17.622 5.049v2.78h-4.274v12.935h-3.008V7.83H6.059V5.05h11.577ZM23.986 24h-5.34v-2.652h2.467V2.667h-2.468V0h5.34v24Z"/></g>',
    'typescript': '<defs><clipPath id="__DSH_CODE_ICON_INSTANCE__a"><rect x="1" y="1" width="18" height="18" rx="4"/></clipPath></defs><g clip-path="url(#__DSH_CODE_ICON_INSTANCE__a)"><svg x="1" y="1" width="18" height="18" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#fff" d="M22.67 47h99.67v73.67H22.67z"/><path data-name="original" fill="#007acc" d="M1.5 63.91v62.5h125v-125H1.5zm100.73-5a15.56 15.56 0 017.82 4.5 20.58 20.58 0 013 4c0 .16-5.4 3.81-8.69 5.85-.12.08-.6-.44-1.13-1.23a7.09 7.09 0 00-5.87-3.53c-3.79-.26-6.23 1.73-6.21 5a4.58 4.58 0 00.54 2.34c.83 1.73 2.38 2.76 7.24 4.86 8.95 3.85 12.78 6.39 15.16 10 2.66 4 3.25 10.46 1.45 15.24-2 5.2-6.9 8.73-13.83 9.9a38.32 38.32 0 01-9.52-.1 23 23 0 01-12.72-6.63c-1.15-1.27-3.39-4.58-3.25-4.82a9.34 9.34 0 011.15-.73L82 101l3.59-2.08.75 1.11a16.78 16.78 0 004.74 4.54c4 2.1 9.46 1.81 12.16-.62a5.43 5.43 0 00.69-6.92c-1-1.39-3-2.56-8.59-5-6.45-2.78-9.23-4.5-11.77-7.24a16.48 16.48 0 01-3.43-6.25 25 25 0 01-.22-8c1.33-6.23 6-10.58 12.82-11.87a31.66 31.66 0 019.49.26zm-29.34 5.24v5.12H56.66v46.23H45.15V69.26H28.88v-5a49.19 49.19 0 01.12-5.17C29.08 59 39 59 51 59h21.83z"/></svg></g>',
    'vue': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#ECF8F3" stroke="#D5EAE0" stroke-width=".5"/><path fill="#41B883" d="M3.5 5h3.2l3.3 5.7L13.3 5h3.2L10 16z"/><path fill="#35495E" d="M6.7 5H9l1 1.8L11 5h2.3L10 10.7z"/>',
    'wasm': '<defs><clipPath id="__DSH_CODE_ICON_INSTANCE__a"><rect x="1" y="1" width="18" height="18" rx="4"/></clipPath></defs><g clip-path="url(#__DSH_CODE_ICON_INSTANCE__a)"><svg x="1" y="1" width="18" height="18" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet"><path fill="#654ff0" d="M.223.222v127.555h127.555V.222H78.594c.014.227.036.455.036.686 0 8.08-6.55 14.626-14.63 14.626-8.078 0-14.625-6.546-14.625-14.626 0-.231.022-.459.031-.686zm29.595 68.746h8.445l5.782 30.738h.107l6.968-30.738h7.908l6.265 31.119h.106l6.597-31.119h8.284l-10.765 45.156H61.12l-6.213-30.738H54.8l-6.7 30.738h-8.557zm59.994 0h13.334l13.284 45.156h-8.77l-2.879-10.051H89.59l-2.212 10.05h-8.5ZM94.895 80.1l-3.684 16.57h11.473L98.448 80.1Z"/></svg></g>',
    'xml': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#EAF3FA" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#005FAD" d="M4.345 7.053c-.495.02-.44.725-.536 1.081-.157.583-.3 1.325-.347 1.926-.046.585-.008 1.127.066 1.719.058.46.191.767.07.89-.108.11-3.216 2.962-3.466 3.123-.26.169-.08.584.069.817.157.246.23.373.557.33.306-.042.405-.409.583-.606.228-.252 2.421-2.401 2.616-2.401.077.544.367 1.064.67 1.513.15.222.314.439.505.629.175.175.4.317.587.45.44.024.795-.301.35-.67-.17-.14-.735-.971-.927-1.43-.18-.43-.574-1.076-.146-1.428 1.494-1.23 3.72-2.262 4.247-2.313-.257 1.024-1.356 3.048-1.757 4.012-.14.333-.231.732-.185 1.094.055.434.383.774.587.806.417-.023.7-.387.946-.645.343-.357.634-.685.974-1.043.339-.356.672-.731.971-1.07.184-.207.674-.713.963-.713-.11.693-.716 1.552-.839 2.254-.125.716.531 1.596 1.217.956.623-.58 1.255-1.129 1.867-1.72.217-.208.175.037.224.242.05.208.176.91.275 1.1.18.346.496.592.897.598.362.006.727-.161.982-.414.19-.187.513-.699.154-.832-.23-.086-.217-.176-.495-.129-.172.029-.362.074-.507.179-.367-.003-.381-.89-.324-1.161.068-.327.207-.659.185-.998-.026-.418-.478-.69-.582-.72-.156-.076-.253.023-.458.212-.173.161-.363.332-.535.495-.34.322-.768.813-.942.813.305-.705.708-2.652-.643-2.48-.563.071-.95.377-1.394.71-.29.28-.683.641-.936.87-.236.216-.371.404-.496.404.132-.747 1.685-3.167.885-3.853-.158-.136-.313-.325-.515-.349a4.637 4.637 0 0 0-.833.19c-.565.18-2.78 1.28-4.19 2.289-.131.094-.214-.085-.231-.29-.087-1.058.199-2.19.496-3.188.208-.696-.557-1.225-.659-1.249zm18.177.874c-.166.364-.2.894-.248 1.319a24.307 24.307 0 0 0-1.246-.115c.238.296.691.588 1.056.724-.048.366-.434.67-.599 1.021.458-.127.676-.47.989-.821.362.22.791.627 1.26.636-.177-.376-.334-.695-.658-.966.269-.175.717-.362.924-.633-.345-.074-.718-.093-1.052-.015-.258-.284-.3-.772-.426-1.15zm-2.92.079c-.23.02-.613.49-.832.773-.807 1.039-1.542 3.15-1.661 3.542-.363 1.195-.502 2.672.28 3.722.456.612 1.258.66 2.041.434.405-.116.812-.406.95-.723.114-.263.174-.753-.404-.38-.224.145-.634.304-1.37.291-.247-.004-.651-.357-.76-.722-.192-.595-.11-1.393-.11-1.393.167-1.028.642-2.146 1.061-3.076.163-.36.658-1.259.842-1.546 0 0 .239-.373.131-.77-.031-.116-.091-.16-.168-.152zm3.072 2.976c-.12.264-.144.648-.18.956-.274-.031-.63-.066-.904-.083.172.215.501.426.766.525-.034.265-.314.486-.434.741.332-.092.49-.34.717-.596.263.16.575.456.914.462-.127-.273-.242-.504-.477-.701.195-.127.52-.262.67-.46a1.77 1.77 0 0 0-.763-.01c-.187-.206-.217-.56-.309-.834zm-1.123 2.422c-.083.183-.1.449-.125.662a12.6 12.6 0 0 0-.624-.058c.119.148.346.295.53.363-.025.184-.219.336-.301.513.23-.064.339-.236.496-.413.181.11.397.316.632.32-.088-.19-.168-.349-.33-.485.135-.087.36-.181.463-.317a1.22 1.22 0 0 0-.527-.008c-.13-.142-.151-.387-.214-.576z"/></g>',
    'yaml': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FCEEEF" stroke="#F0D8DB" stroke-width=".5"/><svg x="2.75" y="2.75" width="14.5" height="14.5" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet">\n<polygon transform="matrix(.24805 0 0 .24805 .5 5.6287)" points="87.702 137.67 0 0 63.25 0 119.02 88.646 175.24 0 235.79 0 143.98 137.67 143.98 224.95 87.702 224.95"/>\n<path d="m82.428 49.149h-25.266l-5.1388 12.408h-11.188l23.659-55.798h11.444l22.699 55.798h-11.956l-4.2525-12.408zm-4.197-11.14-7.7455-20.476-8.6412 20.476z" fill="#cb171e"/>\n<polygon transform="matrix(.24805 0 0 .24805 .5 5.6287)" points="87.701 250.18 87.701 470.65 135 470.65 135 318.57 184.51 420.79 221.74 420.79 272.94 314.98 272.94 470.6 318.32 470.6 318.32 250.18 256.36 250.18 201.38 349.88 149.02 250.18"/>\n<polygon transform="matrix(.24805 0 0 .24805 .5 5.6287)" points="512 422.74 512 422.74 395.64 422.74 395.64 250.12 347.44 250.12 347.44 469.65 512 469.65"/>\n</svg>',
    'zig': '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FFF4DF" stroke="#DDE2E8" stroke-width=".5"/><g transform="translate(3 3) scale(.5833333333)"><path fill="#E18A00" d="m23.53 1.02-7.686 3.45h-7.06l-2.98 3.452h7.173L.47 22.98l7.681-3.607h7.065v-.002l2.978-3.45-7.148-.001 12.482-14.9zM0 4.47v14.901h1.883l2.98-3.45H3.451v-8h.942l2.824-3.45H0zm22.117 0-2.98 3.608h1.412v7.844h-.942l-2.98 3.45H24V4.47h-1.883z"/></g>',
  }
  var CODE_NAME = {
    '.bash_profile': 'shell',
    '.bashrc': 'shell',
    '.env': 'env',
    '.gitattributes': 'git',
    '.gitconfig': 'git',
    '.gitignore': 'git',
    '.gitmodules': 'git',
    '.mailmap': 'git',
    '.profile': 'shell',
    '.zprofile': 'shell',
    '.zshrc': 'shell',
    'bsdmakefile': 'makefile',
    'cmakelists.txt': 'cmake',
    'commit_editmsg': 'git',
    'compose.yaml': 'docker',
    'compose.yml': 'docker',
    'docker-compose.yaml': 'docker',
    'docker-compose.yml': 'docker',
    'dockerfile': 'docker',
    'gemfile': 'ruby',
    'gnumakefile': 'makefile',
    'guardfile': 'ruby',
    'makefile': 'makefile',
    'npm-shrinkwrap.json': 'node',
    'package-lock.json': 'node',
    'package.json': 'node',
    'podfile': 'ruby',
    'rakefile': 'ruby',
  }
  var CODE_EXT = {
    'bash': 'shell',
    'c': 'c',
    'c++': 'cpp',
    'cc': 'cpp',
    'cfg': 'ini',
    'cjs': 'javascript',
    'clj': 'clojure',
    'cljc': 'clojure',
    'cljs': 'clojure',
    'cmake': 'cmake',
    'cpp': 'cpp',
    'cs': 'csharp',
    'csh': 'shell',
    'css': 'css',
    'csx': 'csharp',
    'cts': 'typescript',
    'cxx': 'cpp',
    'dart': 'dart',
    'dtd': 'xml',
    'edn': 'clojure',
    'env': 'env',
    'erl': 'erlang',
    'es6': 'javascript',
    'escript': 'erlang',
    'ex': 'elixir',
    'exs': 'elixir',
    'fish': 'shell',
    'gemspec': 'ruby',
    'go': 'go',
    'gql': 'graphql',
    'graphql': 'graphql',
    'h': 'c',
    'h++': 'cpp',
    'hh': 'cpp',
    'hpp': 'cpp',
    'hrl': 'erlang',
    'hs': 'haskell',
    'hxx': 'cpp',
    'ini': 'ini',
    'ipp': 'cpp',
    'java': 'java',
    'js': 'javascript',
    'json': 'json',
    'json5': 'json',
    'jsonc': 'json',
    'jsx': 'react',
    'ksh': 'shell',
    'kt': 'kotlin',
    'kts': 'kotlin',
    'lhs': 'haskell',
    'lua': 'lua',
    'm': 'objective-c',
    'mak': 'makefile',
    'mjs': 'javascript',
    'mk': 'makefile',
    'mm': 'objective-c',
    'mts': 'typescript',
    'node': 'node',
    'pch': 'objective-c',
    'php': 'php',
    'php3': 'php',
    'php4': 'php',
    'php5': 'php',
    'phps': 'php',
    'phtml': 'php',
    'pl': 'perl',
    'plist': 'xml',
    'pm': 'perl',
    'pod': 'perl',
    'proto': 'protobuf',
    'ps1': 'powershell',
    'psd1': 'powershell',
    'psm1': 'powershell',
    'py': 'python',
    'pyi': 'python',
    'pyw': 'python',
    'pyx': 'python',
    'r': 'r',
    'rake': 'ruby',
    'rb': 'ruby',
    'rmd': 'r',
    'rs': 'rust',
    'sc': 'scala',
    'scala': 'scala',
    'sh': 'shell',
    'sol': 'solidity',
    'sql': 'sql',
    'svelte': 'svelte',
    'swift': 'swift',
    't': 'perl',
    'tcsh': 'shell',
    'toml': 'toml',
    'tpp': 'cpp',
    'ts': 'typescript',
    'tsx': 'react',
    'vue': 'vue',
    'wasm': 'wasm',
    'wast': 'wasm',
    'wat': 'wasm',
    'xml': 'xml',
    'xsd': 'xml',
    'xsl': 'xml',
    'xslt': 'xml',
    'yaml': 'yaml',
    'yml': 'yaml',
    'zig': 'zig',
    'zsh': 'shell',
  }
  var CODE_PREFIX = {"dockerfile.":"docker",".env.":"env"}
  var CODE_SUFFIX = {".component.ts":"angular",".component.html":"angular",".directive.ts":"angular",".service.ts":"angular",".module.ts":"angular",".pipe.ts":"angular",".guard.ts":"angular",".interceptor.ts":"angular",".dockerfile":"docker"}
  var TRAD_EXT = {
    'astro': 'code',
    'avi': 'video',
    'avif': 'image',
    'bat': 'code',
    'bmp': 'image',
    'cmd': 'code',
    'csv': 'code',
    'doc': 'word',
    'docx': 'word',
    'gif': 'image',
    'heic': 'image',
    'heif': 'image',
    'htm': 'html',
    'html': 'html',
    'ico': 'image',
    'jpeg': 'image',
    'jpg': 'image',
    'key': 'ppt',
    'less': 'code',
    'm4v': 'video',
    'markdown': 'markdown',
    'md': 'markdown',
    'mdx': 'markdown',
    'mkv': 'video',
    'mov': 'video',
    'mp4': 'video',
    'mpeg': 'video',
    'mpg': 'video',
    'numbers': 'excel',
    'odt': 'word',
    'pages': 'word',
    'pdf': 'pdf',
    'png': 'image',
    'ppt': 'ppt',
    'pptx': 'ppt',
    'rtf': 'word',
    'sass': 'code',
    'scss': 'code',
    'svelte': 'code',
    'svg': 'image',
    'tif': 'image',
    'tiff': 'image',
    'tsv': 'code',
    'vue': 'code',
    'webm': 'video',
    'webp': 'image',
    'xls': 'excel',
    'xlsm': 'excel',
    'xlsx': 'excel',
  }
  var TRAD_NAME = {
    'changelog': 'markdown',
    'contributing': 'markdown',
    'readme': 'markdown',
  }
  var GLYPH = {"body":"M8.48924 28H19.5108C21.6479 28 22.7165 28 23.5594 27.6509C24.6833 27.1853 25.5762 26.2924 26.0417 25.1685C26.3909 24.3256 26.3909 23.257 26.3909 21.1199V8.79443C26.3909 8.32877 26.3909 8.09593 26.3471 7.87507C26.2887 7.58058 26.173 7.30042 26.0067 7.05048C25.882 6.86303 25.7177 6.69799 25.3893 6.36792L20.0611 1.01354C19.7304 0.681235 19.5651 0.515081 19.3769 0.38885C19.126 0.220541 18.8443 0.103463 18.5481 0.0443412C18.3259 0 18.0915 0 17.6226 0H8.48924C6.35209 0 5.28351 0 4.4406 0.349145C3.31672 0.814671 2.4238 1.70759 1.95828 2.83147C1.60913 3.67438 1.60913 4.74296 1.60913 6.88011V21.1199C1.60913 23.257 1.60913 24.3256 1.95828 25.1685C2.4238 26.2924 3.31672 27.1853 4.4406 27.6509C5.28351 28 6.35209 28 8.48924 28Z","fold":"M26.3909 7.37445L19.0525 0V3.77445C19.0525 4.89271 19.0525 5.45184 19.2352 5.89289C19.4788 6.48096 19.946 6.94818 20.5341 7.19176C20.9751 7.37445 21.5342 7.37445 22.6525 7.37445H26.3909Z","markTransform":"translate(14 16) scale(1.12) translate(-14 -16)","largeMarkTransform":"translate(14 16) scale(1.22) translate(-14 -16)","folderMarkTransform":"translate(14 13.0693) scale(1.12) translate(-14 -13.0693)","folder":"M2.80078 10.2112C2.80078 9.52802 2.80078 9.18642 2.85314 8.866C2.98648 8.05 3.36942 7.29538 3.94925 6.70595C4.17694 6.4745 4.45264 6.2728 5.00404 5.86939C5.29197 5.65874 5.43594 5.55342 5.58711 5.46632C5.97089 5.24521 6.39638 5.10618 6.83667 5.05803C7.01011 5.03906 7.18849 5.03906 7.54524 5.03906H11.6543C12.4669 5.03906 12.8732 5.03906 13.2599 5.13697C13.3882 5.16945 13.5143 5.20986 13.6375 5.25795C14.0091 5.40294 14.3398 5.63902 15.0012 6.1112L16.2632 7.01224C16.5526 7.21881 16.6972 7.3221 16.8598 7.38553C16.9137 7.40657 16.9689 7.42425 17.025 7.43846C17.1942 7.4813 17.372 7.4813 17.7275 7.4813H19.8008C22.0506 7.4813 23.1755 7.4813 23.9641 8.05425C24.2188 8.23928 24.4428 8.46326 24.6278 8.71794C25.2008 9.50654 25.2008 10.6315 25.2008 12.8813V18.7283C25.2008 20.9781 25.2008 22.1031 24.6278 22.8917C24.4428 23.1463 24.2188 23.3703 23.9641 23.5554C23.1755 24.1283 22.0506 24.1283 19.8008 24.1283H8.20077C5.95094 24.1283 4.82602 24.1283 4.03743 23.5554C3.78274 23.3703 3.55877 23.1463 3.37373 22.8917C2.80078 22.1031 2.80078 20.9781 2.80078 18.7283V10.2112Z","folderLine":"M6.31445 13.0693H21.6893","marks":{"code":{"large":false,"rule":"","ds":["M8.61 16.3601L11.76 18.3901V20.1401L7 17.0601V15.6601L11.76 12.5801V14.3301L8.61 16.3601Z","M16.1918 14.3301V12.5801L20.9518 15.6601V17.0601L16.1918 20.1401V18.3901L19.3418 16.3601L16.1918 14.3301Z"]},"excel":{"large":true,"rule":"","ds":["M10.2932 20.5L13.3532 16.25L13.3432 17.66L10.4032 13.5H12.6332L14.5132 16.21L13.5632 16.22L15.4132 13.5H17.5532L14.6132 17.58V16.18L17.7132 20.5H15.4332L13.5232 17.65H14.4332L12.5532 20.5H10.2932Z"]},"html":{"large":false,"rule":"evenodd","ds":["M13.9994 9.68298C17.212 9.68298 19.8167 12.2872 19.8168 15.4997C19.8168 18.7123 17.2121 21.3171 13.9994 21.3171C10.7869 21.3169 8.18274 18.7122 8.18274 15.4997C8.1829 12.2873 10.787 9.68315 13.9994 9.68298ZM9.26213 16.0247C9.47025 17.9241 10.7936 19.4876 12.5639 20.0463C12.42 19.7977 12.2952 19.5152 12.1879 19.2116C11.885 18.3541 11.693 17.2434 11.6424 16.0247H9.26213ZM16.3565 16.0247C16.3059 17.2434 16.1145 18.3542 15.8116 19.2116C15.7044 19.5151 15.5788 19.7971 15.435 20.0456C17.2054 19.487 18.5293 17.9242 18.7374 16.0247H16.3565ZM12.6938 16.0247C12.7439 17.1459 12.9212 18.1334 13.1784 18.8616C13.332 19.2962 13.503 19.61 13.6686 19.805C13.834 19.9996 13.9473 20.0256 13.9994 20.0258C14.0514 20.0258 14.1651 20.0002 14.331 19.805C14.4966 19.61 14.6676 19.2962 14.8211 18.8616C15.0784 18.1334 15.2557 17.1459 15.3058 16.0247H12.6938ZM13.9994 10.733C13.9473 10.7331 13.834 10.7598 13.6686 10.9545C13.503 11.1494 13.3319 11.4633 13.1784 11.8978C12.903 12.6777 12.7188 13.7545 12.6849 14.9747H15.3147C15.2808 13.7545 15.0966 12.6777 14.8211 11.8978C14.6676 11.4633 14.4965 11.1494 14.331 10.9545C14.1651 10.7593 14.0514 10.733 13.9994 10.733ZM15.5888 11.0051C15.6701 11.1756 15.7444 11.3576 15.8116 11.5478C16.1343 12.4613 16.3308 13.6619 16.3647 14.9747H18.7374C18.5352 13.1307 17.2817 11.6036 15.5888 11.0051ZM12.4101 11.0051C10.7174 11.6037 9.46428 13.1308 9.26213 14.9747H11.6349C11.6688 13.6619 11.8652 12.4613 12.1879 11.5478C12.2551 11.3577 12.3288 11.1756 12.4101 11.0051Z"]},"image":{"large":false,"rule":"","ds":["M10.4212 15.9204C10.5756 15.6558 10.9579 15.6558 11.1123 15.9204L13.6493 20.2696C13.8048 20.5362 13.6125 20.8711 13.3037 20.8711H8.22974C7.92102 20.8711 7.72868 20.5362 7.88423 20.2696L10.4212 15.9204Z","M15.4981 13.186C15.6505 12.9117 16.0451 12.9117 16.1975 13.186L20.1368 20.2769C20.2849 20.5435 20.0922 20.8711 19.7872 20.8711H11.9084C11.6034 20.8711 11.4107 20.5435 11.5588 20.2769L15.4981 13.186Z","M11.8603 11.3997C11.8603 12.286 11.1418 13.0045 10.2555 13.0045C9.36924 13.0045 8.65076 12.286 8.65076 11.3997C8.65076 10.5134 9.36924 9.79492 10.2555 9.79492C11.1418 9.79492 11.8603 10.5134 11.8603 11.3997Z"]},"markdown":{"large":true,"rule":"","ds":["M8.7588 19.5V14.6H9.8998L11.9298 17.932H11.3278L13.3018 14.6H14.4428L14.4568 19.5H13.1828L13.1688 16.539H13.3858L11.9088 19.017H11.2928L9.7738 16.539H10.0398V19.5H8.7588ZM15.4375 19.5V14.6H17.7545C18.2958 14.6 18.7718 14.7003 19.1825 14.901C19.5932 15.1017 19.9128 15.384 20.1415 15.748C20.3748 16.112 20.4915 16.546 20.4915 17.05C20.4915 17.5493 20.3748 17.9833 20.1415 18.352C19.9128 18.716 19.5932 18.9983 19.1825 19.199C18.7718 19.3997 18.2958 19.5 17.7545 19.5H15.4375ZM16.8235 18.394H17.6985C17.9785 18.394 18.2212 18.3427 18.4265 18.24C18.6365 18.1327 18.7998 17.9787 18.9165 17.778C19.0332 17.5727 19.0915 17.33 19.0915 17.05C19.0915 16.7653 19.0332 16.5227 18.9165 16.322C18.7998 16.1213 18.6365 15.9697 18.4265 15.867C18.2212 15.7597 17.9785 15.706 17.6985 15.706H16.8235V18.394Z"]},"pdf":{"large":true,"rule":"","ds":["M6.80616 19.5V14.6H9.04616C9.49416 14.6 9.87916 14.6723 10.2012 14.817C10.5278 14.9617 10.7798 15.1717 10.9572 15.447C11.1345 15.7177 11.2232 16.0397 11.2232 16.413C11.2232 16.7817 11.1345 17.1013 10.9572 17.372C10.7798 17.6427 10.5278 17.8527 10.2012 18.002C9.87916 18.1467 9.49416 18.219 9.04616 18.219H7.57616L8.19216 17.617V19.5H6.80616ZM8.19216 17.764L7.57616 17.127H8.96216C9.2515 17.127 9.46616 17.064 9.60616 16.938C9.75083 16.812 9.82316 16.637 9.82316 16.413C9.82316 16.1843 9.75083 16.007 9.60616 15.881C9.46616 15.755 9.2515 15.692 8.96216 15.692H7.57616L8.19216 15.055V17.764ZM11.8989 19.5V14.6H14.2159C14.7573 14.6 15.2333 14.7003 15.6439 14.901C16.0546 15.1017 16.3743 15.384 16.6029 15.748C16.8363 16.112 16.9529 16.546 16.9529 17.05C16.9529 17.5493 16.8363 17.9833 16.6029 18.352C16.3743 18.716 16.0546 18.9983 15.6439 19.199C15.2333 19.3997 14.7573 19.5 14.2159 19.5H11.8989ZM13.2849 18.394H14.1599C14.4399 18.394 14.6826 18.3427 14.8879 18.24C15.0979 18.1327 15.2613 17.9787 15.3779 17.778C15.4946 17.5727 15.5529 17.33 15.5529 17.05C15.5529 16.7653 15.4946 16.5227 15.3779 16.322C15.2613 16.1213 15.0979 15.9697 14.8879 15.867C14.6826 15.7597 14.4399 15.706 14.1599 15.706H13.2849V18.394ZM17.6821 19.5V14.6H21.5251V15.671H19.0681V19.5H17.6821ZM18.9701 17.82V16.749H21.2311V17.82H18.9701Z"]},"ppt":{"large":true,"rule":"","ds":["M11.0132 20.5V13.5H14.2132C14.8532 13.5 15.4032 13.6033 15.8632 13.81C16.3299 14.0167 16.6899 14.3167 16.9432 14.71C17.1966 15.0967 17.3232 15.5567 17.3232 16.09C17.3232 16.6167 17.1966 17.0733 16.9432 17.46C16.6899 17.8467 16.3299 18.1467 15.8632 18.36C15.4032 18.5667 14.8532 18.67 14.2132 18.67H12.1132L12.9932 17.81V20.5H11.0132ZM12.9932 18.02L12.1132 17.11H14.0932C14.5066 17.11 14.8132 17.02 15.0132 16.84C15.2199 16.66 15.3232 16.41 15.3232 16.09C15.3232 15.7633 15.2199 15.51 15.0132 15.33C14.8132 15.15 14.5066 15.06 14.0932 15.06H12.1132L12.9932 14.15V18.02Z"]},"video":{"large":false,"rule":"","ds":["M17.5 14.634C18.1667 15.0189 18.1667 15.9811 17.5 16.366L11.5 19.8301C10.8333 20.215 10 19.7339 10 18.9641L10 12.0359C10 11.2661 10.8333 10.785 11.5 11.1699L17.5 14.634Z"]},"word":{"large":true,"rule":"","ds":["M10.5118 20.5L8.24179 13.5H10.2818L12.1918 19.56H11.1618L13.1718 13.5H14.9918L16.8918 19.56H15.9018L17.8718 13.5H19.7618L17.4918 20.5H15.3718L13.7518 15.35H14.3218L12.6318 20.5H10.5118Z"]}}}
/* icons-core:end */




  /* tree-core:start —— 纯函数区段（判据拿这段源码跑真输入）。 */
  /**
   * 文件类型 → 色档（传统类型的文件身颜色；目录=琥珀——dsh 的文件夹图标不是灰的）。
   * 分类本身已由 classifyIcon（icons-core 的 dsh 全套表）接管，这里只把**类别**映射成 CSS 类——
   * 旧版按扩展名粗分（ts 归 code 档）的 fileTone 已随按语言图标退场：同一件事不留两套实现。
   */
  /**
   * 工具入参 → 要看的文件（dsh 的工具行里有 'fileLink'：路径是可点的，点开就是预览）。
   * 认的是**结构化字段**（不猜正文）：path / file_path / notebook_path + line / start_line / offset。
   * 取不到就返回 null（那就没有这个 affordance，不假装有）。
   */
  function pathOfInput(input) {
    var d = input && typeof input === 'object' ? input : {}
    var p = null
    var keys = ['path', 'file_path', 'notebook_path', 'filePath']
    for (var i = 0; i < keys.length; i += 1) {
      if (typeof d[keys[i]] === 'string' && d[keys[i]] !== '') { p = d[keys[i]]; break }
    }
    if (p === null) return null
    var line = 0
    var lineKeys = ['line', 'start_line', 'startLine', 'offset']
    for (var j = 0; j < lineKeys.length; j += 1) {
      var v = d[lineKeys[j]]
      if (typeof v === 'number' && v > 0) { line = Math.floor(v); break }
    }
    return { path: p, line: line }
  }
  /** 绝对路径 → 工作区相对（预览端点收的是相对路径）。不在工作区内就原样返回，让服务端的路径门去拒。 */
  function relToRoot(p, root) {
    var r = String(root || '')
    if (r === '' || String(p).indexOf(r) !== 0) return String(p)
    var rest = String(p).slice(r.length)
    // 去前导斜杠：用**字符类**写（正则里的「反斜杠 + 斜杠」在模板字面量里会被煮成一个裸斜杠，
    // 正则当场失效——本页老坑；所以这里写 [/]+ 而不是转义形式）
    return rest.replace(/^[/]+/, '')
  }
  /* tree-core:end */
  /* command-core:start —— 纯函数区段（判据拿这段源码跑真输入）。 */
  /**
   * 实时区的**尾巴**：只留最新 N 个字符。理由不是省内存而是**省得没边**：`yes` 那种命令吐字符的
   * 速度不是客户端能选的，逐块 append 到一个文本节点上，几分钟就是几十 MB（页面直接卡死）。
   * 保留**最新**（人看的是「现在打到哪儿了」），旧的自然滑出去。
   */
  function 命令尾部(旧文本, 新文本, 上限) {
    var s = String(旧文本 === undefined || 旧文本 === null ? '' : 旧文本) + String(新文本 === undefined || 新文本 === null ? '' : 新文本)
    return s.length <= 上限 ? s : s.slice(s.length - 上限)
  }
  /**
   * 收场那一行**说清是谁停的**：用户停 ≠ 超时 ≠ 中断 ≠ 转后台 —— 模型据此做的事完全不同
   * （改小任务 / 问一句 / 看上层为什么收工 / 用 task_list 接着查）。
   */
  function 命令收场文案(帧) {
    var f = 帧 || {}
    if (typeof f.备注 === 'string' && f.备注 !== '') return String(f.备注)
    if (f.停止 === '用户') return '已停（你单独停的这一条）'
    if (f.停止 === '超时') return '超时（进程树已收）'
    if (f.停止 === '中断') return '已中断（上层在收工）'
    if (f.停止 === 'maxBuffer') return '输出超过上限，已收掉'
    return '结束' + (typeof f.退出码 === 'number' ? '（退出码 ' + f.退出码 + '）' : '')
  }
  /* command-core:end */
  /* watch-core:start —— 纯函数区段（判据拿这段源码跑真输入）。 */
  /**
   * 一条变更 → **要动哪些视图**（只判、不发请求；spec/file-watch.md 呈现侧）。
   *
   * 三档各有各的理由：
   * ① **预览**只有「就是你正看的这份」才敢直接判 `gone`（磁盘上确实没有了）；**上层目录**被删
   *    不直接判死——一次 `mv`/编辑器的原子替换（temp + rename）都会先 unlink 再 add，判死会误报。
   *    那一档交回既有的 `/file-version` 探针去问（`scheduleVersionProbe`），不在这里猜。
   * ② **目录**：只重取「变动直接落在它这一层」（`d === 父`）或「它就在变了的那棵子树里」的**已展开**
   *    层——重取要付一次 `/files` + 重画，把整棵树重画是把代价按树的大小交出去。
   * ③ `path === ''`（平台给不出名字）与「根自己有事」是最保守的一档：展开着的全重取（宁可多取
   *    一次，也不许假装没变）。
   */
  function 变更命中(变更, 视图) {
    var path = String((变更 && 变更.path) || '')
    var kind = 变更 && 变更.kind === 'unlink' ? 'unlink' : 'change'
    var 预览 = null
    var 预览路径 = String((视图 && 视图.预览路径) || '')
    if (预览路径 !== '') {
      if (path === '') 预览 = 'change'
      else if (path === 预览路径) 预览 = kind === 'unlink' ? 'gone' : 'change'
      else if (预览路径.indexOf(path + '/') === 0) 预览 = 'change'
    }
    var 展开 = (视图 && 视图.目录) || []
    var 父 = path.indexOf('/') < 0 ? '' : path.slice(0, path.lastIndexOf('/'))
    var 目录 = []
    for (var i = 0; i < 展开.length; i += 1) {
      var d = String(展开[i])
      if (path === '' || d === 父 || path === d || (d !== '' && d.indexOf(path + '/') === 0)) 目录.push(d)
    }
    return { 预览: 预览, 目录: 目录 }
  }
  /* watch-core:end */
  /* search-core:start —— 纯函数区段：搜索行的拆解（判据拿这段源码跑真输入）。 */
  /**
   * 候选 → 行的四件套：名字、目录前缀（dim 呈现）、是否目录、下钻词（点目录时替换查询）。
   * 候选来自 /refs（与 @ 引用同一引擎：BFS 扫盘 + 打分排序），路径已是相对工作区根的裸路径。
   */
  function searchRowOf(candidate) {
    var path = String((candidate && candidate.path) || '')
    var cut = path.lastIndexOf('/')
    var isDir = !!(candidate && candidate.kind === 'directory')
    return {
      name: cut >= 0 ? path.slice(cut + 1) : path,
      dir: cut >= 0 ? path.slice(0, cut + 1) : '',
      isDir: isDir,
      drill: isDir ? candidate.path + '/' : ''
    }
  }
  /* search-core:end */
  /**
   * 全量按名搜索（spec/web-files.md 呈现侧，2026-09-17）：打字走 /refs 搜**整个工作区**
   * （不只是已展开的层——旧实现只过滤已渲染的行，想找深处的文件必须先层层展开）。
   * 四条纪律：①防抖 150ms（连打不该一个字符一次扫盘）；②**过期应答不画**（词变了/清空了，
   * 迟到的旧结果别覆盖新状态——seq 单调递增）；③截断与零命中**说出来**（不装成看全了）；
   * ④**查询带斜杠 = 点名看目录**，走 /files 单层列出 + 片段过滤（dsh listDirectory 的语义），
   * 不用 /refs 递归扫子树——「浏览一个目录」和「模糊搜名」是两件事，各有各的端点。
   * 空词回树：树的展开态还在（搜索容器与树是兄弟，不互相销毁）。
   */
  var fileTimer = null, fileSeq = 0
  function scheduleFileSearch(ctx) {
    if (fileTimer !== null) clearTimeout(fileTimer)
    fileTimer = setTimeout(function () { fileTimer = null; runFileSearch(ctx) }, 150)
  }
  function runFileSearch(ctx) {
    var q = (ctx.filter.value || '').trim()
    if (q === '') {
      fileSeq += 1
      ctx.search.hidden = true
      ctx.search.textContent = ''
      ctx.tree.hidden = false
      return
    }
    var seq = ++fileSeq
    var box = ctx.search
    box.textContent = ''
    box.appendChild(el('div', 'fnote', '搜索中…'))
    ctx.tree.hidden = true // 树让位（清空时还原——两个容器是兄弟，展开态不被销毁）
    box.hidden = false
    var slash = q.lastIndexOf('/')
    if (slash >= 0) return browseDir(q.slice(0, slash), q.slice(slash + 1), seq, box, ctx)
    fetch('/refs?query=' + encodeURIComponent(q)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (seq !== fileSeq) return
      box.textContent = ''
      if (res.status !== 200) return box.appendChild(el('div', 'ferr', '搜不到：' + (res.j.error || res.status)))
      var rows = (res.j.candidates || [])
      if (rows.length === 0) box.appendChild(el('div', 'fnote', '没有命中'))
      rows.forEach(function (c) {
        var row = searchRowOf(c)
        var line = el('div', 'fsrow')
        var icon = el('span', 'fficon', '')
        icon.appendChild(svgIcon(c.path, row.isDir))
        line.appendChild(icon)
        line.appendChild(el('span', 'fname', row.name + (row.isDir ? '/' : '')))
        if (row.dir !== '') line.appendChild(el('span', 'fspath', row.dir))
        line.title = c.path
        line.onclick = function () {
          if (row.isDir) { ctx.filter.value = row.drill; runFileSearch(ctx); return } // 下钻：查询变成目录前缀，服务端会做目录级实列
          clearSel(ctx.page)
          line.classList.add('sel')
          openPreview(c.path)
        }
        box.appendChild(line)
      })
      if (res.j.truncated === true) box.appendChild(el('div', 'fnote', '扫描已截断：工作区太大，结果不全'))
    }).catch(function (e) {
      if (seq !== fileSeq) return
      box.textContent = ''
      box.appendChild(el('div', 'ferr', '搜不到：' + e))
    })
  }
  /** 目录级浏览（查询带斜杠时）：/files 单层列出 + 片段过滤（名字包含、大小写不敏感）。
      点目录行继续下钻；目录在前、名字序——与树同一呈现排序。 */
  function browseDir(dir, fragment, seq, box, ctx) {
    fetch('/files?path=' + encodeURIComponent(dir)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (seq !== fileSeq) return
      box.textContent = ''
      if (res.status !== 200) return box.appendChild(el('div', 'ferr', '列不了目录：' + (res.j.error || res.status)))
      var kw = fragment.toLowerCase()
      var entries = (res.j.entries || []).filter(function (e) {
        return kw === '' || String(e.name || '').toLowerCase().indexOf(kw) >= 0
      })
      entries.sort(function (a, b) {
        var da = a.type === 'directory', db = b.type === 'directory'
        if (da !== db) return da ? -1 : 1
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      })
      if (entries.length === 0) box.appendChild(el('div', 'fnote', '没有命中'))
      entries.forEach(function (e) {
        var isDir = e.type === 'directory'
        var full = dir === '' ? e.name : dir + '/' + e.name
        var line = el('div', 'fsrow')
        var icon = el('span', 'fficon', '')
        icon.appendChild(svgIcon(full, isDir))
        line.appendChild(icon)
        line.appendChild(el('span', 'fname', e.name + (isDir ? '/' : '')))
        if (dir !== '') line.appendChild(el('span', 'fspath', dir + '/'))
        line.title = full
        line.onclick = function () {
          if (isDir) { ctx.filter.value = full + '/'; runFileSearch(ctx); return }
          clearSel(ctx.page)
          line.classList.add('sel')
          openPreview(full)
        }
        box.appendChild(line)
      })
      if (res.j.truncated === true) box.appendChild(el('div', 'fnote', '条目已截断：目录太大'))
    }).catch(function (e) {
      if (seq !== fileSeq) return
      box.textContent = ''
      box.appendChild(el('div', 'ferr', '列不了目录：' + e))
    })
  }

  /**
   * 内联图标（对齐 dsh FileTypeIcon/CodeFileIcon 的整套字形，2026-09-17）。
   * 三条路线：**目录** → 文件夹形（琥珀）；**代码/配置文件** → 语言的全彩方形图标（icons-core 的
   * CODE_ART，48 键冻结表）；**传统类型**（md/图片/pdf/word…）→ 文件形 + 类型标记（白色）+ 类型色档。
   *
   * 渲染纪律的边界（如实记）：本页「不拼 HTML 字符串」防的是**事件正文里的工具输出**；语言图标的
   * artwork 是**静态冻结表**（生成器机械提取、判据钉键数与无脚本），喂 DOMParser 的只有它——
   * 事件渲染路径照旧一个字符串都不拼。artwork 里的实例 id 占位符按渲染计数替换（dsh 的 useId 同款）。
   */
  var iconSeq = 0
  function svgIcon(name, isDir) {
    var kind = classifyIcon(name, isDir)
    var NS = 'http' + '://www.w3.org/2000/svg'
    if (kind.slice(0, 5) === 'code:') {
      var type = kind.slice(5)
      var art = String(CODE_ART[type] || '').replace(/__DSH_CODE_ICON_INSTANCE__/g, 'ci' + (++iconSeq))
      var doc = new DOMParser().parseFromString('<svg xmlns="' + NS + '" viewBox="0 0 20 20">' + art + '</svg>', 'image/svg+xml')
      var logo = doc.documentElement.cloneNode(true)
      logo.setAttribute('width', '14')
      logo.setAttribute('height', '14')
      logo.setAttribute('aria-hidden', 'true')
      return logo
    }
    var svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('width', '14')
    svg.setAttribute('height', '14')
    svg.setAttribute('aria-hidden', 'true')
    if (kind === 'dir') {
      svg.setAttribute('viewBox', '0 0 28 28')
      svg.setAttribute('class', 'ft-dir')
      var folder = document.createElementNS(NS, 'path')
      folder.setAttribute('d', GLYPH.folder)
      folder.setAttribute('fill', 'currentColor')
      svg.appendChild(folder)
      var fmark = document.createElementNS(NS, 'g')
      fmark.setAttribute('color', 'var(--daluo-static-neutral-00)')
      fmark.setAttribute('transform', GLYPH.folderMarkTransform)
      var fline = document.createElementNS(NS, 'path')
      fline.setAttribute('d', GLYPH.folderLine)
      fline.setAttribute('stroke', 'currentColor')
      fline.setAttribute('stroke-width', '2.38')
      fmark.appendChild(fline)
      svg.appendChild(fmark)
      return svg
    }
    // 传统类型：文件身（吃色档 currentColor）+ 折角 + 白色类型标记；other 没有标记（muted 折角）
    svg.setAttribute('viewBox', '0 0 28 28')
    svg.setAttribute('class', 'ft-' + kind)
    var body = document.createElementNS(NS, 'path')
    body.setAttribute('d', GLYPH.body)
    body.setAttribute('fill', 'currentColor')
    svg.appendChild(body)
    var fold = document.createElementNS(NS, 'path')
    fold.setAttribute('d', GLYPH.fold)
    if (kind === 'other') {
      fold.setAttribute('fill', 'var(--daluo-static-neutral-400)')
      return svg
    }
    fold.setAttribute('fill', 'var(--daluo-static-neutral-00)')
    fold.setAttribute('fill-opacity', '.7')
    svg.appendChild(fold)
    var mark = GLYPH.marks[kind]
    if (mark) {
      var g = document.createElementNS(NS, 'g')
      g.setAttribute('color', 'var(--daluo-static-neutral-00)')
      g.setAttribute('transform', mark.large ? GLYPH.largeMarkTransform : GLYPH.markTransform)
      mark.ds.forEach(function (d) {
        var p = document.createElementNS(NS, 'path')
        p.setAttribute('d', d)
        p.setAttribute('fill', 'currentColor')
        if (mark.rule) p.setAttribute('fill-rule', mark.rule)
        g.appendChild(p)
      })
      svg.appendChild(g)
    }
    return svg
  }

  /* classify-core:start —— 纯函数区段：文件名 → 图标类别（判据拿这段源码跑真输入）。 */
  /**
   * 分类顺序同 dsh classifyFileType：先语言（名字精确 → 前缀 → 后缀 → 扩展名；flutter 的
   * 上下文规则**不搬**——树视图没有工程文件快照，dart 就是 dart），再传统（名字 → 扩展名），
   * 兜底 other。返回 'dir' / 'code:<语言>' / <传统类别>。
   */
  function classifyIcon(name, isDir) {
    if (isDir === true) return 'dir'
    var base = String(name || '').toLowerCase()
    var cut = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'))
    base = base.slice(cut + 1)
    if (CODE_NAME[base]) return 'code:' + CODE_NAME[base]
    for (var p in CODE_PREFIX) { if (base.slice(0, p.length) === p) return 'code:' + CODE_PREFIX[p] }
    for (var s in CODE_SUFFIX) { if (base.slice(base.length - s.length) === s) return 'code:' + CODE_SUFFIX[s] }
    var dot = base.lastIndexOf('.')
    var ext = dot < 0 ? '' : base.slice(dot + 1)
    if (CODE_EXT[ext]) return 'code:' + CODE_EXT[ext]
    if (TRAD_NAME[base]) return TRAD_NAME[base]
    if (TRAD_EXT[ext]) return TRAD_EXT[ext]
    return 'other'
  }
  /* classify-core:end */
  /** 树行缩进：**每层 18px**（dsh '.level .level{padding-left:18px}'），基准 10px 与行的 padding 对齐。 */
  function treeIndent(depth) { return (10 + depth * 18) + 'px' }

  function loadDir(rel, box, depth) {
    box.textContent = ''
    box.appendChild(el('div', 'fnote', '读取中…'))
    // **返回 promise**：变更订阅的重取（refreshDirs）要等这一层铺好再把它下面原先展开着的层
    // 展开回来——不返回的话调用方只能靠定时器猜（猜早了行还没生出来）。
    return fetch('/files?path=' + encodeURIComponent(rel)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      box.textContent = ''
      if (res.status !== 200) return box.appendChild(el('div', 'ferr', '读不到目录：' + (res.j.error || res.status)))
      var entries = (res.j.entries || []).slice()
      entries.sort(function (a, b) {
        var da = a.type === 'directory', db = b.type === 'directory'
        if (da !== db) return da ? -1 : 1
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      })
      if (entries.length === 0) box.appendChild(el('div', 'fnote', '（空目录）'))
      entries.forEach(function (e) {
        var full = rel === '' ? e.name : rel + '/' + e.name
        var row = el('div', 'frow')
        row.style.paddingLeft = treeIndent(depth)
        if (e.type === 'directory') {
          row.className = 'frow dir'
          // `data-path`=这一行的地址（重取后按它把展开态认回来）；`data-open`=现在展开着（供
          // 「哪些层要重取」这一步取）。两者都是**呈现态的锚**，不是又一份真相。
          row.setAttribute('data-path', full)
          var caret = el('span', 'fcaret', '▸')
          // 图标**单独一格**：caret 的 textContent 会被切换（▸/▾），图标挂它下面会被一起冲掉
          // （活体抓到的：展开后的目录行没有图标了）
          var icon = el('span', 'fficon', '')
          icon.appendChild(svgIcon(e.name, true))
          row.appendChild(caret)
          row.appendChild(icon)
          row.appendChild(el('span', 'fname', e.name + '/'))
          var kid = el('div', 'fchildren')
          kid.hidden = true
          box.appendChild(row)
          box.appendChild(kid)
          row.onclick = function () {
            if (!kid.hidden) { kid.hidden = true; caret.textContent = '▸'; row.removeAttribute('data-open'); return }
            kid.hidden = false
            caret.textContent = '▾'
            row.setAttribute('data-open', '1')
            if (kid.getAttribute('data-loaded') !== '1') { kid.setAttribute('data-loaded', '1'); loadDir(full, kid, depth + 1) }
          }
          return
        }
        var fico = el('span', 'fficon', '')
        fico.appendChild(svgIcon(e.name, e.type === 'directory'))
        row.appendChild(fico)
        if (e.type === 'file') {
          row.setAttribute('data-path', full)
          row.appendChild(el('span', 'fname', e.name))
          if (typeof e.size === 'number') row.appendChild(el('span', 'fsize', humanSize(e.size)))
          row.onclick = function () {
            clearSel(row.closest('.dockpage'))
            row.classList.add('sel')
            openPreview(full)
          }
        } else {
          row.className = 'frow other'
          row.appendChild(el('span', 'fname', e.name))
        }
        box.appendChild(row)
      })
      if (res.j.truncated === true) {
        box.appendChild(el('div', 'fnote', '（条目已截断：服务端只回了前 ' + entries.length + ' 个）'))
      }
    }).catch(function (e) { box.textContent = ''; box.appendChild(el('div', 'ferr', '读不到目录：' + e)) })
  }

  /** 属性值进选择器前的转义（路径里真能出现引号/反斜杠：Windows 分隔符、带引号的文件名）。 */
  function cssAttr(v) { return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') }
  /** 当前展开着的层（含恒在的顶层 `''`）——「哪些层要重取」的输入。 */
  function 展开目录们(made) {
    var 出 = ['']
    var rows = made.tree.querySelectorAll('.frow.dir[data-open="1"]')
    for (var i = 0; i < rows.length; i += 1) 出.push(rows[i].getAttribute('data-path'))
    return 出
  }
  function 层数(rel) { return rel === '' ? 0 : rel.split('/').length }
  /** 已展开的那一层对应的子容器（行是它的前一个兄弟）。 */
  function 子盒(made, rel) {
    var row = made.tree.querySelector('.frow.dir[data-path="' + cssAttr(rel) + '"]')
    return row === null ? null : row.nextElementSibling
  }
  /**
   * 变更订阅驱动的**增量重取**（spec/file-watch.md 呈现侧；`G2-40`）：只重取受影响的**已展开**层，
   * 并把**它们下面原先展开着的层展开回来**——否则每存一次盘，用户都得把点开的几层重点一遍。
   */
  function refreshDirs(made, dirs) {
    dirs.forEach(function (rel) {
      var 容器 = rel === '' ? made.tree : 子盒(made, rel)
      if (容器 === null || 容器 === undefined) return
      var 展开的 = []
      var 旧行 = 容器.querySelectorAll('.frow.dir[data-open="1"]')
      for (var i = 0; i < 旧行.length; i += 1) 展开的.push(旧行[i].getAttribute('data-path'))
      loadDir(rel, 容器, 层数(rel)).then(function () {
        展开的.sort(function (a, b) { return a.length - b.length }) // 浅的在前：深的那层要等浅的铺好
        var 链 = Promise.resolve()
        展开的.forEach(function (p) { 链 = 链.then(function () { return 展开到(made, p) }) })
        return 链
      })
    })
  }
  /** 逐层展开到 `path`（每层都得等上一层铺好——`loadDir` 是异步的，顺序不能省）。 */
  function 展开到(made, path) {
    var 段们 = path === '' ? [] : path.split('/')
    function 步(i, 容器, 前缀) {
      if (i >= 段们.length) return Promise.resolve(true)
      var 现在 = 前缀 === '' ? 段们[i] : 前缀 + '/' + 段们[i]
      var row = 容器.querySelector('.frow.dir[data-path="' + cssAttr(现在) + '"]')
      if (row === null) return Promise.resolve(false) // 这一层已经不在磁盘上了：如实收工，不硬撑
      var kid = row.nextElementSibling
      if (kid.hidden) {
        kid.hidden = false
        row.setAttribute('data-open', '1')
        var caret = row.querySelector('.fcaret')
        if (caret !== null) caret.textContent = '▾'
      }
      var 已载 = kid.getAttribute('data-loaded') === '1'
      if (!已载) kid.setAttribute('data-loaded', '1')
      var 载 = 已载 ? Promise.resolve(true) : loadDir(现在, kid, i + 1)
      return Promise.resolve(载).then(function () { return 步(i + 1, kid, 现在) })
    }
    return 步(0, made.tree, '')
  }
  /** 清掉某一页里所有选中行（页内的选中是**页内**的事：同一段模板会有多份页）。 */
  function clearSel(page) {
    if (page === null) return
    ;[].forEach.call(page.querySelectorAll('.frow.sel, .fsrow.sel'), function (r) { r.classList.remove('sel') })
  }
  /**
   * 打开一个文件 = **按地址开一枚预览标签**（对齐 dsh openResource 的 revealIfOpened：
   * 同一个路径已经开着就聚焦那一枚，不开第二份）。点树行、点搜索结果、@ 提及的「看文件」都走这里。
   */
  function openPreview(rel, opts) {
    var tab = openDockTab('preview', rel, rel.slice(rel.lastIndexOf('/') + 1))
    openFile(rel, dockPages[tab.id], opts)
    return tab
  }

  function openFile(rel, ctx, opts) {
    ctx.text = ''
    ctx.next = 1
    ctx.path = rel // 变更探针盯着的就是它（决策 7）
    ctx.version = 0
    ctx.seq += 1 // 在飞的探针作废：换预览对象了
    var box = ctx.view
    box.textContent = ''
    var bar = changedBar() // 变更条常驻骨架（隐藏）：探针发现磁盘上换了内容/文件没了 ⇒ showChanged 画它
    ctx.bar = bar
    box.appendChild(bar)
    var pathRow = el('div', 'fpath2')
    var cut = rel.lastIndexOf('/')
    if (cut > 0) pathRow.appendChild(el('span', 'fpdir', rel.slice(0, cut + 1)))
    pathRow.appendChild(el('span', 'fpname', cut > 0 ? rel.slice(cut + 1) : rel))
    pathRow.title = rel
    box.appendChild(pathRow)
    var targetLine = opts && typeof opts.line === 'number' && opts.line > 0 ? opts.line : 0
    var body = el('pre', 'ftext')
    var more = el('button', 'btn', '载入更多行')
    more.hidden = true
    var status = el('div', 'fnote', '读取中…')
    box.appendChild(body)
    box.appendChild(more)
    box.appendChild(status)
    function load() {
      fetch('/file?path=' + encodeURIComponent(rel) + '&offset=' + ctx.next).then(function (r) {
        return r.json().then(function (j) { return { status: r.status, j: j } })
      }).then(function (res) {
        if (res.status !== 200) {
          more.hidden = true
          status.className = 'ferr'
          status.textContent = '读不到：' + (res.j.error || res.status) + '（' + (res.j.code || ('HTTP ' + res.status)) + '）'
          return
        }
        var j = res.j
        if (typeof j.version === 'number') ctx.version = j.version // 打开这份内容时的磁盘版本（变更条的比对基准）
        if (j.lines > 0) {
          ctx.text += (ctx.text === '' ? '' : '\n') + j.text
          ctx.next = j.offset + j.lines
        }
        // 逐行画（dsh 的 .line 就是这个粒度）：这样才有一行可以高亮——目标行（跳过来时带的 line）
        body.textContent = ''
        var lines = ctx.text.split('\n')
        lines.forEach(function (text, i) {
          var span = el('span', 'fline' + (i + 1 === targetLine ? ' target' : ''), text + '\n')
          body.appendChild(span)
        })
        if (targetLine > 0) {
          var hit = body.querySelector('.fline.target')
          if (hit && hit.scrollIntoView) hit.scrollIntoView({ block: 'center' })
        }
        more.hidden = j.eof === true || j.lines === 0
        status.className = 'fnote'
        status.textContent = (typeof j.bytes === 'number' ? humanSize(j.bytes) + ' · ' : '') +
          (j.lines === 0 ? '没有更多行了' : '已到第 ' + (j.offset + j.lines - 1) + ' 行' + (j.eof === true ? '（文件末尾）' : '，还有更多'))
      }).catch(function (e) { status.className = 'ferr'; status.textContent = '读不到：' + e })
    }
    more.onclick = load
    load()
  }

  /* version-core:start —— 纯函数区段：变更探针的判定（判据拿这段源码跑真输入）。 */
  /**
   * 探针结果 → 变更条画不画、画哪种（对齐 dsh TextPreview 的 changed 条判定）：
   * same=磁盘上还是打开时那份；changed=换了新内容；gone=文件不在了（删/改名）；
   * unknown=探不到（**不吓人**——面板里那份仍是打开时读到的，探针失败不该谎报变更）。
   */
  function probeVerdict(status, version, loadedVersion) {
    if (status === 404) return 'gone'
    if (status !== 200 || typeof version !== 'number') return 'unknown'
    if (typeof loadedVersion !== 'number' || loadedVersion <= 0) return 'unknown'
    return version === loadedVersion ? 'same' : 'changed'
  }
  /* version-core:end */

  /**
   * 变更条（spec/web-files.md 决策 7，2026-09-17）：预览着的文件在磁盘上变了/没了 ⇒ 顶部出一条。
   * **announce 不 apply**（dsh 原话：the reader keeps the text they are looking at）——
   * 页面里那份不动，重不重载由用户点。触发信号是会话里的 tool 事件（模型改文件是主场景；
   * 我们没有 fs 监听流——真相在会话日志里，文件变动不是事件，探针就是「事件→主动再看一眼」的桥）。
   */
  var versionTimer = null
  function changedBar() {
    return el('p', 'fchanged')
  }
  /** 当前页若是预览页就返回它的 ctx（探针只盯**看得见**的那一份：它是在向读者报「你正看的东西变了」）。 */
  function activePreviewCtx() {
    if ($('rightdock').hidden || dockCur === '') return null
    var made = dockPages[dockCur]
    if (made === undefined || made.tab.kind !== 'preview') return null
    return made
  }
  function showChanged(ctx, kind) {
    var bar = ctx.bar
    if (bar === null || bar === undefined) return
    bar.textContent = ''
    bar.appendChild(el('span', '', kind === 'gone' ? '文件不在了（可能被删或改名），下面还是你打开时的那份。' : '文件已更新，当前显示为旧内容。'))
    var btn = el('button', 'action', '重新载入')
    btn.type = 'button'
    btn.onclick = function () { if (ctx.path !== '') openFile(ctx.path, ctx) }
    bar.appendChild(btn)
    bar.hidden = false
  }
  /** 防抖 800ms：一回合里 tool 事件成串来，探一次就够（栏没收起/当前页不是预览就不探）。 */
  function scheduleVersionProbe() {
    if (activePreviewCtx() === null) return
    if (versionTimer !== null) clearTimeout(versionTimer)
    versionTimer = setTimeout(function () { versionTimer = null; probeVersion() }, 800)
  }
  function probeVersion() {
    var ctx = activePreviewCtx()
    if (ctx === null || ctx.path === '') return
    var rel = ctx.path
    var seq = ++ctx.seq
    fetch('/file-version?path=' + encodeURIComponent(rel)).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j } })
    }).then(function (res) {
      if (seq !== ctx.seq || rel !== ctx.path) return // 过期应答：换了预览对象，别画旧文件的条
      var verdict = probeVerdict(res.status, res.j.version, ctx.version)
      if (verdict === 'changed' || verdict === 'gone') showChanged(ctx, verdict)
    }).catch(function () { /* 探不到就算了：预览的还是打开时那份（probeVerdict 的 unknown 档） */ })
  }

  /**
   * 右侧栏调宽（决策 24）：指针拖动改 CSS 变量，松手记在这台浏览器里。
   * **为什么记 localStorage 而不是设置**：面板宽度是**这台浏览器的布局选择**（窗口大小、屏幕都不同），
   * 与侧栏收起/文件面板开合同类——dsh 的布局宽度也一律不持久化。
   */
  function applyDockWidth(px) {
    document.documentElement.style.setProperty('--dock-w', px + 'px')
  }
  function setupDockResize() {
    var bar = $('fresize')
    var 拖 = null
    bar.onpointerdown = function (e) {
      e.preventDefault()
      bar.setAttribute('data-dragging', '1')
      try { bar.setPointerCapture(e.pointerId) } catch (err) { /* 老引擎没有指针捕获：用 window 事件兜底 */ }
      拖 = function (ev) {
        // 面板在右边：想要的宽度 = 窗口右缘 - 指针位置。
        // 两个数都得先在**布局空间**里（window.innerWidth 是布局的，ev.clientX 是缩放后的 ⇒ 过 toLayoutPx）——
        // 不换算的话 150% 下拖到指针处会差 1.5 倍（面板宽度瞬间跳一截）。
        var vw = layoutViewport().w
        applyDockWidth(clampDockWidth(vw - toLayoutPx(ev.clientX), vw, railWidthNow()))
      }
      拖(e)
    }
    bar.onpointermove = function (e) { if (拖 !== null) 拖(e) }
    var 停 = function () {
      if (拖 === null) return
      拖 = null
      bar.removeAttribute('data-dragging')
      // 记的是**布局空间**的宽度（offsetWidth），不是 computed style：宽度要跟 --dock-w 同一套坐标。
      var px = $('rightdock').offsetWidth
      try { localStorage.setItem('daluo.dockW', String(px)) } catch (e) { /* 隐私模式等：记不住就算了 */ }
      applyDockLayout() // 拖完按新宽度重算形态（窗口很窄时可能正好翻到占满）
    }
    bar.onpointerup = 停
    bar.onpointercancel = 停
    // 键盘也能调（可访问性：拖拽不是唯一入口）
    bar.onkeydown = function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      // 当前宽度与步长都在布局空间（offsetWidth 是缩放前的；gBCR 会带缩放）
      var vw = layoutViewport().w
      var cur = clampDockWidth($('rightdock').offsetWidth, vw, railWidthNow())
      var 下一档 = clampDockWidth(cur + (e.key === 'ArrowLeft' ? 32 : -32), vw, railWidthNow())
      applyDockWidth(下一档)
      try { localStorage.setItem('daluo.dockW', String(下一档)) } catch (err) { /* 同上 */ }
    }
  }

  /* 右栏 dock 的开关与三个控制钮（dsh 的 .stripChrome：＋ / 全屏 / 收起）。 */
  $('branchchip').onclick = function () { openDockTab('git', '', '变更') }
  $('tasks').onclick = function (e) { e.stopPropagation(); openTaskMenu() }
  $('files').onclick = function () { setDock($('rightdock').hidden) }
  $('dock-collapse').onclick = function () { setDock(false) }
  $('dock-full').onclick = function () { setDockFull(!dockFull) }
  $('dock-add').onclick = function (e) { e.stopPropagation(); openDockMenu() }
  $('more').onclick = function (e) { e.stopPropagation(); openHeaderMenu() }
  $('accesschip').onclick = function (e) { e.stopPropagation(); toggleAccessMenu() }
  loadEnvProfile() // 启动环境那一档（/settings 的 profile）：会话没改过时芯片显示它
  $('reveal').onclick = function () { openExternal({ target: 'finder' }) }
  $('openwith').onclick = function (e) { e.stopPropagation(); toggleAppMenu() }
  document.addEventListener('click', function (e) {
    var am = $('accessmenu')
    if (!am.hidden && !(e.target instanceof Node && (am.contains(e.target) || $('accesschip').contains(e.target)))) {
      am.hidden = true; accessOpen = false; renderAccess()
    }
    var hm = $('headmenu')
    if (!hm.hidden && !(e.target instanceof Node && (hm.contains(e.target) || $('more').contains(e.target)))) {
      hm.hidden = true; $('more').setAttribute('aria-expanded', 'false')
    }
    var dm = $('dockmenu')
    if (!dm.hidden && !(e.target instanceof Node && (dm.contains(e.target) || $('dock-add').contains(e.target)))) {
      dm.hidden = true; $('dock-add').setAttribute('aria-expanded', 'false')
    }
    var box = $('appmenu')
    if (box.hidden) return
    var t = e.target
    if (t instanceof Node && (box.contains(t) || $('openwith').contains(t))) return
    box.hidden = true; $('openwith').setAttribute('aria-expanded', 'false')
  })
  /**
   * 段头的搜索：**默认收起**（就是一列里那枚图标），点了原地展开成输入框（标签与动作簇收成 0 宽）。
   * 收起条件：按 Esc，或者失焦且没输入（dsh 的 searchSlot 也是「空着就收回去」——常显一整行是另一套形态）。
   */
  function setWsSearchOpen(open) {
    $('sessions-head').className = 'wsSection' + (open ? ' open' : '')
    $('ws-search').setAttribute('aria-expanded', open ? 'true' : 'false')
    $('ws-search').setAttribute('aria-label', open ? '收起搜索' : '搜索会话')
    if (open) $('filter').focus()
  }
  /** 会话搜索的唯一入口（顶部动作行 Ctrl+K 与段头那枚放大镜都走它——同一个动作只有一处状态）。 */
  function openSessionSearch() { setWsSearchOpen(true) }
  $('ws-search').onclick = function () {
    setWsSearchOpen(!$('sessions-head').classList.contains('open'))
  }
  $('filter').onkeydown = function (e) {
    if (e.key !== 'Escape') return
    $('filter').value = ''
    $('filter').dispatchEvent(new Event('input', { bubbles: true }))
    setWsSearchOpen(false)
  }
  $('filter').onblur = function () {
    if (($('filter').value || '') === '') setWsSearchOpen(false)
  }
  $('show-archived').onclick = function () {
    showArchived = !showArchived
    // 图标钮没有文字 ⇒ 状态的文字线索走 aria-label / title（判据钉住这一对），aria-pressed 仍表按压态。
    var 标签 = showArchived ? '隐藏归档' : '显示归档'
    $('show-archived').setAttribute('aria-pressed', showArchived ? 'true' : 'false')
    $('show-archived').setAttribute('aria-label', 标签)
    $('show-archived').title = 标签 + '（归档只是从列表里收起来，文件不动）'
    loadSessions()
  }
  setupDockResize()
  try {
    // 窗口变小/浏览器放大 ⇒ 视口变窄：重算形态（否则整行溢出、对话列被挤到 0——用户实测的截图）。
    // 缩放也一起重算（自动档跟着窗口走，决策 62），且**必须先于** applyDockLayout：
    // 形态是按布局空间的窗口宽判的，缩放换了那个宽度就换了。
    window.addEventListener('resize', function () { applyUiScale(); applyDockLayout() })
  } catch (e) { /* 隐私模式等 */ }
  if (localStorage.getItem('daluo.dock') === '1') setDock(true)
  if (localStorage.getItem('daluo.dockFull') === '1') setDockFull(true)
  applyDockLayout() // 形态（并排/占满）与宽度一起定一次（窗口很窄时首屏就该是占满）
  $('attach').onclick = function () { $('file-input').click() }
  $('file-input').onchange = function (e) {
    var files = Array.from(e.target.files || [])
    files.forEach(uploadFile)
    e.target.value = '' // 同一个文件连传两次也要能触发
  }
  // 拖进来：dragover 必须 preventDefault，否则浏览器会把它当导航（整页替换成那个文件）
  $('prompt').ondragover = function (e) { e.preventDefault(); $('prompt').className = 'drop' }
  $('prompt').ondragleave = function () { $('prompt').className = '' }
  $('prompt').ondrop = function (e) {
    e.preventDefault()
    $('prompt').className = ''
    var files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
    if (files.length === 0) return
    files.forEach(uploadFile)
  }
  $('filter').oninput = function () { loadSessions(); scheduleSearch() }
  $('new-session').onclick = newSession
  /**
   * 顶部动作列的两个新动作（决策 63）——**都是既有能力的第二个入口**，不新开状态：
   * · 搜索会话 = 展开段头那颗搜索并聚焦（顶部那行与段头那枚放大镜是同一个动作、同一处状态）；
   * · 插件 = 打开设置面板并停在插件页（`openSettings` 与底部「设置」走同一条路）。
   */
  $('nav-search').onclick = function () { openSessionSearch() }
  // **必须 stopPropagation**：文档上那条「点外面收起设置面板」的监听会把这个点击当成「外面」，
  // 于是面板刚开就被它关掉（活体验收抓到的：读数「设置面板开着: false」，用户看到的是「点了没反应」）。
  // 底部那颗 `#settings` 早就在做同一件事——这里是同一个坑的第二次。
  $('nav-plugins').onclick = function (e) { e.stopPropagation(); openSettings('plugins') }
  /**
   * 全局快捷键（对齐参考图里提示的 Ctrl+N / Ctrl+K）：只在**没在输入**时抢键——
   * 输入框/文本域/可编辑区里那些键属于输入法与用户，终端那个 `<input>` 也在这道门内（Ctrl+K 要留给 shell）。
   * 另两道：已被 preventDefault 的不抢（别人先认领了）；设置面板开着时不抢（那时是在改设置）。
   */
  document.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return
    var t = e.target
    if (t instanceof Element && t.closest('input, textarea, select, [contenteditable="true"]') !== null) return
    if (!$('settings-panel').hidden) return
    var k = String(e.key || '').toLowerCase()
    if (k === 'n') { e.preventDefault(); newSession() }
    else if (k === 'k') { e.preventDefault(); openSessionSearch() }
  })
  $('collapse').onclick = function () { setCollapsed(document.querySelector('aside').className !== 'collapsed') }
  setCollapsed(localStorage.getItem('daluo.wsCollapsed') === '1')
  $('ask-allow').onclick = function () { answer(true) }
  $('ask-deny').onclick = function () { answer(false) }
  // 提问模式（kind='question'）：提交按钮 + **Enter 提交**；输入为空时按钮禁用（空答案等于没答）
  $('ask-send').onclick = function () { answerText() }
  $('ask-text').oninput = function () { $('ask-send').disabled = ($('ask-text').value || '').trim() === '' }
  $('ask-text').onkeydown = function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); answerText() }
  }
  /**
   * 恢复「刚才在看的会话」：刷新/重开页面回到原来那条。
   * 只在**列表里真的有它**时才订（会话可能已被删除/归档）——找不到就停在空态，不报错也不订一个不存在的。
   */
  /** 记「刚才在看的会话」= 根 + 名（名字跨工作区会重名，必须连根一起记）。 */
  function rememberSession(name, root) {
    try { localStorage.setItem('daluo.session', JSON.stringify({ root: root, name: name })) } catch (e) { /* 隐私模式等：记不住就算了，不影响用 */ }
  }

  /**
   * 恢复「刚才在看的会话」：刷新/重开回到原来那条。
   * 三条约束：①**根要对上**（在 daluo 里刷新不该把 changxi 的同名会话捞出来）；
   * ②**列表里真有它**（会话可能已被删除/归档）；③对不上/找不到就清掉记忆，安静停在空态——
   * 绝不订一个不存在或不属于当前工作区的日志。
   */
  function restoreSession() {
    var want = null
    try { want = JSON.parse(localStorage.getItem('daluo.session') || 'null') } catch (e) { want = null }
    if (want === null || typeof want.name !== 'string') return
    loadSessions().then(function () {
      var 根对上 = want.root === ($('wsgroup').title || '')
      var 在列表里 = [...document.querySelectorAll('.sessrow button.sess')].some(function (b) { return b.title === want.name })
      if (根对上 && 在列表里) subscribe(want.name)
      else { try { localStorage.removeItem('daluo.session') } catch (e) { /* 同上 */ } }
    })
  }

  if ($('stream').querySelector('.msg') === null) showHero('开始一个会话')
  syncPlaceholder() // 初始提示语按"有没有选中的会话"定（restoreSession 之后调用，见上）
  // 首屏三件（决策 63）：①当前项目行那枚文件夹字形（与别的根的行同一个字形）；
  // ②视图页签的选中态与「项目」行显隐；③底部任务段（此前只在会话头那颗钮的菜单里画）。
  $('ws-glyph').appendChild(dockKindGlyph('files', 14))
  applyView()
  loadTasks()
  loadSessions()
  restoreSession()
})()
