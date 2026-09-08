import { describe, expect, it } from 'vitest'

import { buildSandboxProfile, isDarwin } from '../../../src/agent/tools/sandbox.ts'
import { bashTool } from '../../../src/agent/tools/index.ts'

/** Sandbox v1（spec/sandbox.md）：seatbelt 黑名单 profile 生成 + bash sandbox 集成（macOS）。 */

describe('buildSandboxProfile', () => {
  it('生成 profile：allow workspace 写前置 + deny /Users 等破坏面 + deny network', () => {
    const profile = buildSandboxProfile('/Users/alice/work')

    // workspace 写允许（前置）
    expect(profile).toContain('(allow file-write* (subpath "/Users/alice/work"))')
    // 禁写破坏面
    expect(profile).toContain('(deny file-write* (subpath "/Users"))')
    expect(profile).toContain('(deny file-write* (subpath "/etc"))')
    expect(profile).toContain('(deny file-write* (subpath "/System"))')
    expect(profile).toContain('(deny file-write* (subpath "/var"))')
    // 禁网
    expect(profile).toContain('(deny network*)')
  })

  it('workspace 在 /Users 下：allow 子路径必须在 deny /Users 之前（seatbelt 顺序敏感）', () => {
    const profile = buildSandboxProfile('/Users/alice/work')
    const allowIdx = profile.indexOf('(allow file-write* (subpath "/Users/alice/work"))')
    const denyUsersIdx = profile.indexOf('(deny file-write* (subpath "/Users"))')
    expect(allowIdx).toBeGreaterThan(-1)
    expect(denyUsersIdx).toBeGreaterThan(allowIdx) // allow 在前，deny 在后
  })
})

describe.skipIf(!isDarwin())('bash sandbox 集成（macOS sandbox-exec）', () => {
  it('sandbox 下写 /etc 被拒、workspace 内写成功、禁网', async () => {
    const ws = '/tmp' // 测试 workspace

    // workspace 内写成功
    const ok = await bashTool.run({ command: 'touch /tmp/daluo_sb_ws_ok.txt && echo CREATED', cwd: ws, sandbox: { workspace: ws } })
    expect(ok.kind).toBe('success')
    if (ok.kind === 'success') expect(ok.output).toContain('CREATED')

    // 写系统区被拒（黑名单禁写 /etc；touch 失败 → bash 非零 exit → error result）
    const sys = await bashTool.run({ command: 'touch /etc/daluo_sb_x', cwd: ws, sandbox: { workspace: ws } })
    const sysText = sys.kind === 'success' ? (sys.output as string) : sys.message
    expect(sysText).toMatch(/denied|not permitted|operation not permitted/i)

    // 禁网：curl 无法解析
    const net = await bashTool.run({ command: 'curl -sS -m 3 https://example.com 2>&1 | head -1', cwd: ws, sandbox: { workspace: ws } })
    expect(net.kind === 'success' ? (net.output as string) : '').toMatch(/Could not resolve|not permitted/i)

    // 对照：无 sandbox curl 正常
    const nosb = await bashTool.run({ command: 'curl -sS -m 3 -o /dev/null -w "%{http_code}" https://example.com 2>&1', cwd: ws })
    expect(nosb.kind === 'success' ? (nosb.output as string) : '').toContain('200')
  })
})
