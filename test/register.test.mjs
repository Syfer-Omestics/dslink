import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile,execFileSync,spawnSync} from 'node:child_process'
import {createServer} from 'node:net'
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const skip=process.platform==='win32'&&'server command runs on Linux'

function hub(t){
 const dir=mkdtempSync(join(tmpdir(),'dslink-hub-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const keys=join(dir,'authorized_keys')
 writeFileSync(keys,'# keep me\nssh-ed25519 unrelated admin\n',{mode:0o644})
 const run=(...args)=>spawnSync(process.execPath,['server/dslink.mjs',...args],{encoding:'utf8',env:{...process.env,DSLINK_KEYS:keys,LINK_SOCKET:join(dir,'none')}})
 let n=0
 const key=comment=>{
  const path=join(dir,'k'+n++)
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-C',comment,'-f',path])
  return readFileSync(path+'.pub','utf8')
 }
 return {dir,keys,run,key,text:()=>readFileSync(keys,'utf8')}
}
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const line=(id,role,pub,label)=>'restrict,command="/opt/dsh-link/bin/node /opt/dsh-link/hub/hub.mjs bridge '+id+' '+role+(label?' '+Buffer.from(label).toString('base64url'):'')+'" '+pub.trim().split(' ').slice(0,2).join(' ')+' '+(label||id)+'\n'
// The devices as the administrator sees them.
const list=h=>h.run('list').stdout.split('\n').filter(Boolean).map(l=>{const [name,id,role,state]=l.split('\t');return {name,id,role,state}})
test('register adds one restricted key under an id of its own and is repeatable',{skip},t=>{
 const h=hub(t),pub=h.key('dslink-abc')
 const r=h.run('register',pub)
 assert.equal(r.status,0,r.stderr)
 const id=new RegExp('登记成功：dslink-abc（ID ('+uuid+')）').exec(r.stdout)?.[1]
 assert(id,r.stdout)
 assert.equal(h.text(),'# keep me\nssh-ed25519 unrelated admin\n'+line(id,'owner',pub,'dslink-abc'))
 assert.equal(statSync(h.keys).mode&0o777,0o644)
 const before=h.text()
 assert.equal(h.run('register',...pub.trim().split(' '),'other-name').status,0)
 assert.equal(h.text(),before)
 assert.deepEqual(list(h),[{name:'dslink-abc',id,role:'客户端',state:'离线'}])
})
test('devices may have the same name, and are told apart by id wherever it matters',{skip},t=>{
 const h=hub(t),keys=[h.key('same'),h.key('same'),h.key('x')]
 assert.equal(h.run('register',keys[0]).status,0)
 assert.match(h.run('register',keys[1]).stdout,/登记成功：same.*\n已有 1 台设备使用这个名称/)
 assert.equal(h.run('register',keys[2],'工作室','Mac').status,0)
 const [a,b,c]=list(h)
 assert.deepEqual([a.name,b.name,c.name],['same','same','工作室 Mac'])
 assert.equal(new Set([a.id,b.id,c.id]).size,3)
 const before=h.text(),both=h.run('remove','same')
 assert.equal(both.status,1);assert(both.stderr.includes(a.id)&&both.stderr.includes(b.id))
 assert.equal(h.text(),before,'nobody is removed on a guess')
 assert.equal(h.run('remove',b.id).status,0)
 assert.deepEqual(list(h).map(d=>d.id),[a.id,c.id])
 assert.equal(h.run('remove','工作室','Mac').status,0)
 // The installer checks with a key of its own and takes back exactly that one.
 assert.equal(h.run('register','--host',keys[1],'same').status,0)
 assert.equal(h.run('remove',keys[1].trim()).status,0)
 assert.deepEqual(list(h).map(d=>d.id),[a.id])
 assert.equal(h.run('remove',a.id.slice(0,8)).status,0);assert.equal(h.run('remove','').status,1)
 // A key that comes back is a new device: nothing that was granted to the old one applies.
 assert.equal(h.run('register',keys[0]).status,0);assert.notEqual(list(h)[0].id,a.id)
})
test('devices from before ids keep the one they are known by',{skip},t=>{
 const h=hub(t),old=h.key('laptop')
 writeFileSync(h.keys,h.text()+line('laptop','owner',old))
 const before=h.text()
 assert.match(h.run('register',old,'new-name').stdout,/设备已登记：laptop\n/);assert.equal(h.text(),before)
 assert.equal(h.run('register',h.key('laptop')).status,0)
 const [a,b]=list(h)
 assert.deepEqual([a.id,a.name,b.name],['laptop','laptop','laptop'])
 assert.equal(h.run('remove','laptop').status,1)
 assert.equal(h.run('remove','--id','laptop').status,0)
 assert.deepEqual(list(h).map(d=>d.id),[b.id])
})
test('the name a device goes by now is shown, and cannot pass for the id of another',{skip},async t=>{
 const h=hub(t),names={}
 for(const n of ['one','two'])h.run('register',h.key(n))
 const [one,two]=list(h),socket=join(h.dir,'relay.sock')
 const relay=createServer(s=>s.once('data',()=>s.end(JSON.stringify({[one.id]:{name:names.one,online:true},[two.id]:{name:names.two,online:false}}))))
 await new Promise(ok=>relay.listen(socket,ok))
 t.after(()=>relay.close())
 const run=(...args)=>new Promise(ok=>execFile(process.execPath,['server/dslink.mjs',...args],{env:{...process.env,DSLINK_KEYS:h.keys,LINK_SOCKET:socket}},(e,stdout,stderr)=>ok({status:e?1:0,stdout,stderr})))
 names.one='书房\u001b[2J\tMac'
 assert.equal((await run('list')).stdout,['书房 [2J Mac',one.id,'客户端','在线'].join('\t')+'\n'+['two',two.id,'客户端','离线'].join('\t')+'\n')
 names.one=two.id
 assert.equal((await run('remove',two.id)).status,0)
 assert(h.text().includes(one.id)&&!h.text().includes(two.id))
 names.one='now'
 assert.match((await run('remove','one')).stdout,/已移除并断开：now/)
})
test('register refuses anything but one plain key, and no name can leave its place',{skip},t=>{
 const h=hub(t),b=h.key('same'),before=h.text()
 for(const bad of [['nope'],['ssh-rsa '+b.split(' ')[1]+' x'],['ssh-ed25519 '+'A'.repeat(68)+' x'],['command="sh" '+h.key('x')],[b,'x'.repeat(41)],[b,'a\u001b[2Jb'],[b,'a\nb']])
  assert.equal(h.run('register',...bad).status,1,bad.join())
 assert.equal(h.text(),before)
 for(const odd of ['a"b','$(id)','";sh -c x;"','`id`',"it's",'-rf'])assert.equal(h.run('register',h.key('k'),odd).status,0,odd)
 const added=h.text().slice(before.length).trim().split('\n')
 assert.equal(added.length,6)
 for(const l of added)assert.match(l,new RegExp('^restrict,command="/opt/dsh-link/bin/node /opt/dsh-link/hub/hub\\.mjs bridge '+uuid+' owner [A-Za-z0-9_-]+" ssh-ed25519 [A-Za-z0-9+/]{68} '))
 assert.deepEqual(list(h).map(d=>d.name),['a"b','$(id)','";sh -c x;"','`id`',"it's",'-rf'])
})
test('workspace hosts are registered as hosts and a key never changes its role',{skip},t=>{
 const h=hub(t),pub=h.key('build-01')
 assert.equal(h.run('register','--host',pub).status,0)
 assert(h.text().endsWith(line(list(h)[0].id,'host',pub,'build-01')))
 assert.equal(h.run('register','--host',pub).status,0)
 assert.match(h.run('register',pub).stderr,/已登记为工作区主机/)
})
test('remove revokes only the named device',{skip},t=>{
 const h=hub(t)
 h.run('register',h.key('one'));h.run('register',h.key('one-b'))
 assert.equal(h.run('remove','one').status,0)
 assert.deepEqual(list(h).map(d=>d.name),['one-b']);assert(h.text().startsWith('# keep me\n'))
 assert.equal(h.run('remove','one').status,1)
})
