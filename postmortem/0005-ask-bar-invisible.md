# 0005 审批/提问条整条不可见（用户看不到 ask 卡片）

## Executive summary

2026-11-03，用户在 daluo Web 里看到模型调用了 `ask_user_question` 工具，却**从头到尾没看到审批/提问条**；
那条询问在 5 分钟后按 `timeout` 拒绝收尾，回合等于被静默拒绝。根因不在通道，而在**呈现层**：
React 版 `AskBar` 渲染 `<div id="ask">` 时**没带 `on` 类**，而 `page.css` 的可见态是
`#ask.on{display:flex}`（缺省 `display:none`）⇒ 整条永远不显示。
同一层还发现三处收窄缺陷（`kind` / `permissionOptions` / `origin` 对象被丢），一并修掉；
补上「渲染输出必须带可见类 + 真浏览器点得动」的判据。

## Impact

- 影响范围：**daluo Web 的全部审批/提问**（permission 与 question 两档），自 P6 第 5 步接线起。
  权限确认同样不可见 ⇒ 一律等满 5 分钟超时后按拒绝走（fail-safe 不破，但用户以为「没反应」）。
- 未影响 TUI / HTTP API：它们不经这条渲染（`/answer` 契约本来就对）。
- 用户真实代价（本会话）：模型提问后白等 5 分钟，随后回合按「用户拒绝」继续；问题本身被跳过。
- 同轮顺带修掉验证过程中暴露的噪声：新建会话文件尚未落盘时，页面会向 `/queue`、`/tokens` 发请求
  （必然 404，控制台一片红，看起来像坏了）。

## Timeline

- 2026-11-03 09:12:52（UTC+8）用户会话里模型调用提问工具，`ask/requested` 落盘（5 分钟有界等待开始）[证据: log postmortem/logs/0005-ask-timeout.jsonl#7]
- 2026-11-03 09:17:52 同一 id 落 `ask/answered`，`reason:"timeout"`、`allow:false`——按拒绝收尾 [证据: log postmortem/logs/0005-ask-timeout.jsonl#14]
- 用户贴截图反馈「看起来是唤起了 ask 工具，但是没有出现 ask 卡片」[证据缺失: 截图只存在于对话里，仓内没有副本（时间线以上两条日志即同一次真跑）]
- 定位：`AskBar` 渲染的 `#ask` 不带 `on` 类，而样式表的可见态只认 `#ask.on` [证据: file packages/web/src/styles/page.css:1252]
- 该「无类渲染」自 P6 第 5 步（审批条接线）起就在，不是本次新引入 [证据: commit a617e525]
- 判据先加后修：对未修树跑渲染判据，7 条红（可见性契约 + 提问/多选/风险/来源形态）[证据: file postmortem/logs/0005-red.txt:1]
- 修后同一组判据全绿，且真浏览器验收 27/27（含 3 条提问条真跑）[证据: file postmortem/logs/0005-green.txt:1]
- 修法：`AskBar` 补 `on`/`stale` 类与 `data-mode`/`data-risk`/`data-opts`，`.on` 的可见性契约写进判据 [证据: file packages/web/src/components/AskBar.tsx:106]

## Root cause

1. **移植时把「状态类」当成了纯样式细节**。旧页 `showAsk` 的第一动作是 `$('ask').className = 'on'`；
   React 版按「组件存在即显示」写，省掉了这步。样式表却沿用旧页的「缺省 `display:none`、`.on` 才 flex」
   ——两层各自看都对，合起来是「永远不可见」。
2. **旧判据只钉结构、不钉可见性**。`render.test.ts` 原本断言「有 `<button>`、有选项文案」，
   而 `display:none` 的 DOM 照样满足这些断言 ⇒ 空窗期里一直绿。真跑验收 24 条也没有一条打开审批条。
3. **同层数据收窄丢失**：store 直接把 `event.options` 塞进界面形状，丢了 `kind`（question/permission）、
   `permissionOptions`（权限按钮表）、`origin`（对象被当成字符串 ⇒ 来源徽章永不出现）、`multiSelect`；
   即使条显示出来，提问档也会退化成「允许/拒绝」或「点选项传 undefined」。

## Guardrails added

- **可见性契约判据**（`packages/web/test/render.test.ts`）：同时断言 ①`page.css` 的可见态是
  `#ask.on{display:flex}`；②`AskBar` 渲染输出带 `on` 类。任一层被改坏都红。
- **投影判据**（`packages/web/test/state/ask.test.ts`，8 条）：`projectAsk` 逐字段钉住
  `kind` / `options` / `permissionOptions` / `origin` / `riskLevel` / `multiSelect` / `allowModify`；
  「缺 kind 的旧事件按 permission 收」「非法 riskLevel / 半截 origin 丢掉而不是画半个徽章」都有样本。
- **真浏览器真跑**（`scripts/web-acceptance.mjs`，+3 条）：假 LLM 回 `ask_user_question` 工具调用 →
  服务端落 `ask/requested` → 断言 `#ask.on` 的**计算样式** `display:flex`、`data-mode=question`、
  两项候选都在 → 点一项后条收起（应答真落盘）。验收同时清理自己新建的会话文件，不往用户会话目录留垃圾。
  **违规样本 → 变红**：未修树跑该组判据 `失败 4 项 / exit 1`（含 `display:"none"` 现场）；
  修后 `全部通过 / exit 0`（27/27）。
- **新会话新鲜期门**（`store.freshSession` + Composer 两处 effect）：文件未落盘前不问 `/queue`、`/tokens`
  （消除必然 404 的控制台噪声）；第一帧到达后由 store 补读。

## Lessons

- 「组件挂上了」不等于「用户看得见」。可见性由**样式与 DOM 的契约**共同决定：改渲染层时，
  旧页的**状态类/属性**（`on`/`stale`/`data-mode`）是要平移的契约，不是可丢弃的实现细节。
- 结构断言对「整块被 `display:none`」完全无感。凡是「UI 存在性由类名/属性驱动的组件」，
  判据必须同时读**计算样式**或**样式表规则**，否则绿得毫无意义。
- 验收要覆盖「用户会等待的那条路」。审批条是**时间敏感**交互（5 分钟超时），没进验收就等于没验——
  这次是用户先踩到的；真跑回归的价值就在这里。
