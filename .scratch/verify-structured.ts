import assert from 'node:assert/strict'
import { outcomeOfResult } from '../packages/core/src/computer-use/cua-driver.ts'

const out = (r: Parameters<typeof outcomeOfResult>[0]) => {
  const o = outcomeOfResult(r, {})
  return String((o as { output?: unknown }).output ?? (o as { message?: unknown }).message)
}
for (const v of [{ snapshotId: 's1', windowId: 7, dispatched: true, verified: false, n: 0 }, null, 0, false, '', [], 'str']) {
  assert.ok(out({ text: 't', structuredJson: v }).includes(`结构化结果：${JSON.stringify(v)}`), `missing ${JSON.stringify(v)}`)
}
assert.ok(!out({ text: 't' }).includes('结构化结果'), 'undefined should not emit')
assert.ok(out({ text: 't', structuredJson: { a: 1 }, isError: true }).includes('"a":1'), 'isError path must keep structuredJson')
assert.equal(outcomeOfResult({ text: 't', structuredJson: { a: 1 }, isError: true }, {}).kind, 'error')
console.log('structuredJson edge cases: OK')
