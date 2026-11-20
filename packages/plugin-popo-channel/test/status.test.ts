import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG } from '../src/config.ts'
import { DEFAULT_WEBHOOK_PATH, PHASE_NOTE, buildStatus, maskSecret } from '../src/status.ts'

/**
 * 状态面（`pluginPage.json` 的 `status.json`）：
 * ① 只回只读摘要——**任何字段都不含凭据明文**；② 阶段如实标 `config-only`，不假装已连接；
 * ③ 字段与 dsh 版 `/popo/panel/status` 对齐（便于用户/文档对照）。
 */

describe('遮罩与状态', () => {
  it('maskSecret：空 → 空串；短 → 全遮；长 → 头尾各 2 位', () => {
    expect(maskSecret('')).toBe('')
    expect(maskSecret('abc')).toBe('••••')
    expect(maskSecret('abcdef')).toBe('••••')
    expect(maskSecret('POPO-APP-KEY')).toBe('PO••••EY')
  })

  it('configured = appKey 与 appSecret 都填了；webhook 才带回调路径；阶段恒 config-only', () => {
    const now = new Date('2026-11-20T04:00:00.000Z')
    const 空 = buildStatus(DEFAULT_CONFIG, now)
    expect(空).toMatchObject({
      generatedAt: '2026-11-20T04:00:00.000Z',
      phase: 'config-only',
      enabled: true,
      configured: false,
      transport: 'long-connection',
      connection: null,
      lastError: null,
      webhookPath: '',
      chats: [],
      note: PHASE_NOTE,
    })
    expect(空.config).toMatchObject({ appKeySet: false, appSecretSet: false, aesKeySet: false, aesKeyValid: false })

    const 配好 = buildStatus(
      { ...DEFAULT_CONFIG, transport: 'webhook', appKey: 'ak-123456', appSecret: 'as-654321', aesKey: 'k'.repeat(32) },
      now,
    )
    expect(配好.configured).toBe(true)
    expect(配好.webhookPath).toBe(DEFAULT_WEBHOOK_PATH)
    expect(配好.config).toMatchObject({ appKeyMasked: 'ak••••56', appKeySet: true, appSecretSet: true, aesKeySet: true, aesKeyValid: true })
  })

  it('★ 状态 JSON 里搜不到任何凭据明文（只给遮罩/存在性）', () => {
    const status = buildStatus({
      ...DEFAULT_CONFIG,
      appKey: 'PLAINTEXT-KEY-9f8e',
      appSecret: 'PLAINTEXT-SECRET-7d6c',
      aesKey: 'a'.repeat(32),
    })
    const json = JSON.stringify(status)
    expect(json).not.toContain('PLAINTEXT-KEY-9f8e')
    expect(json).not.toContain('PLAINTEXT-SECRET-7d6c')
    expect(json).not.toContain('a'.repeat(32))
  })
})
