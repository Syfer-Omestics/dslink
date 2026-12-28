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
import {nameBook} from '../plugin/names.js'
import {readCatalog,sessionChanges} from '../plugin/catalog.js'
import {PREVIEW,previewHost,previewSettings,previewViewer} from '../plugin/preview.js'
const loopback=()=>[{family:'IPv4',address:'127.0.0.1',netmask:'255.0.0.0',cidr:'127.0.0.1/8'}]
export async function until(what,check,seconds=15){
  for(let i=0;i<seconds*50;i++){const v=await check();if(v)return v;await sleep(20)}
  assert.fail('timeout: '+what)
}
export const freePort=()=>randomInt(20000,45000)
export const SESSION='session-00000000-0000-0000-0000-000000000001',PAGE='http://127.0.0.1:9'
export async function device(t,name,{port,dir,lan=true,graceMs,deaf,limits,capabilities=[PREVIEW],sessions,hasSession=async id=>id===SESSION,nameless}={}){
  const made=!dir
  if(made)dir=mkdtempSync(join(tmpdir(),'dslink-device-'))
  const me=loadIdentity(dir),seen=[],pinned=[]
  const web=http.createServer((req,res)=>{
    const source=link.source(req.headers['x-dsh-link'])
    seen.push({url:req.url,source})
    if(!source)return res.writeHead(403).end()
    if(req.url==='/big')return res.end(Buffer.alloc(9e6,name))
    let body=''
    req.on('data',b=>{body+=b}).on('end',async()=>res.end(self.leave&&body.includes('"ssh.leave"')?JSON.stringify(await self.leave(source)):req.url!=='/api/dsh-link'?name+':'+body:
      JSON.stringify(sessions&&JSON.parse(body).op==='sessions'?sessionChanges(sessions,JSON.parse(body).known):JSON.parse(body).op==='about'?{dsh:'1',dslink:'1',capabilities}:{workspaces:[{id:'w',title:name+' SECRET-TITLE',path:'/'+name,sessions:[]}]})))
  })
  web.on('upgrade',(req,s)=>{
    if(!link.source(req.headers['x-dsh-link']))return s.destroy()
    s.on('error',()=>{}).write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    s.on('data',b=>s.write(name+' echo '+b))
  })
  web.listen(0,'127.0.0.1')
  await once(web,'listening')
  const left=[]
  const settings=previewSettings(join(dir,'preview.json')),homes=new Map()
  const shows=previewHost({settings,hasSession,nameOf:v=>link.visitorName(v),ports:async()=>[web.address().port,...await link.ports()],limits})
  const views=previewViewer({hold:to=>link.hold(to),about:to=>link.about(to),homeOf:id=>homes.get(id),limits})
  // `nameless` is a device from before devices told each other their names.
  const book=nameless?undefined:nameBook(join(dir,'names.json'),name)
  const link=createLink({me,names:book,localPort:()=>web.address().port,onLeave:id=>left.push(id),savePins:p=>pinned.push(p),graceMs,preview:shows.incoming})
  let net
  if(lan){
    net=createLan({dir,me,name:book?.own()||name,port,interfaces:deaf?()=>[]:loopback,changed:()=>link.changed(),incoming:link.incoming('lan')})
    link.useLan(net)
  }
  let open=true
  const stop=()=>{if(open){open=false;views.stop();shows.close();link.close();web.closeAllConnections();web.close()}}
  // Stopped first and removed last: a name that was just learned may still be on its way to the disk.
  t.after(async()=>{stop();await book?.settled();if(made)rmSync(dir,{recursive:true,force:true,maxRetries:5})})
  const self={name,dir,me,link,book,async rename(to){const next=await book.rename(to);net?.rename(next);link.renamed()},lan:net,seen,left,pinned,stop,settings,shows,views,homes,web:web.address().port,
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
  return self
}
// Two devices in one local network, the second one with a page that `serve` answers.
export async function neighbours(t,{a={},b={}}={}){
  const port=freePort(),[x,y]=await Promise.all([device(t,'laptop',{port,...a}),device(t,'desk',{port,...b})])
  y.lan.serve(true)
  await until('code',()=>y.lan.status().pairing)
  await x.lan.join('127.0.0.1:'+y.lan.port(),y.lan.status().pairing.code)
  await until('each other',()=>x.hosts()==='desk'&&y.hosts()==='laptop')
  x.homes.set(SESSION,y.me.id)
  return [x,y]
}
export async function site(t,handle,upgrade=(q,s)=>s.destroy()){
  const seen=[],sockets=new Set()
  const server=http.createServer((q,s)=>{seen.push({url:q.url,method:q.method,headers:q.headers});handle(q,s)}).on('upgrade',(q,s,h)=>{
    seen.push({url:q.url,headers:q.headers})
    upgrade(q,s,h)
    s.on('end',()=>s.end()).resume() // as WebSocket servers do
  })
  server.on('connection',s=>{sockets.add(s);s.on('error',()=>{}).on('close',()=>sockets.delete(s))})
  let port
  do{server.listen(0,'127.0.0.1');await once(server,'listening');port=server.address().port}while(port<1024)
  const stop=()=>{server.close();for(const s of sockets)s.destroy()}
  t.after(stop)
  return {port,seen,stop,sockets}
}
let clicks=0
export const ask=(a,b,port,more)=>a.views.open({requestId:'click-'+(++clicks),deviceId:b.me.id,sessionId:SESSION,port,path:'/',...more},PAGE)
// Opens a preview the way a tab does, with the browser's part done by hand.
export async function preview(a,b,port,more){
  const p=ask(a,b,port,more),state=()=>a.views.status(p)
  if(!b.settings.read().rules.some(r=>r.port===port)){
    const request=await until('request',()=>b.shows.status().requests.find(r=>r.port===port))
    assert(b.shows.decide(request.id,true))
  }
  await until('granted',()=>state().state==='connecting')
  return {...p,state,...await until('page',async()=>{try{return await enter(a.views.entry(p).url)}catch(e){if(e.code!=='preview')throw e}})}
}
export async function enter(link){
  const u=new URL(link)
  const call=(path,{method='GET',body,headers={},raw}={})=>new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:u.port,path,method,agent:false,headers:{host:u.host,...headers}},async res=>{
      if(raw)return resolve(res)
      const parts=[];try{for await(const b of res)parts.push(b);resolve({status:res.statusCode,headers:res.headers,body:String(Buffer.concat(parts))})}catch(e){reject(e)}
    })
    req.on('error',reject).on('upgrade',(res,socket,head)=>resolve({status:101,socket,head,headers:res.headers}))
    req.end(body)
  })
  const login=await call(u.pathname,{method:'POST',headers:{origin:u.origin,'x-ticket':u.hash.slice(1)}})
  const cookie=login.headers['set-cookie']?.[0].split(';')[0]
  return {origin:u.origin,host:u.host,port:Number(u.port),login,cookie,bare:call,
    get:(path,o={})=>call(path,{...o,headers:{cookie,...o.headers}}),
    socket:(path,headers)=>call(path,{headers:{cookie,origin:u.origin,connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':'AAAAAAAAAAAAAAAAAAAAAA==',...headers}})}
}
