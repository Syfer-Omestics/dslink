// What passes through a preview and what does not.
import test,{describe} from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import {createHash,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {gzipSync} from 'node:zlib'
import {PAGE,neighbours,preview,site,until as wait} from './devices.mjs'
const until=(what,check,seconds=5)=>wait(what,check,seconds)
const read=async s=>{const parts=[];for await(const b of s)parts.push(b);return Buffer.concat(parts)}
async function open(t,handle,upgrade,more){
  const [a,b]=await neighbours(t,more),dev=await site(t,handle,upgrade)
  await b.settings.change(()=>({serve:true}))
  return {a,b,dev,p:await preview(a,b,dev.port)}
}
const doc={'sec-fetch-dest':'iframe','sec-fetch-site':'same-origin'}

describe('preview pages',{concurrency:true},()=>{
test('every preview has an origin of its own, and only the page that was let in gets anything',async t=>{
  const {a,b,dev,p}=await open(t,(q,s)=>s.end('ok'))
  const two=await preview(a,b,dev.port)
  assert.match(p.host,/^[0-9a-f]{32}\.localhost:\d+$/);assert.notEqual(p.host.split('.')[0],two.host.split('.')[0]);assert.notEqual(p.port,two.port)
  const flags=p.login.headers['set-cookie'][0]
  for(const f of ['HttpOnly','Secure','SameSite=None','Partitioned','Path=/'])assert(flags.includes(f),f)
  assert(!/domain/i.test(flags))
  const count=dev.seen.length,get=(headers,o={})=>p.bare('/',{...o,headers:{cookie:p.cookie,...headers}}).then(r=>r.status)
  assert.equal(await p.bare('/').then(r=>r.status),403)
  assert.equal(await p.bare('/',{headers:{cookie:two.cookie}}).then(r=>r.status),403,'cookies are not shared between previews')
  assert.equal(await get({host:'127.0.0.1:'+p.port}),421);assert.equal(await get({host:two.host}),421)
  assert.equal(await get({'sec-fetch-site':'cross-site'}),403);assert.equal(await get({origin:PAGE}),403)
  assert.equal(await get({},{method:'POST'}),403,'writing needs the exact origin')
  assert.equal(await get({origin:'null'},{method:'POST'}),403);assert.equal(await get({origin:two.origin},{method:'DELETE'}),403)
  await assert.rejects(p.socket('/',{origin:PAGE}).then(r=>{if(r.status!==101)throw Error(r.status)}))
  assert.equal((await p.bare('/__dslink_preview__/to',{headers:{cookie:p.cookie}})).status,403)
  assert.equal(dev.seen.length,count,'none of these reached the web server')
  assert.equal(await get({origin:p.origin},{method:'POST'}),200)
  const entry=await p.bare('/__dslink_preview__')
  assert.match(entry.headers['content-security-policy'],new RegExp("default-src 'none'.*frame-ancestors 'self' "+PAGE.replace(/[.]/g,'\\.')))
  assert.equal(entry.headers['referrer-policy'],'no-referrer')
})

test('headers are built anew: no logins in either direction, no trace of DSLINK',async t=>{
  const {dev,p}=await open(t,(q,s)=>{
    s.writeHead(200,{'set-cookie':['a=1','b=2'],'clear-site-data':'"*"','x-dslink-preview':'login','x-custom':'kept','content-security-policy':"default-src 'self'",connection:'x-listed, close','x-listed':'1','access-control-allow-origin':'*'});s.end()
  })
  const r=await p.get('/a%20b?c=%2F',{headers:{origin:p.origin,referer:p.origin+'/from?x',authorization:'Basic QQ==','proxy-authorization':'x','x-forwarded-for':'1.2.3.4',forwarded:'for=1','x-dsh-link':'0'.repeat(32),'x-dslink-lease':'x','x-mine':'kept',connection:'x-hop','x-hop':'1','if-none-match':'"e"'}})
  const {url,headers:h}=dev.seen.at(-1)
  assert.equal(url,'/a%20b?c=%2F')
  assert.deepEqual([h.host,h.origin,h.referer],['localhost:'+dev.port,'http://localhost:'+dev.port,'http://localhost:'+dev.port+'/from?x'])
  assert.deepEqual([h['x-mine'],h['if-none-match']],['kept','"e"'])
  for(const x of ['cookie','authorization','proxy-authorization','x-forwarded-for','forwarded','x-dsh-link','x-dslink-lease','x-hop'])assert.equal(h[x],undefined,x)
  for(const x of ['set-cookie','clear-site-data','x-dslink-preview','x-listed'])assert.equal(r.headers[x],undefined,x)
  assert.equal(r.headers['x-custom'],'kept')
  assert.equal(r.headers['content-security-policy'],"default-src 'self', frame-ancestors 'self' "+PAGE,'the policy of the page is kept')
  await p.get('/',{headers:{referer:'http://elsewhere.test/secret'}});assert.equal(dev.seen.at(-1).headers.referer,undefined)
})

test('bodies of any size and kind arrive unchanged, both ways',async t=>{
  const big=randomBytes(6e6),sum=b=>createHash('sha256').update(b).digest('hex')
  const {p}=await open(t,async(q,s)=>{
    if(q.url==='/up')return s.end(sum(await read(q))+' '+(q.headers['content-length']||q.headers['transfer-encoding']))
    if(q.url==='/gzip')return s.writeHead(200,{'content-encoding':'gzip','content-type':'text/plain'}).end(gzipSync('squeezed'))
    if(q.url==='/304')return s.writeHead(304,{etag:'"e"'}).end()
    if(q.url==='/404')return s.writeHead(404,{'content-type':'text/plain'}).end('not here')
    const m=/bytes=(\d+)-(\d+)/.exec(q.headers.range||'')
    if(m)return s.writeHead(206,{'content-range':`bytes ${m[1]}-${m[2]}/${big.length}`,'accept-ranges':'bytes'}).end(big.subarray(+m[1],+m[2]+1))
    s.writeHead(200,{'content-length':big.length}).end(q.method==='HEAD'?undefined:big)
  })
  const origin={origin:p.origin}
  assert.equal((await p.get('/up',{method:'POST',body:big,headers:{...origin,'transfer-encoding':'chunked'}})).body,sum(big)+' chunked')
  assert.equal((await p.get('/up',{method:'PUT',body:'12345',headers:{...origin,'content-length':5}})).body,sum('12345')+' 5')
  assert.equal((await p.get('/up',{method:'DELETE',body:'x',headers:{...origin,'content-length':1}})).body,sum('x')+' 1')
  assert.equal(sum(await read(await p.get('/big',{raw:true}))),sum(big))
  const part=await p.get('/big',{raw:true,headers:{range:'bytes=10-29'}})
  assert.deepEqual([part.statusCode,part.headers['content-range']],[206,'bytes 10-29/6000000']);assert((await read(part)).equals(big.subarray(10,30)))
  const none=await p.get('/big',{method:'HEAD'});assert.deepEqual([none.headers['content-length'],none.body],['6000000',''])
  const z=await p.get('/gzip',{raw:true});assert.equal(z.headers['content-encoding'],'gzip');assert((await read(z)).equals(gzipSync('squeezed')))
  assert.deepEqual([(await p.get('/304')).status,(await p.get('/304')).headers.etag],[304,'"e"'])
  // The page's own errors are shown as they are.
  const missing=await p.get('/404',{headers:doc});assert.deepEqual([missing.status,missing.body],[404,'not here']);assert.equal(p.state().state,'ready')
})

test('events arrive one by one, and a page that leaves stops them at the source',async t=>{
  let res
  const {dev,p}=await open(t,(q,s)=>{res=s;s.writeHead(200,{'content-type':'text/event-stream'}).flushHeaders()})
  const r=await p.get('/events',{raw:true});r.setEncoding('utf8')
  assert.equal(r.headers['content-type'],'text/event-stream','headers do not wait for the first event')
  for(const n of [1,2,3]){const next=once(r,'data');res.write('data: '+n+'\n\n');assert.equal((await next)[0],'data: '+n+'\n\n')}
  const over=once(res,'close');r.on('error',()=>{}).destroy();await over
  assert.equal(p.state().state,'ready');await until('released',()=>dev.sockets.size===0)
})

test('a slow reader makes the server wait instead of filling memory',async t=>{
  let sent=0
  const block=Buffer.alloc(65536),{p}=await open(t,(q,s)=>{
    if(q.url!=='/flood')return s.end('quick')
    const go=()=>{while(!s.destroyed&&s.write(block))sent+=block.length;s.once('drain',go)};go()
  })
  const slow=await p.get('/flood',{raw:true})
  let last=-1;await until('paused',async()=>{const same=sent===last;last=sent;await new Promise(r=>setTimeout(r,300));return same})
  assert(sent<40e6,'only '+sent+' bytes were taken from the server')
  assert.equal((await p.get('/other')).body,'quick','the rest of the page is not held up')
  slow.destroy()
})

test('an answer that breaks off never looks complete',async t=>{
  const {p}=await open(t,(q,s)=>{
    if(q.url==='/fixed')s.writeHead(200,{'content-length':400000})
    s.write(Buffer.alloc(200000));setTimeout(()=>s.destroy(),50)
  })
  for(const path of ['/fixed','/chunked'])await assert.rejects(p.get(path),/aborted/,path)
})

test('downloads that nobody reads hold up neither the sessions nor the rest of the preview',async t=>{
  const {a,b,p}=await open(t,(q,s)=>{
    if(q.url==='/still')return s.end('still here')
    if(q.method==='POST')return // never reads what it is sent
    s.writeHead(200);const more=()=>{while(!s.destroyed&&s.write(Buffer.alloc(65536)));s.once('drain',more)};more()
  })
  const stuck=await Promise.all([1,2,3,4].map(i=>p.get('/video'+i,{raw:true})))
  const up=[1,2,3].map(()=>net.connect(p.port,'127.0.0.1').on('error',()=>{}))
  for(const s of up){
    s.write('POST /up HTTP/1.1\r\nHost: '+p.host+'\r\nOrigin: '+p.origin+'\r\nCookie: '+p.cookie+'\r\nContent-Length: 90000000\r\n\r\n')
    const more=()=>{while(!s.destroyed&&s.write(Buffer.alloc(65536)));s.once('drain',more)};more()
  }
  t.after(()=>[...stuck,...up].forEach(s=>s.destroy()))
  await new Promise(r=>setTimeout(r,1500))
  const soon=x=>Promise.race([x,new Promise((_,no)=>setTimeout(no,3000,Error('held up')).unref())])
  assert.equal((await soon(a.link.catalog(b.me.id)))[0].title,'desk SECRET-TITLE')
  assert.equal((await soon(p.get('/still'))).body,'still here')
  b.shows.revoke();await until('revoked',()=>p.state().state==='closed',1);assert.equal(p.state().reason,'revoked')
})

test('WebSockets work both ways, close cleanly, and nothing else can be upgraded',async t=>{
  let ended=false
  const accept=k=>createHash('sha1').update(k+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  const {dev,p}=await open(t,(q,s)=>s.end('ok'),(q,s)=>{
    if(q.url==='/no')return s.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
    s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSet-Cookie: x=1\r\nSec-WebSocket-Protocol: vite-hmr\r\nSec-WebSocket-Accept: '+accept(q.headers['sec-websocket-key'])+'\r\n\r\nhello')
    s.on('data',b=>s.write('echo '+b)).on('end',()=>{ended=true;s.end('bye')})
  })
  const ws=await p.socket('/hmr?token=x',{'sec-websocket-protocol':'vite-hmr'})
  assert.equal(ws.headers['sec-websocket-protocol'],'vite-hmr');assert.equal(ws.headers['set-cookie'],undefined);assert.equal(ws.headers['sec-websocket-accept'],accept('AAAAAAAAAAAAAAAAAAAAAA=='))
  const h=dev.seen.at(-1).headers;assert.deepEqual([h.origin,h.host,h.cookie],['http://localhost:'+dev.port,'localhost:'+dev.port,undefined])
  let got=String(ws.head);ws.socket.on('data',b=>{got+=b})
  await until('greeting',()=>got==='hello')
  ws.socket.write('one');await until('echo',()=>got==='helloecho one')
  ws.socket.end();await until('last words',()=>got.endsWith('bye')&&ended)
  assert.equal((await p.socket('/no').then(r=>r.status)),403)
  for(const wrong of [{upgrade:'h2c'},{'sec-websocket-version':'8'},{'sec-websocket-key':'short'}])
    assert.notEqual((await p.socket('/hmr',wrong).catch(()=>({}))).status,101)
})

test('ambiguous requests never get through',async t=>{
  const {dev,p}=await open(t,(q,s)=>s.end('ok')),count=dev.seen.length
  const raw=text=>new Promise(r=>{const s=net.connect(p.port,'127.0.0.1');let got='';s.on('error',()=>{}).on('data',b=>{got+=b}).on('close',()=>r(got.slice(9,12)));s.write(text);setTimeout(()=>s.destroy(),400)})
  const start=(line,...h)=>[line,'Host: '+p.host,'Cookie: '+p.cookie,'Origin: '+p.origin,...h,'',''].join('\r\n')
  assert.equal(await raw(start('GET / HTTP/1.1')),'200')
  assert.equal(await raw(start('POST / HTTP/1.1','Content-Length: 3','Transfer-Encoding: chunked')),'400')
  assert.equal(await raw(start('POST / HTTP/1.1','Content-Length: 3','Content-Length: 4')),'400')
  assert.equal(await raw(start('GET / HTTP/1.1','Host: evil.test')),'421')
  assert.equal(await raw(start('GET http://localhost:'+dev.port+'/ HTTP/1.1')),'403')
  assert.equal(await raw(start('GET //evil.test/ HTTP/1.1')),'403')
  assert.equal(await raw(start('CONNECT localhost:22 HTTP/1.1')),'')
  assert.equal(dev.seen.length,count+1)
})

test('redirects stay on the same server, other targets are named but not opened',async t=>{
  let to;const {dev,p}=await open(t,(q,s)=>s.writeHead(302,{location:to}).end())
  const at=async x=>{to=x;return p.get('/dir/x',{headers:doc})}
  for(const [x,y] of [['/login','/login'],['next?a=1#b','/dir/next?a=1#b'],['http://localhost:'+dev.port+'/z','/z'],['http://127.0.0.1:'+dev.port+'/z','/z'],['//localhost:'+dev.port+'/z','/z']])
    assert.equal((await at(x)).headers.location,p.origin+y)
  for(const [x,y] of [['http://localhost:3999/admin?key=SECRET','http://localhost:3999'],['https://localhost:'+dev.port+'/','https://localhost:'+dev.port],['//evil.test/','http://evil.test'],['http://user:pw@localhost:'+dev.port+'/','http://localhost:'+dev.port],['javascript:alert(1)','javascript:']]){
    const r=await at(x);assert.equal(r.status,502);assert.equal(r.headers.location,undefined);assert.match(r.body,/需要单独打开/)
    assert.deepEqual(p.state().problem,{kind:'target',target:y})
  }
})

test('pages that refuse to be embedded, or want a login, are explained and not forced',async t=>{
  let headers={},code=200;const {p}=await open(t,(q,s)=>s.writeHead(code,headers).end('x'))
  const kind=async h=>{headers=h;const r=await p.get('/',{headers:doc});return [p.state().problem?.kind,r]}
  assert.equal((await kind({}))[0],undefined)
  const [k,r]=await kind({'x-frame-options':'DENY'});assert.equal(k,'framing');assert.equal(r.headers['x-frame-options'],'DENY')
  assert.equal(r.headers['content-security-policy'],undefined,'a frame-ancestors would switch X-Frame-Options off')
  assert.equal((await kind({}))[0],undefined,'the next page is judged on its own')
  assert.equal((await kind({'content-security-policy':"default-src 'self'; frame-ancestors 'none'"}))[0],'framing')
  assert.equal((await kind({'content-security-policy':"frame-ancestors 'self'"}))[0],'framing')
  for(const ok of ['*','http:',PAGE,'http://127.0.0.1:*'])assert.equal((await kind({'content-security-policy':'frame-ancestors '+ok,'x-frame-options':'DENY'}))[0],undefined,ok)
  code=401;const [login,answer]=await kind({'www-authenticate':'Basic'});assert.equal(login,'login');assert.equal(answer.headers['www-authenticate'],undefined);assert.equal(answer.body,'x')
})

test('a page that refuses to be embedded from the start ends the preview, a frame inside a page does not',async t=>{
  const gone=async({a,b,p})=>{
    const s=await until('ended',()=>p.state().state==='closed'&&p.state());assert.equal(s.reason,'framing')
    await until('released',()=>!b.shows.status().visitors.length);assert.deepEqual([a.views.ports(),a.views.active()],[[],0])
  }
  for(const h of [{'x-frame-options':'DENY'},{'x-frame-options':'SAMEORIGIN'},{'content-security-policy':"default-src 'self'; frame-ancestors 'none'"}]){
    const x=await open(t,(q,s)=>q.url==='/'?s.writeHead(302,{location:'/home'}).end():s.writeHead(200,{...h,'content-length':9}).write('part')) // never finishes
    assert.equal((await x.p.get('/',{headers:doc})).status,302);assert.equal(x.p.state().state,'connecting','a redirect is not a page yet')
    const r=await x.p.get('/home',{headers:doc})
    for(const k in h)assert.equal([r.headers[k]].flat()[0],h[k]);assert.equal(r.body,'')
    await gone(x);assert.equal(x.dev.sockets.size,0)
  }
  const {b,p}=await open(t,(q,s)=>s.writeHead(200,q.url==='/inner'?{'x-frame-options':'DENY'}:{}).end('x'))
  assert.equal((await p.get('/',{headers:doc})).body,'x');assert.equal((await p.get('/inner',{headers:doc})).headers['x-frame-options'],'DENY')
  assert.deepEqual([p.state().state,p.state().problem?.kind,b.shows.status().visitors.length],['ready','framing',1])
  assert.equal((await p.get('/',{headers:doc})).body,'x','the page itself goes on')
})

test('the first page has to come in time, what follows takes as long as it likes',async t=>{
  const short={a:{limits:{first:700}}},ended=async({a,b,dev,p},reason)=>{
    assert.equal((await until('ended',()=>p.state().state==='closed'&&p.state(),3)).reason,reason)
    await until('released',()=>!b.shows.status().visitors.length&&dev.sockets.size===0);assert.deepEqual([a.views.ports(),a.views.active()],[[],0])
  }
  await Promise.all([
    // Takes the request and says nothing, at once or after a redirect. The tab goes on asking meanwhile.
    ...['/','/late'].map(async at=>{
      const x=await open(t,(q,s)=>{if(q.url!==at)s.writeHead(302,{location:at}).end()},undefined,short),r=x.p.get(at==='/'?'/':'/go',{headers:doc})
      if(at==='/')await assert.rejects(r)
      else{assert.equal((await r).status,302);await assert.rejects(x.p.get(at,{headers:doc}))}
      await ended(x,'slow')
    }),
    // Hangs up without a word: there is a server, but not one for web pages.
    (async()=>{const x=await open(t,q=>q.socket.destroy(),undefined,short);assert.equal((await x.p.get('/',{headers:doc})).status,502);await ended(x,'service')})(),
    // Nobody came for the page.
    (async()=>ended(await open(t,(q,s)=>s.end('ok'),undefined,short),'silent'))(),
    // Once it is there, open streams and slow bodies are left alone, and so is loading it again.
    (async()=>{
      const {p}=await open(t,(q,s)=>{if(q.url==='/slow')return setTimeout(()=>s.end('slow'),1200);s.writeHead(200).write('a');if(q.url!=='/events')setTimeout(()=>s.end('b'),1200)},
        (q,s)=>s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'),short)
      const first=p.get('/',{headers:doc});await until('shown',()=>p.state().state==='ready')
      const sse=await p.get('/events',{raw:true}),ws=await p.socket('/hmr');let cut=0;for(const x of [sse,ws.socket])x.on('error',()=>{}).on('close',()=>cut++).resume()
      assert.equal((await first).body,'ab');assert.equal((await p.get('/slow',{headers:doc})).body,'slow')
      assert.equal(cut,0);assert.equal(p.state().state,'ready')
    })()
  ])
})

test('a server that stops ends the preview, and nothing is tried again',async t=>{
  const handle=(q,s)=>s.end('ok'),{a,b,dev,p}=await open(t,handle,(q,s)=>s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'))
  assert.equal((await p.get('/')).body,'ok')
  const ws=await p.socket('/hmr'),cut=new Promise(r=>ws.socket.on('error',()=>{}).once('close',r).resume())
  dev.stop();await cut
  assert.equal((await until('ended',()=>p.state().state==='closed'&&p.state())).reason,'service')
  assert.deepEqual(b.shows.status().visitors,[])
  // Nothing there from the start.
  const none=await preview(a,b,dev.port),r=await none.get('/',{headers:doc}).catch(()=>({status:502}))
  assert.equal(r.status,502);assert.equal((await until('ended',()=>none.state().state==='closed'&&none.state())).reason,'service')
})

test('a write that is cut off is not repeated',async t=>{
  let posts=0;const {a,b,p}=await open(t,(q,s)=>{if(q.method==='POST'){posts++;q.resume()}else s.end('ok')})
  const lost=assert.rejects(p.get('/save',{method:'POST',body:'once',headers:{origin:p.origin}}))
  await until('arrived',()=>posts===1)
  ;(await a.link.hold(b.me.id)).session.destroy()
  await lost
  await until('connected again',()=>a.title(b.me.id).catch(()=>{}))
  await new Promise(r=>setTimeout(r,300))
  assert.equal(posts,1)
})

test('more requests than allowed are turned away until others finish',async t=>{
  const held=[],{p}=await open(t,(q,s)=>{if(q.url==='/hold')held.push(s);else s.end('ok')},undefined,{a:{limits:{streams:3}},b:{limits:{streams:3}}})
  const waiting=[1,2,3].map(()=>p.get('/hold'))
  await until('held',()=>held.length===3)
  assert.equal((await p.get('/')).status,503);assert.equal(p.state().problem.kind,'busy')
  held.forEach(s=>s.end());await Promise.all(waiting)
  assert.equal((await p.get('/')).body,'ok')
})

test('a hundred previews leave nothing behind',async t=>{
  const {a,b,dev,p}=await open(t,(q,s)=>s.end('ok'));a.views.close(p)
  await b.settings.change(()=>({rules:[{device:a.me.id,port:dev.port}]}))
  const servers=()=>process.getActiveResourcesInfo().filter(x=>x==='TCPServerWrap').length,before=servers()
  for(let i=0;i<100;i++){const p=await preview(a,b,dev.port);await p.get('/');a.views.close(p)}
  await until('all released',()=>!b.shows.status().visitors.length&&!a.views.active()&&!a.views.ports().length&&dev.sockets.size===0,5)
  assert(servers()<=before+2)
})
})
