const mod = await import('@trycua/cua-driver'); const sdk=(mod as any).cua_driver_sdk
const d = sdk.CuaDriver.create(undefined)
const r = await d.callTool('list_apps','{}')
const parsed = JSON.parse(r.structuredJson)
console.log('app count', parsed.apps.length)
console.log('running flags', JSON.stringify(parsed.apps.map((a:any)=>[a.name,a.running,a.pid])))
console.log('keys', Object.keys(parsed.apps[0]))
await d.close?.()
