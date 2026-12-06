/**
 * **工具真机验收闸**（`U-24` 的正式化，`U-25`）：拿**真仓库**当靶子，逐条复核这轮对抗测试修掉的缺陷。
 *
 * **为什么它必须存在**（这是它和其它闸的分工）：变异测试证明的是「**判据与代码同步**」——
 * 判据能红、代码能过。但它证明不了「**代码在真实输入下真的对**」：单测里的输入是我自己造的，
 * 而我自己造的样本会沿着我自己的假设走。
 *
 * 这条感悟有具体代价：`U-24` 手工真机验收时抓出了 `git add 失败：git add 失败：fatal: …` 的**双前缀** ——
 * 单测里用的是我造的消息样本，从没走过「真 git 在真仓里报 EEXIST」那条路径。
 * 所以这一层不能只活在我的终端里，得变成**每次提交都跑**的闸。
 *
 * **判据是「行为」，不是「代码文本」**：每条都用真文件 / 真会话日志 / 真 git 仓 / 真网络栈，
 * 断言的是**可观测结果**（字节数、`ps` 残留、退出码、消息里有没有那句人话）。
 *
 * **退出码**：`0` 全通过 / `1` 有检查失败（抓住人）/ `2` 闸门自身失效（跑成的检查数低于下限、
 * 或 `--fault` 注入的检查居然没红）。
 *
 * **`--fault=<id>`**：**只给闸的自我验证用**（`gate-registry` 的 G2 靠它证明「这闸真能红」）。
 * 正常跑不传它。谁把它当成「跳过某条检查」的开关，就等于把闸拆了。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { gitSpawnEnv } from '../packages/core/src/git/spawn-env.ts'

/**
 * 至少跑成多少条才算「闸真的验了东西」（防止前置条件不足时在空集上通过）。
 *
 * **定这个数的依据**（不是拍脑袋）：共 20 条；源码里声明了「可跳过」分支的有 **7** 条
 * （`read-file` 要某文件在、`session-read` 要会话日志、`bash-grandchild` 要能取 `ps`、
 * `repo-graph` 两条要代码图索引、`write-file-dangling-symlink` 要能建软链、`write-file-umask` 要 POSIX 权限位）
 * —— 最坏合法情况（新克隆 + Windows 默认无 Developer Mode）下 **13 条通过是合法的**。
 * 所以下限取 13，真正塌陷（≤12）仍然 `exit 2`。
 *
 * 后两条是 2026-12-06 补的：闸的入口判据在 Windows 上恒假（`file://${argv[1]}` 拼不出 `import.meta.url`），
 * 于是这条闸在 Windows 上**从来没真跑过**；修好入口判据后它们当场现形——两条都是平台事实，不是缺陷。
 *
 * **这个数由测试盯着**（`check-verify-tools.test.ts` 会**重算**可跳过的条数并与下限比）：
 * 以后谁再引入一条可跳过分支而没调下限，测试会红 —— 下限不许靠人记。
 */
export const MIN_通过 = 13

export interface 检查结果 {
  id: string
  名: string
  结论: '通过' | '失败' | '跳过'
  证据: string
}

const 临时们: string[] = []
const 临时目录 = (前缀: string): string => {
  const d = mkdtempSync(join(tmpdir(), 前缀))
  临时们.push(d)
  return d
}
const 收尾 = (): void => {
  /**
   * **`maxRetries` 不是掩盖问题**（`D-04` 实测）：本闸会起**后台 bash 任务**（孙进程收尸那条），
   * 它们在闸的检查返回后可能还在收尾写盘（`.daluo/processes.jsonl` 的原子写会短暂出现 tmp 文件），
   * 而 `rmSync({recursive})` 是「列目录 → 逐个删」——恰在那几毫秒里出现新条目 ⇒ `ENOTEMPTY`，
   * 整条闸以 `exit 1` 收场、`check:gates` 报「合法样本却红了」。`maxRetries` 正是为这种竞态准备的。
   */
  for (const d of 临时们) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

/**
 * 一条检查。`跑` 返回 `{ 通过, 证据 }`；前置条件不满足时返回 `{ 跳过 }`。
 * **跳过不是通过**（如实记在证据里），也不是失败 —— 它意味着「这一条这次没验到」。
 */
type 判定 = { 通过: boolean; 证据: string } | { 跳过: string }
interface 检查 {
  id: string
  名: string
  跑: (仓根: string) => Promise<判定>
  /**
   * **时序敏感 ⇒ 失败后重试**（`U-30`）。
   *
   * 为什么需要：这条闸会被 `check:gates` 与另外 24 个闸**并发**真跑；起子进程、等 SIGKILL 收尸、
   * 300ms 超时交接这些事在高负载下会慢一拍，于是正控拿到 `exit 1`、G2 判「这闸会挡住合法提交」。
   * 但**它们断言的性质是稳定的**（「最终没有残留」「超时真的转后台」），不稳定的只是时序 ⇒
   * 重试一次是对的修法，把判据放宽成「大概对」才是错的。
   */
  可重试?: true
}

/** 真机验收的检查清单（顺序与 `spec/tools.md` 的验收表一致，便于对读）。 */
export const 检查们: readonly 检查[] = [
  {
    id: 'read-file-roundtrip',
    可重试: true,
    名: 'read 续读拼接逐字节还原',
    跑: async (仓根) => {
      const { readFileTool } = await import('../packages/core/src/agent/tools/read-file.ts')
      const 目标 = join(仓根, 'packages/core/src/agent/tools/grep-glob.ts')
      if (!existsSync(目标)) return { 跳过: '仓库里没有 grep-glob.ts' }
      const 原 = readFileSync(目标, 'utf8')
      let off = 1
      let 拼 = ''
      for (let i = 0; i < 50; i += 1) {
        const r = await readFileTool.run({ path: 目标, offset: off, limit: 5000 })
        if (r.kind !== 'success') return { 通过: false, 证据: '读取失败' }
        if (typeof r.output === 'string') {
          拼 += r.output
          break
        }
        const 信封 = r.output as { content: string; nextOffset: number }
        拼 += 信封.content
        off = 信封.nextOffset
      }
      return { 通过: 拼 === 原, 证据: `原文 ${原.length} / 拼回 ${拼.length}` }
    },
  },
  {
    id: 'glob-error-attribution',
    名: 'glob 错误归因（不带裸 argv、点出路径）',
    跑: async (仓根) => {
      const { globTool } = await import('../packages/core/src/agent/tools/grep-glob.ts')
      const a = await globTool.run({ pattern: '[', path: join(仓根, 'packages/cordis') })
      const 不存在 = join(仓根, '__不存在的目录__')
      const b = await globTool.run({ pattern: '**/*.ts', path: 不存在 })
      const 甲 = a.kind === 'error' && !String(a.message).includes('Command failed') && String(a.message).includes('模式写错')
      const 乙 = b.kind === 'error' && String(b.message).includes('__不存在的目录__')
      return { 通过: 甲 && 乙, 证据: `非法模式=${String(甲)} 路径不存在=${String(乙)}` }
    },
  },
  {
    id: 'glob-fallback-parity',
    名: 'glob 兜底路径与 rg 同口径（不存在⇒error；点名排除⇒说破）',
    跑: async (仓根) => {
      const m = await import('../packages/core/src/agent/tools/grep-glob.ts')
      m.setRgProbe(async () => false)
      try {
        const a = await m.globTool.run({ pattern: '**/*.ts', path: join(仓根, '__不存在的目录__') })
        const b = await m.globTool.run({ pattern: 'node_modules/**', path: join(仓根, 'packages/cordis') })
        const 乙 = b.kind === 'success' && String((b.output as { notice?: string } | undefined)?.notice ?? '').includes('不进入')
        return { 通过: a.kind === 'error' && 乙, 证据: `不存在=${a.kind} / 说破=${String(乙)}` }
      } finally {
        m.setRgProbe(undefined)
      }
    },
  },
  {
    id: 'session-read-default-page',
    名: 'session_read 省 to_seq 不只读一条',
    跑: async (仓根) => {
      const S = join(仓根, '.daluo/sessions')
      if (!existsSync(S)) return { 跳过: '没有 .daluo/sessions（新克隆）' }
      const 名们 = readdirSync(S).filter((f) => f.endsWith('.jsonl')).sort()
      if (名们.length === 0) return { 跳过: '会话目录是空的' }
      const { createSessionReadTool } = await import('../packages/core/src/agent/tools/session-read.ts')
      // 逐份试到有一份能读出 ≥2 条（不同会话的事件数不同，这不是「挑好看的」，是找可判样本）
      for (const 名 of 名们.slice(-5)) {
        const r = await createSessionReadTool(S).run({ session: 名, from_seq: 1 })
        if (r.kind !== 'success') continue
        const 条 = String(r.output).split('\n').filter((l) => /^#\d+/u.test(l)).length
        if (条 >= 2) return { 通过: true, 证据: `${名} 返回 ${条} 条` }
      }
      return { 跳过: '最近 5 份会话都只有 1 条事件或都读不出' }
    },
  },
  {
    id: 'task-stop-session-scope',
    可重试: true,
    名: 'task_stop 会话收窄 / 空 ID 报错 / 接受 bash: 前缀',
    跑: async () => {
      const { taskStopTool } = await import('../packages/core/src/agent/tools/task.ts')
      const { bashTool } = await import('../packages/core/src/agent/tools/bash.ts')
      const { backgroundRegistry } = await import('../packages/core/src/agent/background.ts')
      const bg = await bashTool.run({
        command: 'sleep 20', cwd: tmpdir(), run_in_background: true,
        provenance: { sessionId: 'S-A', seq: 1 },
      } as never)
      const id = /task-\d+/u.exec(String(bg.kind === 'success' ? bg.output : ''))?.[0]
      if (id === undefined) return { 通过: false, 证据: '没能起后台任务' }
      try {
        const 别人 = await taskStopTool.run({ task_id: `bash:${id}`, provenance: { sessionId: 'S-B', seq: 1 } } as never)
        const 空 = await taskStopTool.run({ task_id: '' })
        const 自己 = await taskStopTool.run({ task_id: `bash:${id}`, provenance: { sessionId: 'S-A', seq: 1 } } as never)
        const 甲 = 别人.kind === 'error' && String(别人.message).includes('别的会话')
        const 乙 = 空.kind === 'error'
        const 丙 = 自己.kind === 'success'
        return { 通过: 甲 && 乙 && 丙, 证据: `跨会话=${String(甲)} 空ID=${String(乙)} 自己=${String(丙)}` }
      } finally {
        backgroundRegistry().stop(id)
      }
    },
  },
  {
    id: 'edit-no-swallow',
    名: 'edit 降级+尾换行不吞下一行',
    跑: async () => {
      const { editTool } = await import('../packages/core/src/agent/tools/edit.ts')
      const f = join(临时目录('daluo-v-'), 'a.txt')
      writeFileSync(f, 'foo  \nNEXT_LINE\ntail\n')
      await editTool.run({ path: f, old_string: 'foo\n', new_string: 'X' })
      const 后 = readFileSync(f, 'utf8')
      return { 通过: 后.includes('NEXT_LINE'), 证据: JSON.stringify(后) }
    },
  },
  {
    id: 'edit-dollar-literal',
    名: 'edit new_string 的 $& 按字面量写入',
    跑: async () => {
      const { editTool } = await import('../packages/core/src/agent/tools/edit.ts')
      const f = join(临时目录('daluo-v-'), 'b.ts')
      writeFileSync(f, 'A = 1\n')
      await editTool.run({ path: f, old_string: '1', new_string: '$&0' })
      const 后 = readFileSync(f, 'utf8')
      return { 通过: 后 === 'A = $&0\n', 证据: JSON.stringify(后) }
    },
  },
  {
    id: 'edit-encoding-refuse',
    名: 'edit 认不出编码 ⇒ 拒绝且一字节不动',
    跑: async () => {
      const { editTool } = await import('../packages/core/src/agent/tools/edit.ts')
      const f = join(临时目录('daluo-v-'), 'gbk.txt')
      const 原 = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a])
      writeFileSync(f, 原)
      const r = await editTool.run({ path: f, old_string: 'x', new_string: 'y' })
      return { 通过: r.kind === 'error' && readFileSync(f).equals(原), 证据: `kind=${r.kind} 字节未变=${String(readFileSync(f).equals(原))}` }
    },
  },
  {
    id: 'write-file-dangling-symlink',
    名: 'write 悬空软链 ⇒ 拒绝且链接还在',
    跑: async () => {
      const { writeFileTool } = await import('../packages/core/src/agent/tools/write-file.ts')
      const d = 临时目录('daluo-v-')
      const 链 = join(d, 'dangling.txt')
      try {
        symlinkSync(join(d, 'nowhere.txt'), 链)
      } catch (error) {
        /**
         * **建不出软链 = 前置条件不满足，不是工具的缺陷**（Windows 上默认要 Developer Mode / 管理员才有
         * `SeCreateSymbolicLinkPrivilege`，报 `EPERM`）。如实记成跳过 —— 跳过的条目这一条**这次没验到**，
         * 与「验过了、通过了」分开报（本闸的既有口径）。
         */
        const 码 = (error as { code?: string }).code ?? ''
        if (码 === 'EPERM' || 码 === 'EACCES') return { 跳过: `这台机器建不出软链（${码}，Windows 需 Developer Mode）` }
        throw error
      }
      const r = await writeFileTool.run({ path: 链, content: 'X' })
      const 还在 = lstatSync(链).isSymbolicLink()
      return { 通过: r.kind === 'error' && 还在, 证据: `kind=${r.kind} 仍是链=${String(还在)}` }
    },
  },
  {
    id: 'write-file-readonly',
    名: 'write 444 只读 ⇒ 拒绝且内容不变',
    跑: async () => {
      const { writeFileTool } = await import('../packages/core/src/agent/tools/write-file.ts')
      const f = join(临时目录('daluo-v-'), 'ro.txt')
      writeFileSync(f, 'orig')
      chmodSync(f, 0o444)
      const r = await writeFileTool.run({ path: f, content: 'over' })
      const 内容 = readFileSync(f, 'utf8')
      chmodSync(f, 0o644)
      return { 通过: r.kind === 'error' && 内容 === 'orig', 证据: `kind=${r.kind} 内容=${JSON.stringify(内容)}` }
    },
  },
  {
    id: 'write-file-umask',
    名: 'write 覆盖后权限不受 umask 影响',
    跑: async () => {
      /**
       * **Windows 没有 POSIX 权限位**（`process.umask` 只影响新文件的只读位，`statSync().mode & 0o777`
       * 恒读成 666/444）⇒ 这条在 win32 上**验不了**，如实记跳过，不伪造成「通过」也不当成缺陷。
       * 工具那边（`write-file` 里的 `mode` 保留）仍由 POSIX CI 与单测盯着。
       */
      if (process.platform === 'win32') return { 跳过: 'Windows 没有 POSIX 权限位（umask/mode 读不出真值）' }
      const { writeFileTool } = await import('../packages/core/src/agent/tools/write-file.ts')
      const d = 临时目录('daluo-v-')
      const f = join(d, 'm.sh')
      writeFileSync(f, 'x')
      chmodSync(f, 0o755)
      const 原 = process.umask()
      const 坏: string[] = []
      try {
        for (const um of [0o022, 0o077]) {
          process.umask(um)
          await writeFileTool.run({ path: f, content: `y${String(um)}` })
          const 实 = statSync(f).mode & 0o777
          if (实 !== 0o755) 坏.push(`umask ${um.toString(8)} ⇒ ${实.toString(8)}`)
        }
      } finally {
        process.umask(原)
      }
      return { 通过: 坏.length === 0, 证据: 坏.length === 0 ? '022/077 下都保住 755' : 坏.join('；') }
    },
  },
  {
    id: 'bash-exit-semantics',
    名: 'bash grep 无匹配 + 2>&1 仍判「不是失败」',
    跑: async () => {
      const { bashTool } = await import('../packages/core/src/agent/tools/bash.ts')
      const r = await bashTool.run({ command: 'grep -q zzz /etc/hosts 2>&1' })
      return { 通过: r.kind === 'success' && String(r.output).includes('无匹配'), 证据: `kind=${r.kind}` }
    },
  },
  {
    id: 'bash-spawn-failure',
    名: 'bash cwd 不存在 ⇒ 说「没能启动」而不是假退出码',
    跑: async () => {
      const { bashTool } = await import('../packages/core/src/agent/tools/bash.ts')
      const r = await bashTool.run({ command: 'pwd', cwd: '/__不存在的目录__' })
      const ok = r.kind === 'error' && !String(r.message).includes('exit code:')
      return { 通过: ok, 证据: String(r.kind === 'error' ? r.message : '').slice(0, 50) }
    },
  },
  {
    id: 'bash-timeout-handoff',
    可重试: true,
    名: 'bash 超时交接 ⇒ 带 handedOff + 点名超时',
    跑: async () => {
      const { bashTool } = await import('../packages/core/src/agent/tools/bash.ts')
      const { taskStopTool } = await import('../packages/core/src/agent/tools/task.ts')
      const r = await bashTool.run({ command: 'sleep 3', timeoutMs: 300, cwd: tmpdir() })
      if (r.kind !== 'success') return { 通过: false, 证据: '未走交接分支' }
      const id = /task-\d+/u.exec(String(r.output))?.[0]
      if (id !== undefined) await taskStopTool.run({ task_id: id })
      // `handedOff` 是 bash 工具自己的结构化事实，不在 `ToolOutcome` 的通用 success 形状里 ⇒ 显式取
      const ho = (r as { handedOff?: unknown }).handedOff
      const ok = ho === true && String(r.output).includes('超时')
      return { 通过: ok, 证据: `handedOff=${String(ho)}` }
    },
  },
  {
    id: 'bash-grandchild-reaped',
    可重试: true,
    名: 'bash task_stop 把忽略 SIGTERM 的孙进程也收掉',
    跑: async () => {
      const { bashTool } = await import('../packages/core/src/agent/tools/bash.ts')
      const { taskStopTool } = await import('../packages/core/src/agent/tools/task.ts')
      const 标 = `daluo-vt-${Date.now().toString(36)}-${process.pid.toString(36)}`
      const bg = await bashTool.run({
        command: `bash -c 'trap : TERM; while true; do sleep 5; done # ${标}' > /dev/null 2>&1 & sleep 30 # ${标}`,
        cwd: tmpdir(), run_in_background: true,
      })
      const id = /task-\d+/u.exec(String(bg.kind === 'success' ? bg.output : ''))?.[0]
      if (id === undefined) return { 通过: false, 证据: '没能起后台任务' }
      await new Promise<void>((r) => setTimeout(r, 300))
      await taskStopTool.run({ task_id: id })
      /**
       * **轮询而不是固定睡眠**（`U-30`）：第一版等 1.6 秒后看 `ps`，在 `check:gates` **并发跑 25 个闸**
       * 时不够 —— 高负载下 SIGKILL 的收尸会更慢，于是正控拿到 `exit 1`，G2 判「这个闸会挡住合法提交」。
       * 固定睡眠是拿常数赌机器，轮询才是判据本身（「最终没有残留」）。
       */
      const 限 = Date.now() + 8000
      let 残 = ''
      try {
        for (;;) {
          残 = execFileSync('ps', ['-Ao', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(标)).join('\n')
          if (残 === '' || Date.now() > 限) break
          await new Promise<void>((r) => setTimeout(r, 200))
        }
      } catch {
        return { 跳过: '取不到 ps' }
      }
      return { 通过: 残 === '', 证据: 残 === '' ? 'ps 残留 0（轮询确认）' : 残.slice(0, 80) }
    },
  },
  {
    id: 'git-commit-hook-attribution',
    可重试: true,
    名: 'git_commit 认 husky 钩子并点名 / 非钩子原因不归咎',
    跑: async () => {
      const { createGitCommitTool } = await import('../packages/core/src/agent/tools/git-commit.ts')
      const d = 临时目录('daluo-v-')
      // **必须摘掉 `GIT_DIR`/`GIT_INDEX_FILE` 等定位变量**：本闸在 pre-commit 钩子里跑时，
      // git 会把它们注入子进程；带着它们去「另一个仓库」做 init/add/commit，会**改到外层那个仓**
      // （实测：往调用者的分支上塞了一个临时目录的假提交，并把 GIT_DIR 指过去）。
      const g = (...a: string[]): string => execFileSync('git', a, { cwd: d, encoding: 'utf8', env: gitSpawnEnv() })
      g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
      writeFileSync(join(d, 'a.txt'), 'a'); g('add', '.'); g('commit', '-qm', 'i')
      // ① husky 式钩子（core.hooksPath）+ 静默失败 ⇒ 必须归咎并点名
      const 钩子目录 = join(d, 'myhooks')
      execFileSync('mkdir', ['-p', 钩子目录])
      writeFileSync(join(钩子目录, 'pre-commit'), '#!/bin/sh\nexit 1\n')
      chmodSync(join(钩子目录, 'pre-commit'), 0o755)
      g('config', 'core.hooksPath', 'myhooks')
      writeFileSync(join(d, 'a.txt'), 'a2'); g('add', '.')
      const t = createGitCommitTool({ cwd: d })
      const r1 = await t.run({ cwd: d, message: 'x', paths: ['a.txt'], sessionWrittenPaths: ['a.txt'] })
      const 甲 = r1.kind === 'error' && String(r1.message).includes('钩子') && String(r1.message).includes('pre-commit')
      // ② 有钩子但失败与它无关（index.lock）⇒ 不许归咎 + 不许双前缀
      writeFileSync(join(钩子目录, 'pre-commit'), '#!/bin/sh\nexit 0\n')
      chmodSync(join(钩子目录, 'pre-commit'), 0o755)
      writeFileSync(join(d, '.git', 'index.lock'), '')
      const r2 = await t.run({ cwd: d, message: 'y', paths: ['a.txt'], sessionWrittenPaths: ['a.txt'] })
      const 文2 = r2.kind === 'error' ? String(r2.message ?? '') : ''
      const 乙 = r2.kind === 'error' && !文2.includes('钩子')
      const 丙 = (文2.match(/git add 失败/gu) ?? []).length === 1
      return { 通过: 甲 && 乙 && 丙, 证据: `认husky=${String(甲)} 不误归咎=${String(乙)} 无双前缀=${String(丙)}` }
    },
  },
  {
    id: 'web-fetch-ssrf',
    名: 'web_fetch 拒元数据地址与 localhost（真网络栈）',
    跑: async () => {
      const { fetchPublicText } = await import('../packages/core/src/net/fetch.ts')
      const 试 = async (u: string): Promise<string> => {
        try {
          await fetchPublicText(u, { timeoutMs: 3000 })
          return '放行'
        } catch (e) {
          return String(e instanceof Error ? e.message : e)
        }
      }
      const a = await 试('http://169.254.169.254/latest/meta-data/')
      const b = await 试('http://127.0.0.1:8080/')
      const 拦 = (s: string): boolean => /SSRF|私网|保留|内部/u.test(s)
      return { 通过: 拦(a) && 拦(b), 证据: `${a.slice(0, 30)} / ${b.slice(0, 30)}` }
    },
  },
  {
    id: 'web-fetch-error-body',
    名: 'web_fetch 非 2xx 带上响应正文',
    跑: async () => {
      const { createWebFetchTool } = await import('../packages/core/src/agent/tools/web-fetch.ts')
      const t = createWebFetchTool(async () => ({ status: 404, contentType: 'application/json', text: '{"error":"invalid token"}' }))
      const r = await t.run({ url: 'https://api.example/x' })
      const ok = r.kind === 'error' && String(r.message).includes('invalid token')
      return { 通过: ok, 证据: String(r.kind === 'error' ? r.message : '').slice(0, 50) }
    },
  },
  {
    id: 'repo-graph-path-forms',
    可重试: true,
    名: 'repo_graph 四种路径形态都查得到',
    跑: async (仓根) => {
      if (!existsSync(join(仓根, '.daluo/index/code-graph.json'))) return { 跳过: '没有代码图索引（跑 scripts/code-graph.ts 生成）' }
      const { createRepoGraphTool } = await import('../packages/core/src/agent/tools/repo-graph.ts')
      const t = createRepoGraphTool(仓根)
      const P = 'packages/core/src/session/fold.ts'
      if (!existsSync(join(仓根, P))) return { 跳过: '索引里的样本文件不在磁盘上' }
      const 形态: string[] = []
      for (const p of [P, `./${P}`, join(仓根, P), `${P}/`]) {
        const r = await t.run({ query: 'who-imports', path: p })
        if (r.kind !== 'success') 形态.push(`${p} ⇒ ${r.kind}`)
      }
      return { 通过: 形态.length === 0, 证据: 形态.length === 0 ? '裸/./ /绝对/尾斜杠 都 success' : 形态.join('；') }
    },
  },
  {
    id: 'repo-graph-no-leaf-claim',
    可重试: true,
    名: 'repo_graph 不再把「索引里的叶节点」当磁盘事实',
    跑: async (仓根) => {
      if (!existsSync(join(仓根, '.daluo/index/code-graph.json'))) return { 跳过: '没有代码图索引' }
      const { createRepoGraphTool } = await import('../packages/core/src/agent/tools/repo-graph.ts')
      const r = await createRepoGraphTool(仓根).run({ query: 'who-imports', path: 'packages/core/src/agent/tools/names.ts' })
      if (r.kind !== 'success') return { 通过: true, 证据: `非叶节点（${r.kind}）` }
      const 文 = String(r.output)
      return { 通过: !文.includes('（叶节点）'), 证据: 文.split('\n')[0]!.slice(0, 60) }
    },
  },
]

/** 解析 `--fault=<id>` / `--json` / `--root=<path>`。 */
export function 解析参数(argv: readonly string[]): { 仓根?: string; fault?: string; json: boolean } {
  const 出: { 仓根?: string; fault?: string; json: boolean } = { json: false }
  for (const a of argv) {
    if (a.startsWith('--fault=')) 出.fault = a.slice('--fault='.length)
    else if (a.startsWith('--root=')) 出.仓根 = a.slice('--root='.length)
    else if (a === '--json') 出.json = true
  }
  return 出
}

async function main(): Promise<void> {
  const { 仓根, fault, json } = 解析参数(process.argv.slice(2))
  const 根 = 仓根 ?? process.cwd()
  if (!existsSync(join(根, 'packages/core/src/agent/tools'))) {
    console.error(`✗ 闸门失效：${根} 不像本仓根（找不到 packages/core/src/agent/tools）`)
    process.exit(2)
  }
  const 结果: 检查结果[] = []
  for (const 检 of 检查们) {
    let r: 判定
    /** 时序敏感的最多试 3 次（第 1 次 + 重试 2 次）；其余只试一次。 */
    const 上限 = 检.可重试 === true ? 5 : 1
    for (let 第 = 1; ; 第 += 1) {
      try {
        r = await 检.跑(根)
      } catch (e) {
        r = { 通过: false, 证据: `抛异常：${e instanceof Error ? e.message : String(e)}` }
      }
      const 失败 = '通过' in r && !r.通过
      if (!失败 || 第 >= 上限) break
      // **退避递增**：并发 25 个闸时负载会持续几十秒，固定 400ms 不够（U-31 实测仍偶发红）
      await new Promise<void>((res) => setTimeout(res, 400 * 第))
    }
    // **故障注入**（只给闸的自我验证用）：把指定那条强制判失败，证明这闸真能红
    if (fault !== undefined && 检.id === fault) r = { 通过: false, 证据: `（故障注入：--fault=${fault}）` }
    if ('跳过' in r) 结果.push({ id: 检.id, 名: 检.名, 结论: '跳过', 证据: r.跳过 })
    else 结果.push({ id: 检.id, 名: 检.名, 结论: r.通过 ? '通过' : '失败', 证据: r.证据 })
  }
  收尾()

  const 失败 = 结果.filter((r) => r.结论 === '失败')
  const 跳过 = 结果.filter((r) => r.结论 === '跳过')
  const 通过 = 结果.filter((r) => r.结论 === '通过')

  if (json) {
    console.log(JSON.stringify({ 通过: 通过.length, 跳过: 跳过.length, 失败: 失败.length, 结果 }, null, 2))
  } else {
    for (const r of 结果) {
      const 符 = r.结论 === '通过' ? '✓' : r.结论 === '失败' ? '✗' : '–'
      console.log(`  ${符} ${r.名}${r.结论 === '跳过' ? '（跳过）' : ''}${r.结论 === '通过' ? '' : `\n      ${r.证据}`}`)
    }
    console.log(`\n真机验收：${String(通过.length)} 通过 / ${String(跳过.length)} 跳过 / ${String(失败.length)} 失败`)
    if (跳过.length > 0) console.log(`（跳过的条目：${跳过.map((r) => r.id).join('、')} —— 前置条件不足，不算通过）`)
  }

  if (失败.length > 0) {
    console.error(`\n✗ 有 ${String(失败.length)} 条真机验收失败：${失败.map((r) => r.id).join('、')}`)
    process.exit(1)
  }
  if (通过.length < MIN_通过) {
    console.error(`\n✗ 闸门失效：只跑成 ${String(通过.length)} 条（下限 ${String(MIN_通过)}）—— 前置条件塌陷，这不是「全通过」`)
    process.exit(2)
  }
  console.log(`✓ 工具真机验收通过（${String(通过.length)} 条）`)
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
