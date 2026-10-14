/**
 * 生成 `settings.json` 的机器可读 schema（`G10-38`）：`npm run schema:export`。
 *
 * **为什么是一个脚本而不是手写文件**：手写会与运行时漂开。单一来源是
 * `packages/core/src/settings/settings-schema.ts` 的 `设置项们`；本脚本只是把它**写出来**，
 * 而 `check:config` 闸负责**逐字节比对**生成物与仓里那份（漂了即红）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { 设置Schema } from '../packages/core/src/settings/settings-schema.ts'

/** schema 落点（仓根相对路径；闸按同一个路径比对）。 */
export const SCHEMA_PATH = 'schema/settings.schema.json'

/** 规范化序列化（闸与导出器共用一份，免得「格式不同」被当成「内容不同」）。 */
export function 序列化(): string {
  return `${JSON.stringify(设置Schema(), null, 2)}\n`
}

function main(): void {
  const 文件 = join(process.cwd(), SCHEMA_PATH)
  mkdirSync(dirname(文件), { recursive: true })
  writeFileSync(文件, 序列化(), 'utf8')
  console.log(`✓ 已写出 ${SCHEMA_PATH}（来源：packages/core/src/settings/settings-schema.ts，改注册表后重跑本命令）`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('export-settings-schema.ts')) main()
