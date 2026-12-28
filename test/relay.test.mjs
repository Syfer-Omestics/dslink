import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import net from 'node:net'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {wire} from '../server/wire.js'
import {gateway} from '../plugin/gateway.js'
import http from 'node:http'

const skip=process.platform==='win32'&&'relay runs on Linux'
test('relay checks allowlist, direction, stream ownership and immediate revocation',{skip},async t=>{
 const temp=mkdtempSync(join(tmpdir(),'link-test-'))
 const path=join(temp,'test.sock')
 const child=spawn(process.execPath,['server/hub.mjs','serve'],{env:{...process.env,LINK_SOCKET:path}})
 t.after(()=>{child.kill();rmSync(temp,{recursive:true,force:true})})
 await once(child.stdout,'data')
 function user(id,role) {
  const sock=net.connect(path),messages=[]
  t.after(()=>sock.destroy())
  const send=wire(sock,sock,m=>messages.push(m),()=>{})
  send({op:'hello',id,role})
  async function wait(op,check=()=>true){
    for(let i=0;i<100;i++){
      const n=messages.findIndex(m=>m.op===op&&check(m))
      if(n>=0)return messages.splice(n,1)[0]
      await sleep(10)
    }
    assert.fail('timeout: '+id+' '+op)
  }
  return {send,wait}
 }
 const a=user('a','owner'),b=user('b','host'),c=user('c','owner'),id='a'.repeat(32)
 await a.wait('list',m=>m.online.length===3)
 a.send({op:'open',to:'b',id});await a.wait('close')
 b.send({op:'publish',allow:['a']})
 await a.wait('list',m=>m.hosts.includes('b'))
 c.send({op:'open',to:'b',id});await c.wait('close')
 a.send({op:'publish',allow:['b']})
 b.send({op:'open',to:'a',id});await b.wait('close')
 a.send({op:'open',to:'b',id});assert.equal((await b.wait('incoming')).from,'a')
 c.send({op:'data',id,body:'FgMBbad='})
 await sleep(20)
 a.send({op:'data',id,body:'FgMBgood'})
 assert.equal((await b.wait('data')).body,'FgMBgood')
 b.send({op:'publish',allow:[]})
 await a.wait('close');await b.wait('close')
 b.send({op:'publish',allow:['*'],key:'f'.repeat(40)})
 const id2='b'.repeat(32)
 await c.wait('list',m=>m.hosts.includes('b')&&m.clients.join()==='a'&&m.keys.b==='f'.repeat(40))
 c.send({op:'open',to:'b',id:id2});assert.equal((await b.wait('incoming')).from,'c')
 // Names are labels: they may repeat, only their owner changes them, and each device learns which one it was registered with.
 a.send({op:'publish',allow:['b'],name:' same\u001b\tname '});c.send({op:'publish',allow:[],name:'same name'})
 const told=await b.wait('list',m=>false).catch(()=>{});assert.equal(told,undefined,'a workspace host is not told who else there is')
 assert.deepEqual((await a.wait('list',m=>m.names.c==='same name')).names,{b:'b',c:'same name'})
 assert.deepEqual((await c.wait('list',m=>m.names.a==='same name')).names,{a:'same name',b:'b'})
 const again=user('a','owner')
 // Turned away, it does not get a second try as somebody else.
 again.send({op:'hello',id:'ghost',role:'owner'})
 await again.wait('busy')
 const admin=net.connect(path);admin.write('{"op":"devices"}\n')
 let text='';for await(const b of admin)text+=b
 assert.deepEqual(JSON.parse(text),{a:{name:'same name',online:true},b:{online:true},c:{name:'same name',online:true}})
 a.send({op:'ping'});a.send({op:'open',to:'b',id:'c'.repeat(32)});assert.equal((await b.wait('incoming')).from,'a')
})
test('one-use link, origin, host checks and no forwarding before login',async t=>{
 const gw=await gateway(()=>assert.fail('unauthorized dial'))
 t.after(()=>gw.close())
 const u=new URL(gw.link())
 async function request(path,headers={}){
  const req=http.request({host:'127.0.0.1',port:u.port,path,method:'POST',headers:{host:u.host,origin:u.origin,...headers}})
  req.end()
  const [r]=await once(req,'response');r.resume();return r
 }
 const ticket={'x-ticket':u.hash.slice(1)}
 assert.equal((await request('/')).statusCode,403)
 assert.equal((await request('/_link',{...ticket,origin:'https://example.org'})).statusCode,403)
 const r=await request('/_link',ticket)
 assert.equal(r.statusCode,204)
 assert.equal((await request('/_link',ticket)).statusCode,403)
 const cookie=r.headers['set-cookie'][0].split(';')[0]
 assert.equal((await request('/',{cookie,origin:'https://example.org'})).statusCode,403)
 assert.equal((await request('/',{cookie,host:'attacker.test'})).statusCode,403)
})
