// demo remote MCP server（streamable-http 子集）——真 node:http，供 http.test.ts 真 spawn。
// 用法: node demo-http-server.cjs <variant>    variant: json | sse | slow | keepalive
// 监听 127.0.0.1:0，listen 后 stdout 打一行 `READY <port>`（父测试读该行取端口，防端口竞态）。
// 支持 initialize / tools/list / tools/call(echo/add/fail)。slow 延迟 800ms；keepalive 发完 SSE 响应不关流（回归悬挂测试）。
const http = require('node:http')
const variant = process.argv[2] || 'json'

function jsonrpc(id, result) {
  return JSON.stringify({ jsonrpc: '2.0', id, result })
}
function errorOf(id, message) {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message } })
}
function handle(msg, res) {
  if (!msg || msg.id === undefined) {
    res.statusCode = 202
    res.end('')
    return
  }
  const id = msg.id
  let body
  switch (msg.method) {
    case 'initialize':
      body = jsonrpc(id, { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'demo-http', version: '1' } })
      break
    case 'tools/list':
      body = jsonrpc(id, {
        tools: [
          { name: 'echo', description: '回显文本', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
          { name: 'add', description: '两数相加', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } },
          { name: 'fail', description: '故意报错', inputSchema: { type: 'object', properties: {} } },
        ],
      })
      break
    case 'tools/call': {
      const { name, arguments: args } = msg.params || {}
      if (name === 'echo') body = jsonrpc(id, { content: [{ type: 'text', text: String(args.text) }] })
      else if (name === 'add') body = jsonrpc(id, { content: [{ type: 'text', text: String(args.a + args.b) }] })
      else if (name === 'fail') body = jsonrpc(id, { content: [{ type: 'text', text: '演示失败' }], isError: true })
      else body = errorOf(id, 'unknown tool ' + name)
      break
    }
    default:
      body = errorOf(id, 'unknown method ' + msg.method)
  }
  res.statusCode = 200
  if (variant === 'sse' || variant === 'keepalive') {
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(`data: ${body}\n\n`)
    if (variant === 'keepalive') return // 发完响应保持流开放（server→client 通道）——客户端须 cancel 释放
    res.end()
    return
  }
  res.setHeader('Content-Type', 'application/json')
  res.end(body)
}

const respond = variant === 'slow'
  ? (msg, res) => setTimeout(() => handle(msg, res), 800)
  : handle

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.statusCode = 405
    res.end('method not allowed')
    return
  }
  let data = ''
  req.on('data', (c) => (data += c))
  req.on('end', () => {
    let msg
    try {
      msg = JSON.parse(data)
    } catch {
      res.statusCode = 400
      res.end('bad json')
      return
    }
    respond(msg, res)
  })
})

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port
  process.stdout.write(`READY ${port}\n`)
})
