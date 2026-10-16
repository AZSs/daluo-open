import { existsSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, type SessionEvent } from '@daluo/core'
import { 导出文件名, 落导出, 转写会话, type 导出素材 } from '../src/tui/export.ts'
import { readExportSource } from '../src/tui/resume.ts'

/**
 * `/export`（spec/tui.md 刀26，`tui/export.ts` + `tui/resume.ts` 的只读读法）。
 *
 * 这里判的**不是**「文件写出来了」——那是 e2e 的事。这里判的是**转写的内容对不对**，尤其是三件
 * 容易糊过去的事：① 工具正文超长要**写明还剩几行**（静默截断等于骗人）；② 思维链**不混进正文**
 * 但要上得了转写；③ 落盘**不覆盖**既有文件、没内容时**一个文件都不写**（连目录都不建）。
 *
 * 日志一律用真的 `EventLog` 写（不是手搓 JSON 行）——读回来的是 `replayFile` 折出来的真事件，
 * 于是「事件 → 转写」这条路上没有测试自己造的假镜子。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-export-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 时刻 = new Date(Date.UTC(2026, 9, 16, 9, 12, 33))
const ts = 时刻.toISOString()
/** 事件骨架（只写「这条事件是什么」，身份与 seq 由这里补）。 */
const 骨架 = (seq: number): { sessionId: string; seq: number; ts: string } => ({ sessionId: 't-7', seq, ts })

/** 写一份真日志（顺序 append；`EventLog.restore` 会建目录与文件）。 */
async function 写日志(file: string, 事件们: readonly SessionEvent[]): Promise<string> {
  const log = await EventLog.restore(file)
  for (const e of 事件们) await log.append(e)
  return file
}

/** 读回来的素材（与装配方 `tui.ts` 的取法一致）。 */
async function 素材(file: string, cwd: string): Promise<导出素材> {
  const s = await readExportSource(file)
  return {
    事件: s.events,
    标题: s.title,
    会话: s.sessionId ?? '(这份日志里没有会话 id)',
    日志: file,
    cwd,
    ...(s.forkedFrom !== undefined ? { 分叉来源: s.forkedFrom } : {}),
    tornTail: s.tornTail,
  }
}

/** 一份最简单的会话：created + 一问一答。 */
const 一问一答 = (): SessionEvent[] => [
  { ...骨架(1), type: 'session/created' },
  { ...骨架(2), type: 'message/user', content: '第一句' },
  { ...骨架(3), type: 'message/assistant', content: [{ type: 'text', text: '答完了' }] },
]

describe('转写（spec/tui.md 刀26）', () => {
  it('头部是「这份文件是什么」的线索：会话 / 日志 / 时间 / 事件数，且写明它**不是**备份', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), 一问一答())
    const 全文 = 转写会话(await 素材(file, dir), 时刻)
    expect(全文, '没起过名 ⇒ 用**事实**（会话 id）当标题，不编「未命名」').toContain('# 会话 t-7')
    expect(全文).toContain('- 会话：`t-7`')
    expect(全文).toContain(`- 日志：\`${file}\``)
    expect(全文).toContain('- 导出时间：2026-10-16T09:12:33.000Z（UTC）')
    expect(全文).toContain('- 事件：3 条')
    expect(全文, '不把它当备份：字节备份是 CLI 那条路').toContain('daluo log <日志> --export')
    expect(全文).toContain('不是发给模型的那份历史')
  })

  it('起过名就用名字当标题（`session/renamed` 的投影，不另造一份）', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), [
      ...一问一答(),
      { ...骨架(4), type: 'session/renamed', title: '修好了缓存失效' },
    ])
    const r = await readExportSource(file)
    expect(r.title).toBe('修好了缓存失效')
    expect(转写会话(await 素材(file, dir), 时刻)).toContain('# 修好了缓存失效')
  })

  it('你说 / 助手各成一段，正文逐字（不折叠、不换行改写）', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), [
      ...一问一答(),
      { ...骨架(4), type: 'message/assistant', content: [{ type: 'text', text: '第二段\n带换行' }] },
    ])
    const 全文 = 转写会话(await 素材(file, dir), 时刻)
    expect(全文).toContain('## 你说\n\n第一句')
    expect(全文).toContain('## 助手\n\n答完了')
    expect(全文).toContain('第二段\n带换行')
  })

  it('★ 相邻分片合并成一整段（内容块是按 delta 逐片落的，不能一片一个标题）', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), [
      { ...骨架(1), type: 'session/created' },
      { ...骨架(2), type: 'message/assistant', content: [{ type: 'text', text: '答' }, { type: 'text', text: '完了' }] },
    ])
    const 全文 = 转写会话(await 素材(file, dir), 时刻)
    expect(全文.match(/## 助手/g), '两片正文合成一段').toHaveLength(1)
    expect(全文).toContain('答完了')
  })

  it('★ 思维链以**引用块**上得了转写，且不混进正文那一段', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), [
      { ...骨架(1), type: 'session/created' },
      { ...骨架(2), type: 'message/user', content: '想一下' },
      {
        ...骨架(3),
        type: 'message/assistant',
        content: [{ type: 'reasoning', text: '先看缓存\n再看失效' }, { type: 'text', text: '答案是 42' }],
      },
    ])
    const 全文 = 转写会话(await 素材(file, dir), 时刻)
    expect(全文).toContain('> **思维链**（原始分片，未做整理）')
    expect(全文, '每一行都在引用块里').toContain('> 先看缓存\n> 再看失效')
    expect(全文, '正文那一段只有答案').toContain('## 助手\n\n答案是 42')
    expect(全文, '思维链没有被印成二级标题').not.toContain('## 思维链')
  })

  it('★ 工具调用：参数与结果同格；结果超 20 行要**写明还剩几行**（不静默截断）', async () => {
    const dir = await tempDir()
    const 输出 = Array.from({ length: 30 }, (_, i) => `行 ${i + 1}`).join('\n')
    const file = await 写日志(join(dir, 's-1.jsonl'), [
      { ...骨架(1), type: 'session/created' },
      { ...骨架(2), type: 'message/user', content: '看下文件' },
      {
        ...骨架(3),
        type: 'message/assistant',
        content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.ts' } }],
      },
      { ...骨架(4), type: 'tool/result', toolCallId: 'c1', output: 输出 },
      { ...骨架(5), type: 'message/assistant', content: [{ type: 'text', text: '看完了' }] },
    ])
    const 全文 = 转写会话(await 素材(file, dir), 时刻)
    expect(全文).toContain('### ⚙ 工具 `read_file`')
    expect(全文).toContain('参数：')
    expect(全文, '参数按 JSON 摆（它是结构化输入）').toContain('"path": "a.ts"')
    expect(全文).toContain('结果：')
    expect(全文, '前 20 行在').toContain('行 20')
    expect(全文, '第 21 行起不印').not.toContain('行 21')
    expect(全文, '★ 折了要如实说还剩几行').toContain('… 还有 10 行（完整内容见会话日志）')
  })

  it('调用在、结果不在（日志被截断 / 分叉前缀）⇒ 如实说这次没有结果', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), [
      { ...骨架(1), type: 'session/created' },
      {
        ...骨架(2),
        type: 'message/assistant',
        content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: 'a.ts' }],
      },
    ])
    const 全文 = 转写会话(await 素材(file, dir), 时刻)
    expect(全文).toContain('（这次调用在本日志里没有结果）')
    expect(全文, '没有结果就别假装有').not.toContain('结果：')
  })

  it('结果在、调用不在（前缀被截掉的那一头）⇒ 单独一格并说明', async () => {
    const dir = await tempDir()
    // 这一格**不能**经 `EventLog` 造：写事件的闸会拒收孤儿 `tool/result`（`event-log.ts` 的 fail loud）。
    // 转写吃的却是**任意事件数组**——读的那一头没有这道闸（更早的写者、手改过的日志都可能留下孤儿），
    // 所以这里直接喂给纯函数：转写不能因为一条对不上就把它静默丢掉（同 `trajectory` 的「不漏格」）。
    const 事件们: SessionEvent[] = [
      { ...骨架(1), type: 'session/created' },
      { ...骨架(2), type: 'message/user', content: '接着上次' },
      { ...骨架(3), type: 'tool/result', toolCallId: 'c-old', output: '老结果' },
    ]
    const 全文 = 转写会话({ 事件: 事件们, 标题: '', 会话: 't-7', 日志: '/x/s-1.jsonl', cwd: dir, tornTail: false }, 时刻)
    expect(全文).toContain('### ⚙ 工具结果（这次调用不在本日志里）')
    expect(全文).toContain('老结果')
  })

  it('★ 会话级事实收在末尾一段（改名 / 换模型 / 压缩）——它解释了「早期对话为什么不全」', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), [
      ...一问一答(),
      { ...骨架(4), type: 'session/renamed', title: '缓存' },
      { ...骨架(5), type: 'session/model-changed', model: 'strong-9' },
      {
        ...骨架(6),
        type: 'compaction/summary',
        summary: '摘要正文',
        summarySource: 'llm',
        keepMessages: 3,
        shadowedToolCallIds: [],
      },
    ])
    const 全文 = 转写会话(await 素材(file, dir), 时刻)
    expect(全文).toContain('## 本会话里发生过的事')
    expect(全文).toContain('- seq 4 · 改名：缓存')
    expect(全文).toContain('- seq 5 · 换模型：`strong-9`')
    expect(全文).toContain('- seq 6 · 压缩：模型看到的历史被压过一次（LLM 摘要，保留最近 3 条）')
    expect(全文, '被压掉的那段在这份转写里还在——这一点要说清，否则读者会以为日志也缺了').toContain('被压掉的那段在这份转写里还在')
  })

  it('没有事实就不摆那一段（空标题段是噪音）', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), 一问一答())
    expect(转写会话(await 素材(file, dir), 时刻)).not.toContain('## 本会话里发生过的事')
  })

  it('末行是残行 ⇒ 头部如实标出（只读重放只报不修）', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), 一问一答())
    await appendFile(file, '{"sessionId":"t-7","seq":9,"ts":"2026-10-16T09:1', 'utf8')
    const m = await 素材(file, dir)
    expect(m.tornTail).toBe(true)
    expect(转写会话(m, 时刻)).toContain('（末行是残行，只读重放已忽略它）')
  })

  it('分叉来的会话：头部写上「从哪份的哪个 seq 分出来的」', async () => {
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-2.jsonl'), [
      { ...骨架(1), type: 'session/created', forkedFrom: { sessionId: 't-1', file: 's-1.jsonl', seq: 12 } },
      { ...骨架(2), type: 'message/user', content: '接着分叉那条说' },
    ])
    const m = await 素材(file, dir)
    expect(m.分叉来源).toEqual({ sessionId: 't-1', file: 's-1.jsonl', seq: 12 })
    expect(转写会话(m, 时刻)).toContain('- 分叉来源：`s-1.jsonl` 的 seq 12')
  })

  it('文件名 = 日志名 + 导出时刻（UTC，自排序——同一天导两次不会撞名）', () => {
    expect(导出文件名('/x/.daluo/sessions/s-1759123456789.jsonl', 时刻)).toBe('s-1759123456789-20261016T091233Z.md')
  })
})

describe('落盘（spec/tui.md 刀26）', () => {
  it('★ 缺省落点在 `.daluo/exports/`（不往用户的仓库里扔文件）：父目录自动建、回执给绝对路径', async () => {
    const cwd = await tempDir()
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), 一问一答())
    const m = await 素材(file, cwd)
    const r = await 落导出(m, { now: 时刻 })
    expect(r.ok).toBe(true)
    const 路径 = r.ok ? r.path : ''
    expect(路径).toBe(join(cwd, '.daluo', 'exports', 's-1-20261016T091233Z.md'))
    expect(await readFile(路径, 'utf8'), '盘上那份就是转写全文').toBe(转写会话(m, 时刻))
    expect(r.ok ? r.lines.join('\n') : '').toContain('已导出本会话（3 条事件')
    expect(r.ok ? r.lines.join('\n') : '', '回执里明写它不是备份').toContain('daluo log <日志> --export')
  })

  it('★ **绝不覆盖**：目标已存在就拒绝，且那份文件一字不改', async () => {
    const cwd = await tempDir()
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), 一问一答())
    const 目标 = join(cwd, 'notes.md')
    await writeFile(目标, '别人的笔记', 'utf8')
    const r = await 落导出(await 素材(file, cwd), { now: 时刻, 路径: 'notes.md' })
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.error).toContain('已经存在')
    expect(r.ok ? '' : r.error, '要告诉用户怎么办').toContain('/export <别的路径>')
    expect(await readFile(目标, 'utf8'), '没覆盖').toBe('别人的笔记')
  })

  it('相对路径按 cwd 解析；中间目录会建出来', async () => {
    const cwd = await tempDir()
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), 一问一答())
    const r = await 落导出(await 素材(file, cwd), { now: 时刻, 路径: 'out/笔记.md' })
    expect(r.ok ? r.path : '').toBe(join(cwd, 'out', '笔记.md'))
    expect(existsSync(join(cwd, 'out', '笔记.md'))).toBe(true)
  })

  it('★ 一句对话都没有 ⇒ 不写文件（**连目录都不建**——空壳文件会被读成「导出成功」）', async () => {
    const cwd = await tempDir()
    const dir = await tempDir()
    const file = await 写日志(join(dir, 's-1.jsonl'), [{ ...骨架(1), type: 'session/created' }])
    const r = await 落导出(await 素材(file, cwd), { now: 时刻 })
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.error).toContain('还没有可导出的内容')
    expect(existsSync(join(cwd, '.daluo')), '一个文件都没写').toBe(false)
  })
})
