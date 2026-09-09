import { describe, expect, it } from 'vitest'

import {
  buildBwrapProfileArgs, buildSandboxProfile, hasActiveSandbox, platformSandboxKind, sandboxLaunch,
} from '../../src/agent/tools/sandbox.ts'

/** C4 跨平台沙箱（spec/sandbox.md 演进）：平台探测 + linux bwrap 计划器纯逻辑（本机 darwin 真跑 seatbelt 另测）。 */

describe('sandbox 平台探测', () => {
  it('platformSandboxKind：darwin→seatbelt，否则 bwrap/none；hasActiveSandbox 与之一致', () => {
    const kind = platformSandboxKind()
    const expected = process.platform === 'darwin' ? 'seatbelt' : process.platform === 'linux' ? 'bwrap' : 'none'
    // linux 上若无 bwrap 则 none——期望放宽为「darwin 固定 seatbelt」
    if (process.platform === 'darwin') expect(kind).toBe('seatbelt')
    else expect(['bwrap', 'none']).toContain(kind)
    expect(hasActiveSandbox()).toBe(kind !== 'none')
  })
})

describe('bwrap 计划器（linux，纯函数）', () => {
  it('buildBwrapProfileArgs：禁网 + bind workspace 可写 + chdir + 只读系统', () => {
    const args = buildBwrapProfileArgs('/ws')
    expect(args).toContain('--unshare-net')
    expect(args).toContain('--proc')
    expect(args).toContain('--bind')
    const bindIdx = args.indexOf('--bind')
    expect(args[bindIdx + 1]).toBe('/ws')
    expect(args[bindIdx + 2]).toBe('/ws')
    expect(args[args.indexOf('--chdir') + 1]).toBe('/ws')
    expect(args).toContain('--ro-bind')
  })

  it('sandboxLaunch 按平台返回（darwin seatbelt 带 profile / 其它回退），不抛', async () => {
    const launch = await sandboxLaunch('/ws')
    expect(launch.command).toBeTruthy()
    if (launch.kind === 'seatbelt') {
      expect(launch.command).toBe('/usr/bin/sandbox-exec')
      expect(launch.args).toContain('-f')
      expect(launch.args).toContain('/bin/bash')
      expect(launch.profilePath).toBeTruthy()
    }
    expect(launch.kind).toBe(platformSandboxKind())
  })
})

describe('seatbelt profile（回归，darwin 真跑由 bash sandbox 集成覆盖）', () => {
  it('profile 结构：allow workspace 写 + deny 破坏面/网络', () => {
    const p = buildSandboxProfile('/ws')
    expect(p).toContain('(allow file-write* (subpath "/ws"))')
    expect(p).toContain('(deny network*)')
  })
})
