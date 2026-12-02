import { describe, expect, it } from 'vitest'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSkillTool } from '../../src/agent/tools/skill.ts'
import { BundledSkillProvider } from '../../src/skill/bundled-provider.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import {
  SKILL_INTERPOLATION_MAX_OUTPUT_CHARS,
  插值命令,
  替换技能变量,
  type SkillCommandResult,
} from '../../src/skill/interpolate.ts'

/**
 * 正文替换（`spec/builtin-skills.md` AC-6 / AC-7 / AC-8）。
 *
 * 三条判据的实质：**只替换该替换的**（代码块里的示例不能变成命令）、**失败要说话**（不能静默读成空输出）、
 * **变量要有确定落点**（`${DALUO_SKILL_DIR}` 指向技能目录，不是工作目录）。
 */

const 成功 = (stdout: string, code = 0): SkillCommandResult => ({ code, stdout, stderr: '' })

describe('插值（AC-6）', () => {
  it('[AC-6] 行首 !`cmd` 被替换成输出；围栏代码块内原样保留且不执行', async () => {
    const 执行: string[] = []
    const exec = async (cmd: string): Promise<SkillCommandResult> => {
      执行.push(cmd)
      return 成功(cmd === 'echo hi' ? 'hi\n' : '其他')
    }
    const 正文 = ['开头', '  !`echo hi`  ', '```bash', '!`echo 别执行我`', '```', '结尾'].join('\n')

    const 出 = await 插值命令(正文, exec)
    expect(出).toContain('hi')
    expect(出).not.toContain('!`echo hi`')
    expect(出).toContain('!`echo 别执行我`') // 围栏内原样
    expect(执行).toEqual(['echo hi']) // 只执行了一次
  })

  it('没有执行器时不执行、不改写（core 不自己 spawn）', async () => {
    const 正文 = '!`rm -rf /tmp/x`'
    expect(await 插值命令(正文, undefined)).toBe(正文)
  })
})

describe('失败与截断（AC-7）', () => {
  it('[AC-7] 非 0 退出码保留命令行并附 [命令失败：…]', async () => {
    const exec = async (): Promise<SkillCommandResult> => ({ code: 2, stdout: '', stderr: '权限不足\n多余行' })
    const 出 = await 插值命令('!`false`', exec)
    expect(出).toContain('!`false`')
    expect(出).toContain('[命令失败：退出码 2：权限不足]')
    expect(出).not.toContain('多余行')
  })

  it('[AC-7] 执行器报错（权限拒绝/超时）附 [未执行：…]', async () => {
    const exec = async (): Promise<SkillCommandResult> => ({ code: 0, stdout: '', stderr: '', error: '权限未授予' })
    const 出 = await 插值命令('!`git push`', exec)
    expect(出).toContain('!`git push`')
    expect(出).toContain('[未执行：权限未授予]')
  })

  it('[AC-7] 输出超上限被截断并标注', async () => {
    const exec = async (): Promise<SkillCommandResult> => 成功('x'.repeat(SKILL_INTERPOLATION_MAX_OUTPUT_CHARS + 50))
    const 出 = await 插值命令('!`big`', exec)
    expect(出).toContain('[输出已截断')
    expect(出.length).toBeLessThan(SKILL_INTERPOLATION_MAX_OUTPUT_CHARS + 200)
  })
})

describe('变量替换（AC-8）', () => {
  it('[AC-8] ${DALUO_SKILL_DIR} 替换成技能目录绝对路径', () => {
    const 出 = 替换技能变量('见 ${DALUO_SKILL_DIR}/examples/cli.md 与 ${DALUO_SKILL_DIR}/x', '/opt/skills/verify')
    expect(出).toBe('见 /opt/skills/verify/examples/cli.md 与 /opt/skills/verify/x')
  })

  it('没有资源目录时保留字面（不编一个不存在的路径）', () => {
    expect(替换技能变量('${DALUO_SKILL_DIR}/x', undefined)).toBe('${DALUO_SKILL_DIR}/x')
  })
})

describe('经技能加载链路（AC-6 / AC-8 端到端）', () => {
  it('[AC-6] createSkillTool + runtime.exec：正文里的命令被替换，目录占位换成 resourceBase', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-interp-'))
    try {
      const registry = new SkillRegistry({ warn: () => {} })
      registry.registerProvider(
        new BundledSkillProvider({
          sources: [
            {
              name: 'demo',
              skillMd: '---\nname: demo\ndescription: 演示\n---\n!`echo hi`\n见 ${DALUO_SKILL_DIR}/x.md',
              dir: '/opt/skills/demo',
            },
          ],
        }),
      )
      await registry.list({ cwd })
      const tool = createSkillTool({
        registry,
        cwd,
        runtime: { exec: async () => ({ code: 0, stdout: 'hi', stderr: '' }) },
      })
      const 结果 = await tool.run({ name: 'demo' })
      const 文本 = JSON.stringify(结果)
      expect(文本).toContain('hi')
      expect(文本).not.toContain('!`echo hi`')
      expect(文本).toContain('/opt/skills/demo/x.md')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
