# 0006 右栏「收起」后其实没藏（中列被压窄 352px，与 dsh 首屏差一块）

## Executive summary

用户要求「把 daluo Web 前端视觉样式 1:1 对齐 dsh Web GUI」。第一批（token 层）交付后，
我用真浏览器量外壳：daluo 首屏中列只有 **968px**、输入卡 **712px**，而 dsh 同视口（1600×1000）是
**1320px / 877px**。原因是右栏 dock 的 `hidden` 属性**不起作用**：`DockView` 渲染 `hidden={!open}`，
store 的缺省也是「关」（localStorage 空 ⇒ `readDockOpen` 返回 false），可页面里的
`[hidden]{display:none!important}` 守卫**在源码里、却不在级联里**——token 移植那笔
（`0df61c38`）把生成器的 stderr 摘要行一起拼进了 `page.css`，CSS 解析器把「摘要行 + 紧随其后的
守卫」当成一条无效规则整条丢弃。于是「关着」的右栏照样占 352px，还插着标签条与三个 chrome 钮。
**用户看到的那块右侧栏从来不是「开着」，是「关不掉」。** 第二批（`cc741cab`）先给
`aside.rightdock[hidden]` 补了一条显出规则，症状消失但**归因错了**（写成「作者样式特异性盖 UA」）；
第三批才查出上面这条真因，并把守卫恢复成唯一权威。

## Impact

- 影响面：**所有用户、每一次首屏**（缺省状态即中招）。不是偶发：dock 状态机本身正确
  （`toggleDock` → `hidden` 属性正确翻转、localStorage 正确写入），只是表现层没接上。
- 视觉后果：中列宽度 968 vs 1320、输入卡 712 vs 877、空态 hero 整体左移；与 dsh「右栏按需出现」
  相比，daluo 像是常驻一个空右栏。
- 功能后果：**收起按钮点了没反应**（状态变了、界面不变），等于右栏关不掉。
- 既有验收没抓到：`verify:web` 的 dock 判据只读 `aside.hidden`（状态）与标签/菜单是否存在（DOM），
  **没有一条读「最终计算宽度」**——正是 `spec/web-frontend.md` §8 那条教训的同类：
  「组件挂上了」不等于「用户看得见/看不见」。

## Timeline

- 2026-11-03 上午：token 层批次收尾（`verify:web` 29/29、`npm run check` 6578 用例绿）并提交。 [证据: commit 0df61c38]
- 2026-11-03 10:0x：`.scratch/dsh-web-style/spec.mjs` 在真浏览器 1600×1000 量 daluo 空态外壳：`aside#rightdock` 矩形 (1248,0,352×1000)、`#conv` (280,0,968×1000)，而 dsh 同视口 `centerCol` 为 1320（目标值已固化进 fixture）。 [证据: file packages/server/test/fixtures/dsh-web-0.2.1-rc.5.shell.json:47]
- 同刻：读 dock store 的缺省初始化——localStorage 空时 `open=false`（即「关」是缺省态）。 [证据: file packages/web/src/dock/ui.ts:45]
- 同刻：`DockView` 用 HTML 原生 `hidden={!open}` 表达关，DOM 语义本身正确。 [证据: file packages/web/src/dock/DockView.tsx:148]
- 同刻：`page.css` 里 `aside.rightdock{display:flex}`（作者规则）在守卫**已死**的情况下让「关」在视觉上无效（当时误以为这是级联特异性问题，见下方更正）。 [证据: file packages/web/src/styles/page.css:1649]
- 修复：补 `aside.rightdock[hidden]{display:none}`；重测 `#conv` 1320、`#composer` 877×114，与 dsh 同值。 [证据: file packages/web/src/styles/page.css:1654]
- 补判据：新增外壳度量 fixture + `verify:web` 第 30 条；违规样本（改回 `display:flex`）→ 判据红 `centerCol.width dsh=1320 daluo=968; composerCard.width dsh=877 daluo=712`、exit 1；还原后 30/30 绿、exit 0。 [证据: file scripts/web-acceptance.mjs:381]
- 第二批收尾复查样式表：在 token 区末尾读到两行非 CSS 文本 `生成完成：static 77 / …`——它们让紧随其后的 `[hidden]{display:none!important}` 被 CSS 解析器并成一条无效规则、整条丢弃。**这才是本事故的真因**；第二批的「特异性」归因是误判（当时没问「守卫为什么没生效」）。 [证据: file packages/web/src/styles/page.css:779]
- 同刻确认污染来源：生成器 `--css` 只把 CSS 写 stdout、摘要走 stderr，是我拼接时用了 `> 文件 2>&1` 把两行摘要混进了样式表（token 批引入）。生成器补了警示注释。 [证据: file .scratch/dsh-web-style/port-tokens-app.mjs:267]
- 修复：删掉两行污染 + 恢复守卫为唯一权威（撤回第二批那条 `aside.rightdock[hidden]` 补丁，避免「双写漂移」）；新增单元闸「注释外必须全 ASCII」+ 验收里对 hidden 元素**最终计算样式**的断言。红样：塞回摘要行 ⇒ 单测 `1 failed`；验收 ⇒ `#rightdock 关着却仍显示; #accesschip 空档却仍显示`、exit 1。 [证据: file packages/server/test/theme-tokens.test.ts:418]

## Root cause

真正的原因只有一条，但被两层表象盖住了：

1. **守卫被无效 CSS 行「吃掉」**：`page.css` 里那条 `[hidden]{display:none!important}` 是页面里所有
   「收起/不显示」的唯一权威。token 移植（`0df61c38`）时我把生成器 `--css` 的输出整段拼回样式表，
   而拼接命令用了 `> 文件 2>&1`，于是生成器写到 stderr 的两行摘要（`生成完成：static 77 / …`）
   也进了 CSS。CSS 解析器遇到这两行时，会一直找到下一个 `{` 并把中间内容当成一条**无效选择器**，
   连同 `{display:none!important}` 一起丢弃 ⇒ 守卫文本还在、级联里已不存在。
2. **表象**：守卫死后，任何带 `display` 的作者规则都能让「hidden 的元素」继续显示。`aside.rightdock`
   的 `display:flex` 让右栏永远占位（352px）；`.accesschip` 的 `display:inline-flex` 让空档状态下
   那枚「隐藏的」按钮漏成一个 20px 空胶囊。
3. **误判的代价**：第二批只看现象，把原因写成「作者样式特异性盖过 UA 的 `[hidden]`」——若真是那样，
   源码里那条 `!important` 守卫本就该拦住，根本不该出问题。**没有追问「守卫为什么没生效」，
   于是修了一个症状、留下了同一根因的其它受害者（空芯片、以及未来任何 hidden 开关）。**

## Guardrails added

- 删掉 `page.css` 里的两行生成器摘要，恢复 `[hidden]{display:none!important}` 为**唯一**权威；
  同时撤回第二批那条 `aside.rightdock[hidden]{display:none}` 补丁（守卫活着时它是冗余，留着会
  让后来人以为「hidden 需要逐处补规则」）。
- 生成器 `.scratch/dsh-web-style/port-tokens-app.mjs` 写明「别用 `--css > 文件 2>&1`」并解释后果
  （摘要混进 CSS ⇒ 紧随规则被丢弃）。
- 单元闸（`packages/server/test/theme-tokens.test.ts`）：**注释外必须全是 ASCII**（CSS 语法本身
  是 ASCII；非 ASCII 行只可能来自混入的日志/摘要）+ `[hidden]` 守卫必须在位 + 变异样本。
- `verify:web` 外壳判据里加**最终计算样式**断言：`#rightdock`/`#accessmenu`/`#modelmenu`/`#taskmenu`/
  `#accesschip` 这些靠 `hidden` 收起的元素，在 `hidden === true` 时 `display` 必须是 `none`。
  这比「读属性」强：属性是意图，计算样式才是用户看到的。
- 同批把输入区内胆的度量也纳入 fixture（`composerInput`/`composerRow`/`attachButton`/`sendButton`/
  `modelSeat`），并记录了「量计算样式前要等 `transition` 落定」——发送钮有
  `transition:background-color 100ms`，主题切换后立刻量会读到暗档旧值（#7aaaff）。

## Lessons

- **「规则在源码里」≠「规则在级联里」**：解析器不是检查器。文本插入/拼接/生成这类动作，必须有一条
  「产物本身可解析」的闸（这次是 ASCII 闸；更一般地：样式表不许有非 CSS 行）。
- **症状修好了也要问一句「我解释得了机制吗」**：第二批的「特异性」故事自洽、也能让红样变红，
  但它与「`!important` 守卫存在」直接矛盾。**解释与既有证据矛盾时，先怀疑解释。** 这一条比这次
  的 bug 本身更贵——同一根因的多余受害者（空芯片）在第二批后仍然存在。
- **`2>&1` 是取证/生成管道的常见污染源**：日志与产物必须分开走。写产物时用
  `> 文件`（stderr 留屏），不要为了「看得全」把两条流合起来再整段消费。
- **验收判据要落在用户可见的量上**：属性/DOM 存在性会让「关不掉/空芯片」全绿；宽度、`display`
  这类计算值才抓得住。与 0005（`on` 类读到了、`display` 没读到）同构。
