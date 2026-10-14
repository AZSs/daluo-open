/**
 * 跑评测用例集（`G8-16`，spec/eval-harness.md）。
 *
 * 为什么是一个脚本而不是 vitest 里的一个测试文件：这条面要能**当回归基线用** —— 改完一件事，跑它，
 * 看 transcript/usage 有没有变；报告要能贴给人看（表），也要能喂给机器（`--json`）。
 * 而 `npm test` 那条路只回答「断言过不过」，不回答「这次跑出来的 transcript 长什么样」。
 *
 * 用法：
 *   node scripts/run-evals.ts --suite eval/suites/core
 *   node scripts/run-evals.ts --suite eval/suites/core --json
 * 退出码：`0` 全过 / `1` 有用例失败 / `2` 闸门自身失效（用例集读不出来 / 一条用例都没有）。
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 跑用例集 } from '../packages/core/src/eval/harness.ts'

const 参数s = process.argv.slice(2)
const 取值 = (名: string): string | undefined => {
  const i = 参数s.indexOf(名)
  return i >= 0 ? 参数s[i + 1] : undefined
}

async function main(): Promise<void> {
  const 套件目录 = resolve(取值('--suite') ?? 'eval/suites/core')
  const 要JSON = 参数s.includes('--json')
  if (!existsSync(套件目录)) {
    console.error(`✗ eval：用例集目录不存在：${套件目录}（用 --suite 指一个目录）`)
    process.exit(2)
  }
  let 报告
  try {
    报告 = await 跑用例集(套件目录, {
      ...(要JSON ? {} : { on结果: (r) => process.stderr.write(`  ${r.ok ? '✓' : '✗'} ${r.name}\n`) }),
    })
  } catch (error) {
    console.error(`✗ eval：用例集跑不起来（装载阶段就出错）——${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (要JSON) {
    // stdout 只出 JSON（非交互 stdout 卫生，spec/cli-stdout-guard.md 的同一条纪律）
    console.log(JSON.stringify(报告, null, 2))
  } else {
    const 行 = (s: string): void => console.log(s)
    行(`评测用例集：${报告.suite}（${报告.结果s.length} 条）`)
    for (const r of 报告.结果s) {
      行(`- ${r.ok ? '过' : '失败'}  ${r.name}`)
      行(`      usage：requests ${r.usage.requests}（有账 ${r.usage.withUsage}）/ prompt ${r.usage.promptTokens} / completion ${r.usage.completionTokens}` +
        `${r.usage.cachedTokens !== undefined ? ` / cached ${r.usage.cachedTokens}` : ''}；提示规模 ${r.提示规模} token`)
      for (const f of r.失败) 行(`      ✗ ${f}`)
    }
    行(`合计：过 ${报告.passed} / 失败 ${报告.failed}`)
  }
  process.exit(报告.failed === 0 ? 0 : 1)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
