# @daluo/plugin-popo-channel

把 **POPO 机器人**接成大罗的一条 IM 通道：在 POPO 里私聊机器人（或群里 @机器人）→ 大罗 Agent 处理 →
回复发回 POPO。移植自 `dsh-popo-channel@0.1.20`（MIT）。

> **当前是切片 1（2026-11-20）：只做配置与状态面。** 传输（长连接 / HTTP 回调）尚未接入——
> 通道不会收消息也不会回复。阶段字段如实写 `config-only`，状态面不假装已连接。
> 转换车道与切片计划见 `spec/dsh-plugin-adaptation.md` / `.scratch/dsh-plugin-adaptation/README.md`。

## 能力（切片 1）

- **6 行设置**（大罗设置页 → 插件 → 插件设置，宿主渲染）：
  总开关 / 收消息方式 / `appKey` / `appSecret`（密钥行，不回显明文）/ `aesKey`（密钥行）/ REST 基址。
- **只读状态 JSON**：`GET /plugin-data/popo-channel/status.json`
  （`pluginPage.json` 接缝；不含凭据与消息正文，`appKey` 只给头 2 位 + 尾 2 位的遮罩）。
- **配置自己存**：`<userConfigDir>/popo-channel.json`（XDG 规则，原子写 + `0600`；坏文件回退不覆盖）。
  凭据不进大罗 `settings.json`（`spec/plugin-ui.md` Out of Scope 7：宿主不替插件存值）。

## 快速开始

在 `~/.config/daluo/plugins.ts` 里加一条（绝对路径最稳）：

```ts
export default [
  {
    id: 'popo-channel',
    name: '/absolute/path/to/daluo/packages/plugin-popo-channel/src/index.ts',
    config: {
      // 可选：插件 config 只作「缺省值」，非法字段告警回退，不影响装载
      // transport: 'long-connection',
      // apiBaseUrl: 'https://open.popo.example.com',
    },
  },
]
```

重启大罗 → 设置 → 插件 → 「插件设置」里填 `appKey` / `appSecret`。状态面：

```bash
curl -s http://127.0.0.1:<port>/plugin-data/popo-channel/status.json | jq
```

```json
{
  "generatedAt": "2026-11-20T04:00:00.000Z",
  "phase": "config-only",
  "enabled": true,
  "configured": true,
  "transport": "long-connection",
  "connection": null,
  "lastError": null,
  "webhookPath": "",
  "chats": [],
  "config": {
    "appKeyMasked": "PO••••EY",
    "appKeySet": true,
    "appSecretSet": true,
    "aesKeySet": false,
    "aesKeyValid": false,
    "apiBaseUrl": "https://open.popo.example.com"
  },
  "note": "切片 1：只做配置与状态面；传输（长连接/HTTP 回调）尚未接入，通道不会收消息也不会回复。"
}
```

## 与 dsh 版的差异（逐条）

| 面 | dsh 版（`dsh-popo-channel@0.1.20`） | 大罗版（本包，切片 1） |
|---|---|---|
| 宿主配置 | schemastery `Config`（`volatile()` 字段 + profile patch 合并） | 插件自己的 `popo-channel.json` + 插件 `config` 缺省；设置行走 `pluginUi` |
| 凭据编辑 | 设置页 `settings.section` 的 React 表单（客户端 bundle） | `pluginUi` 的 `text` / `secret` 行（2026-11-20 扩，宿主渲染、不回显明文） |
| 面板 | 客户端 `client.js` 注册 `plugins.bundle.config` slot，5 秒轮询 `/popo/panel/status` | `pluginPage.json` 的 `status.json`（只读；大罗页面暂无插件详情页 slot） |
| HTTP 路由 | `webServer.register`（面板端点 + webhook 回调） | 走 `pluginPage.json`；webhook 回调在切片 2（需要 `pluginHost.routes` 或进程外桥） |
| 收消息 / 回消息 | 已实现（长连接 + REST 发送） | **未实现**（切片 2） |
| 会话管理（/new /model /history /fork /use…） | 已实现 | **未实现**（切片 3+） |
| 审批转发（POPO 卡片 + 签名回调） | 已实现 | **未实现**（切片 3） |
| Agent 侧工具（`popo_channel_status` / `popo_send_message`） | 已实现 | **未实现**（切片 4，走 `pluginTools`） |

**切片 1 没搬上游代码**：传输层（`lib/popo-api.js`、`popo-ws.js`、`stomp.js`、`outbox.js`、
`approval*.js`…）在切片 2 移植，届时按 `CLAUDE.md` 的 MIT 溯源规则保留上游头注、在
`package.json` 的 `upstream` 里记版本，并逐条写改写说明（先例：
`packages/plugin-boot-animation` 的 README 差异表）。

## 配置边界（切片 1 只持久化这 6 个字段）

| 字段 | 类型 | 缺省 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | 总开关；关掉 = 通道不启用（配置保留） |
| `transport` | `'long-connection' \| 'webhook'` | `'long-connection'` | 收消息方式 |
| `appKey` | string ≤256 | `''` | POPO 机器人凭证 |
| `appSecret` | string ≤1024 | `''` | 与 appKey 成对；状态面只报「已设置」 |
| `aesKey` | `''` 或恰好 32 字符 | `''` | 事件加密（前 16 AES key、后 16 iv） |
| `apiBaseUrl` | http(s) 绝对地址 ≤500 | `https://open.popo.example.com` | REST 基址 |

更细的长连接参数（WS 地址/path/query/destination）、webhook 路径/token、agent 参数、访问控制、
回复行为、审批、图片/文件——**切片 2 起按真实需要逐项加**，不先铺一张全量表
（同 `spec/dsh-plugin-adaptation.md` 决策 4：不先造大而空的接缝）。

## 测试

```bash
npx vitest run packages/plugin-popo-channel/test
```

- `config.test.ts`：XDG 规则 / strict 与 lenient 合并 / 原子写 0600 / 坏文件不覆盖 / store 串行落盘；
- `status.test.ts`：遮罩、`configured` 判据、`webhookPath`、**状态 JSON 搜不到明文**；
- `plugin.test.ts`：假 ctx 的注册面（1 JSON + 6 行）、行 get/set 真落盘、注册失败整体回滚、disposer 幂等；
- `seam.integration.test.ts`：**真 `assembleDecisionContext`** 装载（真注册表 + 审计），
  以及「经真注册表写凭据 ⇒ 落盘 0600 / 状态 configured / 明文不出现在状态 JSON」。

## 移植来源与许可

- 上游：`dsh-popo-channel@0.1.20`，MIT License；本机安装版（`~/dsh-plugins/dsh-popo-channel`）。
  **上游 package.json 未声明作者与仓库**，故 `upstream.url` 为 `null`；转换前需向上游确认归属。
- 本包：MIT License。切片 1 是**按上游配置语义重写**的宿主半（未复制源码）；切片 2 起搬运上游
  `lib/*` 时保留 MIT 头注与改写说明，并在 `upstream.note` 记录范围。
