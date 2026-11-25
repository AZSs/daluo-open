import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * **`--version` / `-V`**（spec/b1-cli.md §3 与「演进：`--version` / `-V`（2026-11-01）」）。
 *
 * 为什么要有这条（2026-11-01）：0.1.4 真实安装后 `daluo --version` 报「未知命令 · --version」exit 42，
 * 用户装完无法核对版本。修起来只有几行，但**必须有判据**——版本号的来源、退出码、以及
 * 「不触发凭证引导」这三件事里的任何一件都可能被后续改动悄悄碰掉。
 *
 * 期望值**不硬编码**：版本号读 `packages/cli/package.json`（`cliVersion()` 的真源），
 * 避免每次发版都要改测试。
 */
const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
const 包版本 = (): string =>
  (JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string })
    .version

/** 真起子进程跑 CLI；`DALUO_LLM_API_KEY` 置空，确保走的是「无凭证也放行」那条路。 */
function 跑(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, DALUO_LLM_API_KEY: '' },
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

describe('CLI --version', () => {
  it('★ `--version` 打印 `daluo <版本>` 并 exit 0（不触发凭证引导）', () => {
    const { status, stdout, stderr } = 跑('--version')
    expect(status).toBe(0)
    expect(stdout.trim()).toBe(`daluo ${包版本()}`)
    // 凭证引导会往 stderr 打提示；没有 key 也能干净退出，才说明走的是「无凭证命令」那条路。
    expect(stderr).toBe('')
  })

  it('★ `-V` 是别名，输出与退出码一致', () => {
    const { status, stdout } = 跑('-V')
    expect(status).toBe(0)
    expect(stdout.trim()).toBe(`daluo ${包版本()}`)
  })

  it('多余参数不静默忽略：`daluo --version foo` 仍按未知命令 exit 42', () => {
    const { status } = 跑('--version', 'foo')
    expect(status).toBe(42)
  })
})

describe('CLI --help', () => {
  it('★ `--help` 打到 **stdout** 且 exit 0（显式求助不是错误）', () => {
    const { status, stdout, stderr } = 跑('--help')
    expect(status).toBe(0)
    // 用法里必须有版本与帮助自身——否则「能看帮助但看不到怎么查版本」会绕回今天修的那个坑。
    expect(stdout).toContain('用法: daluo <命令>')
    expect(stdout).toContain('daluo --version')
    expect(stderr).toBe('')
  })

  it('★ `-h` 是别名，输出与退出码一致', () => {
    const { status, stdout } = 跑('-h')
    expect(status).toBe(0)
    expect(stdout).toContain('用法: daluo <命令>')
  })

  /**
   * 对照（2026-11-25 改口径）：**非 TTY** 的裸命令仍是用法错 42（这个子进程走的是管道 ⇒ 不是终端）。
   * 交互式裸命令进 TUI 的那条边在 `tui-interactive-e2e.test.ts`（真 pty）；`spec/b1-cli-history.md` 记了裁定。
   */
  it('对照：非 TTY 的裸命令仍走 usage（exit 42，打 stderr）', () => {
    const { status, stdout, stderr } = 跑()
    expect(status).toBe(42)
    expect(stdout).toBe('')
    expect(stderr).toContain('用法: daluo <命令>')
  })
})
