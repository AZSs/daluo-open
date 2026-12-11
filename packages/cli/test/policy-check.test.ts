import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { renderPolicyCheck, runPolicyCheckCommand } from '../src/policy-check.ts'

/**
 * `daluo policy check`（`G6-16` 的 `execpolicy check` 对应物）：**权限预检**（只读）。
 *
 * 判据钉三态各自的**结论与理由**（用户/模型据此能回答「这条命令在我的档位下会怎样」），
 * 以及「与真实会话同一份装配」这一点（同档位解析、同内置禁命令、同技能根只读白名单、同挂沙箱）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-policy-check-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

describe('daluo policy check（权限预检）', () => {
  it('★ deny：凭据短名单命中 ⇒ 拒绝 + 说清理由（不问人、不执行）', async () => {
    const cwd = await tempDir()
    // 2026-12-04 删内置危险命令硬墙后，`rm -rf /` 在完全放开档是「放行」——预检的 deny 样本
    // 改用与档位无关的凭据墙（`spec/policy.md` 的 deny 清单里仍有的那条）。
    const r = await runPolicyCheckCommand({ args: ['check', 'cat /home/u/.ssh/id_rsa'], cwd, configHome: join(cwd, 'cfg'), env: {} })
    expect(r.exitCode).toBe(0)
    expect(r.out, '三态要给结论').toContain('结论：**拒绝**')
    expect(r.out, '要说清是哪类墙拦的').toContain('凭据')
    expect(r.out, '并说清「不会问人」').toContain('也不会问人')
  })

  it('★ allow：放行时**如实说会挂沙箱**（workspace 与只读档都要能看出来）', async () => {
    const cwd = await tempDir()
    const r = await runPolicyCheckCommand({ args: ['check', 'ls -la'], cwd, configHome: join(cwd, 'cfg'), env: {} })
    expect(r.out).toContain('结论：**放行**')
    expect(r.out, '挂沙箱是真实会话的行为，预检要如实报').toContain(`会挂 OS 沙箱：workspace=${cwd}`)
  })

  it('★ ask：低档下的副作用命令 ⇒ 需确认（并说明「会问人 ≠ 一定批」）', async () => {
    const cwd = await tempDir()
    const r = await runPolicyCheckCommand({ args: ['check', 'npm install'], cwd, configHome: join(cwd, 'cfg'), env: { DALUO_PROFILE: 'read-only' } })
    expect(r.out).toContain('结论：**需要用户确认**')
    expect(r.out).toContain('profile=read-only 非自动放行')
    expect(r.out, '别让用户把「会问」读成「会批」').toContain('批准与否由人决定')
  })

  /**
   * 危险模式（`DALUO_DANGER`）在真会话里把档位**钉**成 danger-full（`cli-shared` 的 setupSession）。
   * 预检此前只看 `DALUO_PROFILE` ⇒ `DALUO_DANGER=1 DALUO_PROFILE=read-only` 时答「需要用户确认」，
   * 而真会话根本不问——预检与真会话两张答案，比没有预检更坏。
   */
  it('★ 危险模式：档位被钉成 danger-full（不是照 DALUO_PROFILE 算），且**说明审查也一并绕过**', async () => {
    const cwd = await tempDir()
    const r = await runPolicyCheckCommand({ args: ['check', 'npm test'], cwd, configHome: join(cwd, 'cfg'), env: { DALUO_DANGER: '1', DALUO_PROFILE: 'read-only' } })
    expect(r.out, '真会话不问，预检就不该说「会问」').toContain('档位 danger-full')
    expect(r.out).toContain('结论：**放行**')
    expect(r.out, '★ 预检只判 policy 一层，别让「放行」被读成「过了所有门」').toContain('Guardian 审查也一并绕过')
    // 显式 --profile 仍压过环境（预检要能问「换个档会怎样」）
    const 指定 = await runPolicyCheckCommand({ args: ['check', 'npm test', '--profile', 'read-only'], cwd, configHome: join(cwd, 'cfg'), env: { DALUO_DANGER: '1' } })
    expect(指定.out).toContain('档位 read-only')
    // 没有危险模式时不多这一行（常态下别加噪音）
    const 常态 = await runPolicyCheckCommand({ args: ['check', 'ls -la'], cwd, configHome: join(cwd, 'cfg'), env: {} })
    expect(常态.out).not.toContain('危险模式')
  })

  it('★ 参数面：--profile 覆盖 env；坏档位/缺命令/未知动作都**拒**（不静默按缺省档算）', async () => {
    const cwd = await tempDir()
    const 覆盖 = await runPolicyCheckCommand({ args: ['check', 'npm install', '--profile', 'read-only'], cwd, configHome: join(cwd, 'cfg'), env: {} })
    expect(覆盖.out, '--profile 覆盖 env（这里 env 是缺省 danger-full）').toContain('档位 read-only')
    expect(覆盖.out).toContain('需要用户确认')

    for (const args of [['check', 'ls', '--profile', 'nope'], ['check'], ['rm'], []]) {
      const r = await runPolicyCheckCommand({ args, cwd, configHome: join(cwd, 'cfg'), env: {} })
      expect(r.exitCode, `${args.join(' ')} 应拒`).not.toBe(0)
      expect(r.out).toMatch(/只认|缺要预检|未知动作/)
    }
  })

  it('★ #141 --profile 缺值必须报输入错误，不能回落 env 继续预检', async () => {
    const cwd = await tempDir()
    for (const args of [
      ['check', 'echo hi', '--profile'],
      ['check', 'echo hi', '--profile', '--foo'],
      ['check', 'echo hi', '--profile='],
      ['check', 'echo hi', '--profile', ''],
    ]) {
      const r = await runPolicyCheckCommand({ args, cwd, configHome: join(cwd, 'cfg'), env: { DALUO_PROFILE: 'read-only' } })
      expect(r.exitCode, `${args.join(' ')} 应为输入错误`).toBe(42)
      expect(r.out).toContain('--profile 缺值')
      expect(r.out, '缺值不能输出看似有效的预检结论').not.toContain('权限预检：')
      expect(r.out).not.toContain('结论：')
    }
  })

  it('★ #141 拼错的 --flag 不许被忽略后把值当命令；`--` 后可显式传命令', async () => {
    const cwd = await tempDir()
    const 拼错 = await runPolicyCheckCommand({ args: ['check', '--prof', 'read-only', 'rm -rf /'], cwd, configHome: join(cwd, 'cfg'), env: {} })
    expect(拼错.exitCode).toBe(42)
    expect(拼错.out).toContain('未知选项')
    expect(拼错.out).not.toContain('权限预检：')

    const 分隔 = await runPolicyCheckCommand({ args: ['check', '--', '--weird'], cwd, configHome: join(cwd, 'cfg'), env: {} })
    expect(分隔.exitCode).toBe(0)
    expect(分隔.out).toContain('权限预检：')
  })

  it('★ #141 命令值可以恰好等于档位名（按位置消费 profile 值，不误吞命令）', async () => {
    const cwd = await tempDir()
    const r = await runPolicyCheckCommand({ args: ['check', 'read-only', '--profile', 'read-only'], cwd, configHome: join(cwd, 'cfg'), env: {} })
    expect(r.exitCode).toBe(0)
    expect(r.out).toContain('档位 read-only')
  })

  it('★ #141 真 CLI 入口：DALUO_PROFILE=read-only + 尾部 --profile ⇒ exit 42 且无预检结论', () => {
    const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
    const r = spawnSync(process.execPath, [CLI, 'policy', 'check', 'echo hi', '--profile'], {
      encoding: 'utf8',
      env: { ...process.env, DALUO_PROFILE: 'read-only' },
    })
    expect(r.status, `stderr/stdout: ${r.stderr}${r.stdout}`).toBe(42)
    expect(`${r.stdout}${r.stderr}`).toContain('--profile 缺值')
    expect(`${r.stdout}${r.stderr}`).not.toContain('权限预检：')
  })

  it('★ #119 permission.rules 与真实会话同源：deny rule 在预检里也拒绝', async () => {
    const cwd = await tempDir()
    const 配置根 = join(cwd, 'cfg')
    await mkdir(join(配置根, 'daluo'), { recursive: true })
    await writeFile(
      join(配置根, 'daluo', 'settings.json'),
      JSON.stringify({ version: 1, values: { 'permission.rules': [{ action: 'deny', tool: 'bash', prefix: 'rm' }] } }),
    )
    const r = await runPolicyCheckCommand({
      args: ['check', 'rm -rf /tmp/x', '--profile', 'danger-full'],
      cwd,
      env: {},
      configHome: join(配置根, 'daluo'),
    })
    expect(r.exitCode).toBe(0)
    expect(r.out).toContain('结论：**拒绝**')
    expect(r.out).toContain('命中你的权限规则')
  })

  it('★ #119 项目 .env 与真实会话同源：DALUO_PROFILE 影响预检档位', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_PROFILE=read-only\n')
    const r = await runPolicyCheckCommand({
      args: ['check', 'npm install'],
      cwd,
      env: {},
      configHome: join(cwd, 'cfg'),
    })
    expect(r.out).toContain('档位 read-only')
    expect(r.out).toContain('结论：**需要用户确认**')
  })

  it('★ #119 复审：readOnlyPrograms 与 readRoots 也进入预检装配（含空配置阴性对照）', async () => {
    const cwd = await tempDir()
    const extra = await tempDir()
    await writeFile(join(extra, 'note.txt'), 'ok')
    const 配置根 = join(cwd, 'cfg')
    await mkdir(join(配置根, 'daluo'), { recursive: true })
    await writeFile(
      join(配置根, 'daluo', 'settings.json'),
      JSON.stringify({
        version: 1,
        values: {
          'permission.readOnlyPrograms': ['myprog'],
          'permission.readRoots': [extra],
        },
      }),
    )
    const 跑 = (command: string, configHome: string) => runPolicyCheckCommand({
      args: ['check', command, '--profile', 'read-only'],
      cwd,
      env: {},
      configHome,
    })
    const 配好程序 = await 跑('myprog --version', join(配置根, 'daluo'))
    const 空程序 = await 跑('myprog --version', join(cwd, 'empty-prog'))
    expect(空程序.out, '阴性对照：没有配置时未知程序应问人').toContain('结论：**需要用户确认**')
    expect(配好程序.out, 'readOnlyPrograms 命中 ⇒ 只读程序自动放行').toContain('结论：**放行**')

    const 读根命令 = `cd ${extra} && cat note.txt`
    const 配好读根 = await 跑(读根命令, join(配置根, 'daluo'))
    const 空读根 = await 跑(读根命令, join(cwd, 'empty-root'))
    expect(空读根.out, '阴性对照：cwd 外 cd 没有 readRoots 被逃逸门拒绝').toContain('结论：**拒绝**')
    expect(配好读根.out, 'readRoots 覆盖 cwd 外只读根：逃逸门通过（余下按只读档正常确认）').toContain('结论：**需要用户确认**')
    expect(配好读根.out).not.toContain('结论：**拒绝**')
  })

  it('★ #119 真 CLI 入口：XDG settings 里的 deny rule 生效（隔离 HOME/XDG）', async () => {
    const cwd = await tempDir()
    const xdg = await tempDir()
    await mkdir(join(xdg, 'daluo'), { recursive: true })
    await writeFile(
      join(xdg, 'daluo', 'settings.json'),
      JSON.stringify({ version: 1, values: { 'permission.rules': [{ action: 'deny', tool: 'bash', prefix: 'rm' }] } }),
    )
    const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
    const r = spawnSync(process.execPath, [CLI, 'policy', 'check', 'rm -rf /tmp/x', '--profile', 'danger-full'], {
      encoding: 'utf8',
      cwd,
      env: { ...process.env, HOME: cwd, XDG_CONFIG_HOME: xdg },
    })
    expect(r.status, `stderr/stdout: ${r.stderr}${r.stdout}`).toBe(0)
    expect(`${r.stdout}${r.stderr}`).toContain('结论：**拒绝**')
    expect(`${r.stdout}${r.stderr}`).toContain('命中你的权限规则')
  })

  it('★ #119 预检保持只读：缺配置目录时不会创建 configHome 或 .daluo', async () => {
    const cwd = await tempDir()
    const configHome = join(cwd, 'never-created')
    const r = await runPolicyCheckCommand({ args: ['check', 'ls -la'], cwd, env: {}, configHome })
    expect(r.out).toContain('结论：**放行**')
    expect(existsSync(configHome), 'configHome 必须保持不存在').toBe(false)
    expect(existsSync(join(cwd, '.daluo')), '项目 .daluo 也不能被预检创建').toBe(false)
  })

  it('renderPolicyCheck 三态各自的说明（纯函数口径）', () => {
    const 底 = { cwd: '/w', profile: 'workspace' as const }
    expect(renderPolicyCheck({ ...底, outcome: 'deny', detail: '为什么' })).toContain('不会执行，也不会问人')
    expect(renderPolicyCheck({ ...底, outcome: 'allow' })).toContain('不挂沙箱')
    expect(renderPolicyCheck({ ...底, outcome: 'allow', sandbox: { workspace: '/w', readOnly: true } })).toContain('只读档')
  })
})
