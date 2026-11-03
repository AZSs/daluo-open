# 0006 右栏「收起」后其实没藏（中列被压窄 352px，与 dsh 首屏差一块）

## Executive summary

用户要求「把 daluo Web 前端视觉样式 1:1 对齐 dsh Web GUI」。第一批（token 层）交付后，
我用真浏览器量外壳：daluo 首屏中列只有 **968px**、输入卡 **712px**，而 dsh 同视口（1600×1000）是
**1320px / 877px**。原因是右栏 dock 的 `hidden` 属性**不起作用**：`DockView` 渲染 `hidden={!open}`，
store 的缺省也是「关」（localStorage 空 ⇒ `readDockOpen` 返回 false），但作者样式
`aside.rightdock{display:flex}` 盖掉了 UA 的 `[hidden]{display:none}` —— 于是「关着」的右栏
照样占 352px，还插着标签条与三个 chrome 钮。**用户看到的那块右侧栏从来不是「开着」，
是「关不掉」。**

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
- 同刻：`page.css` 里 `aside.rightdock{display:flex}`（作者规则，特异性 0,1,1）盖掉 UA 的 `[hidden]{display:none}`（0,1,0）⇒「关」在视觉上无效。 [证据: file packages/web/src/styles/page.css:1648]
- 修复：补 `aside.rightdock[hidden]{display:none}`；重测 `#conv` 1320、`#composer` 877×114，与 dsh 同值。 [证据: file packages/web/src/styles/page.css:1654]
- 补判据：新增外壳度量 fixture + `verify:web` 第 30 条；违规样本（改回 `display:flex`）→ 判据红 `centerCol.width dsh=1320 daluo=968; composerCard.width dsh=877 daluo=712`、exit 1；还原后 30/30 绿、exit 0。 [证据: file scripts/web-acceptance.mjs:381]

## Root cause

两层原因叠在一起：

1. **CSS 特异性**：`DockView` 用 HTML 原生 `hidden` 表达「关」，这是对的做法；但页面样式给
   `aside.rightdock` 写了 `display:flex`。`[hidden]` 的 UA 规则是 `display:none`（特异性 0,1,0），
   作者规则 `aside.rightdock`（0,1,1）胜出 ⇒ 「隐藏」只剩一个无效果的属性。
   dsh 的做法是**列宽归零/不挂载**（`PIRFFq_rightbarCol` 宽 0），所以它没有这个坑；
   我们沿用旧页「`hidden` + CSS 兜底」的形态时漏了兜底那一条。
2. **判据只读状态不读几何**：验收读 `aside.hidden`（布尔）与 `#dock-add`/`.dockmenu`（DOM 是否有），
   这些在「视觉上没藏」时**全部为真**。缺一条「最终计算宽度/可见性」判据。

## Guardrails added

- `packages/web/src/styles/page.css`：`aside.rightdock[hidden]{display:none}`（修复本身）。
- `packages/server/test/fixtures/dsh-web-0.2.1-rc.5.shell.json`：dsh 真浏览器量出的外壳关键度量
  （侧栏 280/60/38/32/34、中列 1320、输入卡 877×114/28px 圆角、空态标题 26/500）。
- `scripts/web-acceptance.mjs`：新增第 30 条判据「外壳/空态度量：侧栏/会话行/输入区/空态标题与 dsh 同值」，
  按 fixture 逐项比 `getBoundingClientRect` + `getComputedStyle`；空缺项也算红（`missing`）。
  **违规样本已红过**（见 Timeline 6），并已把调用点挪到「打开会话之前」的空态现场
  （搜索过滤会暂时清空列表、会话选中会换掉 hero——判据要跑在它要量的那个阶段上）。
- 同批补的其它度量（与本复盘同因：靠量而非靠看）：侧栏新会话卡 252×38/12 圆角/1px 描边/500 字重、
  会话行/项目行 12 圆角、设置行 32 高、输入卡 28 圆角、hero 标题 26/500。

## Lessons

- **「状态对了」不是「界面对了」**：`hidden`/`aria-hidden`/类名都只是意图，浏览器最终看的是计算样式。
  凡「显/隐」「开/关」「有没有」这类判据，必须落到**计算样式或几何**上（宽度、`display`、`visibility`），
  不能只读属性（与 0005 的教训同构：那次的 `on` 类，这次的 `[hidden]`）。
- **1:1 对齐要先建「量」的尺子**：token 层能对到 402 条字符串相等，是因为有真浏览器计算值快照。
  外壳度量同理——没有 `dsh-web-*.shell.json`，这种 352px 的差异只能靠人眼看出来（而我已经盯着
  两张截图看过一轮，仍然漏了，因为两张图里右栏一个开着、一个关着，都被当成了「结构差异」）。
- **判据跑在错误的阶段 = 假红/假绿**：第一条版本的外壳度量判据放在「打开会话之后」，hero 已被
  会话头替换、搜索过滤还留着空列表 ⇒ `sessionRow:missing; heroTitle:missing`。判据要贴着它要量的态。
