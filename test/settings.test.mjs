import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {configure,endpoint,publicInfo,sshArgs,update} from '../plugin/pair.js'
import {uploadRoute} from '../plugin/upload.js'
const temp=async t=>{
 const dir=await realpath(await mkdtemp(join(tmpdir(),'dslink-settings-')))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 return dir
}
const hostKey='AAAAC3NzaC1lZDI1NTE5AAAAI'+'B'.repeat(43)
test('connection address accepts host, port and an optional host key only',()=>{
 assert.deepEqual(endpoint(' Hub.Example.com '),{host:'hub.example.com',port:22,address:'hub.example.com:22',hostKey:undefined})
 assert.deepEqual(endpoint('ssh://[::1]:2233'),{host:'::1',port:2233,address:'[::1]:2233',hostKey:undefined})
 assert.deepEqual(endpoint('203.0.113.5:2202#'+hostKey),{host:'203.0.113.5',port:2202,address:'203.0.113.5:2202',hostKey})
 for(const bad of [undefined,'','-oProxyCommand=x','a b','a:0','a:65536','user@host','[zz]:1','host;id','<服务器公网IP>:22#'+hostKey,'h:22#short','h:22#'+hostKey+'\nx'])assert.throws(()=>endpoint(bad),bad)
})
test('first save creates one private key, later saves keep it and never touch external SSH setups',async t=>{
 const dir=await temp(t),path=join(dir,'link','config.json'),known=()=>readFile(join(dir,'link','hub-hosts'),'utf8')
 assert.deepEqual(publicInfo(path),{address:'',pinned:false,pub:'',managed:false})
 const first=await configure(path,'hub.example.com:2200')
 const {pub}=publicInfo(path,first)
 assert.match(pub,/^ssh-ed25519 \S{68} dslink-[0-9a-f]{12}$/)
 assert.equal(first.share,false)
 assert.deepEqual(first.allow,[])
 if(process.platform!=='win32')for(const f of ['key','config.json'])assert.equal((await stat(join(dir,'link',f))).mode&0o777,0o600)
 assert(sshArgs(path,first).includes('StrictHostKeyChecking=accept-new'))
 const pins={phone:'a'.repeat(40)}
 const pinned=await configure(path,'hub.example.com:2200#'+hostKey,{...first,allow:['phone'],pins})
 assert.equal(publicInfo(path,pinned).pub,pub)
 assert.deepEqual([pinned.allow,pinned.pins],[['phone'],pins])
 const moved=await configure(path,'new-name.example.com:2200#'+hostKey,pinned)
 assert.deepEqual([moved.allow,moved.pins],[['phone'],pins],'the same server under another address')
 await configure(path,'hub.example.com:2200',pinned)
 assert.equal(await known(),'[hub.example.com]:2200 ssh-ed25519 '+hostKey+'\n')
 assert(sshArgs(path,pinned).includes('StrictHostKeyChecking=yes'))
 assert.equal((await configure(path,'hub.example.com:2200',pinned)).hostKey,hostKey,'the shown address keeps the pin')
 const other=await configure(path,'other.example.com',pinned)
 assert.deepEqual([other.hostKey,other.allow,other.pins],[undefined,[],undefined],'names on another server may be other devices')
 await configure(path,'other.example.com#'+hostKey,pinned)
 assert.equal(await known(),'other.example.com ssh-ed25519 '+hostKey+'\n')
 await assert.rejects(configure(path,'other:22',undefined),/未覆盖/)
 await rm(join(dir,'link','key.pub'))
 await assert.rejects(configure(path,'other:22',{alias:'workspace-hub'}),/保留原设置/)
})
test('changing one setting preserves every other one, also when two change at once',async t=>{
 const path=join(await temp(t),'config.json')
 await writeFile(path,'{"alias":"workspace-hub","sshConfig":"/x","allow":["a"],"share":true}')
 await Promise.all([update(path,{allow:['b','c']}),update(path,{pins:{b:'1'}})])
 assert.deepEqual(JSON.parse(await readFile(path)),{alias:'workspace-hub',sshConfig:'/x',allow:['b','c'],share:true,pins:{b:'1'}})
})
test('uploads follow the connection that is live now, not the one present at startup',async t=>{
 const root=await temp(t)
 let link
 const route=uploadRoute({workspaceRegistry:{list:()=>[{id:'w',path:root}]}},()=>link)
 const send=()=>route.fetch(new Request('http://x/',{method:'POST',body:'hi',headers:{'x-dsh-link':'s','x-workspace-id':'w','x-link-action':'1','x-file-name':'a.txt'}}))
 assert.equal((await send()).status,403)
 link={source:id=>id==='s'&&'peer'}
 assert.equal((await send()).status,200)
 assert.equal(await readFile(join(root,'a.txt'),'utf8'),'hi')
 link={source:()=>undefined}
 assert.equal((await send()).status,403)
})
