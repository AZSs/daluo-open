# IM 渠道接入立项（`L-01`）

> 状态：**accepted（2026-11-29，立项 + 形态决策；不新增运行时行为）**。
> 本文只回答「接不接、按什么形态接、首片做到哪、三前置怎么定」，**不是「IM 已通」的凭证**——
> 现在能跑的是渠道契约 + POPO 一个真渠道；飞书/钉钉/企微仍是待实现。

## 用户故事

- 作为**已经在飞书群里干活的人**，我要**在群里 @ 大罗就把活派给它、结果回到同一个群**，以便**不用切回终端，也不用把结论再抄一遍**。
- 作为**要决定先接哪个平台的人**，我要**看到三个平台的取舍与触发条件**，以便**不为了「都支持」先铺三套一半的实现**。
- 作为**维护者**，我要**每个渠道都是一个插件、共用同一份渠道契约**，以便**加第四个渠道时不复制一遍路由/去重/会话映射**。

**独立测试**：`packages/core/test/scripts/im-channels-decision.test.ts` —— 解析本文并**核对它引用的路径真实存在**，
钉住三前置各有结论与落点、形态与被拒形态都有可判的触发条件、验收分成「确定性」与「冒烟」两栏。

## 验收场景

- AC-1：假设读「三前置」一节，当逐条检查身份、会话归属、权限边界，则每条都同时有「结论：」与「落点：」，且该节不含「待定」「后续再定」。
- AC-2：假设读「形态选择」一节，当检查被选形态与被拒形态，则两者都写明触发条件，且被拒形态的触发条件以「判据：」给出可核对的判法。
- AC-3：假设读「现状对照」，当核对它引用的三处实现，则每个路径**在磁盘上真实存在**；假设文档提到平台行为，则标了「未核实」或给出取源。
- AC-4：假设读「首片范围（飞书）」，当检查验收项，则**确定性判据**与**真实冒烟判据**分列两栏，冒烟项写明结论记在哪。
- AC-5：假设读「不做（明确否决）」，当检查每个否决项，则每条都写了理由（≥20 字且带「：」），不含「以后再说」。
- AC-6：假设读「平台事实取源」表，当逐行检查，则每行都有出处（`https://` 链接，或**本地已装 SDK 的类型路径**）
  与「官方已读 / 第三方转载 / 已装 SDK 类型」之一的状态，且「仍未核实的点」非空（没取到的必须列出来，不许假装已核实）。
- AC-7：假设装配时配置不合法，当 `apply`，则**不抛**（不炸整机装配），状态页可见「配置错误」且不建连接；假设连接已发起，
  则状态页的连接态从「连接中」变为「就绪」或「错误（带最后错误）」，不把「已发起」说成「已连上」；假设绑定目录读不出来，
  则状态页报「失败」+ 原因，不静默当成空表。
- AC-8：假设同一事件重推，当经桥，则按**事件 id** 去重（没有事件 id 才回落消息 id），只处理一次。

## Problem Statement

`spec/channel.md` 已把「第二种渠道」定成契约为先：**首片只做契约 + 假渠道端到端 + POPO 的类型/发送适配**，
并明写「飞书/钉钉按 `L-01` 单独排」。所以 L-01 不是从零开始，而是**在既有契约上接第一个企业 IM**。

**先纠正两处事实**（2026-11-29 核对，都是我先写错又核出来的）：

1. `G5-14` 是**远端执行**的历史裁定（凭证/日志归属/沙箱边界），属 `L-02`，**与 L-01 无关**。
   L-01 自己的三前置是 IM 场景的等价问题：**谁的身份在跑、会话算谁的、群里谁能触发写操作**。
2. **POPO 没有访问控制**：`spec/channel.md:93` 明写「不做 webhook / 图片 / 文件 / **访问控制**」，
   `PopoConfig`（`packages/plugin-popo-channel/src/config.ts:33-48`）也没有白名单字段。
   所以「白名单」不是「与 POPO 同款」，而是 **L-01 首次引入**，且必须同批推翻 `channel.md` 的那条非目标。

## 现状对照

以下路径都已核对存在（决策测试会再查一次，防「引用幻影」）：

| 可复用面 | 落点 | 它给了什么 |
|---|---|---|
| 渠道契约与路由 | `packages/channel/src/index.ts` | `ChannelInbound` / `ChannelAdapter` / `ChannelBinding` / `BindingStore` / `chatKeyOf` / `DedupeWindow` / `SerialQueues` / `dispatch` |
| 真 IM 先例（插件） | `packages/plugin-popo-channel/src` | STOMP 长连接、加解密、状态页（`pluginPage`）、实例锁——证明「插件 + 适配器」能承载真 IM |
| POPO 的审批转发 | `packages/plugin-popo-channel/src/bridge.ts:149-188` | **它已经在 IM 里做文字审批**（回编号或「允许/拒绝」）——这条影响前置 3 的取舍 |
| 「问文档」能力 | `spec/doc-retrieval.md`（`docs_search`，AC-1..16） | IM 里最常见的问题就是「文档里怎么规定的」 |

## 三前置

### 前置 1：身份——**IM 用户 ≠ 宿主操作员**，首片只做「一对一白名单」

结论：首片只允许**一个平台用户 id**（操作员本人）触发；其余人发消息一律**拒绝并回投原因**，不进会话。
白名单是**新能力**：`allowFrom` 是 L-01 首次加进渠道插件配置的字段，并且**必须同时声明 id 口径**
（`allowFromIdType: open_id | user_id | union_id`）——事件里三种 id 可能同时存在，
口径写错会「配了却不生效」（不报错、只表现为 bot 没反应），所以配置期就按 id 形态 fail loud。
多用户/多租户属 `L-03`，本片不做。

落点：`packages/plugin-feishu-channel/src/config.ts` 的 `allowFrom` + `allowFromIdType`；拒绝路径走适配器自己的 `send`，
**不进入会话**（不在 `ChannelInbound` 里"带个标记"让下游拒——那会让拒掉的消息也进路由器）。

### 前置 2：会话归属——**一个群 = 一个绑定会话**，绑定是「进程外运行态」

结论：`chatKeyOf(conversationType, conversationId)` → `sessionFile` 的绑定落 **用户级**
`<userConfigDir>/feishu-channel-bindings/<key>.json`（与 POPO 的 state 同层，
`packages/plugin-popo-channel/src/state.ts:2,38`），**一键一文件**，**不进事件日志**。

为什么不是一个整表 JSON：本仓明确存在同一台机器跑多个 daluo 进程装载插件的场景（POPO 为此有实例锁）。
整表方案的 `put` 是「读旧快照 → 覆盖写整份」，两个进程各持旧快照写回时后写者会覆盖先写者的新键。
一键一文件后不同群天然互不影响，不需要跨进程锁。保留上限：`最多会话`（缺省 16，按 `lastUsedAt` 淘汰最旧）。

作用域选用户级而不是 `.daluo/`（项目级）的理由：同一个群在不同 cwd 启动不该变成两个会话。

归类（按 `CLAUDE.md` 原则 1 的豁免口径）：**进程外运行态**——非会话真相、进程死即失效需重建、可丢弃，
且**不能从日志重建**（事件日志里没有「群→会话」这条线）。所以它不是「可重建派生态」，不得拿「反正派生」当理由不持久化。

落点：绑定文件由渠道插件读写；状态页直接读**插件自己的 state 文件**——`BindingStore`（`packages/channel/src/index.ts:51-56`）
只有 `get/put/remove`，没有枚举，别为了状态页去改契约。

### 前置 3：权限边界——**首片 fail-closed，并新写一条「拒绝回投」**

结论：**首片不走 IM 审批**。需要审批/确认的操作 → fail closed（拒），并把「需在本机批准」**新写一条**
`adapter.send` 回投到群。

这条与 POPO 的现状**不同**，要写清楚为什么：POPO 已经在 IM 里做文字审批转发（`bridge.ts:149-188`，回编号/「允许/拒绝」）。
首片不跟它对齐，理由是**最小面 + 安全优先**：IM 文字答复无法证明「点的人就是操作员」（白名单只保证「消息来自操作员」，
不保证「中途没有被转发/代答」），而审批是写操作的最后一道闸。等 `L-03` 的身份体系落地再统一两条渠道的审批口径。

**承认这是新代码**：`ChannelRunInput`（`packages/channel/src/index.ts:133-143`）目前只有 `sessionFile/text/inbound`，
没有 ask 通道；fail-closed 的真实行为是给**模型**回一条 tool error（`permission-ask-flow.ts:83-85`），
**不会调用 `adapter.send`**。所以「把拒绝原因送到群」需要新写，不是「现有路径直接覆盖」。

落点：**不给插件读日志、也不让它反猜文案**——服务端在 `/chat` 响应里回一个结构化字段
`deniedWithoutChannel`（本轮被「无交互通道」fail-safe 拒掉的次数，缺省不出现 = 零行为变化），
插件据它 `send` 一条固定文案回群。计数与识别都在服务端，标记常量单点在
`packages/core/src/agent/denial.ts`（`无通道拒绝标记` / `是无通道拒绝`），产出方
`permission-ask-flow.ts` 也引用它。

## 形态选择

**选：插件 + `ChannelAdapter`，首片只做飞书长连接，且长连接走官方 Node SDK。**

取源后有一条改变设计的硬事实：**长连接不是公开协议，是飞书 SDK 内提供的能力**
（`@larksuiteoapi/node-sdk` ≥ 1.24.0 的 `WSClient` + `EventDispatcher`，见「平台事实取源」）。
所以「自己实现长连接」没有可依据的协议文档，代价是一个外部依赖换成几周逆向——首片接受这个依赖
（2026-11-29 用户同意后已落地：`packages/plugin-feishu-channel` 依赖 `@larksuiteoapi/node-sdk@^1.66.0`）。

代价与边界（都要写清，别当没发生）：

- **这是本仓第一个外部运行时依赖**。POPO 的 STOMP 是自写的（`packages/plugin-popo-channel/src/stomp.ts`），
  因为那条协议有公开规范；飞书长连接没有，性质不同。
- **SDK 只用在长连接**：`WSClient` 的 `start()/close()` + `EventDispatcher.register` + `onError/onReady`。
  **发送面不碰 SDK**：换 `tenant_access_token` 与 `POST /open-apis/im/v1/messages` 两条 HTTP 自己发
  （token 缓存、失效清理、超长按 UTF-8 字节分片都归我们；这样发送面能完全注入地测）。
  不用它的卡片构造器与缓存实现。
- **3 秒 handler 限制**：SDK 回调里**只做入队**（`ChannelInbound` 一产出就返回），
  run 在后台跑、跑完另发一条消息。回调里 await 一轮对话 = 必然触发超时重推。
- **集群模式不广播**：同一 app 多个客户端随机一个收到事件。**首片不处理多进程**：同机跑多个 daluo 进程时，
  事件会随机落到某一个进程、各进程的串行队列与去重窗口互不相通（POPO 为此有实例锁，飞书首片**没有**）。
  这是**已知边界**，触发条件：真出现「同一台机多个 daluo 进程都要收飞书消息」⇒ 接实例锁（抢到锁的进程才 `start()`）。

- 每个平台一个插件包（`packages/plugin-<platform>-channel`），实现 `ChannelAdapter.send` + 把平台事件转成 `ChannelInbound`；
- 路由、去重、串行、会话映射复用 `@daluo/channel`；
- **首片只走飞书长连接（WebSocket）事件订阅**；**webhook 不做**——理由见「不做」。

**群触发闸**（防「操作员在群里跟同事说话被逐句当 prompt」）：`groupTrigger` 三档，**缺省 `prefix`**
（群消息以 `triggerPrefix`（缺省「大罗」）开头才算，触发词从 prompt 里剥掉）；`mention` 档按
`mentions[].id.<allowFromIdType>` 对 `botOpenId` 判定（需配置 `botOpenId`，缺则 fail loud）；
`all` 档全放（自担误触发风险）。**私聊不设闸**。

补充取源：`mentions[].id` 含 `open_id/user_id/union_id`，这是**已装 SDK 的类型**
（`@larksuiteoapi/node-sdk` 的 `EventHandles['im.message.receive_v1']`），不再是「没有可靠证据」；
早先「只写了 key」的说法来自第三方转载，已被 SDK 类型推翻。

**被拒形态：每个平台各写一套 server 入口（自带 HTTP 回调路由/会话管理）。**
重开触发条件——判据：接一个新平台时逐字段对照，若出现①需要**插件自己注册 HTTP 路由**（webhook 形态），
或②需要维护**跨事件状态机**才能产出 `ChannelInbound`，则先量这份差异再决定；否则维持插件形态。

### 装配（2026-11-29 落地）

`apply(ctx, config, 依赖?)`：坏配置**直接抛**（fail loud）；`enabled:false` 不建连接；
启动时把长连接事件交给桥；状态页（`ctx.pluginPage.json`）读**自己的绑定目录**列「哪个群连着哪个会话」；
返回的 dispose 幂等（关连接 + 注销状态页）。依赖（发送器/客户端/长连接/绑定）全部可注入，测试不碰网络。

## 首片范围（飞书）

为什么先飞书：企业内最常见；与 POPO 的「长连接 + 消息事件」形状最接近。字段已按「平台事实取源」表取源，
**标了「第三方转载」的仍要在真机联调时复核一次**。

### 确定性命中（进 vitest，可反复跑）

1. **白名单**：`allowFrom` 为空 ⇒ 配置错误（不建连）；发消息的人不在列表 ⇒ **不进会话**，且回投一条拒绝文案（假 transport 断言）。
2. **会话映射**：两个群 → 两个 `sessionFile`；同群连续两轮 → 同一个 `sessionFile`（绑定真落盘、重开进程可读回）。
3. **去重**：同一 **`event_id`** 连投两次 ⇒ 只处理一次（没有 `event_id` 才回落 `message_id`）。**边界**：窗口是**进程内**的，
   重启后失效——重投会再处理一次，不假装平台级幂等。
4. **审批 fail-closed**：需要审批的调用 ⇒ 该轮以拒绝收尾、**命令真的没执行**（事件日志可查），
   且群里收到一条「需在本机批准」的 `send`（假 transport 断言）。
5. **配置非法**：缺字段 / 形态不对 ⇒ **不炸整机装配**（`apply` 不抛），状态页可见「配置错误」且不建连接。
6. **桥**：白名单外的人发消息 ⇒ 拒并回投，且**不调 `/chat`、不建绑定**；正常回合 ⇒ 回投 `reply` 并把
   `logFile` 落成续跑键（第二轮把它原样传回）；`/chat` 失败 ⇒ 把可读原因回投到群并上抛。
7. **审批回投**：`/chat` 报 `deniedWithoutChannel > 0` ⇒ 群里先看到「需在本机批准」再看到回复。
8. **装配**：`enabled:false` 不建连且状态页可见「已关闭」；连接态从「连接中」变为「就绪」或「错误（带最后错误）」
   （不把「已发起」说成「已连上」）；状态页列出绑定；`dispose` 幂等。
9. **发送面**：token 只换一次、过期/失效时重取；空文本不发；超长按 **UTF-8 字形簇**分片（不切坏多字节/ZWJ emoji）；非 2xx 抛。

### 真实冒烟（`*.smoke.test.ts`，非确定，结论记 `TODO.md`）

10. 真飞书群里发「大罗 跑一下 check」（带触发词）→ 一轮真对话（真 LLM）→ 回复回到同一个群；结论（群名/时间/是否取到发送者 id）记进 `TODO.md` 的 `L-01` 行。

## 真机验收记录（2026-11-30，私聊）

背景：应用最初建在**豆包账号**下（`cli_ab866d3a3b7a1ccf`），凭证配对正确但 `tenant_access_token` 恒返回
`21001 Access denied due to platform policy`（第三方已知限制：豆包账号可建/发应用，但拿不到 tenant token）。
改用普通账号的新应用后一次通过。**这是账号级限制，不是代码问题**，记在这里免得后人重踩。

| 项 | 值 |
|---|---|
| 应用 / 机器人 | `cli_ab866e9d01f85d1c`，机器人名「杰克」，`bot.open_id = ou_42fde61e4ee567f6df8b895e3d5eda38` |
| 会话 | 私聊 `oc_f6f51d8e596c4a0f8f3a2317218b1deb`；操作员 `ou_ab82d05186b23b4b1920a1dc3b587197` |
| 装配 | 产品进程经 `~/.config/daluo/plugins.ts` 加载插件包（`{id, name: 绝对路径, config}`），`/plugins` 显示 `active` |
| 连接 | 状态页 `连接态: 就绪`（长连接由产品进程持有） |
| 单轮 | 「用一句话介绍你自己」→ 真 LLM 回复 → 回复回到同一会话（消息接口拉取可见两条） |
| 多轮 | 「记住，我的代号是 AB12」→「我的代号是什么？」→ 答 `AB12`；两轮同一个 `sessionFile`（绑定复用） |
| 持久化 | `~/.config/daluo/feishu-channel-bindings/direct%3Aoc_f6f51….json` 真落盘 |

**真机暴露的缺陷（已修）**：飞书在「列表 / 引用 / 带格式」输入时发 `message_type: 'post'`（富文本），
首版只认 `text`，于是**静默忽略**——用户看到的是"发了没反应"。修复见 `postmortem/0016-*.md`；
状态页同时加了 `计数 {收到,忽略,失败,回复}`，让"静默丢弃"这件事**可见**。

**未验**：群聊（未把机器人加进测试群；`groupTrigger: mention` 需要群内 @）、审批回投的真机形态（需要一次被策略拦下的操作）。

## 后续渠道

| 渠道 | 状态 | 重开触发条件 |
|---|---|---|
| 钉钉 | 未开始 | 飞书首片跑通，且 `ChannelAdapter` 无需改动即可承载（否则先改契约再排） |
| 企微 | 未开始 | 同上；另需确认其「应用消息 vs 群机器人」两条路径各自的事件形状 |
| 其它（Slack/Discord…） | 不做 | 出现真实用户需求，且能复用现有契约 |

## 平台事实取源（2026-11-29）

每条都带出处；**「状态」列是这条的取证强度**，不是装饰——第三方转载的条目在真机联调时要复核。

| 事实 | 值 | 来源 | 状态 |
|---|---|---|---|
| 长连接是 SDK 能力 | `@larksuiteoapi/node-sdk` ≥ 1.24.0：`WSClient({appId,appSecret})` + `start({eventDispatcher})`，SDK 内做鉴权与加密 | https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/handling-events | 官方已读 |
| 长连接使用限制 | 仅企业自建应用；**handler 必须 3 秒内完成且不抛**否则超时重推；每应用 ≤50 连接；集群模式不广播（随机一个客户端收） | https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/long-connection-mode | 官方已读 |
| webhook 方式的前置 | 需公网可访问地址；配置地址时平台推 `challenge`，须 1 秒内原样返回；可开加密推送（AESCipher） | https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/handling-events | 官方已读 |
| v2 事件信封 | `schema:"2.0"`；`header.{event_id, event_type, create_time, token, tenant_key}`；业务数据在 `event` | https://github.com/jasonqwj/feishu_api_docs/blob/090a5e8f8e20bb98c80207a6fc24c6bbbd8bce1c/doc/doc-1940243.md | 第三方转载，未在官方页确认 |
| 接收消息事件字段 | `im.message.receive_v1`；`event.message.{message_id, chat_id, chat_type, content, mentions[], create_time}`；`chat_type` ∈ `p2p` / `group` / `topic_group`；`content` 是 JSON **字符串** | https://share.apifox.cn/apidoc/docs-site/532425/doc-1945610 | 第三方转载，未在官方页确认 |
| 发送消息接口 | `POST /open-apis/im/v1/messages?receive_id_type=chat_id`，体 `{receive_id, msg_type:"text", content:"{\"text\":\"…\"}"}` | https://open.larksuite.com/document/server-docs/im-v1/message/create | 官方已读（Lark 国际站同构） |
| 发送限频 | 向同一用户 5 QPS；向同一群组**群内机器人共享** 5 QPS | https://open.larksuite.com/document/server-docs/im-v1/message/create | 官方已读（Lark 国际站同构） |
| 文本长度上限 | text 请求体 ≤ 150 KB（超限错误码 230025）；post/interactive ≤ 30 KB | https://github.com/riba2534/feishu-cli/blob/a7bb5c905064062576080382e0bc4cc339871c53/skills/feishu-cli-messaging/references/workflows/msg/references/message_content.md | 第三方转载，未在官方页确认 |
| **`EventDispatcher` handler 入参是拍平对象** | `header`/`event` 的字段合并到顶层（`event_type`/`event_id`/`create_time`/`sender`/`message`），没有 `schema`/`header`/`event` 包裹 | 安装版 `@larksuiteoapi/node-sdk` 的 `types/index.d.ts`（`EventHandles['im.message.receive_v1']`） | 已装 SDK 类型（比文档更硬） |

**仍未核实的点**（实现时逐条确认，不许按猜测写死）：

- 「被 @ 的机器人」在 `mentions[]` 里的判定方式（`key` 是否含自身 app 信息、还是 `id` 里带机器人 id）——
  第三方转载只写了 `mentions[].key`，**不足以判定"是否 @ 的是我"**。
- 长连接断开后的重连退避与「重推窗口」具体时长（只知道 3 秒超时会重推）。
- 换 tenant token 的接口与字段（实现按公开惯例写：`POST /open-apis/auth/v3/tenant_access_token/internal`，
  `expire` 按秒；**未取源**，联调时复核）。
- token 失效错误码（实现按 `99991663` / `99991661` 清缓存；**无出处**，联调时复核）。

## 不做（明确否决）

- **webhook 形态**：`ChannelAdapter` 只有 `send/connect/close`，没有入站推送接口；走 webhook 意味着插件要自己注册
  HTTP 路由（正是本片否决的「每平台一个 server」）。重开条件见「形态选择」的判据。
- **IM 内的富文本卡片与交互按钮**：按钮点击的鉴权面不可信（谁点的、点了算谁），等 `L-03` 的身份体系落地再谈。
- **IM 内文字审批（与 POPO 对齐）**：见前置 3，首片故意不跟；理由是无法证明答复人就是操作员。
- **多租户**（`L-03`）：首片一对一白名单，一个宿主操作员。
- **把渠道绑定写进事件日志**：它不可从日志重建，进日志会让「会话真相」多一条不属于会话的线。

## 边界（如实记）

- **首片只证明「文本进出 + 白名单 + 会话映射 + 审批拒绝可见」**：语音、图片、文件、富文本都不在本片。
- **@ 过滤只在适配器内部**：`ChannelInbound` 不携带 mentions；因此「消息里 @ 了别的机器人」不会被下游知道。
- **平台重投以实测为准**：`messageId`/`event_id` 缺失的平台按契约的「不去重」语义如实记，不假装幂等。
