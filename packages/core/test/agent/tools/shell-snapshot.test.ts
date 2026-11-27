import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  ensureShellSnapshot, filterInteractiveAliases, readSnapshot, shellSnapshotDisabled, snapshotDirOf,
  snapshotFileOf, snapshotPrelude, snapshotShellArgs, SNAPSHOT_SCRIPT, SNAPSHOT_VERSION_MARK,
  重置快照失败记忆,
} from '../../../src/agent/tools/shell-snapshot.ts'
import { bashTool } from '../../../src/agent/tools/index.ts'

/**
 * **会话级 shell 快照**（`S-01`）。要点：rc 的 alias/函数/选项只 dump **一次**，之后每条命令 source 它；
 * 失败**不阻断命令**但**一次性出声**；快照里**不含 `export -p`**（不把密钥落成明文）。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-snap-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
  重置快照失败记忆()
})

describe('快照脚本与 prelude（纯逻辑）', () => {
  it('★ 脚本只 dump **别名与函数**：不 dump 环境变量，也**不 dump 任何 shell 选项**', () => {
    expect(SNAPSHOT_SCRIPT).toContain('alias -p')
    expect(SNAPSHOT_SCRIPT).toContain('declare -f')
    // 环境变量：会把用户密钥落成明文文件
    expect(SNAPSHOT_SCRIPT).not.toMatch(/export -p/)
    /**
     * **选项一律不 dump**（第一轮独立审查 P1-1）：`set +o` / `shopt -p` 会把 rc 的 `set -e` / `set -u` /
     * `noclobber` / `noglob` / `failglob` / `dotglob` 等**改语义**的东西注进每一条命令——模型的
     * `a; b; c` 会变成「a 失败就停」；`rm -i` 这类交互别名还会把命令卡到超时。别名和函数是「用户习惯」，
     * 选项是「会话机制」，只复制前者。
     */
    expect(SNAPSHOT_SCRIPT, '不许 dump shell 选项').not.toContain('shopt -p')
    expect(SNAPSHOT_SCRIPT, '不许 dump shell 选项').not.toContain('set +o')
    expect(SNAPSHOT_SCRIPT, '生成脚本必须写出**当前版本标记**（否则新逻辑会把每份线上快照判成旧版）').toContain(SNAPSHOT_VERSION_MARK)
  })

  it('★ prelude 静默且不改变失败语义（`|| :`，不是 `&&`）', () => {
    const p = snapshotPrelude('/tmp/x y/snap.sh')
    expect(p).toContain("'/tmp/x y/snap.sh'")
    expect(p, '路径要单引号包住（空格不拆词）').toContain("'/tmp/x y/snap.sh'")
    expect(p).toContain('|| :')
    // 不许把「命令」用 && 串在快照后面（那会把用户的命令吞掉）；只允许 `[ -r ]` 那处条件
    expect(p, '不许用 && 把命令串在快照后面').not.toContain('&&')
    expect(p, 'source 前要校验版本标记（内建 read，不 fork）').toContain('IFS= read -r')
    expect(p).toContain('case "$daluo_snap_head" in')
    expect(p, '非交互 shell 默认不展开别名 ⇒ 要打开它').toContain('shopt -s expand_aliases')
    // **顺序是防御性的**：放在 source **之后**——万一快照里残留 `shopt -u expand_aliases`（手改/老格式），
    // 先开也会被它抵消。
    expect(p.indexOf('daluo-shell-snapshot-v1*'), 'source 要在 shopt -s 之前').toBeLessThan(p.indexOf('shopt -s expand_aliases'))
  })

  it('★ 路径里的单引号被正确转义（否则 shell 语法直接坏掉）', () => {
    const p = snapshotPrelude("/tmp/it's/snap.sh")
    expect(p).toContain(`'/tmp/it'\\''s/snap.sh'`)
  })

  it('★ `DALUO_SHELL_SNAPSHOT=off` 关掉（大小写不敏感）', () => {
    expect(shellSnapshotDisabled({ DALUO_SHELL_SNAPSHOT: 'off' })).toBe(true)
    expect(shellSnapshotDisabled({ DALUO_SHELL_SNAPSHOT: 'OFF' })).toBe(true)
    expect(shellSnapshotDisabled({ DALUO_SHELL_SNAPSHOT: 'on' })).toBe(false)
    expect(shellSnapshotDisabled({})).toBe(false)
  })
})

describe('ensureShellSnapshot', () => {
  it('★ 真跑一次 rc、落盘；第二次**不再跑**（每会话一次）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    let 次数 = 0
    const run = async (): Promise<{ stdout: string }> => {
      次数 += 1
      return { stdout: `${SNAPSHOT_VERSION_MARK}\nalias ll='ls -l'\nll () { ls -l; }\n` }
    }
    const 一 = await ensureShellSnapshot({ cwd, home, run })
    expect(一.generated).toBe(true)
    expect(一.path).toBe(snapshotFileOf(cwd, home))
    expect(readSnapshot(一.path!)).toContain("alias ll='ls -l'")
    const 二 = await ensureShellSnapshot({ cwd, home, run })
    expect(二.generated, '命中已有文件 ⇒ 不重跑 rc').toBe(false)
    expect(次数).toBe(1)
  })

  it('★ rc 失败 ⇒ `skipped` + 原因（不抛），且**记住**失败不再重试', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    let 次数 = 0
    const run = async (): Promise<{ stdout: string }> => {
      次数 += 1
      throw new Error('rc 里有语法错误')
    }
    const 一 = await ensureShellSnapshot({ cwd, home, run })
    expect(一.path).toBeUndefined()
    expect(一.skipped).toContain('rc 里有语法错误')
    await ensureShellSnapshot({ cwd, home, run })
    expect(次数, '失败也要记住，别每条命令都白等一次超时').toBe(1)
  })

  it('★ 已存在的快照**没有当前版本标记** ⇒ 不 source 它，重新生成（坏快照能把整条命令带死）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await mkdir(snapshotDirOf(home), { recursive: true })
    // 旧版/坏快照：`set -o` 的表格行 source 时会终止非交互 shell（实测）
    await writeFile(snapshotFileOf(cwd, home), 'allexport\t off\nhistory  off\n', 'utf8')
    let 次数 = 0
    const 结果 = await ensureShellSnapshot({ cwd, home, run: async () => { 次数 += 1; return { stdout: `${SNAPSHOT_VERSION_MARK}\nalias a='b'\n` } } })
    expect(次数, '没有版本标记 ⇒ 必须重生成').toBe(1)
    expect(结果.generated).toBe(true)
    expect(readSnapshot(snapshotFileOf(cwd, home))).toContain(SNAPSHOT_VERSION_MARK)
  })

  it('★ 带标记的快照直接复用（不重跑 rc）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await mkdir(snapshotDirOf(home), { recursive: true })
    await writeFile(snapshotFileOf(cwd, home), `${SNAPSHOT_VERSION_MARK}\nalias a='b'\n`, 'utf8')
    let 次数 = 0
    const r = await ensureShellSnapshot({ cwd, home, run: async () => { 次数 += 1; return { stdout: 'x' } } })
    expect(次数).toBe(0)
    expect(r.generated).toBe(false)
    expect(r.path).toBe(snapshotFileOf(cwd, home))
  })

  it('★ rc 什么都没给（只有空行/注释）⇒ 如实说「没内容」，不写空快照', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 结果 = await ensureShellSnapshot({ cwd, home, run: async () => ({ stdout: '\n# 只有注释\n' }) })
    expect(结果.path).toBeUndefined()
    expect(结果.skipped).toContain('没有产生任何可复用')
    expect(readSnapshot(snapshotFileOf(cwd, home))).toBeNull()
  })

  it('★ 关掉时直接不生成', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    let 次数 = 0
    const 结果 = await ensureShellSnapshot({ cwd, home, enabled: false, run: async () => { 次数 += 1; return { stdout: 'x' } } })
    expect(结果.path).toBeUndefined()
    expect(结果.skipped).toContain('off')
    expect(次数).toBe(0)
  })
})

describe('真跑 bash：别名与函数在**下一条命令**里仍然可用', () => {
  it('★ 快照里的 alias 与函数在同一条命令里真的能用（含 `expand_aliases` 接线）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // 快照文件直接铺好（等价于会话开始时已生成）——避开「真跑用户 rc」这种不可控外部依赖
    // **HOME 也要指过去**：bashTool 按进程 env 找快照，两处必须看到同一个目录
    const 原HOME = process.env.HOME
    const 原UP = process.env.USERPROFILE
    process.env.HOME = home
    process.env.USERPROFILE = home
    await mkdir(snapshotDirOf(home), { recursive: true })
    await writeFile(
      snapshotFileOf(cwd, home),
      `${SNAPSHOT_VERSION_MARK}\nalias 打招呼='echo 你好-来自快照'\n打个招呼 () { echo 函数也来自快照; }\n`,
      'utf8',
    )
    let 一: Awaited<ReturnType<typeof bashTool.run>>
    try {
      一 = await bashTool.run({ command: '打招呼 && 打个招呼', cwd })
    } finally {
      if (原HOME === undefined) delete process.env.HOME
      else process.env.HOME = 原HOME
      if (原UP === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = 原UP
    }
    expect(一.kind, 一.kind === 'error' ? 一.message : '').toBe('success')
    const 输出 = 一.kind === 'success' ? (一.output as string) : ''
    expect(输出).toContain('你好-来自快照')
    expect(输出).toContain('函数也来自快照')
  }, 30_000)

  it('★ 没有快照时命令照常执行（降级不阻断）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = await bashTool.run({ command: 'echo 照常跑', cwd })
    expect(r.kind).toBe('success')
    expect(r.kind === 'success' ? (r.output as string) : '').toContain('照常跑')
  }, 30_000)

  it('★ 快照坏了也不影响命令的退出码（`|| :` 兜住）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await mkdir(snapshotDirOf(home), { recursive: true })
    await writeFile(snapshotFileOf(cwd, home), `${SNAPSHOT_VERSION_MARK}\nthis is not valid shell (((\n`, 'utf8')
    const r = await bashTool.run({ command: 'echo ok && exit 3', cwd })
    // 命令自己的退出码要如实反映（3），而不是被坏快照带成 1 或 127
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('exit code: 3')
  }, 30_000)
})

/**
 * **端到端：真生成器产物 → prelude → 真命令**（第一轮审查的 P0-1：此前全部用例都手写快照，
 * 于是「生成器 dump 出 `shopt -u expand_aliases` 抵消 prelude」这种致命 bug 全绿）。
 */
describe('端到端：用**真生成脚本**产出的快照，别名在真命令里生效', () => {
  it('★ 跑 SNAPSHOT_SCRIPT 生成 → bashTool 执行 ⇒ rc 里的 alias 与函数都可用', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // 一个真的 rc：定义别名与函数
    await writeFile(join(home, '.bashrc'), "alias 来自rc='echo 别名-来自rc'\n来自rc的函数 () { echo 函数-来自rc; }\n", 'utf8')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const 原HOME = process.env.HOME
    const 原UP = process.env.USERPROFILE
    process.env.HOME = home
    process.env.USERPROFILE = home
    try {
      // **真跑生成脚本**（不是手写快照）
      const { stdout } = await promisify(execFile)('/bin/bash', ['-c', SNAPSHOT_SCRIPT], { env: { ...process.env, HOME: home } })
      await mkdir(snapshotDirOf(home), { recursive: true })
      await writeFile(snapshotFileOf(cwd, home), stdout, 'utf8')
      expect(stdout, '真产物要带版本标记').toContain(SNAPSHOT_VERSION_MARK)
      const r = await bashTool.run({ command: '来自rc && 来自rc的函数', cwd })
      expect(r.kind, r.kind === 'error' ? r.message : '').toBe('success')
      const 输出 = r.kind === 'success' ? (r.output as string) : ''
      expect(输出, 'rc 的 alias 必须真生效（P0-1）').toContain('别名-来自rc')
      expect(输出, 'rc 的函数必须真生效').toContain('函数-来自rc')
    } finally {
      if (原HOME === undefined) delete process.env.HOME
      else process.env.HOME = 原HOME
      if (原UP === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = 原UP
    }
  }, 30_000)
})

/** **第二轮审查**补的判据：交互性别名过滤 / rc 改了要重建 / 原子写 / prelude 校验标记。 */
describe('过滤交互式破坏性别名（`rm -i` 在 agent 手里是静默失败）', () => {
  it('★ `rm -i` / `cp -i` / `mv -i` / `ln -i` 的别名被丢掉，别的别名留着', () => {
    const { text, dropped } = filterInteractiveAliases([
      "alias rm='rm -i'",
      "alias cp='cp -i'",
      "alias mv='mv -i'",
      "alias ln='ln -i'",
      "alias ll='ls -l'",
      "alias 删='rm -rf'",
    ].join('\n'))
    expect(dropped).toBe(4)
    expect(text).toContain("alias ll='ls -l'")
    expect(text).toContain("alias 删='rm -rf'")
    expect(text).not.toContain("alias rm='rm -i'")
  })

  it('★ 只滤 `alias` 行里的 `-i`；函数体里的 `rm -i` 不动（那是用户自己写的逻辑）', () => {
    const { text, dropped } = filterInteractiveAliases("招呼 () { rm -i x; }\n")
    expect(dropped).toBe(0)
    expect(text).toContain('rm -i')
  })
})

describe('快照文件权限（函数体里可能有用户写的密钥字面量）', () => {
  it('★ 落盘权限是 0600', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const { statSync } = await import('node:fs')
    const r = await ensureShellSnapshot({ cwd, home, run: async () => ({ stdout: `${SNAPSHOT_VERSION_MARK}\nalias a='b'\n` }) })
    expect(r.path).toBeDefined()
    expect(statSync(r.path!).mode & 0o777, '别人不该读得到').toBe(0o600)
  })
})

describe('rc 变了就重建（否则改了 .bashrc 永远不生效）', () => {
  it('★ rc 比快照新 ⇒ 重新生成', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await mkdir(snapshotDirOf(home), { recursive: true })
    // 先写一份「旧」快照（mtime = 现在），再把 rc 写成**更晚**
    await writeFile(snapshotFileOf(cwd, home), `${SNAPSHOT_VERSION_MARK}\nalias 老='x'\n`, 'utf8')
    await new Promise((r) => setTimeout(r, 20))
    await writeFile(join(home, '.bashrc'), 'alias 新别名="echo hi"\n', 'utf8')
    let 次数 = 0
    const run = async (): Promise<{ stdout: string }> => { 次数 += 1; return { stdout: `${SNAPSHOT_VERSION_MARK}\nalias 新别名='echo hi'\n` } }
    const r = await ensureShellSnapshot({ cwd, home, run })
    expect(次数, 'rc 比快照新 ⇒ 必须重建').toBe(1)
    expect(r.generated).toBe(true)
  })

  it('★ rc 比快照旧 ⇒ 复用（不重跑 rc）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await writeFile(join(home, '.bashrc'), 'alias x="y"\n', 'utf8')
    await new Promise((r) => setTimeout(r, 20))
    await mkdir(snapshotDirOf(home), { recursive: true })
    await writeFile(snapshotFileOf(cwd, home), `${SNAPSHOT_VERSION_MARK}\nalias 老='x'\n`, 'utf8')
    let 次数 = 0
    const r = await ensureShellSnapshot({ cwd, home, run: async () => { 次数 += 1; return { stdout: 'x' } } })
    expect(次数).toBe(0)
    expect(r.generated).toBe(false)
  })
})

/** **第三轮审查**补的判据：两条独立命令 / 交互守卫 rc / 过滤 `-iv`·`--interactive`。 */
describe('真跑：**两条独立**的 bash 命令都看到快照（不是只有第一条）', () => {
  it('★ 连续两次 bashTool.run：两次都能用 rc 里的别名', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 原HOME = process.env.HOME
    const 原UP = process.env.USERPROFILE
    process.env.HOME = home
    process.env.USERPROFILE = home
    try {
      await mkdir(snapshotDirOf(home), { recursive: true })
      await writeFile(snapshotFileOf(cwd, home), `${SNAPSHOT_VERSION_MARK}\nalias 再来='echo 第二次也在'\n`, 'utf8')
      const 一 = await bashTool.run({ command: '再来', cwd })
      const 二 = await bashTool.run({ command: '再来', cwd })
      expect(一.kind === 'success' ? (一.output as string) : '').toContain('第二次也在')
      expect(二.kind === 'success' ? (二.output as string) : '').toContain('第二次也在')
    } finally {
      if (原HOME === undefined) delete process.env.HOME
      else process.env.HOME = 原HOME
      if (原UP === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = 原UP
    }
  }, 30_000)
})

describe('生成用交互 shell（Ubuntu 的 `.bashrc` 顶部交互守卫）', () => {
  it('★ 带 `return` 守卫的 rc 也能产出具名别名（真跑生成脚本，用 `-i`）', async () => {
    const home = await tempDir()
    // Ubuntu 默认 .bashrc 的头几行：非交互直接 return
    const rc = ["case $- in *i*) ;; *) return;; esac", "alias 守卫后='echo 进来了'", ''].join('\n')
    await writeFile(join(home, '.bashrc'), rc, 'utf8')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    // 用**生产用的那组参数**（不是测试自己拼的）——否则把生产改成 `-c` 也不会红
    expect(snapshotShellArgs(SNAPSHOT_SCRIPT), '生产生成必须带 -i').toContain('-i')
    const { stdout } = await promisify(execFile)('/bin/bash', snapshotShellArgs(SNAPSHOT_SCRIPT), { env: { ...process.env, HOME: home } })
    expect(stdout, '-i 让守卫放行').toContain('守卫后')
  }, 30_000)
})

describe('交互式别名过滤的覆盖面（第三轮审查）', () => {
  it('★ `-iv` / `-fi` / `--interactive` 也要滤掉（只认孤立 `-i` 会漏）', () => {
    const { dropped } = filterInteractiveAliases([
      "alias a='rm -iv'",
      "alias b='rm -fi'",
      "alias c='rm --interactive'",
      "alias d='ls -li'",
    ].join('\n'))
    expect(dropped, '前三条是交互式，`ls -li` 不是').toBe(3)
  })
})
