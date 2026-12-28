import {describe,test} from 'node:test'
import assert from 'node:assert/strict'
import tls from 'node:tls'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {once} from 'node:events'
import {device,freePort,until} from './devices.mjs'
import {lanAddress,pairingKey,prove} from '../plugin/lan.js'
import {secureClient,tlsOptions} from '../plugin/tunnel.js'
import {admit,expel,mergeMembers,rename,validMembers} from '../plugin/roster.js'

async function pair(server,client){
  if(!server.lan.status().serve)server.lan.serve(true)
  const {code}=await until('pairing code',()=>{const p=server.lan.status().pairing;if(!p&&server.lan.status().running)server.lan.newCode();return p})
  client.lan.find()
  await until(client.name+' finds '+server.name,()=>client.lan.status().nearby.some(n=>n.id===server.me.id))
  await client.lan.join(server.me.id,code)
}
const sees=(d,...names)=>until(d.name+' sees '+names,()=>d.hosts()===names.sort().join())

// Mostly waiting for each other, so they run side by side.
describe('local network',{concurrency:true},()=>{
test('paired devices find the local server and see each other as workspaces',async t=>{
  const port=freePort(),[a,b,c]=await Promise.all(['a','b','c'].map(n=>device(t,n,{port})))
  a.lan.serve(true)
  await until('server',()=>a.lan.status().running)
  b.lan.find()
  await until('nearby',()=>b.lan.status().nearby.length)
  assert.equal(b.lan.status().nearby[0].code,a.lan.status().code,'both screens show the same safety code')
  assert.equal(a.lan.status().members.length,0,'finding a server grants nothing')
  await assert.rejects(b.lan.join(a.me.id,'AAAA-AAAA'),/配对码不正确/)
  assert.equal(a.lan.status().members.length,0)
  await pair(a,b);await pair(a,c)
  await Promise.all([sees(a,'b','c'),sees(b,'a','c'),sees(c,'a','b')])
  // Clients reach the server, each other, and the server reaches them.
  assert.equal(await b.title(a.me.id),'a SECRET-TITLE')
  assert.equal(await b.title(c.me.id),'c SECRET-TITLE')
  assert.equal(await a.title(b.me.id),'b SECRET-TITLE')
  assert.equal(c.seen.at(-1).source,b.me.id,'the target knows which device is asking')
  const web=await b.browser(c.me.id)
  assert.equal(String((await web('/x',{method:'POST',body:'hi'})).body),'c:hi')
  assert.equal((await web('/big')).body.length,9e6)
  const {socket}=await web('/ws',{headers:{connection:'Upgrade',upgrade:'websocket'}})
  socket.write('ping')
  assert.equal(String(await new Promise(r=>socket.once('data',r))),'c echo ping')
})

test('a new name reaches every member, also one that was away',async t=>{
  const port=freePort(),[a,b,c]=await Promise.all(['a','b','c'].map(n=>device(t,n,{port})))
  await pair(a,b);await pair(a,c)
  await Promise.all([sees(a,'b','c'),sees(b,'a','c'),sees(c,'a','b')])
  c.stop();await sees(a,'b')
  await b.rename('书房 Mac');await a.rename('desk')
  await Promise.all([sees(a,'书房 Mac'),sees(b,'desk')])
  assert.deepEqual([a.lan.status().name,b.lan.status().servers.map(s=>s.name)],['desk',['desk']])
  assert.equal(await b.title(a.me.id),'a SECRET-TITLE','it is still the same device')
  const again=await device(t,'c',{port,dir:c.dir})
  await sees(again,'desk','书房 Mac')
  const stranger=await device(t,'d',{port})
  stranger.lan.find()
  await until('nearby',()=>stranger.lan.status().nearby[0]?.name==='desk')
  await a.rename('tower');await until('announced',()=>stranger.lan.status().nearby[0]?.name==='tower',4)
})

test('several local servers form one network without duplicates, and any of them can go away',async t=>{
  const port=freePort(),[a,b,c,d]=await Promise.all(['a','b','c','d'].map(n=>device(t,n,{port})))
  await pair(a,c);await pair(a,b);await pair(a,d)
  b.lan.serve(true)
  for(const x of [c,d])await until(x.name+' joins both servers',()=>x.lan.status().servers.length===2)
  await until('servers join each other',()=>a.lan.status().servers.length===2&&b.lan.status().servers.length===2)
  await Promise.all([sees(a,'b','c','d'),sees(b,'a','c','d'),sees(c,'a','b','d'),sees(d,'a','b','c')])
  const web=await c.browser(d.me.id)
  assert.equal(String((await web('/1',{method:'POST',body:'1'})).body),'d:1')
  a.stop()
  await sees(c,'b','d')
  assert.equal(String((await web('/2',{method:'POST',body:'2'})).body),'d:2','the same window keeps working through the other server')
  b.lan.serve(false)
  await sees(c)
  assert.deepEqual(c.link.status().opened,[d.me.id])
  b.lan.serve(true)
  await sees(c,'b','d')
  assert.equal(String((await web('/3',{method:'POST',body:'3'})).body),'d:3','and after a gap without any server')
})

test('a device that hears no multicast joins by address and learns the other servers from members',async t=>{
  const port=freePort(),[a,b,c]=await Promise.all(['a','b','c'].map(n=>device(t,n,{port,deaf:n==='c'})))
  await pair(a,b)
  const {addresses:[address],pairing}=a.lan.status()
  await c.lan.join(address,pairing.code.toLowerCase().replace('-',' '))
  await sees(c,'a','b')
  b.lan.serve(true)
  await until('c knows both servers',()=>c.lan.status().servers.length===2)
  a.stop()
  await sees(c,'b')
  assert.equal(await c.title(b.me.id),'b SECRET-TITLE')
})

test('a code stops working when it is replaced or the server is turned off',async t=>{
  const port=freePort(),[a,b]=await Promise.all(['a','b'].map(n=>device(t,n,{port})))
  a.lan.serve(true);b.lan.find()
  await until('nearby',()=>b.lan.status().nearby.length&&a.lan.status().pairing)
  const {code}=a.lan.status().pairing
  a.lan.newCode()
  await assert.rejects(b.lan.join(a.me.id,code),/不正确/)
})

test('connections lost while a code is being checked leave nothing behind',async t=>{
  const port=freePort(),[a,b]=await Promise.all(['a','b'].map(n=>device(t,n,{port})))
  // The server disappears at any moment: the attempt always ends, with a reason.
  for(const ms of [0,3,10,25,50,80,120]){
    a.lan.serve(true)
    const {addresses:[address],pairing}=await until('server',()=>{const s=a.lan.status();return s.pairing&&s.addresses.length&&s})
    const attempt=b.lan.join(address,pairing.code).then(()=>'joined',e=>e.message)
    const off=new Promise(r=>setTimeout(()=>{a.lan.serve(false);r()},ms))
    const result=await Promise.race([attempt,new Promise(r=>setTimeout(r,5000,'stuck'))])
    assert.match(result,/^(joined|连接|配对码已过期)/)
    await off
  }
  b.lan.leave()
  // The joining device disappears after sending a valid proof, then comes back.
  a.lan.serve(true)
  const {addresses:[address],pairing}=await until('server',()=>{const s=a.lan.status();return s.pairing&&s.addresses.length&&s})
  const {socket}=await secureClient(lanAddress(address),b.me,'dslink-lan/1')
  const proof=prove(await pairingKey(pairing.code,socket),'client',b.me.id,a.me.id)
  socket.write(JSON.stringify({op:'pair',proof,name:'b'})+'\n',()=>socket.destroy())
  await new Promise(r=>setTimeout(r,300))
  await b.lan.join(address,pairing.code)
  await Promise.all([sees(a,'b'),sees(b,'a')])
})

test('leaving wins over a reconnection that is already under way',async t=>{
  const port=freePort(),[a,b]=await Promise.all(['a','b'].map(n=>device(t,n,{port})))
  await pair(a,b);await sees(b,'a')
  // A stand-in for a that answers slowly: b says hello, leaves, and only then is welcomed.
  const {addresses:[address]}=a.lan.status(),members=JSON.parse(readFileSync(join(a.dir,'lan.json'))).members
  a.stop()
  await sees(b)
  let welcomed
  const done=new Promise(r=>{welcomed=r})
  const slow=tls.createServer(tlsOptions(a.me,'dslink-lan/1'),s=>s.on('error',()=>{}).once('data',()=>{
    b.lan.leave()
    s.write(JSON.stringify({op:'welcome',members,servers:{}})+'\n');s.on('close',welcomed)
  }))
  t.after(()=>slow.close())
  slow.listen(lanAddress(address).port,'127.0.0.1')
  await done
  assert.deepEqual(b.lan.status().members,[])
  assert.deepEqual(b.lan.status().servers,[])
})

test('a window closes when its device stays away',async t=>{
  const port=freePort(),[a,b]=await Promise.all(['a','b'].map(n=>device(t,n,{port,graceMs:150})))
  await pair(a,b)
  await sees(b,'a')
  await b.browser(a.me.id)
  a.stop()
  await until('closed',()=>!b.link.status().opened.length,3)
})

test('two separate networks stay apart until someone pairs them, then become one',async t=>{
  const port=freePort(),[a,a2,b,b2]=await Promise.all(['a','a2','b','b2'].map(n=>device(t,n,{port})))
  await pair(a,a2);await pair(b,b2)
  await until('networks notice each other',()=>a2.lan.status().nearby.some(n=>n.id===b.me.id)&&b.lan.status().nearby.some(n=>n.id===a.me.id))
  await sees(a2,'a');await sees(b2,'b')
  await pair(b,a2) // any member can bring its network along
  await Promise.all([sees(a,'a2','b','b2'),sees(a2,'a','b','b2'),sees(b,'a','a2','b2'),sees(b2,'a','a2','b')])
  assert.equal(await a.title(b2.me.id),'b2 SECRET-TITLE')
})

test('removing a device ends its access everywhere, and pairing again restores it',async t=>{
  const port=freePort(),[a,b,c]=await Promise.all(['a','b','c'].map(n=>device(t,n,{port})))
  await pair(a,b);await pair(a,c)
  await sees(b,'a','c')
  const web=await c.browser(b.me.id)
  const {socket}=await web('/ws',{headers:{connection:'Upgrade',upgrade:'websocket'}})
  const cut=new Promise(r=>socket.once('close',r).on('error',()=>{}))
  b.lan.remove(c.me.id)
  await cut
  await Promise.all([sees(a,'b'),sees(b,'a'),sees(c)])
  await until('c is told',()=>/移出/.test(c.lan.status().notice))
  assert.deepEqual(c.lan.status().members,[])
  await pair(a,c)
  await Promise.all([sees(b,'a','c'),sees(c,'a','b')])
  c.lan.leave()
  await Promise.all([sees(b,'a'),sees(a,'b'),sees(c)])
  assert.equal(a.lan.status().members.length,1,'leaving is announced')
})

test('the network survives restarts, equal names stay distinguishable',async t=>{
  const port=freePort(),a=await device(t,'mac',{port}),b=await device(t,'mac',{port}),c=await device(t,'pc',{port})
  await pair(a,b);await pair(a,c)
  await until('two macs',()=>c.link.status().hosts.length===2)
  const names=c.link.status().hosts.map(h=>h.name)
  assert.deepEqual(names.sort(),[a,b].map(d=>'mac · '+d.lan.status().code.slice(0,4)).sort())
  b.stop()
  await until('one mac',()=>c.hosts()==='mac')
  const again=await device(t,'renamed',{port,dir:b.dir})
  await sees(c,'mac','renamed')
  assert.equal(again.me.id,b.me.id)
})

test('a second DSH with the same identity gives the server role to the first',async t=>{
  const port=freePort(),a=await device(t,'a',{port})
  a.lan.serve(true)
  await until('server',()=>a.lan.status().running)
  const twin=await device(t,'a',{port,dir:a.dir})
  await until('twin yields',()=>!twin.lan.status().running&&/让出/.test(twin.lan.status().notice))
  assert(a.lan.status().running)
})

test('strangers get nothing from a local server, expired codes and impostors are refused',async t=>{
  const port=freePort(),[a,b,evil]=await Promise.all(['a','b','evil'].map(n=>device(t,n,{port})))
  await pair(a,b)
  a.lan.serve(false);a.lan.serve(true)
  await until('server',()=>a.lan.status().addresses.length)
  const address=a.lan.status().addresses[0].replace(/^([^:]*)$/,'$1:47654')
  const {socket}=await secureClient(lanAddress(address),evil.me,'dslink-lan/1')
  socket.write('{"op":"hello"}\n')
  const reply=JSON.parse(await new Promise(r=>socket.once('data',b=>r(String(b)))))
  assert.deepEqual(reply,{op:'denied',reason:'unknown',members:{}},'not even the member list')
  await assert.rejects(b.lan.join(b.me.id,'ABCDEFGH'),/不在线/)
  await assert.rejects(evil.lan.join(address,'short'),/8 位/)
  // A fake server accepts any code, but cannot prove that it knows it.
  const fake=tls.createServer(tlsOptions(evil.me,'dslink-lan/1'),s=>s.on('error',()=>{}).once('data',()=>
    s.write(JSON.stringify({op:'welcome',proof:'0'.repeat(64),members:{[evil.me.id]:{t:1,r:1,name:'a'}}})+'\n')))
  t.after(()=>fake.close())
  await once(fake.listen(0,'127.0.0.1'),'listening')
  await assert.rejects(b.lan.join('127.0.0.1:'+fake.address().port,'ABCD-EFGH'),/无法证明/)
  assert.deepEqual(b.lan.status().members.map(m=>m.id),[a.me.id])
})
})

test('member lists merge to the same result in any order',()=>{
  const id=n=>String(n).repeat(40)
  const base=admit(admit({},id(1),'one'),id(2),'two')
  const x=expel(base,id(2)),y=rename(base,id(2),'zwei'),z=admit(base,id(3),'three')
  const all=(...l)=>l.reduce((m,n)=>mergeMembers(m,n)||m,{})
  const want=all(x,y,z)
  for(const order of [[x,z,y],[y,x,z],[y,z,x],[z,x,y],[z,y,x],[x,y,z,x,y]])assert.deepEqual(all(...order),want)
  assert(want[id(2)].gone&&want[id(2)].name==='zwei','a rename does not undo a removal')
  assert.equal(mergeMembers(want,x),undefined,'nothing new, nothing to pass on')
  assert(!all(want,admit(want,id(2),'two'))[id(2)].gone,'pairing again does')
  for(const bad of [null,[],{x:base[id(1)]},{[id(1)]:{t:-1,r:1,name:'a'}},{[id(1)]:{t:1,r:1,name:'a\nb'}},{[id(1)]:{t:1,r:1,name:''}}])assert.equal(validMembers(bad),false)
})
test('addresses typed by hand',()=>{
  assert.deepEqual(lanAddress(' 192.168.1.5 '),{host:'192.168.1.5',port:47654})
  assert.deepEqual(lanAddress('[fe80::1]:99'),{host:'fe80::1',port:99})
  for(const bad of ['','a b','1.2.3.4:0','1.2.3.4:70000','http://x','-x'])assert.throws(()=>lanAddress(bad))
})
