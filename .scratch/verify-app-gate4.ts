import { createCuaGetAppTool, cuaTools, CuaConsent, type CuaToolDecl, type CuaDriverLike } from '../packages/core/src/computer-use/cua-driver.ts'
const mod = await import('@trycua/cua-driver')
const sdk = (mod as any).cua_driver_sdk ?? (mod as any).default?.cua_driver_sdk
const real = sdk.CuaDriver.create(undefined)
const calls: { name: string; args: string }[] = []
const stub: CuaDriverLike = {
  listToolsJson: async () => JSON.stringify({ tools: [] }),
  callTool: async (name: string, args: string) => { calls.push({ name, args }); return { text: 'called' } },
}
const DECLS: CuaToolDecl[] = [{ name: 'click', inputSchema: { type: 'object', properties: {} } }]
for (const sel of ['Calculator', 'TextEdit']) {
  const consent = new CuaConsent([sel])
  const get = createCuaGetAppTool(real as any, consent)
  const out = await get.run({ selector: sel })
  console.log(sel, '=>', out.kind, '|', String((out as any).output ?? (out as any).message))
  const click = cuaTools(stub, DECLS, {}, consent)[0]!
  const r = await click.run({ pid: 0, x: 1, y: 1 })
  console.log('  click pid0 =>', r.kind, JSON.stringify(calls.at(-1) ?? null))
}
await real.close?.()
