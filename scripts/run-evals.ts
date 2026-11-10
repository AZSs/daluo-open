/**
 * 跑评测用例集（`G8-16`，spec/eval-harness.md）。
 *
 * 为什么是一个脚本而不是 vitest 里的一个测试文件：这条面要能**当回归基线用** —— 改完一件事，跑它，
 * 看 transcript/usage 有没有变；报告要能贴给人看（表），也要能喂给机器（`--json`）。
 * 而 `npm test` 那条路只回答「断言过不过」，不回答「这次跑出来的 transcript 长什么样」。
 *
 * 用法：
 *   node scripts/run-evals.ts --suite eval/suites/core                 # 脚本模式（离线、可复现）
 *   node scripts/run-evals.ts --suite eval/suites/core --json
 *   node scripts/run-evals.ts --suite eval/suites/real --real          # 真模型（本地 spawn `daluo run`）
 *   node scripts/run-evals.ts --suite eval/suites/real --real --ssh ubuntu@1.2.3.4 --env-file ~/.eval.env
 *
 * `--real` 是**进程外**真跑：spawn `daluo run`（本地）或 SSH 到另一台机器（`--ssh`）——
 * 与用户摸到的产品同一个装配。判据（`eval/suites/*.json`）永远留在本地，远端只有工作目录的副本。
 *
 * 退出码：`0` 全过 / `1` 有用例失败 / `2` 闸门自身失效（用例集读不出来 / 一条用例都没有 /
 * `--real` 却连不上 provider —— 显式要真跑却跑不成，不能算通过）。
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 跑用例集 } from './eval/harness.ts'
import { 本地执行器, SSH执行器, type 执行器 } from './eval/executor.ts'

const 参数s = process.argv.slice(2)
const 取值 = (名: string): string | undefined => {
  const i = 参数s.indexOf(名)
  return i >= 0 ? 参数s[i + 1] : undefined
}

/** 真模式缺不得的三个键（`EnvSchema` 里同样是必填——这里先判，好给人话而不是一串 zod 报错）。 */
const 真模式必需键 = ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL'] as const

/**
 * 本地真跑能不能起来：要么 env 三个键齐，要么有 `~/.config/daluo/config.json`
 * （产品自己的凭证落点 —— `daluo run` 会读它，这里是提前给人话，不是自己解析）。
 */
function 本地配置就绪(): boolean {
  if (真模式必需键.every((k) => (process.env[k] ?? '') !== '')) return true
  return existsSync(join(homedir(), '.config', 'daluo', 'config.json'))
}

async function main(): Promise<void> {
  const 套件目录 = resolve(取值('--suite') ?? 'eval/suites/core')
  const 要JSON = 参数s.includes('--json')
  const 要真 = 参数s.includes('--real')
  const ssh主机 = 取值('--ssh')
  if (!existsSync(套件目录)) {
    console.error(`✗ eval：用例集目录不存在：${套件目录}（用 --suite 指一个目录）`)
    process.exit(2)
  }
  let 执行器: 执行器 | undefined
  if (要真) {
    if (ssh主机 !== undefined) {
      const 环境文件 = 取值('--env-file')
      if (环境文件 === undefined) {
        console.error('✗ eval --real --ssh：还要给 --env-file <本地 env 文件>（远端要 LLM 凭证，而 ~/.config/daluo 只在本机）')
        process.exit(2)
      }
      if (!existsSync(环境文件)) {
        console.error(`✗ eval --real --ssh：env 文件不存在：${环境文件}`)
        process.exit(2)
      }
      执行器 = SSH执行器({
        主机: ssh主机,
        二进制: 取值('--daluo') ?? 'daluo',
        环境文件: resolve(环境文件),
        ...(取值('--remote-root') !== undefined ? { 远端根: 取值('--remote-root') as string } : {}),
      })
    } else {
      const 命令 = 取值('--daluo')
      执行器 = 本地执行器(命令 !== undefined ? { 命令: [命令] } : {})
      if (!本地配置就绪()) {
        console.error('✗ eval --real：本机没有 LLM 凭证 —— 要么给 DALUO_LLM_BASE_URL / _API_KEY / _MODEL，要么跑 `daluo` 配一次（写到 ~/.config/daluo/config.json）')
        process.exit(2)
      }
    }
  }
  let 报告
  try {
    报告 = await 跑用例集(套件目录, {
      ...(执行器 !== undefined ? { 执行器 } : {}),
      ...(要JSON ? {} : { on结果: (r) => process.stderr.write(`  ${r.ok ? '✓' : '✗'} ${r.name}\n`) }),
    })
  } catch (error) {
    console.error(`✗ eval：用例集跑不起来（装载阶段就出错）——${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (要JSON) {
    // stdout 只出 JSON（非交互 stdout 卫生，spec/cli-stdout-guard.md 的同一条纪律）
    console.log(JSON.stringify({ ...报告, 执行器: 执行器?.名称 ?? '进程内（脚本化模型）' }, null, 2))
  } else {
    const 行 = (s: string): void => console.log(s)
    行(`评测用例集：${报告.suite}（${报告.结果s.length} 条）`)
    行(`执行器：${执行器?.名称 ?? '进程内（脚本化模型）'}`)
    for (const r of 报告.结果s) {
      行(`- ${r.ok ? '过' : '失败'}  ${r.name}`)
      行(`      usage：requests ${r.usage.requests}（有账 ${r.usage.withUsage}）/ prompt ${r.usage.promptTokens} / completion ${r.usage.completionTokens}` +
        `${r.usage.cachedTokens !== undefined ? ` / cached ${r.usage.cachedTokens}` : ''}；提示规模 ${r.提示规模} token` +
        // 产品自评与用例判据是两件事：`daluo run` 退非 0（如 verification-missing）不判红 ——
        // 但要把这个数摆出来，否则「产品说没完成、用例说完成了」这件事没人看得见。
        `${r.退出码 !== undefined ? `；daluo 退出码 ${r.退出码}${r.退出码 === 0 ? '' : '（产品自评未完成，不参与判过）'}` : ''}`)
      for (const f of r.失败) 行(`      ✗ ${f}`)
    }
    行(`合计：过 ${报告.passed} / 失败 ${报告.failed}`)
  }
  process.exit(报告.failed === 0 ? 0 : 1)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
