const mod = await import('@trycua/cua-driver')
const sdk = mod.cua_driver_sdk ?? mod.default?.cua_driver_sdk
console.log('sdk keys', sdk && Object.keys(sdk))
const factory = sdk?.CuaDriver
if (!factory) process.exit(1)
const d = factory.create(undefined)
const catalog = JSON.parse(await d.listToolsJson())
console.log('tool count', catalog.tools.length)
for (const t of catalog.tools) {
  const props = t.inputSchema?.properties ? Object.keys(t.inputSchema.properties) : []
  const req = t.inputSchema?.required ?? []
  console.log(`${t.name} | ro=${t.annotations?.readOnlyHint} | props=${props.join(',')} | req=${req.join(',')}`)
}
try {
  const r = await d.callTool('list_apps', '{}')
  const sj = typeof r.structuredJson === 'string' ? r.structuredJson : JSON.stringify(r.structuredJson)
  console.log('LIST_APPS_ERR?', r.isError, 'structured=', String(sj).slice(0, 800))
} catch (e) { console.log('LIST_APPS_FAIL', e.message) }
await d.close?.()
