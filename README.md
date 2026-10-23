# 大罗（daluo）

自研 agent 产品：事件溯源内核 + 完整 CLI。

## 安装

```bash
npm i -g @daluo/cli    # 全局命令 `daluo`
npx @daluo/cli         # 或者不装，直接用
```

需要 **Node.js ≥ 22.18**。

"> 首次安装可能看到 `npm warn allow-scripts` —— 那是 npm 11 的默认安全策略（不自动跑依赖的安装脚本）。终端的真 PTY 会在首次使用时自己补 `spawn-helper` 执行位；只读安装下会降级成管道档，不会崩。

**容器 / CI 里跑（不装原生依赖）**：

```bash
# 不要写 `npm i -g @daluo/cli --omit=optional`：npm 11 的**全局模式会忽略 --omit**
#（实测 11.17.0：node-pty 照样装进来，仍要编译链）。用 --prefix 走本地安装 + 软链：
npm install --prefix /opt/daluo @daluo/cli --omit=optional --no-fund --no-audit
ln -s /opt/daluo/node_modules/.bin/daluo /usr/local/bin/daluo
```

`node-pty`（真 PTY）与 `@trycua/cua-driver`（computer-use）是**可选依赖**：前者在 linux 上没有预编译包，
装它必然要走 node-gyp（python + 编译链）。上面这条装出来约 51M（全局不带 omit 是 167M），这两项缺席的代价
只是终端面板降级成管道档、computer-use 不可用，其余功能照常。两条要一起记住：**npm 默认会装
optionalDependencies**，而 **`-g` 会忽略 `--omit=optional`** —— 想瘦就必须用 `--prefix`；
`daluo doctor` 的第 ⑧ 项会如实报告它们在不在（缺失是 `⚠` 不是故障）。

## 作为 SDK 使用

```bash
npm i @daluo/core
```

`@daluo/core` 是同一个内核的库形态 —— 会话工厂 + 工具装配 + 事件订阅，三行起跑：

```js
import { Context, createAgentSession, LlmClient, loadLlmConfig } from '@daluo/core'

const llm = new LlmClient(loadLlmConfig(process.env))
const session = createAgentSession({ llm, decision: new Context() })
const out = await session.run('用一句话介绍你自己')
console.log(out.reply)
```

完整用法（带工具、文件会话、事件订阅）见 [`packages/core/README.md`](packages/core/README.md)。

## 快速开始

```bash
daluo config              # 配置 LLM 凭证（首次运行也会自动引导）
daluo run "写一个快排"     # 单次执行
daluo chat                # 交互式会话（可续跑）
daluo ls                  # 列出历史会话
```

首次运行 `run` / `chat` / `tui` 时，若还没配凭证，daluo 会**引导你填三项**并写入用户级配置——配一次，之后所有项目通用。

## 配置

**三种方式，按优先级**（高 → 低）：

| 优先级 | 位置 | 用途 |
|---|---|---|
| 1 | 环境变量 | CI / 临时覆盖 |
| 2 | `~/.config/daluo/config.json`（`daluo config` 写入） | **配一次，到处能用** |
| 3 | 项目根 `.env` | 项目专属配置 |

需要三项：

```bash
DALUO_LLM_BASE_URL=https://api.deepseek.com/v1
DALUO_LLM_API_KEY=sk-...
DALUO_LLM_MODEL=deepseek-chat
```

> 任何 OpenAI 兼容接口都可用（DeepSeek / OpenAI / 本地 vLLM 等）。

### 可选配置

| 变量 | 作用 | 缺省 |
|---|---|---|
| `DALUO_PROFILE` | 权限档位 `read-only` / `workspace` / `danger-full` | `danger-full` |
| `DALUO_SEARCH_INDEX` | 会话检索索引开关（`off` 关闭） | 开启 |
| `DALUO_LSP_SERVERS` | LSP server 配置（JSON） | 无 |
| `DALUO_MCP_SERVERS` | MCP server 配置（JSON） | 无 |
| `DALUO_LLM_MAX_RETRIES` | 单请求最大重试次数 | 无 |
| `DALUO_LLM_FALLBACK_MODELS` | 模型 fallback 链（逗号分隔） | 无 |

## 命令

```
daluo run "<prompt>"              单次执行
      [--resume <会话文件>]        续跑既有会话
      [--stream]                  流式输出
daluo chat                        交互式会话
      [--resume <会话文件>]        续跑
      [--no-stream]               关闭流式（默认开）
daluo tui ["<prompt>"]            终端面板（无 prompt 则进交互面板）
daluo ls                          列出历史会话（输出可直接喂 --resume）
daluo config                      配置 LLM 凭证
```

会话中按 **Ctrl-C** 中断当前回合（再按一次退出）。

## 能力

- **工具**：read / write / edit / multiedit / grep / glob / bash（含后台任务）/ web_fetch / LSP 诊断 / MCP 客户端
- **记忆**：跨会话项目记忆 + 全局记忆（`remember` / `recall`）
- **检索**：跨会话 `session_search`（中文 n-gram 索引）
- **技能**：`.daluo/skills/<name>/SKILL.md`（兼容 `~/.claude/skills/`）
- **编排**：subagent（含异步 spawn）/ workflow（声明式 DAG）
- **权限**：profile 三档 + bash 规则 DSL + OS 沙箱 + Guardian LLM 审查 + 运行时升级
- **会话**：JSONL append-only 事件日志（可恢复、可续跑、崩溃容忍）

## 开发

```bash
npm install            # 安装依赖
npm run build          # 构建 CLI（产出 packages/cli/dist/run.js）
npm link packages/cli  # 本地全局可用 `daluo`
npm run check          # typecheck + 可擦除语法 + 嵌入模板反引号 + 文档站 + 全量测试
npm test               # 仅测试
npm run build          # 构建 CLI
npm run verify:install # 验证发布包真装真跑
```

设计与决策记录见 `spec/`（`spec/tech-stack.md` 是选型总览，`spec/roadmap.md` 是路线图）。
