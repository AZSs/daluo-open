# 0015 皮肤设置分区整页白掉：渲染期用了未声明的状态

## Executive summary

桌面端点击「设置 → 皮肤」后，**界面整个消失，只剩插件挂的壁纸**。根因不是桌面载体，也不是皮肤 CSS：
皮肤插件的客户端组件在渲染第一行用了 `提示 === null`，而 `提示 / set提示` 从未声明——
React 渲染抛 `ReferenceError`，整棵树卸载；插件用原生 DOM 挂在 `body` 上的壁纸层不归 React 管，于是留在屏幕上。
修复是补一行状态声明；同时补了一条**真渲染**判据（假 React 直接渲染该组件），删掉声明即红。

## Impact

- 用户：皮肤设置分区完全不可用（打开即白屏），且从画面看像是「应用坏了」——实际会话/服务端/工作区数据都没受影响。
- 范围：凡是装了 `dsh-skin` 示例插件（`fixtures/plugins/dsh-skin-loader.ts`）的机器都会中；Web 端与桌面端**同**（与载体无关）。
- 持续时间：从 `67a21734` 起，到本次修复。

## Timeline

- 2026-11-27 13:00 前后，用户在桌面端点开「设置 → 皮肤」，窗口只剩壁纸、没有任何控件。`[证据缺失: 这是渲染进程里的未捕获异常，没有落到事件日志/服务端日志，截图由用户提供]`
- 引入提交给皮肤中心加了「验证完整性 / 全部更新」结果条，写入 `set提示(...)`，但状态声明漏了。`[证据: commit 67a21734]`
- 触发点：组件渲染时先求值 `提示 === null`，标识符不存在 ⇒ `ReferenceError: 提示 is not defined`，React 树卸载。`[证据: file fixtures/plugins/dsh-skin-client/client.js:291]`
- 修复：在 `SkinCenter` 的状态区补 `const [提示, set提示] = useState(null)`。`[证据: file fixtures/plugins/dsh-skin-client/client.js:165]`
- 补判据：用假 React 调 `apply` 拿到分区组件并渲染它；临时删掉状态声明 ⇒ 该判据红，报错原文 `提示 is not defined`。`[证据: file packages/web/test/skinClient.test.ts:49]`

## Root cause

客户端插件模块是**纯 JS**，且 `packages/web` 被仓根 `tsconfig` 排除、其中的客户端模块也不会被任何单测
`import`——`node --check` 只查语法，未声明标识符只能等运行时炸。这个组件此前没有任何「渲染得下去」的判据，
所以 `set提示` 只写了 setter、漏了 state 也一路绿到用户面前。

为什么症状是「整页白、只剩壁纸」：壁纸是插件用 `document.createElement('div')` 挂到 `body` 的（不归 React 管），
React 根一卸载，它自然还在——于是看起来像「皮肤把内容盖住了」，把人往 CSS 方向带。

## Guardrails added

- `packages/web/test/skinClient.test.ts`：假 React（`createElement` 记录 / `useState` 调初值 / `useEffect` 空）
  直接渲染插件注册的分区组件，断言不抛错且画出了「皮肤」标题。**红证**：删掉 `const [提示, set提示]` 后
  该用例红、报错 `提示 is not defined`；还原后绿。
- 判据落点选「渲染一次」而不是「扫源码有没有声明」：后者既能被注释背书，也验证不了组件真能跑。

## Lessons

- 语法检查与纯函数判据覆盖不到**渲染期**的未声明标识符；凡是往页面挂组件的客户端插件模块，
  至少要有一次「拿假 React 渲一次」的判据——成本十几行，能挡住整页白。
- 诊断「界面消失」时先分清**React 树还在不在**（DOM 里有没有 `#root` 子节点）再怀疑 CSS：
  这次壁纸层在 React 之外，正是它把方向带偏的。
