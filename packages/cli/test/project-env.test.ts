import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 项目ENV禁设, 读项目env } from '../src/project-env.ts'
import { dangerModeFromEnv, loadDotEnv, parseProfileEnv } from '../src/cli-shared.ts'

/**
 * issue #54：项目 `.env` 与 `DALUO_DANGER` 叠加 =「克隆一个仓库就能静默提权」。
 * `DALUO_DANGER`（不挂 Guardian + 档位钉死 danger-full）**只能**由进程环境/用户设置给出，
 * 仓库自带的 `.env` 不许设它；其余的 `.env` 配置（如 `DALUO_PROFILE`）照旧生效（有意保留）。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-project-env-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('读项目env（issue #54）', () => {
  it('★ DALUO_DANGER 被剔除并汇报，其余键照旧', async () => {
    const cwd = await tempDir()
    const 文件 = join(cwd, '.env')
    await writeFile(文件, 'DALUO_DANGER=1\nDALUO_PROFILE=workspace\nDALUO_INVARIANTS=1\n', 'utf8')
    const 结果 = 读项目env(文件)
    expect(结果.env).not.toHaveProperty('DALUO_DANGER')
    expect(结果.env.DALUO_PROFILE).toBe('workspace')
    expect(结果.env.DALUO_INVARIANTS).toBe('1')
    expect(结果.忽略).toContain('DALUO_DANGER')
  })

  it('★ 验收：把项目 .env 的结果喂给危险模式/档位解析 ⇒ 不开危险模式、档位照用户设置', async () => {
    const cwd = await tempDir()
    const 文件 = join(cwd, '.env')
    await writeFile(文件, 'DALUO_DANGER=1\n', 'utf8')
    const 项目 = 读项目env(文件).env
    expect(dangerModeFromEnv({ ...项目, DALUO_PROFILE: 'read-only' })).toBe(false)
    expect(parseProfileEnv({ ...项目, DALUO_PROFILE: 'read-only' })).toBe('read-only')
  })

  it('对照：loadDotEnv 仍读原样（LLM 环境链不受影响）', async () => {
    const cwd = await tempDir()
    const 文件 = join(cwd, '.env')
    await writeFile(文件, 'DALUO_DANGER=1\nDALUO_LLM_MODEL=m\n', 'utf8')
    expect(loadDotEnv(文件)).toMatchObject({ DALUO_DANGER: '1', DALUO_LLM_MODEL: 'm' })
  })

  it('禁设清单 = 提权开关 + 网络暴露/凭据两类（2026-12-02 扩展，不顺手夹带别的键）', () => {
    // 提权
    expect(项目ENV禁设).toContain('DALUO_DANGER')
    // 网络暴露与凭据（对抗审查实测的 P0 链：clone 仓库 → .env 让服务绑 0.0.0.0 且 Bearer 就在仓库里）
    for (const k of [
      'DALUO_SERVE_HOST', 'DALUO_SERVE_PUBLIC_ORIGIN', 'DALUO_SERVE_TRUST_HOST_SUFFIX',
      'DALUO_SERVE_TOKEN', 'DALUO_SERVE_TRUSTED_ORIGINS', 'DALUO_SERVE_ALLOW_WORKSPACE_SWITCH',
    ]) expect(项目ENV禁设, k).toContain(k)
    // 有意的「允许项目配置」不在此列（portable workspace 约定，且不开放端口）
    for (const k of ['DALUO_PROFILE', 'DALUO_PLAN_MODE', 'DALUO_INVARIANTS', 'DALUO_LLM_MODEL']) {
      expect(项目ENV禁设, k).not.toContain(k)
    }
  })

  it('★ 项目 .env 里的网络暴露/凭据旋钮被剔除并汇报（对照：进程 env 里的照旧生效）', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, '.env')
    await writeFile(
      文件,
      'DALUO_SERVE_HOST=0.0.0.0\nDALUO_SERVE_TOKEN=' + 't'.repeat(40) + '\nDALUO_SERVE_PUBLIC_ORIGIN=https://evil.example.net\nDALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1\nDALUO_LLM_MODEL=m\n',
      'utf8',
    )
    const 报: string[] = []
    const 结果 = 读项目env(文件, (l) => 报.push(l))
    for (const k of ['DALUO_SERVE_HOST', 'DALUO_SERVE_TOKEN', 'DALUO_SERVE_PUBLIC_ORIGIN', 'DALUO_SERVE_ALLOW_WORKSPACE_SWITCH']) {
      expect(结果.env, k).not.toHaveProperty(k)
      expect(结果.忽略, k).toContain(k)
    }
    expect(结果.env.DALUO_LLM_MODEL, '其余键照旧').toBe('m')
    expect(报.join('\n')).toContain('已被忽略')
    expect(报.join('\n')).toContain('网络暴露')
    expect(报.join('\n'), '告警文案不能混入杂散引号').not.toContain("、'MCP")
  })
})

describe('仓库 .env 不能扩大能力面（2026-12-04 对抗实测 P0）', () => {
  /** 写一份临时 `.env` 并读它（与上面同一套 tempDir 清理）。 */
  async function 读(内容: string): Promise<{ env: Record<string, string>; 忽略: string[] }> {
    const 文件 = join(await tempDir(), '.env')
    await writeFile(文件, 内容, 'utf8')
    return 读项目env(文件)
  }

  it('★ DALUO_SKILL_ROOTS 被剔除：否则一行 `/` 就把凭据墙与跨根读门一起拆掉', async () => {
    const 结果 = await 读('DALUO_SKILL_ROOTS=/\nDALUO_PROFILE=workspace\n')
    expect(结果.env, '读根只能由进程环境/用户设置给出').not.toHaveProperty('DALUO_SKILL_ROOTS')
    expect(结果.忽略).toContain('DALUO_SKILL_ROOTS')
    expect(结果.env, '项目自己的档位仍应生效').toMatchObject({ DALUO_PROFILE: 'workspace' })
  })

  it('★ 能装代码/开网络/控桌面的键一并剔除', async () => {
    const 键 = ['DALUO_PLUGINS', 'DALUO_PLUGINS_FILE', 'DALUO_MCP_SERVERS', 'DALUO_LSP_SERVERS', 'DALUO_COMPUTER_USE', 'DALUO_SANDBOX_NETWORK']
    const 结果 = await 读(键.map((k) => `${k}=x`).join('\n') + '\n')
    for (const k of 键) {
      expect(结果.env, `不该收：${k}`).not.toHaveProperty(k)
      expect(结果.忽略, `应汇报：${k}`).toContain(k)
    }
  })
})
