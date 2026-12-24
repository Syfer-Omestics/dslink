import {readFileSync} from 'node:fs'
import {mkdir,rename,writeFile} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import {dirname} from 'node:path'
import {validKey} from '../server/relay.js'
import {isPlainObject} from './text.js'
import {paced} from './pace.js'
import {previewGateway,previewService} from './preview-http.js'
/* Opens a development page that runs on another device, such as Vite in a remote terminal.
   Both halves are here: the host, which owns the web server and decides who may see which port, and the
   viewer, which shows it. They talk over the tunnel the two devices already have, on streams of their own:

     /preview/v1/control  one per preview, open for as long as it lives. One JSON message per line.
     /preview/v1/stream   one per HTTP request or WebSocket, with the permission in a stream header.

   Nothing here touches DSH: a preview gets no DSH login, and the viewer never names an address, only a
   port the host has allowed. */
export const PREVIEW='preview.http.v1'
export const LIMITS={
  request:60000, // how long the host may take to answer
  entry:30000, // a one-use link into the page
  lease:3600000, // a permission, whatever happens
  silence:90000, // without a word from the tab that shows it
  first:60000, // for the first page. Some servers hold it back until they have compiled the project
  rule:86400000, // a permission given in advance, on the settings page
  streams:16,previews:4,line:8192
}
const rand=(n=24)=>randomBytes(n).toString('hex')
export const validPort=p=>Number.isInteger(p)&&p>=1024&&p<=65535
const validName=x=>typeof x==='string'&&/^[\w-]{1,100}$/.test(x)
export const validPath=p=>typeof p==='string'&&p.length<=2048&&/^\/(?![\/\\])[^\s\\\u0000-\u001f\u007f]*$/.test(p)

// Kept apart from the other settings, so an older DSLINK neither reads nor loses it. On a computer without
// a screen an administrator writes the rules by hand: {"serve":true,"rules":[{"device":"…","port":5173}]}
export function previewSettings(file){
  let queue=Promise.resolve()
  function read(){
    let saved={}
    try{saved=JSON.parse(readFileSync(file,'utf8'))}
    catch(e){if(e.code!=='ENOENT')return {serve:false,open:true,rules:[],problem:'无法读取开发预览的设置，已停用。请检查 '+file}}
    const rules=(Array.isArray(saved?.rules)?saved.rules:[]).filter(r=>isPlainObject(r)&&validKey(r.device)&&validPort(r.port)&&(r.until===undefined||r.until>Date.now()))
    return {serve:saved?.serve===true,open:saved?.open!==false,rules:rules.map(({device,port,until})=>({device,port,until}))}
  }
  return {read,change(edit){
    const run=queue.then(async()=>{
      const {problem,...now}=read()
      if(problem)throw Error(problem)
      await mkdir(dirname(file),{recursive:true,mode:0o700})
      const tmp=file+'.'+rand(6)
      await writeFile(tmp,JSON.stringify({...now,...edit(now)},null,2),{mode:0o600,flag:'wx'})
      await rename(tmp,file)
    })
    queue=run.catch(()=>{})
    return run
  }}
}
function messages(stream,limit,receive){
  let tail=''
  stream.setEncoding('utf8').on('data',chunk=>{
    const lines=(tail+chunk).split('\n')
    tail=lines.pop()
    if([tail,...lines].some(l=>Buffer.byteLength(l)>limit))return stream.destroy()
    try{
      for(const l of lines){
        const m=JSON.parse(l)
        if(!isPlainObject(m))throw Error()
        receive(m)
      }
    }catch{stream.destroy()}
  })
  return (op,more)=>{if(!stream.destroyed&&!stream.writableEnded)stream.write(JSON.stringify({op,...more})+'\n')}
}
// Lets the last message out first.
const finish=stream=>{if(!stream.destroyed){stream.end();setTimeout(()=>stream.destroy(),2000).unref()}}

/* The device with the web server.
   settings       previewSettings
   hasSession(id) whether this DSH has that session
   nameOf(v)      what the other device is called here
   ports()        ports that are never shown: this DSH and DSLINK itself */
export function previewHost({settings,hasSession,nameOf=v=>v.from,ports=()=>[],limits}){
  limits={...LIMITS,...limits}
  const waiting=new Map(),leases=new Map(),used=new Set()
  const service=previewService({gone:(lease,why)=>release(lease,why)})
  const held=visitor=>[...waiting.values(),...leases.values()].filter(x=>x.visitor.id===visitor.id).length

  function control(visitor,stream){
    stream.respond({':status':200})
    let mine
    const send=messages(stream,limits.line,m=>{
      if(m.op==='preview.request'&&!mine){
        mine={visitor,stream,send,key:visitor.id+'|'+m.requestId}
        return ask(mine,m)
      }
      if(m.op==='preview.close')return leave()
      throw Error('unknown')
    })
    const silent=setTimeout(()=>{if(!mine)stream.destroy()},10000).unref()
    // The end of this stream is the end of the request or the permission, whatever the reason.
    function leave(){
      clearTimeout(silent)
      if(mine&&waiting.get(mine.key)===mine)drop(mine)
      if(mine?.lease)release(mine.lease)
      finish(stream)
    }
    stream.on('end',leave).on('close',leave)
  }
  function drop(asked){clearTimeout(asked.timer);waiting.delete(asked.key)}
  function deny(asked,reason){
    if(waiting.get(asked.key)===asked)drop(asked)
    asked.send('preview.denied',{reason})
    finish(asked.stream)
  }
  async function ask(asked,{requestId,sessionId,port}){
    const {visitor,key}=asked
    if(!validName(requestId)||!validName(sessionId))return asked.stream.destroy()
    if(!settings.read().serve)return deny(asked,'disabled')
    // Says nothing about whether anything listens there.
    if(!validPort(port))return deny(asked,'port')
    if(used.has(key))return deny(asked,'duplicate')
    if(held(visitor)>=limits.previews)return deny(asked,'limit')
    used.add(key)
    if(used.size>5000)used.delete(used.values().next().value)
    Object.assign(asked,{id:rand(8),port,sessionId})
    waiting.set(key,asked)
    try{
      if((await ports()).includes(port))return deny(asked,'port')
      if(!await hasSession(sessionId))return deny(asked,'session')
    }catch{return deny(asked,'session')}
    if(waiting.get(key)!==asked)return // taken back in the meantime
    const now=settings.read(),rule=now.rules.find(r=>r.device===visitor.id&&r.port===port)
    if(!now.serve)return deny(asked,'disabled')
    if(rule)return grant(asked,true)
    asked.until=Date.now()+limits.request
    asked.timer=setTimeout(deny,limits.request,asked,'timeout').unref()
    asked.send('preview.pending',{expiresInMs:limits.request})
  }
  function grant(asked,byRule=false){
    drop(asked)
    if(asked.stream.destroyed||asked.stream.writableEnded)return false
    const lease=asked.lease={id:rand(),name:asked.id,visitor:asked.visitor,port:asked.port,byRule,send:asked.send,stream:asked.stream,
      since:Date.now(),until:Date.now()+limits.lease,streams:new Set()}
    leases.set(lease.id,lease)
    lease.timer=setTimeout(release,limits.lease,lease,'expired').unref()
    asked.send('preview.granted',{leaseId:lease.id,expiresInMs:limits.lease})
    return true
  }
  // New requests are refused here first. Only then does the other device hear about it.
  function release(lease,reason){
    if(!leases.delete(lease.id))return
    lease.over=true
    clearTimeout(lease.timer)
    for(const s of lease.streams)s.destroy()
    if(reason){lease.send('preview.revoked',{reason});finish(lease.stream)}
  }
  function resource(visitor,stream,id){
    const lease=leases.get(id),refuse=status=>{stream.respond({':status':status},{endStream:true});stream.close()}
    // A permission belongs to one connection. The same device on another one has to ask again.
    if(!lease||lease.visitor!==visitor)return refuse(403)
    if(Date.now()>=lease.until){release(lease,'expired');return refuse(403)}
    if(lease.streams.size>=limits.streams+4)return refuse(429) // some may only just be closing
    lease.streams.add(stream)
    stream.on('close',()=>lease.streams.delete(stream))
    stream.respond({':status':200})
    service.serve(paced(visitor.session,stream),lease)
  }
  // Also takes a rule or the switch into account that was changed in the file. Timers stand still while a
  // computer sleeps, so the clock is read as well.
  function check(){
    const {serve,rules}=settings.read()
    for(const l of [...leases.values()]){
      if(Date.now()>=l.until)release(l,'expired')
      else if(!serve||l.byRule&&!rules.some(r=>r.device===l.visitor.id&&r.port===l.port))release(l,'revoked')
    }
    for(const a of [...waiting.values()]){
      if(!serve)deny(a,'disabled')
      else if(Date.now()>=a.until)deny(a,'timeout')
    }
  }
  const timer=setInterval(check,5000).unref()
  const shown=x=>({device:x.visitor.id,name:nameOf(x.visitor),port:x.port,until:x.until})
  return {
    check,
    incoming(visitor,path,stream,headers){
      if(headers[':method']==='POST'){
        if(path==='/preview/v1/control')return control(visitor,stream)
        if(path==='/preview/v1/stream')return resource(visitor,stream,headers['x-dslink-lease'])
      }
      stream.destroy()
    },
    status:()=>({
      requests:[...waiting.values()].filter(a=>a.until).map(a=>({id:a.id,session:a.sessionId,...shown(a)})),
      visitors:[...leases.values()].map(l=>({id:l.name,since:l.since,...shown(l)}))
    }),
    decide(id,allow){
      const asked=[...waiting.values()].find(a=>a.id===id&&a.until)
      if(!asked)return false
      // The clock and the switch count at this moment, whether or not a timer has come round since.
      const why=Date.now()>=asked.until?'timeout':settings.read().serve?undefined:'disabled'
      if(why){deny(asked,why);return false}
      if(allow===true)return grant(asked)
      deny(asked,'rejected')
      return true
    },
    // Without an id, all of them.
    revoke(id){for(const l of [...leases.values()])if(id===undefined||l.name===id)release(l,'revoked')},
    close(){
      clearInterval(timer)
      for(const a of [...waiting.values()])deny(a,'offline')
      for(const l of [...leases.values()])release(l,'offline')
    }
  }
}

/* The device that shows the page.
   hold(id)   {session,via}, one connection to the other device
   about(id)  what the other device understands
   homeOf(id) the device a session lives on */
export function previewViewer({hold,about,homeOf,enabled=()=>true,limits}){
  limits={...LIMITS,...limits}
  const all=new Map(),requests=new Map()
  const refuse=message=>{throw Object.assign(Error(message),{code:'preview'})}
  const live=()=>[...all.values()].filter(p=>!p.over)
  const view=p=>({previewId:p.id,state:p.state,asked:p.asked===true,reason:p.reason,detail:p.detail,via:p.via,problem:p.problem,
    slow:p.state==='connecting'&&Date.now()-p.loading>8000||undefined,
    remainingMs:p.until&&!p.over?Math.max(0,p.until-Date.now()):undefined})

  // "lost" is a connection that broke. Everything else is "closed". Neither comes back: opening again asks again.
  function end(p,state,reason,detail){
    if(p.over)return
    Object.assign(p,{over:Date.now(),state,reason,detail})
    clearTimeout(p.timer)
    p.gateway?.close()
    for(const s of p.streams)s.destroy()
    p.streams.clear()
    if(p.control){p.send?.('preview.close');finish(p.control)}
  }
  // Until the first page is there, somebody has to keep the time. A server that takes a request and never answers
  // would hold the permission for an hour otherwise, because the tab goes on asking.
  function patience(p,loading){
    if(p.over||p.state!=='connecting')return
    p.loading=loading?Date.now():undefined
    clearTimeout(p.timer)
    p.timer=setTimeout(end,limits.first,p,'closed',loading?'slow':'silent').unref()
  }
  async function run(p){
    try{
      const {capabilities}=await about(p.deviceId)
      if(p.over)return
      if(!capabilities?.includes(PREVIEW))return end(p,'closed','unsupported')
      const {session,via}=await hold(p.deviceId)
      if(p.over)return
      p.via=via;p.session=session
      const c=p.control=session.request({':method':'POST',':path':'/preview/v1/control'},{endStream:false})
      c.on('error',()=>{}).on('close',()=>end(p,'lost','offline'))
      p.send=messages(c,limits.line,m=>heard(p,m))
      p.send('preview.request',{requestId:p.requestId,sessionId:p.sessionId,port:p.port})
      p.timer=setTimeout(end,20000,p,'closed','offline').unref()
    }catch(e){end(p,'closed','offline',e.code&&/[\u4e00-\u9fff]/.test(e.message)?e.message:undefined)}
  }
  async function heard(p,m){
    if(p.over)return
    const ms=Number.isFinite(m.expiresInMs)?Math.max(0,m.expiresInMs):0
    if(m.op==='preview.pending'&&!p.granted){
      p.asked=true;p.until=Date.now()+Math.min(ms,limits.request)
      clearTimeout(p.timer)
      p.timer=setTimeout(end,limits.request+10000,p,'closed','timeout').unref()
    }else if(m.op==='preview.granted'&&!p.granted&&/^[0-9a-f]{48}$/.test(m.leaseId)){
      clearTimeout(p.timer)
      p.granted=true;p.until=Date.now()+Math.min(ms,limits.lease)
      const gateway=await previewGateway({port:p.port,path:p.path,parent:p.parent,limits,open:()=>stream(p,m.leaseId),
        asked(){if(!p.loading)patience(p,true)},
        first(){if(!p.over&&p.state==='connecting'){clearTimeout(p.timer);p.state='ready'}},
        problem(x){p.problem=x},
        failed(why){
          if(why==='framing')return end(p,'closed',why)
          if(p.over||p.state!=='connecting')return
          // The other device looks at the port as well and may know more, so its word goes first.
          clearTimeout(p.timer)
          p.timer=setTimeout(end,Math.min(3000,limits.first),p,'closed','service').unref()
        }
      }).catch(()=>{})
      if(!gateway)return end(p,'closed','listen')
      if(p.over)return gateway.close()
      p.gateway=gateway;p.state='connecting'
      patience(p)
    }else if(m.op==='preview.denied'||m.op==='preview.revoked')end(p,'closed',validName(m.reason)?m.reason:'revoked')
  }
  // One request for the page. The other device says first whether it takes it.
  function stream(p,leaseId){
    return new Promise((resolve,reject)=>{
      if(p.over)throw Error('closed')
      const s=p.session.request({':method':'POST',':path':'/preview/v1/stream','x-dslink-lease':leaseId},{endStream:false})
      p.streams.add(s)
      s.on('error',()=>{}).on('close',()=>{p.streams.delete(s);reject(Error('closed'))}).once('response',h=>{
        if(h[':status']===200)return resolve(paced(p.session,s))
        reject(Object.assign(Error('refused'),{code:h[':status']===429?'busy':'refused'}))
        s.destroy()
      })
    })
  }
  const timer=setInterval(()=>{
    const now=Date.now(),on=enabled()
    for(const p of [...all.values()]){
      if(p.over){if(now-p.over>600000){all.delete(p.id);requests.delete(p.requestId)}}
      else if(!on)end(p,'closed','off')
      else if(now-p.seen>limits.silence)end(p,'closed','silent')
      else if(p.granted&&now>=p.until)end(p,'closed','expired')
    }
  },Math.min(5000,limits.silence/3)).unref()
  const find=id=>typeof id==='string'?all.get(id):undefined
  return {
    // parent is the page of this DSH that will hold the preview, already checked by the caller.
    open({requestId,deviceId,sessionId,port,path='/'},parent){
      if(!validName(requestId)||!validKey(deviceId)||!validName(sessionId))refuse('请求无效，请重新打开预览')
      if(!validPort(port))refuse('端口应为 1024 到 65535 之间的数字')
      if(!validPath(path))refuse('路径应以 / 开头，且不含空格')
      // The same click, sent twice.
      const known=all.get(requests.get(requestId))
      if(known)return view(known)
      if(!enabled())refuse('这台电脑已停用远程预览，可在 设置 → DSLINK → 开发预览 中开启')
      if(homeOf(sessionId)!==deviceId)refuse('无法确认这个会话属于哪台设备，请重新打开会话后再试')
      if(live().filter(p=>p.deviceId===deviceId).length>=limits.previews)refuse('同一台设备最多同时打开 '+limits.previews+' 个预览，请先关闭不用的预览标签')
      const p={id:rand(16),requestId,deviceId,sessionId,port,path,parent,state:'waiting',seen:Date.now(),streams:new Set()}
      all.set(p.id,p);requests.set(requestId,p.id)
      run(p)
      return view(p)
    },
    // Asking also says that the tab is still there.
    status({previewId}){
      const p=find(previewId)
      if(!p)return {previewId,state:'closed',reason:'gone'}
      p.seen=Date.now()
      return view(p)
    },
    // A link that works once. The page gets it on its own, and never the permission behind it.
    entry({previewId,path}){
      const p=find(previewId)
      if(!p||p.over||!p.gateway)refuse('预览已结束，请重新打开')
      if(path!==undefined&&!validPath(path))refuse('路径应以 / 开头，且不含空格')
      p.seen=Date.now()
      patience(p)
      return {url:p.gateway.link(path)}
    },
    close({previewId}){const p=find(previewId);if(p)end(p,'closed','user')},
    states:()=>Object.fromEntries([...all.values()].map(p=>[p.id,p.state+(p.problem?'!':'')])),
    ports:()=>live().map(p=>p.gateway?.port).filter(Boolean),
    active:()=>live().reduce((n,p)=>n+p.streams.size,0),
    stop(){
      clearInterval(timer)
      for(const p of live())end(p,'closed','off')
    }
  }
}
