// Who may see which port of another device, over real tunnels between two devices.
import test,{describe} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {SESSION,ask,enter,neighbours,preview,site,until as wait} from './devices.mjs'
const until=(what,check,seconds=5)=>wait(what,check,seconds)
const page=(q,s)=>s.end('page '+q.url)
const closed=async(a,p,reason)=>{const s=await until(reason,()=>{const s=a.views.status(p);return /closed|lost/.test(s.state)&&s});assert.equal(s.reason,reason);return s}

describe('previews',{concurrency:true},()=>{
test('nothing is shown until the owner turns it on and allows this port, once',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page),other=await site(t,page)
  await closed(a,ask(a,b,dev.port),'disabled')
  await b.settings.change(()=>({serve:true}))
  const p=ask(a,b,dev.port)
  const [request]=await until('request',()=>{const r=b.shows.status().requests;return r.length&&r})
  assert.deepEqual([request.name,request.port,request.session,request.device],['laptop',dev.port,SESSION,a.me.id])
  await until('told that it waits',()=>a.views.status(p).asked)
  assert.throws(()=>a.views.entry(p),/已结束/)
  assert.equal(dev.sockets.size,0,'the port is not even tried before')
  assert.equal(b.shows.decide(request.id,true),true)
  assert.equal(b.shows.decide(request.id,true),false,'an old request cannot be answered again')
  await until('page',()=>a.views.status(p).state==='connecting'&&a.views.ports().length)
  const tab=await enter(a.views.entry(p).url)
  assert.equal((await tab.get('/x?y=1')).body,'page /x?y=1')
  assert.equal(a.views.status(p).state,'ready')
  assert.equal(other.seen.length,0)
  assert(!JSON.stringify([a.views.status(p),a.views.states(),b.shows.status()]).match(/[0-9a-f]{48}/),'the permission itself stays inside both programs')
  // Opening it once more asks once more.
  const again=ask(a,b,dev.port)
  await until('second request',()=>b.shows.status().requests.length===1)
  b.shows.decide(b.shows.status().requests[0].id,false)
  await closed(a,again,'rejected')
  assert.equal((await tab.get('/still')).status,200)
})

test('the same click is one request, and a used request is worth nothing',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page)
  await b.settings.change(()=>({serve:true}))
  const one=ask(a,b,dev.port,{requestId:'same'}),two=ask(a,b,dev.port,{requestId:'same'})
  assert.equal(one.previewId,two.previewId)
  await until('request',()=>b.shows.status().requests.length===1)
  // Sent again from outside this program, on another stream.
  const {session}=await a.link.hold(b.me.id),said=[]
  const c=session.request({':method':'POST',':path':'/preview/v1/control'},{endStream:false})
  c.on('data',x=>said.push(String(x)));c.write(JSON.stringify({op:'preview.request',requestId:'same',sessionId:SESSION,port:dev.port})+'\n')
  await until('refusal',()=>said.join('').includes('duplicate'))
  assert.equal(b.shows.status().requests.length,1)
})

test('requests that make no sense are refused before anybody is asked',async t=>{
  const [a,b]=await neighbours(t)
  await b.settings.change(()=>({serve:true}))
  for(const port of [80,1023,65536,'5173',undefined,5173.5])assert.throws(()=>ask(a,b,port),/端口/)
  for(const path of ['x','//evil.test/','/\\evil','/a b','http://localhost:5173/'])assert.throws(()=>ask(a,b,5173,{path}),/路径/)
  assert.throws(()=>ask(a,b,5173,{sessionId:'session-of-nobody'}),/哪台设备/)
  assert.throws(()=>ask(a,b,5173,{deviceId:'c'.repeat(40)}),/哪台设备/)
  await closed(a,ask(a,b,b.web),'port') // the DSH of the other device
  await closed(a,ask(a,b,b.lan.port()),'port')
  a.homes.set('session-gone',b.me.id)
  await closed(a,ask(a,b,5173,{sessionId:'session-gone'}),'session')
  assert.equal(b.shows.status().requests.length,0)
  // The other end does not rely on any of that.
  const {session}=await a.link.hold(b.me.id)
  const talk=async text=>{const c=session.request({':method':'POST',':path':'/preview/v1/control'},{endStream:false});let said='';c.on('error',()=>{}).on('data',x=>{said+=x});c.write(text);await new Promise(r=>c.on('close',r));return said}
  assert.match(await talk(JSON.stringify({op:'preview.request',requestId:'r1',sessionId:SESSION,port:22})+'\n'),/"port"/)
  assert.equal(await talk('not json\n'),'');assert.equal(await talk('{"op":"preview.decide","allow":true}\n'),'')
  assert.equal(await talk('x'.repeat(9000)),'')
  const s=session.request({':method':'POST',':path':'/preview/v2/anything'},{endStream:false});await new Promise(r=>s.on('error',()=>{}).on('close',r))
  assert.equal(b.seen.filter(x=>x.url!=='/api/dsh-link').length,0,'nothing falls through to DSH')
})

test('an unanswered request ends by itself, and a withdrawn one cannot be granted any more',async t=>{
  const [a,b]=await neighbours(t,{b:{limits:{request:300}}}),dev=await site(t,page)
  await b.settings.change(()=>({serve:true}))
  await closed(a,ask(a,b,dev.port),'timeout')
  assert.equal(b.shows.status().requests.length,0)
  // Cancelled here and allowed there at the same moment, in both orders.
  for(const first of ['cancel','allow']){
    const p=ask(a,b,dev.port),r=await until('request',()=>b.shows.status().requests[0])
    if(first==='cancel'){a.views.close(p);b.shows.decide(r.id,true)}
    else{b.shows.decide(r.id,true);a.views.close(p)}
    await until('nothing left',()=>!b.shows.status().visitors.length&&!b.shows.status().requests.length)
    assert.equal(a.views.status(p).reason,'user')
  }
  assert.deepEqual(a.views.ports(),[]);assert.equal(dev.seen.length,0)
})

test('a request is worth nothing once its minute is over, even if no timer has noticed',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page),real=Date.now
  await b.settings.change(()=>({serve:true}))
  // As after sleep: the clock has moved on and the timers have not.
  const at=(time,run)=>{Date.now=()=>time;try{return run()}finally{Date.now=real}}
  const asked=async()=>{const p=ask(a,b,dev.port);return [p,await until('request',()=>b.shows.status().requests[0])]}
  for(const [late,checked] of [[0,false],[1000,false],[1000,true]]){
    const [p,r]=await asked()
    assert.equal(at(r.until+late,()=>{if(checked)b.shows.check();return b.shows.decide(r.id,true)}),false)
    assert.deepEqual([b.shows.status().visitors,b.shows.status().requests],[[],[]])
    assert.equal(b.shows.decide(r.id,true),false,'and stays that way')
    await closed(a,p,'timeout')
  }
  const [p,r]=await asked()
  at(r.until-1,()=>b.shows.check())
  assert.equal(at(r.until-1,()=>b.shows.decide(r.id,true)),true,'the last moment still counts')
  a.views.close(p);await until('released',()=>!b.shows.status().visitors.length)
  // Switched off in the file while the question is on screen.
  const [q,s]=await asked()
  writeFileSync(join(b.dir,'preview.json'),JSON.stringify({serve:false}))
  assert.equal(b.shows.decide(s.id,true),false);await closed(a,q,'disabled')
  assert.deepEqual(b.shows.status().visitors,[]);assert.equal(dev.seen.length,0)
})

test('ending it on either side cuts what is open, at once',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,(q,s)=>{s.write('data: 1\n\n')},(q,s)=>{s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')})
  await b.settings.change(()=>({serve:true}))
  for(const side of ['owner','tab','switch','all']){
    const p=await preview(a,b,dev.port),ws=await p.socket('/hmr'),sse=await p.get('/events',{raw:true})
    assert.equal(ws.status,101)
    const cut=Promise.all([ws.socket,sse].map(x=>new Promise(r=>x.on('error',()=>{}).once('close',r).resume())))
    const [{id}]=b.shows.status().visitors
    if(side==='owner')b.shows.revoke(id)
    if(side==='tab')a.views.close(p)
    if(side==='all')b.shows.revoke()
    if(side==='switch'){await b.settings.change(()=>({serve:false}));b.shows.check()}
    await cut
    await until('server released',()=>dev.sockets.size===0)
    assert.deepEqual(b.shows.status().visitors,[])
    const now=await until('told',()=>{const s=p.state();return s.state==='closed'&&s})
    assert.equal(now.reason,side==='tab'?'user':'revoked')
    await assert.rejects(p.get('/'),'its address is gone')
    assert.equal(a.views.active(),0)
    if(side==='switch')await b.settings.change(()=>({serve:true}))
  }
  assert.equal(b.hosts(),'laptop','the devices stay connected')
})

test('a permission belongs to one connection, and is not worth anything on another',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page)
  await b.settings.change(()=>({serve:true}))
  const p=await preview(a,b,dev.port),{session}=await a.link.hold(b.me.id)
  const status=lease=>new Promise(r=>{const s=session.request({':method':'POST',':path':'/preview/v1/stream',...lease&&{'x-dslink-lease':lease}},{endStream:false});s.on('error',()=>{}).once('response',h=>{r(h[':status']);s.destroy()})})
  assert.equal(await status(),403);assert.equal(await status('0'.repeat(48)),403)
  const before=dev.seen.length
  session.destroy()
  assert.equal((await closed(a,p,'offline')).state,'lost')
  await until('ended there too',()=>!b.shows.status().visitors.length)
  await assert.rejects(p.get('/'))
  // The connection comes back by itself. The preview does not.
  assert.equal(await until('connected',()=>a.title(b.me.id).catch(()=>{})),'desk SECRET-TITLE')
  assert.equal(a.views.status(p).state,'lost');assert.equal(dev.seen.length,before)
  const next=await preview(a,b,dev.port)
  assert.notEqual(next.origin,p.origin);assert.equal((await next.get('/')).status,200)
})

test('a device that loses access loses its previews with it',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page)
  await b.settings.change(()=>({serve:true}))
  const p=await preview(a,b,dev.port),waiting=ask(a,b,dev.port)
  await until('request',()=>b.shows.status().requests.length)
  b.lan.remove(a.me.id)
  await until('gone',()=>!b.shows.status().visitors.length&&!b.shows.status().requests.length)
  await until('told',()=>p.state().state!=='ready'&&p.state().state!=='connecting')
  await until('told',()=>a.views.status(waiting).state!=='waiting')
  await assert.rejects(p.get('/'))
})

test('permissions given in advance: one device, one port, for a day, and still a fresh permission each time',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page),file=join(b.dir,'preview.json')
  const other=ask
  await b.settings.change(()=>({serve:true,rules:[{device:a.me.id,port:dev.port,until:Date.now()+1e6},{device:'c'.repeat(40),port:5999}]}))
  if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600)
  const p=await preview(a,b,dev.port)
  assert.equal((await p.get('/')).status,200);assert.equal(b.shows.status().requests.length,0)
  const q=other(a,b,5999)
  await until('others are asked for',()=>b.shows.status().requests.length===1)
  a.views.close(q)
  // Written by hand by an administrator. It counts without a restart, also for what is already open.
  writeFileSync(file,JSON.stringify({serve:true,rules:[{device:a.me.id,port:dev.port,until:Date.now()-1}]}))
  b.shows.check()
  await closed(a,p,'revoked')
  writeFileSync(file,'{broken')
  assert.equal(b.settings.read().serve,false);assert.match(b.settings.read().problem,/preview\.json/)
  await assert.rejects(b.settings.change(()=>({serve:true})),/preview\.json/)
  assert.equal(readFileSync(file,'utf8'),'{broken','an unreadable file is not overwritten')
})

test('permissions, links and silent tabs run out',async t=>{
  const [a,b]=await neighbours(t,{a:{limits:{silence:1500,entry:400}},b:{limits:{lease:3000}}}),dev=await site(t,page)
  await b.settings.change(()=>({serve:true}))
  const p=await preview(a,b,dev.port),late=a.views.entry(p).url
  await sleep(450)
  assert.equal((await enter(late)).login.status,403)
  const once=a.views.entry(p).url
  assert.equal((await enter(once)).login.status,204);assert.equal((await enter(once)).login.status,403,'a link works once')
  for(let i=0;i<8;i++){await sleep(220);a.views.status(p)}
  assert.notEqual(a.views.status(p).state,'closed','a tab that reports stays open')
  await closed(a,p,'expired')
  await until('no permission left',()=>!b.shows.status().visitors.length)
  // The other device may never say that it is done.
  await b.settings.change(()=>({rules:[{device:a.me.id,port:dev.port}]}))
  const {session}=await a.link.hold(b.me.id),raw=session.request({':method':'POST',':path':'/preview/v1/control'},{endStream:false})
  let said='';raw.on('error',()=>{}).on('data',x=>{said+=x});raw.write(JSON.stringify({op:'preview.request',requestId:'silent',sessionId:SESSION,port:dev.port})+'\n')
  const lease=await until('permission',()=>/"leaseId":"(\w+)"/.exec(said)?.[1]),s=session.request({':method':'POST',':path':'/preview/v1/stream','x-dslink-lease':lease},{endStream:false})
  await new Promise(r=>s.on('error',()=>{}).once('close',r).resume())
  await until('told',()=>said.includes('expired'))
  assert.equal(b.shows.status().visitors.length,0)
  const [c,d]=await neighbours(t,{a:{limits:{silence:300}}})
  await d.settings.change(()=>({serve:true}))
  await preview(c,d,dev.port)
  await until('tab that went away',()=>!d.shows.status().visitors.length&&!c.views.ports().length)
})

test('no more than four at a time, here and there',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page)
  await b.settings.change(()=>({serve:true}))
  const open=[];for(let i=0;i<4;i++)open.push(await preview(a,b,dev.port))
  assert.throws(()=>ask(a,b,dev.port),/最多同时打开 4 个/)
  const {session}=await a.link.hold(b.me.id),c=session.request({':method':'POST',':path':'/preview/v1/control'},{endStream:false})
  let said='';c.on('data',x=>{said+=x});c.write(JSON.stringify({op:'preview.request',requestId:'fifth',sessionId:SESSION,port:dev.port})+'\n')
  await until('refused there as well',()=>said.includes('limit'))
  a.views.close(open[0])
  await until('room again',()=>b.shows.status().visitors.length===3)
  assert.equal((await (await preview(a,b,dev.port)).get('/')).status,200)
})

test('a device without this feature is never sent anything of it',async t=>{
  const [a,b]=await neighbours(t,{b:{capabilities:undefined}})
  const [c,d]=await neighbours(t,{b:{capabilities:['something.else']}})
  await d.settings.change(()=>({serve:true}))
  await closed(c,ask(c,d,5173),'unsupported')
  assert.equal(d.shows.status().requests.length,0)
  assert.deepEqual((await a.link.about(b.me.id)).capabilities,['preview.http.v1'])
})

test('switched off here, nothing opens and what is open ends',async t=>{
  const [a,b]=await neighbours(t),dev=await site(t,page)
  await b.settings.change(()=>({serve:true}))
  const p=await preview(a,b,dev.port)
  a.views.stop()
  assert.equal(p.state().reason,'off')
  await until('ended there',()=>!b.shows.status().visitors.length)
})
})
