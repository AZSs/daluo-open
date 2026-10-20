const mod = await import('@trycua/cua-driver')
const drv = await mod.CuaDriver.create()
const dir = JSON.parse(await drv.listToolsJson())
const withRel = [], withHover = dir.tools.filter(t=>/hover/i.test(t.name))
for (const t of dir.tools) {
  const props = Object.keys(t.inputSchema?.properties ?? {})
  if (props.includes('relative')) withRel.push(t.name)
}
console.log('tools with relative prop:', JSON.stringify(withRel))
console.log('hover tools:', JSON.stringify(withHover.map(t=>t.name)))
console.log('getCapabilities present:', dir.tools.some(t=>/capab/i.test(t.name)))
console.log('from_zoom tools:', JSON.stringify(dir.tools.filter(t=>Object.keys(t.inputSchema?.properties??{}).includes('from_zoom')).map(t=>t.name)))
console.log('get_window_state required:', JSON.stringify(dir.tools.find(t=>t.name==='get_window_state')?.inputSchema?.required))
await drv.close?.()
