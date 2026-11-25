# @daluo/core

大罗（daluo）的内核：事件溯源会话 + 工具循环 + 决策点。可以当库嵌进你自己的程序，不必驱动 CLI 子进程。

## 安装

```bash
npm i @daluo/core
```

需要 **Node.js ≥ 22.18**。

## 最小可用：跑一轮对话

```js
import { Context, createAgentSession, LlmClient, loadLlmConfig } from '@daluo/core'

const llm = new LlmClient(loadLlmConfig({
  DALUO_LLM_BASE_URL: 'https://api.deepseek.com/v1',
  DALUO_LLM_API_KEY: process.env.DALUO_LLM_API_KEY,
  DALUO_LLM_MODEL: 'deepseek-chat',
}))

const session = createAgentSession({ llm, decision: new Context() })
const out = await session.run('用一句话介绍你自己')

console.log(out.reply)   // 回复文本
console.log(out.usage)   // 这一轮的 token 账（没拿到就没有这个字段）
```

`createAgentSession` 默认是**内存会话**（`session.logFile` 形如 `memory:s-…`，不落盘）。要可续跑、可回放，给它一个路径：

```js
const session = createAgentSession({
  llm,
  decision: new Context(),
  logFile: './sessions/demo.jsonl',
})
```

同一会话可以反复 `run()`：内存会话共享 seq，文件会话自动续历史。

## 带上工具：读写文件、跑命令

```js
import { Context, assembleTools, createAgentSession, LlmClient, loadLlmConfig } from '@daluo/core'

const llm = new LlmClient(loadLlmConfig(process.env))
const { tools, close } = await assembleTools({ cwd: process.cwd(), env: process.env })

const session = createAgentSession({ llm, decision: new Context(), tools })
try {
  const out = await session.run('把 README 里 TODO 那段整理成列表')
  console.log(out.reply)
} finally {
  await close()   // 释放 LSP / MCP / 后台任务等外部资源
}
```

`assembleTools` 给的是基础工具集（`read_file` / `write_file` / `edit` / `multiedit` / `bash` / `grep` / `glob` / `web_fetch` / `terminal` / `git_commit` / `remember` / `recall` / `session_search` / `repo_graph` / `task_stop` / `forget`）。
`web_search` — 联网搜索（**配了 `DALUO_WEB_SEARCH_URL` 才注册**；只回标题/URL/片段，正文走 `web_fetch`）

权限档位、OS 沙箱、插件、技能、记忆沉淀这些**产品级装配**属于 CLI（`@daluo/cli`），本库不替你做决定 —— 你需要哪层就自己往 `decision`（cordis `Context`）上挂。

## 流程资产：把一套编排存成名字，跨会话复用

会话里的模型可以用 `workflow` 工具临时编一套 DAG。想跨会话复用，就把它注册进**项目级注册表**
（落盘在 `<cwd>/.daluo/workflows.jsonl`，由 core 管理，你不用碰这个文件）：

```js
import { Context, assembleTools, createAgentSession, createWorkflowRegistry, LlmClient, loadLlmConfig } from '@daluo/core'

const cwd = process.cwd()
const assembled = await assembleTools({ cwd, env: process.env })
// 一个值，两处用：注册表和会话拿同一个 cwd，不会「注册了但模型说找不到」。
const session = createAgentSession({
  cwd,                                   // 缺省 process.cwd()；run() 自动透传成 env.cwd
  llm: new LlmClient(loadLlmConfig(process.env)),
  decision: new Context(),
  tools: assembled.tools,
  run: { enableWorkflow: true },         // workflow 工具要显式开
})

const flows = createWorkflowRegistry({ cwd: session.cwd })
await flows.define({
  name: 'review-changes',
  nodes: [{ id: 'scan', task: '扫一遍改动' }, { id: 'report', task: '汇总风险' }],
  dependsOn: { report: ['scan'] },
})

console.log(await flows.list())          // 按名字排序
await session.run('用 review-changes 这套流程过一遍改动')
await assembled.close()
```

注册好之后，同一个工作目录里任何会话的模型都能 `workflow({ name: 'review-changes' })` 直接跑；
CLI 里是 `daluo run --workflow review-changes`。

**执行不在这**：`define` / `remove` / `list` / `get` 只管资产。跑一套流程要么交给会话里的模型
（走完整装配：工具面 + 子代理 + 事件记账），要么用 CLI——子代理装配属于产品装配，不是本库的契约。

**cwd 只有一个来源**：`createAgentSession({ cwd })` 决定会话的一切「按项目落点」的能力——
workflow 注册表、技能发现、子代理隔离工作树、git 事实、权限边界根、系统提示词里那行「工作目录」。

## 订阅会话事件

```js
const off = session.subscribe((event) => {
  console.log(event.type)   // session/created · message/user · message/assistant · tool/result …
})

await session.run('你好')
off()
```

订一次、跨多次 `run()` 都收得到；事件与落盘日志那一行**同源**（不是第二套编码）。

## 读因果树：一次 run 里到底发生了什么

日志是平的（append-only），`buildTraceTree` 把它派生成 `run → 工具批次 / 子代理 / 工作流` 的树：

```js
import { buildTraceTree, loadEvents } from '@daluo/core'

const events = await loadEvents(logFile)     // SessionEvent[]
const tree = buildTraceTree(events)

for (const run of tree.runs) {
  console.log(run.fromSeq, '→', run.toSeq, run.status)   // 首条 user 消息开一 run
  for (const child of run.children) {
    console.log(' ', child.kind, child.name, child.status, child.evidence)
  }
}
```

- 每条边带 `evidence`：`data` = 事件里真有引用字段，`seq` = 只能按 append 顺序推断。
  **把这两种分开呈现**——别把推断说成实测。
- 没有收尾事件的 span 是 `unfinished`，不是 `failed`：不拿「下一条同类事件」当收尾。
- 与 CLI 的 `daluo log --tree` 是**同一份实现**（不是两套推导）。

## 配置

`loadLlmConfig(env)` 从环境变量解析，缺项直接抛错（不猜）：

| 变量 | 说明 |
|---|---|
| `DALUO_LLM_BASE_URL` | OpenAI 兼容端点（DeepSeek / OpenAI / 本地 vLLM / 网关都可以） |
| `DALUO_LLM_API_KEY` | 密钥 |
| `DALUO_LLM_MODEL` | 模型名 |
| `DALUO_LLM_CONTEXT_WINDOW_TOKENS` | 上下文窗口（**建议显式声明**，不声明按 128k 压缩） |
| `DALUO_LLM_VISION` | 模型是否支持图片输入（缺省不发图） |
| `DALUO_LLM_MAX_RETRIES` / `DALUO_LLM_FALLBACK_MODELS` | 重试次数 / 模型降级链 |

## 两个使用注意

- **首次安装可能看到 `npm warn allow-scripts`**：那是 npm 11 的默认安全策略（不自动跑依赖的安装脚本）。本库在用到真终端时会自己补 `spawn-helper` 的执行位，补不上（只读安装）就降级成管道档 —— 不会因此崩溃。
- **要 `daluo` 命令请装 `@daluo/cli`**，本包只有库。

## 版本

`0.1.0` —— API 面按策展入口（`index.ts` 显式列举）稳定，`@daluo/core/internal` 无兼容承诺。
