import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import http from 'node:http'
import {browserHost,executable,webAddress} from '../plugin/browser.js'

const visitor=()=>({session:new EventEmitter()})
const open={kind:'open',url:'https://example.test/',w:600,h:400}
test('browser accepts HTTP(S) only, and needs a live authenticated tunnel',async()=>{
  assert.equal(webAddress('https://example.test'),'https://example.test/')
  assert.equal(webAddress('http://localhost:5173/'),'http://localhost:5173/')
  for(const url of ['file:///etc/hosts','data:text/html,abc','javascript:void(0)','https://u:p@host/','about:blank','bad'])assert.throws(()=>webAddress(url))
  const host=browserHost({find:()=>undefined})
  assert.deepEqual(await host.run(null,open),{problem:'offline'})
  assert.deepEqual(await host.run(visitor(),open),{problem:'install'})
})
test('browser tabs belong to one tunnel and close on disconnect, expiry, stop or disposal',async()=>{
  let closed=0
  const a=visitor(),b=visitor(),host=browserHost({idle:50,find:()=>true,start:()=>({
    open(){},frame:()=>({width:600}),close:()=>closed++
  })})
  const {id}=await host.run(a,open)
  assert.deepEqual(await host.run(b,{kind:'frame',id}),{problem:'closed'})
  assert.deepEqual(await host.run(b,{kind:'close',id}),{problem:'closed'})
  assert.deepEqual(await host.run(a,{kind:'frame',id}),{width:600})
  assert.deepEqual(await host.run(a,{kind:'Browser.close',id}),{problem:'busy'})
  a.session.emit('close')
  assert.equal(closed,1)
  assert.deepEqual(await host.run(a,{kind:'frame',id}),{problem:'closed'})
  const next=await host.run(b,open)
  await host.run(b,{kind:'close',id:next.id})
  assert.equal(closed,2)
  await host.run(b,open)
  await wait(85)
  assert.equal(closed,3)
  await host.run(b,open)
  host.close();host.close()
  assert.equal(closed,4)
  assert.equal(b.session.listenerCount('close'),0)
})
test('a delayed browser launch cannot outlive its authorizing tunnel',async()=>{
  let finish,closed=0
  const a=visitor(),host=browserHost({find:()=>true,start:()=>({
    open:()=>new Promise(ok=>{finish=ok}),close:()=>closed++
  })})
  const launching=host.run(a,open)
  a.session.emit('close')
  finish()
  assert.deepEqual(await launching,{problem:'offline'})
  assert.equal(closed,1)
})
test('an isolated Chromium tab renders, accepts input and keeps cookies across pages',
  {skip:!process.env.DSLINK_TEST_BROWSER||!executable(),timeout:30000},async t=>{
    const host=browserHost(),a=visitor(),seen=[]
    const server=http.createServer((q,r)=>{
      seen.push([q.url,q.headers.cookie])
      r.writeHead(200,{'content-type':'text/html','set-cookie':'fixture=B; HttpOnly; Path=/','x-frame-options':'DENY'})
      r.end('<form action="/sent"><input name="msg" style="height:80px;width:200px"></form>')
    })
    server.listen(0,'127.0.0.1');await once(server,'listening')
    t.after(()=>{host.close();server.close();server.closeAllConnections()})
    const url='http://127.0.0.1:'+server.address().port
    const {id,problem}=await host.run(a,{...open,url})
    assert(id,problem)
    const frame=events=>host.run(a,{...open,kind:'frame',id,events})
    const first=await frame([])
    assert(first.data?.startsWith('/9j/'))
    await frame([{kind:'click',x:40,y:30},{kind:'text',text:'ok'},{kind:'key',key:'Enter'}])
    for(let n=0;n<30&&!seen.some(([path])=>path.startsWith('/sent'));n++)await wait(100)
    assert(seen.some(([path,cookie])=>path==='/sent?msg=ok'&&cookie==='fixture=B'))
    a.session.emit('close')
    assert.deepEqual(await frame([]),{problem:'closed'})
  })
test('an unusable executable fails without retaining a tab',async()=>{
  const host=browserHost({find:()=>'/nonexistent/dslink-test-browser'})
  const a=visitor()
  assert.deepEqual(await host.run(a,open),{problem:'launch'})
  assert.equal(a.session.listenerCount('close'),0)
  host.close()
})
