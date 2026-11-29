# @daluo/plugin-feishu-channel

飞书 IM 渠道（`L-01` 首片）：长连接收消息 → `ChannelInbound` → 大罗 `/chat` 跑回合 → 回复发回飞书。
设计与三前置见 `spec/im-channels.md`。

## 边界（如实记）

- **只接文本消息**，不处理图片/文件/富文本卡片。
- **群里缺省要触发词**（`groupTrigger: 'prefix'`，缺省前缀 `大罗`）：白名单用户在群里的正常对话不该逐句变成 prompt。
  私聊不设闸。也可配 `mention`（需 `botOpenId`）或 `all`（自担误触发风险）。
- **访问控制是首次引入的**（`allowFrom` + `allowFromIdType`）：POPO 没有访问控制。口径不一致会「配了却不生效」，
  所以配置期就按 id 形态 fail loud。
- **长连接走官方 SDK**（`@larksuiteoapi/node-sdk`）：长连接不是公开协议，只能走 SDK。本仓**唯一外部运行时依赖**，
  用面限定在 `WSClient` 的 `start/close`、`EventDispatcher.register`、`Client.im.v1.message.create`。
- **handler 必须 3 秒内返回**（平台硬限制）：回调里只入队，绝不 await 一轮对话；运行时也会拒绝返回 Promise 的处理器。
- **会话绑定**落 `<userConfigDir>/feishu-channel-bindings/<key>.json`（一键一文件，多进程各写各的不会互相覆盖）；
  它是「进程外运行态」：不进事件日志、可丢弃、不能从日志重建。

## 已做

- 事件 → `ChannelInbound`（SDK 拍平载荷，测试用 SDK 类型钉形状）
- 白名单（`allowFrom` + `allowFromIdType`）、群触发闸、一键一文件绑定
- `/chat` 桥：非白名单**不建绑定**直接拒并回投；正常回合回投 `reply` 并落续跑键；
  失败把可读原因回投到群并上抛
- 审批 fail-closed 回投：服务端 `/chat` 回 `deniedWithoutChannel`，群里先看到「需在本机批准」

## 未做（下一步）

插件入口与 CLI 装配、状态页、真机联调（真飞书群 + 真 LLM）。
