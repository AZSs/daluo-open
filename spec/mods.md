# 插件 mods：声明式状态带（`X-03`）

> 状态：**accepted（2026-11-30 完成核心契约：core 加载器 + TSX/ESM + 10 元素 + TUI/桌面渲染与交互 + 生命周期钩子）**。
> 目录：`<configHome>/plugins/*` 里的**插件包**（每个包有 manifest；源码扩展名见 `MOD_SOURCE_EXTENSIONS`，逐文件编译成 CJS）。
> 参考实现：`~/Documents/myproject/wave-agent/docs/specs/ecosystem/plugin-mods.md`（**只取最小子集**）。
>
> **范围（2026-11-30 用户定稿）**：渲染面只有 **TUI** 与 **桌面端**（Electron + 仓库内 webview），
> **不做 IDE**。加载/编译/元素树/两端渲染/交互/钩子均已落地（2026-11-30）；剩余边界见「不做」与「边界」。

## 用户故事

- 作为**想让自己那点状态出现在对话界面上**的插件作者，我要**写一个小模块、在开聊时报一棵声明式树**，以便**不用改 daluo 源码就能在输入框上方看到我的信息（比如「本仓约定的三条纪律」这类**开局就该看见**的东西）**。

## Problem Statement

现在的插件是 **cordis 插件**（`.ts` 源码直跑，装配期装载），能做工具/命令/钩子，但**画不了自己的东西**。
wave 的 mods 补的正是这件事：插件带一个模块，运行在 agent 进程内，向宿主返回一棵**声明式元素树**，
宿主按自己的渲染能力画。CC 的 mods 是同一形态。

当前交付的是**声明式界面 + 受控交互 + 生命周期钩子 + 受控能力面**：状态带、右侧面板、10 种元素、
`Button`/`Input`/`Select` 回传、`session.start`/`turn.start`/`turn.complete`/`tool.call`/`prompt.submit` 钩子，
`$.ui` / `$.store` / `$.fs` / `$.clock` / `$.noun` / `$.command`（声明 + 执行）。
源码形态支持 **TSX / TS / ESM**（逐文件编译成 CJS 再进同一个沙箱；多文件相对 import 仍未支持，见边界）。

## 决策

### 决策 1：跑在 `node:vm` 的独立 context 里，**每次跨入都过 `runInContext`**

mod 是用户自己装的插件（与 hooks / MCP 同一信任层级），但它不该随手 `process.exit()` 把会话带走。
更重要的是 `vm` 的 `timeout` **只在 `runInContext` 这一层生效**——宿主直接调用 context 里的函数等于裸跑，
一句 `while (true) {}` 就能卡死整个 CLI。所以三处入口（模块体 / `register` / 之后的回调）都包在超时里。

**这是进程内隔离，不是安全边界——而且它连「手滑」都挡不全**（第一轮审查 P1-2 的实话）：`$` 与元素构造器
都在 context 内造（对抗审查后又修掉了 `__on` 与 `Array.prototype.map` 两条宿主回调逃逸），但 mod 仍能污染自己的 realm。`codeGeneration: { strings: false }` 已把 `Function` / `eval` 关掉
（挡住最常见的那一路），它真正挡的是「没有恶意、也没用技巧」的误用：`process.exit()`、`while(true){}`、
`require('fs')`。要做真隔离得**子进程 + 序列化**，本版不做。

**宿主桥只递字符串**（2026-12-01 对抗验收）：`$.fs` 的宿主函数摘掉原型链，**异常也编码成 JSON 文本**
（`{ok:false,error}`），由 context 自己抛 `Error`——否则 mod `catch (e)` 拿到的是宿主 realm 的 `Error`，
`e.constructor.constructor('return process')()` 就能绕过 `codeGeneration:false`（AC-1 有回归用例）。

**产出搬运也在 context 内完成**（对抗复核，实测）：宿主在 `runInContext` 之外读 context 的
`length` getter / 迭代器会被挂死（Proxy 的 `length` 死循环、污染 `Array.prototype[Symbol.iterator]`）。
所以 register 探测与调用、日志/树导出、`JSON.stringify` **整段在一次带 timeout 的跨入里**，
宿主只接一个字符串再 `JSON.parse`；`校验树` 只面对宿主对象。

**微任务与定时器都必须拿掉**（第一轮审查 P1-5，实测确认）：`vm` 的 `timeout` 只掐**同步**段，而
`Promise.resolve().then(() => { while (true) {} })` 会把死循环送到 timeout 之外——探针实测
`runInContext` 0ms 返回、进程 500ms 后仍未退出（**卡死宿主**）。本版没有异步能力，
所以整体 `delete globalThis.Promise / queueMicrotask`：mod 只能**同步**报树。

### 决策 2：元素是**纯数据**，按端分表（共 10 种）

跨 realm 的对象不能直接进本 realm 的渲染树（`instanceof` 全假——`repl-session` 那次教训）。
而「声明一棵树、宿主自己画」让**校验**成为可能：元素名、限额、字段类型都能在宿主侧判，写错**点名到元素**，
不会变成一屏空白。

`Box` 只认 `flexDirection: 'row' | 'column'`（状态带需要的全部布局：一行字，或左边标签右边数值）。
2026-11-30 起收三件**非交互**元素：`Progress`（label + value/max）、`Code`（source，`format` 只认 `diff`）、
`Link`（只许 https 与本地回环 http；按 URL 解析后**精确判 host**，前缀 / userinfo / 子域绕过都拒）。`Button`/`Input`/`Select` 已做（2026-11-30）；`Svg` 与 `Markdown` 也已收：
`Svg` 走 data URL 的 `<img>`（img 上下文不执行脚本），终端回退成 `[图：alt]`；`Markdown` 当前是**纯文本**
（不解析 HTML/Markdown 语法，先保证不注入）。

### 决策 3：入口**打包编译**（esbuild `build`，只内联相对 import）

2026-11-30 改口径（对齐 CC/wave 的 mods）：插件作者应该能写 TSX，而不是先自己找一个编译步骤。
2026-12-01 再做一刀：**支持多文件相对 import**（AC-39）。

- **入口 `bundle`**：`buildSync({ bundle: true, packages: 'external', format: 'cjs' })` 把入口用到的
  **相对 import/require** 内联成一份 CJS；嵌套、TS/TSX/JS 混用都由 esbuild 解析。
- **裸模块名保持外部引用**：`packages: 'external'` 不解析 `node_modules`；运行到 `require` 时沙箱的
  垫片报「没有 require」——不开模块解析是沙箱的安全边界。
- **包内校验**：`metafile.inputs` 逐条 `realpath` 比较插件包根；`../escape` 与包内 symlink 指向包外
  都编译失败（AC-39），不给加载期留洞。
- **classic JSX pragma**：`jsxFactory: '__daluo.h'` / `jsxFragment: '__daluo.Fragment'`。
  `__daluo` 由沙箱在 context 内造——宿主仍然不往 context 里塞任何函数（决策 1 的逃逸面不扩大）。
- **ESM 支持**：`format: 'cjs'` 把 `.mjs` / `export` 转成 CJS；**JSX 只在 `.tsx`/`.jsx`**（`.ts`/`.js`/`.mjs` 写 JSX 会编译失败并点名）。
- **单文件 `transform` 仍在**（`编译mod`）：测试与旧调用点用；loader 走 `编译mod入口`。
- **依赖是运行时依赖**（`packages/core` 的 `esbuild`），不是「首次使用偷偷下载」：
  装 core 就装好，行为可预期。代价是包体变大，如实记。

### 决策 4：状态带**必须进高度预算**，并**总行数封顶 2 行**

状态带挤掉消息区就是「装个 mod 版式全坏」：`frameView` 会无条件摞进去，而消息区的 `height`
（滚动、翻页、命中）全按 `bodyHeight(termRows, extraRows)` 算。所以两处一起闭合：
①`extraRows` 里加状态带行数；②store 侧 `MOD_BAND_MAX_LINES = 2`，超了**如实折叠**（末行说还剩几条）。
折叠时**每个 mod 最多占 1 行、跳过空行、`⚠` 优先**：2 行封顶下，一个吵闹的 mod 不许把别的 mod 全挤掉。

### 决策 4′：没有异步 I/O，但**事件/钩子/定时器可以更新树**（如实记）

**与 wave 的实质差异**：wave 的 mod 能起任意异步任务；本版**没有异步 I/O**
（决策 1 把 `Promise`/`queueMicrotask` 与沙箱自己的定时器都拿掉了，因为它们能把死循环送到 timeout 之外）。
2026-12-01 起 `$.clock.after/every` 由**宿主**排定时器（AC-27/28），回调仍被送回 `runInContext` 并各占一次 5s 预算；
但只能在 `register` 里注册（宿主只在加载期排表），命令/交互/钩子里注册会明确报错，不静默吞掉。

- mod 在 `register()` 里报初始树；之后可以在 **Button/Input/Select 回传**、
  **`session.start` / `turn.start` / `tool.call` handler** 或 **`$.clock` 到点回调**里重新 `设状态带` / `设面板`；
- surface 是**拉取式**：桌面 `GET /mods` 带 `revision`，TUI 的 `快照()` 在变化时重算并保持引用稳定
  （Ink 的 `useSyncExternalStore` 要求「没变就给同一个引用」）；
- 想要「后台有 3 个任务在跑」这种**真异步**活读数，本版做不到（没有异步 I/O）；周期性刷新可以用
  `$.clock.every`（AC-28），但任务本身不能由 mod 起。

没装 mod ⇒ 空数组 ⇒ 一行都不画（**与改动前逐字一致**）。

### 决策 5：插件包目录（2026-12-01 破坏性改口径）

安装/分发单位是**插件包**：`<configHome>/plugins/<name>/`，必须有 `.claude-plugin/plugin.json` 或 `plugin.json`。
root 自身有 manifest 时也允许一个包（测试/单包场景）。包内 `mods` / `hooks.json modules` 声明优先；
没声明就发现包根目录的源码文件。**散落在 `<configHome>/mods` 的文件不再加载**。

理由：装一个插件应显式声明它贡献的 commands/hooks/mods，而不是「目录里有个文件就获得 UI」。

### 决策 5‴：插件包 manifest（第一刀：解析，2026-12-01）

插件是安装/分发单位，mod 是包内能力。首版认两种 manifest，优先 CC 形状：

- `.claude-plugin/plugin.json`（优先）或 `plugin.json`；必须有 `name`（版本可选）。
- 能力声明：`mods: string[]`（相对路径）与 `hooks/hooks.json` 的 `modules`（CC 形状），合并去重。
- `commands/*.md` 解析为**提示词命令**（AC-35；执行走 `$.prompt.fill+submit`，不偷偷发给模型）。
- 相对路径必须留在包内（`..`/绝对路径只告警、不加载）；缺文件/坏 manifest 逐包隔离。
- **本刀只做解析**：loader 仍按旧目录加载；下一刀把 CLI/server 的根切到插件包并迁移测试。

### 决策 5″：mods 子系统是 **cordis 插件**，具体 mod 是它的子集（2026-12-01）

**破坏性重构**：载体不再 `createModManager`，也不再往 decision ctx 塞裸 manager。

- `packages/core/src/mods/plugin.ts` 的 `modsPlugin({ dir })` 是 cordis 插件；`applyMods(ctx, config)`
  是同一份装配体的**同步版**（cordis `ctx.plugin` 异步生效，而 server 的 `handle.mods` 是同步 API）。
- 插件 `ctx.provide(MODS_SERVICE, 服务)`，服务 = `{ manager, dir, 钩子, dispose }`；`ctx.effect` 负责 dispose
  （清 toast 定时器等进程内资源）。
- **具体 mod 不是 cordis 插件**：它们是服务加载的沙箱模块（vm + 声明式树），与进程内受信任插件不同层。
- CLI 在 `s.decision` 上 `applyMods`；server 在私有 `Context` 上惰性 `applyMods`，**decision ctx 提供 service**
  （不是裸 manager）；`handle.close` 会 dispose 该服务（清 toast 定时器）。`applyMods` 幂等：同一 ctx 重复调返回同一个服务。
- **插件包**（manifest + commands/hooks/mods 能力声明）已落地（AC-21）；散落在 `<configHome>/mods` 的文件不再加载。

### 决策 5′：加载器在 **core**，TUI 与桌面端的 server 共用同一份实现（2026-11-30）

第一版的加载器长在 `packages/cli`，只有 TUI 能拿到——桌面端要画同一份 mod 面时只能把 vm 沙箱再抄一遍，
那就是两份实现、两套限额。现在：

- `packages/core/src/mods/manager.ts` 的 `createModManager({ dir })` 是**唯一加载实现**；CLI 与 server 经 `applyMods`（AC-20）用它，不再直接调；
- **目录仍由载体算**（`<configHome>/plugins`）：core 不猜用户目录（与 settings / 凭证同一条纪律）；
- **永不抛**：目录不存在 / 不存在但读不了 / 加载器之外的失败，都退化成「没有 mod」，绝不让 TUI 或 server 起不来；
- server 侧**惰性创建**（首次访问 `handle.mods` 才读盘）：没装 mod、也没访问的进程，行为与加这个功能之前逐字相同。

### 决策 12：`$.store` 是**每 mod 一份**的 JSON 小状态（2026-12-01）

code-modernization 用 `$.store` 存进度/上次位置。实现取最小可信形：

- `$.store.get(key)` / `$.store.set(key, value)` / `$.store.delete(key)`；key 1..128 字符，值必须 JSON 可序列化。
- 单值 ≤8192 字符、整份 ≤65536 字符；超限抛可读错误（mod 自己能看到）。
- 落盘：`<mods>/.daluo-store/<文件名>.json`（隐藏目录，loader 只认源码扩展名），临时文件 + rename 原子写。
- **不是会话真相**（原则 1 豁免）：进程内运行态、进程死即灭；不参与 fold/compaction。
- 坏 store 文件按空 store 继续，不拖垮加载；写失败只进诊断面。

### 决策 11：`$.ui` 状态面第一刀（status / close / invalidate / log，2026-12-01）

兼容 code-modernization 真正用到的 `$.ui` 子集，先落**最不依赖异步**的四件：

- `$.ui.status(text)` / `$.ui.status(null)`：每个 mod 一行常驻状态；空串/null 清掉。中文别名 `设状态行`。
- `$.ui.close()`：收起自己的面板（等价 `设面板(null)`，但语义明确）；中文别名 `关闭`。
- `$.ui.invalidate()`：树没变，但 `revision` +1、通知 surface 重拉；不伪造内容变化。中文别名 `失效`。
- `$.ui.log(...)`：进诊断面（与 `$.log` 同一条通道）；中文别名 `日志`。
- `Raster` 元素 + `$.ui.blit({ cells, columns, rows, alt? })`：行优先字符矩阵（columns 1..200、rows 1..100，
  cells 长度必须 = columns×rows）；`blit` 直接把自己的面板设成这块 Raster。终端按行渲染，桌面回退成等宽 `<pre>`。
- `$.ui.toast(text, { ttlMs? })`：一次性短提示；默认 3s、夹在 200ms..10s，TTL 到点自动消失。中文别名 `提示`。
  文本压成单行、截 500 字符；桌面端靠 `/mods.toastExpiresAt` 主动重拉（没有服务端推送）。
- 分端：桌面 `/mods` 增 `status`，画在状态带之后；TUI 的 status 行排在带之后、输入区之前，并计入高度预算。
- **未做**（后续刀）：`open` / `blit` / `Raster`；`clock` 依赖异步调度。

### 决策 10：`tool.call` 观察 + 可选 `deny`（2026-11-30）

- 载体把 `ModsService` provide 到 decision ctx 的 `MODS_SERVICE`（CLI：`s.decision`；server：决策点装配完成后）。
- tool-dispatch 在 **策略决策之后、执行/询问之前**派发 `tool.call`（payload：`toolCallId` / `toolName` / `input` / `sessionId`），
  每条 handler 仍独立 5 秒预算。
- **只允许 `deny`**（任一结果 `{ deny: string }` 即拒，前缀 `policy-denied`）——mods 不能改 input、不能替策略放行。
- 钩子面抛错不影响工具执行（观察面坏了照常跑）；**`input` 超过 64KiB 只给摘要**（`truncated/bytes/preview`），
  不可 JSON 化给 `{unserializable:true}`。
- **观察有成本**：每条 handler 最多 5s，工具执行会等它（最坏 N×5s）；deny 只约束工具执行，
  不撤销其它 mod 已更新的树。`deny` 只认非空字符串。

### 决策 9：生命周期钩子（`on(name, handler)`，2026-11-30）

- `register($, on)` 的 `on(name, handler)` 把 handler 存进 context 的 `__out.hooks[name]`（**每 mod 合计最多 32 条**，表用无原型对象）；
  handler 签名 `(e, next)`：`next()` 返回 `{}`；`next(v)` 把 `v` 作为**后续 mod handler** 的载荷（AC-40）。
- 宿主经 `ModManager.钩子(name, payload)` 派发；**每条 handler 独立 try/catch**，一个抛错不影响别人。
- **每条 handler 独立一次 `runInContext` / 独立 5 秒预算**：一条死循环只失败它自己，前后的结果与树保留；
  超时帧的树与日志会被清掉（不残留到下一次派发）。错误进诊断面（`warn`），不拖垮会话。
  **回调只提交当前树里真实存在的按钮**（handler 里凭空造 `Button` 不会进回调表）。
- 集成：TUI 在**首帧之后**派发一次 `session.start`；桌面端（server）在 `/chat` 真正开跑前派发
  ——`session.start` 每会话一次（去重键含 root）、`turn.start` 每轮一次；两段各自兜错，
  `session.start` 抛错不跳过这一轮的 `turn.start`，也不影响这次 /chat。
- **边界**：`tool.call` 只做观察 + `deny`（决策 10）；`next(v)` 只改后续 mod 的观察载荷，不改变宿主行为。

### 决策 8：交互回传（`Button` → `POST /mods/event`，2026-11-30）

- **回调只留在沙箱内**：`Button({ key, label, onPress })` 的 `onPress` 存进 context 的
  `__out.callbacks['press:<key>']`；树里只有 `key`/`label`，不跨 realm 传函数。
- **mod 实例在加载后存活**：`跑mod` 返回 `实例`，`调用('press', key)` 在 context 内执行回调
  （同样过 timeout 与 JSON 收尾），返回值仍是 `{ band, pane, logs, error }` 的数据。
- **协议**：`POST /mods/event { id, kind: 'press', key, value? }`，`auth: 'cookie'`；
  回调缺失 / 抛错 ⇒ `{ ok: false, error }`，不 500。
- **面板**：`$.ui.设面板(tree)` 与状态带分开存；`GET /mods` 同时返回 `items`（带）与 `panes`（面板）。
- **参数交接不写 context 属性**：事件参数内联成脚本字面量（`JSON.stringify` 进 `runInContext`）。
  写 `context.__调用参数 = …` 是在 timeout 之外，mod 定义一个 setter 死循环就能挂死宿主（对抗复核实测）。
- **`Button.key` 在整个 mod 内必须唯一**（band + pane 共用命名空间，跨树重复也报坏）；**稳定 key 可跨渲染复用**
  （onPress 里重画面板是正常模式，回调覆盖）；**去掉 onPress 会清掉旧回调**（不能拿上一帧闭包）；
  失败帧不提交回调（不会污染上一帧）；**每次事件/钩子后按当前 band+pane 的 key 并集剪枝**——
  控件整个移除后旧 key 立即失效；只更新一侧时另一侧的 key 仍在，不会误删。
- **先校验 band+pane、再应用**：跨树同 key 报错时不会出现「band 已进 store、pane 失败」的半应用。
  **revision 只在树真的变化时 +1**，面板更新不换带快照引用。
- **`Button` / `Input` / `Select` 都已接**：`Input` 在桌面端 Enter 提交（值随事件回传）、`Select` 选择即回传；
  TUI 也支持：`Ctrl+P` 进面板后，Input 直接键入、Enter 提交；Select 用 ←/→ 换项、Enter 回传（本地草稿不写回树）。
- **kind 必须与元素类型匹配**（`press`↔Button / `submit`↔Input / `select`↔Select），错配返回 `类型不匹配`；
  `Select.value` 必须是字符串且 ∈ options；回调/暂存表用无原型对象（`__proto__` 作 key 不撞原型链）。
  桌面端 `Select` 的受控值只在 `node.value` 变化时同步（options 新引用不重置用户选择）。

### 决策 7：桌面端**拉取式**渲染（`GET /mods`），树不进事件流（2026-11-30）

桌面窗口与 TUI 画同一棵树，但传输面不同：

- **拉取式**：surface 主动发 `GET /mods`，拿 `{ revision, items, failed }`；宿主不推树。
  `revision` 在每次状态变化时 +1，surface 可用它丢弃旧帧（与 wave 的 `revision` 同思路）。
- **`auth: 'cookie'`**：与其它会话端点同一道门；没有 cookie ⇒ 401。
- **树不进事件流**：mod 的面是进程内运行态（原则 1 豁免），写进 append-only 日志等于给「画什么」造第二份真相。
- **位置对齐 wave**：状态带（`items`）在输入框上方（`ModBand`）；**面板（`panes`）进右侧 Dock 的「面板」页签**
  （`ModPaneView`），有面板时自动打开。

### 决策 6：只有导出 `register` 的才算一个 mod

`.js` 里的纯工具模块不注册、不占名额（与 wave 同口径）。CJS 的 `module.exports = function` **只有函数名
是 `register`** 才当 mod；其它函数 / class 一律按工具跳过（对抗复核实测：否则 `helper` 会被以 `$` 调用）。单个 mod 坏掉**不拖垮别人**：
记一条 `⚠ mod x 坏了：…` 在状态带上（**留在面上**，不只打日志——用户看不见的日志等于没报）。

## 验收场景

- AC-1：假设 mod 在沙箱里跑，当它碰 `process` / `require` / `Buffer`，则拿到一句可读错误；假设 mod 里有**死循环**，则被 timeout 掐断。
- AC-2：假设树里出现不认识的元素/缺 `children`/缺 `text`/超长文本/超深/超节点数，当校验，则**点名拒绝**；当是 `Box` 的 `row`，则拼一行、`column` 各占一行；
  `Box` 的 `row` 拼一行、`column` 各占一行。
- AC-3：假设 mods 目录不存在，当加载，则什么都不做；假设某文件只有 `register`，则它算 mod；假设单个 mod 坏了，则**不拖垮别人**且**留在状态带上**。
- AC-4：假设状态带 store 变了，当订阅，则通知一次；假设不变，则快照引用稳定；假设有 mod，则**状态带出现在输入框上方**，
  没有时与改动前**逐字一致**。
- AC-5：假设桌面端的 server 与 CLI 都经 `applyMods` 装配同一个 `<configHome>/plugins`（插件包根），当两边加载，则 `装上` 与状态带行**一致**；
  假设目录不存在，则拿到空管理器且**不抛**；假设目录存在但读不了，则失败原因进诊断面（不静默当成「没装 mod」）。
- AC-6：假设 mod 是 `.tsx` / `.ts` / `.mjs`，当加载，则先**编译成 CJS** 再进沙箱并照常报树；
  假设源码有语法错误，则记一条「编译失败」并把该 mod 留在 `⚠` 行，**不拖垮别的 mod**。
- AC-7：假设桌面窗口打开，当拉 `GET /mods`，则拿到 `revision` + 树并画在输入框上方；假设没有 cookie，则 401；
  假设某个 mod 坏了，则它的 `⚠` 行**可见**；假设没有 mod，则这一带不占位。
- AC-8：假设树里有 `Progress` / `Code` / `Link`，当校验，则它们的必填字段与取值被检查（Link 只许 https/回环、
  **回环按 host 精确判**、Code.format 只认 diff），并在终端有文本回退；假设字段不合规，则**点名拒绝**。
- AC-9：假设 mod 报了带 `Button` 的面板，当宿主触发 `press`，则回调在沙箱内执行、状态带/面板随结果更新；
  假设 key 不存在或回调抛错，则返回 `ok:false` + 错误原话（不崩宿主）；假设没有 cookie，则事件端点 401。
- AC-10：假设 TUI 里有面板，当渲染，则面板行出现在**状态带之前、输入区之前**，且行数进消息区高度预算
  （面板封顶 6 行）；没有面板时与改动前逐字一致。
- AC-11：假设 TUI 面板里有按钮，当按 `Ctrl+P` 进入、↑↓ 选择、`Enter`，则调用该按钮的 `press`
  （进程内 manager，不走 HTTP）；`Esc` 退出面板焦点；其余**可打印键**不漏进输入区，
  **Ctrl+C/D/F/O/U 等控制键不被吞**；press 失败时面板上可见错误原话。
- AC-12：假设 mod 用 `on('session.start', handler)` 注册，当 manager 派发该事件，则 handler 收到 payload、
  `next()` 返回 `{}`，且能更新自己的树；假设一个 handler 抛错，则同 mod 的另一个 handler 仍执行、错误如实返回。
  假设桌面端跑 `/chat`，则 `session.start` 每会话一次、`turn.start` 每轮一次，钩子抛错不拖死这次请求。
- AC-13：假设面板里有 `Input` / `Select`，当桌面端提交输入或选择，则 handler 收到字符串值；
  `Input`/`Select`/`Button` 的 key 共用同一命名空间（重复报坏），`Select.options` 1..64 且 value 唯一；
  事件 kind 与元素类型不匹配时返回错误（不误触发别的控件）。
- AC-14：假设树里有 `Svg` / `Markdown`，当校验，则 Svg 的 **source 非空/无孤立代理**/alt 非空白/尺寸与
  Markdown 的 text 被检查；桌面端 Svg 以 data URL `<img>` 渲染（不内联脚本、编码失败退 alt 文本）、
  Markdown 先纯文本；终端分别回退成可读文本/按行文本（Code/Markdown 保留内部空行，只裁首尾）。
- AC-15：假设 TUI 面板里有 `Input` / `Select`，当 `Ctrl+P` 后键入并 Enter，则 `submit` 带本地草稿；
  `←/→` 在 Select 选项间循环、Enter 触发 `select`；本地草稿覆盖显示值但不写回树，
  **树一更新或 Esc 退出即丢弃**（下一次以 mod 的树为准）；Select 提交前校验值仍在 options。
- AC-16：假设 mod 注册了 `tool.call` handler，当工具要执行，则 handler 收到 `toolName/input`；
  返回 `{ deny: string }` 时工具**不执行**、结果带拒绝原话；没有 deny 时行为与未接该钩子一致。
- AC-17：假设 mod 调 `$.ui.status('x')`，则 `/mods.status` 与 TUI 状态行都出现 `x`（带之后、输入之前）；
  `$.ui.status(null)` 清掉；`$.ui.close()` 后面板为空；`$.ui.invalidate()` 只涨 revision、不改树；
  `$.ui.log` 进诊断面。
- AC-18：假设 mod 调 `$.ui.toast('x', { ttlMs })`，则页面先出现 `x`（在 status 之前），TTL 到点后**桌面与 TUI 都自动消失**
  （桌面按 `toastExpiresAt` 重拉）；最小 200ms、最大 10s；换行压单行、只展示 1 条。
- AC-19：假设 mod 在 `register` 里 `$.store.set('n', 1)`，当 manager 重新加载同目录，则 `get('n')` 仍是 1（文件持久）；
  单值 >8192 / 总量 >65536 被拒；`delete` 后 `get` 返回 undefined。
- AC-20：假设载体 `applyMods(ctx, { dir })`，则 `ctx.get(MODS_SERVICE)` 返回服务（含 manager/钩子/dispose）；
  同一 ctx 重复 `applyMods` 返回同一个服务；`dispose()` 幂等且清掉 toast 定时器；server 的 `handle.close`
  会 dispose；CLI/server 源码里不再出现 `createModManager(` 调用，decision ctx 上不再塞裸 manager。
- AC-21：假设插件包目录有 `.claude-plugin/plugin.json` + `hooks/hooks.json modules`，当解析，则包名/版本/modules/
  commands 被正确登记；越界路径只进 warnings、不加载；坏 manifest 不拖垮同目录其它包。
- AC-22：假设 mod 调 `$.ui.open({ focus: true, rows: 8 })`，则 `/mods.open` 记录该请求，桌面端切到「面板」页签；
  `close()` 后该请求被清掉；`rows` 夹在 1..20。
- AC-23：假设 mod 用 `Raster` / `$.ui.blit` 报矩阵，则 cells 长度必须等于 columns×rows（越界/超限拒绝）；
  终端按 rows/columns 切行，桌面回退成等宽文本；`blit` 直接成为面板。
- AC-24：假设 mod 有 workspace，当调 `$.fs.read/list/stat/write`，则只允许工作区内相对路径（越界/绝对路径拒绝）；
  读/写 ≤262144；`list` 最多 200 项；没有 workspace 时 `$.fs` 报“不可用”。
- AC-25：假设一轮 /chat 结束（成功或失败），则 `turn.complete` 每轮派发一次，payload 带 `session/cwd/ok`；
  钩子抛错不影响收尾。
- AC-26：假设 mod 调 `$.clock.now()`，则返回毫秒时间戳（上下文内 Date）；定时器见 AC-27 / AC-28。
- AC-27：假设 mod 在 register 里 `$.clock.after(ms, fn)`，则宿主在 ms 后把回调送进 `runInContext` 执行，
  回调里的 status/树/store 被应用；ms 夹在 200..3600000，每 mod 最多 8 个；dispose 清掉未触发的定时器。
- AC-28：假设 mod 调 `$.clock.every(ms, fn)`，则宿主按 ms 重复把回调送进 `runInContext`；ms 夹 200..3600000，
  与 after 合计每 mod ≤8 个；dispose 清掉 interval。
- AC-29：假设 mod `$.noun.on('x', fn)` 后 `$.noun.event('x', payload)`，则同一 mod 的监听同步执行；
  每 mod 最多 16 个监听；跨 mod 转发见下一条场景。
- AC-30：假设 mod 调 `$.command.register(name, { description, run })`，则声明经 manager 可见；名字 1..64、
  不能含空白、每 mod ≤32、重名报错；`run` 给出时必须是函数（缺省允许，执行时报「没有可执行实现」）；
  执行面见本表最后一条。
- AC-31：假设用户提交一轮 /chat，则开跑前派发 `prompt.submit`（prompt/session/cwd），只观察、不改写；
  钩子抛错不影响这一轮。
- AC-32：假设 mod 注册了带 `run` 的命令，当宿主调 `manager.运行命令(id, name, args)`，则 `run(args)` 在
  `runInContext` 内执行（5s 预算，抛错/超时返回原话），`status`/树/`store` 变更被应用；未注册的 id 或 name 报错；
  TUI `/mods` 能列出并执行（回执报成功或错误原话），桌面 `POST /mods/event` 的 `kind=command` 同路。
- AC-33：假设 mod 调 `$.prompt.fill('x')`，则用户输入框被填成 `x`（TUI 的 editor / 桌面输入框）；调
  `$.prompt.submit()` 提交当前输入；同一帧先 fill 后 submit 合并为「直接提交 x」（不依赖渲染时序），
  文本 0..100000 字符（空串 = 清空输入框）、非字符串报错；每条请求只被消费一次（消费后不重放）；提交空文本是 no-op。
- AC-34：假设 mod 调 `$.turn.abort('原因')`，当宿主有进行中的轮，则当前轮被中断、原因进诊断面
  （TUI 的任意 mod 回调；桌面仅 `session.start` / `turn.start` / `prompt.submit` 钩子内）；没有进行中的轮
  或重复调用都是 no-op（幂等）；原因截 200 字符；桌面按钮/命令事件没有会话上下文，不提供收轮（边界）。
- AC-35：假设插件包的 `commands/*.md` 有 frontmatter（`description` / `argument-hint`）与正文模板，当加载，则命令面
  可见（id = 包名），且 `manager.运行命令(包名, 命令名, 参数)` 把 `$ARGUMENTS`/`$1..$9` 展开后经 `$.prompt` 的
  fill+submit 一次性交付输入框（桌面即 `GET /mods?prompt=1`）；无占位符而给了参数则追加；坏 frontmatter / 空正文 /
  非法文件名 / 重名只告警不加载；展开后超过 100000 字符拒绝。
- AC-36：假设桌面端 Dock 有「命令」页签，当打开，则列出 `GET /mods` 的 `commands`（`id · name <hint> — description`）、
  可按 id/名称/说明筛选；选中命令并填参数后「执行」发 `POST /mods/event kind=command`，执行完广播 `daluo:mods-changed` 重拉；
  失败原话就地显示、执行中不能重复点；没有命令时如实显示空态。
- AC-37：假设 mod 调 `$.ui.open`，则请求带单调 `seq` 与 store 代际 `epoch`：surface 只对没见过的 seq 触发动作
  （同批多条按 seq 升序**都触发**；重复拉取不重放；epoch 变化时重置已见，进程重启不吞新请求）；帧里该请求读到即清
  （没有新 open 的帧不重设、不涨 revision）；同帧 `close()` 胜过 open；面板收起后请求被清掉。
- AC-38：假设 mod A 调 `$.noun.event('x', payload)`，则 A 自己的监听同步先收到；宿主在帧应用后把事件转给
  同进程其它 mod（按 id 排序、发送方跳过）；链式广播深度 ≤8、单次交互总派发 ≤64，超限截断并进诊断面；
  payload 必须 JSON 可序列化（函数/循环引用报错）。
- AC-39：假设 mod 入口用相对 `import`/`require` 引用包内其它源码，则编译期打包内联（嵌套、TS/TSX/JS 混用都行），
  入口仍以 `module.exports.register` 装载、helper 不算 mod；包外相对路径（含包内 symlink 指向包外）编译失败并报
  「越出插件包」；裸模块名保持外部引用，运行到 `require` 时报「没有 require」。
- AC-40：假设 mod A 的 handler 调 `next({...})`，则同一事件**后续** mod 的 handler 收到改写后的 payload（不调 next 则沿用当前值；
  同一 mod 的多个 handler 按注册序传递；`next()` 无参 = `{}`）；next 值必须 JSON 可序列化且 ≤65536（存**快照**，之后改对象无效），
  非法则该 handler 报错、链继续用当前值；入站 payload ≤262144；**`tool.call` 不参与链式改写**（每个 mod 都收原始载荷，
  上游改不了下游 deny 的依据）；`next` 后抛错仍生效，超时/丢弃帧整帧丢弃。

- AC-41：假设载体给管理器传 `fsWrite: 'deny'`，当 mod 调 `$.fs.write`，则报「工作区写权限已关闭（只读档）」且文件不变；
  `$.fs.read/stat/list` 不受影响；写路径**不跟随符号链接**（悬空 symlink 也拒，不在区外创建文件）；
  非法档值按只读处理并告警（fail-closed）；缺省（不传）= 可写工作区（向后兼容）；`$.store` 的持久化不走这条门。
  该档目前只有**库能力**（CLI/server 载体尚未接开关）。

- AC-42：假设启用 watch（TUI/server 缺省开），当插件目录新增/修改/删除文件，则防抖 200ms 后整批重建：
  **复用同一个 store**（旧订阅者仍收到通知、版本推进）、旧定时器清掉；被删/改小/编译失败的 mod 的树/面板/命令/状态行都清掉；
  `.daluo-store` 的落盘不触发；重载失败保留旧实例；关闭后停止监听，手动重载不复活。

- AC-43：假设 readline `chat` 入口，当启动，则装配 mods 服务（与 TUI/server 同一份加载器）并在启动时打印非空状态行
  （`[mod] …`）、退出时 dispose；`/mods` 列出命令、`/mods status` 输出状态行、`/mods <id> <命令> [参数…]` 执行并回执
  （错误给原话）；**不渲染树/面板**（readline 没有这些面）；没有 mod 面的入口不注册 `/mods`。

- AC-44：假设桌面处于非会话视图（empty/settings 等）且在 Dock「命令」页签选到 CC 提示词命令，则执行按钮禁用并提示
  「需切回会话」（不排队、不假成功）；会话视图内正常交付；普通 mod 命令不受视图限制。
  **口径**：这道门只约束桌面 UI（服务端不区分视图，直接 `POST /mods/event` 仍会排队）；只识别 CC 提示词命令
  （普通 mod 命令的 `run` 里自行产生 `$.prompt` 请求不受此门约束）；提示词命令只投**主会话**输入框（侧聊/团队聊不建模）。

- AC-45：假设跑 `npm run desktop:smoke:mods`（真 Electron 窗口 + 临时 XDG 配置 + 注入夹具插件），则窗口挂载后
  mod 面板自动出现在 Dock、切到「命令」页签能看到 `commands/*.md` 的命令、`GET /mods` 至少 1 条命令；
  该冒烟不碰用户 `~/.config/daluo`，且先重建 `packages/web/dist`（避免跑到旧 UI）。

- AC-46：假设 TUI 面板里的 mod `Input` 获得焦点，当按 ←/→ 并在中间输入/退格，则文本在光标处编辑（光标夹在 0..长度）；
  `Enter` 提交的是编辑后的整段文本。
- AC-47：假设 mod 的 `Text` 声明 `markdown: true`，则桌面端按 Markdown 渲染（粗体/行内代码生效、原始 HTML 只当文本）；
  未声明 `markdown` 时逐字显示；TUI 不解析 Markdown、按原文显示。


## 不做（明确否决）

- **不做「mod 能改会话」的动作**：`tool.call` 只能 deny，不能改 input/替策略放行；`prompt.submit` 只观察，
  `$.prompt.fill/submit` 只操作用户输入框；`$.turn.abort` 只能收当前轮（不能改历史、不能替策略放行）。
- **Input 光标编辑（AC-46）**：TUI 的 mod Input 支持左右移动、中间插入、光标处退格；桌面输入框仍是原生控件。
- **Markdown（AC-47）**：mod 的 `Text` 节点可显式声明 `markdown: true`，桌面端按 Markdown 渲染（不执行原始 HTML）；
  未声明仍是纯文本；TUI 无格式，按原文显示标记。
- **不做后台自刷新**（决策 4′ 余下的部分）：没有异步 I/O（`Promise`/定时器之外的异步都拿掉），
  树的更新来源只有交互、生命周期钩子、`$.clock` 到点回调——mod 不能自己起后台任务。
- **不做 IDE**：没有 VS Code / JetBrains 端（2026-11-30 用户定稿）。渲染面只有 TUI 与桌面端。
- **不做 `$.process.spawn`**：进程是「mod 能持久影响世界」的能力，本版不开；`$.clock` / `$.store` / `$.fs`
  已落地（AC-19 / AC-24 / AC-26..28）。

## 边界（如实记）

- **不是安全边界**：进程内 `vm`，同信任层级（用户装的插件）。它挡手滑，不挡恶意。
- **状态带只吃「一两行」**：文本按字符数折行（不做 CJK 显示宽计算——那属于渲染层），
  超长直接拒（`MOD_MAX_TEXT`）。
- **一个 mod 只有一棵树**：不占多个槽、不排序（按文件名）。TUI 与桌面端 server 各持一份 manager；
  `GET /mods` 已带 `revision`（每次树变化 +1），surface 可据此丢弃旧帧。
- **未声明 `mods` 的包**：包根目录的所有源码都会各自作为入口加载——多文件请声明 `mods`（helper 只被入口 import）
  或把 helper 放进子目录，避免它被当成第二个 mod。
- **加载期 `$.noun.event` 只在本 mod 内同步派发**：跨 mod 转发从加载完成后的帧开始（避免加载顺序依赖）。
- **`$.turn.abort` 的桌面口子只在钩子内**：按钮/命令事件没有会话上下文，server 不提供收轮目标（TUI 单轮，任意回调都能收）。
- **readline `chat` 面只派发 `session.start`**：`turn.start` / `turn.complete` / `prompt.submit` 仍只在 TUI/桌面派发；
  提示词命令（commands/*.md）在 chat 面没有输入框，执行时明确拒绝并消费掉请求（不滞留、不假成功）。
- **提示词命令的交付依赖会话视图**：`$.prompt.*` 请求只由挂载了状态带（ModBand）的会话视图消费；
  在 empty/settings 等视图执行 CC 命令时，请求会留在 store（最多 32 条），回到会话视图才应用。
- **命令发现面**：TUI `/mods` 与桌面 Dock「命令」页签都已做（AC-36）；命令执行是同步的（最长 5s 阻塞）仍是已知边界。
- **命令执行是同步的**：一次 `runInContext` 最长 5s，期间 TUI 与 server 都被阻塞（Ctrl+C 也要等它回来）；
  真异步执行要等子进程隔离。
- **`$.clock` 只能在 `register` 里注册**：命令/交互/钩子里注册会明确报错（宿主只在加载期排定时器），
  不会静默吞掉配额。
- **热重载**：watch 插件目录、防抖 200ms 整批重建（复用同一 store，订阅者会看到版本推进）；`.daluo-store` 落盘不触发；
  递归监听不可用的平台退回只监听根目录（此时子目录内改动不触发，如实记）；失败保留旧实例；关闭后停止监听（AC-42）。
- **Svg 外链不保证被拦**：`<image href=…>` 会被编码进 data URL，靠 `img` 的 secure static 行为；
  编码后 data URL 最大可到 ~1.18MB（131072 字符 × 3），这是性能边界。
- **单字段上限**：`Text.text` / `Progress.label` / `Code.source` / `Link.label` ≤ 100k 字符，
  `Code.path` / `language` ≤ 1024，`Text.color` ≤ 256，`Link.href` ≤ 2048；状态带只留前 2 行、其余**计数**，
  不再 spread 整棵树的行（20 万行实测会把 store 打爆）。
- **同步加载**：启动时一次读盘 + 每个文件一次 esbuild `transform`（单文件 ms 级）+ 跑所有 mod（每个 100ms 预算）。坏 mod 多时会拖慢启动（最坏 N×100ms），
  没有并行/上限（如实记）。
- **验收面**：core 的 loader/store/sandbox/编译/钩子、CLI 的 frame/面板渲染、server 的装配/路由三层都有真数据判据；
  TUI 有**真 PTY e2e**（`tui-interactive-e2e`）。**没有**自动化「真 Electron 窗口」e2e——桌面端用
  `desktop:build` + CDP 截图为人工验收（2026-11-30 已做一次：右栏面板 + 点击回传）。
