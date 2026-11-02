# 0003 — 新前端第一次真浏览器验收：页面无样式、暗色被盖、导航条把 React 打爆

> 状态：已归档（2026-11-02）。触发条件：`CLAUDE.md` 提交前清单第 5 条 —— 用户可见缺陷，
> 且**只有真浏览器跑起来才暴露**（`renderToStaticMarkup` / vitest 判据全部是绿的）。

## Executive summary

React/Vite 新前端按 spec 在 `/app` 上线后，第一次用真 server + 真 Chrome（CDP）验收，**连续踩到三个
「判据层看不见」的缺陷**：①CSP 缺 `style-src 'self'` 把外链 CSS 拒了，整页无样式；②暗色用户 token
被 page.css 盖掉（Vite 7 把 module script 排在 stylesheet 前面，主题 `<style>` 注入点选错）；③回合导航条
在 effect 里**同步** `setState`，`/events` 重放一条长会话时被 React 记成嵌套更新超限（#185），页面直接崩。
三处都不是逻辑错，而是「浏览器里的时序 / 安全策略 / 并发更新」这类只在真跑里成立的约束。

## Impact

- 面：`/app` 全部页面（①整页；②暗色主题；③长会话回放）。用户侧表现分别是「丑得没法看」「暗色不生效」
  「打开会话过几秒白屏 + 控制台报错」。
- 阶段：P0 渲染层接线完成、准备提交前。没有发版、没有影响旧页面 `/`（旧页 CSP 字节未动）。
- 代价：验收脚本从 8 条扩到 17 条，多花一轮 bisect（逐个摘掉组件定位到导航条）。

## Timeline

- P0 四块（stream/composer/dock/settings）接线完成，vitest 455 用例 + tsc 0 错误全绿，`/app` 静态产物正常 [证据: commit 18211723]
- 真浏览器第一批验收：截图整页**无样式**（裸 HTML），DevTools `Log.entryAdded` 报 CSP 拒绝外链样式——旧 CSP 只有 `style-src 'unsafe-inline'`，没有 `'self'`；修法 `webCsp()` 用**差集替换**（把旧 `style-src` 子句换成 `'self' 'unsafe-inline'`，其余逐字不动；找不到旧子句就抛，防止基线漂移后静默放行） [证据: file packages/server/src/web.ts:126]
- 修完样式后暗色仍不对：用户 `theme=dark` 的 token 被 `page.css` 的 `:root` 同特异性规则盖掉；根因是主题 `<style id="user-theme">` 注在 module script 之前，而 Vite 7 把 `<link rel=stylesheet>` 排在 script 之后，同特异性下后者胜；修法把主题锚点改为 `</head>`（stylesheet 之后），插件脚本锚点仍是第一个 module script 之前（覆盖层必须先于页面脚本解析），两条锚点各自有闸 [证据: file packages/server/src/web.ts:159]
- 打开一条真会话（约 500 条事件）后 2–3 秒抛 `Minified React error #185`（`Maximum update depth exceeded`），栈顶是 `forceStoreRerender` ← `WebStore.pushEvent`；逐个摘组件 bisect：摘掉 `TurnRail`/`JumpToBottom`/`TodoDock`/`SessionStats` 即不再复现，再在 effect 上打点确认是导航条 effect 里的 `setActive`；根因是 `/events` 重放时每条事件一次 `store.set` → 重渲 → effect 同步 `setState`，同一 flush 内嵌套更新被反复累加超过 React 上限 [证据: file packages/web/src/stream/chrome.tsx:51]
- 修法：滚动读数**推到 `requestAnimationFrame`** 再 set，且用函数式 setState **同值短路**（读数没变就不 set）；修复后同一验收脚本 17 条全过、零运行时异常，补拍右栏/设置两张截图做视觉对照 [证据: file packages/web/src/stream/chrome.tsx:75]

## Root cause

三个缺陷同一个根：**判据的观察面不等于运行面**。

- 判据跑在 Node（`renderToStaticMarkup`）+ 结构断言上，**没有 CSP**、没有样式层叠、不跑 `useEffect`；
  验收脚本跑在真浏览器里，才有 CSP 报告、`data-theme` 计算值与 effect 时序。
- 因此「全部判据绿」不能推出「页面能看」。这不是测试写得少，而是**观察面缺一层**：DOM 结构对了，
  样式/策略/时序仍可全错。第一轮验收就是补这层观察面。
- #185 的直接诱因是把「滚动位置 → 点亮哪一格」这种**由外部事件驱动的读数**放进 effect 同步 setState；
  正确形态是「读数 → 帧内更新 → 同值短路」，与 React 的更新模型同向。

## Guardrails added

1. `webCsp()` 改成**差集替换 + 基线缺失即抛**，并加判据：新 CSP 与 `DEFAULT_STATIC_CSP` 的差异**只允许**
   `style-src` 一个子句；旧页 `/` 的 CSP 字节不变。`packages/server/test/web.test.ts:200` 起 11 条。
2. 注入顺序闸 `断言注入顺序`：插件脚本必须在第一个 `<script type="module">` 之前、主题 `<style>` 必须在
   `</head>` 之前（且 stylesheet 之后）。锚点常量提出来单点维护（`web.ts:106/108`）。
3. 验收脚本 `.scratch/web-migration/accept.mjs` 从 8 条扩到 17 条，并且**任何** `Runtime.exceptionThrown`、
   `console.error`、`Log.entryAdded` error 都判失败（CSP 拒绝会走这里）。它不进仓库（`/tmp` 级证据），
   但每次改渲染层都必须跑一遍，结论写进 `TODO.md`。
4. 源码注释里写死「为什么必须 rAF + 同值短路」以及「判据永远看不到这类缺陷」，防止后人改回去
   （`chrome.tsx:51` 起）。

## Lessons

- **「判据全绿」是必要条件，不是充分条件**：渲染层至少要有一次真浏览器冒烟，而且必须把「浏览器自己报的错」
  （CSP / console.error / 未捕获异常）当失败项，否则它们只存在于用户截图里。
- **验收脚本要覆盖用户会点的路径**，而不只是「首屏能画出来」：这次三条缺陷分别藏在外链 CSS、主题 token、
  长会话重放里；只截首屏会同时漏掉②和③。
- **effect 里的 setState 要有「为什么不会循环」的理由**：由外部读数（滚动/尺寸/媒体查询）驱动的状态，
  优先 rAF + 同值短路；`renderToStaticMarkup` 判据对这类问题天然盲，靠注释和验收脚本兜。
- **同一根因的三种表现**提醒我们：写 review 清单时按「运行面」而不是「文件」分组 —— CSP、样式、时序分属
  三个文件，但在浏览器里是同一个「页面能不能看」的问题。
