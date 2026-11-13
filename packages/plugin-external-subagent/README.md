# @daluo/plugin-external-subagent

把 **Codex / Claude Code 当作一次性子智能体**派给大罗：模型多出 `subagent_codex` 与
`subagent_claude_code` 两个工具，每次调用把一段自包含任务交给那个产品跑完，取回它的最终答案。

> 状态：实验性插件，默认不装。形态与纪律对齐 DSH 的
> `@deepseek-ai/dsh-subagent-codex` / `@deepseek-ai/dsh-subagent-claude-code`，实现走 CLI 子进程
> 而不是 SDK / app-server（理由见下）。

## 为什么是插件，不是内核能力

按本仓 2026-11-05 拍板的细化判据（`packages/lsp/src/index.ts:9-12`）：

> **plugin 只适合「纯工具形态、无宿主面消费」的能力。**

外部子智能体三条全不命中——没有 probe 要透出给宿主面、没有跨会话的 manager 要 close
（一次调用一个子进程，即用即弃）、不需要 doctor 直连探测。所以它是一个插件，`packages/core`
除了 `Tool.cwdScoped` 这一处通用注入缺口之外一行没改。

## 安装与启用

插件要能被大罗以路径装载，所以不发布到 npm 也可以直接用：

```ts
// daluo.plugins.ts（发现顺序：DALUO_PLUGINS_FILE > <cwd>/daluo.plugins.ts > ~/.config/daluo/plugins.ts）
export default [
  {
    id: 'external-subagent',
    name: '/绝对路径/packages/plugin-external-subagent/src/index.ts',
    config: {
      // 只装一个产品就写它；写 `false` 显式关掉
      claudeCode: {},
      // codex: { model: 'gpt-5-codex' },
      timeoutMs: 20 * 60_000,
    },
  },
]
```

用 env 装（**不带配置 ⇒ 两个产品都启用**，装了哪个就注册哪个）：

```sh
DALUO_PLUGINS=/绝对路径/packages/plugin-external-subagent/src/index.ts
```

两者**不能同时写**：同一个包装两次 ⇒ 工具撞名，装配期直接抛（这是 loader 的撞名闸，
不是本插件的行为）。

**PATH 上没有的产品不会被注册**，原因打一行 warn。工具面保持干净——不注册一个"一调就报未安装"
的假工具。

## 配置

| 字段 | 缺省 | 含义 |
|---|---|---|
| 整个 config | 不写 = 两个产品都启用 | `DALUO_PLUGINS` 那条 env 装不了 config，所以「不写」必须是「都能用」 |
| `claudeCode` / `codex` | 写了的才装 | 产品配置对象，或 `false` 显式关掉；给了对象之后没写的那个**不装** |
| `<产品>.toolName` | `subagent_claude_code` / `subagent_codex` | 工具名；与内置工具撞名会在装配期抛 |
| `<产品>.model` | 用用户自己的产品设置 | 产品**原生**模型名，原样传 |
| `<产品>.args` | `[]` | 追加在产品固定参数之后（逃生口，例如 `["--strict-mcp-config"]`） |
| `<产品>.env` | `{}` | 显式叠加在子进程环境上 |
| `<产品>.timeoutMs` | 30 分钟 | 墙钟上限；到点杀进程并按 `timeout` 结算 |

## 调用形状

```sh
# Claude Code
claude -p <task> --output-format stream-json --verbose --permission-mode dontAsk [--model X]

# Codex（刀 2，尚未落地）
codex exec --json [-m X] <task>
```

- **`--verbose` 不是可选的**：`--output-format stream-json` 在 `--print` 下不带它直接报错退出
  （实测 2.1.220）。
- **`dontAsk`**：非交互，未授权操作**直接拒绝**而不是弹一个没人能应答的提示。
- 不传 `--dangerously-skip-permissions`：那件只能由用户在自己的设置里开，插件不替用户开。
- `--output-format stream-json` 的**唯一终态**是 `type: "result"` 那一行；其余行（`system` /
  `assistant` / `user` / `stream_event`）含推理与工具活动，按纪律不进父会话。

## 纪律（与 DSH 逐条对齐，不自创）

- **一次运行 = 一个全新进程 + 一个轮次**，不续接、不池化、不恢复。
- **原生设置是权威**：不登录、不改 `~/.codex/config.toml`、不写 Claude settings，不加 `--bare`。
  用户自己的 `CLAUDE.md`、hooks、MCP、skills、agents 照常生效。
- **无人值守**：审批一律拒绝；没有人工交互通道。
- **只回最终答案**：推理、工具活动、stderr、用量、工作区差异都不进父会话。
- **失败给固定类别**：`limit` / `access-policy` / `service` / `transport` / `product-error` /
  `invalid-result` / `process` / `timeout` / `aborted`（另有探测面的 `not-installed` / `too-old`）。
  这些类别是给模型看的，**不含**路径、命令与产品内部标识。
- **子进程环境是白名单**：只放行进程基本运行面 + `ANTHROPIC_*` / `CLAUDE_*` / `OPENAI_*` /
  `CODEX_*` / `XDG_*` / `LC_*` / 代理。`DALUO_*` 整个前缀因此天然过不去。

## 已知边界（照实说，不假装覆盖）

1. **外部 agent 一旦跑起来，它内部做什么大罗管不了。** 大罗能管的只有两下：**要不要派它**
   （插件工具 `readOnly: false` + `external: true`，走 policy 的档位 gate，read-only / workspace
   档会问用户）与**跑多久**（`signal` 取消 + 墙钟上限）。它自己的权限模型、它自己写下的文件都不受
   本会话的 `file-gate` / `guardian` / 完成门约束。
2. **成本可能很高。** 产品会加载用户宿主的全部设置（MCP 工具定义、hooks、skills），这些全进子任务
   的输入 token。实测一次两字问答 input 约 28 万 token。想瘦身就配 `args: ["--strict-mcp-config"]`
   之类——但那是改产品自己的行为，本插件不替你选。
3. **任务文本走 argv。** 极长的任务（>100KB）可能撞命令行长度上限；这一版没做 stdin 通道。
4. **不支持流式进度。** 工具调用要等它整个跑完才返回；期间只有停顿看门狗层面的 liveness。
5. **没有续接。** 要接着做就再派一次，并把上一轮结果贴进新任务的上下文。

## 验证边界

| 项 | 状态 |
|---|---|
| 判据（`test/external-subagent.test.ts`） | 全绿，含真子进程边界（逐行、切片、取消、超时、无终态退出） |
| 真 `claude` 一次委派 | **已验**（2026-11-13，Claude Code 2.1.220）：`收到` 正常返回；同时证实产品会继承宿主 MCP/hooks |
| 按路径装配（`daluo.plugins.ts` 带 config） | **已验**：`assembleDecisionContext` 后工具面出现 `subagent_claude_code`，`readOnly:false` / `external:true` / `cwdScoped:true` |
| 按 env 装配（`DALUO_PLUGINS`，无 config） | **已验**：同上（这条正是「没配置 ⇒ 两个都启用」的来源） |
| 真 `codex` 一次委派 | **未验**——开发机上没有 `codex`。只验了"找不到 ⇒ `not-found` + 不注册"这条路径 |
| HTTP server 下 `opts.cwd` ≠ 进程 cwd | 靠 `Tool.cwdScoped` 注入，**未跑端到端** |

## 开发

```sh
npm test -- packages/plugin-external-subagent
```
