import { createCuaGetAppTool, CuaConsent, parseAllowedApps } from '../packages/core/src/computer-use/cua-driver.ts'

const mod = await import('@trycua/cua-driver')
const sdk = (mod as any).cua_driver_sdk ?? (mod as any).default?.cua_driver_sdk
const driver = sdk.CuaDriver.create(undefined)

async function tryGet(allowed: string[], selector: string) {
  const consent = new CuaConsent(allowed)
  const tool = createCuaGetAppTool(driver as any, consent)
  const out = await tool.run({ selector })
  return { out, granted: (consent as any).granted.size }
}

for (const [label, allowed, sel] of [
  ['empty-allowlist', [], 'Code'],
  ['name', ['Code'], 'Code'],
  ['bundleId', ['com.microsoft.VSCode'], 'com.microsoft.VSCode'],
  ['absPath', ['/Applications/Visual Studio Code.app'], '/Applications/Visual Studio Code.app'],
  ['pid', ['1360'], 'Code'],
] as const) {
  const r = await tryGet(allowed as any, sel as string)
  console.log(label, '=>', r.out.kind, '|', String((r.out as any).message ?? (r.out as any).output).slice(0, 160), '| granted=', r.granted)
}
await driver.close?.()
