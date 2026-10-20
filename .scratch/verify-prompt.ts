import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { COMPUTER_USE_PROMPT, assembleSystemPrompt } from '../packages/core/src/agent/system-prompt.ts'

const upSrc = readFileSync('.scratch/upstream-guidance.ts', 'utf8')
const mk = 'export const GUIDANCE = '
const i = upSrc.indexOf(mk)
const s = i + mk.length
let j = s + 1
while (j < upSrc.length) { if (upSrc[j] === '\\') { j += 2; continue } if (upSrc[j] === '`') break; j++ }
const upstream = new Function('return ' + upSrc.slice(s, j + 1))() as string
const idx = COMPUTER_USE_PROMPT.indexOf('\n\n')
const prefix = COMPUTER_USE_PROMPT.slice(0, idx)
const body = COMPUTER_USE_PROMPT.slice(idx + 2)
assert.equal(body, upstream)
assert.equal(prefix.split('\n').length, 1)
assert.ok(assembleSystemPrompt({ computerUse: true }).includes(COMPUTER_USE_PROMPT))
assert.ok(!assembleSystemPrompt({}).includes('Use cua with method getCapabilities'))
console.log('module-level prompt checks: OK; body chars', body.length)
