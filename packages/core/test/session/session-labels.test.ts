import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession, type FoldedSession } from '../../src/session/fold.ts'
import { MAX_LABELS, MAX_LABEL_KEY_CHARS, MAX_LABEL_VALUE_CHARS, SessionEvent } from '../../src/session/event/schema.ts'
import { SessionLabelError, labelsOf, setLabels } from '../../src/session/labels.ts'

/**
 * 会话标签与"事件词表封闭"的判据（R25 决策；spec/session-events.md）。
 *
 * 这一片的核心不是"能不能存标签"，而是**标签不许参与派生**：折叠态会流进 policy / 提示词 / 压缩，
 * 领域事实混进去就等于基座替产品做业务判断（R19 的边界）。所以判据的重头是"两条只在标签上不同的
 * 日志，fold 出来的态必须逐字相同"。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 新日志(): Promise<{ log: EventLog; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-labels-'))
  dirs.push(dir)
  const file = join(dir, 's-1.jsonl')
  const log = await EventLog.create(file)
  await log.append({ sessionId: 's-1', seq: 1, ts: '2026-09-19T00:00:00.000Z', type: 'session/created' })
  return { log, file }
}

describe('会话标签：读写与上限', () => {
  it('★ 写进去读得回来；**最后一条说了算**（与 session/archived 那条 upsert 同语义）', async () => {
    const { log, file } = await 新日志()
    await setLabels(log, { record: 'ZHBD-0001', batch: '2026-09-19' })
    expect(labelsOf(log.snapshot())).toEqual({ record: 'ZHBD-0001', batch: '2026-09-19' })
    await setLabels(log, { record: 'ZHBD-0002' })
    expect(labelsOf(log.snapshot()), '整体替换').toEqual({ record: 'ZHBD-0002' })
    // 落盘可重放：重开日志后标签还在（它是日志里的一条事件，不是内存态）
    const 重开 = await EventLog.restore(file)
    expect(labelsOf(重开.snapshot())).toEqual({ record: 'ZHBD-0002' })
  })

  it('★ 没写过标签 ⇒ 空对象（不是 undefined，读方不必判空）', async () => {
    const { log } = await 新日志()
    expect(labelsOf(log.snapshot())).toEqual({})
  })

  it('★ 空对象 = 清空（不是"忽略"）', async () => {
    const { log } = await 新日志()
    await setLabels(log, { a: '1' })
    await setLabels(log, {})
    expect(labelsOf(log.snapshot())).toEqual({})
  })

  it('★ 三个上限（条数 / 键长 / 值长）在写入前就给人话，且 schema 那份是第二道门', async () => {
    const { log } = await 新日志()
    const 太多 = Object.fromEntries(Array.from({ length: MAX_LABELS + 1 }, (_v, i) => [`k${i}`, 'v']))
    await expect(setLabels(log, 太多)).rejects.toBeInstanceOf(SessionLabelError)
    await expect(setLabels(log, { ['k'.repeat(MAX_LABEL_KEY_CHARS + 1)]: 'v' })).rejects.toThrow(/键过长/)
    await expect(setLabels(log, { k: 'v'.repeat(MAX_LABEL_VALUE_CHARS + 1) })).rejects.toThrow(/值过长/)
    await expect(setLabels(log, { '': 'v' })).rejects.toThrow(/键不得为空/)
    // 边界值照收
    await setLabels(log, { ['k'.repeat(MAX_LABEL_KEY_CHARS)]: 'v'.repeat(MAX_LABEL_VALUE_CHARS) })
    expect(Object.keys(labelsOf(log.snapshot()))).toHaveLength(1)
    // 第二道门：绕过 setLabels 直接构造事件（类型断言）也过不了 append 的 schema 校验
    const 脏 = { sessionId: 's-1', seq: 99, ts: new Date().toISOString(), type: 'session/labels', labels: 太多 } as never
    await expect(log.append(脏)).rejects.toThrow(/schema 校验失败/)
  })
})

describe('标签**不参与派生**（本片最要紧的一条）', () => {
  it('★ 两条只在标签上不同的日志 ⇒ fold 出来的态**逐字相同**', async () => {
    const a = await 新日志()
    const b = await 新日志()
    await a.log.append({ sessionId: 's-1', seq: a.log.snapshot().length + 1, ts: '2026-09-19T00:00:01.000Z', type: 'message/user', content: '你好' })
    await b.log.append({ sessionId: 's-1', seq: b.log.snapshot().length + 1, ts: '2026-09-19T00:00:01.000Z', type: 'message/user', content: '你好' })
    await setLabels(a.log, { record: 'ZHBD-0001' })
    await setLabels(b.log, { record: '另一个', extra: 'x' })
    const 甲 = foldSession(a.log.snapshot())
    const 乙 = foldSession(b.log.snapshot())
    expect(JSON.stringify(乙), '标签不得进入折叠态（否则会顺着 state 流进决策链）').toBe(JSON.stringify(甲))
    // 反方向也确认一下：标签确实被"看见了"（不是因为我忘了写事件才相等的）
    expect(labelsOf(a.log.snapshot())).not.toEqual(labelsOf(b.log.snapshot()))
  })

  it('★ fold 里它是**显式** no-op（不许落进 default 那条"契约越界"分支）', async () => {
    const src = await readFile(new URL('../../src/session/fold.ts', import.meta.url), 'utf8')
    expect(src, "fold 显式列了 case 'session/labels'").toContain("case 'session/labels':")
    // 显式分支紧跟一条 return state（不是 throw）
    const 片段 = src.slice(src.indexOf("case 'session/labels':"), src.indexOf("case 'session/labels':") + 900)
    expect(片段, '它是 no-op，不是越界报错').toContain('return state')
  })
})

describe('事件词表**封闭**（R25 决策的另一半：不开运行时注册）', () => {
  it('★ `SessionEvent` 是闭集判别联合：没有 `z.unknown()` / passthrough / catchall 这类开口', async () => {
    const src = await readFile(new URL('../../src/session/event/schema.ts', import.meta.url), 'utf8')
    const 联合 = src.slice(src.indexOf('export const SessionEvent = z.discriminatedUnion'))
    expect(联合.slice(0, 联合.indexOf('])')), '判别的键是 type').toContain("z.discriminatedUnion('type'")
    expect(src, '不许 passthrough').not.toContain('.passthrough()')
    expect(src, '不许 catchall').not.toContain('.catchall(')
    expect(src, '不许把 unknown 塞进联合').not.toMatch(/z\.unknown\(\)\s*,\s*\]/)
  })

  it('★ `fold` 保住类型级穷尽检查（`never`）——选①就等于自愿换掉它', async () => {
    const src = await readFile(new URL('../../src/session/fold.ts', import.meta.url), 'utf8')
    expect(src, '穷尽检查还在').toContain('const _exhaustive: never = event')
    expect(src, '并且在 default 分支里 fail loud').toContain('无法识别的未知事件 type')
  })

  it('★ 未知 event type 过不了校验（闭集语义：不认识就拒，不静默当没看见）', () => {
     const 未知 = { sessionId: 's-1', seq: 2, ts: new Date().toISOString(), type: 'domain/record-linked', recordId: 'x' }
    expect(SessionEvent.safeParse(未知).success, '这就是"领域事件"今天进不来的地方（有意）').toBe(false)
  })
})
