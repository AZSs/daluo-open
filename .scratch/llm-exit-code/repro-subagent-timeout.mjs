import { createServer } from 'node:http'
// 请求 1：主 run 让模型派一个子代理；请求 2：子代理自己的请求 → 挂住（超时）；
// 请求 3+：主 run 收尾（正常文本）
let n = 0
const reply = (res, message, finish = 'stop') => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
}
createServer((req, res) => {
  n += 1
  console.log(`请求 #${n}`)
  if (n === 1) {
    reply(res, { role: 'assistant', content: '我先派个子代理去查', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'subagent', arguments: JSON.stringify({ task: '去读一下这个大文件' }) } }] }, 'tool_calls')
    return
  }
  if (n === 2) { console.log('  → 挂住（子代理那次请求）'); return }
  reply(res, { role: 'assistant', content: '好的，我看完了。' })
}).listen(34601, '127.0.0.1', () => console.log('mock-sub on 34601'))
