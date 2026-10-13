import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { replayFile, renderSession } from '../../src/session/replay.ts'

/**
 * **无 key 的录制会话回放**（`TODO.md` 的 `G10-10`；上游 `F§2I39`：dsh 的
 * `test-support/session-snapshot` + `pnpm run test:snapshot`（真 profile 启动、**keyless 重放**）+ `snapshots/AGENTS.md`
 * 的**所有权约定**）。
 *
 * 本仓的落法（**不引新框架**）：
 *
 * 1. **一份冻结的真日志当夹具**（`fixtures/session-recorded-v1.jsonl`）：由 `scripts/record-session-fixture.ts`
 *    用**真 `AgentRunner` + 脚本化 LLM**（离线、不要 key）跑出来的**一次真会话**，含一轮真正的工具往返
 *    （read → write → 收尾）。它就是「录制」：字节冻结进仓，判据拿它当输入。
 * 2. 判据钉三件事：**夹具没被顺手改**（sha256）、**今天这个版本仍读得懂/折得出**（只读向前兼容的真数据回归）、
 *    **重放 ≡ 当时**（折出的请求与原会话一致 + 规范化重序列化与磁盘逐字相同）。
 * 3. **所有权约定**（就近放，不在仓根堆「快照大锅」）：夹具放**读它的那条判据旁边**（`test/fixtures/`），
 *    **owner = 读它的判据**；要重录就跑那个脚本并**显式更新这里的 sha 常量**（顺手改夹具会当场红）。
 *
 * **边界（如实记）**：本仓**不做**「真 provider 的录制回放」（那要先花一次真 key、且把 provider 的原始响应冻进仓）；
 * 本仓的 mock 是**手写的脚本化 LLM**（形状照真 provider）。这条判据的价值不在「复现某次线上回答」，
 * 而在「**冻住一份真会话，证明将来的改动没有把老日志读坏/折坏**」。
 */

const FIXTURE = join(import.meta.dirname, '..', 'fixtures', 'session-recorded-v1.jsonl')

/** 夹具的 sha256（**前半段**，够辨认且不占屏）——变了就要显式更新（见文件头「重录」）。 */
const FIXTURE_SHA256_PREFIX = '6488acb980b6f84915e0179ce0734eb4'

// 读**字节**（不是 utf8 文本）：sha 判据必须对着磁盘原字节算，转码过的比较会漏掉 BOM/换行差异
const BYTES = readFileSync(FIXTURE)
const TEXT = BYTES.toString('utf8')

describe('录制会话回放（G10-10：无 key 的夹具 + 只读向前兼容的真数据回归）', () => {
  it('★ 夹具冻结：sha256 前缀对得上（顺手改夹具 ⇒ 红；要改就重录并显式更新常量）', () => {
    const sha = createHash('sha256').update(BYTES).digest('hex')
    expect(
      sha.slice(0, FIXTURE_SHA256_PREFIX.length),
      '夹具变了。若是**有意重录**：`node scripts/record-session-fixture.ts --write` 之后把本文件里的 '
        + 'FIXTURE_SHA256_PREFIX 一起更新（并在提交说明里写清为什么重录）。',
    ).toBe(FIXTURE_SHA256_PREFIX)
  })

  it('★ 零迁移可读：老日志今天仍能 restore，事件序列与 seq 链都对得上', async () => {
    const log = await EventLog.restore(FIXTURE)
    expect(log.snapshot().map((e) => e.type)).toEqual([
      'session/created', 'message/user', 'prompt/system', 'context/injected',
      'message/assistant', 'tool/result', 'message/assistant', 'tool/result', 'message/assistant',
    ])
    expect(log.snapshot().map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(log.state.sessionId).toBe('s-recorded')
  })

  it('★ 重放 ≡ 当时：折出的请求与原会话一致（含两次工具调用的**原参数**）', async () => {
    const log = await EventLog.restore(FIXTURE)
    const msgs = foldToLlmMessages(log.state) as unknown as {
      role: string
      content?: unknown
      tool_calls?: { id: string; function: { name: string; arguments: string } }[]
    }[]
    // 第一条是真实用户消息；第二条是**动态上下文块**（`context/injected` 折成的 user 侧消息——
    // 「模型可见 ⟺ 已持久引用」）⇒ 它也在重放里，正是「重放 ≡ 当时」要说的
    expect(msgs.map((m) => m.role)).toEqual(['user', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
    expect(msgs[0]!.content).toBe('把 a.txt 改成 v2')
    expect(String(msgs[1]!.content)).toContain('[context:workspace]\n工作目录：/tmp/daluo-recorded-fixture')
    expect(msgs[2]!.tool_calls!.map((c) => c.function.name)).toEqual(['read_file'])
    expect(msgs[4]!.tool_calls!.map((c) => c.function.name)).toEqual(['write_file'])
    expect(JSON.parse(msgs[4]!.tool_calls![0]!.function.arguments)).toEqual({
      path: '/tmp/daluo-recorded-fixture/a.txt', content: 'v2\n',
    })
    expect(msgs[6]!.content).toBe('改好了：a.txt 现在是 v2。')
    // 请求**合法**：两次工具调用都拿到了结果（不是悬空调用）
    expect(log.state.toolCalls.get('r1')?.output).toBe('v1\n')
    expect(log.state.toolCalls.get('w1')?.output).toBeTruthy()
  })

  it('★ 规范化重序列化 ≡ 磁盘正文（重放没有在「理解」的过程中改写它）', async () => {
    const replayed = await replayFile(FIXTURE)
    const 正文 = TEXT.split('\n').slice(1).join('\n') // 去掉版本头那一行
    expect(renderSession(replayed.events)).toBe(正文)
  })
})
