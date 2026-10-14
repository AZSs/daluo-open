import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { TOOL_IMAGE_MAX_BYTES, planToolImages } from '../../src/agent/tool-images.ts'
import type { ChatMessage } from '../../src/llm/client.ts'
import { loadLlmConfig } from '../../src/llm/env.ts'
import type { FoldedSession } from '../../src/session/fold.ts'

/**
 * 工具结果的图 → 请求里的**图像分片**（spec/mcp-client.md 演进节）。
 *
 * 要钉住的三件事，每条都得能被打红：
 * ① **模型没声明视觉就一张都不发**（fail-closed），并如实留一句说明——不是静默丢掉；
 * ② 上限（张数/单张/累计）与**读不到文件**都要如实说「没附上 + 为什么」；
 * ③ 附上去的形态对：整轮工具消息**之后**一条 user 消息，内容块是 text + image_url(data URL)。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 一次「工具调了 shot 并带回 images」的折态（判据只关心 toolCalls + 那一条 assistant 轮）。 */
function 折态(images: { path: string; mediaType: string; bytes: number }[]): FoldedSession {
  return {
    messages: [{ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'shot', input: {} }] }],
    toolCalls: new Map([['c1', { toolCallId: 'c1', toolName: 'shot', input: {}, output: '已截图', images }]]),
    todos: [],
    planMode: false,
  } as unknown as FoldedSession
}

const 图 = (path: string, bytes = 8): { path: string; mediaType: string; bytes: number } => ({ path, mediaType: 'image/png', bytes })

function 片(messages: readonly ChatMessage[], index: number): unknown {
  const m = messages[index]
  return m !== undefined && m.role === 'user' && Array.isArray(m.content) ? m.content : undefined
}

describe('工具结果的图进请求：能力门 + 上限 + 如实跳过', () => {
  it('★ 模型没声明视觉 ⇒ **一张都不读、都不发**，但留一句说明（不是静默丢掉）', async () => {
    const 读出 = async (): Promise<Uint8Array> => {
      throw new Error('没声明视觉时不该读盘')
    }
    const plan = await planToolImages(折态([图('/不存在/a.png')]), { vision: false, read: 读出 })
    const entry = plan.get('c1')!
    expect(entry.dataUrls, '一张都不发').toEqual([])
    expect(entry.skippedNote, '要说清为什么没发').toContain('未声明视觉')
    const messages = foldToLlmMessages(折态([图('/不存在/a.png')]), plan)
    const 末条 = messages[messages.length - 1]!
    expect(末条.role, '整轮工具消息之后一条 user 消息').toBe('user')
    expect(String(末条.content), '如实留说明').toContain('未随请求发送')
    expect(messages.some((m) => m.role === 'tool'), '工具消息照旧（文本那部分不动）').toBe(true)
  })

  it('★ 声明了视觉 ⇒ 字节真读出来、拼成 data URL，附在整轮工具消息之后的 user 消息里', async () => {
    const 字节 = Buffer.from([1, 2, 3, 4])
    const plan = await planToolImages(折态([图('/x/shot-1.png', 字节.byteLength)]), { vision: true, read: async () => 字节 })
    expect(plan.get('c1')?.dataUrls).toEqual([`data:image/png;base64,${字节.toString('base64')}`])
    const messages = foldToLlmMessages(折态([图('/x/shot-1.png', 字节.byteLength)]), plan)
    const content = 片(messages, messages.length - 1)
    expect(Array.isArray(content), '有图时内容是**内容块数组**').toBe(true)
    const parts = content as { type: string; text?: string; image_url?: { url: string } }[]
    expect(parts[0]?.type).toBe('text')
    expect(parts[0]?.text, '说清这些图属于哪来的').toContain('工具结果的图片 1 张')
    expect(parts[1]?.type).toBe('image_url')
    expect(parts[1]?.image_url?.url).toBe(`data:image/png;base64,${字节.toString('base64')}`)
  })

  it('★ 张数上限**单独**生效（两张都合规的小图：只有张数拦得住第二张）', async () => {
    // 变异对照教会的一条：原来这条用例的第一张是**先被单张体积**拦下的 ⇒ 拆掉张数上限也照样绿。
    // 换两张都合规的小图，张数上限才是唯一拦得住第二张的那道门。
    const 两张 = [图('/z/a.png', 8), 图('/z/b.png', 8)]
    const plan = await planToolImages(折态(两张), { vision: true, maxCount: 1, read: async () => Buffer.from([1]) })
    const entry = plan.get('c1')!
    expect(entry.dataUrls, '只附得下 1 张').toHaveLength(1)
    expect(entry.skippedNote, '说清是**张数**上限').toContain('张数上限')
  })

  it('★ 共享预算**先给最近的图**：跨工具结果超张数时，被挤掉的是**最旧**那张（`G1-30` 的对偶）', async () => {
    // 上游 dsh 的 image-offload 卸载的是**最早的**图；我们没有「历史里堆积的字节」可卸（事件只记路径），
    // 但共享预算一样要选先给谁 —— 选错方向就会出现「模型刚截的图没附上，第一轮的旧图倒附上了」。
    const 五次 = ['c1', 'c2', 'c3', 'c4', 'c5']
    const state = {
      messages: [{ role: 'assistant', content: 五次.map((id) => ({ type: 'tool-call', toolCallId: id, toolName: 'shot', input: {} })) }],
      toolCalls: new Map(五次.map((id) => [id, { toolCallId: id, toolName: 'shot', input: {}, output: '已截图', images: [图(`/n/${id}.png`)] }])),
      todos: [],
      planMode: false,
    } as unknown as FoldedSession
    const plan = await planToolImages(state, { vision: true, maxCount: 4, read: async () => Buffer.from([1]) })
    expect(plan.get('c1')?.dataUrls, '最旧那张先被挤掉').toEqual([])
    expect(plan.get('c1')?.skippedNote, '挤掉也要如实说（且说清是张数上限）').toContain('张数上限')
    for (const id of ['c2', 'c3', 'c4', 'c5']) {
      expect(plan.get(id)?.dataUrls, `${id}（较新的）应当在预算内`).toHaveLength(1)
    }
  })

  it('★ 单张体积上限：超了就不附（不缩图），并如实说', async () => {
    const 大 = TOOL_IMAGE_MAX_BYTES + 1
    const 大图 = [图('/y/big.png', 大)]
    const plan = await planToolImages(折态(大图), { vision: true, read: async () => Buffer.from([9]) })
    const entry = plan.get('c1')!
    expect(entry.dataUrls, '超体积的这张不附').toEqual([])
    expect(entry.skippedNote, '说清是体积上限').toContain('单张超过体积上限')
    const messages = foldToLlmMessages(折态(大图), plan)
    const 末条 = messages[messages.length - 1]!
    expect(末条.role, '整轮工具消息之后一条 user 消息').toBe('user')
    // 一张都没附上 ⇒ 那条消息是**纯文本**（没有图像分片可附），说明照旧要给
    expect(String(末条.content), '说明随同一条 user 消息给出').toContain('没附上')
  })

  it('★ 图文件读不到（真路径不存在）⇒ 如实说「读不到」，不发假图', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-img-'))
    dirs.push(dir)
    const plan = await planToolImages(折态([图(join(dir, '已被清理.png'))]), { vision: true })
    const entry = plan.get('c1')!
    expect(entry.dataUrls).toEqual([])
    expect(entry.skippedNote).toContain('读不到')
  })

  it('★ 真文件路径 + 默认 reader：字节原样进 data URL（不是「打印了个路径」就算过）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-img-'))
    dirs.push(dir)
    const path = join(dir, 'shot-1.png')
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    await writeFile(path, bytes)
    const plan = await planToolImages(折态([图(path, bytes.byteLength)]), { vision: true })
    expect(plan.get('c1')?.dataUrls).toEqual([`data:image/png;base64,${bytes.toString('base64')}`])
  })

  it('★ 能力门来自 env 声明：`DALUO_LLM_VISION` 缺省 = 没有（fail-closed），显式才算数', () => {
    const base = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }
    expect(loadLlmConfig(base).vision, '缺省不发图').toBeUndefined()
    expect(loadLlmConfig({ ...base, DALUO_LLM_VISION: '1' }).vision).toBe(true)
    expect(loadLlmConfig({ ...base, DALUO_LLM_VISION: 'on' }).vision).toBe(true)
    expect(loadLlmConfig({ ...base, DALUO_LLM_VISION: '0' }).vision).toBe(false)
  })
})
