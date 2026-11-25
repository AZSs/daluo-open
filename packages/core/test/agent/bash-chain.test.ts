import { describe, expect, it } from 'vitest'

import { 切链式段 } from '../../src/agent/bash-chain.ts'
import { 段授权链式 } from '../../src/agent/permission-rules.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import type { PermissionRule } from '../../src/agent/permission-rules.ts'

/**
 * **链式命令按段授权**（`P-02`）。两半动机：
 * ① `deny` 曾被复合命令绕过（`echo x && git push` 里的 `git push` 匹配不到 deny 规则）——**安全缺口**；
 * ② `allow` 对「每段都在白名单里」的 `cd /tmp && ls` 也会问。
 *
 * 判不准就不判（重定向/替换/变量/通配/后台/子 shell/未闭合引号）——宁可多问，不可错放。
 */
const 规则 = (o: { action: PermissionRule['action']; prefix?: string }): PermissionRule => ({
  tool: 'bash', ...o,
} as PermissionRule)


const 造 = (rules: PermissionRule[], profile: 'workspace' | 'danger-full' = 'workspace') =>
  createPolicy({ cwd: '/repo', forbiddenCommands: [], profile, rules, enableBashSandbox: false })
const 跑 = (p: ReturnType<typeof 造>, command: string) =>
  p({ toolCallId: 'c1', toolName: 'bash', input: { command }, meta: { shell: true, readOnly: false } as never })

const 事实 = (command: string) => ({ toolName: 'bash', meta: { shell: true, readOnly: false } as never, input: { command }, 基点: '/repo' })

describe('切链式段（顶层控制符）', () => {
  it('★ `&&` / `||` / `;` / `|` 都能切，段是 trim 过的', () => {
    expect(切链式段('cd sub && ls')).toEqual(['cd sub', 'ls'])
    expect(切链式段('a || b ; c | d')).toEqual(['a', 'b', 'c', 'd'])
  })

  it('★ 引号里的控制符**不切**（`echo "a && b"` 是一段）', () => {
    expect(切链式段("echo 'a && b'")).toBeUndefined() // 只有一段 ⇒ 不是链式（旧路径处理）
    expect(切链式段("echo 'a && b' && ls")).toEqual(["echo 'a && b'", 'ls'])
  })

  it('★ 判不准的一律不给段（宁可多问）', () => {
    for (const 命令 of [
      'cat x > /etc/passwd && ls', // 重定向
      'echo $(whoami) && ls', // 命令替换
      'echo `id` && ls', // 反引号
      '(cd /tmp && ls)', // 子 shell
      'echo $HOME && ls', // 变量
      'rm -rf * && ls', // 通配
      'a && b &', // 单用 &（后台）
      "echo 'unclosed && ls", // 未闭合引号
      'a && && b', // 空段
    ]) {
      expect(切链式段(命令), 命令).toBeUndefined()
    }
  })
})

describe('段授权链式（每段一条规则，可不同）', () => {
  it('★ 每段都被覆盖 ⇒ allow（规则可以各不相同）', () => {
    const r = 段授权链式([规则({ action: 'allow', prefix: 'cd sub' }), 规则({ action: 'allow', prefix: 'ls' })], 事实('cd sub && ls'))
    expect(r.kind).toBe('allow')
    expect(r.kind === 'allow' ? r.rules.map((x) => x.prefix) : []).toEqual(['cd sub', 'ls'])
  })

  it('★ 有一段没被覆盖 ⇒ uncovered（点名是哪一段）', () => {
    // 用**不触发硬墙**的第二段：`rm -rf` 会被仓里的 bash 规则直接拒，那就测不到「未覆盖」这条了
    const r = 段授权链式([规则({ action: 'allow', prefix: 'cd sub' })], 事实('cd sub && node evil.js'))
    expect(r.kind).toBe('uncovered')
    expect(r.kind === 'uncovered' ? r.segment : '').toBe('node evil.js')
  })

  it('★ **任一段命中 deny ⇒ 整条 deny**（这是本刀的安全动机：复合命令曾绕过 deny）', () => {
    const r = 段授权链式([
      规则({ action: 'allow', prefix: 'echo' }),
      规则({ action: 'deny', prefix: 'git push' }),
    ], 事实('echo x && git push origin main'))
    expect(r.kind).toBe('deny')
    expect(r.kind === 'deny' ? r.rule.prefix : '').toBe('git push')
    expect(r.kind === 'deny' ? r.segment : '').toContain('git push')
  })

  it('★ 判不准 ⇒ not-applicable（交回旧路径，不在这里放宽）', () => {
    expect(段授权链式([规则({ action: 'allow', prefix: 'cat' })], 事实('cat x > /etc/f && ls')).kind).toBe('not-applicable')
    expect(段授权链式([规则({ action: 'allow', prefix: 'ls' })], 事实('ls')).kind, '单段不走这条').toBe('not-applicable')
  })
})

describe('真 policy：三件事都对', () => {

  it('★ deny 不再被复合命令绕过（旧行为：ask；新行为：deny）', () => {
    const p = 造([规则({ action: 'deny', prefix: 'git push' })])
    const r = 跑(p, 'echo x && git push origin main')
    expect(r.kind, 'deny 必须命中').toBe('deny')
    expect(r.kind === 'deny' ? r.reason : '').toContain('git push')
  })

  it('★ 每段都有 allow ⇒ 不再问（旧行为：ask）', () => {
    const p = 造([规则({ action: 'allow', prefix: 'cd sub' }), 规则({ action: 'allow', prefix: 'ls' })])
    expect(跑(p, 'cd sub && ls').kind).toBe('allow')
  })

  it('★ 有一段没覆盖 ⇒ 照旧要问（不放宽）', () => {
    const p = 造([规则({ action: 'allow', prefix: 'cd sub' })])
    const r = 跑(p, 'cd sub && node evil.js')
    expect(r.kind).toBe('ask')
  })

  it('★ 带重定向仍然问（判不准不参与按段授权）', () => {
    const p = 造([规则({ action: 'allow', prefix: 'echo' }), 规则({ action: 'allow', prefix: 'tee' })])
    expect(跑(p, 'echo hi > /tmp/x && tee /tmp/y').kind).not.toBe('allow')
  })

  it('★ **过宽规则**仍按过宽处理：覆盖**后一段**的 `prefix:"npm"` 也不许整条放行', () => {
    // 关键：过宽的那条在**第二段**。若只看第一段（`ls`，很规矩）就会整条放行——那正是漏洞。
    const p = 造([规则({ action: 'allow', prefix: 'ls' }), 规则({ action: 'allow', prefix: 'npm' })])
    const r = 跑(p, 'ls && npm run evil')
    expect(r.kind, '过宽规则不能靠「另一段很规矩」绕过').toBe('ask')
    // 文案走的是统一的 ask 路径（不在 `问()` 里再拼一句专属说明——那会递归）；这里只钉「没被静默放行」
  })
})

/**
 * **第一轮独立审查的 2 个 P0**（都是「错放」，比多问严重）：
 * ① 换行是命令分隔符，而分词器不认它 ⇒ `ls && echo hi\ngit push` 能整条放行；
 * ② 判不准（重定向/替换/通配）会让 **deny 也失效** —— 而 deny 是硬墙，`bypassPermissions` 下直接执行。
 */
describe('P0：换行与 CRLF（bash 把它们当命令分隔符）', () => {
  it('★ 换行也算切段位置 ⇒ `ls && echo hi\\ngit push` 里的 deny 命中', () => {
    expect(切链式段('ls && echo hi\ngit push')).toEqual(['ls', 'echo hi', 'git push'])
    const r = 段授权链式([
      规则({ action: 'allow', prefix: 'ls' }),
      规则({ action: 'allow', prefix: 'echo' }),
      规则({ action: 'deny', prefix: 'git push' }),
    ], 事实('ls && echo hi\ngit push origin main'))
    expect(r.kind).toBe('deny')
  })

  it('★ 单段带换行也**不命中前缀规则**（`ls \\n evil` 不许被 `prefix:"ls"` 放行）', () => {
    const p = 造([规则({ action: 'allow', prefix: 'ls' })])
    expect(跑(p, 'ls \npython3 evil.py').kind, '判不准 ⇒ 不自动放行').not.toBe('allow')
  })

  it('★ CRLF 同理', () => {
    expect(切链式段('ls\r\ngit push')).toEqual(['ls', 'git push'])
  })
})

describe('P0：deny 不因「判不准」而失效（硬墙）', () => {
  it('★ `echo x > /tmp/f && git push`：带重定向判不准，但 deny 仍要命中', () => {
    const p = 造([规则({ action: 'allow', prefix: 'echo' }), 规则({ action: 'deny', prefix: 'git push' })])
    expect(跑(p, 'echo x > /tmp/f && git push origin main').kind).toBe('deny')
  })

  it('★ `ls $(whoami) ; git push`：带命令替换判不准，deny 仍要命中', () => {
    const p = 造([规则({ action: 'deny', prefix: 'git push' })])
    expect(跑(p, 'ls $(whoami) ; git push origin main').kind).toBe('deny')
  })

  it('★ `git push`（含通配/变量之类的变形）也走子串兜底', () => {
    const p = 造([规则({ action: 'deny', prefix: 'git push' })])
    expect(跑(p, 'echo hi && git push --force').kind).toBe('deny')
    expect(跑(p, 'echo hi; git push *').kind).toBe('deny')
  })
})


/** 审查指出：链式放行返回的 `input` 必须是**注入了 cwd/沙箱**的那份（与单段路径同一个 `askInput`）。 */
describe('链式放行也要带 cwd / 沙箱注入（与单段路径一致）', () => {
  it('★ allow 分支返回的 input 里有 cwd', () => {
    const p = 造([规则({ action: 'allow', prefix: 'cd sub' }), 规则({ action: 'allow', prefix: 'ls' })])
    const r = 跑(p, 'cd sub && ls')
    expect(r.kind).toBe('allow')
    const input = (r as { input: { cwd?: string } }).input
    expect(input.cwd, '链式放行必须与单段一样注入执行基点').toBeTruthy()
  })
})

/**
 * **第二轮审查的 2 个 P1**：
 * ① 双引号内的 `$(...)` / 反引号**照样会执行**，而引号内不切段 ⇒ 必须整条判不准
 *    （否则 `echo "$(git push)" && ls` 会被 allow 放行且绕过 deny）；
 * ② 「两遍走」没有任何判据：**首段未被 allow 覆盖、后段命中 deny** 才是能区分单遍的样本。
 */
describe('P1：引号内的命令替换也要判不准', () => {
  it('★ `echo "$(git push)" && ls` ⇒ not-applicable（不放行、也不假装判得准）', () => {
    expect(切链式段('echo "$(git push)" && ls')).toBeUndefined()
    const r = 段授权链式([
      规则({ action: 'allow', prefix: 'echo' }),
      规则({ action: 'allow', prefix: 'ls' }),
      规则({ action: 'deny', prefix: 'git push' }),
    ], 事实('echo "$(git push)" && ls'))
    expect(r.kind, '判不准 ⇒ 回旧路径').toBe('not-applicable')
  })

  it('★ 引号内反引号同理；单引号内是字面量（**不**判不准）', () => {
    expect(切链式段('echo "`id`" && ls')).toBeUndefined()
    expect(切链式段("echo '$(id)' && ls"), '单引号里不执行').toEqual(["echo '$(id)'", 'ls'])
  })

  it('★ 真 policy：带引号命令替换的链式命令**不被自动放行**', () => {
    const p = 造([
      规则({ action: 'allow', prefix: 'echo' }),
      规则({ action: 'allow', prefix: 'ls' }),
    ])
    expect(跑(p, 'echo "$(whoami)" && ls').kind).not.toBe('allow')
  })
})

describe('P1：两遍走（首段未覆盖 + 后段 deny ⇒ 必须 deny，不是 uncovered）', () => {
  it('★ 首段没有 allow 覆盖，后段命中 deny ⇒ 返回 deny（单遍走会提前返回 uncovered）', () => {
    const r = 段授权链式([规则({ action: 'deny', prefix: 'git push' })], 事实('unknowncmd && git push origin main'))
    expect(r.kind, 'deny 必须先判完所有段').toBe('deny')
    expect(r.kind === 'deny' ? r.segment : '').toBe('git push origin main')
  })
})

/**
 * **第三轮审查的 P0**：`#` 注释不建模 ⇒ 「我切出来的段」与「bash 实际执行的命令」**错位**。
 * 错位方向不确定（可能多切、也可能把后续真命令吞进一段），所以一律判不准；deny 仍由 `粗扫deny` 兜。
 */
describe('P0：`#` 注释一律判不准（段与真实执行必须同构）', () => {
  it('★ 注释里的引号不会再骗到切段器', () => {
    expect(切链式段("ls && echo hi # don't")).toBeUndefined()
    expect(切链式段('# ls && git push')).toBeUndefined()
    expect(切链式段('ls # && git push')).toBeUndefined()
  })

  it('★ 判不准 ⇒ 不按段放行（含注释的命令照旧要问）', () => {
    // 用**只读白名单之外**的命令：`ls`/`echo` 会被「只读安全命令」那条档位门自动放行（与规则无关）
    const p = 造([规则({ action: 'allow', prefix: 'node' }), 规则({ action: 'allow', prefix: 'true' })])
    expect(跑(p, "node a.js && true # don't").kind, '注释 ⇒ 判不准 ⇒ 不按段放行').not.toBe('allow')
  })

  it('★ 但 deny 仍要命中（硬墙靠粗扫）', () => {
    const p = 造([规则({ action: 'deny', prefix: 'git push' })])
    expect(跑(p, 'ls # x && git push origin main').kind).toBe('deny')
  })
})
