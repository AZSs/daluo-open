/**
 * 生成「运行期认识的旋钮名」清单（issue #45）：`npm run knobs:export`。
 *
 * **为什么需要一份生成物**：产品对**写错名字**（拼写 / 大小写 / 旧版本旋钮）的 `DALUO_*` 一律静默忽略——
 * 进程照常跑完，只有「行为没变」这一条线索。外部评测平台实踩过：候选配置设了
 * `DALUO_TOOL_RESULT_MAX_CHARS=8000`，但镜像里是旧 bundle（不含该旋钮）⇒ 三次 candidate 的读数
 * 被归因给一个**从未生效的配置**。启动期要能对比「环境里出现的 `DALUO_*`」与「当前版本认识的旋钮」。
 *
 * **单一来源不变**：真源仍是 `scripts/config-registry.ts`（`check:config` 的真相），但它不在 bundle 里
 * ⇒ 构建期把它**写出来**，运行期只读生成物；`check:config` 逐字节比对生成物与注册表，
 * 改完注册表忘了重跑本命令 ⇒ 闸红（同 `schema/settings.schema.json` 的 `G10-38` 范式）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { 旋钮们 } from './config-registry.ts'

/** 生成物落点（仓根相对路径；闸按同一个路径比对）。 */
export const KNOB_NAMES_PATH = 'packages/core/src/config/knob-names.generated.ts'

/** 规范化序列化（导出器与闸共用一份，免得「格式不同」被当成「内容不同」）。 */
export function 序列化(): string {
  const 名们 = 旋钮们.map((k) => k.名).sort()
  return [
    '/**',
    ' * 自动生成，勿手改：`npm run knobs:export`（真源 `scripts/config-registry.ts`）。',
    ' *',
    ' * 运行期要知道「当前版本认识哪些 `DALUO_*` 旋钮」——注册表是**构建期**脚本、不进 bundle，',
    ' * 于是这里放一份生成物；`check:config` 逐字节比对它与注册表，漂了即红',
    ' * （同 `schema/settings.schema.json`）。用途见 `packages/core/src/config/unknown-knobs.ts`（issue #45）。',
    ' */',
    'export const 已知旋钮名: readonly string[] = [',
    ...名们.map((n) => `  '${n}',`),
    ']',
    '',
  ].join('\n')
}

function main(): void {
  const 文件 = join(process.cwd(), KNOB_NAMES_PATH)
  mkdirSync(dirname(文件), { recursive: true })
  writeFileSync(文件, 序列化(), 'utf8')
  console.log(`✓ 已写出 ${KNOB_NAMES_PATH}（来源：scripts/config-registry.ts，改注册表后重跑本命令）`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('export-knob-names.ts')) main()
