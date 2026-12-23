// Whole devices for tests: identity, local network and routing, with a small web server as the DSH.
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import http from 'node:http'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes,randomInt} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {loadIdentity} from '../plugin/identity.js'
import {createLink} from '../plugin/link.js'
import {createLan} from '../plugin/lan.js'
import {readCatalog} from '../plugin/catalog.js'
const loopback=()=>[{family:'IPv4',address:'127.0.0.1',netmask:'255.0.0.0',cidr:'127.0.0.1/8'}]
export async function until(what,check,seconds=15){
  for(let i=0;i<seconds*50;i++){const v=await check();if(v)return v;await sleep(20)}
  assert.fail('timeout: '+what)
}
export const freePort=()=>randomInt(20000,45000)
export async function device(t,name,{port,dir,lan=true,graceMs,deaf}={}){
  if(!dir){dir=mkdtempSync(join(tmpdir(),'dslink-device-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))}
  const me=loadIdentity(dir),seen=[],pinned=[]
  const web=http.createServer((req,res)=>{
    const source=link.source(req.headers['x-dsh-link'])
    seen.push({url:req.url,source})
    if(!source)return res.writeHead(403).end()
    if(req.url==='/api/dsh-link')return res.end(JSON.stringify({workspaces:[{id:'w',title:name+' SECRET-TITLE',path:'/'+name,sessions:[]}]}))
    if(req.url==='/big')return res.end(Buffer.alloc(9e6,name))
    let body=''
    req.on('data',b=>{body+=b}).on('end',()=>res.end(name+':'+body))
  })
  web.on('upgrade',(req,s)=>{
    if(!link.source(req.headers['x-dsh-link']))return s.destroy()
    s.on('error',()=>{}).write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    s.on('data',b=>s.write(name+' echo '+b))
  })
  web.listen(0,'127.0.0.1')
  await once(web,'listening')
  const left=[]
  const link=createLink({me,localPort:()=>web.address().port,onLeave:id=>left.push(id),savePins:p=>pinned.push(p),graceMs})
  let net
  if(lan){
    net=createLan({dir,me,name,port,interfaces:deaf?()=>[]:loopback,changed:()=>link.changed(),incoming:link.incoming('lan')})
    link.useLan(net)
  }
  let open=true
  const stop=()=>{if(open){open=false;link.close();web.closeAllConnections();web.close()}}
  t.after(stop)
  return {name,dir,me,link,lan:net,seen,left,pinned,stop,
    hosts:()=>link.status().hosts.map(h=>h.name).sort().join(),
    title:async to=>(await link.catalog(to))[0].title,
    // What the embedded browser window would do, through the one-use link.
    async browser(to){
      const u=new URL(await link.open(to))
      const call=(path,{method='GET',body,headers={}}={})=>new Promise((resolve,reject)=>{
        const req=http.request({host:'127.0.0.1',port:u.port,path,method,headers:{host:u.host,origin:u.origin,...headers}},async res=>{
          const parts=[];try{for await(const b of res)parts.push(b);resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)})}catch(e){reject(e)}
        })
        req.on('error',reject).on('upgrade',(res,s)=>resolve({status:101,socket:s}))
        req.end(body)
      })
      const login=await call('/_link',{method:'POST',headers:{'x-ticket':u.hash.slice(1)}})
      const cookie=login.headers['set-cookie'][0].split(';')[0]
      return (path,o={})=>call(path,{...o,headers:{cookie,...o.headers}})
    }}
}
