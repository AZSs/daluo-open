/**
 * 人格入口（`--persona <file>`，spec/system-prompt.md 人格节）：chat / run 两入口共用。
 *
 * 读一次整份身份文本，作为 `coreSystem` 交给 runner（system 首段替换缺省「你是编程 agent」）。
 * **三种情况都 fail loud**、不静默退回缺省身份：缺值（`--persona` 后没跟值，调用方用
 * `missingValueError` 报）、文件不存在、文件为空。
 * 「空人格」尤其不能放过：模型会收到一份没有身份的 system 首段，行为不可预期——
 * 悄悄退回编程 agent 人格比报错更难查。
 */
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { CliUsageError } from './errors.ts'

export function readPersona(file: string, cwd: string): string {
  const path = isAbsolute(file) ? file : resolve(cwd, file)
  if (!existsSync(path)) throw new CliUsageError(`--persona 文件不存在：${path}`)
  const text = readFileSync(path, 'utf8').trim()
  if (text === '') throw new CliUsageError(`--persona 文件为空：${path}（空人格会让模型失去身份，拒绝静默降级）`)
  return text
}
