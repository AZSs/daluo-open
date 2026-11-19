/**
 * **基准归档闸**（`P1-o`，spec/eval-harness.md 演进）：`docs/benchmark/results/*.json` 必须带齐
 * 可复算的口径字段（case/score/ok/model/trials/timeoutMs/format/suite/generatedAt）。
 *
 * 缺口（研究结论）：本仓有真跑过的外部 benchmark，但结果只散在 `.scratch` 与 spec 叙述里——
 * 「跑过」与「拿得出、别人能复算」是两件事。若存把 89 题逐题产物与口径一起发；本仓补**归档格式 +
 * 口径字段 + 闸**，避免出现一份「只有分数、没有模型/试次/超时口径」的不可复算成绩单。
 *
 * 判据（全部可机械复核）：每个 `docs/benchmark/results/*.json` 过 `archiveFieldProblems`；
 * 至少 1 份归档（空集上的通过不是检查通过）；README 存在且点名如何复现。
 * 退出码：0 通过 / 1 有不合口径的归档 / 2 闸自身失效（目录/README 缺失、JSON 读不出来、份数低于下限）。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { archiveFieldProblems } from './eval/archive.ts'

const 仓根 = process.cwd()
const 目录 = join(仓根, 'docs', 'benchmark')
const 归档目录 = join(目录, 'results')
const README = join(目录, 'README.md')
/** 至少一份归档（空集不是检查通过）。 */
export const MIN_归档 = 1

function main(): void {
  // 目录/README 缺失 = 闸没有受检面（exit 2，不是「通过」）
  try {
    if (!statSync(README).isFile()) throw new Error('README.md 不是文件')
  } catch (error) {
    console.error(`✗ check:benchmark 失效：docs/benchmark/README.md 不存在（${error instanceof Error ? error.message : String(error)}）——成绩单必须先讲清口径`)
    process.exit(2)
  }
  let 文件们: string[]
  try {
    文件们 = readdirSync(归档目录).filter((n) => n.endsWith('.json')).sort()
  } catch (error) {
    console.error(`✗ check:benchmark 失效：归档目录不存在（${归档目录}）：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (文件们.length < MIN_归档) {
    console.error(`✗ check:benchmark 失效：归档 ${文件们.length} 份，低于下限 ${MIN_归档}——空集上的通过不是检查通过`)
    process.exit(2)
  }
  const 问题们: string[] = []
  for (const 名 of 文件们) {
    let 原始: unknown
    try {
      原始 = JSON.parse(readFileSync(join(归档目录, 名), 'utf8'))
    } catch (error) {
      问题们.push(`${名}：JSON 读不出来——${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    for (const p of archiveFieldProblems(原始)) 问题们.push(`${名}：${p}`)
  }
  if (问题们.length > 0) {
    console.error(`✗ 基准归档有 ${问题们.length} 处口径问题（成绩单不可复算）：`)
    for (const p of 问题们.slice(0, 40)) console.error(`  ${p}`)
    process.exit(1)
  }
  console.log(`✓ 基准归档闸通过：${文件们.length} 份归档，口径字段齐全（case/score/ok/model/trials/timeoutMs/format/suite/generatedAt + 每任务 cache 与汇总 cache）`)
}

if (process.argv[1] !== undefined) main()
