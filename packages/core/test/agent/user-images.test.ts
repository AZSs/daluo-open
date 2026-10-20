import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { planUserImages } from '../../src/agent/tool-images.ts'
import type { ChatMessage } from '../../src/llm/client.ts'
import { SessionEvent } from '../../src/session/event/schema.ts'
import { emptySession, foldEvent, type FoldedSession } from '../../src/session/fold.ts'

/**
 * 用户自己贴的图 → 请求里的**图像分片**（刀72；spec/tui.md 第 72 条）。
 *
 * 与 `tool-images.test.ts` 的分工：那边钉「工具结果的图」，这边钉「用户附的图」。共用一套上限口径，
 * 但有三件事是这一边独有的，也是这一边的判据重点：
 *
 * ① **就地进那条 user 消息**（`[text, image_url…]`），不另起一条——用户说的那句话和图是同一件事，
 *    拆开会让它把「这张图」与「这句话」对错位；
 * ② **没图的消息保持纯字符串**——老形态一字不改（前缀缓存与既有 20 多个判据都按字符串写）；
 * ③ 一张都没附上时**说明落在同一条消息里**，不是静默丢掉，也不是凭空多一条 user 消息。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-userimg-'))
  dirs.push(dir)
  return dir
}

interface 图引用 {
  path: string
  mediaType: string
  bytes: number
  width?: number
  height?: number
}

const 图 = (path: string, bytes = 8): 图引用 => ({ path, mediaType: 'image/png', bytes })

/** 一列 user 消息的折态（判据只关心 `messages`；用户图就挂在这上面）。 */
function 折态(消息: { text: string; images?: 图引用[] }[]): FoldedSession {
  const base = emptySession()
  return {
    ...base,
    messages: 消息.map(({ text, images }) => ({
      role: 'user' as const,
      content: text,
      ...(images === undefined ? {} : { images }),
    })),
  } as unknown as FoldedSession
}

/** 取第 i 条投影出来的 user 消息的 content（数组形态才有分片，纯文本返回字符串）。 */
function 内容(messages: readonly ChatMessage[], i: number): unknown {
  const m = messages[i]
  return m !== undefined && m.role === 'user' ? m.content : undefined
}

describe('用户附的图进请求：就地分片 + 能力门 + 如实跳过', () => {
  it('★ 声明了视觉 ⇒ 那条 user 消息变成 [text, image_url]，text 就是用户原话', async () => {
    const 字节 = Buffer.from([1, 2, 3, 4])
    const state = 折态([{ text: '看看这张图', images: [图('/x/a.png', 字节.byteLength)] }])
    const plan = await planUserImages(state, { vision: true, read: async () => 字节 })
    expect(plan.get(0)?.dataUrls).toEqual([`data:image/png;base64,${字节.toString('base64')}`])

    const messages = foldToLlmMessages(state, undefined, plan)
    const parts = 内容(messages, 0) as { type: string; text?: string; image_url?: { url: string } }[]
    expect(Array.isArray(parts), '有图时是内容块数组').toBe(true)
    expect(parts[0]?.type).toBe('text')
    expect(parts[0]?.text, '用户原话一字不改').toBe('看看这张图')
    expect(parts[1]?.type).toBe('image_url')
    expect(parts[1]?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('★ 没有图的消息**仍是纯字符串**（老形态一字不改，不因为投影函数升级就被数组化）', async () => {
    const state = 折态([{ text: '没有图的一句' }])
    const plan = await planUserImages(state, { vision: true })
    const messages = foldToLlmMessages(state, undefined, plan)
    expect(内容(messages, 0)).toBe('没有图的一句')
  })

  it('★ 模型没声明视觉 ⇒ **一张都不读、都不发**，说明落在同一条消息里（不另起一条）', async () => {
    const 读出 = async (): Promise<Uint8Array> => {
      throw new Error('没声明视觉时不该读盘')
    }
    const state = 折态([{ text: '看看这张图', images: [图('/x/a.png')] }])
    const plan = await planUserImages(state, { vision: false, read: 读出 })
    const entry = plan.get(0)!
    expect(entry.dataUrls, '一张都不发').toEqual([])
    expect(entry.skippedNote, '要说清为什么没发').toContain('未声明视觉')

    const messages = foldToLlmMessages(state, undefined, plan)
    expect(messages.length, '消息条数不变：图不是靠多一条消息表达的').toBe(1)
    const content = 内容(messages, 0)
    expect(typeof content, '纯文本形态（省掉一个空 content 数组）').toBe('string')
    expect(String(content), '原话还在').toContain('看看这张图')
    expect(String(content), '如实留说明').toContain('未随请求发送')
  })

  it('★ 部分附上（2 张、上限 1）⇒ 附上那张 + 说明也在（不把「有 1 张没发」吞掉）', async () => {
    const 字节 = Buffer.from([7])
    const state = 折态([{ text: '两张', images: [图('/x/a.png', 1), 图('/x/b.png', 1)] }])
    const plan = await planUserImages(state, { vision: true, maxCount: 1, read: async () => 字节 })
    const entry = plan.get(0)!
    expect(entry.dataUrls.length).toBe(1)
    expect(entry.skippedNote, '没附上的那张要如实说').toContain('张数上限')

    const parts = 内容(foldToLlmMessages(state, undefined, plan), 0) as { type: string; text?: string }[]
    expect(parts[0]?.type).toBe('text')
    expect(parts[0]?.text, '说明跟着文本走').toContain('未随请求发送')
  })

  it('读不到文件 ⇒ 纯文本 + 说明「读不到」，不静默、不炸', async () => {
    const dir = await tempDir()
    const state = 折态([{ text: '图呢', images: [图(join(dir, '已被清理.png'))] }])
    const plan = await planUserImages(state, { vision: true })
    const entry = plan.get(0)!
    expect(entry.dataUrls).toEqual([])
    expect(entry.skippedNote).toContain('读不到')
    expect(String(内容(foldToLlmMessages(state, undefined, plan), 0))).toContain('读不到')
  })

  it('★ 预算先给**最近**的：两条消息各一张、上限 1 ⇒ 附的是后一条那张', async () => {
    const dir = await tempDir()
    const 旧 = join(dir, 'old.png')
    const 新 = join(dir, 'new.png')
    await writeFile(旧, Buffer.from([1]))
    await writeFile(新, Buffer.from([2]))
    const state = 折态([
      { text: '第一张', images: [图(旧, 1)] },
      { text: '第二张', images: [图(新, 1)] },
    ])
    const plan = await planUserImages(state, { vision: true, maxCount: 1 })
    expect(plan.get(1)?.dataUrls, '最近的附上').toHaveLength(1)
    expect(plan.get(0)?.dataUrls, '更早的让位').toHaveLength(0)
    expect(plan.get(0)?.skippedNote).toContain('张数上限')
  })

  it('真文件：字节按磁盘读（不是用事件里记的 bytes 假装）', async () => {
    const dir = await tempDir()
    const path = join(dir, 'real.png')
    const 字节 = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    await writeFile(path, 字节)
    const state = 折态([{ text: '真图', images: [图(path, 4)] }])
    const plan = await planUserImages(state, { vision: true })
    expect(plan.get(0)?.dataUrls).toEqual([`data:image/png;base64,${字节.toString('base64')}`])
  })
})

describe('契约与 fold：message/user.images', () => {
  it('★ 事件收 `images`（可选）且带上就透传进 fold；老日志（没有这个字段）照常解析', () => {
    const 带图 = SessionEvent.parse({
      sessionId: 's1', seq: 1, ts: '2026-10-20T00:00:00.000Z',
      type: 'message/user', content: '看图',
      images: [{ path: '/x/a.png', mediaType: 'image/png', bytes: 12, width: 800, height: 600 }],
    })
    const state = foldEvent(emptySession(), 带图)
    const msg = state.messages[0]!
    expect(msg.role).toBe('user')
    expect(msg.role === 'user' ? msg.images : undefined, '透传引用（路径/宽高都在）').toEqual([
      { path: '/x/a.png', mediaType: 'image/png', bytes: 12, width: 800, height: 600 },
    ])

    // 老形态：没有 images 字段 ⇒ 解析通过、fold 后**不建键**（`'images' in msg` 为 false）
    const 无图 = SessionEvent.parse({
      sessionId: 's1', seq: 2, ts: '2026-10-20T00:00:01.000Z',
      type: 'message/user', content: '没有图',
    })
    const 老 = foldEvent(state, 无图)
    const 末条 = 老.messages[老.messages.length - 1]!
    expect('images' in 末条, '没有图就不建键——老日志投影形态一字不变').toBe(false)
  })
})
