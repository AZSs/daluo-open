# 0004 Web 首屏一片空白：React 多出的一层 `#root` 丢了高度链

## Executive summary

P6 切到 React 后，旧页的 `body > main` 变成了 `body > #root > main`。React 挂载点 `#root` 没有样式，
`main{flex:1}` 失去可 flex 的父级 ⇒ 中列高度改由侧栏内容撑；真仓 86 条会话时 `#conv` 高 3141px，
空态 hero/composer 被 `justify-content:center` 居中到视口外（y≈1430）⇒ 用户打开页面看到一整片空白。
验收脚本在 22 条「元素存在」判据下全绿，因为它没有一条判「元素在视口内」。

## Impact

- 影响面：所有会话数多到侧栏内容超过一屏的用户（本机 86 条会话，必现）；会话少时不可见。
- 时长：从 P6 切换（2026-11-02 18:07）到发现（2026-11-03 09:03 用户真跑）约 15 小时。
- 数据/安全：无损坏、无泄露；只是首屏不可用（会话列表仍可见，点会话后中列内容能滚到）。
- 过程代价：P6 验收 22 条全绿 + `npm run check` 6568 条全绿，**没有一条拦住它** —— 这是本篇要记的主教训。

## Timeline

- 2026-11-02 18:07 P6 收口提交：`/` 换 React 外壳、旧页与 `ui/page.css` 删除；验收脚本 22 条全过。[证据: commit 9f8caec1]
- 2026-11-02 18:30 收尾提交：验收脚本进仓为 `npm run verify:web`（22 条），此后无人再跑真浏览器。[证据: commit f70bb83d]
- 2026-11-03 09:03 用户启动 `daluo serve 8899` 并在浏览器打开：侧栏正常、中列整片空白（会话 86 条）。[证据缺失: 用户截图在会话附件里，未入库]
- 2026-11-03 09:1x 用 headless Chrome + CDP 对着**同一个真 server**复现：`#conv` 高 3141.78px（`innerHeight` 1000），`.hero` y=1430.9、`#prompt` y=1564.9，`window.scrollY=0`；DOM 里 hero/composer 都在、无 console 报错。[证据: file packages/web/src/styles/page.css:902]
- 2026-11-03 09:2x 归因：旧页 `body > main`（`main` 是 body 直系 flex 子），React 后 `body > #root > main`，而 `#root` 无任何样式；`body` 定高 + `main{flex:1}` 的高度链被新加的一层切断。[证据: file packages/web/src/main.tsx:34]
- 2026-11-03 09:2x 先加**回归判据**再改样式：`scripts/web-acceptance.mjs` 加两条「首屏视口」检查，对着未修的树跑 → 2 条红、退出码 1（修复前的红证）。[证据: file scripts/web-acceptance.mjs:248]
- 2026-11-03 09:2x 修：`#root{flex:1;min-height:0;display:flex;flex-direction:column}`；`npm run build -w @daluo/web` 后重跑验收 → 24/24 全绿、退出码 0。[证据: file packages/web/src/styles/page.css:902]

## Root cause

两条约束同时成立才发坏：

1. **旧页把 `main` 直接放在 `body` 下**（`9f8caec1^:packages/server/src/ui/html.ts:28-29`）：
   `body{height:var(--ui-vh);display:flex;flex-direction:column}` + `main{flex:1;min-height:0}` 构成
   「视口定高 → 中列填满剩余高度」的链条。
2. **React 外壳必须多一层 `#root`**（`index.html` 的挂载点），而 P6 只搬了 `page.css` 的**组件皮肤**，
   没有为这层新挂载点补布局规则 ⇒ `main` 的 `flex:1` 在非 flex 父级里退化为 `height:auto`，
   高度由内容决定；`main` 的子级按 `align-items:stretch` 跟着长，中列于是等于侧栏内容高。
3. 空态 `section[data-hero="1"]{justify-content:center}` 把 hero/composer 居中到「3141px 高」的中列中央
   ⇒ y≈1430，视口 1000 内什么也没有。

## Guardrails added

- `scripts/web-acceptance.mjs` 两条真浏览器视口判据（先红后绿，红证见上）：
  `#conv` 高必须 = `innerHeight`（±1px）；`.hero` top ≥ 0 且 `#prompt` bottom ≤ `innerHeight`。
  这两条**不接受「元素存在」充当「元素可见」**——P6 的 22 条里 7 条是存在性断言，正是本事故的盲区。
- `packages/web/src/styles/page.css` 给 `#root` 补高度链（`flex:1` + `min-height:0`），注释写明
  「旧页 body>main、React 多一层」的原因与 2026-11-03 实测数值，防后来者删掉。
- 验收结论口径收紧：`npm run verify:web` 从 22 条变 24 条，首屏可见性进入每轮验收。

## Lessons

1. **「元素存在」≠「用户看得见」**：DOM 断言不覆盖布局。迁移换渲染层时，视口/高度链/滚动容器
   这类**几何契约**要有自己的真浏览器判据（`getBoundingClientRect` vs `innerHeight`），不能只查选择器。
2. **验收要对着「真实数据规模」跑**：验收用的侧栏只有十几条会话，真仓 86 条；把 `cwd` 指向真实仓
   （本脚本一直是）还不够——判据得**对内容长度敏感**（本事故正是内容越长越坏）。
3. **迁移核对清单要含「宿主骨架」而不只是「组件皮肤」**：`page.css` 逐字搬只保住了组件样式，
   `body` 的直接子级从 `main` 变成 `#root > main`，这类**结构变化**必须逐条对账（旧 html 的 body 子级
   与新 index.html 的 body 子级）。
