import { readFileSync } from 'node:fs'
const src = readFileSync('packages/core/src/agent/system-prompt.ts','utf8')
const m = src.match(/export const COMPUTER_USE_PROMPT = `([\s\S]*?)`\n\n/)
if(!m){ console.log('NOT FOUND'); process.exit(1) }
const prefix = readFileSync('packages/core/src/agent/tools/names.ts','utf8').match(/CUA_TOOL_PREFIX = '([^']+)'/)[1]
let body = m[1].replace(/\$\{CUA_TOOL_PREFIX\}/g, prefix)
const idx = body.indexOf('Use cua with method getCapabilities')
console.log('RAW LEN', body.length, 'headerIdx', idx, 'prefix', prefix)
console.log('HEADER >>>', body.slice(0, idx))
const guidance = body.slice(idx).trim()
const upSrc = readFileSync('../deepseek-harness/packages/experimental/cua-macos/src/guidance.ts','utf8')
const gm = upSrc.match(/GUIDANCE\s*=\s*`([\s\S]*?)`/)
console.log('upstream GUIDANCE extracted:', !!gm)
const norm = s => s.replace(/\r/g,'').replace(/[ \t]+$/gm,'').replace(/\s+/g,' ').trim()
const up = gm ? gm[1] : readFileSync('.scratch/verify-upstream-guidance.txt','utf8')
console.log('norm-equal:', norm(guidance) === norm(up), 'lens', norm(guidance).length, norm(up).length)
if (norm(guidance) !== norm(up)) {
  const a = norm(guidance), b = norm(up)
  let i=0; while(i<Math.min(a.length,b.length) && a[i]===b[i]) i++
  console.log('first diff at', i)
  console.log('OURS :', JSON.stringify(a.slice(Math.max(0,i-80), i+220)))
  console.log('UPSTR:', JSON.stringify(b.slice(Math.max(0,i-80), i+220)))
}
