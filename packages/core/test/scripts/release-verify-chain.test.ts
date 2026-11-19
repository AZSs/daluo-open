import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 发布验收链（若存对比吸收 `P0-9`）：**装包冒烟必须在必跑清单里**。
 *
 * 判据盯的是「链」而不是某次运行结果：`verify-install.ts --smoke` 真跑一次要联网装包（几十秒），
 * 不适合进每次提交；但「它还在链上 / `--smoke` 没被摘掉 / 三件冒烟没被删」可以在这里**每次提交**都判。
 * 真正的冒烟由 `release:verify` 负责（`npm run verify:install` → `scripts/verify-install.ts --smoke`）。
 */
const 根 = join(import.meta.dirname, '..', '..', '..', '..')
const 包 = JSON.parse(readFileSync(join(根, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
const 冒烟源 = readFileSync(join(根, 'scripts', 'verify-install.ts'), 'utf8')

describe('发布验收链：装包冒烟在必跑清单里', () => {
  it('release:verify 串了 verify:install', () => {
    expect(包.scripts['release:verify']).toContain('npm run verify:install')
  })

  it('verify:install 传 --smoke（不是只验「能包出来」）', () => {
    expect(包.scripts['verify:install']).toContain('scripts/verify-install.ts')
    expect(包.scripts['verify:install']).toContain('--smoke')
  })

  it('★ 三件冒烟还在：--version / doctor / 脚本化会话（真 CLI + 假模型 + 真落盘）', () => {
    expect(冒烟源, '--version 断言').toContain("'--version'")
    expect(冒烟源, 'doctor 断言').toContain("'doctor'")
    expect(冒烟源, '结构化会话断言').toContain("'--output-format', 'json'")
    expect(冒烟源, 'mock LLM 夹具').toContain('mock-llm.mjs')
    expect(冒烟源, '会话日志落盘断言').toContain('message/assistant')
  })
})
