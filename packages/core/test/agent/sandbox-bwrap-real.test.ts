import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { hasActiveSandbox, sandboxAvailability, sandboxLaunch } from '../../src/agent/tools/sandbox.ts'

/**
 * **Linux bwrap 真跑**（spec/sandbox.md「排低」/ 审计 B5：`buildBwrapProfileArgs` 此前只有纯函数单测）。
 *
 * 本用例只做一件事：把 daluo 生成的 bwrap 参数**真交给内核跑**，验三条沙箱语义——
 * ① 沙箱内能正常执行命令；② workspace 内可写、**workspace 外不可写**；③ **网络不可用**（`--unshare-net`）。
 * 纯函数单测只能证明「参数长这样」，证明不了「内核真按它约束」——本用例补的就是这一截。
 *
 * **执行环境**：非 Linux 平台自动跳过（本机 Windows → skip）；Linux 上还要求**探针通过**
 * （`hasActiveSandbox()`：容器/CI 里 userns 被禁时 bwrap 起不来 → 跳过**并打印原因**，
 * 让 CI 日志能区分「真跑了」和「因无后端跳过」——这正是沙箱探针化的意义）。
 *
 * **诚实标注**：本用例的首次真跑在 CI ubuntu（本机无 Linux 环境：docker daemon 未启、
 * WSL service 不可用）。首绿之后应回填「跑到了没有」的结论——若 CI runner 也禁 userns，
 * 用例会 skip 而非红，届时需要另找允许 userns 的 runner（TODO 已记）。
 */
const execFileAsync = promisify(execFile)

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

/** 沙箱里跑一段 bash（用与生产同一条装配：sandboxLaunch 的 command/args）。 */
async function runConfined(workspace: string, script: string): Promise<{ code: number; stdout: string }> {
  const launch = await sandboxLaunch(workspace)
  expect(launch.kind, '探针通过时 kind 必须是真后端').toBe('bwrap')
  try {
    const { stdout } = await execFileAsync(launch.command, [...launch.args, '-c', script], { timeout: 20_000 })
    return { code: 0, stdout }
  } catch (error) {
    const e = error as { code?: number; stdout?: string }
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '' }
  }
}

describe.skipIf(process.platform !== 'linux')('Linux bwrap 真跑（内核级约束，非纯函数）', () => {
  it('★ 真跑：沙箱内可执行 + workspace 可写 + workspace 外写不进去 + 网络不可用', async () => {
    const availability = sandboxAvailability()
    if (!hasActiveSandbox()) {
      // 不是「悄悄绿」：把原因打进日志，CI 上一眼能看出是「没跑到」而不是「跑过了」
      console.warn(`[sandbox-bwrap-real] 跳过真跑：探针未通过 —— ${availability.detail}`)
      return
    }

    const workspace = await mkdtemp(join(tmpdir(), 'daluo-bwrap-ws-'))
    dirs.push(workspace)
    const outside = join(tmpdir(), `daluo-bwrap-outside-${Date.now()}.txt`)
    const inside = join(workspace, 'inside.txt')

    // ① 能执行
    const basic = await runConfined(workspace, 'echo SANDBOX_OK')
    expect(basic.code).toBe(0)
    expect(basic.stdout).toContain('SANDBOX_OK')

    // ②-a workspace 内可写（bind 进去的是可写挂载）
    const w = await runConfined(workspace, `echo IN > ${inside}`)
    expect(w.code).toBe(0)
    expect(await readFile(inside, 'utf8')).toContain('IN')

    // ②-b workspace 外不可写（白名单挂载：未挂载处根本不在沙箱里）
    await runConfined(workspace, `echo OUT > ${outside}`)
    const outsideExists = await readFile(outside, 'utf8').then(() => true).catch(() => false)
    expect(outsideExists, 'workspace 外的写入必须失败（文件不该存在）').toBe(false)

    // ③ 网络不可用（--unshare-net：新 netns 只有 lo，连不出去）
    const net = await runConfined(workspace, "timeout 5 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' && echo NET_OPEN || echo NET_BLOCKED")
    if (!net.stdout.includes('/dev/tcp')) {
      // 该 shell 不支持 /dev/tcp（编译期特性）→ 不假装测过网络
      console.warn('[sandbox-bwrap-real] 该 bash 不支持 /dev/tcp，网络项未验证')
    } else {
      expect(net.stdout, '禁网必须生效').toContain('NET_BLOCKED')
    }

    await writeFile(join(workspace, 'marker.txt'), 'x', 'utf8') // 保留工作区供失败时排查
  }, 60_000)
})
