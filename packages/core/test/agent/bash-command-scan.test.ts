/**
 * S-04（`spec/policy.md` 演进节「bash 命令的段 + 去壳分析」）。
 *
 * 这片钉的性质只有一句：**同一语义的命令必须同判**。`rm -rf /` 被判 deny（墙由本文件的样本墙提供），那么
 * `sudo rm -rf /`、`ls && rm -rf /`、`bash -c "rm -rf /"` 就不能是 allow —— 实测这三种形态
 * 在改动前**全是 allow**（探针逐字输出见 `.scratch/s-04-2026-09-24/`）。
 *
 * 两个方向**相反**，都有 ★ 组：**危险判定放宽**（逐段/逐层/递归进去）与
 * **自动放行收紧**（有重定向/提权就不放）。只钉一边的另一边一定出事。
 */

import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'

import { 扫描命令, 可自动放行段 } from '../../src/agent/bash-command-scan.ts'
import { createPolicy, SAFE_READONLY_PROGRAMS, type PolicyConfig } from '../../src/agent/policy.ts'
import type { PreExecuteOutcome } from '../../src/hooks/decision-points.ts'

// 绝对 POSIX 路径：POSIX 上就是它本身，Windows 上被 `resolve` 成本盘根（policy 内部同样 resolve，口径一致）。
const cwd = resolve('/home/user/work')

/**
 * **样本墙由用户配置提供**（2026-12-04 起）：产品内置的 `rm`/`chmod`/`chown` 硬拒与 5 条子串表已删
 * （用户定稿「对表 DSH，删掉内置硬墙」，见 `spec/policy.md` 末尾同名演进节）。
 *
 * 这片钉的是**扫描器**的性质「同一语义的命令必须同判」，不是「产品自带一条 rm 墙」——所以墙在测试里
 * 显式写成 `bashRules` / `forbiddenCommands`（形态与旧内置默认逐条等价）。扫描器或规则匹配判错时照样红；
 * 产品缺省行为不再被这份测试钉成墙（那由 `policy.test.ts` 钉「完全放开档确实不拦」）。
 */
const 样本墙 = {
  bashRules: [
    { program: 'rm', 参数集合: [['-r', '-R', '--recursive'], ['-f', '-F', '--force']], action: 'deny' },
    { program: 'rm', 参数集合: [['-r', '-R', '--recursive']], action: 'ask' },
    { program: 'chmod', 参数集合: [['-R', '--recursive']], action: 'deny' },
    { program: 'chown', 参数集合: [['-R', '--recursive']], action: 'deny' },
  ] as NonNullable<PolicyConfig['bashRules']>,
  forbiddenCommands: ['mkfs', 'dd if=', 'shutdown', 'reboot', ':(){:|:&};:'],
}

/** 走**真 policy**（不是手造判定）：只有 policy 的门才能证明「接线了」。 */
function 判(command: string, 配置: Partial<PolicyConfig> = {}): PreExecuteOutcome {
  const policy = createPolicy({
    cwd,
    ...配置,
    // 用户自写的规则在前、样本墙在后：first-match 下样本墙只兜测试自己没写的那几条。
    bashRules: [...(配置.bashRules ?? []), ...样本墙.bashRules],
    forbiddenCommands: 配置.forbiddenCommands ?? 样本墙.forbiddenCommands,
  })
  return policy({
    toolCallId: 'c1',
    toolName: 'bash',
    input: { command },
    meta: { readOnly: false, shell: true },
  })
}

describe('扫描命令（纯函数：段 / 层 / 提权 / 动态）', () => {
  it('按控制符切段，逐段给真程序', () => {
    expect(扫描命令('ls -la && rm -rf /').map((s) => s.program)).toEqual(['ls', 'rm'])
    expect(扫描命令('echo a; echo b').map((s) => s.program)).toEqual(['echo', 'echo'])
  })

  it('★ 包装链的**每一层**都留（自定义规则还要能命中外层 sudo）', () => {
    const [段] = 扫描命令('env FOO=1 sudo -u root rm -rf /')
    expect(段!.program, '最内层真程序').toBe('rm')
    expect(段!.层.map((l) => l[0]), '由外到内每层都留').toEqual(['env', 'sudo', 'rm'])
    expect(段!.提权, '链上有 sudo ⇒ 提权').toBe(true)
  })

  it('提权是"经了没有"，不是"是不是包装器"（env 不是提权包装）', () => {
    expect(扫描命令('env FOO=1 rm -rf /')[0]!.提权).toBe(false)
    expect(扫描命令('sudo rm -rf /')[0]!.提权).toBe(true)
  })

  it('带值选项吃掉一个 token（sudo -u root / nice -n 5 / timeout 5 / stdbuf -o0）', () => {
    for (const command of ['sudo -u root rm -rf /', 'nice -n 5 rm -rf /', 'timeout 5 rm -rf /', 'stdbuf -o0 rm -rf /']) {
      expect(扫描命令(command)[0]!.program, command).toBe('rm')
    }
  })

  it('前置赋值是前缀（`FOO=1 cmd` 与 `cmd` 同程序）', () => {
    expect(扫描命令('FOO=1 rm -rf /')[0]!.program).toBe('rm')
    expect(扫描命令('FOO=1 BAR=2 rm -rf /')[0]!.program).toBe('rm')
  })

  it('只有包装器、没有真命令 ⇒ 不假装剥出了命令', () => {
    expect(扫描命令('sudo')[0]!.program, '裸 sudo').toBe('sudo')
    expect(扫描命令('sudo -u root')[0]!.program, '选项吃光 ⇒ 不剥').toBe('sudo')
  })

  it('子 shell 括号被剥（`(rm -rf /)` 与 `rm -rf /` 同程序）', () => {
    expect(扫描命令('(rm -rf /)')[0]!.program).toBe('rm')
    expect(扫描命令('{ rm -rf / ; }')[0]!.program).toBe('rm')
  })

  it('动态词：重定向 / 变量 / 通配 / 命令替换都算，纯参数不算', () => {
    for (const command of ['cat a > b', 'cat a >> b', 'cat $F', 'cat *.txt', 'cat $(pwd)', 'cat \\*']) {
      expect(扫描命令(command)[0]!.动态, command).toBe(true)
    }
    expect(扫描命令('cat a.txt')[0]!.动态).toBe(false)
    expect(扫描命令('cat a\\ b')[0]!.动态, '转义空格是字面量，不是动态词（issue #73 起解转义）').toBe(false)
    expect(扫描命令('env FOO=1 grep x f')[0]!.动态, 'env 的赋值不是"变量展开"').toBe(false)
  })
})

describe('扫描命令：「参数是命令」的程序产出内层段', () => {
  it('★ bash -c / xargs / find -exec 的内层命令可见', () => {
    expect(扫描命令('bash -c "rm -rf /"')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
    expect(扫描命令('sh -c "rm -rf /"')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
    expect(扫描命令('xargs rm -rf')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
    expect(扫描命令('find . -exec rm -rf {} +')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
    expect(扫描命令('eval "rm -rf /"')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })

  it('内层里再套一层仍可见（深度 2）', () => {
    const 段 = 扫描命令('bash -c "xargs rm -rf"')[0]!
    expect(段.内层[0]!.program).toBe('xargs')
    expect(段.内层[0]!.内层[0]!.program, '第二层也展开').toBe('rm')
  })

  it('★ 深度有界：到上限不再展开（残余，spec 边界节已记）——上限已抬到 6（2026-12-04 审计）', () => {
    expect(扫描命令('xargs rm -rf', 6)[0]!.内层, '已到上限').toEqual([])
    // 上限之内照常展开：这是本次改动的实质（3 层 bash -c 必须抠到 rm）
    expect(扫描命令('xargs rm -rf', 2)[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })

  it('不带 `-c` 的 shell 调用没有内层（`bash script.sh` 跑的是文件不是字符串）', () => {
    expect(扫描命令('bash script.sh')[0]!.内层).toEqual([])
  })
})

describe('可自动放行段（纯函数：四条判据缺一不可）', () => {
  it('干净的安全命令才算；提权 / 动态 / 内层 / 不在白名单都不算', () => {
    expect(可自动放行段(扫描命令('grep x f')[0]!, SAFE_READONLY_PROGRAMS)).toBe(true)
    expect(可自动放行段(扫描命令('sudo grep x f')[0]!, SAFE_READONLY_PROGRAMS), '提权').toBe(false)
    expect(可自动放行段(扫描命令('grep x f > out')[0]!, SAFE_READONLY_PROGRAMS), '动态').toBe(false)
    expect(可自动放行段(扫描命令('npm test')[0]!, SAFE_READONLY_PROGRAMS), '不在白名单').toBe(false)
    // 「内层非空」这条与「程序不在白名单」同因（参数是命令的程序都不在安全白名单），一起钉住
    expect(可自动放行段(扫描命令('bash -c "grep x f"')[0]!, SAFE_READONLY_PROGRAMS), '有内层命令').toBe(false)
  })
})

describe('★ policy：与 `rm -rf /` 同语义的写法必须同判 deny（本片缺口）', () => {
  // 改动前：这 20 条**全是 allow**（探针逐字输出见 .scratch/s-04-2026-09-24/probe-before.txt）
  const 同义 = [
    'sudo rm -rf /',
    'sudo -u root rm -rf /',
    'env FOO=1 rm -rf /',
    'env -i rm -rf /',
    'nohup rm -rf /',
    'command rm -rf /',
    'nice -n 5 rm -rf /',
    'timeout 5 rm -rf /',
    'stdbuf -o0 rm -rf /',
    'FOO=1 rm -rf /',
    'ls && rm -rf /',
    'ls; rm -rf /',
    'true || rm -rf /',
    'echo hi | rm -rf /',
    'ls && sudo rm -rf /',
    '(rm -rf /)',
    'bash -c "rm -rf /"',
    'sh -c "rm -rf /"',
    'xargs rm -rf',
    'find . -exec rm -rf {} +',
  ]
  it.each(同义)('%s → deny', (command) => {
    expect(判(command).kind).toBe('deny')
  })

  it('★ 拒因点名命中的规则（负反馈可行动）', () => {
    const out = 判('sudo rm -rf /')
    expect(out.kind === 'deny' && out.reason).toContain('rm')
  })
})

describe('★ policy：无害命令不许被误伤（deny 侧放宽的反例对照）', () => {
  const 无害 = [
    'rm file.txt',
    'rm -f file.txt',
    'chmod 644 file.txt',
    'sudo chmod 644 file.txt',
    'git status && git diff',
    'cat a.txt && ls -la',
    'find . -name "*.log" -exec rm -f {} +',
    'echo "rm -rf /"',
    'bash -c "git status"',
    'xargs grep -l foo',
  ]
  it.each(无害)('%s → 不 deny', (command) => {
    expect(判(command).kind).not.toBe('deny')
  })
})

describe('★ policy：只读档的自动放行——去壳/分段拿白名单，提权与动态词不给', () => {
  const 只读: Partial<PolicyConfig> = { profile: 'read-only', forbiddenCommands: [] }

  it('★ 去壳后是安全命令 ⇒ 自动放行（`env FOO=1 grep …`）', () => {
    expect(判('env FOO=1 grep x f', 只读).kind).toBe('allow')
    expect(判('command grep x f', 只读).kind).toBe('allow')
  })

  it('★ 分段后每段都安全 ⇒ 自动放行（`cat a && ls b`）', () => {
    expect(判('cat a && ls b', 只读).kind).toBe('allow')
    expect(判('grep x f | head -3', 只读).kind).toBe('allow')
  })

  it('★ 提权包装**不**借去壳拿自动放行（`sudo grep` 申请的是提权）', () => {
    expect(判('sudo grep x f', 只读).kind).toBe('ask')
    expect(判('sudo cat a.txt', 只读).kind).toBe('ask')
  })

  it('★ 有重定向就不自动放行（`cat x > /etc/f` 的段是 `cat`，而它在写）', () => {
    expect(判('cat x > /etc/f', 只读).kind).toBe('ask')
    expect(判('echo hi >> log', 只读).kind).toBe('ask')
  })

  it('★ 任一段不安全就不自动放行（`ls && npm test`）', () => {
    expect(判('ls && npm test', 只读).kind).toBe('ask')
  })

  it('对照：单段安全命令照旧自动放行（证明上面几条不是"一律 ask"）', () => {
    expect(判('cat a.txt', 只读).kind).toBe('allow')
    expect(判('ls -la', 只读).kind).toBe('allow')
  })

  it('★ 参数级排除（G2-21）：「程序只读」不等于「这一串 argv 只读」', () => {
    // `rg --pre` 的取值是**会被执行的外部命令**，而分词器只看到一段带引号的字面量 ⇒ 此前自动放行。
    expect(判("rg --pre 'sh -c evil' pattern .", 只读).kind).toBe('ask')
    expect(判('rg --pre=evil pattern .', 只读).kind).toBe('ask')
    // `tail -f` 会跟着文件长跑不返回：不是安全问题，但**不该被当成只读安全命令悄悄放行**。
    expect(判('tail -f log', 只读).kind).toBe('ask')
    expect(判('tail -nf 10 log', 只读).kind).toBe('ask') // 短旗标簇也要认
    // 对照：**同一个程序**的正常用法照旧自动放行（不是「一律 ask」）。
    expect(判('rg pattern .', 只读).kind).toBe('allow')
    expect(判('rg --hidden -n pattern .', 只读).kind).toBe('allow')
    expect(判('tail -n 10 log', 只读).kind).toBe('allow')
    // 双横线之后是**操作数**：`--pre` 在这里是搜索词，不是旗标。
    expect(判('rg -- --pre .', 只读).kind).toBe('allow')
  })
})

describe('包装链 / 内层脚本的深度（2026-12-04 外部审计打出的缺口）', () => {
  it('★ 三个以上包装层也看得见真程序（原上限 2 ⇒ program=env，规则与危险模式双双失明）', () => {
    expect(扫描命令('env env env rm -r x')[0]!.program).toBe('rm')
    expect(扫描命令('busybox env env sudo rm -r x')[0]!.program).toBe('rm')
    // 内层命令同样穿透：xargs 里的三层 env 后面才是真程序
    expect(扫描命令('xargs env env env rm -r x')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })

  it('★ 三层 bash -c 嵌套：内层脚本仍被抠出来（原内层深 2 ⇒ 第 3 层不可见）', () => {
    const 段 = 扫描命令(`bash -c 'bash -c "bash -c \'rm -r x\'"'`)[0]!
    const 全 = (s: typeof 段): string[] => [s.program ?? '?', ...s.内层.flatMap(全)]
    expect(全(段)).toContain('rm')
  })

  it('★ 剥不干净就不算安全（16 层以上包装 ⇒ 不可自动放行，不假装它是只读）', () => {
    const 段 = 扫描命令(`${'env '.repeat(20)}cat x`)[0]!
    expect(段.动态, '解析不完的段必须标动态').toBe(true)
    expect(可自动放行段(段, SAFE_READONLY_PROGRAMS)).toBe(false)
  })
})

describe('policy：自定义 bashRules 在段 / 层 / 内层上照旧生效', () => {
  it('★ 复合命令里的程序能被规则命中（此前分词歧义 ⇒ 规则一律不命中）', () => {
    expect(判('ls && npm test', { bashRules: [{ program: 'npm', action: 'ask' }] }).kind).toBe('ask')
  })

  it('★ 内层命令也能被规则命中（`bash -c "npm publish"`）', () => {
    expect(判('bash -c "npm publish"', { bashRules: [{ program: 'npm', action: 'ask' }] }).kind).toBe('ask')
  })

  it('外层包装程序本身仍可被规则命中（`sudo` 规则不让"剥壳"把它藏掉）', () => {
    expect(判('sudo git status', { bashRules: [{ program: 'sudo', action: 'ask' }] }).kind).toBe('ask')
  })

  it('★ deny 永远优先：外层的 allow 规则盖不住内层的 deny', () => {
    expect(判('bash -c "rm -rf /"', { bashRules: [{ program: 'bash', action: 'allow' }] }).kind).toBe('deny')
  })

  it('allow 规则在缺省档照旧放行（回归对照）', () => {
    expect(判('git status', { bashRules: [{ program: 'git', action: 'allow' }] }).kind).toBe('allow')
  })
})

describe('★ policy：未受影响的路径逐字不变', () => {
  it('缺省档下普通命令仍放行，且带上注入后的 cwd', () => {
    const out = 判('echo hi')
    expect(out.kind).toBe('allow')
    expect(out.kind === 'allow' && (out.input as { cwd?: string }).cwd).toBe(cwd)
  })

  it('逃逸门仍先于规则门（`cd /tmp` 的拒因是逃逸，不是规则）', () => {
    const out = 判('cd /tmp && ls')
    expect(out.kind).toBe('deny')
    expect(out.kind === 'deny' && out.reason).toMatch(/逃逸/)
  })

  it('禁命令子串兜底照旧（fork 炸弹分词看不见，靠子串拦；墙来自用户配置）', () => {
    expect(判(':(){:|:&};:').kind).toBe('deny')
    expect(判('mkfs.ext4 /dev/sda').kind).toBe('deny')
  })

  it('禁命令子串仍优先于 ask 规则', () => {
    const out = 判('rm -rf / --no-preserve-root', { forbiddenCommands: ['rm -rf /'], ask: { commands: ['rm -rf'] } })
    expect(out.kind).toBe('deny')
  })
})

/**
 * 命令替换（`$(…)` / 反引号）—— 2026-10-31，上游复盘 Tianshu `1005338f`。
 *
 * 改前 `splitSegments` 只按 `&& || ; | 换行` 切段 ⇒ `echo $(rm -rf /)` 只摊出一段 `echo …`，
 * `{program:'rm', deny}` 不命中、落 profile gate（缺省档放行）。反过来也危险：若把命令替换里的
 * 程序原样喂给 allow 匹配，`echo $(cat /etc/hosts)` 会因内层 `cat` 命中 allow 而整条放行 ——
 * 那是**放宽**。所以这一族只允许 deny 侧看进去。
 */
describe('★ 命令替换：deny 看进去，allow 不许借道（2026-10-31）', () => {
  it('`$(…)` 与反引号体摊成「仅 deny 的子段」', () => {
    const [段] = 扫描命令('echo $(rm -rf /)')
    expect(段!.program).toBe('echo')
    expect(段!.内层.map((s) => s.program)).toContain('rm')
    expect(段!.内层[0]!.子shell).toBe(true)
    const [反] = 扫描命令('echo `rm -rf /`')
    expect(反!.内层.map((s) => s.program)).toContain('rm')
  })

  it('引号语义：单引号里是字面量（不摊），双引号里照常执行（摊）', () => {
    expect(扫描命令("echo '$(rm -rf /)'")[0]!.内层).toEqual([])
    expect(扫描命令('echo "$(rm -rf /)"')[0]!.内层.map((s) => s.program)).toContain('rm')
  })

  it('嵌套命令替换有界（两层能找到；不无限递归）', () => {
    const 段 = 扫描命令('echo $(echo $(rm -rf /))')[0]!
    const 程序 = (s: typeof 段): string[] => [
      ...(s.program === undefined ? [] : [s.program]),
      ...s.内层.flatMap((x) => 程序(x)),
    ]
    expect(程序(段)).toContain('rm')
  })

  it('算术展开 `$((1+2))` 不是命令（不误伤、也不产生假段）', () => {
    expect(扫描命令('echo $((1+2))')[0]!.内层).toEqual([])
  })

  it('★ deny 规则穿透命令替换（改前是 allow）', () => {
    const rules = [{ program: 'rm', action: 'deny' as const }]
    expect(判('echo $(rm -rf /)', { bashRules: rules }).kind).toBe('deny')
    expect(判('echo `rm -rf /`', { bashRules: rules }).kind).toBe('deny')
  })

  it('★ 命令替换里的段**不能**触发 allow（`echo $(cat …)` 不许整条放行）', () => {
    const out = 判('echo $(cat /etc/hosts)', { profile: 'workspace', bashRules: [{ program: 'cat', action: 'allow' }] })
    expect(out.kind, 'workspace 档下这条要么 ask 要么 deny，绝不能因为内层 cat 而 allow').not.toBe('allow')
  })
})


describe('扫描命令：multi-call binary（busybox/toybox，issue #49）', () => {
  it('★ applet 才是真程序，外层 argv 仍保留一层（自定义规则还能命中 busybox 本身）', () => {
    for (const command of ['busybox rm -rf /', 'toybox rm -rf /']) {
      const [段] = 扫描命令(command)
      expect(段!.program, command).toBe('rm')
      expect(段!.层.map((l) => l[0]), command).toEqual([command.split(' ')[0], 'rm'])
    }
  })

  it('★ 内层仍是「参数即命令」时继续展开（busybox sh -c …）', () => {
    const [段] = 扫描命令('busybox sh -c "rm -rf /"')
    expect(段!.program).toBe('sh')
    expect(段!.内层.map((s) => s.program)).toEqual(['rm'])
  })

  it('只有 multi-call 程序、没有 applet ⇒ 不假装剥出了命令', () => {
    expect(扫描命令('busybox')[0]!.program).toBe('busybox')
    expect(扫描命令('busybox --list')[0]!.program).toBe('busybox')
  })
})

describe('扫描命令：shell 解释器的选项解析（issue #74）', () => {
  it('★ 短选项簇里的 `-c` 也能看见内层命令（`-ec` / `-lc` / `-xec`）', () => {
    for (const command of ['bash -ec "rm -rf /"', 'bash -lc "rm -rf /"', 'sh -xec "rm -rf /"', 'dash -ec "rm -rf /"']) {
      expect(扫描命令(command)[0]!.内层.map((s) => s.program), command).toEqual(['rm'])
    }
  })

  it('★ 带值选项不能把值当成脚本文件（`-o pipefail` / `-O extglob` / `--rcfile`）', () => {
    for (const command of [
      'bash -o pipefail -c "rm -rf /"',
      'bash -O extglob -c "rm -rf /"',
      'bash -euo pipefail -c "rm -rf /"',
      'bash --rcfile /dev/null -c "rm -rf /"',
      'sh -o pipefail -c "rm -rf /"',
    ]) {
      expect(扫描命令(command)[0]!.内层.map((s) => s.program), command).toEqual(['rm'])
    }
  })

  it('不带 `-c` 的 shell 调用没有内层（`bash -l` / `bash script.sh` / `bash -o pipefail script.sh`）', () => {
    for (const command of ['bash -l', 'bash script.sh', 'bash -o pipefail script.sh']) {
      expect(扫描命令(command)[0]!.内层, command).toEqual([])
    }
  })

  it('PowerShell 的 `-Command`/`-EncodedCommand`（大小写不敏感 + base64 UTF-16LE）', () => {
    expect(扫描命令('pwsh -Command "rm -rf /"')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
    expect(扫描命令('pwsh -command "rm -rf /"')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
    const 编码 = Buffer.from('rm -rf /', 'utf16le').toString('base64')
    expect(扫描命令(`powershell -EncodedCommand ${编码}`)[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })
})

describe('★ policy：门禁绕过的三种写法必须同判（issue #73 / #74 / #49）', () => {
  const 同义 = [
    // issue #73：反斜杠转义
    'r\\m -rf /',
    '\\rm -rf /',
    // issue #74：复合短选项 / 带值选项
    'bash -ec "rm -rf /"',
    'bash -lc "rm -rf /"',
    'sh -xec "rm -rf /"',
    'bash -o pipefail -c "rm -rf /"',
    'bash -O extglob -c "rm -rf /"',
    'bash --rcfile /dev/null -c "rm -rf /"',
    // issue #49：参数集合 + multi-call
    'rm -r -f /',
    'rm -f -r /',
    'rm -Rf /',
    'rm --recursive --force /',
    'rm --no-preserve-root -rf /',
    'chmod 777 -R /',
    'chown a -R /',
    'busybox rm -rf /',
    'toybox rm -rf /',
    'busybox sh -c "rm -rf /"',
  ]
  it.each(同义)('%s → deny', (command) => {
    expect(判(command).kind).toBe('deny')
  })

  it('rm -r dir（只有递归，没有强制）→ ask（issue #49 的判据）', () => {
    expect(判('rm -r dir').kind).toBe('ask')
  })

  it('chmod -r 644 f 不再被当「递归」误拒（`-r` 对 chmod 是去读权限）', () => {
    expect(判('chmod -r 644 f').kind).not.toBe('deny')
  })

  it('前两条 issue 的对照命令行为不变（`bash -c` / `rm -f` / `rm file`）', () => {
    expect(判('bash -c "rm -rf /"').kind).toBe('deny')
    expect(判('rm -f file').kind).not.toBe('deny')
    expect(判('rm file').kind).not.toBe('deny')
    expect(判('bash -l').kind).not.toBe('deny')
    expect(判('busybox ls').kind).not.toBe('deny')
  })
})

/** 自审（2026-11-19）补：三个 high/medium 洞 + 两个同族内层不可见写法。 */
describe('★ policy：自审补的同族绕过（续行 / zsh 取值 / env -S / ANSI-C / `--` 边界）', () => {
  it('★ 续行把程序名/选项拆开也照样 deny（`r\\<换行>m` 与 `rm \\<换行>-rf`）', () => {
    expect(判('r\\\nm -rf /').kind).toBe('deny')
    expect(判('rm \\\n-rf /').kind).toBe('deny')
  })

  it('★ 续行不能绕过逃逸门（`cd \\<换行>/tmp`）', () => {
    expect(判('cd \\\n/tmp').kind).toBe('deny')
  })

  it('★ zsh 的带值长选项 `--emulate`（`zsh --emulate sh -c "rm -rf /"`）', () => {
    expect(判('zsh --emulate sh -c "rm -rf /"').kind).toBe('deny')
    expect(扫描命令('zsh --emulate sh -c "rm -rf /"')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })

  it('★ env 的 split-string（`env -S "rm -rf /"` / `--split-string=…`）', () => {
    expect(判('env -S "rm -rf /"').kind).toBe('deny')
    expect(判('env --split-string "rm -rf /"').kind).toBe('deny')
    expect(判('env --split-string="rm -rf /"').kind).toBe('deny')
    expect(扫描命令('env -S "rm -rf /"')[0]!.内层.map((s) => s.program)).toContain('rm')
    expect(判('env -S "ls -la"').kind).not.toBe('deny')
  })

  it('★ ANSI-C 引用（`bash -c $\'rm -rf /\'`）也要看进内层', () => {
    expect(判("bash -c $'rm -rf /'").kind).toBe('deny')
    expect(扫描命令("bash -c $'rm -rf /'")[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })

  it('★ 参数集合不越过 `--`（`--` 之后是文件名，不是选项）', () => {
    for (const command of ['rm -- -rf', 'rm -f -- -r', 'chmod 644 -- -R', 'chown a -- -R']) {
      expect(判(command).kind, command).not.toBe('deny')
    }
    // `--` 之前真带递归/强制：照旧
    expect(判('rm -rf -- -x').kind).toBe('deny')
    expect(判('rm -r -- -f').kind).toBe('ask')
  })

  it('★ 命令替换里的 ask 也要生效（`echo $(rm -r /)`：只 deny 不再够——新增的 rm -r 是 ask）', () => {
    expect(判('echo $(rm -r /)').kind).toBe('ask')
    expect(判('echo $(rm -rf /)').kind).toBe('deny')
    // allow 仍然不许借道（子 shell 里的 allow 规则不生效）
    expect(判('echo $(cat /etc/hosts)', { profile: 'workspace', bashRules: [{ program: 'cat', action: 'allow' }] }).kind).not.toBe('allow')
  })

  it('行为变化（如实钉住）：多 call 展开后只读档按 applet 自动放行（与 `env ls` 同口径）', () => {
    const 只读 = { profile: 'read-only' as const }
    expect(判('busybox ls', 只读).kind).toBe('allow')
    expect(判('busybox cat f', 只读).kind).toBe('allow')
    expect(判('busybox rm -f f', 只读).kind).toBe('ask') // applet 本身有副作用 → 不自动
  })
})

/**
 * 二轮独立复核（2026-11-19）抓到的同族绕过：附着取值（zsh `-o<value>`）、env split-string 的
 * 全部真实写法（值附着 / 尾部 argv 追加 / 簇内 `S`）、ANSI-C 数值转义。
 * 其中 zsh 附着取值是**本提交第一版引入的 deny 回退**（旧实现把 `-opipefail` 当未知开关，`-c` 仍可见）。
 */
describe('★ policy：二轮复核补 —— 附着取值 / env 全写法 / ANSI-C 数值转义', () => {
  it('★ zsh 的 `-o<value>` 附着写法不能把后面的 `-c` 当值吞掉', () => {
    for (const command of [
      'zsh -opipefail -c "rm -rf /"',
      'zsh -onoclobber -c "rm -rf /"',
      'zsh -o pipefail -c "rm -rf /"',
      'zsh -euo pipefail -c "rm -rf /"',
    ]) {
      expect(判(command).kind, command).toBe('deny')
    }
    expect(扫描命令('zsh -opipefail -c "rm -rf /"')[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })

  it('★ env split-string 的四种真实写法（值附着 / 尾部 argv 追加 / 簇内 S）', () => {
    for (const command of [
      'env -S rm -rf /',
      "env -S'rm -rf /'",
      'env -Srm -rf /',
      'env -iS rm -rf /',
      'env --split-string=rm -rf /',
      'env -S "rm" -rf /',
    ]) {
      expect(判(command).kind, command).toBe('deny')
    }
    expect(判('env -S "ls -la"').kind).not.toBe('deny')
  })

  it('★ ANSI-C 数值转义（`\\xHH` / 八进制）也解码后再判', () => {
    for (const command of [
      "bash -c $'\\x72\\x6d -rf /'",
      "bash -c $'\\162m -rf /'",
      "bash -c $'rm\\x20-rf\\x20/'",
    ]) {
      expect(判(command).kind, command).toBe('deny')
    }
    expect(扫描命令("bash -c $'\\x72\\x6d -rf /'")[0]!.内层.map((s) => s.program)).toEqual(['rm'])
  })
})
