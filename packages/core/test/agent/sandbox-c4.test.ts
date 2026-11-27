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

// ro 根来自 `planBwrapSystemRoots()` 的**宿主 FS 现实**（/usr、/bin 等存在才挂）；Windows 上没有这些 POSIX 根，
// 计划器必然产出空 ro-bind 列表——这是环境事实，不是计划器缺陷（linux 上照跑）。
describe.skipIf(process.platform === 'win32')('bwrap 计划器（linux，纯函数）', () => {
  it('buildBwrapProfileArgs：出网默认放行 + bind workspace 可写 + chdir + 只读系统', () => {
    const args = buildBwrapProfileArgs('/ws')
    // 2026-11-27 翻默认：默认放行；显式 allowNetwork:false 才加 --unshare-net
    expect(args).not.toContain('--unshare-net')
    expect(buildBwrapProfileArgs('/ws', { allowNetwork: false })).toContain('--unshare-net')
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
  it('profile 结构：allow workspace 写 + deny 破坏面（网络默认放行、=0 才禁）', () => {
    const p = buildSandboxProfile('/ws')
    expect(p).toContain('(allow file-write* (subpath "/ws"))')
    expect(p).not.toContain('(deny network*)')
    expect(buildSandboxProfile('/ws', { allowNetwork: false })).toContain('(deny network*)')
  })
})

/**
 * R16（spec/skills-portability.md）：技能目录在沙箱里要**挂得进来**（bwrap 只绑工作区 ⇒
 * 外面的一切在命名空间里不存在），且只能**只读**——这是"只加读、不加写"的沙箱那一半。
 */
describe('readOnlyRoots：只读挂进来，写不了（R16）', () => {
  const 技能根 = '/repo/skills'

  it('★ bwrap：技能根是 `--ro-bind`（只读），绝不是 `--bind`（可写）', () => {
    const args = buildBwrapProfileArgs('/ws', { readOnlyRoots: [技能根] })
    const i = args.indexOf(技能根)
    expect(i, '技能根要出现在参数里（否则命名空间里根本看不见它）').toBeGreaterThan(-1)
    expect(args[i - 1], '只读绑定').toBe('--ro-bind')
    // 反方向：任何形态的可写绑定都不许出现
    for (let k = 0; k < args.length - 1; k += 1) {
      if (args[k] === '--bind' && args[k + 1] === 技能根) throw new Error('技能根被可写绑定了')
    }
  })

  it('★ bwrap：不给根时参数与改动前**逐字相同**', () => {
    expect(buildBwrapProfileArgs('/ws')).toEqual(buildBwrapProfileArgs('/ws', { readOnlyRoots: [] }))
    expect(buildBwrapProfileArgs('/ws')).toEqual(buildBwrapProfileArgs('/ws', {}))
  })

  it('★ seatbelt：技能根的写 deny 必须排在 allow workspace **之后**（SBPL 后写覆盖，反了就白 deny）', () => {
    // 用「显式关闭出网」档来验顺序：这样末尾仍有一条 `(deny network*)` 可验「没被 deny 挤到前面」
    const p = buildSandboxProfile('/ws', { readOnlyRoots: [技能根], allowNetwork: false })
    const allowIdx = p.indexOf('(allow file-write* (subpath "/ws"))')
    const denyIdx = p.indexOf(`(deny file-write* (subpath "${技能根}"))`)
    expect(denyIdx, '要有这条 deny').toBeGreaterThan(-1)
    expect(denyIdx, '**顺序**：它必须在 allow workspace 之后').toBeGreaterThan(allowIdx)
    expect(p.indexOf('(deny network*)'), '禁网仍在最后（没被 deny 挤到前面）').toBeGreaterThan(denyIdx)
  })

  it('★ seatbelt：不给根时 profile 与改动前逐字相同', () => {
    expect(buildSandboxProfile('/ws')).toBe(buildSandboxProfile('/ws', { readOnlyRoots: [] }))
  })
})
