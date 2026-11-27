import { existsSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildBwrapProfileArgs, buildSandboxProfile, isDarwin, platformSandboxKind, sandboxLaunch } from '../../../src/agent/tools/sandbox.ts'
import { defaultShell } from '../../../src/agent/tools/shell.ts'
import { bashTool } from '../../../src/agent/tools/index.ts'

/**
 * 测试临时物统一收口。**清理必须写在 finally 里**：裸 `await rm(...)` 只在绿时执行，而红是常态。
 * 代价是**落在用户的真实目录**而不是测试目录——2026-09-14～10-12 的失败运行在 `$HOME` 攒了
 * 109 个 `.daluo-sandbox-order-*` / `.daluo-bash-write-*`，`/tmp` 还留了一批 spawn 后没人删的
 * sandbox-exec profile（`.sb`）。失败留下的东西比断言本身更难发现。
 */
async function cleanupDir(dir: string | undefined): Promise<void> {
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }).catch(() => undefined)
}

/** 同 `cleanupDir`，用于 sandbox-exec 的 profile 文件（`sandboxLaunch` 返回的 `profilePath`）。 */
async function cleanupFile(file: string | undefined): Promise<void> {
  if (file) await unlink(file).catch(() => undefined)
}

/**
 * Sandbox v1（spec/sandbox.md）：seatbelt 黑名单 profile 生成 + bash sandbox 集成（macOS）。
 * 2026-09-13 补：**无沙箱平台（含 Windows）的回落 shell 必须可 spawn**——此前硬编码
 * `/bin/bash`，Windows 上每一条 bash 都 ENOENT（CLI 默认 enableBashSandbox 会走这条分支）。
 */

describe('sandboxLaunch 回落分支（无 OS 沙箱平台，含 Windows）', () => {
  it('kind=none 用平台默认 shell——不硬编码 /bin/bash', async () => {
    const launch = await sandboxLaunch('/tmp/ws')
    try {
      expect(launch.kind).toBe(platformSandboxKind())
      if (platformSandboxKind() === 'none') {
        expect(launch.command).toBe(defaultShell())
        expect(launch.args).toEqual([])
      }
    } finally {
      await cleanupFile(launch.profilePath) // darwin 上这条也真生成 `.sb`（不 spawn 而已），不删就落在 /tmp
    }
  })

  it('回落的 shell 真能 spawn（真跑 `-c echo`，不是查字符串）', async () => {
    const launch = await sandboxLaunch('/tmp/ws')
    try {
      if (launch.kind !== 'none') return // 有 OS 沙箱的平台由下面 darwin 集成用例覆盖
      const probe = spawnSync(launch.command, [...launch.args, '-c', 'echo daluo-sandbox-probe'], { encoding: 'utf8', timeout: 20_000 })
      expect(probe.error).toBeUndefined() // 硬编码 /bin/bash 时这里正是 ENOENT
      expect(probe.status).toBe(0)
      expect(probe.stdout).toContain('daluo-sandbox-probe')
    } finally {
      await cleanupFile(launch.profilePath)
    }
  })
})

describe('buildSandboxProfile', () => {
  it('生成 profile：deny /Users 等破坏面 + 末条 allow workspace（网络默认放行）', () => {
    const profile = buildSandboxProfile('/Users/alice/work')

    // workspace 写允许（**末条**——顺序由下一条用例钉；别凭这里的「包含」推顺序）
    expect(profile).toContain('(allow file-write* (subpath "/Users/alice/work"))')
    // 禁写破坏面
    expect(profile).toContain('(deny file-write* (subpath "/Users"))')
    // **必须是解析后的形态**（2026-10-14 真跑探针）：`/etc`、`/var` 在 macOS 上是符号链接，
    // SBPL 的 subpath 比对在解析之后 ⇒ 写未解析的形态是**空转**（该挡的挡不住）。
    expect(profile).toContain('(deny file-write* (subpath "/private/etc"))')
    expect(profile).toContain('(deny file-write* (subpath "/System"))')
    expect(profile).toContain('(deny file-write* (subpath "/private/var"))')
    // 网络默认放行（2026-11-27 翻默认）；显式关闭才禁网
    expect(profile).not.toContain('(deny network*)')
    expect(buildSandboxProfile('/Users/alice/work', { allowNetwork: false })).toContain('(deny network*)')
  })

  it('★ 工作区路径含引号/换行/反斜杠 → fail loud（不给「注入 profile 规则」的机会）', () => {
    // 实测（2026-09-14 复查）：workspace 直接插值进 SBPL 字符串，路径里带 `")` + 换行即可注入任意规则——
    // 例如注入 (allow file-write* (subpath "/etc")) 推翻对 /etc 的禁写（沙箱写黑名单逃逸）。
    // 处置：fail loud（不静默降级/不尝试自行转义——安全边界上错一次就是「看着安全」）。
    expect(() => buildSandboxProfile('/tmp/ws"))\n(allow file-write* (subpath "/etc"))\n(allow file-write* (subpath "/tmp/x')).toThrow(/工作区路径/)
    expect(() => buildSandboxProfile('/tmp/a\nb')).toThrow(/工作区路径/)
    expect(() => buildSandboxProfile('/tmp/a\\b')).toThrow(/工作区路径/)
    expect(() => buildSandboxProfile('/tmp/a\tb')).toThrow(/工作区路径/)
  })

  // **平台门（2026-09-13 补）**：这条要走真 seatbelt——「不安全路径 → profile 生成失败 → 命令**不执行**」
  // 只有在 `sandbox-exec` 存在的平台上才有意义；非 darwin 上根本没有 profile 这回事（命令照跑）→ 必红。
  // 为什么不靠「注入假后端」让它跨平台通过：那会让红的原因变成「sandbox-exec 不存在」，
  // 于是**去掉路径校验的变异下也照样绿**（本用例上方那句注释正是警告这个）。
  // 纯函数侧的 fail-loud 已由前一条（★ 工作区路径含引号/换行/反斜杠）跨平台覆盖。
  it.skipIf(!isDarwin())('★ fail **closed**：路径不安全时 bashTool 报错且命令**不执行**（不是回落成裸跑）', async () => {
    // 这条才是关键断言：安全边界上「报错」不够，必须是**闭**——若 catch 回落成无沙箱执行，
    // 那 fail-loud 反成了「静默降级」，比注入更糟。
    //
    // **载荷必须括号配对**（否则 profile 语法错 → sandbox-exec 根本起不来 → 命令「没跑」，
    // 于是这条用例在**去掉校验**的变异下也照样绿 = 空断言。首版就踩了这个坑，变异测试抓出来了）。
    // 配对形态：闭合模板的子句后另起两条完整规则，末条把开引号补回来给模板尾部的 `"))`。
    const dir = await mkdtemp(join(tmpdir(), 'daluo-inj-'))
    try {
      const canary = join(dir, 'canary.txt')
      const okCanary = join(dir, 'ok.txt')
      // `"))` 补掉模板尾部的两层括号（`(subpath` 与 `(allow`）——少了这层 profile 语法错、命令「没跑」，
      // 用例就在变异下恒绿。此载荷已独立实测：sandbox-exec exit 0，注入的 allow 真生效（canary 被创建）。
      const evil = `${dir}/ws"))\n(allow file-write* (subpath "${dir}"))\n(allow file-write* (subpath "x`

      // **阳性对照**（先跑，且断言放前面）：同一命令 + 合法 workspace → 成功且文件真出现。
      // 没有它，下面那条「没创建」可能是命令本身写不进去（空断言）；有了它，差异只能来自路径校验。
      const ok = await bashTool.run({ command: `touch ${okCanary}`, cwd: dir, sandbox: { workspace: dir } })
      expect(ok.kind).toBe('success')
      expect(existsSync(okCanary)).toBe(true)

      const res = await bashTool.run({ command: `touch ${canary}`, cwd: dir, sandbox: { workspace: evil } })
      expect(res.kind).toBe('error') // 可见地失败（错误信息含「工作区路径」）
      expect(res.kind === 'error' && res.message).toMatch(/工作区路径/)
      expect(existsSync(canary)).toBe(false) // 且没跑（闭）
    } finally {
      await cleanupDir(dir)
    }
  })

  it('对照：正常路径（空格 / 中文 / 点）照常生成，不误伤', () => {
    const p = buildSandboxProfile('/Users/alice/my repo/中文 目录')
    expect(p).toContain('(allow file-write* (subpath "/Users/alice/my repo/中文 目录"))')
    expect(p).toContain('(deny file-write* (subpath "/private/etc"))')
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
  it('★ 写黑名单必须用**解析后**的路径：/etc 与 /var 在 macOS 上是符号链接（2026-10-14 真跑探针）', () => {
    const p = buildSandboxProfile('/Users/alice/work')
    // 实测：`(subpath "/var")` 对 `/var/tmp/x` **挡不住**（SBPL 的 subpath 比对发生在解析符号链接之后，
    // 真实路径是 /private/var/tmp/x）；`(subpath "/private/var")` 才挡得住。⇒ 解析后的形态必须在。
    expect(p, '/private/var 那条才是真正生效的').toContain('(deny file-write* (subpath "/private/var"))')
    expect(p, '/private/etc 同理').toContain('(deny file-write* (subpath "/private/etc"))')
    // **空转的解析前形态一律不留**（本仓不留听着像防护的空转条目）：`/etc`、`/var` 在 macOS 上恒为空转。
    expect(p).not.toContain('(deny file-write* (subpath "/var"))')
    expect(p).not.toContain('(deny file-write* (subpath "/etc"))')
    // **但用户自己的临时区必须豁免**：`$TMPDIR` = `/private/var/folders/<u>/.../T`，它按用户隔离、
    // 本就是给临时文件用的（禁掉它连本仓测试与 git 都会瘸）。豁免必须**排在** deny /private/var **之后**。
    // 豁免也必须是**解析后**的形态——`tmpdir()` 返回的 `/var/folders/...` 同样是符号链接路径
    // （本片第一版就栽在这里：豁免规则自己空转 ⇒ `$TMPDIR` 仍被拒）。
    const tmp = realpathSync(tmpdir())
    expect(p).toContain(`(allow file-write* (subpath "${tmp}"))`)
    expect(p.indexOf(`(allow file-write* (subpath "${tmp}"))`)).toBeGreaterThan(p.indexOf('(deny file-write* (subpath "/private/var"))'))
  })

  it('sandbox 下写 /etc 被拒、workspace 内写成功、出网默认放行且 =0 可关', async () => {
    const ws = '/tmp' // 测试 workspace
    const wsOk = '/tmp/daluo_sb_ws_ok.txt'
    const tmpOkPath = join(tmpdir(), 'daluo_sb_tmp_ok')
    try {
      // workspace 内写成功
      const ok = await bashTool.run({ command: `touch ${wsOk} && echo CREATED`, cwd: ws, sandbox: { workspace: ws } })
      expect(ok.kind).toBe('success')
      if (ok.kind === 'success') expect(ok.output).toContain('CREATED')

      // 写系统区被拒（黑名单禁写 /etc；touch 失败 → bash 非零 exit → error result）
      const sys = await bashTool.run({ command: 'touch /etc/daluo_sb_x', cwd: ws, sandbox: { workspace: ws } })
      const sysText = sys.kind === 'success' ? (sys.output as string) : sys.message
      expect(sysText).toMatch(/denied|not permitted|operation not permitted/i)

      /**
       * **补一条只有沙箱才挡得住的**（上面那条 /etc 其实是普通 Unix 权限挡的 —— 非 root 写 /etc 本来就 EPERM，
       * 所以它**证明不了沙箱生效**；这正是 2026-10-14 那次真跑探针的教训）。`/var/tmp` 是**世界可写**的，
       * 普通权限拦不住它 ⇒ 只有黑名单真生效才会被拒。
       */
      const sysWritable = await bashTool.run({ command: 'touch /var/tmp/daluo_sb_probe_$$', cwd: ws, sandbox: { workspace: ws } })
      const sysWritableText = sysWritable.kind === 'success' ? (sysWritable.output as string) : sysWritable.message
      expect(sysWritableText, '世界可写的 /var/tmp 也被拒，才说明写黑名单真的生效').toMatch(/denied|not permitted|operation not permitted/i)

      // **对照：用户自己的 $TMPDIR 仍可写**（豁免没把该开的也关掉 —— 否则 git/测试会在真机上报 EPERM）
      const tmpOk = await bashTool.run({ command: `touch ${tmpOkPath}`, cwd: ws, sandbox: { workspace: ws } })
      expect(tmpOk.kind, `$TMPDIR 写应放行，实际：${tmpOk.kind === 'error' ? tmpOk.message : ''}`).toBe('success')

      /**
       * 禁网（2026-11-25 改成**本机回环**）：原来打 `https://example.com` 并断言 200——那是**外部依赖**，
       * 本机经公司代理/EDR 时恒返 403 ⇒ 每次 `npm run check` 都红（实测 403）。而这条要证的只是
       * 「沙箱断网 / 不沙箱通网」，与对端是谁无关。
       * 换成临时 HTTP server（127.0.0.1 随机端口）：确定性、无外部网络、跑完即关。
       */
      const 服务 = createServer((_q, 回) => { 回.writeHead(200); 回.end('ok') })
      await new Promise<void>((r) => 服务.listen(0, '127.0.0.1', () => r()))
      const 端口 = (服务.address() as { port: number }).port
      const 地址 = `http://127.0.0.1:${端口}/`
      try {
        // 默认档：出网放行（2026-11-27 翻默认）⇒ 沙箱内连回环应当通
        const net = await bashTool.run({ command: `curl -sS -m 3 -o /dev/null -w "%{http_code}" ${地址} 2>&1`, cwd: ws, sandbox: { workspace: ws } })
        /**
         * 判据用**差分**而不是认某一句错误文案：同一个 URL，沙箱里失败、无沙箱下 200 ⇒ 失败必然来自沙箱。
         * curl 的失败码是 `7`（连不上）——seatbelt `(deny network*)` 是**直接拒连**，不是 DNS 解析失败，
         * 所以旧文案里那句「Could not resolve」本身就与实际不符（老写法打外网时被代理的 403 掩盖了）。
         */
        expect(net.kind, '默认档沙箱内应当连得出去').toBe('success')
        expect(net.kind === 'success' ? (net.output as string) : net.message).toContain('200')

        // 显式关闭：`DALUO_SANDBOX_NETWORK=0` ⇒ 沙箱内连回环也必须失败（差分证明拒来自开关）
        const 原值 = process.env.DALUO_SANDBOX_NETWORK
        process.env.DALUO_SANDBOX_NETWORK = '0'
        try {
          const 关网 = await bashTool.run({ command: `curl -sS -m 3 ${地址} 2>&1`, cwd: ws, sandbox: { workspace: ws } })
          const 关网文本 = 关网.kind === 'success' ? (关网.output as string) : 关网.message
          expect(关网.kind, '=0 时沙箱内连 127.0.0.1 必须失败').toBe('error')
          expect(关网文本).toMatch(/exit code: 7|not permitted|denied/i)
        } finally {
          if (原值 === undefined) delete process.env.DALUO_SANDBOX_NETWORK
          else process.env.DALUO_SANDBOX_NETWORK = 原值
        }

        // 对照：无 sandbox ⇒ 通，且拿到 200（证明「拒」来自沙箱，不是本机网络坏了）
        const nosb = await bashTool.run({ command: `curl -sS -m 3 -o /dev/null -w "%{http_code}" ${地址} 2>&1`, cwd: ws })
        expect(nosb.kind === 'success' ? (nosb.output as string) : '').toContain('200')
      } finally {
        服务.close()
      }
    } finally {
      await cleanupFile(wsOk) // 本用例自己写的两个落点：不留在 /tmp 与 $TMPDIR
      await cleanupFile(tmpOkPath)
    }
  })
})

/**
 * 只读档（spec/sandbox.md 演进节）：plan 模式用——**写全拒、读不限**，由 OS 强制。
 * 动机：plan 模式的命令级只读白名单实测误伤 4–6 次/run（纯读的复合命令被拒）。
 */
describe('buildSandboxProfile / buildBwrapProfileArgs：只读档', () => {
  it('★ seatbelt 只读档：deny file-write* + 仅字符设备写豁免（网络默认放行）', () => {
    const ro = buildSandboxProfile('/Users/alice/work', { readOnly: true })
    expect(ro).toContain('(deny file-write*)')
    expect(ro).toContain('(allow file-write* (literal "/dev/null"))') // 真跑修：无它 git log/status 整条失败
    // 除字符设备外无任何写豁免——尤其**不得**有 workspace 写豁免
    const allows = ro.match(/\(allow file-write\*[^)]*\)/g) ?? []
    expect(allows.every((a) => a.includes('/dev/'))).toBe(true)
    expect(ro).not.toContain('(allow file-write* (subpath')
    // 网络默认放行；显式关闭才禁网（文件面的「写全拒」不受影响）
    expect(ro).not.toContain('(deny network*)')
    expect(buildSandboxProfile('/Users/alice/work', { readOnly: true, allowNetwork: false })).toContain('(deny network*)')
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
    let readOnly: Awaited<ReturnType<typeof sandboxLaunch>> | undefined
    let writable: Awaited<ReturnType<typeof sandboxLaunch>> | undefined
    try {
      const ro = await sandboxLaunch(ws, { readOnly: true })
      readOnly = ro
      const run = (cmd: string) =>
        spawnSync(ro.command, [...ro.args, '-c', cmd], { encoding: 'utf8', timeout: 20_000 })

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
      writable = await sandboxLaunch(ws)
      const w2 = spawnSync(writable.command, [...writable.args, '-c', `echo x > ${target}`], { encoding: 'utf8', timeout: 20_000 })
      expect(w2.status).toBe(0)
    } finally {
      await cleanupFile(target) // 可写档对照那一步真把 x 写进去了（只读档拒的是同一条命令）
      await cleanupFile(readOnly?.profilePath)
      await cleanupFile(writable?.profilePath)
    }
  })

  it('★ 工具级端到端：工作区在 $HOME 下时 bashTool 真能写（本 bug 的**用户可见症状**）', async () => {
    // 上面那条「workspace 内写成功」用的是 workspace=/tmp —— 那正是本 bug 藏身之处：
    // /tmp 不在任何 deny 前缀下，顺序写反也照样通过。真实仓库都在 $HOME 内，故补这条工具级用例
    // （经 policy 之外的最小路径：直接给 bashTool 传 sandbox，复现模型 `touch` 被判 Operation not permitted 的现场）。
    const dir = await mkdtemp(join(homedir(), '.daluo-bash-write-'))
    try {
      const ok = await bashTool.run({ command: 'echo hi > ok.txt && cat ok.txt', cwd: dir, sandbox: { workspace: dir } })
      const text = ok.kind === 'success' ? String(ok.output) : ok.message
      expect(ok.kind).toBe('success')
      expect(text).toContain('hi')
      expect(text).not.toMatch(/not permitted/i)
    } finally {
      await cleanupDir(dir)
    }
  })

  it('★ 可写档：工作区在 /Users 下（$HOME 内）——区内可写、区外仍拒（旧顺序下这里整条失败）', async () => {
    // 旧集成测试用 workspace=/tmp（不在任何 deny 前缀下）⇒ 抓不到「deny /Users 覆盖 allow workspace」。
    // 真实仓库都在 $HOME 内，故必须在这个位置真跑一次：这是本次实测暴露的既有 bug 的回归钉。
    const base = await mkdtemp(join(homedir(), '.daluo-sandbox-order-'))
    try {
      const ws = join(base, 'repo')
      await mkdir(ws, { recursive: true })
      const launch = await sandboxLaunch(ws)
      try {
        const run = (cmd: string) =>
          spawnSync(launch.command, [...launch.args, '-c', cmd], { encoding: 'utf8', timeout: 20_000 })

        const inside = run(`echo x > ${join(ws, 'ok.txt')}`) // 区内写：必须成功
        expect(inside.status).toBe(0)
        const outside = run(`echo x > ${join(base, 'nope.txt')}`) // 区外（仍在 /Users 下）：必须被拒
        expect(outside.status).not.toBe(0)
        expect(outside.stderr).toContain('Operation not permitted')
      } finally {
        await cleanupFile(launch.profilePath) // spawn 用的临时 profile 不删就在 /tmp 攒 `.sb`
      }
    } finally {
      await cleanupDir(base)
    }
  })

  it('★ 只读档下 git 只读命令可用（真跑事现场：git log/status 曾整条 Operation not permitted）', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'daluo-ro-git-'))
    let launch: Awaited<ReturnType<typeof sandboxLaunch>> | undefined
    try {
      const git = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20_000 })
      git(['init', '-q', '.'])
      git(['config', 'user.email', 't@t'])
      git(['config', 'user.name', 't'])
      await writeFile(join(repo, 'a.txt'), 'a\n', 'utf8')
      git(['add', '-A'])
      git(['commit', '-qm', 'init'])

      const readOnly = await sandboxLaunch(repo, { readOnly: true })
      launch = readOnly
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
    } finally {
      await cleanupFile(launch?.profilePath)
      await cleanupDir(repo)
    }
  })
})

/**
 * **缓存目录白名单**（2026-11-27 真机对照实验挖出来的洞）。
 *
 * 现场：同题对比里 daluo 在「改一处 + 验证」上要 214s / 300s 超时，claudecode 17s / 9s。
 * 拆时间后最大的一块是 `bash` **78.5s 后失败**：
 * `npm error Log files were not written ... /Users/zhangzhi/.npm/_logs`。
 * 根因：`deny file-write* (subpath "/Users")` 连 **`~/.npm`** 一起封了 ⇒ 任何 npm/npx 系验证**必定失败**。
 *
 * 判据钉三件事：①缓存目录在 allow 白名单里；②**破坏面仍然被禁**（不许因为放行缓存就把 $HOME 全开了）；
 * ③allow 必须排在 deny **之后**（SBPL 后写覆盖，顺序反了整条白名单失效）。
 */
describe('沙箱 profile：工具缓存目录白名单（npm 系验证不再全废）', () => {
  const home = process.env.HOME ?? ''
  const 有缓存目录 = ['/.npm', '/.cache', '/Library/Caches'].some((d) => existsSync(`${home}${d}`))

  it('★ `~/.npm` 这类缓存目录进了 allow（否则 npm/npx 验证必然失败）', () => {
    if (!有缓存目录) return // 干净容器里可能一个都没有：那种情况不能凭「空集」判通过
    const profile = buildSandboxProfile('/tmp/ws-cache-test')
    expect(profile, '缓存目录要放行').toMatch(/\(allow file-write\* \(subpath "[^"]*\.npm"\)\)/)
    expect(profile).toContain(`(allow file-write* (subpath "${realpathSync(`${home}/.npm`)}")`)
  })

  it('★ 放行缓存**不等于**放开 $HOME：核心 deny 仍在，且 allow 排在它之后', () => {
    const profile = buildSandboxProfile('/tmp/ws-cache-test')
    const denyUsers = profile.indexOf('(deny file-write* (subpath "/Users"))')
    const allowWs = profile.indexOf('/tmp/ws-cache-test')
    expect(denyUsers, '禁写 $HOME 这条不许动').toBeGreaterThan(-1)
    expect(allowWs, 'allow workspace 必须在 deny 之后（SBPL 后写覆盖）').toBeGreaterThan(denyUsers)
    // **缓存那条 allow 也必须在 deny 之后**：SBPL 后写覆盖，排在前面等于白写（这条第一版漏了，变异不红）
    const 缓存allow = profile.indexOf(`(allow file-write* (subpath "${realpathSync(`${home}/.npm`)}")`)
    expect(缓存allow, '缓存 allow 必须在 deny /Users 之后').toBeGreaterThan(denyUsers)
    // 凭证/配置目录**不**在放行面里（它们才是有价值的目标）
    expect(profile, '不许放行 ~/.config').not.toMatch(/allow file-write\* \(subpath "[^"]*\/\.config"/)
    expect(profile, '不许放行 ~/.local（可执行入口）').not.toMatch(/allow file-write\* \(subpath "[^"]*\/\.local"/)
  })

  it('★ 只读档不放行任何缓存（那一档本来就该写全拒）', () => {
    const profile = buildSandboxProfile('/tmp/ws-cache-test', { readOnly: true })
    expect(profile).not.toContain('.npm')
    expect(profile).toContain('(deny file-write*)')
  })
})

/**
 * **出网默认放行**（2026-11-27 用户拍板翻默认，`DALUO_SANDBOX_NETWORK=0` 关闭）。
 *
 * 为什么翻：禁网让 `npm install` / `pip install` / `cargo fetch` **全部不可用**，连 MySQL 这类内网
 * 服务也连不出去；真实项目里「先装依赖再验证」是常态，缓存白名单只解决「已经装好」的仓。
 * **风险如实记**：放行之后模型写的命令（可能来自不可信仓库的脚本）能外发数据、能下任意代码；
 * 文件边界不因此放松。环境变量语义见 `sandbox-network.ts`。
 */
describe('沙箱：出网默认放行（DALUO_SANDBOX_NETWORK=0 关闭）', () => {
  it('★ 默认（不传 allowNetwork）⇒ 写档与只读档都没有 `(deny network*)`', () => {
    expect(buildSandboxProfile('/tmp/ws-net')).not.toContain('(deny network*)')
    expect(buildSandboxProfile('/tmp/ws-net', { readOnly: true })).not.toContain('(deny network*)')
  })

  it('★ `allowNetwork:false` ⇒ 两个档位都加回 `(deny network*)`，其它边界**不动**', () => {
    const 写 = buildSandboxProfile('/tmp/ws-net', { allowNetwork: false })
    expect(写).toContain('(deny network*)')
    expect(写, '禁写 $HOME 这条不许松动').toContain('(deny file-write* (subpath "/Users"))')
    const 只读 = buildSandboxProfile('/tmp/ws-net', { readOnly: true, allowNetwork: false })
    expect(只读).toContain('(deny network*)')
    expect(只读, '只读档的写全拒也不许松动').toContain('(deny file-write*)')
  })

  it('★ bwrap：默认不含 `--unshare-net`，`allowNetwork:false` 才加', () => {
    expect(buildBwrapProfileArgs('/tmp/ws-net')).not.toContain('--unshare-net')
    expect(buildBwrapProfileArgs('/tmp/ws-net', { allowNetwork: false })).toContain('--unshare-net')
  })
})
