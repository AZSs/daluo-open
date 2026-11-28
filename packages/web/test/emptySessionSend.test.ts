import { describe, expect, it } from 'vitest'

import { 发送首句, 首句标签标题, type 首句依赖 } from '../src/emptySessionSend.ts'

/**
 * **[AC-65] 空态首句失败后**不许**再建会话（`U-33` P1-2）**。
 *
 * 真实现场：`createSession()` 成功 → 标签已开 → `sendPrompt()` 抛错 ⇒ 只 `setSendError/setRetry`。
 * 重试若再走「从空态发」，就会**再 `createSession()` 一次**，第一个会话成孤儿（磁盘上真有文件）。
 *
 * 这里不是纯函数判据：它驱动**真正被 App 调用的那条接线**（`发送首句`），用桩数清
 * `createSession` 的调用次数——「重试又建一个」在这个计数上必然暴露。
 */
interface 记录 {
  readonly 建会话: number
  readonly 开标签: { logFile: string; title: string }[]
  readonly 发送: { text: string; logFile: string }[]
}

const 依赖 = (opts: {
  readonly create?: () => Promise<{ logFile: string }>
  readonly send?: (text: string, logFile: string) => Promise<{ logFile: string }>
}): { deps: 首句依赖; 记录: 记录 } => {
  const 记录 = { 建会话: 0, 开标签: [] as { logFile: string; title: string }[], 发送: [] as { text: string; logFile: string }[] }
  return {
    记录,
    deps: {
      createSession: async () => {
        记录.建会话 += 1
        return await (opts.create?.() ?? Promise.resolve({ logFile: `s-${String(记录.建会话)}.jsonl` }))
      },
      openSession: (logFile, title) => { 记录.开标签.push({ logFile, title }) },
      sendPrompt: async (text, logFile) => {
        记录.发送.push({ text, logFile })
        return await (opts.send?.(text, logFile) ?? Promise.resolve({ logFile }))
      },
    },
  }
}

describe('[AC-65] 空态首句：先开标签、失败后复用', () => {
  it('★ 建会话成功后**立刻**开标签（不等发送完成）', async () => {
    let 放行: (() => void) | null = null
    const 挂 = new Promise<void>((r) => { 放行 = r })
    const { deps, 记录 } = 依赖({ send: async (_t, logFile) => { await 挂; return { logFile } } })
    const 进行中 = 发送首句(deps, '第一句话', null)
    // 让 `createSession()` 的 promise 先结算（发送仍挂着）
    await new Promise((r) => setTimeout(r, 0))
    // 发送还挂着：标签必须已经开了（`D-27` 的「立刻出标签」）
    expect(记录.建会话).toBe(1)
    expect(记录.开标签.map((x) => x.logFile)).toEqual(['s-1.jsonl'])
    放行!()
    await 进行中
  })

  it('★ 发送失败 ⇒ 返回会话（**不回滚**），重试用同一会话：createSession 只调过一次', async () => {
    let 失败过一次 = false
    const { deps, 记录 } = 依赖({
      send: async (_text, logFile) => {
        if (!失败过一次) { 失败过一次 = true; throw new Error('上游 500') }
        return { logFile }
      },
    })
    const 第一次 = await 发送首句(deps, '写个报告', null)
    expect(第一次.ok).toBe(false)
    expect(第一次.error).toBe('上游 500')
    expect(第一次.会话, '失败也要把会话交出来，重试才有东西可复用').toBe('s-1.jsonl')
    expect(记录.建会话).toBe(1)

    // 用户点「重试」：把失败时记住的会话传回去
    const 第二次 = await 发送首句(deps, '写个报告', 第一次.会话)
    expect(第二次.ok).toBe(true)
    expect(第二次.会话).toBe('s-1.jsonl')
    expect(记录.建会话, '★ 重试**绝不许**再 createSession（P1-2 的原缺陷）').toBe(1)
    expect(记录.开标签, '★ 也不许再开第二个标签').toEqual([{ logFile: 's-1.jsonl', title: '写个报告' }])
    expect(记录.发送.map((x) => x.logFile)).toEqual(['s-1.jsonl', 's-1.jsonl'])
  })

  it('★ 服务端回了另一个名字 ⇒ 以响应为准再对齐一次标签', async () => {
    const { deps, 记录 } = 依赖({ send: async () => ({ logFile: 's-9.jsonl' }) })
    const 结果 = await 发送首句(deps, '你好', null)
    expect(结果.会话).toBe('s-9.jsonl')
    expect(记录.开标签.map((x) => x.logFile)).toEqual(['s-1.jsonl', 's-9.jsonl'])
  })

  it('★ 标签标题：超 24 字截断、空文本给占位（不许出现空标签）', () => {
    expect(首句标签标题('短句')).toBe('短句')
    expect(首句标签标题('').length).toBeGreaterThan(0)
    expect(首句标签标题('字'.repeat(30))).toBe(`${'字'.repeat(24)}…`)
  })
})
