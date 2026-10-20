import { createCuaGetAppTool, cuaTools, CuaConsent, createComputerUseAssembly, type CuaToolDecl, type CuaDriverLike } from '../packages/core/src/computer-use/cua-driver.ts'
const mod = await import('@trycua/cua-driver')
const sdk = (mod as any).cua_driver_sdk ?? (mod as any).default?.cua_driver_sdk
const real = sdk.CuaDriver.create(undefined)
const calls: string[] = []
const stub: CuaDriverLike = { listToolsJson: async () => '{"tools":[]}', callTool: async (n, a) => { calls.push(`${n} ${a}`); return { text: 'called' } } }
const DECLS: CuaToolDecl[] = [{ name: 'click', inputSchema: { type: 'object', properties: {} } }]
const consent = new CuaConsent(['Code'])
const out = await createCuaGetAppTool(real as any, consent).run({ selector: 'Code' })
console.log('get_app Code:', out.kind, String((out as any).output))
const click = cuaTools(stub, DECLS, {}, consent)[0]!
console.log('click granted pid:', (await click.run({ pid: 1360, x: 1 })).kind, calls.at(-1))
console.log('click other pid:', (await click.run({ pid: 9999, x: 1 })).kind)
await real.close?.()
const a = await createComputerUseAssembly({ env: { DALUO_COMPUTER_USE: 'cua-driver' } })
const launch = a!.tools.find((t) => t.name.endsWith('__launch_app'))!
console.log('launch_app (empty allowlist):', (await launch.run({ bundle_id: 'com.apple.Safari' })).kind)
const page = a!.tools.find((t) => t.name.endsWith('__page'))!
console.log('page (no pid):', (await page.run({ action: 'list' })).kind)
await a!.close()
