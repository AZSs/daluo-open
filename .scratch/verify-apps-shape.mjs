const mod = await import('@trycua/cua-driver')
const sdk = mod.cua_driver_sdk ?? mod.default?.cua_driver_sdk
const d = sdk.CuaDriver.create(undefined)
const r = await d.callTool('list_apps','{}')
const parsed = JSON.parse(r.structuredJson)
console.log('count', parsed.apps.length, 'all running?', parsed.apps.every((a)=>a.running===true))
console.log(JSON.stringify(parsed.apps.map((a)=>[a.name,a.pid,a.running])))
await d.close?.()
