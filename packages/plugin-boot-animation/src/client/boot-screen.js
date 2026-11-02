// 大罗启动动画：首屏覆盖层（daluo 适配版）。
//
// MIT License
//
// Copyright (c) 2026 dsh-boot-animation contributors（上游）
// Copyright (c) 2026 大罗（daluo）contributors（本适配）
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//
// 移植自 `dsh-boot-animation@0.2.0` 的 `src/boot-screen.js`（MIT，作者 lxj5820）。
// 保留：覆盖层 DOM 与 CSS、多片随机轮换、片尾交叉溶解、enterMode tail|end|click、
// 声音开关与「先试带声、被拒再静音」、点击直接进入、底部提示、启动失败/长时间不落定的兜底、
// data-state / data-hint 等属性语义。
//
// 改写（dsh → daluo，逐条对应）：
//   1. 配置来源：不再读宿主内联的全局配置，改为同源
//      `GET /plugin-data/boot-animation/boot.json`，形状 `{ clips: [{name, src}], settings }`
//      （daluo 的页面侧接缝只允许同源 URL + 同源脚本，见 `packages/core/src/plugin/page.ts`）；
//   2. 交棒条件：不再等 dsh 内核启动页的就绪回调，改为监听 `document` 上的
//      `'daluo:page-ready'`（daluo 页面首屏渲染完成后派发，同时置 `window.__DALUO_PAGE_READY__ = true`）。
//      另留两道兜底：15s 提示「启动较慢，点击继续」；45s 页面仍不派发事件就自动放行
//      （`click` 模式除外——点击本来就是它的入口）；
//   3. 去掉 dsh 专属的四块：内核启动页进度弧读取（dsh 启动页的 CSS 变量与 DOM 属性）、
//      预览接口（设置卡片上的「预览这一段」）、React 设置卡片（daluo 设置走 pluginUi 行）、
//      moov 优化的 POST 按钮/路由。设置项从 boot.json 的 `settings` 读，样式仍由本文件决定；
//   4. 全局诊断名 `__DALUO_BOOT_ANIM__`、sessionStorage 轮换键 `daluo-boot-animation:recent`。
//
// 它仍是**普通脚本**（不是 module）：宿主把它作为同源脚本标签注入 React 入口 module script 之前，
// 解析阻塞执行。它不碰 React、不碰 daluo 页面内部结构——只读 `document.body` 与自己的 DOM。
/* eslint-disable */
;(function () {
  'use strict'

  /* =============================================================================================
   * 1. 常量与入口
   * =========================================================================================== */

  // 宿主半的清单端点（`src/index.ts` 注册的 `pluginPage.json({ id: 'boot-animation', name: 'boot.json' })`）。
  var BOOT_JSON_URL = '/plugin-data/boot-animation/boot.json'

  // 这个屏幕是装饰品：启动路径上每个「走不下去」的地方都必须有上界（上游 README 的同一张表）。
  var HOLD_MS = 15000 // 页面还没就绪 ⇒ 提示「启动较慢，点击继续」（可点）
  var READY_GIVE_UP_MS = 45000 // 页面根本不派发就绪事件 ⇒ 自动放行（click 模式除外）
  var FETCH_GIVE_UP_MS = 3000 // boot.json 不来 ⇒ 干脆不铺覆盖层（fail-open，不盖住正在启动的页面）

  // 默认值（与宿主 `DEFAULT_SETTINGS` / dsh 版 `DEFAULT_SETTINGS` 同值的客户端兜底）。
  var DEFAULT_FADE_MS = 2000

  // 声音按钮：字形只表达「现在有没有声音」，文字放 title / aria-label。
  var SOUND_TEXT_OFF = '🔇'
  var SOUND_TEXT_ON = '🔊'
  var SOUND_NAME = '影片声音'
  var SOUND_HINT_OFF = '点一下打开声音'
  var SOUND_HINT_ON = '点一下关闭声音'
  var SOUND_HINT_REFUSED = '浏览器拒绝了声音，点一下重试'

  // 一个比淡出还短的片段撑不起片尾溶解（那会从画面还没出现时就开始淡）。
  var TAIL_MIN_CROSSFADE_FACTOR = 2
  // 时长未知的片段（MediaRecorder WebM 的 duration = Infinity）永远不触发 `ended`，这是它的上界。
  var ENDLESS_MS = 20000
  // 被跳过的片段在覆盖层消失后允许继续放映的宽限（声音在这段时间里淡到 0）。
  var AUDIO_GRACE_MS = 1300
  // 已经出画面之后，多久没有媒体时间前进算「卡住」（timeupdate / playing 是心跳）。
  var STALL_LIMIT_MS = 6000
  // 一个片段被给多久去出第一帧；出不来就换下一段。
  var FIRST_FRAME_MS = 6000

  // 运行态（移植时由 dsh 版的 `namespace` 收窄为纯数据；暴露给 console 的是同一个对象）。
  var state = null
  // 覆盖层 DOM 的零件（只在 mount 之后非 null；没有 preview，所以不会重建）。
  var parts = null
  // 本次覆盖层的设置（由 boot.json 的 settings 决定；build() 之前必须就位）。
  var FADE_MS = DEFAULT_FADE_MS
  var ENTER_MODE = 'tail'
  var SOUND_ON = true
  var CLICK_TO_ENTER = false
  var SHOW_HINT = true
  var TAIL_MIN_MS = FADE_MS * TAIL_MIN_CROSSFADE_FACTOR
  var HINT_ENTER, HINT_UNLOCK, HINT_DIRECT, TWO_STEP, HINT_SOUND, HINT_SILENT

  // 片段清单 / 设置 / 挂载与放行状态。
  var boot = null
  var mounted = false
  var abandoned = false
  var bodyReady = false
  var fetchTimer = null
  var holdTimer = null
  var giveUpTimer = null

  // 播放/退场状态（与 dsh 版同名同义；被剥离的只有 preview 与诊断读数）。
  var entered = false
  var clipDone = false
  var stallWatch = null
  var lastProgress = 0
  var nudgeTail = null
  var audioRetry = null
  var progressTimer = null
  var progressValue = 0
  var keydownHandler = null

  function warn(message) {
    try {
      if (globalThis.console && typeof globalThis.console.warn === 'function') {
        globalThis.console.warn('boot-animation: ' + message)
      }
    } catch (error) {
      /* 控制台不可用：诊断是旁路，不影响页面。 */
    }
  }

  /**
   * 拉 boot.json。**失败返回 null 而不是抛**：一个拉不到的清单不是覆盖住页面的理由。
   * 清单在脚本执行时就开始请求——选片、算进入方式都不需要 DOM，而每一毫秒都在决定第一帧多晚到。
   */
  function requestBootJson() {
    try {
      return globalThis.fetch(BOOT_JSON_URL, { cache: 'no-store' }).then(function (response) {
        return response.ok ? response.json() : null
      }, function () {
        return null
      })
    } catch (error) {
      return Promise.resolve(null)
    }
  }

  /**
   * 归一化 settings（客户端兜底）：宿主已经校验过，但页面脚本不能信任一个 URL 的返回值——
   * 非法值一律回落到默认，绝不让一个坏字段把屏幕变成黑块。
   */
  function readSettings(raw) {
    var input = raw !== null && typeof raw === 'object' ? raw : {}
    var fadeMs = typeof input.fadeMs === 'number' && input.fadeMs >= 300 && input.fadeMs <= 5000
      ? Math.round(input.fadeMs)
      : DEFAULT_FADE_MS
    return {
      enabled: input.enabled !== false,
      fadeMs: fadeMs,
      enterMode: input.enterMode === 'end' || input.enterMode === 'click' ? input.enterMode : 'tail',
      // 宽判：老配置没有这些键时落回文档化的默认（同 dsh 版 `!== false` / `=== true` 的口径）。
      sound: input.sound !== false,
      clickToEnter: input.clickToEnter === true,
      showHint: input.showHint !== false,
    }
  }

  /** 归一化 clips：只收 {name, src} 且 src 必须是同源绝对路径（防宿主回归/恶意拼串）。 */
  function readClips(raw) {
    if (!Array.isArray(raw)) return []
    var out = []
    for (var index = 0; index < raw.length; index += 1) {
      var clip = raw[index]
      if (clip === null || typeof clip !== 'object') continue
      if (typeof clip.name !== 'string' || clip.name === '') continue
      if (typeof clip.src !== 'string' || clip.src === '') continue
      if (clip.src.charAt(0) !== '/' || clip.src.charAt(1) === '/') continue
      out.push({ name: clip.name, src: clip.src })
    }
    return out
  }

  /** 把设置落到本次运行的 vars 上（build() 之前必须调用：提示行、声音按钮、loop、默认淡出都由它决定）。 */
  function applySettings(settings) {
    FADE_MS = Math.round(settings.fadeMs)
    TAIL_MIN_MS = FADE_MS * TAIL_MIN_CROSSFADE_FACTOR
    ENTER_MODE = settings.enterMode
    SOUND_ON = settings.sound
    CLICK_TO_ENTER = settings.clickToEnter
    SHOW_HINT = settings.showHint
    computeHints()
  }

  /**
   * 提示语，一个状态一句：静音时第一下点击是「让我听见」，开了声音是「跳过剩下的」，
   * click 模式里点击是唯一的入口。
   */
  function computeHints() {
    HINT_ENTER = ENTER_MODE === 'click' ? '点击进入' : '播完自动进入 · 点一下提前进'
    HINT_UNLOCK = ENTER_MODE === 'click' ? '点一下开声音 · 再点进入' : '点一下开声音 · 播完自动进入'
    HINT_DIRECT = ENTER_MODE === 'click' ? '点击进入' : '点一下直接进入'
    TWO_STEP = SOUND_ON && !CLICK_TO_ENTER
    HINT_SOUND = CLICK_TO_ENTER ? HINT_DIRECT : HINT_ENTER
    HINT_SILENT = TWO_STEP ? HINT_UNLOCK : HINT_SOUND
  }

  /* =============================================================================================
   * 2. 挂载：body 与 boot.json 都到位之后（两者谁先到都行）
   * =========================================================================================== */

  function tryMount() {
    if (mounted || abandoned) return
    if (!bodyReady || !document.body) return
    if (boot === null) return
    var settings
    var clips
    try {
      settings = readSettings(boot.settings)
      clips = readClips(boot.clips)
    } catch (error) {
      abandoned = true
      warn('boot.json 形状不可用，跳过启动动画')
      return
    }
    // 总开关关 = 真的不显示（宿主通常已经不再注入脚本；这一道覆盖「注入之后才关掉」的缓存装配）。
    if (settings.enabled !== true) {
      abandoned = true
      return
    }
    // 宿主判定「没有可播素材」时不会注入；万一清单在这一拍是空的（例如刚把片段全关掉），
    // 也不铺一层空渐变盖住正在启动的页面。
    if (clips.length === 0) {
      abandoned = true
      warn('清单里没有可播放的片段，跳过启动动画')
      return
    }
    mounted = true
    mount(settings, clips)
  }

  function mount(settings, clips) {
    applySettings(settings)
    state = {
      // 暴露给 console 的只读诊断（`__DALUO_BOOT_ANIM__`）。
      el: null,
      pageReadyAt: null,
      audioBlocked: SOUND_ON ? null : 'disabled',
      clipEndedAt: null,
      unknownLength: false,
      lastStall: null,
      tailEntered: false,
      failures: [],
    }
    parts = build()
    state.el = parts.root
    globalThis.__DALUO_BOOT_ANIM__ = state

    if (!parts.css.parentNode) document.head.appendChild(parts.css)
    ;(document.body || document.documentElement).appendChild(parts.root)
    keepAttached(parts.root)
    wireRoot(parts.root)
    // 键盘放行：Esc / 空格 / 回车。和指针同一条 press 语义（先解锁声音还是直接进，
    // 由「当前声音状态 + clickToEnter」决定），不另写一套判断。
    keydownHandler = function (event) {
      if (entered) return
      if (event.key === 'Escape' || event.key === ' ' || event.key === 'Enter') {
        entered = true
        enter()
      }
    }
    globalThis.addEventListener('keydown', keydownHandler)
    // 页面已经把 DOM 重建过（例如脚本是后注入的）：直接按「已就绪」处理。
    if (globalThis.__DALUO_PAGE_READY__ === true) {
      globalThis.setTimeout(onPageReady, 0)
    } else {
      document.addEventListener('daluo:page-ready', onPageReady, { once: true })
    }

    // 兜底 1：页面一直不就绪 ⇒ 琥珀色提示，用户随时点/按 Esc 放行。
    holdTimer = globalThis.setTimeout(function () {
      holdTimer = null
      if (state === null || state.pageReadyAt !== null) return
      if (parts.root.getAttribute('data-state') === 'leaving') return
      attention('启动较慢，点击继续')
    }, HOLD_MS)

    // 兜底 2：页面根本派发不了事件（脚本崩了 / 接缝版本不匹配）⇒ 44 秒后自动放行。
    // click 模式不设这一道：那里「点击」就是唯一入口，自动放行等于把用户的选择权拿走。
    if (ENTER_MODE !== 'click') {
      giveUpTimer = globalThis.setTimeout(function () {
        giveUpTimer = null
        if (state === null || state.pageReadyAt !== null) return
        if (parts.root.getAttribute('data-state') === 'leaving') return
        parts.hint.textContent = '页面就绪事件没有到达 · 已自动进入'
        enter()
      }, READY_GIVE_UP_MS)
    }

    startProgressPacing()
    loadClips(clips)
  }

  /**
   * 页面就绪：唯一一次「界面真的能看了」的信号。
   *
   * 和 dsh 版的内核交棒同一件事，只是信号源从内核启动页换成了 daluo 页面自己派发的
   * CustomEvent；`__DALUO_PAGE_READY__` 是给「脚本比事件晚到」那一种时序的补丁。
   */
  function onPageReady() {
    if (state === null || state.pageReadyAt !== null) return
    state.pageReadyAt = Date.now()
    if (holdTimer !== null) {
      globalThis.clearTimeout(holdTimer)
      holdTimer = null
    }
    if (giveUpTimer !== null) {
      globalThis.clearTimeout(giveUpTimer)
      giveUpTimer = null
    }
    stopProgressPacing(100)
    setState('ready')
    parts.hint.textContent = state.audioBlocked === null ? HINT_SOUND : HINT_SILENT
    // 片段可能已经在最后 FADE_MS 窗口里了：立刻推一把，别等下一帧。
    if (typeof nudgeTail === 'function') nudgeTail()
    maybeEnter()
  }

  /* =============================================================================================
   * 3. 覆盖层 DOM 与 CSS（与 dsh 版逐条对应；dsh 专属的 caption 探针已去掉）
   * =========================================================================================== */

  var nextFrame = typeof globalThis.requestAnimationFrame === 'function'
    ? function (fn) { globalThis.requestAnimationFrame(fn) }
    : function (fn) { globalThis.setTimeout(fn, 50) }

  function shuffled(values) {
    var out = values.slice()
    for (var i = out.length - 1; i > 0; i -= 1) {
      var j = Math.floor(Math.random() * (i + 1))
      var swap = out[i]
      out[i] = out[j]
      out[j] = swap
    }
    return out
  }

  /** 多片随机：优先挑最近没播过的（sessionStorage 轮换），不可用时退化为纯随机。 */
  function pickClip(clips) {
    var recentKey = 'daluo-boot-animation:recent'
    var recent = []
    try {
      recent = JSON.parse(sessionStorage.getItem(recentKey) || '[]')
      if (!Array.isArray(recent)) recent = []
    } catch (error) {
      recent = []
    }
    var fresh = clips.filter(function (clip) { return recent.indexOf(clip.name) < 0 })
    var pool = fresh.length > 0 ? fresh : clips
    var chosen = pool[Math.floor(Math.random() * pool.length)]
    recent.push(chosen.name)
    while (recent.length > Math.max(clips.length - 1, 1)) recent.shift()
    try {
      sessionStorage.setItem(recentKey, JSON.stringify(recent))
    } catch (error) {
      /* 隐私模式：轮换退化为纯随机 */
    }
    return chosen
  }

  function style() {
    return [
      '.dlba{position:fixed;inset:0;z-index:2147483647;overflow:hidden;',
      'background:radial-gradient(circle at 50% 42%,#0b1b2e 0%,#050b14 62%,#000 100%);',
      'font-family:system-ui,-apple-system,Segoe UI,Microsoft YaHei,sans-serif;',
      'color:#dbeaf7;cursor:pointer;-webkit-user-select:none;user-select:none;',
      // 整块一起淡：退场时不能有任何东西继续盖住下面的应用。
      'transition:opacity ' + (FADE_MS / 1000) + 's ease;opacity:1}',
      '.dlba[data-state=leaving]{opacity:0;pointer-events:none}',
      '.dlba-video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;',
      'opacity:0;transition:opacity 1.1s ease;',
      '-webkit-mask-image:radial-gradient(ellipse 88% 82% at 50% 50%,#000 62%,transparent 100%);',
      'mask-image:radial-gradient(ellipse 88% 82% at 50% 50%,#000 62%,transparent 100%)}',
      '.dlba-video[data-shown="1"]{opacity:1}',
      '.dlba-veil{position:absolute;inset:0;pointer-events:none;',
      'background:radial-gradient(ellipse 86% 78% at 50% 50%,transparent 44%,rgba(4,10,18,.45) 78%,rgba(2,6,12,.7) 100%)}',
      '.dlba-ui{position:absolute;left:0;right:0;bottom:0;padding:26px 30px 24px;',
      'display:flex;flex-direction:column;gap:9px;align-items:center;',
      'text-shadow:0 1px 10px rgba(0,0,0,.6)}',
      '.dlba-title{font-size:12px;letter-spacing:.34em;font-weight:600;color:#9fc4e6;',
      'text-transform:uppercase;opacity:.92}',
      '.dlba-bar{position:relative;width:min(340px,54vw);height:2px;border-radius:2px;',
      'background:rgba(159,196,230,.22);overflow:hidden}',
      '.dlba-fill{position:absolute;inset:0 auto 0 0;width:0%;border-radius:2px;',
      'background:linear-gradient(90deg,#4f9dd9,#8fd8ff);',
      'box-shadow:0 0 12px rgba(143,216,255,.75);transition:width .45s ease}',
      '.dlba-hint{font-size:12px;color:#8fb3d4;letter-spacing:.12em;opacity:0;',
      'transition:opacity .5s ease}',
      // 关掉提示只隐藏这一行；标题与进度条不算「说明文字」。
      // 属性值必须带引号：`[data-hint=0]` 不是合法选择器（数字开头不是标识符），
      // Chrome 会整条规则静默丢弃——这是上游真踩过的坑，一并保留修正。
      '.dlba[data-hint="0"] .dlba-hint{display:none}',
      '.dlba[data-state=ready] .dlba-hint{opacity:.95}',
      '.dlba[data-attention="1"] .dlba-hint{opacity:1;color:#ffd79a;letter-spacing:.04em}',
      '.dlba[data-attention="1"] .dlba-fill{background:linear-gradient(90deg,#d99a4f,#ffd79a)}',
      '.dlba-sound{position:absolute;right:22px;bottom:22px;z-index:2;cursor:pointer;',
      'width:38px;height:38px;display:flex;align-items:center;justify-content:center;',
      'font-size:16px;line-height:1;padding:0;border-radius:999px;',
      'color:#cfe4f6;background:rgba(12,26,42,.62);border:1px solid rgba(159,196,230,.38);',
      'backdrop-filter:blur(4px);transition:opacity .4s ease,background .2s ease}',
      '.dlba-sound:hover{background:rgba(20,44,70,.78)}',
      '.dlba[data-state=leaving] .dlba-sound{opacity:0;pointer-events:none}',
    ].join('')
  }

  function build() {
    var css = document.createElement('style')
    css.setAttribute('data-daluo-boot-anim', '')
    css.textContent = style()
    var root = document.createElement('div')
    root.className = 'dlba'
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', '大罗启动动画')
    root.setAttribute('data-state', 'idle')
    root.setAttribute('data-hint', SHOW_HINT ? '1' : '0')
    var video = document.createElement('video')
    video.className = 'dlba-video'
    video.muted = true
    // 只有 click 模式循环：另外两种模式靠片段自己的结束驱动交接，而 loop 的元素永远不触发 `ended`。
    video.loop = ENTER_MODE === 'click'
    video.playsInline = true
    video.setAttribute('playsinline', '')
    video.preload = 'auto'
    var veil = document.createElement('div')
    veil.className = 'dlba-veil'
    var ui = document.createElement('div')
    ui.className = 'dlba-ui'
    var title = document.createElement('div')
    title.className = 'dlba-title'
    title.textContent = '大罗 DALUO'
    var bar = document.createElement('div')
    bar.className = 'dlba-bar'
    var fill = document.createElement('div')
    fill.className = 'dlba-fill'
    bar.appendChild(fill)
    var hint = document.createElement('div')
    hint.className = 'dlba-hint'
    hint.textContent = ''
    // 声音按钮与「进入」手势分开：Chromium 只给用户手势出声，而进入会关掉屏幕——
    // 绑在一起就变成「刚出声就进界面」。这个按钮是「屏幕留着、声音打开」的那一下。
    // 声音选项关闭时**根本不建**按钮：一个只可能失败的控制比没有控制更糟。
    var sound = null
    if (SOUND_ON) {
      sound = document.createElement('button')
      sound.className = 'dlba-sound'
      sound.type = 'button'
      sound.textContent = SOUND_TEXT_OFF
      sound.title = SOUND_HINT_OFF
      sound.setAttribute('aria-label', SOUND_NAME)
      sound.addEventListener('pointerdown', function (event) { event.stopPropagation() }, true)
      sound.addEventListener('click', function (event) {
        event.preventDefault()
        event.stopPropagation()
        toggleSound()
      })
    }
    ui.appendChild(title)
    ui.appendChild(bar)
    ui.appendChild(hint)
    root.appendChild(video)
    root.appendChild(veil)
    if (sound) root.appendChild(sound)
    root.appendChild(ui)
    // video 是「当前正在播的那个元素」的活视图：失败后会被换成新元素，
    // 退场时不能拿着旧节点去 pause。
    return {
      css: css,
      root: root,
      fill: fill,
      hint: hint,
      ui: ui,
      veil: veil,
      sound: sound,
      video: function () { return video },
      replaceVideo: function (next) { video = next },
    }
  }

  function setState(value) {
    parts.root.setAttribute('data-state', value)
  }

  function attention(message) {
    parts.root.setAttribute('data-attention', '1')
    setState('ready')
    parts.hint.textContent = message
  }

  /**
   * 声音按钮永远从**音频状态**画（`audioBlocked` + 元素自己的 `muted`），
   * 不从「上一次点击」画——否则会出现「画面在响、按钮却是静音图标」。
   */
  function renderSound(hint) {
    if (!parts.sound) return
    var audible = !parts.video().muted && state.audioBlocked === null
    parts.sound.textContent = audible ? SOUND_TEXT_ON : SOUND_TEXT_OFF
    parts.sound.title = hint || (audible ? SOUND_HINT_ON : SOUND_HINT_OFF)
    parts.sound.setAttribute('aria-pressed', audible ? 'true' : 'false')
  }

  function setAudioBlocked(reason, hint) {
    state.audioBlocked = reason
    renderSound(hint)
  }

  /* =============================================================================================
   * 4. 进度条：daluo 页面没有内核启动进度可读
   * =========================================================================================== */

  /**
   * dsh 版从内核启动页的 CSS 变量读真实进度；daluo 页面没有这个面
   * （也不该为了一个装饰品去读别人的内部 DOM）。这里改成**视觉 pacing**：等待期间
   * 让进度条缓动逼近 90%，页面就绪时补到 100%——它只表示「还在启动」，不假装知道进度。
   */
  function startProgressPacing() {
    progressValue = 0
    parts.fill.style.width = '0%'
    progressTimer = globalThis.setInterval(function () {
      if (state === null || state.pageReadyAt !== null) return
      progressValue += (90 - progressValue) * 0.08
      parts.fill.style.width = progressValue.toFixed(1) + '%'
    }, 200)
  }

  function stopProgressPacing(finalWidth) {
    if (progressTimer !== null) {
      globalThis.clearInterval(progressTimer)
      progressTimer = null
    }
    if (typeof finalWidth === 'number') parts.fill.style.width = finalWidth + '%'
  }

  /* =============================================================================================
   * 5. 声音策略：先试带声，被拒再静音；一次点击解锁，另一次点击进入
   * =========================================================================================== */

  function fadeOutClipAudio(video, span) {
    var from = video.volume
    if (video.muted || !(from > 0)) return
    var startedAt = Date.now()
    var done = false
    var silence = function () {
      if (done) return
      done = true
      video.volume = 0
    }
    var step = function () {
      if (done) return
      var progress = (Date.now() - startedAt) / span
      if (progress >= 1) {
        silence()
        return
      }
      video.volume = from * (1 - progress)
      nextFrame(step)
    }
    step()
    globalThis.setTimeout(silence, span)
  }

  /* =============================================================================================
   * 6. 交棒：片段放完 AND 页面就绪，后到的那个负责放开
   * =========================================================================================== */

  function maybeEnter() {
    // click 模式：片段是整场秀，什么时候结束用户说了算。
    if (ENTER_MODE === 'click') return
    if (!clipDone || state === null) return
    if (state.pageReadyAt === null) {
      // 故意的：启动慢不是错误，别用琥珀色警报吓人；琥珀留给真正的卡住。
      parts.hint.textContent = '启动较慢，就绪后自动进入'
      return
    }
    enter()
  }

  /**
   * 解开声音：这次点击就是音频策略要的用户手势，所以它能成功，而 `startClip` 里的
   *「静音起播再取消静音」不行。
   */
  function toggleSound() {
    if (!SOUND_ON) return
    var video = parts.video()
    if (!video.muted) {
      video.muted = true
      setAudioBlocked('muted-by-user')
      return
    }
    video.muted = false
    setAudioBlocked(null)
    var played = video.play()
    if (played && typeof played.catch === 'function') {
      played.catch(function (reason) {
        video.muted = true
        setAudioBlocked(reason && reason.name ? reason.name : 'refused', SOUND_HINT_REFUSED)
        var retryMuted = video.play()
        if (retryMuted && typeof retryMuted.catch === 'function') retryMuted.catch(function () {})
      })
    }
  }

  /**
   * 等到「真的有一帧能看」再显形——`play()` resolve 只说明元素离开了 paused 状态。
   * 不用 `requestVideoFrameCallback` 单独等合成帧：元素初始是透明的，而显形正是它要等的
   * 那个样式变更，会互相卡死。这里取「已解码第一帧」的最早信号。
   */
  function whenFramePresents(video, done) {
    var fired = false
    var once = function () {
      if (fired) return
      fired = true
      done()
    }
    if (video.readyState >= 2) {
      once()
      return
    }
    video.addEventListener('loadeddata', once, { once: true })
    video.addEventListener('canplay', once, { once: true })
    if (typeof video.requestVideoFrameCallback === 'function') {
      video.requestVideoFrameCallback(once)
    }
    video.addEventListener('timeupdate', function () {
      if (video.currentTime > 0) once()
    })
  }

  /**
   * 溶解退场并交棒。
   *
   * @param fadeMs 退场时长；片尾溶解传**片段剩余时间**，让淡出正好落在最后一帧。
   * @param tail true = 片段还在放、且会在这次溶解里自己结束。此时片段**留在覆盖层里**
   *   一起淡（摘到 body 上会变成一块不透明的视频压住应用，交叉溶解就没了）。
   */
  function enter(fadeMs, tail) {
    if (parts.root.getAttribute('data-state') === 'leaving') return
    entered = true
    stopStallWatch()
    stopProgressPacing()

    var span = typeof fadeMs === 'number' && fadeMs > 0
      ? Math.max(Math.min(fadeMs, FADE_MS), 120)
      : FADE_MS

    var video = parts.video()
    // 已经放完的片段不能在退场时被重放：声音重试里的 play() 会把它拉回 0 秒。
    var finished = video.ended === true
    var live = !finished && !video.paused && tail !== true
    // 跳过时顺手把声音带上：这不是 click 模式——那里点击只负责「进」。
    if (!CLICK_TO_ENTER && !finished && tail !== true && typeof audioRetry === 'function') audioRetry()

    // 还在放、且是被「跳过」的片段：先摘出覆盖层再淡，否则移除覆盖层会把淡出当场砍断。
    var standalone = false
    if (live && video.parentNode && video.parentNode.parentNode === document.body) {
      var box = video.getBoundingClientRect()
      video.style.position = 'fixed'
      video.style.left = box.left + 'px'
      video.style.top = box.top + 'px'
      video.style.width = box.width + 'px'
      video.style.height = box.height + 'px'
      video.style.transition = 'opacity ' + (span / 2 / 1000) + 's ease'
      video.style.pointerEvents = 'none'
      document.body.appendChild(video)
      standalone = true
    }

    // 声音跟着画面走：斜坡 = 退场时长（摘出去的片段再加它一直享有的 AUDIO_GRACE_MS）。
    if (!finished) fadeOutClipAudio(video, standalone ? span + AUDIO_GRACE_MS : span)

    // 整块一起淡：背景、片段、控件。时长写内联样式——片尾溶解知道自己的精确剩余时间。
    parts.root.style.transitionDuration = (span / 1000) + 's'
    setState('leaving')
    globalThis.setTimeout(function () {
      if (parts.root.parentNode) parts.root.parentNode.removeChild(parts.root)
      if (keydownHandler !== null) {
        globalThis.removeEventListener('keydown', keydownHandler)
        keydownHandler = null
      }
    }, span + 100)

    if (standalone) {
      globalThis.setTimeout(function () { video.style.opacity = '0' }, span / 2)
      globalThis.setTimeout(function () {
        try {
          video.pause()
        } catch (error) {
          /* 已经停了 */
        }
        if (video.parentNode) video.parentNode.removeChild(video)
      }, span + AUDIO_GRACE_MS)
    } else {
      globalThis.setTimeout(function () {
        try {
          video.pause()
        } catch (error) {
          /* 没播过的元素不需要 pause */
        }
      }, span + 150)
    }
  }

  /* =============================================================================================
   * 7. 一次按下，两种含义（由音频策略决定，不由计数器决定）
   * =========================================================================================== */

  function press() {
    if (entered) return
    // 已经放完的片段不是「解锁声音」的目标：重试里的 play() 会重放它。
    var finished = parts.video().ended === true
    if (!CLICK_TO_ENTER && !finished && state.audioBlocked !== null && typeof audioRetry === 'function') {
      // 乐观写入：这次点击就是用户手势，随后重试自己的失败会把原因再写回来。
      setAudioBlocked(null)
      audioRetry()
      if (parts.root.getAttribute('data-state') !== 'leaving') {
        parts.hint.textContent = HINT_SOUND
      }
      return
    }
    enter()
  }

  /** 指针事件是否落在声音控件上（覆盖层在捕获阶段监听 pointerdown，比按钮自己的 handler 早）。 */
  function onSoundControl(event) {
    var node = event && event.target
    return !!(node && node.closest && node.closest('.dlba-sound'))
  }

  function wireRoot(root) {
    root.addEventListener('pointerdown', function (event) {
      if (onSoundControl(event)) return
      press()
    }, true)
  }

  /* =============================================================================================
   * 8. 片段播放：随机 → 失败换下一段 → 尾部溶解 → 各种上界
   * =========================================================================================== */

  function stopStallWatch() {
    if (stallWatch === null) return
    globalThis.clearInterval(stallWatch)
    stallWatch = null
  }

  /** 片段放完 / 页面就绪之后，才允许自动进入；由 tryNext 的 `ended` 与 onPageReady 各自调用。 */
  function loadClips(clips) {
    var preferred = pickClip(clips)
    var order = [preferred].concat(shuffled(clips).filter(function (clip) {
      return clip.name !== preferred.name
    }))

    var settled = false
    var attempt = 0
    var failures = []

    // 声音选项关掉时从第一帧就是静音：不试带声、不武装重试。
    setAudioBlocked(SOUND_ON ? null : 'disabled')

    var noteFailure = function (clip, reason) {
      failures.push(clip.name + '(' + reason + ')')
      state.failures = failures.join(' ')
    }

    /**
     * 开始一段片段：先试带声，被拒/超时再静音。
     * 带声的 play() 在一些机器上会真的成功（媒体参与度），所以不能一开始就静音。
     */
    function startClip(video, onPlaying, onBlocked) {
      var decided = false
      var settle = function (fn) { return function () { if (decided) return; decided = true; fn() } }
      var playing = settle(onPlaying)
      var blocked = settle(onBlocked)
      var attemptPlay = function (muted, onRefused) {
        video.muted = muted
        var played
        try {
          played = video.play()
        } catch (error) {
          onRefused()
          return
        }
        var started = function () {
          if (muted) renderSound()
          else setAudioBlocked(null)
          playing()
        }
        if (played && typeof played.then === 'function') {
          played.then(started, onRefused)
          return
        }
        started()
      }
      var preempted = false
      var fallback = function () {
        preempted = true
        setAudioBlocked('refused')
        audioRetry = function () {
          attemptPlay(false, function () {
            video.muted = true
            setAudioBlocked('refused', SOUND_HINT_REFUSED)
          })
        }
        attemptPlay(true, blocked)
      }
      // 彻底静音：跳过带声尝试与重试；静音自动播放是策略永远允许的那一种。
      if (!SOUND_ON) {
        setAudioBlocked('disabled')
        audioRetry = null
        attemptPlay(true, blocked)
        return
      }
      // 带声尝试可能既不 resolve 也不 reject：给 1200ms 窗口兜住它，超时落静音。
      var soundWindow = globalThis.setTimeout(fallback, 1200)
      var settleWindow = function () { globalThis.clearTimeout(soundWindow) }
      var unmutedPlaying = function () {
        settleWindow()
        // 迟到的 resolve 不能覆盖已静音的现状（那会把「两步点击」变成「一步退出」）。
        if (preempted || video.muted) return
        setAudioBlocked(null)
        playing()
      }
      var unmutedRefused = function () {
        settleWindow()
        if (preempted) return
        fallback()
      }
      video.muted = false
      var played
      try {
        played = video.play()
      } catch (error) {
        played = undefined
      }
      if (played && typeof played.then === 'function') played.then(unmutedPlaying, unmutedRefused)
      else if (played === undefined) unmutedRefused()
      else unmutedPlaying()
    }

    /**
     * 出画面之后的上界：`timeupdate` / `playing` 是心跳，媒体时间停走 = 字节没到，
     * 不是页面空闲。卡住就交棒（而不是换下一段：只剩装饰的画面不如图已就绪的界面）。
     */
    var armStallWatch = function (video, clip) {
      stopStallWatch()
      if (ENTER_MODE === 'click') return
      lastProgress = Date.now()
      stallWatch = globalThis.setInterval(function () {
        if (clipDone || video.ended) { stopStallWatch(); return }
        if (Date.now() - lastProgress < STALL_LIMIT_MS) return
        stopStallWatch()
        noteFailure(clip, 'stalled')
        enter()
      }, 1000)
    }

    var tryNext = function () {
      if (settled || attempt >= order.length) {
        // 全部候选都失败：渐变底与提示还在，屏幕仍然可用；交接照样放开。
        if (!settled && parts.root.getAttribute('data-state') !== 'leaving') {
          parts.hint.textContent = failures.length === 0
            ? '片段无法播放 · 就绪后自动进入'
            : '片段无法播放 ' + failures.join(' ') + ' · 就绪后自动进入'
        }
        clipDone = true
        maybeEnter()
        return
      }
      var clip = order[attempt]
      attempt += 1

      // 每次尝试一个新元素：出错状态不会因为换 src 而清掉。
      var video = document.createElement('video')
      var current = parts.video()
      video.className = current.className
      video.loop = ENTER_MODE === 'click'
      video.playsInline = true
      video.setAttribute('playsinline', '')
      video.preload = 'auto'
      if (current.parentNode) current.parentNode.replaceChild(video, current)
      parts.replaceVideo(video)

      var advance = globalThis.setTimeout(function () {
        noteFailure(clip, 'no-frame')
        tryNext()
      }, FIRST_FRAME_MS)
      var endless = null
      var reveal = function () {
        if (settled) return
        settled = true
        globalThis.clearTimeout(advance)
        armStallWatch(video, clip)
        // 行内样式显形：不参与 CSS 优先级比赛，最稳（上游同样如此）。
        video.style.opacity = '1'
        video.setAttribute('data-shown', '1')
        if (!clipDone) {
          parts.hint.textContent = state.audioBlocked === null ? HINT_SOUND : HINT_SILENT
        }
      }
      // 第一帧的看门狗在 reveal 之前一直武装：能开始播但不出画面必须被换掉。
      whenFramePresents(video, reveal)
      video.addEventListener('error', function () {
        globalThis.clearTimeout(advance)
        globalThis.clearTimeout(endless)
        stopStallWatch()
        var code = video.error ? video.error.code : 0
        noteFailure(clip, 'err' + String(code))
        tryNext()
      }, { once: true })

      // 片段自己的结束是交接信号，与时长无关。
      video.addEventListener('ended', function () {
        globalThis.clearTimeout(endless)
        stopStallWatch()
        state.clipEndedAt = Date.now()
        clipDone = true
        maybeEnter()
      }, { once: true })

      // 时长未知（MediaRecorder WebM）的元素可能永远不报 `ended`：只有这一种情况才武装兜底。
      video.addEventListener('loadedmetadata', function () {
        if (Number.isFinite(video.duration)) return
        state.unknownLength = true
        endless = globalThis.setTimeout(function () {
          clipDone = true
          maybeEnter()
        }, ENDLESS_MS)
      }, { once: true })

      // 心跳：只由真正的时间前进/播放事件刷新；`stalled`/`waiting` 不算（那是时钟停了）。
      video.addEventListener('timeupdate', function () {
        lastProgress = Date.now()
      })
      video.addEventListener('playing', function () {
        lastProgress = Date.now()
      })
      video.addEventListener('stalled', function () {
        state.lastStall = Date.now()
      })
      video.addEventListener('waiting', function () {
        state.lastStall = Date.now()
      })

      video.src = clip.src

      startClip(video, function () {
        // 播放开始了——但**不**在这里 reveal：离开 paused 不等于有帧可显。
      }, function () {
        // 带声与静音都没起来：换下一段。
        globalThis.clearTimeout(advance)
        globalThis.clearTimeout(endless)
        tryNext()
      })

      // 片尾交叉溶解：从离结束还有 FADE_MS 的那一刻开始淡，画面与界面同时到达。
      var tailEntered = false
      state.tailEntered = false
      var tailCheck = function () {
        if (tailEntered || !settled) return
        if (parts.video() !== video) return
        if (parts.root.getAttribute('data-state') === 'leaving') { tailEntered = true; return }
        if (!Number.isFinite(video.duration)) return
        if (video.duration * 1000 < TAIL_MIN_MS) return
        if (video.ended || video.paused) return
        // 溶解就是界面显形的过程，所以只在界面真能显示时才启动。
        if (state === null || state.pageReadyAt === null) return
        var remaining = (video.duration - video.currentTime) * 1000
        if (remaining > FADE_MS || remaining <= 0) return
        tailEntered = true
        state.tailEntered = true
        enter(remaining, true)
      }
      var tailFrame = function () {
        tailCheck()
        if (!tailEntered && parts.video() === video) nextFrame(tailFrame)
      }
      // 只有 tail 模式对着片段自己的时钟溶解；另外两种没有可瞄准的目标。
      if (ENTER_MODE === 'tail') {
        nudgeTail = tailCheck
        nextFrame(tailFrame)
        video.addEventListener('timeupdate', tailCheck)
      }
    }

    tryNext()
  }

  /* =============================================================================================
   * 9. 挂载时机与「别被页面清掉」
   * =========================================================================================== */

  function keepAttached(root) {
    if (typeof MutationObserver !== 'function' || !document.body) return
    var guard = new MutationObserver(function () {
      if (parts === null || parts.root !== root || root.getAttribute('data-state') === 'leaving') {
        guard.disconnect()
        return
      }
      if (!root.isConnected && document.body) document.body.appendChild(root)
    })
    guard.observe(document.body, { childList: true })
  }

  /**
   * 等 `document.body` 出现。
   *
   * 本脚本是解析阻塞的 head 脚本：它执行时 body 还没有。等到 body 一出现就挂载，
   * 比 DOMContentLoaded 早得多——后者要等 `/ui.js` 执行完，那时 daluo 页面已经开始画了。
   */
  function whenBody(fn) {
    if (document.body) {
      bodyReady = true
      fn()
      return
    }
    var observer = typeof MutationObserver === 'function' ? new MutationObserver(function () {
      if (!document.body) return
      bodyReady = true
      observer.disconnect()
      fn()
    }) : null
    if (observer) observer.observe(document.documentElement, { childList: true })
    document.addEventListener('DOMContentLoaded', function () {
      if (!document.body) return
      bodyReady = true
      if (observer) observer.disconnect()
      fn()
    }, { once: true })
  }

  /* =============================================================================================
   * 10. 启动：清单与 body 都到位才挂载；清单 3 秒不来就干脆不做（fail-open）
   * =========================================================================================== */

  var payloadPromise = requestBootJson()
  fetchTimer = globalThis.setTimeout(function () {
    fetchTimer = null
    if (mounted) return
    abandoned = true
    warn('boot.json 在 ' + FETCH_GIVE_UP_MS + 'ms 内没有回应，跳过启动动画')
  }, FETCH_GIVE_UP_MS)

  payloadPromise.then(function (payload) {
    if (fetchTimer !== null) {
      globalThis.clearTimeout(fetchTimer)
      fetchTimer = null
    }
    if (abandoned) return
    if (payload === null || typeof payload !== 'object') {
      abandoned = true
      warn('boot.json 不可用，跳过启动动画')
      return
    }
    boot = payload
    tryMount()
  }, function () {
    if (fetchTimer !== null) {
      globalThis.clearTimeout(fetchTimer)
      fetchTimer = null
    }
    abandoned = true
    warn('boot.json 拉取失败，跳过启动动画')
  })

  // body 一到就试挂（清单可能先到，也可能后到；tryMount 自己判两者）。
  whenBody(function () {
    tryMount()
  })
})()
