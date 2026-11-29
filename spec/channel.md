# 渠道契约（`V-05`，IM 前置）

> 状态：**accepted（2026-11-29）**。把 POPO 插件里已经跑通的渠道语义抽成**与 IM 平台无关的契约**，
> 让第二种渠道（飞书/钉钉/企微）不再复制一遍。**首片只做契约 + 假渠道端到端 + POPO 的类型/发送适配**；
> POPO 的传输与命令/审批内部本轮**不改**（行为零回退优先）。

## 用户故事

- 作为**要接第二种 IM 平台的人**，我要**按一份与平台无关的契约实现适配器**，以便**不用再写一遍会话映射、去重、串行与重连**。
- 作为**维护 POPO 通道的人**，我要**让现有实现的发送面真的走这份契约**，以便**契约不是纸上空文、而有一个真实现钉住**。

## 验收场景

- AC-1：假设 `@daluo/channel` 只导出类型与纯函数，当检查其运行时依赖，则除 `node:` 外为零，且 `import type` 可被擦除直跑。
- AC-2：假设一个假渠道实现 `ChannelAdapter`，当一条入站消息经 `ChannelRouter`，则它映射到稳定会话文件、跑一轮、回复发回原会话；同一 `messageId` 重复投递只跑一次。
- AC-3：假设同一会话两条消息同时到达，当 router 处理，则它们串行执行；标记为控制类的消息不排队（回合跑着也能执行）。
- AC-4：假设 POPO 的**发送面真接线**到契约（`apply` 的回复路径经 `PopoChannelAdapter.send`），当跑既有 POPO 判据，则全部保持绿（行为零回退）；入站**仍是 POPO 自己的 `InboundMessage`**，未迁。

## Problem Statement

`packages/plugin-popo-channel` 已经把渠道该有的语义跑通了：入站事件解析、`chatKey → logFile` 持久化映射、
会话指令（`/help` `/new` `/stop` `/status`）、审批/提问转发、串行队列、跨进程实例锁、断线重连。
但这些都在 POPO 的文件里、用 POPO 的类型表达。接第二种渠道时没有可实现的契约——
要么复制一遍（然后两份漂移），要么重写（丢掉已经踩过的坑）。

本仓的纪律是「一个事实一个家」：渠道语义应该只有一份契约，平台差异留在适配器里。

## 决策：新增零依赖包 `@daluo/channel`

**为什么是新包而不是 core**：`@daluo/core` 是 agent 内核；渠道是产品面，且插件包刻意不依赖宿主实现
（`plugin-popo-channel` 的「宿主接缝用结构类型」）。契约包只放**类型 + 纯函数**，零运行时依赖，
任何适配器（含第三方）都可以只依赖它。

**层序**：`layerOrder` 中排在 `protocol` 之后、`cordis` 之前（同为基座层）。`plugin-popo-channel`
首次出现在层序里（它开始有 `@daluo/channel` 的类型依赖），排在 `cli` 之后。

**零运行时依赖**：与 `@daluo/protocol` 同款（`node:` 之外不 import）。类型被擦除后不改变 POPO 的运行时依赖面。

## 契约（首片）

```ts
// 入站：平台适配器负责把自己的事件解析成这个形状
interface ChannelInbound {
  channel: string                      // 'popo' | 'feishu' | …
  conversationId: string               // 平台会话 id（私聊/群）
  conversationType: 'direct' | 'group'
  senderId: string
  messageId?: string                   // 平台消息 id（有就用于去重）
  text: string
  receivedAt: string                   // ISO 8601
}

// 出站：适配器负责投递
interface ChannelAdapter {
  readonly name: string
  send(to: { conversationId: string; text: string }): Promise<void>
  // 可选生命周期（connect/close 幂等由适配器自己保证；首片不要求实现）
  connect?(): Promise<void>
  close?(): void
}
```

路由（纯函数 + 显式存储注入，不自己碰文件）：

| 职责 | 契约 |
|---|---|
| 会话映射 | `BindingStore.get/put`：`chatKey → { sessionFile, lastUsedAt }`；**键格式可注入**（见下），**字段与 POPO 不兼容**（薄适配） |
| 去重 | `DedupeWindow(容量)`：`messageId` 见过就跳过；无 `messageId` 的平台不去重（如实记，不假装） |
| 串行 | 同一 `conversationId` 一条队列；控制类消息由调用方用 `isControl` 判定，**不排队** |
| 重连 | 契约只要求 `connect`/`close` 幂等；重试策略由适配器与宿主各自决定（POPO 已有） |

## 首片范围

- 新增 `packages/channel`：类型 + `chatKeyOf` + `DedupeWindow` + `SerialQueues`（纯内存，可测）。
- **键格式**：`chatKeyOf` 只是**默认派生**（`direct:id` / `group:id`），**不是与 POPO 的 `1:id`/`3:id` 等价**；
  `ChannelRouter` 提供 `keyOf?(inbound)` 注入，平台保留自己的键函数（POPO 用它自己的 `chatKeyOf(sessionType, chatId)`）。
- **绑定存储**：`BindingStore` 的字段是 `sessionFile` / `lastUsedAt`；POPO 的 `ChatStateStore` 是
  `logFile` / `lastUsed` / `sessionType` ⇒ 迁移需要**薄字段适配**（改名 + 键用 `keyOf` 保留 `1:`/`3:`），
  **首片不做迁移**（spec 非目标）。
- 假渠道 e2e：一个内存 `ChannelAdapter` + 假 `run`，证明入站→映射→跑一轮→回复→去重→串行。
- POPO 适配：**发送面真接线**——`apply` 里构造 `PopoChannelAdapter`，`PopoBridge.sendText` 依赖改为
  `adapter.send({ conversationId: receiver, text: content })`（映射与改动前逐字一致）；**不改** bridge 的
  命令/审批/队列内部；**入站类型不迁**，仍是 POPO 自己的 `InboundMessage`（契约的 `ChannelInbound` 首片只被假渠道用）。

## 非目标（首片）

- **不做第二种渠道的完整实现**：先有契约与一个假实现；飞书/钉钉按 `L-01` 单独排。
- **不迁 POPO 的串行/去重/锁内部**：它们已经有判据，迁过来只会制造回归面；等第二种渠道证明契约够用再迁。
- **不迁 POPO 的入站类型与状态映射**：入站仍是 `InboundMessage`；`ChatStateStore` 与 `BindingStore`
  的字段适配（`logFile ↔ sessionFile`、`lastUsed ↔ lastUsedAt`）留到迁移 bridge 时一起做。
- **控制消息是调用方的信任边界**：`isControl` 由调用方判定，router 不校验。已知边界（如实记、不修）：
  控制消息与普通消息共用去重窗口——同一 `messageId` 先普通后 control 会被去重吞掉。
- **不做 webhook / 图片 / 文件**：POPO 的既有限制保持不变。**访问控制由 `L-01` 接走**（2026-11-29：
  `spec/im-channels.md` 首次引入 `allowFrom`，本包不实现、也不改动 POPO 的既有行为）。
- **不改 POPO 的配置面与状态文件格式**：映射文件仍是 `popo-channel-state.json`，字段不变。
