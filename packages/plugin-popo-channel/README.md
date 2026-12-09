# @daluo/plugin-popo-channel

把 **POPO 机器人**接成大罗的一条 IM 通道：在 POPO 里私聊机器人（或群里 @机器人）→ 大罗 Agent 处理 →
回复发回 POPO。移植自 `dsh-popo-channel@0.1.20`（MIT）。

> **当前进度（切片 3，2026-11-20）**：配置面 + 长连接 + 回合桥 + **会话指令（/help /new /stop /status）**
> + **审批/提问转发**都已落地；**webhook 回调、/model 等更多指令、图片/文件、访问控制**尚未做（见「已知限制」）。
> 转换车道与切片计划见 `spec/dsh-plugin-adaptation.md` / `.scratch/dsh-plugin-adaptation/README.md`。

## 能力

- **收消息**：POPO WebSocket 长连接（STOMP，无需公网回调）——握手链路为
  `POST token` → `POST onceToken/get` → `wss://…/stomp?auth_token=…` → `CONNECT` → `SUBSCRIBE`。
  断线按指数退避重连；同 `messageId` 去重；超过 30 分钟的旧消息丢弃。
- **跑回合**：入站文本 → 大罗 `POST /chat`（进程外桥；与产品同一套工具/策略/日志）→ 拿 `reply + logFile`。
- **回消息**：`reply` 发回**原会话**（私聊回发送者、群回群），超 3000 字符按码点切片。
- **会话续跑**：POPO 会话 ↔ 大罗 `logFile` 的映射持久化在 `<userConfigDir>/popo-channel-state.json`，
  重启后同一 POPO 会话继续同一个大罗会话；超过 `maxChats`（缺省 16）淘汰最久未用的。
- **8 行设置**（大罗设置页 → 插件 → 插件设置，宿主渲染；密钥行不回显明文）。
- **会话指令**（只认列表里的词，`/Users/…` 这种路径不会被当命令）：`/help`、`/new`（开新会话；在途旧回合不会恢复旧绑定）、
  `/stop`（中断当前回合）、`/status`（当前会话/待确认项/是否在跑）。
- **审批/提问转发**：回合中途出现 `ask/requested`（权限确认或提问）时，经 `/events` 事件流看到 →
  把问题与编号选项推到 POPO → 用户的回复经 `/answer` 送回，回合继续。应答与命令**不进串行队列**
  （否则会自己把自己卡死）。服务器端的 ask 超时仍生效（超时按拒绝收尾）。
- **只读状态 JSON**：`GET /plugin-data/popo-channel/status.json`——阶段（`disabled`/`unconfigured`/
  `connecting`/`connected`/`reconnecting`/`error`）如实反映运行时；含连接状态、会话映射、最近错误；
  **不含凭据与消息正文**（`appKey` 只回头尾各 2 位遮罩）。

## 快速开始

```ts
// ~/.config/daluo/plugins.ts
export default [
  {
    id: 'popo-channel',
    name: '/absolute/path/to/daluo/packages/plugin-popo-channel/src/index.ts',
  },
]
```

1. 起大罗服务端（桥打它）：`daluo serve`（缺省 `http://127.0.0.1:3000`；端口改了就在
   「大罗服务基址」设置行里跟着改）。
2. 重启大罗 → 设置 → 插件 → 「插件设置」：填 `appKey` / `appSecret`（有加密事件再填 32 位 `aesKey`）。
   填齐凭据且总开关打开 ⇒ **自动建立长连接**（状态面变 `connected`）。
3. 在 POPO 里私聊机器人（或群里 @机器人）发一句话 ⇒ 大罗跑一轮 ⇒ 回复发回原会话。

> serve 设了 `DALUO_SERVE_TOKEN` 时，把 token 填进「大罗服务 token」行；本机 loopback 免 token 可留空。

状态面：

```bash
curl -s http://127.0.0.1:<port>/plugin-data/popo-channel/status.json | jq
```

```json
{
  "phase": "connected",
  "configured": true,
  "transport": "long-connection",
  "connection": { "state": "connected", "connected": true, "attempt": 0, "robotUid": "r-1", "lastError": "" },
  "lastError": "",
  "pending": 0,
  "chats": [{ "key": "1:u1@example.com", "chatId": "u1@example.com", "sessionType": 1, "logFile": "s-1.jsonl", "lastUsed": "2026-11-20T04:00:00.000Z" }],
  "config": { "appKeyMasked": "PO••••EY", "appKeySet": true, "appSecretSet": true, "aesKeySet": true, "aesKeyValid": true, "apiBaseUrl": "https://open.popo.example.com", "daluoBaseUrl": "http://127.0.0.1:3000", "daluoTokenSet": false },
  "note": "长连接已建立：POPO 私聊/群 @ 的消息会进大罗，回复发回原会话"
}
```

## 配置字段（持久化在 `<userConfigDir>/popo-channel.json`）

| 字段 | 类型 | 缺省 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | 总开关；关掉 = 断连（配置保留） |
| `transport` | `'long-connection' \| 'webhook'` | `'long-connection'` | 切片 2 只实现长连接；选 webhook 时**不会收消息**（状态面如实说） |
| `appKey` / `appSecret` | string | `''` | POPO 机器人凭证；缺一个就休眠（不报错） |
| `aesKey` | `''` 或 32 字符 | `''` | 事件加密（前 16 AES key、后 16 iv） |
| `apiBaseUrl` | http(s) 地址 | `https://open.popo.example.com` | POPO REST 基址 |
| `daluoBaseUrl` | http(s) 地址 | `http://127.0.0.1:3000` | 大罗 serve 基址（桥打 `/chat`） |
| `daluoToken` | string | `''` | serve 的 Bearer token（本机免 token 留空） |

配置写入：原子写 + `0600`、坏文件回退**不覆盖**；设置行送来的值严格校验（非法抛错），插件 `config`
里的值宽松合并（告警回退）。

## 与 dsh 版的差异（逐条）

| 面 | dsh 版（`dsh-popo-channel@0.1.20`） | 大罗版（本包） |
|---|---|---|
| 宿主配置 | schemastery `Config`（`volatile()` 字段 + profile patch 合并） | 插件自己的 `popo-channel.json` + 插件 `config` 缺省；设置行走 `pluginUi` |
| 凭据编辑 | 设置页 `settings.section` 的 React 表单（客户端 bundle） | `pluginUi` 的 `text` / `secret` 行（2026-11-20 扩，宿主渲染、不回显明文） |
| 面板 | 客户端 `client.js` 注册 `plugins.bundle.config` slot，5 秒轮询 `/popo/panel/status` | `pluginPage.json` 的 `status.json`（只读；大罗页面暂无插件详情页 slot） |
| HTTP 路由 | `webServer.register`（面板端点 + webhook 回调） | 面板走 `pluginPage.json`；webhook 回调**未接**（切片 3） |
| 会话模型 | 插件内嵌 agent（inject `agents`/`sessions`，preset/权限/指令全接管） | **进程外桥**：`POST /chat` 跑一轮，会话文件即大罗会话；指令/审批等未接 |
| 会话指令 | `/new /model /history /fork /use /stop /compact` 等 | **已接四个**：`/help` `/new` `/stop` `/status`；其余未实现 |
| 审批转发 | POPO 卡片 + 签名回调 | **已接**：`/events` 事件流 → POPO 文本 + 编号选项 → `/answer`；卡片模板未接 |
| 图片 / 文件消息 | 接收 + 下载交模型 | 收到非文本消息 ⇒ 回一句「暂时只处理文本」 |
| 访问控制（白名单） | 有（allow/deny senders、allow chats） | **未实现**（切片 4） |
| Agent 侧工具 | `popo_channel_status` / `popo_send_message` | **未实现**（切片 4，走 `pluginTools`） |
| 并发 | 出站全串行、通知合并 | **同一会话串行、不同会话并行**；无通知合并 |

**移植来源（MIT 溯源）**：切片 2 搬运了上游 `lib/popo-api.js`（token / onceToken / send-msg）、
`lib/popo-ws.js`（长连接状态机与去重）、`lib/stomp.js`（帧编解码）、`lib/popo-crypto.js`（AES 解密），
改写为 TS 并注入 `fetch` / `WebSocket` / 定时器（判据离线跑）；文件头注明上游来源，归属与许可见
`package.json` 的 `upstream`。

## 已知限制（如实记）

- **webhook 模式未接**：选它不会收消息（状态面显示 transport=webhook，但没有回调路由）。
- **审批转发是文本选项**：权限确认会把四个按钮压成编号文本（`1) 允许一次 …`），没有 e2e 卡片；
  **服务器端 ask 超时仍生效**——你在超时前没回，这一条按拒绝收尾（不会永远挂住）。
- **指令只有四个**：`/model`、`/history`、`/fork` 等仍是未实现（会被当普通文本发给 agent）。
- **非文本消息**只回一句提示，不下载/解析图片/文件/卡片。
- **回复不做 Markdown 转换**：按纯文本发送（上游的 rich_text 渲染在切片 3+）。
- **单轮超时 10 分钟**（`DaluoClient` 缺省）；超时按失败回 `⚠️ 处理失败：…`。
- 状态面里 `connection` 是运行时快照，不是持久化状态（重启后重新连接）。

## 测试

```bash
npx vitest run packages/plugin-popo-channel/test
```

56 例（11 个文件）：配置 7 / 状态 4 / 插件 7 / 真装配 3 / STOMP 4 / 事件解密 5 / POPO API 5 /
大罗客户端 3 / **桥 12** / 长连接 4 / **SSE 2**。判据全部离线（假 fetch、假 WebSocket、假定时器、
假事件流），不连真 POPO。

**真跑验收（2026-11-20 已做）**：POPO 私聊 → 长连接 → 大罗 `/chat` 真 LLM 跑一轮 → 回复发回 POPO
（会话映射 `1:<你的邮箱> → s-popo-…jsonl`，`lastError` 空）。切片 3 的指令与审批转发为离线判据验证，
下一次真跑可按上面步骤再核一遍（发 `/help`、`/status` 应直接得到命令回执）。
