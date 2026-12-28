import {execFile} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {writeFile,rename} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {isIP} from 'node:net'
import {validDevice} from './identity.js'
import {save} from './pair.js'
import {cleanLine,isPlainObject,truncateChars} from './text.js'
import {fail} from './tunnel.js'
/* What this computer knows about its SSH hosts: which ones, whose host key was checked by a person, and which
   login of this computer each one uses. Keys and passwords are never read, copied or changed here, and the
   user's own SSH settings are only looked at. */

export const problem=(code,message,more)=>Object.assign(fail(message,code),{ssh:true,...more})
export const validInstance=id=>typeof id==='string'&&/^[0-9a-f]{16}$/.test(id)
const validHost=id=>typeof id==='string'&&/^host-[0-9a-f]{8}$/.test(id)
const label=s=>truncateChars(cleanLine(typeof s==='string'?s:''),40).trim()

// Host, user and port arrive separately, so nothing here is ever a command line or an address with a password.
export function sshTarget({host,user,port=22}={}){
  const h=String(host??'').trim().replace(/^\[(.*)\]$/,'$1').toLowerCase(),u=String(user??'').trim(),p=Number(port===''?22:port)
  if(/[@\s/]|^ssh\b.*\s/.test(h)||/[:@\s/]/.test(u))throw problem('TARGET','请分别填写用户名、主机和端口，不要粘贴整条命令或带密码的地址')
  if(isIP(h)!==6&&!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(h))throw problem('TARGET','主机应为域名或 IP 地址')
  if(!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(u))throw problem('TARGET','请填写登录这台主机的用户名')
  if(!Number.isInteger(p)||p<1||p>65535)throw problem('TARGET','端口应为 1 到 65535 之间的数字')
  return {host:h,port:p,user:u}
}
export const showTarget=({host,port,user})=>user+'@'+(isIP(host)===6?'['+host+']':host)+':'+port
const sameTarget=(a,b)=>showTarget(a)===showTarget(b)

// ---- ssh-hosts.json
const flag=x=>x===undefined||typeof x==='boolean'
const validRef=ref=>typeof ref==='string'&&/^(?:agent:SHA256:[A-Za-z0-9+/]{43}|file:[\w.@-]{1,100})$/.test(ref)
function validEntry(e){
  try{
    return isPlainObject(e)&&validHost(e.id)&&label(e.label)===e.label&&!!e.label&&sameTarget(sshTarget(e.target),e.target)&&
      (e.identityRef===undefined||validRef(e.identityRef))&&(e.knownHostRef===undefined||e.knownHostRef===e.id)&&
      (e.mode===undefined||['managed','reuse','removed'].includes(e.mode))&&(e.instanceId===undefined||validInstance(e.instanceId))&&
      (e.deviceId===undefined||validDevice(e.deviceId))&&['autoConnect','sshOnly','granted'].every(k=>flag(e[k]))
  }catch{return false}
}
const blank=()=>({schema:1,hosts:[],settings:{enabled:true,install:true},left:[]})
// One change after the other, each written whole. A file that cannot be understood is kept as it is.
export function hostStore(dir){
  const file=join(dir,'ssh-hosts.json')
  let state=blank(),broken='',queue=Promise.resolve()
  try{
    const saved=JSON.parse(readFileSync(file,'utf8'))
    if(saved?.schema!==1||!Array.isArray(saved.hosts)||!saved.hosts.every(validEntry)||new Set(saved.hosts.map(h=>h.id)).size!==saved.hosts.length)throw Error('invalid')
    state={schema:1,hosts:saved.hosts,settings:{enabled:saved.settings?.enabled!==false,install:saved.settings?.install!==false},
      left:(Array.isArray(saved.left)?saved.left:[]).filter(x=>isPlainObject(x)&&validHost(x.id)&&validDevice(x.deviceId)&&typeof x.label==='string'&&typeof x.target==='string').slice(0,20)}
  }catch(e){if(e.code!=='ENOENT')broken='无法读取 SSH 主机设置，原文件已保留。请检查 '+file}
  function change(edit){
    const run=queue.then(async()=>{
      if(broken)throw problem('CONFIG',broken)
      const next=edit(structuredClone(state))
      if(!next.hosts.every(validEntry))throw problem('CONFIG','SSH 主机设置无效，未保存')
      mkdirSync(dir,{recursive:true,mode:0o700})
      await save(file,next)
      state=next
    })
    queue=run.catch(()=>{})
    return run
  }
  return {
    file,broken:()=>broken,read:()=>state,change,
    get:id=>state.hosts.find(h=>h.id===id),
    find:target=>state.hosts.find(h=>sameTarget(h.target,target)),
    edit:(id,fields)=>change(s=>{
      const i=s.hosts.findIndex(h=>h.id===id)
      if(i<0)throw problem('CONFIG','这台 SSH 主机已被移除')
      const next={...s.hosts[i],...fields}
      for(const k of Object.keys(next))if(next[k]===undefined)delete next[k]
      return {...s,hosts:s.hosts.with(i,next)}
    }),
    async add(target,name){
      const id='host-'+randomBytes(4).toString('hex')
      await change(s=>({...s,hosts:[...s.hosts,{id,label:label(name)||target.host,target,knownHostRef:id,autoConnect:false}]}))
      return id
    },
    label
  }
}

// ---- host keys. Every host has a file of its own under an alias of its own, so one record never vouches for another.
const TYPES=['ssh-ed25519','ecdsa-sha2-nistp256','ecdsa-sha2-nistp384','ecdsa-sha2-nistp521','ssh-rsa']
const ALGORITHMS={'ssh-rsa':'rsa-sha2-512,rsa-sha2-256'}
export const fingerprint=key=>'SHA256:'+createHash('sha256').update(Buffer.from(key,'base64')).digest('base64').replace(/=+$/,'')
const folder=dir=>join(dir,'ssh'),knownFile=(dir,id)=>join(folder(dir),id+'.known')
export function hostKey(dir,id){
  try{
    const [,type,key]=/^dslink-host-[0-9a-f]{8} (\S+) ([A-Za-z0-9+/=]+)\n$/.exec(readFileSync(knownFile(dir,id),'utf8'))||[]
    if(TYPES.includes(type))return {type,key,fingerprint:fingerprint(key)}
  }catch{}
}
async function put(file,text){
  const tmp=file+'.'+randomBytes(6).toString('hex')
  await writeFile(tmp,text,{mode:0o600,flag:'wx'})
  await rename(tmp,file)
}
export async function trustHostKey(dir,id,{type,key}){
  mkdirSync(folder(dir),{recursive:true,mode:0o700})
  await put(knownFile(dir,id),'dslink-'+id+' '+type+' '+key+'\n')
}
export const forgetHostKey=(dir,id)=>rmSync(knownFile(dir,id),{force:true})

// A small command of this computer. Its output is only ever parsed, never shown.
export const execute=(file,args,{timeout=15000,input}={})=>new Promise(resolve=>{
  const child=execFile(file,args,{timeout,windowsHide:true,maxBuffer:4*1024*1024,encoding:'utf8'},(e,stdout,stderr)=>resolve({ok:!e,missing:e?.code==='ENOENT',stdout,stderr}))
  child.stdin?.on('error',()=>{}).end(input)
})

// Asks for the host keys without signing in or running anything.
export async function scan(target,run=execute){
  const r=await run('ssh-keyscan',['-T','8','-p',String(target.port),'-t','ed25519,ecdsa,rsa',target.host],{timeout:20000})
  if(r.missing)throw problem('SSH_UNAVAILABLE','没有找到 OpenSSH 客户端。请先安装它，局域网与公网连接不受影响')
  const keys=new Map()
  for(const line of r.stdout.split('\n')){
    const [,type,key]=/^\S+ (\S+) ([A-Za-z0-9+/=]+)\s*$/.exec(line)||[]
    if(TYPES.includes(type)&&!keys.has(type))keys.set(type,key)
  }
  if(!keys.size)throw problem('SSH_OFFLINE','连不上这台主机的 SSH 服务，请检查地址、端口和网络')
  return keys
}
// The user's own record for exactly this host. Patterns and certificate authorities are no exact record.
async function personal(target,home,run){
  const file=join(home,'.ssh','known_hosts'),name=target.port===22?target.host:'['+target.host+']:'+target.port
  if(!existsSync(file))return []
  const {stdout}=await run('ssh-keygen',['-F',name,'-f',file])
  return (stdout||'').split('\n').map(line=>/^(?:(@\S+) )?(\S+) (\S+) ([A-Za-z0-9+/=]+)/.exec(line)).filter(Boolean)
    .map(([,mark,hosts,type,key])=>({mark,exact:!mark&&(hosts.startsWith('|1|')||hosts.toLowerCase().split(',').includes(name)),type,key}))
}
/* state: trusted   a person has checked this key before, here or with ssh itself
          unknown   nobody has
          changed   it is not the key that was checked */
export async function inspectHost(target,{dir,id,home=homedir(),run=execute}){
  const keys=await scan(target,run),own=id&&hostKey(dir,id)
  const of=type=>({type,key:keys.get(type),fingerprint:fingerprint(keys.get(type))})
  const first=TYPES.find(t=>keys.has(t))
  if(own){
    if(keys.get(own.type)===own.key)return {state:'trusted',source:'dslink',found:of(own.type)}
    return {state:'changed',found:of(keys.has(own.type)?own.type:first),previous:own.fingerprint}
  }
  const known=await personal(target,home,run)
  if(known.some(k=>k.mark==='@revoked'&&keys.get(k.type)===k.key))return {state:'changed',found:of(first),revoked:true}
  const exact=known.filter(k=>k.exact&&TYPES.includes(k.type)),wrong=exact.find(k=>keys.has(k.type)&&!exact.some(x=>x.type===k.type&&keys.get(k.type)===x.key))
  if(wrong)return {state:'changed',found:of(wrong.type),previous:fingerprint(wrong.key)}
  const right=TYPES.find(t=>exact.some(k=>k.type===t&&keys.get(t)===k.key))
  return right?{state:'trusted',source:'user',found:of(right)}:{state:'unknown',found:of(first)}
}

// ---- logins of this computer
/* What can be chosen: keys in the SSH agent, and key files that need no passphrase. A reference names one of these
   and nothing else. The page never sends a path. */
export async function identities({home=homedir(),run=execute}={}){
  const list=[],seen=new Set()
  const agent=await run('ssh-add',['-L'],{timeout:5000})
  for(const line of agent.ok?agent.stdout.split('\n'):[]){
    const [,type,key,comment]=/^(\S+) ([A-Za-z0-9+/=]+)(?: (.*))?$/.exec(line)||[]
    if(!type||seen.has(key)||/-cert-/.test(type))continue
    seen.add(key)
    list.push({ref:'agent:'+fingerprint(key),name:label(comment)||type,type,source:'agent',ready:!type.startsWith('sk-'),line:type+' '+key})
  }
  let files=[]
  try{files=readdirSync(join(home,'.ssh')).filter(f=>/^[\w.@-]{1,96}\.pub$/.test(f)&&!f.endsWith('-cert.pub')).slice(0,50)}catch{}
  await Promise.all(files.map(async f=>{
    const path=join(home,'.ssh',f.slice(0,-4))
    let type,key
    try{[,type,key]=/^(\S+) ([A-Za-z0-9+/=]+)/.exec(readFileSync(path+'.pub','utf8'))||[]}catch{}
    if(!type||!existsSync(path))return
    const twin=list.find(x=>x.line===type+' '+key)
    if(twin){twin.name=f.slice(0,-4);return}
    // Reads the key only to learn whether it needs a passphrase, which nobody could type later.
    const open=!type.startsWith('sk-')&&(await run('ssh-keygen',['-y','-P','','-f',path],{timeout:5000})).ok
    list.push({ref:'file:'+f.slice(0,-4),name:f.slice(0,-4),type,source:'file',ready:open,path})
  }))
  return list.sort((a,b)=>b.ready-a.ready||(a.name<b.name?-1:1))
}
const quoted=path=>{
  const p=path.replaceAll('\\','/')
  if(/["\r\n]|\$\{/.test(p))throw problem('CONFIG','不支持的用户目录路径')
  return '"'+p.replaceAll('%','%%')+'"'
}
/* Everything ssh may do is set here. No settings file is read, so nothing the user wrote for ssh can add a
   forwarding, a proxy or another command, and nothing is written outside DSLINK's own folder. */
export async function sshArguments(dir,host,{run=execute,home}={}){
  const known=hostKey(dir,host.knownHostRef||host.id)
  if(!known)throw problem('HOST_KEY_CHANGED','这台主机的指纹还没有核对')
  const who=(await identities({run,home})).find(x=>x.ref===host.identityRef)
  if(!who||!who.ready)throw problem('LOGIN_DENIED',host.identityRef?.startsWith('agent:')?'SSH agent 里没有所选的密钥，请先用 ssh-add 添加':'找不到所选的登录密钥，或它需要口令。请先用 ssh-add 添加到 SSH agent')
  let key=who.path
  if(who.source==='agent'){
    // Names the key to use. The agent keeps the private half.
    key=join(folder(dir),'login-'+createHash('sha256').update(who.line).digest('hex').slice(0,16)+'.pub')
    if(!existsSync(key))await put(key,who.line+'\n')
  }
  const options={
    BatchMode:'yes',PreferredAuthentications:'publickey',PasswordAuthentication:'no',KbdInteractiveAuthentication:'no',
    IdentitiesOnly:'yes',IdentityFile:quoted(key),...who.source==='file'&&{IdentityAgent:'none'},
    StrictHostKeyChecking:'yes',HostKeyAlias:'dslink-'+host.id,HostKeyAlgorithms:ALGORITHMS[known.type]||known.type,
    UserKnownHostsFile:quoted(knownFile(dir,host.id)),GlobalKnownHostsFile:quoted(knownFile(dir,host.id)),
    CheckHostIP:'no',UpdateHostKeys:'no',VerifyHostKeyDNS:'no',
    ForwardAgent:'no',ForwardX11:'no',ClearAllForwardings:'yes',PermitLocalCommand:'no',ControlMaster:'no',ControlPath:'none',
    RequestTTY:'no',EscapeChar:'none',ConnectTimeout:'10',ServerAliveInterval:'5',ServerAliveCountMax:'2'
  }
  return ['-F','none','-T',...Object.entries(options).flatMap(([k,v])=>['-o',k+'='+v]),'-p',String(host.target.port),'-l',host.target.user,'--',host.target.host]
}
