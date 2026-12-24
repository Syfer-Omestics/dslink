import http from 'node:http'
import {connect} from 'node:net'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
/* HTTP of the development previews. On the viewing device a small server on an origin of its own, on the
   device with the web server a client that only ever connects to 127.0.0.1 and one allowed port. Both sides
   parse every request and build the headers anew, so neither has to trust what the other passes on.
   A preview has no logins: cookies and credentials stay out in both directions. */
const rand=()=>randomBytes(24).toString('hex')
const HOP=['connection','keep-alive','proxy-connection','te','trailer','transfer-encoding','upgrade','expect']
const OURS=/^(?:cookie2?|authorization|proxy-.*|forwarded|via|x-forwarded-.*|x-real-ip|x-dsh-.*|x-dslink-.*)$/
// Clear-Site-Data would remove the preview's own session, and an answer to WWW-Authenticate is never passed on.
const THEIRS=/^(?:set-cookie2?|clear-site-data|www-authenticate|proxy-.*|alt-svc|x-dslink-.*)$/
function keep(headers,drop){
  const listed=String(headers.connection||'').toLowerCase().split(',').map(x=>x.trim()),out={}
  for(const [k,v] of Object.entries(headers))
    if(!HOP.includes(k)&&!drop.test(k)&&(!listed.includes(k)||k==='content-length'))out[k]=v
  return out
}
const service=port=>'http://localhost:'+port
// `from` is the origin the page has on this side of the tunnel.
function toService(req,port,from,upgrade){
  const h=keep(req.headers,OURS)
  h.host='localhost:'+port
  if(h.origin!==undefined)h.origin=service(port)
  if(h.referer!==undefined){
    if(h.referer.startsWith(from+'/'))h.referer=service(port)+h.referer.slice(from.length)
    else delete h.referer
  }
  if(upgrade)Object.assign(h,{connection:'Upgrade',upgrade:'websocket'})
  else{
    h.connection='close'
    if(req.headers['transfer-encoding'])h['transfer-encoding']='chunked'
  }
  return h
}
const isSocket=req=>req.method==='GET'&&/^websocket$/i.test(req.headers.upgrade||'')&&/(?:^|,)\s*upgrade\s*(?:,|$)/i.test(req.headers.connection||'')
  &&req.headers['sec-websocket-version']==='13'&&/^[A-Za-z0-9+/]{22}==$/.test(req.headers['sec-websocket-key']||'')
function head(res,status,headers){
  let raw='HTTP/1.1 '+status+' '+(http.STATUS_CODES[status]||'')+'\r\n'
  for(const [k,v] of Object.entries(headers))for(const x of [v].flat())raw+=k+': '+x+'\r\n'
  res.write(raw+'\r\n')
}
// Two sockets become one. When one is gone, the other gets what was already on its way and then goes too,
// even if the program behind it keeps its half open.
function join(a,b){
  const leave=x=>()=>{
    if(x.writableFinished)return x.destroy()
    x.once('finish',()=>x.destroy()).end()
    setTimeout(()=>x.destroy(),2000).unref()
  }
  a.on('error',()=>a.destroy()).on('close',leave(b))
  b.on('error',()=>b.destroy()).on('close',leave(a))
  a.pipe(b).pipe(a)
}
// Passes one exchange on. `out` is the request to the next hop, `res` the answer or, for an upgrade, the socket.
function pass(req,res,first,out,answer){
  const upgrade=first!==undefined
  res.on('close',()=>out.destroy())
  out.on('response',r=>{
    const h=answer(r)
    if(!h)return r.destroy()
    if(upgrade){
      // The server did not want a WebSocket. Its status is all a page can see of that.
      head(res,r.statusCode,{connection:'close','content-length':0})
      r.destroy();res.end()
      return
    }
    res.writeHead(r.statusCode,h)
    res.flushHeaders()
    r.on('error',()=>res.destroy()).on('aborted',()=>res.destroy()).pipe(res)
  }).on('upgrade',(r,s,rest)=>{
    if(!upgrade||!answer(r)){s.destroy();return res.destroy()}
    const h={connection:'Upgrade',upgrade:'websocket'}
    for(const k of ['sec-websocket-accept','sec-websocket-protocol','sec-websocket-extensions'])if(r.headers[k])h[k]=r.headers[k]
    head(res,101,h)
    if(rest.length)res.write(rest)
    if(first.length)s.write(first)
    join(s,res)
  })
  if(upgrade)out.end()
  else req.pipe(out)
}

// ---- the device with the web server
const reachable=(host,port)=>new Promise(ok=>{
  const s=connect({host,port}),done=v=>{s.destroy();ok(v)}
  s.on('connect',()=>done(true)).on('error',()=>done(false)).setTimeout(3000,()=>done(false))
})
export function previewService({gone}){
  const leases=new WeakMap()
  // Never listens. It only parses the one request on each stream it is given.
  const server=http.createServer({headersTimeout:15000,requestTimeout:0,keepAliveTimeout:1,maxHeaderSize:32768})
  // A server that has stopped ends the preview. Whatever starts there next needs a new permission.
  async function stopped(lease){
    if(lease.checking||lease.over)return
    lease.checking=true
    const up=await reachable('127.0.0.1',lease.port)
    lease.checking=false
    if(!up)gone(lease,await reachable('::1',lease.port)?'ipv6':'service')
  }
  function forward(req,res,first){
    const lease=leases.get(req.socket),upgrade=first!==undefined
    if(!lease||!/^\/(?![\/\\])/.test(req.url)||upgrade&&!isSocket(req))return req.socket.destroy()
    // One stream carries one request.
    leases.delete(req.socket)
    const out=http.request({host:'127.0.0.1',port:lease.port,method:req.method,path:req.url,agent:false,setHost:false,maxHeaderSize:32768,
      headers:toService(req,lease.port,service(lease.port),upgrade)})
    let answered=false
    out.on('error',()=>{
      if(res.destroyed)return // the page did not wait
      stopped(lease)
      if(answered)return
      if(upgrade){head(res,502,{'x-dslink-preview':'service',connection:'close','content-length':0});res.end()}
      else res.writeHead(502,{'x-dslink-preview':'service',connection:'close','content-length':0}).end()
    })
    pass(req,res,first,out,r=>{
      answered=true
      r.on('aborted',()=>stopped(lease))
      return {...keep(r.headers,THEIRS),...(r.statusCode===401&&{'x-dslink-preview':'login'}),connection:'close'}
    })
    if(upgrade)out.on('upgrade',(_,s)=>s.on('close',()=>stopped(lease)))
  }
  server.on('request',(q,s)=>forward(q,s)).on('upgrade',(q,s,h)=>forward(q,s,h)).on('clientError',(e,s)=>s.destroy())
  return {serve(stream,lease){leases.set(stream,lease);server.emit('connection',stream)}}
}

// ---- the device that shows the page
const ENTRY='/__dslink_preview__'
const DOCUMENT=['document','iframe','frame']
function embeddable(headers,parent){
  const rules=String(headers['content-security-policy']||'').split(/[;,]/).map(x=>x.trim().toLowerCase().split(/\s+/)).filter(x=>x[0]==='frame-ancestors')
  if(rules.length)return rules.every(([,...list])=>list.some(x=>x==='*'||x===parent||x===new URL(parent).protocol||x.endsWith(':*')&&parent.replace(/:\d+$/,'')===x.slice(0,-2)))
  return !/^\s*(?:deny|sameorigin)/i.test(headers['x-frame-options']||'')
}
/* port,path  what is shown
   parent     the DSH page that may hold it
   open()     a stream to the other device for one request
   asked()    the page behind a link has been asked for
   first()    the web server has answered
   failed(x)  that page cannot be shown. Frames inside a page do not count
   problem(x) what the tab should tell the user, or undefined once a page loads normally */
export async function previewGateway({port,path,parent,open,limits,asked=()=>{},first=()=>{},failed=()=>{},problem=()=>{}}){
  const secret=rand(),tickets=new Map(),sockets=new Set(),active=new Set()
  const server=http.createServer({requestTimeout:0,maxHeaderSize:32768})
  // From a used link until its page answers. The browser marks frames inside that page the same way as the page
  // itself, but they can only come later.
  let origin,authority,arriving=false
  const own={'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'}
  const words={
    service:'开发服务器没有响应。',refused:'预览已结束。',busy:'同时进行的请求过多。请关闭不用的预览标签后刷新。',
    target:'这个地址指向另一个端口或网站，需要单独打开。',forbidden:'这个地址只能在 DSH 的预览标签中打开。'
  }
  const page=(script,body)=>{
    const nonce=rand()
    return [{...own,'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; connect-src 'self'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; frame-ancestors 'self' "+parent},
      '<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>DSLINK</title><style nonce="'+nonce+'">body{font:14px system-ui;padding:16px}</style><body>'+body+
      '<script nonce="'+nonce+'">const tell=what=>parent.postMessage({ns:"dslink-preview",what},'+JSON.stringify(parent)+');'+script+'</script>']
  }
  // Tells the tab, and leaves a short text where the page would be.
  function stop(req,res,status,kind,more){
    const shown=DOCUMENT.includes(req.headers['sec-fetch-dest'])
    if(shown||kind==='busy')problem({kind,...more})
    if(!(res instanceof http.ServerResponse)){head(res,status,{connection:'close','content-length':0});return res.end()}
    if(res.headersSent)return res.destroy()
    if(!shown)return res.writeHead(status,own).end()
    const [headers,html]=page('tell("look")',words[kind])
    res.writeHead(status,headers).end(html)
  }
  const signedIn=req=>(req.headers.cookie||'').split(/; */).includes('dslink='+secret)
  function allowed(req,upgrade){
    const h=req.headers,write=upgrade||!['GET','HEAD','OPTIONS'].includes(req.method)
    return signedIn(req)&&/^\/(?![\/\\])/.test(req.url)&&(write?h.origin===origin:h.origin===undefined||h.origin===origin)
      &&(!h['sec-fetch-site']||['none','same-origin'].includes(h['sec-fetch-site']))
  }
  // Redirects may stay on the same server only. Everything else would need another permission.
  function moved(location,at){
    let u
    try{u=new URL(location,service(port)+at)}catch{return {}}
    if(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)&&u.port===String(port)&&!u.username&&!u.password)
      return {to:origin+u.pathname+u.search+u.hash}
    return {target:/^https?:$/.test(u.protocol)?u.protocol+'//'+u.host:u.protocol}
  }
  function forward(req,res,extra){
    const upgrade=extra!==undefined
    if(!allowed(req,upgrade))return stop(req,res,403,'forbidden')
    if(upgrade&&!isSocket(req)){head(res,400,{connection:'close','content-length':0});return res.end()}
    if(active.size>=limits.streams)return stop(req,res,503,'busy')
    const document=DOCUMENT.includes(req.headers['sec-fetch-dest']),main=document&&arriving
    if(main)asked()
    const broken=kind=>{
      const early=!res.headersSent
      stop(req,res,502,kind)
      if(main&&early)failed(kind)
    }
    const out=http.request({path:req.url,method:req.method,setHost:false,maxHeaderSize:32768,headers:toService(req,port,origin,upgrade),
      createConnection:(_,done)=>{open().then(s=>done(null,s),done)}})
    active.add(out)
    out.on('close',()=>active.delete(out)).on('error',e=>{
      if(!res.destroyed)broken(['busy','refused'].includes(e.code)?e.code:'service')
    })
    pass(req,res,extra,out,r=>{
      const mark=r.headers['x-dslink-preview'],h=keep(r.headers,THEIRS)
      if(mark==='service'){broken('service');return}
      if(r.statusCode===101){first();return h}
      if(h.location!==undefined){
        const {to,target}=moved(h.location,req.url)
        if(!to){stop(req,res,502,'target',{target});if(main)arriving=false;first();return}
        h.location=to
        // The page is what comes at the end of this.
        if(main&&r.statusCode>=300&&r.statusCode<400)return h
      }
      if(main)arriving=false
      if(document&&!(r.statusCode>=300&&r.statusCode<400)){
        const framing=!embeddable(r.headers,parent)
        if(framing&&main){
          // The browser hears it from the server's own words, and gets nothing it would not show anyway.
          res.on('close',()=>failed('framing'))
          const words={...own,connection:'close'}
          for(const k of ['x-frame-options','content-security-policy'])if(h[k]!==undefined)words[k]=h[k]
          res.writeHead(r.statusCode,words).end()
          return
        }
        problem(framing?{kind:'framing'}:mark==='login'?{kind:'login'}:undefined)
      }
      // The page's own limits stay as they are. This one only keeps other pages from holding the preview. It is
      // left out next to X-Frame-Options, because browsers ignore that header as soon as there is a frame-ancestors.
      if(h['x-frame-options']===undefined){
        const policy="frame-ancestors 'self' "+parent
        h['content-security-policy']=h['content-security-policy']?[h['content-security-policy'],policy].flat():policy
      }
      first()
      return h
    })
  }
  function enter(req,res){
    if(req.method==='GET'&&req.url===ENTRY){
      const [headers,html]=page(`
const key=location.hash.slice(1),at=location.pathname;history.replaceState(null,'',at);tell('here');
(async()=>{
  const r=await fetch(at,{method:'POST',headers:{'x-ticket':key}}),c=await fetch(at+'/to')
  if(c.ok)location.replace((await c.json()).to);else tell(r.ok?'cookie':'ticket')
})().catch(()=>tell('look'))`,'正在打开预览…')
      return res.writeHead(200,headers).end(html)
    }
    if(req.method==='GET'&&req.url===ENTRY+'/to'&&signedIn(req)&&req.headers['sec-fetch-site']==='same-origin')
      return res.writeHead(200,{...own,'content-type':'application/json'}).end(JSON.stringify({to:path}))
    const ticket=tickets.get(req.headers['x-ticket'])
    tickets.delete(req.headers['x-ticket'])
    if(req.method!=='POST'||req.url!==ENTRY||req.headers.origin!==origin||!(ticket?.until>Date.now()))return res.writeHead(403,own).end()
    path=ticket.path
    arriving=true
    res.writeHead(204,{...own,'set-cookie':'dslink='+secret+'; HttpOnly; Path=/; SameSite=None; Secure; Partitioned'}).end()
  }
  const single=req=>req.rawHeaders.filter((x,i)=>i%2===0&&x.toLowerCase()==='host').length===1&&req.headers.host===authority
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s)).on('error',()=>s.destroy())})
    .on('request',(req,res)=>{
      if(!single(req))return res.writeHead(421,own).end()
      if(req.url===ENTRY||req.url.startsWith(ENTRY+'/'))return enter(req,res)
      forward(req,res)
    })
    .on('upgrade',(req,s,extra)=>{if(single(req))forward(req,s,extra);else s.destroy()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  authority=rand().slice(0,32)+'.localhost:'+server.address().port
  origin='http://'+authority
  return {
    port:server.address().port,
    link(to=path){
      for(const [k,t] of tickets)if(t.until<=Date.now())tickets.delete(k)
      const key=rand()
      tickets.set(key,{path:to,until:Date.now()+limits.entry})
      return origin+ENTRY+'#'+key
    },
    close(){
      tickets.clear()
      server.close()
      for(const o of active)o.destroy()
      for(const s of sockets)s.destroy()
    }
  }
}
