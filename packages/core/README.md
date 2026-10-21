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

权限档位、OS 沙箱、插件、技能、记忆沉淀这些**产品级装配**属于 CLI（`@daluo/cli`），本库不替你做决定 —— 你需要哪层就自己往 `decision`（cordis `Context`）上挂。

## 订阅会话事件

```js
const off = session.subscribe((event) => {
  console.log(event.type)   // session/created · message/user · message/assistant · tool/result …
})

await session.run('你好')
off()
```

订一次、跨多次 `run()` 都收得到；事件与落盘日志那一行**同源**（不是第二套编码）。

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
