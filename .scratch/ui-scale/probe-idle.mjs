import { LlmClient } from '../../packages/core/src/llm/client.ts'
const cancel = async () => { console.log('  cancel 被调') }
const body = new ReadableStream({ pull: () => new Promise(() => {}), cancel })
const resp = new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
const client = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => resp), 120_000, { maxRetries: 0, streamIdleTimeoutMs: 30 })
try {
  const r = await client.completeStream([{ role: 'user', content: 'x' }])
  console.log('  没抛，返回：' + JSON.stringify(r))
} catch (e) {
  console.log('  抛：' + e.name + ' :: ' + e.message.slice(0, 90))
}
