import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG } from '../src/config.ts'
import type { LongConnectionStatus } from '../src/long-connection.ts'
import type { RuntimeSnapshot } from '../src/status.ts'
import { DEFAULT_WEBHOOK_PATH, buildStatus, maskSecret, phaseNote } from '../src/status.ts'

/**
 * 状态面（`pluginPage.json` 的 `status.json`）：
 * ① 只回只读摘要——**任何字段都不含凭据明文**；② 阶段如实反映运行时（不假装已连接）；
 * ③ 会话条目只给「哪个会话 ↔ 哪个大罗 logFile」，不含消息正文。
 */

const 连接 = (over: Partial<LongConnectionStatus> = {}): LongConnectionStatus => ({
  state: 'connected',
  connected: true,
  attempt: 0,
  robotUid: 'robot-1',
  lastError: '',
  ...over,
})

const 快照 = (over: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot => ({
  connection: null,
  chats: [],
  lastError: '',
  ...over,
})

describe('遮罩与阶段', () => {
  it('maskSecret：空 → 空串；短 → 全遮；长 → 头尾各 2 位', () => {
    expect(maskSecret('')).toBe('')
    expect(maskSecret('abc')).toBe('••••')
    expect(maskSecret('abcdef')).toBe('••••')
    expect(maskSecret('POPO-APP-KEY')).toBe('PO••••EY')
  })

  it('阶段：disabled / unconfigured / connecting / connected / reconnecting / error 各有一句话', () => {
    expect(buildStatus({ ...DEFAULT_CONFIG, enabled: false }).phase).toBe('disabled')
    expect(buildStatus(DEFAULT_CONFIG).phase).toBe('unconfigured')
    expect(buildStatus({ ...DEFAULT_CONFIG, appKey: 'k', appSecret: 's' }).phase).toBe('connecting')
    const 配好 = { ...DEFAULT_CONFIG, appKey: 'k', appSecret: 's' }
    expect(buildStatus(配好, 快照({ connection: 连接() })).phase).toBe('connected')
    expect(buildStatus(配好, 快照({ connection: 连接({ state: 'reconnecting', connected: false }) })).phase).toBe('reconnecting')
    expect(buildStatus(配好, 快照({ lastError: '连不上' })).phase).toBe('error')
    expect(phaseNote('connected', '')).toContain('长连接已建立')
    expect(phaseNote('error', '连不上')).toContain('连不上')
  })
})

describe('状态字段', () => {
  it('configured = appKey 与 appSecret 都填了；webhook 才带回调路径；connection/chats 来自运行时', () => {
    const now = new Date('2026-11-20T04:00:00.000Z')
    const 空 = buildStatus(DEFAULT_CONFIG, 快照(), now)
    expect(空).toMatchObject({
      generatedAt: '2026-11-20T04:00:00.000Z',
      phase: 'unconfigured',
      enabled: true,
      configured: false,
      transport: 'long-connection',
      connection: null,
      lastError: '',
      pending: 0,
      webhookPath: '',
      chats: [],
    })
    expect(空.config).toMatchObject({
      appKeySet: false,
      appSecretSet: false,
      aesKeySet: false,
      daluoBaseUrl: 'http://127.0.0.1:3000',
      daluoTokenSet: false,
    })

    const 配好 = buildStatus(
      { ...DEFAULT_CONFIG, transport: 'webhook', appKey: 'ak-123456', appSecret: 'as', aesKey: 'k'.repeat(32), daluoToken: 't' },
      快照({
        connection: 连接({ robotUid: 'r-9' }),
        chats: [{ chatId: 'grp-1', sessionType: 3, logFile: 's-1.jsonl', lastUsed: '2026-11-20T03:00:00.000Z' }],
      }),
      now,
    )
    expect(配好.configured).toBe(true)
    expect(配好.webhookPath).toBe(DEFAULT_WEBHOOK_PATH)
    expect(配好.config).toMatchObject({ appKeyMasked: 'ak••••56', daluoTokenSet: true })
    expect(配好.connection?.robotUid).toBe('r-9')
    expect(配好.chats).toEqual([
      { key: '3:grp-1', chatId: 'grp-1', sessionType: 3, logFile: 's-1.jsonl', lastUsed: '2026-11-20T03:00:00.000Z' },
    ])
  })

  it('★ 状态 JSON 里搜不到任何凭据明文（只给遮罩/存在性）', () => {
    const status = buildStatus({
      ...DEFAULT_CONFIG,
      appKey: 'PLAINTEXT-KEY-9f8e',
      appSecret: 'PLAINTEXT-SECRET-7d6c',
      aesKey: 'a'.repeat(32),
      daluoToken: 'PLAINTEXT-TOKEN-1a2b',
    })
    const json = JSON.stringify(status)
    expect(json).not.toContain('PLAINTEXT-KEY-9f8e')
    expect(json).not.toContain('PLAINTEXT-SECRET-7d6c')
    expect(json).not.toContain('a'.repeat(32))
    expect(json).not.toContain('PLAINTEXT-TOKEN-1a2b')
  })
})

/**
 * **让路阶段**（`spec/popo-channel.md` 决策 7，2026-11-26）。
 *
 * 现场：同机三个 daluo 各连一条 POPO 长连接 ⇒ 一条消息回三遍。非首个进程现在主动不连，
 * 状态面必须**如实说「让路」**——报 `connecting` / `error` 都是在编（本进程压根没建连接）。
 */
describe('让路（held-elsewhere）', () => {
  const 配好的 = { ...DEFAULT_CONFIG, enabled: true, appKey: 'ak', appSecret: 'as' }

  it('[AC-6] ★ 让路优先于连接状态：没连接也不许报 connecting', () => {
    const s = buildStatus(配好的, { connection: null, chats: [], lastError: '', heldElsewhere: { pid: 28554 } })
    expect(s.phase).toBe('held-elsewhere')
    expect(s.note).toContain('已有另一个 daluo 实例')
    expect(s.note, '要让用户知道怎么接回（自动 + 立刻两条路都要说）').toContain('最迟约 1 分钟自动接回')
    expect(s.note).toContain('重启本进程可立刻接回')
    // 状态 JSON 要给出「谁在收」——只写日志的话用户得去翻 stderr（第一轮审查 P1-4）
    expect(s.heldBy, 'pid 进状态面（不是凭据，没有安全问题）').toBe(28554)
  })

  it('[AC-6] ★ 让路时**不冒领错误**：lastError 为空就不该说「通道异常」', () => {
    const s = buildStatus(配好的, { connection: null, chats: [], lastError: '', heldElsewhere: { pid: 1 } })
    expect(s.heldBy).toBe(1)
    expect(s.lastError).toBe('')
    expect(s.note).not.toContain('异常')
  })

  it('[AC-6] ★ 让路时聊天状态照旧可见（只读面不因为让路变空）', () => {
    const s = buildStatus(配好的, {
      connection: null, chats: [{ sessionType: 1, chatId: 'c', logFile: 's-1.jsonl', lastUsed: '2026-11-26T00:00:00.000Z' }],
      lastError: '', heldElsewhere: { pid: 1 },
    })
    expect(s.chats).toHaveLength(1)
  })

  it('[AC-6] ★ 对照组：没有 heldElsewhere 时仍按连接状态走（零回归）', () => {
    const s = buildStatus(配好的, { connection: null, chats: [], lastError: '' })
    expect(s.phase).toBe('connecting')
    expect(s.heldBy, '没让路 ⇒ heldBy 是 null 而不是 undefined').toBeNull()
  })
})
