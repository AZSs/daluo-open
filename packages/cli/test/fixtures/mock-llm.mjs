/**
 * 脚本化的 mock LLM（**必须跑在独立进程里**——见 `exit-code-e2e.test.ts` 顶部那段说明）。
 *
 * 用法：`node mock-llm.mjs <mode>`；就绪后在 stdout 打一行 `mock-llm ready http://127.0.0.1:<port>/v1`。
 *
 * mode：
 * - `text`    —— 每次请求都回一句正常文本（run 会正常收尾）
 * - `tool`    —— 每次请求都要求调一次 bash（模型永不收尾 ⇒ 由轮次预算收场）
 * - `tool-then-text` —— **第一次**要一条会打印两行的 bash，之后回正常文本（`G2-44` 的
 *   命令流端到端判据要的是「命令真跑过**且**这一轮正常收尾」）
 * - `hang`    —— 接了连接但**永不应答**（确定性触发首字节超时）
 */
import { createServer } from 'node:http'

const mode = process.argv[2] ?? 'text'

const server = createServer((req, res) => {
  if (mode === 'hang') return // 故意不响应
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    let message = { role: 'assistant', content: '干完了。' }
    let finish = 'stop'
    // **Guardian 审查**也是走这个 mock 的（CLI 装配有 LLM 就挂 guardian，`spec/plugin-system.md` 决策 6）：
    // 它要的是一段 JSON 判定，回自然语言会被判成「审查结论不可用」⇒ 高风险工具直接**被拦**。
    // 判据里遇到过一次（负控当场红了才发现 --stream 那条其实是假装跑过命令）。
    if (body.includes('outcome') && body.includes('approve|deny|review')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"outcome":"approve","reason":"只读打印"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } }))
      return
    }
    if (mode === 'tool') {
      let n = 0
      try { n = JSON.parse(body).messages.length } catch { n = 0 }
      message = {
        role: 'assistant',
        content: '继续跑',
        tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo x' }) } }],
      }
      finish = 'tool_calls'
    }
    if (mode === 'tool-then-text') {
      let 有工具结果 = false
      try { 有工具结果 = JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { 有工具结果 = false }
      if (!有工具结果) {
        message = {
          role: 'assistant',
          content: '先跑一条命令',
          // 输出里带**只在运行时才知道**的东西（`$$` = shell 的 pid）：判据才能把「命令真跑出来的
          // 那一行」与「工具行里那条命令摘要」分开 —— 前者长得像 `命令输出-12345-尾`，后者是
          // `$(echo 命令输出)-$$-尾`。分不开的话，负控会把「摘要里有这几个字」当成「回显过了」。
          tool_calls: [{ id: 'cmd1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'printf "%s\\n" "$(echo 命令输出)-$$-尾"' }) } }],
        }
        finish = 'tool_calls'
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 5, completion_tokens: 5 } }))
  })
})

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address()
  process.stdout.write(`mock-llm ready http://127.0.0.1:${port}/v1\n`)
})
