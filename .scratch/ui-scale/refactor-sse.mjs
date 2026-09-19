import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/core/src/llm/client.ts'
let src = readFileSync(p, 'utf8')

// ① 头没说 SSE 时不再调 consumeSseText，改成「把整段体当一次性 chunk 喂进同一个循环」
src = src.replace(
  `      // 像 SSE（但头没说）：把整段体当成流读完——**同一套帧处理**，只是不分块增量。
      // 这里刻意**不复制**下面那段解析逻辑：让它走同一个循环，把 text 当作一次性 chunk 喂进去。
      return await this.consumeSseText(text, options.onDelta)`,
  `      // 像 SSE（但头没说）：把整段体当**一次性 chunk** 喂进下面同一个循环——
      // 刻意不复制那段解析逻辑（复制出来的第二份必然漂移）。
      return await this.consumeSse([text], options.onDelta)`,
)

// ② 把「逐行处理 data: 帧」抽成 feed，主循环与一次性路径共用
const 旧 = `    let content = ''
    let reasoning = ''
    let finishReason = ''
    let usage: LlmUsage | undefined
    // tool_calls 流式聚合：按 index 关联（首块带 id/name，arguments 跨块拼接）
    const toolCallsAcc = new Map<number, { id: string; type: string; name: string; arguments: string }>()
    const onDelta = options.onDelta
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await this.nextChunk(reader)
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice('data:'.length).trim()
        if (data === '[DONE]') {
          return this.finishStream({ content, reasoning, finishReason, toolCallsAcc, usage })
        }
        let chunk: RawStreamChunk | null
        try {
          chunk = JSON.parse(data) as RawStreamChunk | null
        } catch {
          continue // 坏行忽略，不断流（流式是过程态，非真相）
        }
        // **流内错误必须报出来**（spec/llm-transport.md 演进节）：有的上游拿 200 回错误
        // （本地 codemaker 对不支持的模型就是这样）。不认这一帧的话，下面所有分支都不命中，
        // 文本停在空串 ⇒ 一轮"成功"结束、会话里落一条空 assistant、页面白屏无提示。
        const 流错误 = streamErrorOf(chunk)
        if (流错误 !== null) {
          throw new LlmStreamError(\`LLM 流内错误：\${流错误.message}\`, 流错误.code)
        }
        const choice = chunk?.choices?.[0]
        const delta = choice?.delta
        if (delta?.content) {
          content += delta.content
          onDelta?.({ kind: 'text', text: delta.content })
        }
        if (delta?.reasoning_content) {
          reasoning += delta.reasoning_content
          onDelta?.({ kind: 'reasoning', text: delta.reasoning_content })
        }
        // tool_calls delta 按 index 聚合（spec/streaming.md §3）
        for (const tc of delta?.tool_calls ?? []) {
          const i = tc.index ?? 0
          const acc = toolCallsAcc.get(i) ?? { id: '', type: 'function', name: '', arguments: '' }
          if (tc.id) acc.id = tc.id
          if (tc.type) acc.type = tc.type
          if (tc.function?.name) acc.name = tc.function.name
          if (tc.function?.arguments) acc.arguments += tc.function.arguments
          toolCallsAcc.set(i, acc)
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason
        // usage 流式累计（OpenAI 兼容常在末块带 usage）；解析与**非流式同一来源** parseUsage
        const parsed = parseUsage(chunk?.usage)
        if (parsed) usage = parsed
      }
    }
    return this.finishStream({ content, reasoning, finishReason, toolCallsAcc, usage })
  }`

const 新 = `    const chunks: string[] = []
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    for (;;) {
      const { done, value } = await this.nextChunk(reader)
      if (done) break
      chunks.push(decoder.decode(value, { stream: true }))
    }
    return await this.consumeSse(chunks, options.onDelta)
  }

  /**
   * SSE 帧处理（**两条入口共用同一份**：真流式逐块喂 / 头没说 SSE 时整段体一次性喂）。
   * 抽出来是因为「第二份复制」必然与第一份漂移——而这里每一条分支都对应一次真实事故
   * （流内错误帧、tool_calls 跨块拼接、usage 末块累计、[DONE] 收尾）。
   */
  private async consumeSse(parts: readonly string[], onDelta?: (d: { kind: 'text' | 'reasoning'; text: string }) => void): Promise<LlmResponse> {
    let content = ''
    let reasoning = ''
    let finishReason = ''
    let usage: LlmUsage | undefined
    // tool_calls 流式聚合：按 index 关联（首块带 id/name，arguments 跨块拼接）
    const toolCallsAcc = new Map<number, { id: string; type: string; name: string; arguments: string }>()
    let buffer = ''
    const 收尾 = (): LlmResponse => this.finishStream({ content, reasoning, finishReason, toolCallsAcc, usage })
    for (const part of parts) {
      buffer += part
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice('data:'.length).trim()
        if (data === '[DONE]') return 收尾()
        let chunk: RawStreamChunk | null
        try {
          chunk = JSON.parse(data) as RawStreamChunk | null
        } catch {
          continue // 坏行忽略，不断流（流式是过程态，非真相）
        }
        // **流内错误必须报出来**（spec/llm-transport.md 演进节）：有的上游拿 200 回错误
        // （本地 codemaker 对不支持的模型就是这样）。不认这一帧的话，下面所有分支都不命中，
        // 文本停在空串 ⇒ 一轮"成功"结束、会话里落一条空 assistant、页面白屏无提示。
        const 流错误 = streamErrorOf(chunk)
        if (流错误 !== null) throw new LlmStreamError(\`LLM 流内错误：\${流错误.message}\`, 流错误.code)
        const choice = chunk?.choices?.[0]
        const delta = choice?.delta
        if (delta?.content) {
          content += delta.content
          onDelta?.({ kind: 'text', text: delta.content })
        }
        if (delta?.reasoning_content) {
          reasoning += delta.reasoning_content
          onDelta?.({ kind: 'reasoning', text: delta.reasoning_content })
        }
        // tool_calls delta 按 index 聚合（spec/streaming.md §3）
        for (const tc of delta?.tool_calls ?? []) {
          const i = tc.index ?? 0
          const acc = toolCallsAcc.get(i) ?? { id: '', type: 'function', name: '', arguments: '' }
          if (tc.id) acc.id = tc.id
          if (tc.type) acc.type = tc.type
          if (tc.function?.name) acc.name = tc.function.name
          if (tc.function?.arguments) acc.arguments += tc.function.arguments
          toolCallsAcc.set(i, acc)
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason
        // usage 流式累计（OpenAI 兼容常在末块带 usage）；解析与**非流式同一来源** parseUsage
        const parsed = parseUsage(chunk?.usage)
        if (parsed) usage = parsed
      }
    }
    return 收尾()
  }`

if (!src.includes(旧)) { console.error('主循环没匹配上'); process.exit(3) }
src = src.replace(旧, 新)
writeFileSync(p, src)
console.log('已抽出 consumeSse 并让两条入口共用')
