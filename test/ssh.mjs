// A real SSH service of this computer, for one test: own keys, own settings, only on 127.0.0.1, and gone afterwards.
import {execFileSync,spawn} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {userInfo} from 'node:os'
import {join} from 'node:path'
import {connect,createServer} from 'node:net'
import {createSsh} from '../plugin/ssh-host.js'
import {createAccess} from '../plugin/ssh-access.js'
import {device,freePort,until} from './devices.mjs'
export const sshd=['/usr/sbin/sshd','/usr/bin/sshd'].find(existsSync)
export const why=process.platform==='win32'?'needs a Unix SSH service':!sshd&&'no sshd on this computer'
const keygen=(...args)=>execFileSync('ssh-keygen',['-q',...args],{stdio:'ignore'})
export const user=userInfo().username
// Socket paths may only be about 100 characters long, so this is not in the usual temporary folder.
export function place(t){
  const dir=realpathSync(mkdtempSync('/tmp/dsl-'))
  // The devices of the test are still at work when this runs. A file they add must not keep them from being stopped.
  t.after(()=>{try{rmSync(dir,{recursive:true,force:true,maxRetries:3})}catch{}})
  chmodSync(dir,0o700)
  return dir
}
// Some other program of this computer may already listen on a port picked by chance.
async function unused(){
  for(;;){
    const port=freePort()
    if(await new Promise(ok=>{const s=createServer().on('error',()=>ok(false)).listen(port,'127.0.0.1',()=>s.close(()=>ok(true)))}))return port
  }
}
export async function service(t,{dir=place(t),port,rc=''}={}){
  port??=await unused()
  const runtime=join(dir,'run'),home=join(dir,'home'),ssh=join(home,'.ssh')
  for(const d of [runtime,home,ssh])mkdirSync(d,{recursive:true,mode:0o700})
  const host=join(dir,'host')
  if(!existsSync(host)){keygen('-t','ed25519','-N','','-f',host);keygen('-t','ed25519','-N','','-C','laptop','-f',join(ssh,'id_test'))}
  writeFileSync(join(dir,'keys'),readFileSync(join(ssh,'id_test.pub')),{mode:0o600})
  // The account of the test is the one that runs it, so its login scripts are left out and its folders replaced.
  const shell=join(dir,'login')
  writeFileSync(shell,`#!/bin/sh\nexport HOME='${home}' XDG_RUNTIME_DIR='${runtime}'\ncd "$HOME"\n${rc}\nexec /bin/sh -c "$SSH_ORIGINAL_COMMAND"\n`,{mode:0o700})
  writeFileSync(join(dir,'config'),['Port '+port,'ListenAddress 127.0.0.1','HostKey '+host,'PidFile none','AuthorizedKeysFile '+join(dir,'keys'),
    'PasswordAuthentication no','KbdInteractiveAuthentication no','UsePAM no','StrictModes no','ForceCommand '+shell,'LogLevel ERROR'].join('\n')+'\n')
  let child
  const s={dir,port,runtime,home,host,
    fingerprint:()=>/SHA256:\S+/.exec(execFileSync('ssh-keygen',['-lf',host+'.pub'],{encoding:'utf8'}))[0],
    async up(){
      child=spawn(sshd,['-D','-e','-f',join(dir,'config')],{stdio:'ignore',detached:true})
      await until('sshd',()=>new Promise(ok=>{const c=connect(port,'127.0.0.1');c.on('connect',()=>{c.destroy();ok(true)}).on('error',()=>ok(false))}))
    },
    // The listener and every session of it, as a host that disappears.
    async down(){
      if(!child)return
      const c=child
      child=undefined
      let all=[]
      try{all=execFileSync('ps',['-A','-o','pid=,ppid='],{encoding:'utf8'}).trim().split('\n').map(l=>l.trim().split(/\s+/).map(Number))}catch{}
      const family=[c.pid]
      for(let i=0;i<family.length;i++)for(const [pid,ppid] of all)if(ppid===family[i])family.push(pid)
      const over=new Promise(ok=>c.on('exit',ok))
      for(const pid of family)try{process.kill(pid,'SIGKILL')}catch{}
      await over
    },
    newKey(){rmSync(host);rmSync(host+'.pub');keygen('-t','ed25519','-N','','-f',host)}
  }
  t.after(()=>s.down())
  await s.up()
  return s
}
// A device that can be reached over SSH, and one that has SSH hosts.
export async function target(t,name,s,{enabled=true,devices=[],managed,...more}={}){
  const d=await device(t,name,{lan:false,...more})
  d.access=createAccess({dir:d.dir,me:d.me,name,versions:{dsh:'0.3.0',dslink:'0.8.0'},runtime:s.runtime,managed,incoming:d.link.incoming('ssh'),changed:()=>d.link.changed()})
  d.link.useSsh(undefined,d.access)
  // What index.js answers when a device gives up its own permission.
  d.leave=async id=>{await d.access.remove(id,300);return {revoked:!d.access.trusts(id)}}
  for(const id of devices)await d.access.allow(id,'laptop')
  if(enabled)await d.access.enable(true)
  return d
}
export async function viewer(t,name,s,{ssh,...more}={}){
  const d=await device(t,name,{lan:false,...more})
  d.calls=[]
  d.ssh=createSsh({dir:d.dir,me:d.me,name,version:'0.8.0',home:s.home,changed:()=>d.link.changed(),delays:[.2,.4,.8],
    packages:{describe:async()=>{throw Object.assign(Error('没有包'),{ssh:true,code:'PACKAGE_UNVERIFIED'})}},...ssh})
  d.link.useSsh(d.ssh)
  d.do=(op,body={})=>d.ssh.actions[op](body)
  d.host=()=>d.ssh.status().hosts[0]
  return d
}
export const LOGIN='file:id_test'
export const where=s=>({host:'127.0.0.1',port:s.port,user})
// What the user does in the first two pages.
export async function trusted(a,s,label='gpu-01'){
  const seen=await a.do('ssh.inspect',where(s))
  return (await a.do('ssh.trust',{pendingId:seen.pendingId,fingerprint:s.fingerprint(),label})).hostId
}
export async function finished(d,{operationId}){
  await until('operation',()=>d.do('ssh.status',{operationId}).operation.state!=='running',120)
  return d.do('ssh.status',{operationId}).operation
}
export async function attached(a,s,label){
  const hostId=await trusted(a,s,label),plan=await a.do('ssh.probe',{hostId,identity:LOGIN}),c=plan.choices.find(x=>x.mode==='reuse')
  return {hostId,plan,...await finished(a,await a.do('ssh.apply',{planId:plan.planId,mode:'reuse',instanceId:c.instanceId}))}
}
