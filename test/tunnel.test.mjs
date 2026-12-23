import {describe,test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {X509Certificate} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRelay} from '../server/relay.js'
import {uplink} from '../plugin/uplink.js'
import {loadIdentity,safetyCode} from '../plugin/identity.js'
import {acceptTunnel} from '../plugin/tunnel.js'
import {device,until} from './devices.mjs'

// An internet server as the devices see it, with every message it handles on record.
function hub(tamper=(m,to)=>m){
  const relay=createRelay(),log=[]
  return {log,relay,
    attach(d,name,{role='owner',...settings}={}){
      let peer,up,alive=true
      const start=hooks=>{
        up=uplink(m=>queueMicrotask(()=>{if(alive){log.push(m);peer.receive(m)}}),hooks)
        peer=relay.join(name,role,m=>queueMicrotask(()=>{const x=alive&&tamper(m,name);if(x)up.receive(x)}),()=>{})
        return {state:()=>up.state(),error:()=>'',publish:()=>up.publish(),open:to=>up.open(to),close(){alive=false;up.close();peer.leave()}}
      }
      d.link.useCloud(start,{allow:[],...settings})
    }}
}
const secretIn=log=>log.some(m=>JSON.stringify(m).includes('SECRET')||m.body&&/SECRET|HTTP\/1|dsh-link/.test(Buffer.from(m.body,'base64').toString('latin1')))
const pair=async(t,settings)=>Promise.all(['a','b'].map(n=>device(t,n,{lan:false})))

describe('internet server',{concurrency:true},()=>{
test('the server relays requests, replies and sockets without being able to read any of them',async t=>{
  const [a,b]=await pair(t),h=hub()
  t.after(()=>h.relay.close())
  h.attach(a,'laptop');h.attach(b,'desk',{allow:['laptop'],share:true})
  await until('desk',()=>a.hosts()==='desk')
  const {id}=a.link.status().hosts[0]
  assert.equal(id,b.me.id)
  assert.equal(await a.title(id),'b SECRET-TITLE')
  const web=await a.browser(id)
  assert.equal(String((await web('/x',{method:'POST',body:'SECRET prompt'})).body),'b:SECRET prompt')
  assert.equal((await web('/big')).body.length,9e6)
  const {socket}=await web('/ws',{headers:{connection:'Upgrade',upgrade:'websocket'}})
  socket.write('SECRET ws')
  assert.equal(String(await new Promise(r=>socket.once('data',r))),'b echo SECRET ws')
  assert(h.log.filter(m=>m.op==='data').length>250)
  assert.equal(secretIn(h.log),false)
  assert.equal(h.log.filter(m=>m.op==='open').length,1,'one tunnel serves every request')
  // Turning sharing off cuts live connections on this device, whatever the server does.
  const cut=new Promise(r=>socket.on('error',()=>{}).once('close',r))
  b.link.share(false)
  await cut
  await until('access ended',()=>a.hosts()==='')
  assert(b.left.includes(a.me.id))
})

test('a server that swaps in its own device is refused once the real one is known',async t=>{
  const [a,b]=await pair(t),h=hub()
  t.after(()=>h.relay.close())
  h.attach(a,'laptop');h.attach(b,'desk',{allow:['laptop'],share:true})
  await until('desk',()=>a.hosts()==='desk')
  await a.title(b.me.id)
  assert.deepEqual(a.pinned,[{desk:b.me.id}]);assert.deepEqual(b.pinned,[{laptop:a.me.id}])
  // The same names now lead to other devices.
  const [m1,m2]=await Promise.all(['m1','m2'].map(n=>device(t,n,{lan:false}))),evil=hub()
  t.after(()=>evil.relay.close())
  evil.attach(a,'laptop',{pins:a.pinned[0]});evil.attach(m1,'desk',{allow:['*'],share:true})
  await until('fake desk',()=>a.link.status().hosts.length)
  await assert.rejects(a.title(b.me.id),/身份已变化/)
  assert.equal(m1.seen.length,0,'nothing was sent to it')
  const [shown]=a.link.status().hosts
  assert.equal(shown.changed,safetyCode(m1.me.id));assert.match(shown.problem,/身份已变化/)
  a.link.trust('desk','WRONG');await assert.rejects(a.title('desk'),/身份已变化/)
  // After the person compared codes, for example for a reinstalled computer.
  a.link.trust('desk',shown.changed)
  assert.equal(await a.title('desk'),'m1 SECRET-TITLE')
  const evil2=hub();t.after(()=>evil2.relay.close())
  evil2.attach(b,'desk',{allow:['laptop'],share:true,pins:b.pinned[0]});evil2.attach(m2,'laptop')
  await until('desk',()=>m2.hosts()==='desk')
  await assert.rejects(m2.title(b.me.id),/没有允许/)
  assert.equal(b.seen.length,1,'only the earlier, genuine request')
  assert.equal(b.link.status().changed.laptop,safetyCode(m2.me.id))
})

test('a false identity hint cannot redirect traffic meant for a trusted device',async t=>{
  const [a,b]=await pair(t),evil=await device(t,'evil',{lan:false})
  const h=hub(m=>m.op==='list'&&m.keys.x?{...m,keys:{...m.keys,x:b.me.id}}:m)
  t.after(()=>h.relay.close())
  h.attach(a,'laptop');h.attach(evil,'x',{allow:['*'],share:true})
  await until('x',()=>a.link.status().hosts.length)
  assert.equal(a.link.status().hosts[0].id,b.me.id,'listed as b')
  await assert.rejects(a.title(b.me.id),/身份/)
  assert.equal(evil.seen.length,0);assert.deepEqual(a.pinned,[])
  await assert.rejects(a.title('0'.repeat(40)),/离线/)
})

test('works through servers that predate identity hints',async t=>{
  const [a,b]=await pair(t),h=hub(m=>{if(m.op==='list'){const {keys,...old}=m;return old}return m})
  t.after(()=>h.relay.close())
  h.attach(a,'laptop');h.attach(b,'desk',{allow:['laptop'],share:true})
  await until('desk',()=>a.hosts()==='desk')
  const web=await a.browser('desk')
  assert.equal(String((await web('/x',{method:'POST',body:'1'})).body),'b:1')
  assert.equal(a.link.status().hosts[0].id,b.me.id)
})

test('the relay refuses channels that are not encrypted, and old versions get a clear answer',async t=>{
  const relay=createRelay(),got={a:[],b:[]}
  t.after(()=>relay.close())
  const [a,b]=['a','b'].map(n=>relay.join(n,'owner',m=>got[n].push(m),()=>{}))
  b.receive({op:'publish',allow:['a']})
  const id='1'.repeat(32)
  a.receive({op:'open',to:'b',id})
  a.receive({op:'data',id,body:Buffer.from('GET / HTTP/1.1').toString('base64')})
  assert(!got.b.some(m=>m.op==='data'))
  assert(got.a.some(m=>m.op==='close'&&m.id===id)&&got.b.some(m=>m.op==='close'&&m.id===id))
  // A host from before end-to-end encryption hands the bytes to its web server.
  const me=await device(t,'new',{lan:false}),h=hub()
  t.after(()=>h.relay.close())
  h.attach(me,'new')
  let old
  const peer=h.relay.join('old','owner',m=>{if(m.op==='data')peer.receive({op:'data',id:m.id,body:Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n').toString('base64')})},()=>{})
  peer.receive({op:'publish',allow:['*']})
  await until('old',()=>me.hosts()==='old')
  await assert.rejects(me.title('old'),/不支持端到端加密/)
  assert.match(me.link.status().hosts[0].problem,/升级/)
})

test('one device reached both ways is one entry, preferring the local network',async t=>{
  const {freePort}=await import('./devices.mjs'),port=freePort()
  const [a,b]=await Promise.all(['a','b'].map(n=>device(t,n,{port}))),h=hub()
  t.after(()=>h.relay.close())
  h.attach(a,'laptop');h.attach(b,'desk',{allow:['laptop'],share:true})
  await until('desk',()=>a.hosts()==='desk')
  const web=await a.browser(b.me.id)
  await web('/1',{method:'POST',body:'1'})
  b.lan.serve(true);a.lan.find()
  await until('nearby',()=>a.lan.status().nearby.length&&b.lan.status().pairing)
  await a.lan.join(b.me.id,b.lan.status().pairing.code)
  await until('local route',()=>a.link.status().hosts[0]?.via==='lan')
  assert.equal(a.link.status().hosts.length,1)
  const before=h.log.length
  await web('/2',{method:'POST',body:'2'})
  assert.equal(h.log.length,before,'the internet server is no longer involved')
  b.lan.serve(false)
  await until('back to the internet',()=>a.link.status().hosts[0]?.via==='cloud')
  assert.equal(String((await web('/3',{method:'POST',body:'3'})).body),'b:3')
})
})

test('the device key is private, permanent and in a certificate others can parse',t=>{
  const dir=mkdtempSync(join(tmpdir(),'dslink-id-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const one=loadIdentity(dir),two=loadIdentity(dir)
  assert.equal(one.id,two.id);assert.match(one.id,/^[0-9a-f]{40}$/)
  assert.match(safetyCode(one.id),/^([A-HJ-NP-Z2-9]{4}-){4}[A-HJ-NP-Z2-9]{4}$/)
  if(process.platform!=='win32')assert.equal(statSync(join(dir,'identity.pem')).mode&0o777,0o600)
  const cert=new X509Certificate(one.cert)
  assert(cert.verify(cert.publicKey));assert.equal(cert.subject,'CN=dslink')
  assert(!one.cert.includes('PRIVATE'))
})
