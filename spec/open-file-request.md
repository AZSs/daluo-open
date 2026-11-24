# 模型主动请求打开文件（issue #89 的「打开通道」）

> **一句话**：模型在回复里说「看 `packages/x.ts:120`」时，给它一条**真正能让界面打开那个位置**的通道；
> 只发展示请求、**不读内容**（内容仍走 `read_file`，读动作留在日志里，符合「模型可见 ⟺ 已记录」）。

## 决策 1：工具 `open_file` 只发请求、不读文件

- 参数：`path`（工作区内；绝对路径或相对**会话当前工作目录**）+ 可选 `line`（1 起）。
- 行为：解析路径 → `isWithinDir(会话工作目录, 绝对)`（越界直接拒）→ `stat` 必须是**普通文件**（目录/不存在/不可读
  都返回可读错误）→ 通过 `界面请求通道` 发一条请求（`requestId` = `toolCallId`）。
- 返回值只说明「已请求界面打开 <path>（第 N 行）——本次不读取内容」，**绝不回文件内容**；没有 UI 订阅者
  （SDK/headless）时 **fail loud**（不是假装成功）。
- 权限：工具声明 `readOnly: true` + `pathScoped: true`（与 `read_file` 同一道路径策略；没有 `fileAccess`，
  因为它不碰文件门/去重/防陈旧）。声明 `uiRequest: true`，dispatch 负责注入通道。
- **相对路径随请求一起给**：工具顺手算 `相对路径`（会话工作目录相对、POSIX 分隔），`LiveHub` 转发为
  `ui.rel`。理由：Web 的 `/file?path=` **只收相对路径**，而客户端拿 workspace root 是异步的（实测非 git
  项目里 `facts.root` 没有、信号先到时预览被路径门拒）——相对路径在**发起方**算好，消费方零竞态。
  旧消费方忽略这个字段即可（`路径` 仍是权威绝对路径）。

## 决策 2：通道是**进程内**的界面请求流

`agent/interface-requests.ts` 的同款单例（同 `命令流` 的豁免语义：过程态、进程死即灭、**不进日志**；
「请求过展示」这件事由 `tool/result` 落日志）：

- `界面请求通道.打开文件({path, line?})`：绑定 `(toolCallId, 会话日志)`；返回 `false` = **没有任何 UI 订阅者**。
- `界面请求流().发布 / 订阅`：单向扇出；**不持有历史**（排队是会话级生命周期，归 `LiveHub`/TUI 自己）。

## 决策 3：Web 侧要排队、且**只展示一次**（目标会话不可见时不弹）

`/live` 是**按会话**订阅的（`?session=`）；目标会话没人看时，广播没有订阅者。所以：

- `LiveHub` 订阅界面请求流：能广播就广播 `{ ui: { kind: '打开文件', path, line?, requestId } }`；**不能就排队**
  （每会话上限 `界面请求待发上限` = 8，溢出丢最旧并累计）。
- `/live` 连上时 `取走界面请求(session)`：先补发 `{ uiDropped: n }`（如果有丢），再逐条补发 `ui` 帧，取走即删
  ——切回会话只展示一次；**多会话/切走时不弹**。
- 页面消费：`useThread` 把 `ui` 帧交给 App → App 打开 dock「文件」页签并复用 `openFileSignal{path,line}` 那条
  已落地的打开通道（Web 的行定位/高亮在 `spec/web-files.md` 的演进节）；`uiDropped` 走顶部提示（如实说丢了几条）。
- **不抢输入框焦点**：打开动作只切页签/选中文件，不 `focus()`；工具卡胶囊那种人点入口用 `mousedown` 阻止聚焦。

## 决策 4：TUI 侧自己订阅、自己开预览面

TUI 只有一个当前会话：订阅 `界面请求流()`，`会话` 等于当前会话文件才开预览面（否则不弹）；预览面形态与键位
见 `spec/tui.md` 的预览节（侧栏 + `Esc` 关闭回原视口，输入区仍可打字）。没有订阅者的 headless 场景由工具
按决策 1 fail loud。

## 边界（如实记）

- 请求是**过程态**：进程死/页面没连都收不到；`requestId` 只用于排查，不做去重展示（`LiveHub` 取走即删）。
- 队列溢出丢**最旧**的、并在补发时报 `uiDropped`；不重放历史、不做「补看」。
- 路径只按**会话工作目录**判定，不替代 `read_file` 的读取校验（展示与读取是两件事）；越界/非普通文件明确拒。
- `line` 只影响打开时的定位，不校验行号是否真实存在（文件可能被外部改；预览按窗口取，超出即只打开文件）。

## 判据

- `packages/core/test/agent/tools/open-file.test.ts`：工具五条（结构化请求、相对/越界/目录/不存在、无通道/无订阅者、
  进程内流扇出、真 `AgentRunner` 接线：请求带 `requestId`/会话路径/行号）。
- `packages/server/test/live.test.ts`：目标会话不可见时排队、连上 `/live` 补发且**只发一次**。
- `packages/web/test/liveFrames.test.ts`：`ui` 帧解析（路径/行号/坏形状）与 `uiDropped`。
- `spec/tools.md` 工具表新增 `open_file` 行（`check:tools-table` 对账）。
