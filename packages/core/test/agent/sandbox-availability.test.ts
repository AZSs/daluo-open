import { afterEach, describe, expect, it } from 'vitest'

import {
  SANDBOX_CHAINS,
  hasActiveSandbox,
  platformSandboxKind,
  sandboxAvailability,
  selectSandboxBackend,
  setSandboxProbe,
} from '../../src/agent/tools/sandbox.ts'

/**
 * 沙箱可用性**探针化**（spec/sandbox.md 演进 2026-09-13）。
 *
 * 要锁死的性质：
 * ① 可用性由**探针实测**决定，不由平台猜——装了 bwrap 但内核禁 userns 时必须是 `none`
 *    （旧实现只看 `bwrap --version`，会让 policy 以为有沙箱而**放行裸跑的命令**）；
 * ② 平台链「首个探针通过者胜」；都不通过 → `none` + **可行动**说明；
 * ③ `enforcement` **如实标注**（seatbelt 是黑名单 → `partial`，不得当 `full` 用）；
 * ④ `hasActiveSandbox()` 与 `platformSandboxKind()` 都从同一份可用性派生（不各自猜）。
 */

afterEach(() => setSandboxProbe(undefined)) // 复位注入 + 清缓存，避免跨用例污染

describe('selectSandboxBackend（纯函数：平台链 × 探针）', () => {
  it('darwin + 探针通过 → seatbelt，且 enforcement 如实为 partial（黑名单）', () => {
    const a = selectSandboxBackend('darwin', () => true)
    expect(a.backend).toBe('seatbelt')
    expect(a.enforcement).toBe('partial')
    expect(a.detail).toContain('partial')
  })

  it('linux + 探针通过 → bwrap，enforcement = full（白名单挂载）', () => {
    const a = selectSandboxBackend('linux', () => true)
    expect(a.backend).toBe('bwrap')
    expect(a.enforcement).toBe('full')
  })

  it('★ 探针失败 → none（装了 bwrap 但起不来时必须如实说不可用，不能假称有沙箱）', () => {
    // failureDetail 注入 → 断言纯逻辑；真环境探针失败时的「未装 vs 起不来」区分另测
    const a = selectSandboxBackend('linux', () => false, undefined, () => 'bwrap 未安装（要真跑需 apt-get install -y bubblewrap）')
    expect(a.backend).toBe('none')
    expect(a.enforcement).toBe('none')
    expect(a.detail).toContain('bwrap 未安装')
  })

  it('★ win32 → none，且说明是「缺口 + 有参照」（可行动，不是一句「不支持」）', () => {
    const a = selectSandboxBackend('win32', () => true)
    expect(a.backend).toBe('none')
    expect(a.detail).toContain('Windows')
    expect(a.detail, 'P1-h：「无 OS 隔离」要能被运行时文案直接引用').toContain('无 OS 隔离')
    expect(a.detail).toContain('dsh')
  })

  it('未知平台 → none', () => {
    expect(selectSandboxBackend('freebsd', () => true).backend).toBe('none')
  })

  it('多档链：首个探针通过者胜（第一档失败 → 下探第二档）', () => {
    const chains = { linux: ['bwrap', 'seatbelt'] as const }
    const a = selectSandboxBackend('linux', (b) => b === 'seatbelt', chains)
    expect(a.backend).toBe('seatbelt')
    expect(a.detail).toContain('seatbelt')
  })

  it('生产链本身：darwin 单档 seatbelt / linux 两级 [bwrap, unshare]（full 先 partial 后）/ win32 空链（缺口）', () => {
    expect(SANDBOX_CHAINS['darwin']).toEqual(['seatbelt'])
    expect(SANDBOX_CHAINS['linux'], '两级链（2026-09-20 第二批）：受限容器的可写获救路径就在这第二档上').toEqual(['bwrap', 'unshare'])
    expect(SANDBOX_CHAINS['win32']).toEqual([])
  })
})

describe('sandboxAvailability（进程级缓存 + 注入探针）', () => {
  it('注入探针 false → 无可用沙箱；hasActiveSandbox 与之一致', () => {
    setSandboxProbe(() => false)
    const a = sandboxAvailability()
    // win32 链为空、探针无关，也是 none —— 两种路径都得是 none
    expect(a.backend).toBe('none')
    expect(platformSandboxKind()).toBe('none')
    expect(hasActiveSandbox()).toBe(false)
  })

  it('缓存生效：注入改变后需复位才重算（避免「探针一次偶然失败被永久记住」的反向问题）', () => {
    setSandboxProbe(() => false)
    const first = sandboxAvailability()
    setSandboxProbe(() => true) // 注入会清缓存
    const second = sandboxAvailability()
    expect(first.backend).toBe('none')
    // win32 无链 → 仍 none；有链平台（darwin/linux）→ 变为可用
    if (process.platform === 'darwin' || process.platform === 'linux') {
      expect(second.backend).not.toBe('none')
      expect(hasActiveSandbox()).toBe(true)
    } else {
      expect(second.backend).toBe('none')
    }
  })
})

describe('真环境探针（不打桩，跑当前平台的真实后端）', () => {
  it.skipIf(process.platform !== 'darwin')('darwin：seatbelt 探针真跑通过 → 可用（partial）', () => {
    setSandboxProbe(undefined)
    const a = sandboxAvailability()
    expect(a.backend).toBe('seatbelt')
    expect(a.enforcement).toBe('partial')
  })

  it.skipIf(process.platform !== 'win32')('win32：无后端 → none，说明点明缺口与参照', () => {
    setSandboxProbe(undefined)
    const a = sandboxAvailability()
    expect(a.backend).toBe('none')
    expect(a.detail).toContain('Windows')
  })
})
