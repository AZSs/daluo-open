import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

import {
  assertSafeScriptPath,
  buildUnshareScript,
  probeUnshare,
  SANDBOX_CHAINS,
  sandboxAvailability,
  sandboxRefusal,
  sandboxLaunch,
  setBwrapRun,
  setSandboxChains,
  setSandboxProbe,
  setUnshareRun, buildUnsharePrefixForTest } from '../../../src/agent/tools/sandbox.ts'

/**
 * util-linux `unshare` 后端（spec/sandbox.md 演进「第二批」，四轮诊断 S1–S5）：
 * 链的第二档（bwrap=full 先、unshare=**partial** 后），给受限容器（Sysbox：`--bind` 在 bwrap
 * 的 MS_REMOUNT 路径上挂、但在 mount ns 内的 `mount --bind` 成功）补「可写工作区」。
 * 要钉住的：构造器形状、partial 如实标（不得当 full）、**验证探针**（栅栏真立起来才算过）、
 * 生产链序、云端获救路径、bash 结果写明哪档。
 */

const BIND_FAIL =
  "bwrap: Can't bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination \"/newroot/workspace\" with correct flags: No such file or directory"

/** 队列式假 unshare runner：记录 argv，按次序回预设结果。 */
function scriptedUnshare(runs: { status: number | null }[]) {
  const seen: string[][] = []
  let i = 0
  setUnshareRun((argv) => {
    seen.push([...argv])
    const r = runs[Math.min(i, runs.length - 1)]!
    i += 1
    return { status: r.status, stderr: '' }
  })
  return { seen }
}

afterEach(() => {
  setUnshareRun(undefined)
  setBwrapRun(undefined)
  setSandboxProbe(undefined)
  setSandboxChains(undefined)
  delete process.env.DALUO_REQUIRE_SANDBOX
})

describe('构造器（安装脚本，X1 形态——第 8 轮端到端全绿的那个）', () => {
  it('★ 写形状：ro-overlay 新根（-o ro 初始标志）+ bind ws + bind /dev + tmpfs /tmp + 新 proc + pivot + 卸旧根 + exec', () => {
    const script = buildUnshareScript('/ws')
    expect(script).toContain('mount -o ro -t overlay overlay -o lowerdir=/,upperdir=/tmp/.daluo-sb-up/u,workdir=/tmp/.daluo-sb-up/w /tmp/.daluo-sb-root')
    expect(script).toContain('mount --bind /ws /tmp/.daluo-sb-root/ws')
    expect(script, '必要件①：bind /dev——ro 新根里 /dev/null 只读会断一切重定向（第 8 轮 X3 判的）').toContain('mount --bind /dev /tmp/.daluo-sb-root/dev')
    expect(script, '必要件②：新 proc——overlay 的 /proc 只是底层空目录（第 8 轮 X2 判的）').toContain('mount -t proc proc /tmp/.daluo-sb-root/proc')
    expect(script).toContain('mount -t tmpfs tmpfs /tmp/.daluo-sb-root/tmp')
    expect(script).toContain('pivot_root . mnt')
    expect(script).toContain('umount -l /mnt')
    expect(script).toContain('cd /ws')
    expect(script).toContain('exec "$@"')
    expect(script.indexOf('mount -o ro -t overlay'), '根先立起来，再往上挂可写的件').toBeLessThan(script.indexOf('mount --bind /ws'))
  })

  it('★ 零 MS_REMOUNT（X1 的全部意义）：脚本不出现 remount；且带 -o ro（不是「写了会消失」的 COW 变体）', () => {
    for (const ws of ['/ws', '/repo/a.b_c']) {
      const script = buildUnshareScript(ws)
      expect(script, `本容器禁对既有挂载 remount——bwrap 与旧 unshare 形态都死在这条上：${ws}`).not.toContain('remount')
      expect(script).toContain('-o ro')
    }
    const ro = buildUnshareScript('/ws', { readOnly: true })
    expect(ro).not.toContain('remount')
    expect(ro).toContain('-o ro')
  })

  it('★ 只读形状：无 ws bind（ro 根下全树已只读——ro 是 rw 的子集），其余件齐', () => {
    const ro = buildUnshareScript('/ws', { readOnly: true })
    expect(ro).not.toContain('mount --bind /ws ')
    expect(ro).toContain('mount -o ro -t overlay')
    expect(ro).toContain('mount --bind /dev')
    expect(ro).toContain('mount -t proc proc')
  })

  it('★ 路径门：workspace 越出安全字符集（引号/空格/`$`）⇒ throw（脚本注入面，fail loud 不转义）', () => {
    for (const bad of ["/ws'q", '/a b', '/w$x', '/`x`', '']) {
      expect(() => assertSafeScriptPath(bad), `要抛：${JSON.stringify(bad)}`).toThrow()
      expect(() => buildUnshareScript(bad), `构造器也要抛（同一条门）：${JSON.stringify(bad)}`).toThrow()
    }
  })
})

describe('enforcement 与生产链（不得把 partial 当 full；full 先 partial 后）', () => {
  it('★ unshare 的 enforcement 必须是 partial（根树只读是真的，/tmp、/mnt 等独立挂载不在栅栏内）', () => {
    // 这台机器是什么平台都要走同一套注入链：win32 也给同名链，否则在 Windows 上会落到「无后端」
    setSandboxChains({ darwin: ['unshare'], win32: ['unshare'] })
    setSandboxProbe((b) => b === 'unshare')
    const av = sandboxAvailability()
    expect(av.backend).toBe('unshare')
    expect(av.enforcement, 'partial 如实标——把 partial 当 full 用是 spec 明令禁止的').toBe('partial')
  })

  it('★ 生产链：linux = [bwrap, unshare]（同一形状两条都能起时，永远用更严的那档）', () => {
    expect([...SANDBOX_CHAINS.linux!]).toEqual(['bwrap', 'unshare'])
  })
})

describe('验证探针：通过 = 栅栏真立起来了（不是「能起进程」）', () => {
  it('★ argv 含三件套 + 拒写检查：bind / remount,ro / / 新 proc / touch /usr 必须被拒 / exec /bin/true', () => {
    const { seen } = scriptedUnshare([{ status: 0 }])
    expect(probeUnshare()).toBe(true)
    const argv = seen[0]!
    expect(argv.slice(0, 4)).toEqual(['--mount', '--net', '--propagation', 'private'])
    expect(argv[4]).toBe('--')
    const script = argv[7]!
    expect(script).toContain('mount -o ro -t overlay overlay')
    expect(script).toContain(`mount --bind /tmp /tmp/.daluo-sb-root/tmp`)
    expect(script).toContain('mount --bind /dev /tmp/.daluo-sb-root/dev')
    expect(script).toContain('mount -t proc proc /tmp/.daluo-sb-root/proc')
    expect(script, '拒写检查：ro 根上写 /usr 居然成功 ⇒ 栅栏没立（EROFS 才算过）').toContain('touch /usr/.daluo-sb-deny')
    expect(script, '新 proc 挂没挂要验（不挂则 /proc/self 不存在）').toContain('test -d /proc/self')
    expect(script, '零 MS_REMOUNT——探针自己也不许用 remount').not.toContain('remount')
    expect(script).toContain('exec /bin/true')
  })

  it('★ 栅栏没立（exit 4）/ 进程起不来（exit 1）⇒ 都算探针失败', () => {
    scriptedUnshare([{ status: 4 }])
    expect(probeUnshare(), 'exit 4 = 拒写检查失败——能起进程不等于有栅栏').toBe(false)
    scriptedUnshare([{ status: 1 }])
    expect(probeUnshare()).toBe(false)
  })
})

describe('链序与云端获救（分派走 resolveChainForShape 的链序，不是平台后门）', () => {
  it('★ 云端获救：bwrap 可写形状挂（容器原文）⇒ 落 unshare 档，launch 给出完整的 spawn argv', async () => {
    setSandboxChains({ darwin: ['bwrap', 'unshare'], win32: ['bwrap', 'unshare'] })
    setSandboxProbe((b) => b === 'unshare')
    setBwrapRun(() => ({ status: 1, stderr: BIND_FAIL }))
    const launch = await sandboxLaunch('/ws', {})
    expect(launch.kind, 'bwrap 形状挂 ⇒ 链落到第二档（partial），可写工作区回来了').toBe('unshare')
    expect(launch.command).toBe('unshare')
    const args = launch.args
    // 2026-11-27 起默认放行出网 ⇒ 前缀只有 `--mount --propagation private`（无 `--net`）；
    // 显式 `allowNetwork:false` 时前缀多一项，后续下标整体后移。
    expect(args).not.toContain('--net')
    expect(args[3]).toBe('--')
    expect(args[4]).toBe('/bin/bash')
    expect(args[5]).toBe('-c')
    expect(args[6]).toContain('mount --bind /ws /tmp/.daluo-sb-root/ws')
    expect(args.at(-1), '交接位是 /bin/bash——bash 工具追加 -c <cmd> 后正好 exec "$@"').toBe('/bin/bash')
    expect(launch.detail).toContain('partial')
  })

  it('★ full 优先：同一形状 bwrap 也能起 ⇒ 用 bwrap（链序 full 先 partial 后，不倒挂）', async () => {
    setSandboxChains({ darwin: ['bwrap', 'unshare'], win32: ['bwrap', 'unshare'] })
    setSandboxProbe((b) => b === 'unshare')
    setBwrapRun(() => ({ status: 0, stderr: '' }))
    const launch = await sandboxLaunch('/ws', {})
    expect(launch.kind, '两条都能起时用更严的那档').toBe('bwrap')
  })
})

describe('bash 结果写明哪档（降级不静默）', () => {
  it('★ 结构判据：bash.ts 在 unshare 档把档位说明写进结果（本机无 unshare 二进制，端到端跑不了；档位文案行为由上一组的 detail 判据钉）', async () => {
    const src = readFileSync('packages/core/src/agent/tools/bash.ts', 'utf8')
    expect(src, 'unwrap·partial 那行要在结果里出现（launch.kind === \'unshare\' 分支）').toContain("launch.kind === 'unshare'")
    expect(src).toContain('partialTier')
  })
})


describe('可诊断性：每一档的失败原因都进拒门文案（云端第 5 轮的教训）', () => {
  it('★ bwrap 挡在前面时，unshare 的判负原因不再被吞——detail 同时带两档的原文，拒门文案原样带出', async () => {
    setSandboxChains({ darwin: ['bwrap', 'unshare'], win32: ['bwrap', 'unshare'] })
    setSandboxProbe(undefined) // 真分派：能力探针走 DEFAULT_PROBES（探针真跑，stderr 才有留档）
    setBwrapRun(() => ({ status: 1, stderr: BIND_FAIL }))
    setUnshareRun(() => ({ status: 4, stderr: 'mount: /: permission denied' })) // 第 5 轮 U1 的原文形态
    process.env.DALUO_REQUIRE_SANDBOX = '1'
    const launch = await sandboxLaunch('/ws', {})
    expect(launch.kind).toBe('none')
    expect(launch.detail, '第一档的原因（bwrap 原文）在').toContain("Can't bind mount /oldroot/workspace")
    expect(launch.detail, '第二档的原因（unshare 判负 stderr）在——旧实现 shapeFailure ?? … 会吞掉它').toContain('permission denied')
    const refusal = sandboxRefusal(launch)
    expect(String(refusal), 'REQUIRE 门的拒话要把两档原因都带给用户/模型（否则要另发一轮容器诊断）').toContain('permission denied')
    expect(String(refusal)).toContain("Can't bind mount")
  })
})

/**
 * **放行出网时 unshare 的前缀**（2026-11-27）：`--net` 去掉，其余不变。
 * 探针**不**跟着变（它验的是「沙箱起不起得来」，与放不放网无关，保持最严形态）。
 */
describe('unshare：放行出网（allowNetwork）', () => {
  it('★ `allowNetwork:false` 的前缀含 `--net`（禁网，内核强制）', () => {
    expect(buildUnsharePrefixForTest(false)).toEqual(['--mount', '--net', '--propagation', 'private'])
  })
  it('★ 放行时去掉 `--net`（默认档即此形态），`--mount` 与 `--propagation private` 仍在（否则不是沙箱）', () => {
    const p = buildUnsharePrefixForTest(true)
    expect(p).not.toContain('--net')
    expect(p).toContain('--mount')
    expect(p).toContain('--propagation')
  })
  it('★ 探针永远带 `--net`（不随放行旋钮变）', () => {
    const { seen } = scriptedUnshare([{ status: 0 }])
    expect(probeUnshare()).toBe(true)
    expect(seen[0]!.slice(0, 2), '探针最严形态').toEqual(['--mount', '--net'])
  })
})
