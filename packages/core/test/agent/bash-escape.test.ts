import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { inspectBashEscape, isWithinDir, normalizeBashPath, tokenizeSegment } from '../../src/agent/bash-escape.ts'

/**
 * bash 逃逸判定（spec/policy.md）：旧实现是 `command.includes('cd /')` 子串——两个方向都错
 * （拒 cwd 内合法绝对路径；漏 `cd ..`/`cd ~`/绝对路径参数）。本文件把「看得懂的写法」逐条钉住。
 *
 * 期望值分三类，与实现的三个 verdict 一一对应：
 * - allow：解析后仍在 cwd 内（含 cwd 内绝对路径、没跑出去的 `..`）；
 * - deny：明确在 cwd 外；
 * - ask：静态判不了（变量/命令替换/`cd -`）——**不静默放行**。
 */

const cwd = resolve('/home/user/work')
const inCwd = (...p: string[]): string => join(cwd, ...p)

describe('isWithinDir', () => {
  it('cwd 自身 / 子路径在内；家长路径在外；跨盘符在外', () => {
    expect(isWithinDir(cwd, cwd)).toBe(true)
    expect(isWithinDir(cwd, inCwd('a', 'b'))).toBe(true)
    expect(isWithinDir(cwd, '..')).toBe(false)
    expect(isWithinDir(cwd, inCwd('..', 'sibling'))).toBe(false)
  })

  it('名为 `..foo` 的同级目录**在内**（不被 `..` 前缀误判）', () => {
    expect(isWithinDir(cwd, inCwd('..foo'))).toBe(true)
  })

  it.skipIf(process.platform !== 'win32')('Windows：跨盘符判外（relative 返回绝对路径）', () => {
    expect(isWithinDir(cwd, 'Z:\\other')).toBe(false)
  })
})

describe('inspectBashEscape：allow（cwd 内）', () => {
  const cases: [string, string][] = [
    ['普通命令', 'echo hi'],
    ['相对子目录', 'cd sub && ls'],
    ['带 ./ 的相对路径', 'cd ./sub'],
    ['含 .. 但没跑出去', 'cd a/../b'],
    ['cd 后接链式命令', 'cd apps/spec-server && grep -rn nasl src | head -20'],
  ]
  for (const [name, command] of cases) {
    it(`${name}：${command}`, () => {
      expect(inspectBashEscape(command, cwd).kind).toBe('ok')
    })
  }

  it('★ cwd 内的**绝对路径** → ok（真实日志里这类被旧规则拒了 6 次）', () => {
    expect(inspectBashEscape(`cd ${cwd} && ls -la`, cwd).kind).toBe('ok')
    expect(inspectBashEscape(`cd ${inCwd('sub')} && ls`, cwd).kind).toBe('ok')
  })

  it('引号里的 cd 文本不算调用（旧子串规则会误拒 grep 这类命令）', () => {
    expect(inspectBashEscape('echo "cd /tmp"', cwd).kind).toBe('ok')
    expect(inspectBashEscape('grep -n "cd /tmp" file.txt', cwd).kind).toBe('ok')
    expect(inspectBashEscape("git commit -m 'cd /etc'", cwd).kind).toBe('ok')
  })

  it('子 shell 里 cd 到 cwd 内 → ok；`find .)` 这种尾括号不误判', () => {
    expect(inspectBashEscape('(cd sub && ls)', cwd).kind).toBe('ok')
    expect(inspectBashEscape('find .)', cwd).kind).toBe('ok')
  })
})

describe('inspectBashEscape：deny（明确在 cwd 外）', () => {
  const cases: [string, string][] = [
    ['绝对路径出去', 'cd /tmp && ls'],
    ['相对路径上去一层', 'cd .. && ls'],
    ['上去三层', 'cd ../../.. && ls'],
    ['家目录', 'cd ~ && ls'],
    ['家目录子路径', 'cd ~/other && ls'],
    ['cd 无参数（= 家目录）', 'cd'],
    ['引号包起来的 ..', 'cd ".."'],
    ['单引号包起来的 ..', "cd '..'"],
    ['分号前的赋值不影响判定', 'F=/tmp; cd /tmp && ls'],
    ['子 shell 里逃逸', '(cd /tmp && ls)'],
    ['绝对路径带尾括号（子 shell 尾段）', 'cd /tmp)'],
    ['pushd 同样判', 'pushd /tmp'],
    ['程序本身是 cwd 外绝对路径', '/tmp/x.sh'],
    ['sudo + 绝对路径程序', 'sudo /tmp/x.sh'],
    ['.. 走一半再出去', 'cd sub/../../..'],
  ]
  for (const [name, command] of cases) {
    it(`${name}：${command}`, () => {
      const verdict = inspectBashEscape(command, cwd)
      expect(verdict.kind, command).toBe('escape')
    })
  }

  it.skipIf(process.platform !== 'win32')('Windows：cd C:\\Windows → escape', () => {
    expect(inspectBashEscape('cd C:\\Windows && dir', cwd).kind).toBe('escape')
  })
})

describe('inspectBashEscape：ask（静态判不了 → 不静默放行）', () => {
  const cases: [string, string][] = [
    ['变量展开', 'cd $DIR && ls'],
    ['花括号变量', 'cd ${DIR} && ls'],
    ['命令替换', 'cd $(pwd)/sub'],
    ['反引号', 'cd `pwd`'],
    ['cd -（上一个目录）', 'cd - && ls'],
  ]
  for (const [name, command] of cases) {
    it(`${name}：${command}`, () => {
      expect(inspectBashEscape(command, cwd).kind).toBe('ambiguous')
    })
  }

  it('说明文字如实带出目标（命令替换的括号不被吞掉）', () => {
    const verdict = inspectBashEscape('cd $(pwd)', cwd)
    expect(verdict.kind === 'ambiguous' && verdict.detail).toContain('$(pwd)')
  })
})

/**
 * Git Bash（MSYS）盘符路径归一（真实数据驱动：130 条真实 bash 里 6 条被拒，其中 **4 条**
 * 是 cwd 自己的 MSYS 写法 `/d/DesktopProjects/...` —— 执行时由 bash 解释为 `D:\...`，
 * 而 Node 的 win32 语义读成 `<当前盘>:\d\...` → 被判成 cwd 外）。
 */
describe('normalizeBashPath / MSYS 盘符形态', () => {
  it.skipIf(process.platform !== 'win32')('win32：/d/x → D:/x；裸 /d → D:\\；特殊路径不翻译', () => {
    expect(normalizeBashPath('/d/x')).toBe('D:/x')
    expect(normalizeBashPath('/d')).toBe('D:\\')
    expect(normalizeBashPath('/tmp')).toBe('/tmp') // 无单字母段 → 不翻译
    expect(normalizeBashPath('/usr/local/bin')).toBe('/usr/local/bin')
    expect(normalizeBashPath('sub/dir')).toBe('sub/dir')
  })

  it.skipIf(process.platform === 'win32')('POSIX：/d/x 是真实绝对路径，**不翻译**', () => {
    expect(normalizeBashPath('/d/x')).toBe('/d/x')
  })

  it.skipIf(process.platform !== 'win32')('win32：cwd 的 MSYS 写法 → 判内（这就是那 4 次误拒）', () => {
    const drive = /^([a-zA-Z]):/.exec(cwd)?.[1] ?? ''
    const msys = `/${drive}${cwd.slice(2).replaceAll('\\', '/')}`
    expect(inspectBashEscape(`cd ${msys} && ls -la`, cwd).kind).toBe('ok')
  })

  it.skipIf(process.platform !== 'win32')('win32：/tmp 不翻译 → 仍判外（它是 Git Bash 的临时区，不在项目内）', () => {
    expect(inspectBashEscape('cd /tmp && ls', cwd).kind).toBe('escape')
  })

  it.skipIf(process.platform === 'win32')('POSIX：/d/... 判外（不因平台守卫而误放）', () => {
    expect(inspectBashEscape('cd /d/DesktopProjects/Nodejs && ls', cwd).kind).toBe('escape')
  })

  it('拒因写出解析后的路径（负反馈可行动，不是只丢一句「逃逸」）', () => {
    const verdict = inspectBashEscape('cd /tmp && ls', cwd)
    expect(verdict.kind === 'escape' && verdict.detail).toContain('解析为')
  })
})

/**
 * 残余（**不改，如实记档**）：字符串静态分析不可能穷尽 shell 语义，这几条判不出来 ——
 * 真边界是 OS 沙箱（darwin/linux）与 profile gate，不是本模块。写进用例是为了**锁住这个认知**：
 * 谁哪天以为「逃逸已完备」，改这几条期望值就会红，从而被迫先读 spec 里的残余声明。
 */
describe('inspectBashEscape：已知残余（判不出来，不是忘了）', () => {
  it('bash -c 里包一层', () => {
    expect(inspectBashEscape('bash -c "cd /tmp && ls"', cwd).kind).toBe('ok')
  })

  it('重定向写到 cwd 外', () => {
    expect(inspectBashEscape('echo x > /tmp/out.txt', cwd).kind).toBe('ok')
  })

  it('绝对路径**参数**读 cwd 外（cd 之外的位置）', () => {
    expect(inspectBashEscape('cat /etc/passwd', cwd).kind).toBe('ok')
    expect(inspectBashEscape('ls ../../../', cwd).kind).toBe('ok')
  })
})

/**
 * 符号链接前缀回退（2026-09-13，macOS CI 真跑暴露的真缺陷）。
 *
 * 事故形态：macOS 上 `process.cwd()` 给**物理路径**（`/private/var/...`），用户给逻辑路径
 * （`/var/...`）——同一个目录被字符串判定说成「在外面」，MCP 读临时文件被拒。
 * macOS 的 `/var`、`/tmp`、`/etc` 都指向 `/private/*`，是常见写法，故必须回退规范化判定。
 */
describe('isWithinDir 符号链接前缀（macOS /var → /private/var 类）', () => {
  const dirs: string[] = []
  afterEach(async () => {
    const { rm } = await import('node:fs/promises')
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  it('★ 逻辑路径（经符号链接）与物理路径指同一处时，判**在内**（不再误拒）', async () => {
    const { mkdtempSync, symlinkSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const real = mkdtempSync(join(tmpdir(), 'daluo-realpath-'))
    dirs.push(real)
    const link = `${real}-link`
    try {
      // Windows 上 dir 符号链接要开发者模式（EPERM），**junction 不要**且 realpath 同样能解析
      // ——用 junction 让本用例在 Windows 上也**真跑**（首版用 'dir' 导致本机空转：
      // 建链失败 → 提前 return → 记成 passed，变异验证时没红才发现，见 TODO）
      symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      // 建不了链就**说出来**，别静默 pass（这类「空转绿」是本仓明确反对的）
      console.warn(`[bash-escape] 跳过符号链接用例：建链失败 —— ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    dirs.push(link)
    // 物理路径（real）为 cwd、逻辑路径（link）下的文件 → 字符串判外，规范化后判内
    expect(isWithinDir(real, join(link, 'f.txt'))).toBe(true)
    // 反向同样成立
    expect(isWithinDir(link, join(real, 'f.txt'))).toBe(true)
  })

  it('★ 边界**内**的软链指向边界**外** → 判外（此前的字符串短路会放行 = 真逃逸，`P1-43`）', async () => {
    const { mkdtempSync, symlinkSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = mkdtempSync(join(tmpdir(), 'daluo-root-'))
    const outside = mkdtempSync(join(tmpdir(), 'daluo-outside-'))
    dirs.push(root, outside)
    writeFileSync(join(outside, 'secret.txt'), 'x')
    try {
      symlinkSync(outside, join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      console.warn(`[bash-escape] 跳过软链逃逸用例：建链失败 —— ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    // 字符串判内（`root/link/secret.txt` 确实以 root 开头），真身在 root 外 ⇒ 必须判外
    expect(isWithinDir(root, join(root, 'link', 'secret.txt'))).toBe(false)
    // 对照：同目录下正常路径仍判内（不误伤）
    expect(isWithinDir(root, join(root, 'x.txt'))).toBe(true)
  })

  it('★ 判定用 `path.relative` 而不是前缀比较（`/a/bc` 不在 `/a/b` 里 —— 经典前缀坑）', () => {
    // 前缀比较（`'/a/bc'.startsWith('/a/b')`）会把这个判成「在内」——那正是 G2-42 点名要避开的写法。
    // 这两条路径都不存在，所以走的是字符串那一级（canonicalize 取不到真身 ⇒ 回退字符串结论），
    // 判据正对着那一级。
    expect(isWithinDir('/a/b', '/a/bc')).toBe(false)
    expect(isWithinDir('/a/b', '/a/b')).toBe(true)
    expect(isWithinDir('/a/b', '/a/b/c')).toBe(true)
  })

  it('真的在外面 → 仍判外（回退不放宽逃逸）', () => {
    expect(isWithinDir(cwd, resolve('/home/user/other/file.txt'))).toBe(false)
  })
})

/**
 * R16（spec/skills-portability.md）：技能目录是**额外的只读可及根**——
 * 技能自带的脚本要能当程序跑（`/repo/skills/x/fetch.sh`），而它显然不在工作目录里。
 */
describe('inspectBashEscape：额外只读可及根（R16）', () => {
  const 技能根 = '/repo/skills'
  const 脚本 = '/repo/skills/wave/fetch.sh'

  it('★ 不给白名单：技能目录外的脚本照旧判逃逸（= 改动前的行为）', () => {
    expect(inspectBashEscape(`${脚本} --date 2026-09-19`, cwd).kind).toBe('escape')
    expect(inspectBashEscape(`cd ${技能根} && ls`, cwd).kind).toBe('escape')
  })

  it('★ 给了白名单：脚本当程序跑、cd 进去都认（含带参数）', () => {
    expect(inspectBashEscape(`${脚本} --date 2026-09-19`, cwd, [技能根]).kind).toBe('ok')
    expect(inspectBashEscape(`cd ${技能根} && ls`, cwd, [技能根]).kind).toBe('ok')
    expect(inspectBashEscape(`bash ${脚本}`, cwd, [技能根]).kind).toBe('ok')
  })

  it('★ 白名单**只**覆盖它自己：别处照旧逃逸（不是"开了白名单就哪都能去"）', () => {
    expect(inspectBashEscape('cd /etc && ls', cwd, [技能根]).kind).toBe('escape')
    expect(inspectBashEscape('/tmp/evil.sh', cwd, [技能根]).kind).toBe('escape')
    // 前缀相近但不是它（`/repo/skills-x`）
    expect(inspectBashEscape('cd /repo/skills-x && ls', cwd, [技能根]).kind).toBe('escape')
  })
})

/**
 * 段内分词的 POSIX 转义语义（issue #73）：`tokenizeCommand`（bash-rules）会解反斜杠，
 * `tokenizeSegment` 此前不会 ⇒ `r\m` 在规则匹配侧是 `rm`、在扫描侧是 `r\m`，同一个仓两种口径。
 * 这里把段内分词的语义钉成 POSIX：引号外 `\x` → `x`；双引号里只对 `$` `` ` `` `"` `\` 与换行生效。
 */
describe('tokenizeSegment：POSIX 反斜杠/引号语义（issue #73）', () => {
  it('★ 引号外反斜杠转义下一个字符（程序名/参数写法）', () => {
    expect(tokenizeSegment('r\\m -rf ./x')).toEqual(['rm', '-rf', './x'])
    expect(tokenizeSegment('\\rm -rf ./x')).toEqual(['rm', '-rf', './x'])
    expect(tokenizeSegment('a\\ b')).toEqual(['a b'])
    expect(tokenizeSegment('a\\tb')).toEqual(['atb'])
  })

  it('★ 双引号里只对 `$`/反引号/`"`/`\\` 与换行转义，其余反斜杠原样保留', () => {
    expect(tokenizeSegment('echo "a\\zb"')).toEqual(['echo', 'a\\zb'])
    expect(tokenizeSegment('echo "a\\"b"')).toEqual(['echo', 'a"b'])
    expect(tokenizeSegment('echo "a\\\\b"')).toEqual(['echo', 'a\\b'])
    expect(tokenizeSegment('echo "a\\$b"')).toEqual(['echo', 'a$b'])
  })

  it('单引号里一切都是字面量（不转义）', () => {
    expect(tokenizeSegment("echo 'r\\m'")).toEqual(['echo', 'r\\m'])
  })

  it('空白分隔与引号组词的既有语义不变', () => {
    expect(tokenizeSegment('cat "a b" c')).toEqual(['cat', 'a b', 'c'])
    expect(tokenizeSegment('echo "" x')).toEqual(['echo', '', 'x'])
  })
})

/** 自审（2026-11-19）补：续行与 ANSI-C/本地化引用——`bash -c $'rm -rf /'` 与 `r\<换行>m` 同属分词语义。 */
describe('tokenizeSegment：续行 / ANSI-C 引用（自审补）', () => {
  it('★ 引号外与双引号里的续行都整体消失（反斜杠 + 换行都不进 token）', () => {
    expect(tokenizeSegment('echo a\\\nb')).toEqual(['echo', 'ab'])
    expect(tokenizeSegment('r\\\nm -rf /')).toEqual(['rm', '-rf', '/'])
    expect(tokenizeSegment('echo "a\\\nb"')).toEqual(['echo', 'ab'])
  })

  it('★ ANSI-C 引用 `$\'…\'`：按 C 转义解码成普通 token（`bash -c $\'rm -rf /\'` 的取值）', () => {
    expect(tokenizeSegment("bash -c $'rm -rf /'")).toEqual(['bash', '-c', 'rm -rf /'])
    expect(tokenizeSegment("echo $'a b'")).toEqual(['echo', 'a b'])
    expect(tokenizeSegment("echo $'a\\'b'")).toEqual(['echo', "a'b"])
  })

  it('本地化引用 `$"…"` 与双引号同语义', () => {
    expect(tokenizeSegment('echo $"a b"')).toEqual(['echo', 'a b'])
  })
})
