import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,readdir,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {catalogRows,sessionChanges} from '../plugin/catalog.js'
import {leaf,storeFile} from '../plugin/upload.js'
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
