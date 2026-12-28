import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync,readFileSync} from 'node:fs'
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {isIP} from 'node:net'
import {validId} from '../server/wire.js'
const execute=promisify(execFile)
// host[:port][#key]. The optional key is the server's ed25519 SSH host key, printed by `dslink address`.
export function endpoint(value){
  const m=typeof value==='string'&&/^(?:ssh:\/\/)?(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9][a-zA-Z0-9.-]{0,252})(?::([0-9]{1,5}))?(?:#([A-Za-z0-9+/]{68}))?$/.exec(value.trim())
  if(!m||Number(m[2])>65535||Number(m[2])===0)throw Error('请粘贴服务端显示的连接地址，或填写 主机:端口')
  const host=m[1].replace(/[\[\]]/g,'').toLowerCase()
  if(m[1].startsWith('[')&&isIP(host)!==6)throw Error('IPv6 地址无效')
  const port=Number(m[2]||22)
  return {host,port,address:m[1].toLowerCase()+':'+port,hostKey:m[3]}
}
export function publicInfo(path,config){
  let pub=''
  try{
    const s=readFileSync(join(dirname(path),'key.pub'),'utf8').trim()
    if(/^ssh-ed25519 [A-Za-z0-9+/]{68} [A-Za-z0-9_-]{1,40}$/.test(s))pub=s
  }catch{}
  return {address:config?.address||'',pinned:!!config?.hostKey,pub,managed:!!config&&!config.address&&!pub}
}
export async function save(path,config){
  const tmp=path+'.'+randomBytes(6).toString('hex')
  await writeFile(tmp,JSON.stringify(config,null,2),{mode:0o600,flag:'wx'})
  await rename(tmp,path)
  return config
}
export async function configure(path,value,config){
  const {host,port,address,hostKey=address===config?.address?config.hostKey:undefined}=endpoint(value)
  const dir=dirname(path)
  await mkdir(dir,{recursive:true,mode:0o700})
  if(existsSync(path)&&!config)throw Error('现有配置无法读取，未覆盖')
  if(publicInfo(path,config).managed)throw Error('已有外部 SSH 配置，保留原设置')
  const key=join(dir,'key')
  if(!existsSync(key)&&!existsSync(key+'.pub')){
    try{
      await execute('ssh-keygen',['-q','-t','ed25519','-N','','-C','dslink-'+randomBytes(6).toString('hex'),'-f',key],{windowsHide:true,timeout:10000})
    }catch{throw Error('密钥生成失败，请检查 OpenSSH 客户端和目录写入权限')}
  }
  if(!existsSync(key)||!publicInfo(path,config).pub)throw Error('设备密钥不完整，已保留原文件')
  if(hostKey)await writeFile(join(dir,'hub-hosts'),(port===22?host:'['+host+']:'+port)+' ssh-ed25519 '+hostKey+'\n',{mode:0o600})
  // Device names belong to one server, so nothing granted to a name carries over to another server.
  const known=address===config?.address||!!hostKey&&hostKey===config?.hostKey
  return save(path,{alias:'workspace-hub',address,hostKey,allow:known?(config.allow||[]).filter(validId):[],pins:known?config.pins:undefined,share:false})
}
// Rewrites only the given settings, one change at a time, so externally managed SSH settings survive.
let queue=Promise.resolve()
export function update(path,change){
  const run=queue.then(async()=>save(path,{...JSON.parse(await readFile(path,'utf8')),...change}))
  queue=run.catch(()=>{})
  return run
}
export function sshArgs(path,{address,hostKey}){
  const {host,port}=endpoint(address)
  const known=join(dirname(path),'hub-hosts').replaceAll('\\','/')
  if(/["%\r\n]/.test(known))throw Error('不支持的用户目录路径')
  return ['-F','none','-o','IdentitiesOnly=yes','-o','IdentityAgent=none','-o','HostKeyAlgorithms=ssh-ed25519',
    '-o','UserKnownHostsFile="'+known+'"','-o','StrictHostKeyChecking='+(hostKey?'yes':'accept-new'),
    '-i',join(dirname(path),'key'),'-p',String(port),'-l','dshlink','--',host]
}
