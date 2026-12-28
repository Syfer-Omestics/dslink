import test,{describe} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {existsSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fingerprint,hostKey,hostStore,identities,inspectHost,showTarget,sshArguments,sshTarget,trustHostKey} from '../plugin/ssh-config.js'
import {LAUNCHER,PROBE,ask,bridge,probe,reason,request} from '../plugin/ssh-remote.js'
import {createPackages,findGh,validList,verifyOrigin} from '../plugin/ssh-package.js'
import {createSsh,newer} from '../plugin/ssh-host.js'
import {loadIdentity} from '../plugin/identity.js'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
const temp=t=>{const d=realpathSync(mkdtempSync(join(tmpdir(),'dslink ssh ')));t.after(()=>rmSync(d,{recursive:true,force:true}));return d}
const code=c=>e=>{assert.equal(e.code,c,e.message);assert.equal(e.ssh,true);return true}
const KEY='AAAAC3NzaC1lZDI1NTE5AAAAI'+'B'.repeat(43),OTHER='AAAAC3NzaC1lZDI1NTE5AAAAI'+'C'.repeat(43)
const none=async()=>({ok:false,stdout:'',stderr:''})
// Stands in for ssh: answers what the test says, and keeps what it was given.
function fake(answer){
  const calls=[]
  const run=(file,args)=>{
    const child=new EventEmitter()
    Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){if(!child.dead){child.dead=true;child.stdout.end();setImmediate(()=>child.emit('close',null))}}})
    let input=''
    child.stdin.on('data',b=>{input+=b;call.input=input})
    const call={file,args,child}
    calls.push(call)
    const end=(code,err='')=>{if(child.dead)return;child.dead=true;child.stderr.end(err);child.stdout.end();setTimeout(()=>child.emit('close',code),5)}
    setImmediate(()=>answer({child,call,say:s=>child.stdout.write(s),end}))
    return child
  }
  return {run,calls}
}

describe('ssh hosts',()=>{
test('a target is a host, a user and a port, never a command',()=>{
  assert.deepEqual(sshTarget({host:' GPU.Example.org ',user:'dev',port:'2222'}),{host:'gpu.example.org',port:2222,user:'dev'})
  assert.equal(showTarget(sshTarget({host:'[::1]',user:'dev'})),'dev@[::1]:22')
  assert.equal(sshTarget({host:'10.0.0.5',user:'a.b-c_1',port:''}).port,22)
  for(const bad of [{host:'-oProxyCommand=id',user:'dev'},{host:'h',user:'-l'},{host:'h',user:'a b'},{host:'h;id',user:'dev'},{host:'$(id)',user:'dev'},{host:'h\nx',user:'dev'},
    {host:'ssh dev@h',user:'dev'},{host:'ssh://dev:pw@h',user:'dev'},{host:'dev@h',user:'dev'},{host:'h',user:'dev:pw'},{host:'h%d',user:'dev'},{host:'h',user:'dev',port:0},{host:'h',user:'dev',port:65536},{host:'h',user:'dev',port:'2 2'},{host:'',user:'dev'},{host:'h',user:''},{}])
    assert.throws(()=>sshTarget(bad),code('TARGET'),JSON.stringify(bad))
})
test('settings are written whole, one after the other, and a file that cannot be read is kept',async t=>{
  const dir=join(temp(t),'link'),s=hostStore(dir)
  const [a,b]=await Promise.all([s.add(sshTarget({host:'a',user:'dev'}),'one'),s.add(sshTarget({host:'b',user:'dev'}),' ')])
  await Promise.all([s.edit(a,{autoConnect:true}),s.edit(b,{identityRef:'file:id_x'}),s.edit(a,{instanceId:'0'.repeat(16),deviceId:'a'.repeat(40),mode:'managed'})])
  const saved=JSON.parse(readFileSync(s.file,'utf8'))
  assert.deepEqual(saved.hosts,[{id:a,label:'one',target:{host:'a',port:22,user:'dev'},knownHostRef:a,autoConnect:true,instanceId:'0'.repeat(16),deviceId:'a'.repeat(40),mode:'managed'},
    {id:b,label:'b',target:{host:'b',port:22,user:'dev'},knownHostRef:b,autoConnect:false,identityRef:'file:id_x'}])
  if(process.platform!=='win32')assert.equal(statSync(s.file).mode&0o777,0o600)
  assert.deepEqual(hostStore(dir).read().hosts,saved.hosts)
  await assert.rejects(s.edit(a,{identityRef:'file:../../etc/passwd'}),code('CONFIG'))
  await assert.rejects(s.edit(a,{instanceId:'../x'}),code('CONFIG'))
  for(const text of ['{','{"schema":2,"hosts":[]}','{"schema":1,"hosts":[{"id":"host-00000000","label":"x","target":{"host":"-o","port":22,"user":"u"}}]}']){
    writeFileSync(s.file,text)
    const broken=hostStore(dir)
    assert.match(broken.broken(),/原文件已保留/)
    await assert.rejects(broken.add(sshTarget({host:'c',user:'dev'})),code('CONFIG'))
    assert.equal(readFileSync(s.file,'utf8'),text)
  }
})
test('ssh gets every option from here, no settings file, and only the chosen login',async t=>{
  const home=temp(t),dir=join(home,'my link'),id='host-0000000a'
  mkdirSync(join(home,'.ssh'),{recursive:true})
  writeFileSync(join(home,'.ssh','id_a'),'secret');writeFileSync(join(home,'.ssh','id_a.pub'),'ssh-ed25519 '+KEY+' a\n')
  writeFileSync(join(home,'.ssh','id_locked'),'secret');writeFileSync(join(home,'.ssh','id_locked.pub'),'ssh-ed25519 '+OTHER+' b\n')
  const agentKey='AAAAC3NzaC1lZDI1NTE5AAAAI'+'D'.repeat(43)
  const run=async(file,args)=>file==='ssh-add'?{ok:true,stdout:'ssh-ed25519 '+agentKey+' work laptop\n',stderr:''}:{ok:args.at(-1).endsWith('id_a'),stdout:'',stderr:''}
  const list=await identities({home,run})
  assert.deepEqual(list.map(x=>[x.ref,x.name,x.ready]),[['file:id_a','id_a',true],['agent:'+fingerprint(agentKey),'work laptop',true],['file:id_locked','id_locked',false]])
  const host={id,target:sshTarget({host:'gpu.example.org',user:'dev',port:2222}),identityRef:'file:id_a',knownHostRef:id}
  await assert.rejects(sshArguments(dir,host,{run,home}),code('HOST_KEY_CHANGED'),'never without a checked host key')
  await trustHostKey(dir,id,{type:'ssh-ed25519',key:KEY})
  const args=await sshArguments(dir,host,{run,home}),options=args.join('\n')
  assert.deepEqual(args.slice(0,3),['-F','none','-T'])
  assert.deepEqual(args.slice(-6),['-p','2222','-l','dev','--','gpu.example.org'])
  for(const must of ['BatchMode=yes','StrictHostKeyChecking=yes','ForwardAgent=no','ForwardX11=no','ClearAllForwardings=yes','PermitLocalCommand=no','RequestTTY=no','EscapeChar=none','PasswordAuthentication=no','IdentitiesOnly=yes','IdentityAgent=none','UpdateHostKeys=no','HostKeyAlias=dslink-'+id,'HostKeyAlgorithms=ssh-ed25519'])assert(options.includes('-o\n'+must),must)
  assert(options.includes('UserKnownHostsFile="'+join(dir,'ssh',id+'.known').replaceAll('\\','/')+'"'),'a folder with a space')
  assert(!options.includes(join('.ssh','known_hosts')))
  const viaAgent=(await sshArguments(dir,{...host,identityRef:'agent:'+fingerprint(agentKey)},{run,home})).join('\n')
  assert(!viaAgent.includes('IdentityAgent'));assert.match(viaAgent,/IdentityFile=".*login-[0-9a-f]{16}\.pub"/)
  for(const ref of ['file:id_locked','file:gone','agent:'+fingerprint(OTHER),undefined])await assert.rejects(sshArguments(dir,{...host,identityRef:ref},{run,home}),code('LOGIN_DENIED'))
  await assert.rejects(sshArguments(dir,{...host,identityRef:'agent:'+fingerprint(agentKey)},{run:none,home}),code('LOGIN_DENIED'),'the agent has gone')
  assert(!JSON.stringify(list.filter(x=>x.source==='agent')).includes('secret'))
})
test('a host key counts when somebody checked it, here or with ssh, and a different one stops everything',async t=>{
  const home=temp(t),dir=join(home,'link'),target=sshTarget({host:'h.example',user:'dev',port:2222}),known=join(home,'.ssh','known_hosts')
  mkdirSync(join(home,'.ssh'))
  let offered=[['ssh-ed25519',KEY]],found=''
  const run=async file=>file==='ssh-keyscan'?{ok:true,stdout:offered.map(([t,k])=>'[h.example]:2222 '+t+' '+k+'\n').join('')+'# x\n',stderr:''}:{ok:true,stdout:found,stderr:''}
  const look=id=>inspectHost(target,{dir,id,home,run})
  assert.deepEqual(await look(),{state:'unknown',found:{type:'ssh-ed25519',key:KEY,fingerprint:fingerprint(KEY)}})
  writeFileSync(known,'x')
  const personal=[['[h.example]:2222 ssh-ed25519 '+KEY,'trusted'],['|1|abc=|def= ssh-ed25519 '+KEY,'trusted'],['*.example ssh-ed25519 '+KEY,'unknown'],['@cert-authority [h.example]:2222 ssh-ed25519 '+KEY,'unknown'],
    ['[h.example]:2222 ssh-ed25519 '+OTHER,'changed'],['@revoked [h.example]:2222 ssh-ed25519 '+KEY,'changed'],['[h.example]:2222 ssh-ed25519 '+OTHER+'\n[h.example]:2222 ssh-ed25519 '+KEY,'trusted']]
  for(const [line,state] of personal){found='# Host found: line 1\n'+line+'\n';const r=await look();assert.equal(r.state,state,line);if(state==='trusted')assert.equal(r.source,'user')}
  found=''
  await trustHostKey(dir,'host-00000001',{type:'ssh-ed25519',key:KEY})
  assert.equal((await look('host-00000001')).state,'trusted')
  offered=[['ssh-ed25519',OTHER],['ssh-rsa',KEY]]
  const changed=await look('host-00000001')
  assert.deepEqual([changed.state,changed.previous,changed.found.fingerprint],['changed',fingerprint(KEY),fingerprint(OTHER)])
  assert.equal(hostKey(dir,'host-00000001').key,KEY,'looking never replaces the record')
  offered=[['ssh-rsa',KEY]]
  assert.equal((await look('host-00000001')).state,'changed','a host that hides the checked key')
  offered=[]
  await assert.rejects(look(),code('SSH_OFFLINE'))
  await assert.rejects(inspectHost(target,{dir,home,run:async()=>({ok:false,missing:true,stdout:'',stderr:''})}),code('SSH_UNAVAILABLE'))
})
test('the fingerprint has to be the one that was shown, and replacing a changed one is a step of its own',async t=>{
  const home=temp(t),dir=join(home,'link')
  let key=KEY
  const tools=async file=>file==='ssh-keyscan'?{ok:true,stdout:'h ssh-ed25519 '+key+'\n',stderr:''}:none()
  const ssh=createSsh({dir,me:loadIdentity(dir),version:'0.8.0',home,tools,packages:{}}),run=(op,b)=>ssh.actions[op](b)
  t.after(()=>ssh.close())
  const seen=await run('ssh.inspect',{host:'h',user:'dev'})
  await assert.rejects(run('ssh.trust',{pendingId:seen.pendingId,fingerprint:fingerprint(OTHER)}),code('FINGERPRINT'))
  await assert.rejects(run('ssh.trust',{pendingId:seen.pendingId}),code('FINGERPRINT'))
  assert.equal(ssh.status().hosts.length,0)
  const {hostId}=await run('ssh.trust',{pendingId:seen.pendingId,label:'gpu',fingerprint:'256 '+fingerprint(KEY)+' root@h (ED25519)'})
  await assert.rejects(run('ssh.trust',{pendingId:seen.pendingId,fingerprint:fingerprint(KEY)}),code('EXPIRED'),'once')
  key=OTHER
  const again=await run('ssh.inspect',{hostId})
  assert.deepEqual([again.state,again.previous],['changed',fingerprint(KEY)])
  await assert.rejects(run('ssh.trust',{pendingId:again.pendingId,fingerprint:fingerprint(OTHER)}),code('HOST_KEY_CHANGED'))
  assert.equal(ssh.status().hosts[0].fingerprint,fingerprint(KEY))
  assert.equal((await run('ssh.trust',{pendingId:again.pendingId,fingerprint:fingerprint(OTHER),replace:true})).hostId,hostId)
  assert.equal(ssh.status().hosts[0].fingerprint,fingerprint(OTHER))
  assert.equal(ssh.status().hosts.length,1,'the same target is the same host')
})
test('what ssh says becomes a short reason, never text for the page',()=>{
  const cases={'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!':'HOST_KEY_CHANGED','No ED25519 host key is known for h and you have requested strict checking.\nHost key verification failed.':'HOST_KEY_CHANGED',
    'dev@h: Permission denied (publickey).':'LOGIN_DENIED','ssh: Could not resolve hostname h':'SSH_OFFLINE','Timeout, server h not responding.':'SSH_OFFLINE','client_loop: send disconnect: Broken pipe':'SSH_OFFLINE'}
  for(const [text,c] of Object.entries(cases)){const e=reason(text,255);assert.equal(e.code,c,text);assert(!e.message.includes('dev@h'))}
  assert.equal(reason('',0),undefined)
  assert.equal(reason('',255).code,'SSH_OFFLINE')
})
test('values travel on standard input, the command is always the same',async()=>{
  const {run,calls}=fake(({say,end})=>{say('DSL');setTimeout(()=>{say('INK/1\nhello\nwor');say('ld\n');end(3)},5)})
  const got=[]
  assert.deepEqual(await ask(['-x'],'echo',['a b','$(id)'],{run,line:l=>got.push(l)}),{lines:['hello','world'],exit:3})
  assert.deepEqual(got,['hello','world'])
  assert.deepEqual([calls[0].file,calls[0].args],['ssh',['-x',LAUNCHER]])
  assert.equal(calls[0].input,'4\necho'+'a b\n$(id)\n')
  assert.throws(()=>request('echo',['a\nb']),/invalid/)
  assert.throws(()=>request('echo é'),/ASCII/)
})
test('an answer that login scripts wrote into, that is too long, or that never comes, ends the request',async()=>{
  const refuse=(answer,options)=>ask([],'x',[],{run:fake(answer).run,...options})
  await assert.rejects(refuse(({say})=>say('Welcome to gpu-01\nDSLINK/1\n')),e=>code('BRIDGE_UNAVAILABLE')(e)&&e.polluted)
  await assert.rejects(refuse(({say})=>say('DSLINK/1\n'+'x'.repeat(3e5))),code('BRIDGE_UNAVAILABLE'))
  await assert.rejects(refuse(()=>{},{timeout:30}),code('SSH_OFFLINE'))
  await assert.rejects(refuse(({end})=>end(255,'x: Permission denied (publickey).')),code('LOGIN_DENIED'))
  await assert.rejects(refuse(({end})=>end(127)),code('HOST_UNSUPPORTED'),'no shell there')
  await assert.rejects(refuse(({child})=>child.emit('error',Object.assign(Error(),{code:'ENOENT'}))),code('SSH_UNAVAILABLE'))
  const stop=new AbortController(),f=fake(()=>stop.abort(Error('stop')))
  await assert.rejects(ask([],'x',[],{run:f.run,signal:stop.signal}),/stop/)
  assert(f.calls[0].child.dead,'nothing is left running')
})
test('the way in opens only for the instance that was asked for',async()=>{
  const id='0123456789abcdef',me='a'.repeat(40)
  const open=answer=>bridge([],id,{run:fake(answer).run,timeout:200})
  const ok=await open(({say})=>{say('DSLINK-BRID');setTimeout(()=>say('GE/1 '+id+' '+me+'\nrest'),5)})
  assert.equal(ok.device,me)
  assert.equal(String(ok.channel.read()),'rest','what follows belongs to the tunnel')
  ok.channel.destroy()
  await assert.rejects(open(({say})=>say('motd\n')),e=>code('BRIDGE_UNAVAILABLE')(e)&&e.polluted)
  await assert.rejects(open(({say})=>say('DSLINK-BRIDGE/1 unavailable\n')),code('BRIDGE_UNAVAILABLE'))
  await assert.rejects(open(({say})=>say('DSLINK-BRIDGE/1 '+'f'.repeat(16)+' '+me+'\n')),code('PEER_CHANGED'))
  await assert.rejects(open(({end})=>end(255,'Connection refused')),code('SSH_OFFLINE'))
  await assert.rejects(open(()=>{}),code('SSH_OFFLINE'))
})
test('looking at a host believes only well-formed answers',async()=>{
  const row=(...x)=>x.join('\t')+'\n',good={protocol:1,instance:'0'.repeat(16),device:'b'.repeat(40),name:'gpu\u001b[31m',dsh:'0.3.0-rc.5',dslink:'0.8.0',managed:true}
  const text='DSLINK/1\n'+row('os','Linux')+row('arch','aarch64')+row('distro','ubuntu 24.04')+row('user','dev')+row('uid','1000')+row('home','/home/dev')+row('writable','1')+row('free','1000')+
    row('running',JSON.stringify(good))+row('running','{"protocol":1,"instance":"../x"}')+row('running','nonsense')+row('running',JSON.stringify({...good,hidden:true}))+row('managed',JSON.stringify({schema:1,instance:'0'.repeat(16),version:'0.8.0; id',state:'healthy'}))+'end\n'
  const r=await probe([],{run:fake(({say,end})=>{say(text);end(0)}).run})
  assert.deepEqual([r.arch,r.uid,r.free,r.running.length,r.managed[0].version],['arm64',1000,1024000,1,undefined])
  assert.equal(r.running[0].name,'gpu [31m')
  await assert.rejects(probe([],{run:fake(({say,end})=>{say(text.slice(0,-4));end(0)}).run}),code('BRIDGE_UNAVAILABLE'),'cut short')
  assert(!/>|\bmkdir -|\brm |\bmv |\btouch /.test(PROBE.replaceAll('>/dev/null','').replaceAll('2>&1','').replaceAll('2>','')),'looking writes nothing')
})
test('newer means newer',()=>{assert(newer('0.8.1','0.8.0'));assert(newer('0.10.0','0.9.9'));assert(!newer('0.8.0','0.8.0'));assert(!newer('0.7.9','0.8.0'))})
})

describe('packages for managed hosts',()=>{
const body=Buffer.from('the package'),sum=createHash('sha256').update(body).digest('hex')
const list={schema:1,version:'0.8.0',protocol:1,dsh:'0.3.0-rc.5',node:'24.24.0',data:3,packages:{'linux-arm64':{file:'dslink-host-linux-arm64.tar.gz',size:body.length,sha256:sum,files:3,bytes:100}}}
const server=files=>{const asked=[];return {asked,fetcher:async(url,{headers})=>{asked.push([url,headers.range]);const f=files[url.split('/').at(-1)];if(!f)return new Response('',{status:404});const at=Number(/\d+/.exec(headers.range||'')?.[0]||0);return new Response(f.subarray(at),{status:at?206:200})}}}
test('only a list signed by the release workflow counts, and only a package that is in it',async t=>{
  const dir=temp(t),checks=[]
  const s=server({'dslink-host.json':Buffer.from(JSON.stringify(list)),'dslink-host-linux-arm64.tar.gz':body})
  const make=(verify,more)=>createPackages({dir,version:'0.8.0',fetcher:s.fetcher,verify,...more})
  await assert.rejects(make(async()=>{throw Object.assign(Error('无法确认'),{ssh:true,code:'PACKAGE_UNVERIFIED'})}).obtain('arm64'),code('PACKAGE_UNVERIFIED'))
  assert.deepEqual(s.asked.map(x=>x[0].split('/').at(-1)),['dslink-host.json'],'the package itself is never fetched')
  const good=make(async(file,o)=>{checks.push(o)})
  const p=await good.obtain('arm64')
  assert.deepEqual([p.version,p.sha256,readFileSync(p.path,'utf8')],['0.8.0',sum,'the package'])
  assert.deepEqual([checks[0].repo,checks[0].ref],['Syfer-Omestics/dslink','refs/tags/v0.8.0'])
  assert.equal(s.asked.at(-1)[0],'https://github.com/Syfer-Omestics/dslink/releases/download/v0.8.0/dslink-host-linux-arm64.tar.gz')
  const before=s.asked.length
  await make(async()=>assert.fail('checked already')).obtain('arm64')
  assert.equal(s.asked.length,before,'a checked copy is used again')
  await assert.rejects(good.obtain('x64'),code('HOST_UNSUPPORTED'))
  writeFileSync(p.path,'the packagE')
  assert.equal(readFileSync((await good.obtain('arm64')).path,'utf8'),'the package','a damaged copy is fetched again')
  rmSync(p.path);writeFileSync(p.path+'.part','the ')
  await good.obtain('arm64')
  assert.equal(s.asked.at(-1)[1],'bytes=4-','an interrupted download goes on')
  writeFileSync(join(good.folder,'dslink-host.json'),JSON.stringify({...list,dsh:'9.9.9'}))
  await assert.rejects(make(async()=>{throw Object.assign(Error('无法确认'),{ssh:true,code:'PACKAGE_UNVERIFIED'})}).describe(),code('PACKAGE_UNVERIFIED'),'a changed list is checked again')
})
test('a package that is not what the list says is thrown away',async t=>{
  for(const bad of [Buffer.from('the packagX'),Buffer.concat([body,body])]){
    const p=createPackages({dir:temp(t),version:'0.8.0',verify:async()=>{},...server({'dslink-host.json':Buffer.from(JSON.stringify(list)),'dslink-host-linux-arm64.tar.gz':bad})})
    await assert.rejects(p.obtain('arm64'),code('PACKAGE_UNVERIFIED'))
    assert(!existsSync(join(p.folder,'dslink-host-linux-arm64.tar.gz')))
  }
  await assert.rejects(createPackages({dir:temp(t),version:'0.8.0',...server({})}).describe(),e=>code('PACKAGE_UNVERIFIED')(e)&&/没有发布/.test(e.message))
  const wrong=[{schema:2},{version:'0.8.1'},{protocol:2},{dsh:'x y'},{packages:{'linux-arm64':{...list.packages['linux-arm64'],file:'../x'}}},{packages:{'linux-arm64':{...list.packages['linux-arm64'],sha256:'x'}}},{packages:{'linux-arm64':{...list.packages['linux-arm64'],bytes:1e12}}}]
  assert(validList(list,'0.8.0'))
  for(const x of wrong)assert(!validList({...list,...x},'0.8.0'),JSON.stringify(x))
})
test('without the GitHub CLI, or without a record, nothing is installed',async()=>{
  const verify=(gh,r)=>verifyOrigin('/x',{gh,ref:'refs/tags/v0.8.0',run:async(...a)=>{verify.args=a;return r}})
  await assert.rejects(verifyOrigin('/x',{gh:''}),code('PACKAGE_UNVERIFIED'))
  await assert.rejects(verify('/gh',{ok:false,stdout:'',stderr:'To get started with GitHub CLI, please run:  gh auth login'}),e=>/gh auth login/.test(e.message))
  await assert.rejects(verify('/gh',{ok:false,stdout:'',stderr:'HTTP 404'}),code('PACKAGE_UNVERIFIED'))
  await assert.rejects(verify('/gh',{ok:true,stdout:'[]',stderr:''}),code('PACKAGE_UNVERIFIED'),'no record is no proof')
  await verify('/gh',{ok:true,stdout:'[{}]',stderr:''})
  assert.deepEqual(verify.args[1],['attestation','verify','/x','--repo','Syfer-Omestics/dslink','--signer-workflow','Syfer-Omestics/dslink/.github/workflows/release.yml','--source-ref','refs/tags/v0.8.0','--deny-self-hosted-runners','--format','json'])
  assert.equal(findGh({PATH:'/nowhere'},f=>f===join('/opt/homebrew/bin',process.platform==='win32'?'gh.exe':'gh')),join('/opt/homebrew/bin',process.platform==='win32'?'gh.exe':'gh'))
})
})
