/**
 * 脚本化的 mock LLM（**必须跑在独立进程里**——见 `exit-code-e2e.test.ts` 顶部那段说明）。
 *
 * 用法：`node mock-llm.mjs <mode>`；就绪后在 stdout 打一行 `mock-llm ready http://127.0.0.1:<port>/v1`。
 *
 * mode：
 * - `text`    —— 每次请求都回一句正常文本（run 会正常收尾）
 * - `tool`    —— 每次请求都要求调一次 bash（模型永不收尾 ⇒ 由轮次预算收场）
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
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 5, completion_tokens: 5 } }))
  })
})

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address()
  process.stdout.write(`mock-llm ready http://127.0.0.1:${port}/v1\n`)
})
