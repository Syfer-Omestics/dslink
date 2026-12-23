import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const skip=process.platform==='win32'&&'server command runs on Linux'

function hub(t){
 const dir=mkdtempSync(join(tmpdir(),'dslink-hub-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const keys=join(dir,'authorized_keys')
 writeFileSync(keys,'# keep me\nssh-ed25519 unrelated admin\n',{mode:0o644})
 const run=(...args)=>spawnSync(process.execPath,['server/dslink.mjs',...args],{encoding:'utf8',env:{...process.env,DSLINK_KEYS:keys}})
 let n=0
 const key=comment=>{
  const path=join(dir,'k'+n++)
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-C',comment,'-f',path])
  return readFileSync(path+'.pub','utf8')
 }
 return {keys,run,key,text:()=>readFileSync(keys,'utf8')}
}
const line=(id,role,pub)=>'restrict,command="/opt/dsh-link/bin/node /opt/dsh-link/hub/hub.mjs bridge '+id+' '+role+'" '+pub.trim()+'\n'
test('register adds one restricted key and is repeatable',{skip},t=>{
 const h=hub(t),pub=h.key('dslink-abc')
 const r=h.run('register',pub)
 assert.equal(r.status,0,r.stderr)
 assert.match(r.stdout,/登记成功：dslink-abc/)
 assert.equal(h.text(),'# keep me\nssh-ed25519 unrelated admin\n'+line('dslink-abc','owner',pub))
 assert.equal(statSync(h.keys).mode&0o777,0o644)
 const before=h.text()
 assert.equal(h.run('register',...pub.trim().split(' '),'other-name').status,0)
 assert.equal(h.text(),before)
 assert.equal(h.run('list').stdout,'dslink-abc\t客户端\t离线\n')
})
test('register accepts a chosen name and refuses taken names or anything but one plain key',{skip},t=>{
 const h=hub(t),a=h.key('same'),b=h.key('same')
 assert.equal(h.run('register',a).status,0)
 assert.match(h.run('register',b).stderr,/已被另一把密钥使用/)
 assert.equal(h.run('register',b,'windows').status,0)
 const before=h.text()
 for(const bad of ['nope','ssh-rsa '+b.split(' ')[1]+' x','ssh-ed25519 '+'A'.repeat(68)+' x',
  'command="sh" '+h.key('x'),h.key('has space here'),h.key('a"b'),h.key('$(id)')])
  assert.equal(h.run('register',bad).status,1,bad)
 assert.equal(h.text(),before)
})
test('workspace hosts are registered as hosts and a key never changes its role',{skip},t=>{
 const h=hub(t),pub=h.key('build-01')
 assert.equal(h.run('register','--host',pub).status,0)
 assert(h.text().endsWith(line('build-01','host',pub)))
 assert.equal(h.run('register','--host',pub).status,0)
 assert.match(h.run('register',pub).stderr,/已登记为工作区主机/)
})
test('remove revokes only the named device',{skip},t=>{
 const h=hub(t)
 h.run('register',h.key('one'));h.run('register',h.key('one-b'))
 assert.equal(h.run('remove','one').status,0)
 assert(!h.text().includes('bridge one owner')&&h.text().includes('bridge one-b owner')&&h.text().startsWith('# keep me\n'))
 assert.equal(h.run('remove','one').status,1)
})
