/**
 * 取证探针（2026-10-23）：`memory/extract` 的 `failedClosed` 到底在说什么。
 *
 * 背景：85 份真日志里 74 次提取，`failedClosed: true` **17 次**（23%）——按 schema 注释那是
 * 「LLM 输出不可解析 ⇒ 一条没写」。可是 `buildExtractPrompt` 明写着「没有值得记住的就输出 []」，
 * 而 `parseExtracted` 把「合法空数组」也返回 `[]`，runner 又用 `memories.length === 0` 判 `failedClosed`
 * ⇒ **「这轮没什么可记的」被记成了「解析失败」**。
 *
 * 本探针拿真端点跑真会话，把每次的**原始输出**抓下来分类：
 *   ok-empty（合法空数组）/ ok-items / fenced / object-wrapper / 非 JSON / 空串。
 * 用法：node --experimental-strip-types .scratch/extract-failedclosed/probe.ts [次数]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { extractMemories } from '../../packages/core/src/agent/auto-memory.ts'
import { LlmClient } from '../../packages/core/src/llm/client.ts'
import { loadLlmConfig } from '../../packages/core/src/llm/env.ts'
import { replayFile } from '../../packages/core/src/session/replay.ts'

const 配置 = JSON.parse(readFileSync(join(process.env.HOME ?? '', '.config/daluo/config.json'), 'utf8')) as {
  providers: { id: string; baseUrl: string; apiKey: string; model: string; contextWindowTokens?: string; vision?: boolean }[]
  activeProviderId: string
}
const 用 = 配置.providers.find((p) => p.id === 配置.activeProviderId) ?? 配置.providers[0]!
const 真客户端 = new LlmClient(loadLlmConfig({
  DALUO_LLM_BASE_URL: 用.baseUrl,
  DALUO_LLM_API_KEY: 用.apiKey,
  DALUO_LLM_MODEL: 用.model,
  ...(用.contextWindowTokens !== undefined ? { DALUO_LLM_CONTEXT_WINDOW_TOKENS: 用.contextWindowTokens } : {}),
  ...(用.vision === true ? { DALUO_LLM_VISION: '1' } : {}),
}))

const 目录 = '.daluo/sessions'

/** 挑会话：含 `failedClosed` 的小会话优先（那种才是要解释的样本）。 */
async function 挑样本(): Promise<{ file: string; 有过failedClosed: boolean; 事件数: number }[]> {
  const { readdirSync } = await import('node:fs')
  const out: { file: string; 有过failedClosed: boolean; 事件数: number }[] = []
  for (const f of readdirSync(目录).filter((x) => x.endsWith('.jsonl'))) {
    const 行 = readFileSync(join(目录, f), 'utf8').split('\n').filter(Boolean)
    if (行.length > 60) continue // 大会话太贵（整段会发出去）
    let 有过 = false
    for (const l of 行) {
      try {
        const e = JSON.parse(l) as { type?: string; failedClosed?: boolean }
        if (e.type === 'memory/extract' && e.failedClosed === true) 有过 = true
      } catch { /* 残行跳过 */ }
    }
    out.push({ file: f, 有过failedClosed: 有过, 事件数: 行.length })
  }
  // 有过 failedClosed 的优先，其次按大小升序
  return out.sort((a, b) => Number(b.有过failedClosed) - Number(a.有过failedClosed) || a.事件数 - b.事件数)
}

/** 分类一次原始输出。 */
function 分类(raw: string): string {
  const t = raw.trim()
  if (t === '') return '空串'
  try {
    const v = JSON.parse(t) as unknown
    if (Array.isArray(v)) return v.length === 0 ? 'ok-empty（合法空数组）' : `ok-items(${v.length})`
    if (v !== null && typeof v === 'object') return `object-wrapper(keys=${Object.keys(v).join(',')})`
    return `非数组标量(${typeof v})`
  } catch {
    if (/^```/.test(t)) return 'fenced'
    return `非 JSON（头 ${JSON.stringify(t.slice(0, 40))}）`
  }
}

const 次数 = Number(process.argv[2] ?? 8)
const 样本 = (await 挑样本()).slice(0, 次数)
const 统计: Record<string, number> = {}

for (const s of 样本) {
  const { state } = await replayFile(join(目录, s.file))
  const 抓: { raw?: string } = {}
  const llm = {
    model: 用.model,
    complete: async (msgs: never, opts: never) => {
      const res = await 真客户端.complete(msgs, opts)
      抓.raw = res.content
      return res
    },
  }
  let 结论: string
  try {
    const out = await extractMemories({
      llm: llm as never,
      messages: state.messages,
      existingFacts: [],
    })
    结论 = `${分类(抓.raw ?? '')} ⇒ memories=${out.memories.length}`
  } catch (e) {
    结论 = `抛错：${e instanceof Error ? e.message.slice(0, 60) : String(e).slice(0, 60)}`
  }
  const 键 = 结论.split(' ⇒')[0]!
  统计[键] = (统计[键] ?? 0) + 1
  console.log(`${s.file}  事件${s.事件数}  历史failedClosed=${s.有过failedClosed}  ${结论}`)
}

console.log('\n=== 分类统计 ===')
for (const [k, v] of Object.entries(统计).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`)
