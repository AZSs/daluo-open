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

# Codex
codex exec <task> --json --skip-git-repo-check --color never --ephemeral -C <cwd> [-m X]
```

**Claude Code**

- **`--verbose` 不是可选的**：`--output-format stream-json` 在 `--print` 下不带它直接报错退出
  （实测 2.1.220）。
- **`dontAsk`**：非交互，未授权操作**直接拒绝**而不是弹一个没人能应答的提示。
- 不传 `--dangerously-skip-permissions`：那件只能由用户在自己的设置里开，插件不替用户开。
- `--output-format stream-json` 的**唯一终态**是 `type: "result"` 那一行；其余行（`system` /
  `assistant` / `user` / `stream_event`）含推理与工具活动，按纪律不进父会话。

**Codex**

- 任务走**位置参数**而不是 stdin（stdin 流式读入在某些版本上会挂住）。
- `--skip-git-repo-check`：任务目录不保证是 git 仓库；`--color never`：颜色在 `auto` 下由 tty 决定，
  而我们是管道，必须钉死，否则 ANSI 混进 JSONL 行。
- `--ephemeral`：不落会话文件。理由不是洁癖——本插件的契约明写「不能续接」，会话若还留在
  `~/.codex/sessions` 里，用户下次能在 Codex 里续上，那契约就是假的。该 flag 也把最低版本钉到
  0.168.0。
- **不传 `-s/--sandbox`**：沙箱策略与配置用用户自己的（`exec` 本来就非交互，不会挂在没人应答的
  确认上，所以不像 Claude 那边需要强制关提示）。要收紧就写 `args: ["-s", "read-only"]`。
- **退出码不参与判定**：只认终态事件 `turn.completed` / `turn.failed`。
  `item.completed{type:"error"}` **不是失败**——实测 Codex 会把「config.toml 里有废弃键」这种
  警告也发成 error item。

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
6. **产品自己跑不通，本插件也跑不通。** 例如 Codex 的 `wire_api` 只认 `responses`，自定义
   `base_url` 若不提供 `/responses` 就会 404 —— 这时本插件给 `product-error`（原文丢弃，因为里面有
   URL 与请求 id）。救法：用 `args` 逃生口，或者先把产品自己配通。
7. **版本下限只声明实测过的**：Claude Code 2.0.0、Codex 0.168.0。低于下限时报 `too-old` 并说清，
   而不是带着缺参数的神秘失败跑下去。
8. **Windows 上不支持 `.cmd`/`.bat` 形态。** npm 全局装的产品在 Windows 上只留一个 `.cmd` shim，
   而 Node 不能直接启动批处理；经 `shell: true` 启动等于把**任务文本**当命令行解析（一个 `&` 就是
   命令注入）。所以探测面就不列这类候选，真跑前也会明确拒。**救法**：用原生安装的 `.exe`，或走 WSL。
9. **计划模式下派不了。** 本插件工具声明 `external: true`，而 plan 期间外部工具一律被拒
   （`core/src/agent/policy.ts:402-404`，理由：「不改状态」不等于「不暴露数据」）。想拿它的
   **独立视角计划**就**先派、再进计划模式**；顺序反了会被拒，拒绝理由里写着下一步（先提交计划再调用）。
   要「plan 里也能派」不是加个配置的事——外部产品读不读、写不写本插件证明不了，声明式放开等于删护栏。

## 进程生命周期（三条，都是被真缺陷逼出来的）

1. **杀整棵树，不只杀直接子进程。** 产品会派生 MCP server / bash 工具 / hooks 一类子孙进程。spawn 时
   `detached: true` 建立独立进程组，超时与取消用 `process.kill(-pid, sig)` 清整组；否则孤儿会继续
   跑命令、写文件、出网。
2. **结算挂 `'exit'`，有界 drain（500ms），不迷信 `'close'`。** `'close'` 要求进程退出**且两条 stdio
   都关**；孙进程若继承了写端还活着，`'close'` 永远不来 ⇒ Promise 永不 settle ⇒ **工具调用永久挂住**。
   挂死比报错严重得多，所以进程退出后再给管道一个有界窗口，到点照样结算。
3. **终态优先于超时。** 已经收到终态说明产品这一步真的做完了，只是收尾慢才被墙钟杀掉。把到手的答案
   丢掉、报「超过墙钟上限」是误判失败。只有取消（`aborted`）能盖过终态——用户主动放弃时答案不该交回去。

## 验证边界

| 项 | 状态 |
|---|---|
| 判据（`test/external-subagent.test.ts`） | 42 条全绿，含真子进程边界（逐行、切片、取消、超时、无终态退出、孙进程占管道、整树击杀） |
| 四个进程缺陷的回归判据 | 4 条用例，**每条都变异验证过**：见下方「变异」 |
| 真 `claude` 一次委派 | **已验**（2026-11-13，Claude Code 2.1.220）：`收到` 正常返回；同时证实产品会继承宿主 MCP/hooks。缺陷修完之后**又跑了一次**（6.9s，`收到`），确认生命周期改动没伤正常路径 |
| 按路径装配（`daluo.plugins.ts` 带 config） | **已验**：`assembleDecisionContext` 后工具面出现 `subagent_claude_code`，`readOnly:false` / `external:true` / `cwdScoped:true` |
| 按 env 装配（`DALUO_PLUGINS`，无 config） | **已验**：同上（这条正是「没配置 ⇒ 两个都启用」的来源） |
| 真 `codex` 一次委派（成功路径） | **已验**（2026-11-13，codex-cli 0.168.0）：`收到` 正常返回。本机网关不提供 `/responses`，故经 `args` 走 `--oss --local-provider ollama` |
| 真 `codex` 一次委派（失败路径） | **已验**：经产品自己配的端点 ⇒ `turn.failed` ⇒ `product-error`，退出码 1，原文未进模型文本 |
| HTTP server 下 `opts.cwd` ≠ 进程 cwd | 靠 `Tool.cwdScoped` 注入，**未跑端到端** |
| Windows 上的 `.cmd` 降级 | 只有单测（`usableCandidates('codex','win32')` + 启动前拒绝），**没有真 Windows 机实测** |

**变异**（拆掉修法，对应判据必须红；实测全部只红一条、且是预期那条）：

| 拆掉什么 | 哪条判据红 |
|---|---|
| 把 `timeout` 判定挪回终态之前 | 「已收到终态但进程卡在收尾 ⇒ 报成功」 |
| 删掉 `'exit'` 兜底结算 | 「孙进程占着 stdout ⇒ 有界结算」——**挂到 30s 墙钟才结算**，正是原缺陷 |
| `killTree` 退回 `child.kill` | 「超时杀掉整棵进程树」 |
| spawn 去掉 `detached: true` | 同上（负 pid 不是组长 ⇒ 退化成单杀） |
| 删掉启动前 `.cmd` 拒绝 | 「`.cmd` 形态在 spawn 前就明确拒」 |
| `usableCandidates` 去掉 win32 过滤 | 「win32 上不列 .cmd/.bat」 |


## 开发

```sh
npm test -- packages/plugin-external-subagent
```
