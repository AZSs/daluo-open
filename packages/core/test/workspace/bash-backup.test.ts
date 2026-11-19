import { mkdtemp, readFile, rm, stat, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { bashTool } from '../../src/agent/tools/bash.ts'
import {
  backupBeforeBash,
  DB_BACKUP_SUFFIX,
  命令里的数据库文件,
} from '../../src/workspace/bash-backup.ts'

/**
 * **bash 破坏性操作执行前的数据库快照**（`P1-k`，spec/tool-backup.md）。
 *
 * 判据：①命令里真出现的 db 文件才备份（别按「有 sqlite3 就备份」）；②备份路径**写进工具结果**；
 * ③已有备份不覆盖（沿用最早那份）；④备份失败**出声**、但不让命令失败；⑤工作区外/不存在的文件不备份。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-bak-'))
  dirs.push(dir)
  return dir
}

describe('命令里的数据库文件（词法提取）', () => {
  it('★ 识别常见 db 后缀；去重；非 db 不误报', () => {
    expect(命令里的数据库文件('sqlite3 app.db "delete from users"')).toEqual(['app.db'])
    expect(命令里的数据库文件('cat data/app.sqlite3 > copy.sqlite')).toEqual(['data/app.sqlite3', 'copy.sqlite'])
    expect(命令里的数据库文件('sqlite3 db.sqlite x; sqlite3 db.sqlite y')).toEqual(['db.sqlite'])
    expect(命令里的数据库文件('ls notes.txt && echo hi')).toEqual([])
    expect(命令里的数据库文件('sqlite3 :memory: "select 1"')).toEqual([])
  })
})

describe('backupBeforeBash', () => {
  it('★ 已有 db 文件 ⇒ 备份到 `<file>.daluo-backup`，内容逐字相同；说明行点名路径', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'app.db'), 'users-table', 'utf8')
    const 注 = await backupBeforeBash({ command: 'sqlite3 app.db "delete from users"', cwd: dir })
    expect(注.join('\n')).toContain('执行前快照')
    expect(注.join('\n')).toContain(`app.db${DB_BACKUP_SUFFIX}`)
    expect(await readFile(join(dir, `app.db${DB_BACKUP_SUFFIX}`), 'utf8')).toBe('users-table')
  })

  it('★ 已有旧备份 ⇒ 不覆盖（沿用最早那份），说明行说清', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'app.db'), '当前内容', 'utf8')
    await writeFile(join(dir, `app.db${DB_BACKUP_SUFFIX}`), '更早的备份', 'utf8')
    const 注 = await backupBeforeBash({ command: 'psql app.db', cwd: dir })
    expect(注.join('\n')).toContain('不覆盖')
    expect(await readFile(join(dir, `app.db${DB_BACKUP_SUFFIX}`), 'utf8'), '最早那份保留').toBe('更早的备份')
  })

  it('★ 不存在的文件 / 工作区外的文件 ⇒ 不备份（没有可保护的语义）', async () => {
    const dir = await tempDir()
    const 外 = await tempDir()
    await writeFile(join(外, 'outside.db'), 'x', 'utf8')
    expect(await backupBeforeBash({ command: 'sqlite3 new.db "create table t(x)"', cwd: dir })).toEqual([])
    expect(await backupBeforeBash({ command: `sqlite3 ${join(外, 'outside.db')} "drop table t"`, cwd: dir })).toEqual([])
    await expect(stat(join(外, `outside.db${DB_BACKUP_SUFFIX}`))).rejects.toThrow()
  })

  it('★ 备份失败**出声**（目录不可写）但不抛', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'app.db'), 'x', 'utf8')
    await chmod(dir, 0o500) // 去掉写权限 ⇒ copyFile 到同目录失败
    try {
      const 注 = await backupBeforeBash({ command: 'sqlite3 app.db "delete"', cwd: dir })
      expect(注.join('\n')).toContain('未能执行前备份')
      expect(注.join('\n')).toContain('没有可恢复备份')
    } finally {
      await chmod(dir, 0o700)
    }
  })
})

describe('bashTool 接线（真跑）', () => {
  it('★ `sqlite3 app.db "delete …"` ⇒ 备份存在且工具结果点名备份路径（sqlite3 缺失也不丢快照）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'app.db'), '重要数据', 'utf8')
    const r = (await bashTool.run({ command: 'sqlite3 app.db "delete from users"', cwd: dir })) as {
      kind: string
      output?: string
      message?: string
    }
    const 文本 = String(r.output ?? r.message ?? '')
    expect(文本, '结果要点名备份路径').toContain(`app.db${DB_BACKUP_SUFFIX}`)
    expect(文本).toContain('执行前快照')
    expect(await readFile(join(dir, `app.db${DB_BACKUP_SUFFIX}`), 'utf8'), '快照内容 = 执行前内容').toBe('重要数据')
  })

  it('对照：命令里没有 db 文件 ⇒ 不产生快照说明（不灌噪声）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'notes.txt'), 'x', 'utf8')
    const r = (await bashTool.run({ command: 'echo hi', cwd: dir })) as { kind: string; output?: string }
    expect(r.kind).toBe('success')
    expect(String(r.output)).not.toContain('执行前快照')
  })
})
