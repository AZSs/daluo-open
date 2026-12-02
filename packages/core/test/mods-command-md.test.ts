/**
 * CC 命令 markdown 的解析与模板展开（AC-35）。
 *
 * 判据只钉纯函数：frontmatter 只认 `description` / `argument-hint`，正文是模板，
 * `$ARGUMENTS` / `$1..$9` 的替换必须**不被参数内容反噬**（`$&`、`$'` 之类）。
 */
import { describe, expect, it } from 'vitest'

import { 合法命令名, 展开命令模板, 解析命令md, 读命令md } from '../src/mods/command-md.ts'

describe('命令 markdown 解析（AC-35）', () => {
  it('[AC-35] ★ frontmatter 只认 description / argument-hint，正文去掉首尾空白', () => {
    const 命令 = 解析命令md(`---
description: "迁一代"
argument-hint: <路径> [--dry]
other: 忽略
---
  正文第一行
第二行
`, 'migrate')
    expect(命令).toEqual({ name: 'migrate', description: '迁一代', argumentHint: '<路径> [--dry]', prompt: '正文第一行\n第二行' })
  })

  it('[AC-35] ★ 没有 frontmatter / 未闭合 / 空正文 / 非法文件名都返回 undefined', () => {
    expect(解析命令md('直接是正文', 'plain')).toEqual({ name: 'plain', description: '', prompt: '直接是正文' })
    expect(解析命令md('---\ndescription: x\n没闭合', 'bad')).toBeUndefined()
    expect(解析命令md('---\ndescription: x\n---\n   \n', 'empty')).toBeUndefined()
    expect(解析命令md('正文', '带 空格')).toBeUndefined()
    expect(解析命令md('正文', '')).toBeUndefined()
    expect(合法命令名('a-b_c.d')).toBe(true)
    expect(合法命令名('a b')).toBe(false)
  })

  it('[AC-35] ★ 文件名就是命令名（去掉 .md，大小写不敏感）', () => {
    expect(读命令md('/x/commands/Migrate.MD', '正文')?.name).toBe('Migrate')
  })
})

describe('命令模板展开（AC-35）', () => {
  it('[AC-35] ★ $ARGUMENTS 是整段原文；$1..$9 按空白切词', () => {
    expect(展开命令模板('迁移 $1，参数：$ARGUMENTS', 'a b  c')).toBe('迁移 a，参数：a b  c')
    expect(展开命令模板('$1|$2|$3', 'x y')).toBe('x|y|')
    expect(展开命令模板('$12', 'x y')).toBe('$12\n\nx y') // $12 不是 $1 占位符 ⇒ 走「追加参数」
  })

  it('[AC-35] ★ 单趟替换：$ARGUMENTS 插入值里的 $1/$2 不被二次替换', () => {
    expect(展开命令模板('$ARGUMENTS', 'a $1')).toBe('a $1')
    expect(展开命令模板('$ARGUMENTS', '$2')).toBe('$2')
    expect(展开命令模板('$1', '$2')).toBe('$2')
  })

  it('[AC-35] ★ CRLF 归一化：正文内部不残留 \\r', () => {
    const 命令 = 解析命令md('---\r\ndescription: x\r\n---\r\n第一行\r\n第二行\r\n', 'crlf')
    expect(命令?.prompt).toBe('第一行\n第二行')
  })

  it('[AC-35] ★ 没有占位符但给了参数 ⇒ 追加在末尾；参数里的 $& / $\' 按字面量', () => {
    expect(展开命令模板('做这件事', '额外说明')).toBe('做这件事\n\n额外说明')
    expect(展开命令模板('做这件事', '')).toBe('做这件事')
    expect(展开命令模板('替换：$ARGUMENTS', "a $& b $' c")).toBe("替换：a $& b $' c")
  })

  it('[AC-17] ★ 命名参数：frontmatter `arguments: system` + `$system`/`$ARGUMENTS` 单趟展开', () => {
    const 命令 = 解析命令md('---\ndescription: 迁移\narguments: system\n---\n迁移 $system，全部参数：$ARGUMENTS', 'modernize')
    expect(命令?.arguments).toEqual(['system'])
    expect(展开命令模板(命令!.prompt, 'testplatform --source /tmp/x', 命令!.arguments)).toBe('迁移 testplatform，全部参数：testplatform --source /tmp/x')
    // 未声明命名参数时 $system 原样保留（不误吃）
    expect(展开命令模板('do $system', 'x')).toBe('do $system')
  })
})
