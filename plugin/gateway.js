import http from 'node:http'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
const rand = () => randomBytes(24).toString('hex')

// Independent origin per target. Only the temporary local link ever reaches the browser.
export async function gateway(dial, parent) {
  if(parent && !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/.test(parent) && parent!=='dsh-app://app')
    throw Error('Untrusted embedding origin')
  function framing(h) {
    if(parent){
      delete h['x-frame-options']
      const policy="frame-ancestors "+parent
      h['content-security-policy']=h['content-security-policy']?[h['content-security-policy'],policy]:policy
    }else h['x-frame-options']='DENY'
    return h
  }
  const server = http.createServer()
  const sessions = new Set(), tickets = new Map(), sockets = new Set()
  let origin, authority
  const expire = setInterval(() => {
    for(const [key,until] of tickets) if(Date.now()>until) tickets.delete(key)
  }, 30000).unref()
  const reject = (res,code=403) => res.writeHead(code,{'cache-control':'no-store'}).end()
  function allowed(r) {
    const cookie = r.headers.cookie?.match(/(?:^|; *)link=([a-f0-9]{48})(?:;|$)/)?.[1]
    return r.headers.host===authority && sessions.has(cookie) &&
      (!r.headers.origin || r.headers.origin===origin) &&
      (!r.headers['sec-fetch-site'] || ['none','same-origin'].includes(r.headers['sec-fetch-site'])) &&
      /^\/(?![\/\\])/.test(r.url)
  }
  function forward(r,res,head) {
    const upgrade=!!head
    if(!allowed(r) || (upgrade && r.headers.origin!==origin)) return upgrade?res.destroy():reject(res)
    const id = randomBytes(16).toString('hex')
    const headers={...r.headers,host:'127.0.0.1:'+server.address().port,'x-dsh-link':id}
    for(const h of ['cookie','authorization','proxy-authorization','forwarded','referer','transfer-encoding','connection','upgrade']) delete headers[h]
    if(headers.origin) headers.origin='http://'+headers.host
    if(upgrade) Object.assign(headers,{connection:'Upgrade',upgrade:'websocket'})
    const upstream=http.request({path:r.url,method:r.method,headers,createConnection:dial(id)})
    upstream.on('error',()=>res.destroy())
    res.on('close',()=>upstream.destroy())
    upstream.on('response',remote=>{
      if(upgrade) {remote.destroy();res.destroy();return}
      const h={...remote.headers,'referrer-policy':'no-referrer','x-frame-options':'DENY'}
      delete h['set-cookie']
      res.writeHead(remote.statusCode,framing(h))
      remote.on('error',()=>res.destroy()).pipe(res)
    })
    upstream.on('upgrade',(msg,s,rest)=>{
      if(!upgrade) return s.destroy()
      let raw='HTTP/1.1 101 Switching Protocols\r\n'
      for(const [k,v] of Object.entries(msg.headers)) if(k!=='set-cookie') raw+=k+': '+v+'\r\n'
      res.write(raw+'\r\n')
      if(rest.length) res.write(rest)
      if(head.length) s.write(head)
      s.on('error',()=>res.destroy()).on('close',()=>res.destroy())
      res.on('close',()=>s.destroy())
      s.pipe(res).pipe(s)
    })
    r.pipe(upstream)
  }
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>s.destroy())})
  server.on('upgrade',(r,s,h)=>forward(r,s,h))
  server.on('request',(r,res)=>{
    if(r.headers.host!==authority) return reject(res)
    if(r.url!=='/_link') return forward(r,res)
    if(r.method==='GET') {
      res.writeHead(200,framing({'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer'}))
      return res.end(`<!doctype html><title>DSH Link</title><body>正在接入…<script>
sessionStorage.setItem('dsh-link-parent',${JSON.stringify(parent||'')});const key=location.hash.slice(1);history.replaceState(null,'','/_link');
fetch('/_link',{method:'POST',headers:{'x-ticket':key}}).then(r=>{if(r.ok)location.replace('/');else document.body.textContent='链接已失效，请从 DSH 重新打开。'})
</script>`)
    }
    const ticket=r.headers['x-ticket']
    if(r.method!=='POST'||r.headers.origin!==origin||!(tickets.get(ticket)>Date.now())) return reject(res)
    tickets.delete(ticket)
    const secret=rand()
    sessions.add(secret)
    if(sessions.size>12) sessions.delete(sessions.values().next().value)
    res.writeHead(204,{'set-cookie':'link='+secret+'; HttpOnly; Path=/; '+(parent?'SameSite=None; Secure; Partitioned':'SameSite=Strict'),'cache-control':'no-store'}).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  authority=rand().slice(0,20)+'.localhost:'+server.address().port
  origin='http://'+authority
  return {
    port:server.address().port,
    link(){const key=rand();tickets.set(key,Date.now()+60000);return origin+'/_link#'+key},
    close(){clearInterval(expire);server.close();for(const s of sockets)s.destroy()}
  }
}
