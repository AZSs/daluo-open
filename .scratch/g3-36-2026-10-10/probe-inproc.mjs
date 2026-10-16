import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join, relative } from 'node:path'
import { readdirSync, statSync } from 'node:fs'
const roots=['packages/core/src','packages/server/src','packages/cli/src','packages/protocol/src']
const files=[]
const walk=(d)=>{for(const n of readdirSync(d)){const f=join(d,n); if(statSync(f).isDirectory())walk(f); else if(f.endsWith('.ts'))files.push(f)}}
roots.forEach(walk)
const names='[A-Za-z_$\\u4e00-\\u9fa5][\\w$\\u4e00-\\u9fa5]*'
const ctr=new RegExp(`^(?:export\\s+)?const\\s+(${names})\\s*(?::[^=]+)?=\\s*new\\s+(Map|Set|WeakMap|WeakSet)\\b`)
let all=[],mut=[]
for(const f of files){const src=readFileSync(f,'utf8'); for(const L of src.split('\n')){const m=ctr.exec(L); if(!m)continue
  all.push(`${f}:${m[2]} ${m[1]}`)
  const n=m[1].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  if(new RegExp(`(?<![\\w$\\u4e00-\\u9fa5])${n}\\.(add|delete|set|clear)\\s*\\(`).test(src)||new RegExp(`(?<![\\w$\\u4e00-\\u9fa5])${n}\\s*\\[`).test(src)) mut.push(`${f}:${m[2]} ${m[1]}`)
}}
console.log('第一方模块级容器 总数:',all.length,' 被改写=',mut.length,' 不可变=',all.length-mut.length)
console.log('被改写:'); mut.forEach(x=>console.log('  '+x))
