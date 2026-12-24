import http from 'node:http'
import {existsSync,readFileSync,realpathSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {dirname,join} from 'node:path'
import {Readable} from 'node:stream'
import {validKey} from '../server/relay.js'
/* Lets this computer's own DSH page work with another device's DSH through the end-to-end tunnel:
   single requests, streams, and the few addresses DSH uses outside its request channel. Everything
   here runs after this DSH's own login check. A device that is itself visiting is always refused,
   so nobody can use this computer to reach a third one. */

// Both sides speak DSH's internal protocol, so the page only does this between DSH versions that share it.
export function dshVersion(entry=process.argv[1]){
  try{
    for(let dir=dirname(realpathSync(entry));;dir=dirname(dir)){
      const file=join(dir,'package.json')
      if(existsSync(file)){
        const {name,version}=JSON.parse(readFileSync(file,'utf8'))
        if(/^@deepseek-ai\/dsh(?:-|$)/.test(name)&&typeof version==='string')return version
      }
      if(dirname(dir)===dir)return
    }
  }catch{}
}
const visiting=headers=>headers['x-dsh-link']!==undefined
// The answer comes from another device but is served under this DSH's address, so it must never run as a page.
const inert={'x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'"}
const passed=['content-type','content-length','content-disposition','content-range','accept-ranges','etag','last-modified']
function answer(headers){
  const out={...inert,'cache-control':'no-store'}
  for(const h of passed)if(headers[h])out[h]=headers[h]
  return out
}
// These would open a file on the screen of the other computer.
const opens=new Set(['/api/present.open','/api/changes.open'])

export function createNative({connector}){
  // Which device a session lives on. Some addresses name only the session, so the page tells us.
  const homes=new Map()
  function own(to,ids){
    if(!validKey(to)||!Array.isArray(ids)||ids.length>20000)return
    for(const id of ids)if(typeof id==='string'&&id.length<100){homes.delete(id);homes.set(id,to)}
    while(homes.size>50000)homes.delete(homes.keys().next().value)
  }
  const dial=(to,options)=>{
    const id=randomBytes(16).toString('hex')
    return http.request({...options,createConnection:connector(to)(id),headers:{host:'127.0.0.1',connection:'close',...options.headers,'x-dsh-link':id}})
  }
  async function rpc(req){
    const q=new URL(req.url).searchParams,to=q.get('to'),endpoint=q.get('endpoint')||''
    if(req.headers.has('x-dsh-link')||!validKey(to)||!/^[$\w.-]+\/[$\w.-]+$/.test(endpoint))return new Response(null,{status:403})
    const body=Buffer.from(await req.arrayBuffer())
    return new Promise(resolve=>{
      const out=dial(to,{path:'/api/'+endpoint,method:'POST',signal:req.signal,headers:{'content-type':'application/json','content-length':body.length}})
      out.on('response',res=>resolve(new Response(Readable.toWeb(res),{status:res.statusCode,headers:answer(res.headers)})))
      out.on('error',()=>resolve(new Response(null,{status:502,headers:inert})))
      out.end(body)
    })
  }
  // Attachments, exports, change lists and images have addresses of their own.
  function other(req,res,next){
    const url=new URL(req.url,'http://x')
    if(visiting(req.headers))return next()
    const named=url.searchParams.get('dslink'),to=named||homes.get(url.searchParams.get('sessionId'))
    if(!to||named&&url.pathname!=='/api/file')return next()
    if(!validKey(to))return void res.writeHead(403,inert).end()
    if(opens.has(url.pathname))return void res.writeHead(422,inert).end()
    url.searchParams.delete('dslink')
    return new Promise(resolve=>{
      const headers={}
      for(const h of ['content-type','content-length','transfer-encoding','accept','range','if-none-match'])if(req.headers[h])headers[h]=req.headers[h]
      const out=dial(to,{path:url.pathname+url.search,method:req.method,headers})
      out.on('response',up=>{
        const answered=answer(up.headers)
        // DSH redirects a file to its current version, relative to the address it was asked for.
        if(/^\?[^\r\n]*$/.test(up.headers.location||''))answered.location=up.headers.location+'&dslink='+to
        res.writeHead(up.statusCode,answered)
        up.on('error',()=>res.destroy()).pipe(res)
      })
      out.on('error',()=>{if(res.headersSent)res.destroy();else res.writeHead(502,inert).end()})
      res.on('close',()=>{out.destroy();resolve()})
      req.pipe(out)
    })
  }
  function streams(req,socket,head){
    const to=new URL(req.url,'http://x').searchParams.get('to')
    socket.on('error',()=>{})
    if(visiting(req.headers)||!validKey(to))return socket.destroy()
    const headers={origin:'http://127.0.0.1',connection:'Upgrade',upgrade:'websocket'}
    for(const h of Object.keys(req.headers))if(h.startsWith('sec-websocket-'))headers[h]=req.headers[h]
    const out=dial(to,{path:'/api/remote.mux',headers})
    const end=()=>socket.destroy()
    socket.on('close',()=>out.destroy())
    out.on('error',end).on('response',res=>{res.destroy();end()}).on('upgrade',(res,up,rest)=>{
      let raw='HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n'
      for(const h of ['sec-websocket-accept','sec-websocket-protocol','sec-websocket-extensions'])if(res.headers[h])raw+=h+': '+res.headers[h]+'\r\n'
      socket.write(raw+'\r\n')
      if(rest.length)socket.write(rest)
      if(head.length)up.write(head)
      up.on('error',end).on('close',end)
      socket.on('close',()=>up.destroy())
      up.pipe(socket).pipe(up)
    })
    out.end()
  }
  return {own,rpc,other,streams,homeOf:id=>homes.get(id),
    mount(ctx){
      ctx.effect(()=>ctx.connection.fetch.register({path:'/api/dsh-link-rpc',methods:['POST'],requestBody:'buffered',fetch:rpc}),'DSLINK: requests to other devices')
      ctx.effect(()=>ctx.webServer.registerUpgrade({path:'/api/dsh-link.mux',auth:'required',handler:streams}),'DSLINK: streams from other devices')
      ctx.on('connection/request',other)
    }}
}
