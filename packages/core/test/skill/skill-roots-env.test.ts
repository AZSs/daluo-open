import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { skillRootsFromEnv, SKILL_ROOTS_ENV } from '../../src/skill/fs-provider.ts'

/**
 * 技能根来自环境变量（`R15`）。2026-12-04 对抗实测 P0：仓库 `.env` 写 `DALUO_SKILL_ROOTS=/`
 * 会把 `readOnlyRoots` 变成 `/`，凭据短名单（`credential-paths.ts` 对「可及根内」直接 continue）
 * 与跨根读门一起失效 ⇒ 模型可 `read ~/.ssh/id_rsa`。信任边界修 `.env` 那侧，
 * 这里再守一道：**宽到能罩住整个家目录的根不算技能根**（进程环境也可能被手滑设成这样）。
 */
const 取 = (value: string) => skillRootsFromEnv({ [SKILL_ROOTS_ENV]: value }).map((r) => r.dir)

describe('技能根：拒绝宽到罩住家目录的根', () => {
  it('★ `/`、家目录本身、家目录的祖先都不收', () => {
    expect(取('/'), '根目录 = 整个文件系统').toEqual([])
    expect(取(homedir()), '家目录本身').toEqual([])
    expect(取(dirname(homedir())), '家目录的父目录').toEqual([])
  })

  it('★ 变形写法不能绕过：//、/.、家目录+斜杠、父目录/..', () => {
    const 家 = homedir()
    for (const 值 of ['//', '/.', `${家}/`, `${dirname(家)}/..`, `${家}/.`, `${家}/..`]) {
      expect(取(值), `不该收：${值}`).toEqual([])
    }
  })

  it('★ 软链指到 / 的根也不能收（字符串判据看不出软链，必须 realpath）', async () => {
    const { mkdtempSync, symlinkSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const d = mkdtempSync(join(tmpdir(), 'skill-root-link-'))
    try {
      const 链 = join(d, 'to-slash')
      symlinkSync('/', 链)
      expect(取(链), '软链 → /').toEqual([])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('正常技能根照收（含家目录下的子目录），分隔符与空项照旧处理', () => {
    const 好 = join(homedir(), 'my-skills')
    expect(取(`/opt/skills:${好}`), '冒号分隔 + 家目录下的子目录').toEqual(['/opt/skills', 好])
  })
})
