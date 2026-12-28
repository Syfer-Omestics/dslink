import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,readdir,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {catalogRows,folderOf,sessionChanges} from '../plugin/catalog.js'
import {leaf,storeFile,uploadRoute} from '../plugin/upload.js'
import {gateway} from '../plugin/gateway.js'
import http from 'node:http'
import {once} from 'node:events'
test('catalog respects workspace membership, archive state and activity, omitting config',()=>{
 const rows=catalogRows([{id:'p',title:'Project',path:'/srv/p',sessionIds:['child','old','gone','active']}],['gone'],
 ['child','old','gone','active','unrelated'].map((sessionId,index)=>({sessionId,updatedAt:index,projections:{values:{title:'Row\n'+index,secret:'private'}},parentSessionId:index===0?'old':undefined})))
 assert.deepEqual(rows[0].sessions.map(s=>s.title),['Row 3','Row 1'])
 assert(!JSON.stringify(rows).includes('private'))
})
test('upload rejects paths, hidden configuration and Windows device names',()=>{
 for(const name of ['../file','a/b','C:\\file','a:b','.env','NUL.txt','pic.','bad\nfile','','a'.repeat(226)])assert.throws(()=>leaf(name))
 assert.equal(leaf('作品 1.txt'),'作品 1.txt')
})
test('the folder of a workspace is found in DSH 0.3 and 0.4',async t=>{
 const dir=await import('node:fs/promises').then(async fs=>fs.realpath(await mkdtemp(join(tmpdir(),'dsh-link-folder-'))))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const older={list:()=>[{id:'p',title:'P',path:dir,sessionIds:[]}]}
 const newer={list:()=>[{id:'p',title:'P',defaultEnvironmentId:'e',sessionIds:[]}],environments:{mainDirectory:id=>id==='e'?dir:assert.fail(id)}}
 for(const [n,registry] of [older,newer].entries()){
   assert.equal(catalogRows(registry.list(),[],[],w=>folderOf(registry,w))[0].path,dir)
   const route=uploadRoute({workspaceRegistry:registry},()=>({source:()=>({})}))
   const send=workspace=>route.fetch(new Request('http://x',{method:'POST',body:'hi',duplex:'half',headers:{'x-dsh-link':'1','x-link-action':'1','x-workspace-id':workspace,'x-file-name':'up'+n+'.txt'}}))
   assert.equal((await send('p')).status,200)
   assert.equal(await readFile(join(dir,'up'+n+'.txt'),'utf8'),'hi')
   assert.equal((await send('q')).status,403)
 }
})
test('atomic publish, no overwrites, canceled, large and revoked uploads leave no parts',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'dsh-link-upload-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const root=await import('node:fs/promises').then(fs=>fs.realpath(dir))
 const signal=new AbortController().signal
 const upload=(body,ok=()=>true,s=signal)=>storeFile(root,'a.txt',body,s,ok)
 const data=[Buffer.from('first')]
 await upload(data)
 const second=await upload([Buffer.from('second')])
 assert.equal(second.name,'a (1).txt')
 assert.equal(await readFile(join(root,'a.txt'),'utf8'),'first')
 assert.equal(await readFile(join(root,second.name),'utf8'),'second')
 await assert.rejects(upload(data,()=>false))
 await assert.rejects(upload([Buffer.alloc(8*1024*1024+1)]))
 await assert.rejects(upload(data,()=>true,AbortSignal.abort()))
 assert.deepEqual((await readdir(root)).sort(),['a (1).txt','a.txt'])
 if(process.platform!=='win32'){
   await symlink(root,join(dir,'redirect'))
   await assert.rejects(storeFile(join(dir,'redirect'),'a.txt',data,signal,()=>true))
 }
})
test('iframe only allows its designated DSH origin and uses a partitioned session',async t=>{
 await assert.rejects(gateway(()=>{},'https://untrusted.test'))
 const parent='http://127.0.0.1:36411'
 const g=await gateway(()=>{},parent)
 t.after(()=>g.close())
 const u=new URL(g.link())
 async function request(method){
   const req=http.request({port:u.port,host:'127.0.0.1',path:u.pathname,method,headers:{host:u.host,origin:u.origin,'x-ticket':u.hash.slice(1)}})
   req.end()
   const [r]=await once(req,'response');r.resume();return r
 }
 assert.equal((await request('GET')).headers['content-security-policy'],'frame-ancestors '+parent)
 assert.match((await request('POST')).headers['set-cookie'][0],/HttpOnly; Path=\/; SameSite=None; Secure; Partitioned/)
})

test('a list is answered with what the other device does not have yet',()=>{
  const one={sessionId:'s1',running:false},two={sessionId:'s2',running:false},all=sessionChanges([one,two],{})
  assert.deepEqual(all.items,[one,two]);assert.deepEqual(all.gone,[])
  assert.deepEqual(sessionChanges([one,two],all.stamps),{items:[],stamps:{},gone:[]})
  const next=sessionChanges([{...one,running:true}],all.stamps)
  assert.deepEqual([next.items,next.gone],[[{...one,running:true}],['s2']]);assert.notEqual(next.stamps.s1,all.stamps.s1)
  for(const known of [undefined,null,[],'x',{s1:7,__proto__:{s2:all.stamps.s2}}])assert.equal(sessionChanges([one,two],known).items.length,2)
})

test('paging survives deletions and reordering and retains focus across refresh',async()=>{
  const {sessionPage}=await import('../plugin/catalog.js')
  const rows=Array.from({length:60},(_,i)=>({sessionId:'s'+i,updatedAt:i}))
  const registry={pinnedSessionIds:['s5'],archivedSessionIds:[],list:()=>[{id:'project',sessionIds:['s1','s2','s3']}]}
  const page=(known,opts)=>sessionPage(rows,known,opts,registry)
  const initial=page({},{size:5,focus:'s0'})
  assert.deepEqual(initial.items.map(x=>x.sessionId),['s0','s5','s59','s58','s57'])
  assert.deepEqual(page({},{size:3,focus:['s0','s7']}).items.map(x=>x.sessionId),['s7','s0','s5'])
  rows[3].updatedAt=90
  rows.pop()
  const next=page(initial.stamps,{size:2,next:true,workspace:'project'})
  assert.deepEqual(next.items.map(x=>x.sessionId),['s3','s2'])
  assert.deepEqual(next.gone,['s59'])
  const known={...initial.stamps,...next.stamps}
  delete known.s59
  rows[0].running=true
  const diff=page(known,{size:4})
  assert.deepEqual(diff.items.map(x=>x.sessionId),['s0'])
  assert.equal(page({},{size:500}).items.length,50)
})
