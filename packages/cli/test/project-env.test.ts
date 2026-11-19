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

  it('禁设清单只有 DANGER 这一类提权开关（不顺手夹带别的键）', () => {
    expect([...项目ENV禁设]).toEqual(['DALUO_DANGER'])
  })
})
