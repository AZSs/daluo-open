import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildBwrapProfileArgs, buildSandboxProfile, isDarwin, platformSandboxKind, sandboxLaunch } from '../../../src/agent/tools/sandbox.ts'
import { defaultShell } from '../../../src/agent/tools/shell.ts'
import { bashTool } from '../../../src/agent/tools/index.ts'

/**
 * Sandbox v1（spec/sandbox.md）：seatbelt 黑名单 profile 生成 + bash sandbox 集成（macOS）。
 * 2026-09-13 补：**无沙箱平台（含 Windows）的回落 shell 必须可 spawn**——此前硬编码
 * `/bin/bash`，Windows 上每一条 bash 都 ENOENT（CLI 默认 enableBashSandbox 会走这条分支）。
 */

describe('sandboxLaunch 回落分支（无 OS 沙箱平台，含 Windows）', () => {
  it('kind=none 用平台默认 shell——不硬编码 /bin/bash', async () => {
    const launch = await sandboxLaunch('/tmp/ws')
    expect(launch.kind).toBe(platformSandboxKind())
    if (platformSandboxKind() === 'none') {
      expect(launch.command).toBe(defaultShell())
      expect(launch.args).toEqual([])
    }
  })

  it('回落的 shell 真能 spawn（真跑 `-c echo`，不是查字符串）', async () => {
    const launch = await sandboxLaunch('/tmp/ws')
    if (launch.kind !== 'none') return // 有 OS 沙箱的平台由下面 darwin 集成用例覆盖
    const probe = spawnSync(launch.command, [...launch.args, '-c', 'echo daluo-sandbox-probe'], { encoding: 'utf8', timeout: 20_000 })
    expect(probe.error).toBeUndefined() // 硬编码 /bin/bash 时这里正是 ENOENT
    expect(probe.status).toBe(0)
    expect(probe.stdout).toContain('daluo-sandbox-probe')
  })
})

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

  it('★ workspace 在 /Users 下：allow 必须在 deny /Users **之后**（seatbelt 后写覆盖——旧顺序把写全拒了）', () => {
    const profile = buildSandboxProfile('/Users/alice/work')
    const allowIdx = profile.indexOf('(allow file-write* (subpath "/Users/alice/work"))')
    const denyUsersIdx = profile.indexOf('(deny file-write* (subpath "/Users"))')
    expect(allowIdx).toBeGreaterThan(-1)
    expect(denyUsersIdx).toBeGreaterThan(-1)
    // 实测（2026-09-14，sandbox-exec 真跑）：SBPL 是**后写覆盖**——旧的「allow 前置」让 deny /Users 覆盖掉
    // workspace 的写允许 ⇒ 工作区只要在 /Users 下（几乎所有真实仓库）bash 写全部 Operation not permitted。
    // 正确形态：先 deny 破坏面、**最后** allow workspace（末条胜出）。见 spec/sandbox.md 演进节。
    expect(allowIdx).toBeGreaterThan(denyUsersIdx) // allow 在 deny 之后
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

/**
 * 只读档（spec/sandbox.md 演进节）：plan 模式用——**写全拒、读不限**，由 OS 强制。
 * 动机：plan 模式的命令级只读白名单实测误伤 4–6 次/run（纯读的复合命令被拒）。
 */
describe('buildSandboxProfile / buildBwrapProfileArgs：只读档', () => {
  it('★ seatbelt 只读档：deny file-write* + 仅字符设备写豁免 + 仍禁网', () => {
    const ro = buildSandboxProfile('/Users/alice/work', { readOnly: true })
    expect(ro).toContain('(deny file-write*)')
    expect(ro).toContain('(allow file-write* (literal "/dev/null"))') // 真跑修：无它 git log/status 整条失败
    // 除字符设备外无任何写豁免——尤其**不得**有 workspace 写豁免
    const allows = ro.match(/\(allow file-write\*[^)]*\)/g) ?? []
    expect(allows.every((a) => a.includes('/dev/'))).toBe(true)
    expect(ro).not.toContain('(allow file-write* (subpath')
    expect(ro).toContain('(deny network*)')
  })

  it('★ bwrap 只读档：workspace 用 --ro-bind 而非 --bind', () => {
    const ro = buildBwrapProfileArgs('/work', { readOnly: true })
    expect(ro.join(' ')).toContain('--ro-bind /work /work')
    expect(ro.includes('--bind')).toBe(false)
    // 默认档（写）不变，零回归
    expect(buildBwrapProfileArgs('/work').join(' ')).toContain('--bind /work /work')
  })
})

describe.skipIf(!isDarwin())('只读档集成（真跑 sandbox-exec）', () => {
  it('★ 只读档三断言：工作区写被拒、读照常、写 /dev/null 放行（git 类命令可用）', async () => {
    const ws = '/tmp'
    const target = `/tmp/daluo-ro-probe-${Date.now()}.txt`
    const readOnly = await sandboxLaunch(ws, { readOnly: true })
    const run = (cmd: string) =>
      spawnSync(readOnly.command, [...readOnly.args, '-c', cmd], { encoding: 'utf8', timeout: 20_000 })

    const writeTry = run(`echo x > ${target}`)
    expect(writeTry.status).not.toBe(0) // ① 文件系统写被拒
    expect(writeTry.stderr).toContain('Operation not permitted')

    const readTry = run(`ls ${ws} | head -1`)
    expect(readTry.status).toBe(0) // ② 读照常
    expect(readTry.stdout.trim().length).toBeGreaterThan(0)

    const devNull = run('echo discarded > /dev/null && echo ok')
    expect(devNull.status).toBe(0) // ③ 写 /dev/null 放行（否则 git log/status 会整条失败）
    expect(devNull.stdout).toContain('ok')

    // 对照：同命令在可写档下写成功（证明上面的拒绝来自只读档，不是路径本身不可写）
    const writable = await sandboxLaunch(ws)
    const w2 = spawnSync(writable.command, [...writable.args, '-c', `echo x > ${target}`], { encoding: 'utf8', timeout: 20_000 })
    expect(w2.status).toBe(0)
  })

  it('★ 可写档：工作区在 /Users 下（$HOME 内）——区内可写、区外仍拒（旧顺序下这里整条失败）', async () => {
    // 旧集成测试用 workspace=/tmp（不在任何 deny 前缀下）⇒ 抓不到「deny /Users 覆盖 allow workspace」。
    // 真实仓库都在 $HOME 内，故必须在这个位置真跑一次：这是本次实测暴露的既有 bug 的回归钉。
    const base = await mkdtemp(join(homedir(), '.daluo-sandbox-order-'))
    const ws = join(base, 'repo')
    await mkdir(ws, { recursive: true })
    const launch = await sandboxLaunch(ws)
    const run = (cmd: string) =>
      spawnSync(launch.command, [...launch.args, '-c', cmd], { encoding: 'utf8', timeout: 20_000 })

    const inside = run(`echo x > ${join(ws, 'ok.txt')}`) // 区内写：必须成功
    expect(inside.status).toBe(0)
    const outside = run(`echo x > ${join(base, 'nope.txt')}`) // 区外（仍在 /Users 下）：必须被拒
    expect(outside.status).not.toBe(0)
    expect(outside.stderr).toContain('Operation not permitted')
    await rm(base, { recursive: true, force: true })
  })

  it('★ 只读档下 git 只读命令可用（真跑事现场：git log/status 曾整条 Operation not permitted）', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'daluo-ro-git-'))
    const git = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20_000 })
    git(['init', '-q', '.'])
    git(['config', 'user.email', 't@t'])
    git(['config', 'user.name', 't'])
    await writeFile(join(repo, 'a.txt'), 'a\n', 'utf8')
    git(['add', '-A'])
    git(['commit', '-qm', 'init'])

    const readOnly = await sandboxLaunch(repo, { readOnly: true })
    const run = (cmd: string) =>
      spawnSync(readOnly.command, [...readOnly.args, '-c', cmd], { encoding: 'utf8', timeout: 20_000 })
    // git status / git log 会写 /dev/null（stdout 关闭路径），无字符设备豁免时整条失败
    const status = run(`cd ${repo} && git status --porcelain`)
    expect(status.status).toBe(0)
    expect(status.stderr).not.toContain('Operation not permitted')
    const log = run(`cd ${repo} && git log --oneline -1 | head -1`)
    expect(log.status).toBe(0)
    expect(log.stdout).toContain('init')
    // 同档下真写仍被拒（只读语义未被豁免破坏）
    const write = run(`cd ${repo} && echo z >> a.txt`)
    expect(write.status).not.toBe(0)
  })
})
