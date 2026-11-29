# 大罗（daluo）

一个跑在终端里的编程 agent。内核**事件溯源**——一次会话就是一条 append-only 的 JSONL 事件流，
可恢复、可续跑、崩溃不丢；同一内核既驱动 CLI/TUI，也以 SDK 形式发布。

## 为什么

大多数 agent 把会话存在内存里，进程一退上下文就没了。daluo 把会话的每一步（用户输入、模型回复、
工具调用与结果、权限决策、预算扣减）都写成事件落盘，于是：

- **可续跑**：`--resume` 接上任意历史会话，断线、换机器、隔天继续都不丢上下文。
- **可审计**：盘上的事件流就是唯一真相，事后能逐条回答「它在什么时候读了哪个文件、跑了哪条命令、被哪条规则拦下」。
- **可重放**：评测与回归跑的是同一份事件流，不靠模型的自我汇报。

## 源码解读（docs/）

[`docs/index.html`](docs/index.html) 是一份**零构建**的源码解读站：一张总览地图（怎么读 / 能力速览 /
分层依赖 / 数据流 / 仓库地图 / 机制 / 易踩坑 / 决策索引 / 可迁移模式 …）+ **5 章**深潜
（复算：`ls docs/chapters/*.html | wc -l`）：

- [第 1 章 · 真相层：事件日志与 fold](docs/chapters/01-event-log-fold.html)
- [第 2 章 · 声明式 steps 调度器](docs/chapters/02-scheduler-steps.html)
- [第 3 章 · 工具与决策点](docs/chapters/03-tools-decision-points.html)
- [第 4 章 · 治理：预算 / 权限 / 压缩 / 目标](docs/chapters/04-governance.html)
- [第 5 章 · 协作与扩展：subagent / team / workflow / 插件](docs/chapters/05-collaboration-ext.html)

页面里的源码引用（`文件:行号`、摘录正文）**由闸逐条校验**：`npm run check:site` 会核对
「文件在、行号在界内、摘录与出处相符」，并把正文里的 `spec/*.md` 钉成可点链接——
[`spec/`](spec/) 是设计决策记录（路线图见 [`spec/roadmap.md`](spec/roadmap.md)）。

站点与 README 的入口互链由同一道闸守着，所以上面这些链接不会悄悄腐坏。

## 安装

```bash
npm i -g @daluo/cli    # 全局命令 `daluo`
npx @daluo/cli         # 或者不装，直接用
```

需要 **Node.js ≥ 22.18**。

> 首次安装可能看到 `npm warn allow-scripts`——那是 npm 11 的默认安全策略（不自动跑依赖的安装脚本）。
> 终端的真 PTY 会在首次使用时自己补 `spawn-helper` 执行位；只读安装下会降级成管道档，不会崩。

**容器 / CI 里跑（不装原生依赖）**：

```bash
# 不要写 `npm i -g @daluo/cli --omit=optional`：npm 11 的全局模式会忽略 --omit
#（实测 11.17.0：node-pty 照样装进来，仍要编译链）。用 --prefix 走本地安装 + 软链：
npm install --prefix /opt/daluo @daluo/cli --omit=optional --no-fund --no-audit
ln -s /opt/daluo/node_modules/.bin/daluo /usr/local/bin/daluo
```

`node-pty`（真 PTY）与 `@trycua/cua-driver`（computer-use）是可选依赖：前者在 linux 上没有预编译包，
装它必然要走 node-gyp（python + 编译链）。上面这条装出来约 **51M**（全局不带 omit 是 **167M**；
复算：`npm install --prefix /tmp/daluo @daluo/cli --omit=optional` 后 `du -sh /tmp/daluo`，全局对照去掉 `--omit=optional`；
体积随发布版本与平台变化，数字只作量级参考），
两项缺席的代价只是终端面板降级成管道档、computer-use 不可用，其余功能照常。

两条要一起记住：**npm 默认会装 optionalDependencies**，而 **`-g` 会忽略 `--omit=optional`**——
想瘦就必须用 `--prefix`。`daluo doctor` 的第 ⑧ 项会如实报告它们在不在（缺失是 `⚠` 不是故障）。

## 快速开始

```bash
daluo config              # 配置 LLM 凭证（首次运行也会自动引导）
daluo                     # 进终端面板（等价 daluo tui）
daluo run "写一个快排"     # 单次执行
daluo chat                # 交互式会话（可续跑）
daluo tui                 # 终端面板（显式入口）
daluo ls                  # 列出历史会话
```

首次运行 `run` / `chat` / `tui` 时，若还没配凭证，daluo 会引导你填三项并写入用户级配置——
配一次，之后所有项目通用。

## 配置

**三种方式，按优先级**（高 → 低）：

| 优先级 | 位置 | 用途 |
|---|---|---|
| 1 | 环境变量 | CI / 临时覆盖 |
| 2 | `~/.config/daluo/config.json`（`daluo config` 写入） | 配一次，到处能用 |
| 3 | 项目根 `.env` | 项目专属配置 |

需要三项：

```bash
DALUO_LLM_BASE_URL=https://api.deepseek.com/v1
DALUO_LLM_API_KEY=sk-...
DALUO_LLM_MODEL=deepseek-chat
```

> 任何 OpenAI 兼容接口都可用（DeepSeek / OpenAI / 本地 vLLM 等）。

### 本机 / 兼容端点接入（`V-03`）

```bash
# Ollama：本机端点，**不需要 key**（只有 localhost / 127.0.0.1 / [::1] 允许省略）
DALUO_LLM_BASE_URL=http://127.0.0.1:11434/v1
DALUO_LLM_MODEL=llama3.1

# DashScope 兼容面：需要 key；**本轮未真连**（无 key 可测）
DALUO_LLM_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
DALUO_LLM_API_KEY=sk-...
DALUO_LLM_MODEL=qwen-plus

# Gemini OpenAI 兼容面：需要 key；**本轮未真连**（无 key 可测）
DALUO_LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
DALUO_LLM_API_KEY=...
DALUO_LLM_MODEL=gemini-2.5-flash
```

> 省略 key 只对**本机回环**端点生效；其它 host 缺 key 会在配置校验时 fail loud 并点名
> `DALUO_LLM_API_KEY`。无 key 时请求里**不会出现** `Authorization` 头（不是发空 `Bearer`）。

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

**日常**

```
daluo run "<prompt>"              单次执行
      [--resume <会话文件>]        续跑既有会话
      [--stream]                  流式输出
      [--trust]                   信任当前目录、跳过确认（CI 用）
      [--plan]                    只要计划：只读探索后提交计划即收尾，不改码
      [--resolve-unknown]         续跑时确认「上一回合结果未知」的调用可以继续（缺省拒绝推进）
      [--output-format text|json|stream-json]
daluo chat                        交互式会话（--resume 续跑）
daluo tui ["<prompt>"]            终端面板（无 prompt 则进交互面板）
daluo ls [--archived]             列出历史会话（输出可直接喂 --resume）
daluo config                      配置 LLM 凭证
daluo doctor                      环境健康检查（只读、无需凭证）
```

**检视与运维**

```
daluo log [<会话>]                会话日志尾部检视 / 原样导出 / 修复账
daluo usage [<会话>]              token 用量
daluo session <rename|fork|summarize|revert|import|archive|unarchive>
daluo rewind [ls|to <hash>]       文件快照列表 / 回退
daluo gc [--apply]                回收 .daluo/ 里的派生物（缺省只看不动）
daluo memory maintain [--apply]   记忆维护：合并同主题机器记忆 + 留存 GC（缺省只看不动）
daluo worktree <ls|create|reset|remove>   并行隔离的工作树
```

**集成**

```
daluo mcp                         作为 MCP server 暴露工具面（stdio）
daluo web [port]                  起本机 HTTP 服务（网页界面；只绑 loopback；旧名 serve）
daluo tools [--json]              工具目录导出（真实装配面）
daluo auth <ls|grant|revoke|clear>   授权总览与逐项撤销
daluo auth stats [--limit N] [--json]  权限裁决统计（询问率排序 + 建议；纯派生自会话日志）
```

完整列表见 `daluo --help`。会话中按 **Ctrl-C** 中断当前回合（再按一次退出）。

## 数字与口径

README 里**带单位的数字声明**（体积、条数、章节数、百分比……）必须给一个**可执行的复算入口**
——一条命令或 `文件:行`；`npm run check:readme` 逐条校验，锚点失效（脚本不存在/文件不存在/行号越界）
即红。不是仓内可复算的数字（版本号、示例值、表格里的参数）登记在
`scripts/readme-number-exceptions.json`，每条必须写清 `reason`（静默豁免不允许）。

主要锚点（抽查时可直接跑）：

- 源码解读 **5 章**（复算：`ls docs/chapters/*.html | wc -l`）
- 回放式事件类型 **48 种**（口径：`packages/core/test/session/event/vocabulary-freeze.test.ts:111`）
- 内置评测基线 **3 条用例**（校验归档口径：`npm run check:benchmark`；**不重跑、不复算分数**；口径文件：`docs/benchmark/results/core-scripted.json`）
- `check` 链 **18 道**静态闸（复算：`npm run check:gates`）

## 能力

- **工具**：read / write / edit / multiedit / grep / glob / bash（含后台任务）/ web_fetch / LSP 诊断 / MCP 客户端
- `web_search` — 联网搜索（**配了 `DALUO_WEB_SEARCH_URL` 才注册**；只回标题/URL/片段，正文走 `web_fetch`）
- **记忆**：跨会话项目记忆 + 全局记忆（`remember` / `recall`）
- **检索**：跨会话 `session_search`（中文 n-gram 索引）
- **技能**：`.daluo/skills/<name>/SKILL.md`（兼容 `~/.claude/skills/`）
- **编排**：subagent（含异步 spawn）/ workflow（声明式 DAG）
- **权限**：profile 三档 + bash 规则 DSL + OS 沙箱 + Guardian LLM 审查 + 运行时升级
- **会话**：JSONL append-only 事件日志（可恢复、可续跑、崩溃容忍）

## 作为 SDK

```bash
npm i @daluo/core
```

`@daluo/core` 是同一个内核的库形态——会话工厂 + 工具装配 + 事件订阅，三行起跑：

```js
import { Context, createAgentSession, LlmClient, loadLlmConfig } from '@daluo/core'

const llm = new LlmClient(loadLlmConfig(process.env))
const session = createAgentSession({ llm, decision: new Context() })
const out = await session.run('用一句话介绍你自己')
console.log(out.reply)
```

完整用法（带工具、文件会话、事件订阅）见 [`packages/core/README.md`](packages/core/README.md)。

## 开发

```bash
npm install            # 安装依赖
npm run build          # 构建 CLI（产出 packages/cli/dist/run.js）
npm link packages/cli  # 本地全局可用 `daluo`
npm test               # 测试
npm run check          # typecheck + 语法 + 文档站 + 全量测试（提交前必跑）
npm run verify:install # 验证发布包真装真跑
```

设计与决策记录在 `spec/`：`spec/tech-stack.md` 是选型总览，`spec/roadmap.md` 是路线图。

## 许可证

MIT，见 [LICENSE](LICENSE)。
