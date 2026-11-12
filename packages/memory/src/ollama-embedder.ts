/**
 * 本地 ollama 的向量化器（第 3 刀）：`/api/embed` 的最小客户端。
 *
 * **为什么是 ollama 而不是云 embedding API**：记忆召回在**每一轮请求**前都可能触发，
 * 云端调用既付钱又付 RTT；本地 8b 稳态 141–145ms（2026-11-12 实测），比一次云往返便宜。
 * 缺省模型 `qwen3-embedding:8b`——16 条消融用例上 16/16，4b 只有 14/16、
 * bge-m3(0.57B) 10/16，模型容量是这里的决定性变量，别为了省几百 MB 降规格。
 *
 * **超时按最坏情况给**：8b 首次加载 262ms、4b 冷启动 1839ms，一次批量 16 条的耗时还会更长；
 * 超时给紧了会把「正在加载」误判成「不可用」，然后进 60s 冷却——那才是更糟的失败形态。
 */
import type { Vectorizer } from './semantic-recall.ts'

export const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434'
export const DEFAULT_EMBED_MODEL = 'qwen3-embedding:8b'
/** 模型冷加载 + 批量 16 条的最坏耗时留足余量；短了会把「正在加载」误判成不可用。 */
export const DEFAULT_EMBED_TIMEOUT_MS = 15_000

export interface OllamaEmbedderOptions {
  /** 缺省 `OLLAMA_URL` 环境变量，再缺省本机 11434。 */
  endpoint?: string
  /** 缺省 `DALUO_EMBED_MODEL` 环境变量，再缺省 `qwen3-embedding:8b`。 */
  model?: string
  timeoutMs?: number
  /** 测试注入点（缺省用全局 fetch）。 */
  fetchImpl?: typeof fetch
}

export function createOllamaEmbedder(opts: OllamaEmbedderOptions = {}): Vectorizer {
  const 端点 = (opts.endpoint ?? process.env.OLLAMA_URL ?? DEFAULT_OLLAMA_ENDPOINT).replace(/\/+$/, '')
  const 模型 = opts.model ?? process.env.DALUO_EMBED_MODEL ?? DEFAULT_EMBED_MODEL
  const 超时 = opts.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS
  const 请求 = opts.fetchImpl ?? fetch

  return {
    async embed(texts) {
      if (texts.length === 0) return []
      const r = await 请求(`${端点}/api/embed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 模型, input: [...texts] }),
        signal: AbortSignal.timeout(超时),
      })
      if (!r.ok) throw new Error(`ollama /api/embed ${r.status}: ${(await r.text()).slice(0, 200)}`)
      const j = (await r.json()) as { embeddings?: unknown }
      const 向量 = j.embeddings
      if (!Array.isArray(向量) || 向量.length !== texts.length) {
        throw new Error(`ollama /api/embed 返回形状不符：期望 ${texts.length} 条向量`)
      }
      return 向量 as number[][]
    },
  }
}
