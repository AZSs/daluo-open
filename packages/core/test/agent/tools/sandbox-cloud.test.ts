import { existsSync, readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

import { bashTool } from '../../../src/agent/tools/bash.ts'
import {
  buildBwrapProfileArgs,
  isProcMountFailure,
  planBwrapSystemRoots,
  probeBwrap,
  probeBwrapShape,
  probeSeatbeltCore,
  sandboxEffectiveKind,
  sandboxLaunch,
  resolveChainForShape,
  sandboxAvailability,
  sandboxRefusal,
  selectSandboxBackend,
  setSandboxChains,
  setBwrapRun,
  setSandboxProbe,
} from '../../../src/agent/tools/sandbox.ts'
import { createTerminalTool } from '@daluo/terminal'
import { 有可用POSIX壳 } from '../../helpers/posix-shell.ts'

/**
 * 云端容器的 bwrap 失败（spec/sandbox.md 演进节，2026-09-20）：四轮公网诊断确证
 * 「3 参探针过、真参数挂」是**结构性的**——`--proc` 被容器挡（/proc/interrupts 被设备节点盖住）
 * 且**可写 `--bind` 一律挂**（MS_REMOUNT ENOENT），而 `--ro-bind` 全过。
 * 本文件把三道修法逐条钉住：探针=真构造器产物、构造器按存在性挂、REQUIRE fail-closed 门。
 * stderr 原文**逐字取自诊断**（`.scratch/serve-public/cloud-bwrap-evidence.md`）——判据要认得真形态。
 */

const PROC_FAIL_OLDROOT =
  'bwrap: Can\'t bind mount oldroot/proc on /newroot/proc: Unable to apply mount flags: remount "/newroot/proc/interrupts": Not a directory'
const PROC_FAIL_NEW = 'bwrap: Can\'t mount proc on /newroot/proc: No such file or directory'
const PROC_FAIL_EPERM = 'bwrap: Can\'t mount proc on /newroot/proc: Operation not permitted'
const PROC_FAIL_EINVAL = 'bwrap: Can\'t mount proc on /newroot/proc: Invalid argument'
const BIND_FAIL =
  'bwrap: Can\'t bind mount /oldroot/workspace on /newroot/workspace: Unable to remount destination "/newroot/workspace" with correct flags: No such file or directory'

/** 队列式假 runner：按调用次序回预设结果，并记录每次收到的 argv（判「探针=构造器产物」靠它）。 */
function scripted(runs: { status: number | null; stderr?: string }[]) {
  const seen: string[][] = []
  let i = 0
  setBwrapRun((argv) => {
    seen.push([...argv])
    const r = runs[Math.min(i, runs.length - 1)]!
    i += 1
    return { status: r.status, stderr: r.stderr ?? '' }
  })
  return { seen }
}

/**
 * bwrap / seatbelt 都是 POSIX 后端；Windows 没有 OS 沙箱（`sandbox.ts` 对 `win32` 空链直接判 none），
 * 下面依赖「构造器产物 / 形状探针 / 平台链」的判据在 Windows 上无从成立 —— 按平台门如实跳过，
 * macOS/Linux 照跑（`DALUO_REQUIRE_SANDBOX` 里不依赖真 spawn 壳的用例不受影响，仍在 Windows 上跑）。
 */
const 有OS沙箱后端 = process.platform !== 'win32'

afterEach(() => {
  setBwrapRun(undefined)
  setSandboxProbe(undefined)
  setSandboxChains(undefined)
  delete process.env.DALUO_REQUIRE_SANDBOX
})

describe.skipIf(!有OS沙箱后端)('构造器：系统根按存在性挂 + proc 降级档', () => {
  it('★ /lib64（或 /lib）不存在 ⇒ 不出现在参数里，且被如实列入 skipped（不是静默跳过）', () => {
    const { roots, skipped } = planBwrapSystemRoots((p) => p !== '/lib64')
    expect(roots).toEqual(['/usr', '/bin', '/lib'])
    expect(skipped, '缺的根要能被观测到（无条件的 --ro-bind 是独立于 proc 的第二处失败）').toEqual(['/lib64'])
    const args = buildBwrapProfileArgs('/ws')
    expect(args.join(' '), '构造器用真实 existsSync——本机没有的根不进参数').not.toContain('/lib64 /lib64')
    // 注入面确定性地钉两头：全存在 ⇒ 四个都在
    const full = buildBwrapProfileArgs('/ws')
    expect(planBwrapSystemRoots(() => true).roots).toHaveLength(4)
    expect(full).toContain('--ro-bind')
  })

  it('★ proc:"none"（降级档）⇒ 无 --proc；缺省 fresh 有', () => {
    expect(buildBwrapProfileArgs('/ws', { proc: 'none' }).includes('--proc')).toBe(false)
    expect(buildBwrapProfileArgs('/ws').includes('--proc')).toBe(true)
  })
})

describe('形状探针：探针必须跑**真实构造器**的产物（fork-killer）', () => {
  it('★ 探针发出的 argv = [构造器产物…, /bin/true]——与真跑只差 payload，不再有第二套参数', () => {
    const { seen } = scripted([{ status: 0 }])
    const plan = probeBwrapShape('/ws', { readOnly: true })
    expect(plan.ok).toBe(true)
    expect(seen[0], '探针 argv 必须逐字等于构造器在这个 (workspace, 档) 上的产物 + 探针 payload').toEqual([
      ...buildBwrapProfileArgs('/ws', { readOnly: true, proc: 'fresh' }),
      '/bin/true',
    ])
  })

  it('★ proc 失败（云端原文）⇒ 重试一次 no-proc 形态；起得来 ⇒ 降级档可用且参数里真没有 --proc', () => {
    const { seen } = scripted([
      { status: 1, stderr: PROC_FAIL_OLDROOT },
      { status: 0 },
    ])
    const plan = probeBwrapShape('/ws', {})
    expect(plan.ok).toBe(true)
    expect(plan.proc).toBe('none')
    expect(plan.args.includes('--proc')).toBe(false)
    expect(seen[1], '重试的那次必须也是构造器产物（no-proc 形态），不是手写字面量').toEqual([
      ...buildBwrapProfileArgs('/ws', { proc: 'none' }),
      '/bin/true',
    ])
    expect(plan.detail, '降级要可观测（说了降了什么）').toContain('降级')
  })

  it('★ 可写 bind 失败（云端原文，非 proc 错）⇒ ok:false 且失败原文出现在 detail——不装可用', () => {
    scripted([
      { status: 1, stderr: BIND_FAIL },
      { status: 1, stderr: BIND_FAIL },
    ])
    const plan = probeBwrapShape('/ws', {})
    expect(plan.ok, '云端容器上可写形状起不来——这是事实，fail-closed').toBe(false)
    expect(plan.detail).toContain("Can't bind mount /oldroot/workspace")
  })

  it('★ 降级重试也失败 ⇒ ok:false（重试不是免死金牌）', () => {
    scripted([
      { status: 1, stderr: PROC_FAIL_NEW },
      { status: 1, stderr: BIND_FAIL },
    ])
    const plan = probeBwrapShape('/ws', {})
    expect(plan.ok).toBe(false)
    expect(plan.detail).toContain('降级重试')
  })
})

describe('proc 失败分类器：窄（对齐 codex is_proc_mount_failure）', () => {
  it('★ 四种容器原文都认；bind/workspace 类失败与杂错不认（不许把别的锅读成 proc）', () => {
    for (const stderr of [PROC_FAIL_OLDROOT, PROC_FAIL_NEW, PROC_FAIL_EPERM, PROC_FAIL_EINVAL]) {
      expect(isProcMountFailure(stderr), `要认：${stderr.slice(0, 60)}…`).toBe(true)
    }
    expect(isProcMountFailure(BIND_FAIL), 'workspace bind 失败不是 proc 的锅').toBe(false)
    expect(isProcMountFailure('bwrap: Can\'t mount proc on /newroot/proc-ish: 无 errno 措辞')).toBe(false)
    expect(isProcMountFailure('some random error')).toBe(false)
  })
})

describe.skipIf(!有OS沙箱后端)('能力探针（hasActiveSandbox 那扇门）与 launch 同源', () => {
  it('★ 云端形态（可写 bind 恒挂）⇒ 能力探针 false ⇒ backend none——policy 自动放行门不再被骗', () => {
    // 旧 3 参探针在云端容器上是**通过**的（证据 A0 基线）；真参数（含 --bind）才是挂的。
    // 这条判据防的正是「能力=true 而可写沙箱根本起不来 ⇒ 假保护」。
    scripted([{ status: 1, stderr: BIND_FAIL }])
    expect(probeBwrap()).toBe(false)
    const av = selectSandboxBackend('linux', (b) => (b === 'bwrap' ? probeBwrap() : false))
    expect(av.backend).toBe('none')
  })

  it('★ proc 挡但 bind 能起 ⇒ 能力 true（降级感知——形态由 launch 时的形状探针定）', () => {
    scripted([
      { status: 1, stderr: PROC_FAIL_OLDROOT },
      { status: 0 },
    ])
    expect(probeBwrap()).toBe(true)
  })

  it('★ launch 与能力同形状（缓存共享）：云端容器上 sandboxLaunch 返回 none + 失败原文', async () => {
    setSandboxChains({ darwin: ['bwrap'] })
    setSandboxProbe(() => true) // 本机是 macOS：伪造「平台后端=bwrap」，让 launch 走 bwrap 形状分支
    scripted([{ status: 1, stderr: BIND_FAIL }])
    const launch = await sandboxLaunch('/ws', {})
    expect(launch.kind).toBe('none')
    expect(launch.detail).toContain("Can't bind mount /oldroot/workspace")
    expect(launch.command, '回落的是默认 shell，不是 bwrap').toBeTruthy()
  })

  it('★ 只读形状在云端容器上仍可用（--ro-bind 全过）⇒ sandboxLaunch 返回 bwrap', async () => {
    setSandboxChains({ darwin: ['bwrap'] })
    setSandboxProbe(() => true)
    scripted([{ status: 0 }])
    const launch = await sandboxLaunch('/ws', { readOnly: true })
    expect(launch.kind).toBe('bwrap')
    // 2026-11-27 翻默认：出网默认放行 ⇒ 默认不加 --unshare-net；显式关闭才加
    expect(launch.args).not.toContain('--unshare-net')
    const 关网 = await sandboxLaunch('/ws', { readOnly: true, allowNetwork: false })
    expect(关网.args).toContain('--unshare-net')
    expect(launch.detail).toBeTruthy()
  })
})

describe('DALUO_REQUIRE_SANDBOX：fail-closed 门（缺省关）', () => {
  /** 本机（darwin）上强制「无后端」：清空平台链 ⇒ platformSandboxKind=none。 */
  const forceNoBackend = (): void => setSandboxChains({ darwin: [], linux: ['bwrap'] })

  it('★ 缺省（不设 env）⇒ 不拦；声明非 1 也不拦', () => {
    delete process.env.DALUO_REQUIRE_SANDBOX
    expect(sandboxRefusal({ kind: 'none' })).toBeUndefined()
    expect(sandboxRefusal({ kind: 'bwrap' })).toBeUndefined()
    process.env.DALUO_REQUIRE_SANDBOX = '0'
    expect(sandboxRefusal({ kind: 'none' }), '只有精确的 "1" 才开门').toBeUndefined()
  })

  it('★ bash：REQUIRE=1 且无沙箱 ⇒ 拒绝执行，消息带原因与出口（不是静默裸跑）', async () => {
    forceNoBackend()
    process.env.DALUO_REQUIRE_SANDBOX = '1'
    const out = (await bashTool.run({ command: 'echo hi', sandbox: { workspace: '/tmp' } })) as { kind: string; message?: string }
    expect(out.kind).toBe('error')
    expect(String(out.message)).toContain('已拒绝执行')
    expect(String(out.message), '要说清是哪道门').toContain('DALUO_REQUIRE_SANDBOX')
    expect(String(out.message), '要给出口（对齐 Tianshu 的死路→动作）').toContain('只读命令')
  })

  it('★ bash：档位没注入沙箱（危险档）也拒——该开关的环境里 bash 一律要有围栏', async () => {
    forceNoBackend()
    process.env.DALUO_REQUIRE_SANDBOX = '1'
    const out = (await bashTool.run({ command: 'echo hi' })) as { kind: string; message?: string }
    expect(out.kind).toBe('error')
    expect(String(out.message)).toContain('已拒绝执行')
  })

  it.skipIf(!有可用POSIX壳())('★ bash：门关着（缺省）⇒ 照跑，但「policy 要了沙箱而本次没有」必须写进结果', async () => {
    forceNoBackend()
    const out = (await bashTool.run({ command: 'echo hi', sandbox: { workspace: '/tmp' } })) as { kind: string; output?: string }
    expect(out.kind, `应照常执行：${JSON.stringify(out)}`).toBe('success')
    expect(String(out.output)).toContain('hi')
    expect(String(out.output), '缺口可见才可能被决定——不许静默裸跑').toContain('未在 OS 沙箱内执行')
  })

  it('★ bash：档位没要沙箱且门关着 ⇒ 不加说明行（那是设计，不是缺口——别灌噪声）', async () => {
    forceNoBackend()
    const out = (await bashTool.run({ command: 'echo hi' })) as { kind: string; output?: string }
    expect(out.kind).toBe('success')
    expect(String(out.output)).not.toContain('未在 OS 沙箱内执行')
  })

  it('★ bash：**否定退出码**支也必须带「未在 OS 沙箱内执行」（G2-20 自审修正：三支共用收尾）', async () => {
    // 此前只有成功支拼沙箱说明行——而「刚才那条命令没围栏」恰恰是最需要知道的，
    // 却在 grep 无匹配（否定退出码）这条路上静默丢掉。
    forceNoBackend()
    // 已有文件 + 找不到的串 ⇒ exit 1（否定），不是 exit 2（文件不存在 = 真故障）
    const out = (await bashTool.run({ command: 'grep -n zzz-not-here /etc/hosts', sandbox: { workspace: '/tmp' } })) as {
      kind: string
      output?: string
      exitSemantics?: { code: number }
    }
    expect(out.kind).toBe('success')
    expect(out.exitSemantics?.code).toBe(1)
    expect(String(out.output), '缺口可见性不因结果分类而变').toContain('未在 OS 沙箱内执行')
  })

  it('★ terminal：REQUIRE=1 且无沙箱 ⇒ open 直接拒（会话都不开），list 保持空', async () => {
    forceNoBackend()
    process.env.DALUO_REQUIRE_SANDBOX = '1'
    const t = createTerminalTool({ cwd: '/tmp' })
    const opened = (await t.run({ action: 'open', shellTier: 'workspace', sandbox: { workspace: '/tmp' } })) as { kind: string; message?: string }
    expect(opened.kind).toBe('error')
    expect(String(opened.message)).toContain('已拒绝执行')
    const listed = (await t.run({ action: 'list' })) as { kind: string; output?: string }
    expect(String(listed.output), '拒了就没开过会话').toContain('没有自己开的会话')
  })

  it('★ terminal 门用的是 effectiveKind（与 bash 的 launch 同一套形状探针/能力）', async () => {
    forceNoBackend()
    process.env.DALUO_REQUIRE_SANDBOX = '1'
    const eff = await sandboxEffectiveKind('/tmp', { readOnly: true })
    expect(eff.kind).toBe('none')
    expect(sandboxRefusal(eff)).toContain('已拒绝执行')
  })
})

describe('★ 结构门（仓级）：沙箱只有一处缝隙（不许长出第二条 spawn 路径）', () => {
  // 原 `terminal-tool.test.ts` 的全仓巡检（terminal 拆出 core 时移入，2026-11-05 内核边界收敛第 3 刀）：
  // 「全仓不许长出第二条 spawn 面」是**仓级**判据，守卫留在 core（它要看得见所有第一方包）。
  // `sandboxLaunch` 的调用点集合就是「谁被围栏」的清单；Tianshu 的 `git.ts` 正是
  // 「第二个 spawn 面漏了围栏」的活反例（见 TODO）。
  it('★ 消费者名单逐条对账（每条都必须真的应用围栏）', async () => {
    const { readdir, readFile: readAsync } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const root = new URL('../../../../../', import.meta.url).pathname
    const hits: string[] = []
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist') continue
          await walk(full)
          continue
        }
        if (!entry.name.endsWith('.ts')) continue
        const text = await readAsync(full, 'utf8')
        // 只看**调用点**：注释里的 `sandboxLaunch`（含 {@link}）不算；定义处（sandbox.ts 自己）也不算
        if (full.endsWith('agent/tools/sandbox.ts')) continue
        const calls = text.split('\n').filter((line) => /\bsandboxLaunch\s*\(/.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line) && !line.includes('{@link'))
        if (calls.length > 0) hits.push(full.slice(root.length))
      }
    }
    // 射程 = 全部第一方包源码面（与 side-channel / in-process-state 的扫描面同口径）。
    for (const pkg of ['core', 'computer-use', 'terminal', 'server', 'cli', 'protocol']) {
      await walk(join(root, 'packages', pkg, 'src'))
    }
    // 名单 = 「谁**真的**把围栏接上了」。新增一条 <b>不是禁止</b>，而是要求它确实包了沙箱
    // （git-commit 就是后来加的第三个：它把 git 自己包进 sandboxLaunch 的 inner）。
    // 真正要拦的是「新执行面**没**接围栏」——Tianshu 的 `git.ts` 正是那样漏的。
    expect(hits.sort(), '沙箱缝隙的消费者名单（每条都必须真的应用围栏）').toEqual([
      'packages/core/src/agent/tools/bash.ts',
      'packages/core/src/agent/tools/git-commit.ts',
      'packages/core/src/agent/tools/grep-glob.ts',
      'packages/terminal/src/session.ts',
    ])
    // 模型侧终端工具**自己不 spawn**：它只经 registry → session（同一缝隙）；直接 spawn 就是第二条路
    const tool = await readAsync(join(root, 'packages/terminal/src/tool.ts'), 'utf8')
    expect(tool, '不许直接 spawn/execFile').not.toMatch(/\.spawn\(|execFile|child_process/)
  })
})

describe.skipIf(!有OS沙箱后端)('分派层统一：链序裁决 + 能力与形状分离（2026-09-20 演进）', () => {
  it('★ 只读回落走**链序**而不是平台后门：能力探针失败（链判 none）、只读形状过 ⇒ 只读 bash 仍带围栏', async () => {
    setSandboxChains({ darwin: ['bwrap'] })
    setSandboxProbe(() => false) // 能力（可写）探针失败——链的裁决是 none
    scripted([{ status: 0 }]) // 只读形状真跑通过
    const launch = await sandboxLaunch('/ws', { readOnly: true })
    // 旧分派 `kind==='bwrap' || isLinux()` 在 darwin 上进不了 bwrap 分支 ⇒ 这条判据区分新旧两种分派
    expect(launch.kind, '回落走的是链（链里有 bwrap），不是 || isLinux() 那个平台后门').toBe('bwrap')
  })

  it('★ 纯核心按链序（platform 参数化）：linux 链 [bwrap]、可写形状挂 ⇒ none + 失败原文', () => {
    scripted([{ status: 1, stderr: BIND_FAIL }])
    const r = resolveChainForShape('linux', '/ws', {}, { linux: ['bwrap'] })
    expect(r.kind).toBe('none')
    expect(r.detail).toContain("Can't bind mount /oldroot/workspace")
  })

  it('★ 单点分派：effectiveKind 与 sandboxLaunch 对同一 (ws, 档) 给出同一个 kind（两份阶梯不再可能分叉）', async () => {
    setSandboxChains({ darwin: ['bwrap'] })
    setSandboxProbe(() => false)
    scripted([{ status: 0 }])
    const eff = await sandboxEffectiveKind('/ws', { readOnly: true })
    const launch = await sandboxLaunch('/ws', { readOnly: true })
    expect(eff.kind).toBe('bwrap')
    expect(launch.kind, '与 effectiveKind 同一个分派核心 ⇒ 永远一致').toBe(eff.kind)
  })

  it('★ 只读档回落写进**可用性层**：可写能力失败 ⇒ backend none（放行门不被骗），detail 如实说「只读仍带围栏」', () => {
    setSandboxChains({ darwin: ['bwrap'] })
    setSandboxProbe(undefined) // 走真分派：probeBwrap 会连探 rw+ro 两个形状
    setBwrapRun((argv) => (argv.includes('--bind') ? { status: 1, stderr: BIND_FAIL } : { status: 0, stderr: '' }))
    const av = sandboxAvailability()
    expect(av.backend, '可写能力失败 ⇒ none（policy 的 workspace 自动放行门据此不放行）').toBe('none')
    expect(av.detail, '可用性层要把真有的那档说出来，不能一句「不可用」埋掉').toContain('只读形状可用')
  })
})


describe.skipIf(!有OS沙箱后端)('seatbelt 探针=生产 profile（flaky 归因翻出的分叉，2026-09-20）', () => {
  it('★ 探针跑的是构造器产物（带 deny 破坏面/allow workspace 的生产形状），不是 (allow default) 最小 profile', () => {
    let profile = ''
    const ok = probeSeatbeltCore((argv) => {
      profile = readFileSync(argv[1]!, 'utf8')
      return { status: 0 }
    })
    expect(ok).toBe(true)
    // 路径按**解析后**形态（2026-10-14 真跑探针：未解析的 /etc、/var 是空转，见 postmortem/0002）
    expect(profile, '生产 profile——探针必须跑它，否则「探针过、真跑挂」的假可用').toContain('(deny file-write* (subpath "/private/etc"))')
    expect(profile).toContain('(allow file-write* (subpath "/private/tmp"))')
    // 出网默认放行（2026-11-27）：探针跑的生产 profile 默认不含禁网项
    expect(profile).not.toContain('(deny network*)')
  })

  it('★ 生产 profile 挂（受限机器实测的 exit 71）⇒ 探针 false——最小 profile 过也救不了（假可用的旧世界形态）', () => {
    expect(probeSeatbeltCore(() => ({ status: 71 })), 'exit 71 = sandbox_apply 拒了 deny 规则——这机器没有可用的生产围栏').toBe(false)
  })

  it('★ 临时 profile 用完即删（不留垃圾）', () => {
    let path = ''
    probeSeatbeltCore((argv) => {
      path = argv[1]!
      return { status: 0 }
    })
    expect(existsSync(path), '探针的临时 profile 要清理').toBe(false)
  })
})
