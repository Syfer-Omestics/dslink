import {readFileSync,writeFileSync,renameSync,statSync,chownSync,chmodSync,existsSync} from 'node:fs'
import {execFileSync,spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {connect} from 'node:net'
import {plainName} from './wire.js'
const keysFile=process.env.DSLINK_KEYS??'/home/dshlink/.ssh/authorized_keys'
const dshHome='/home/dshlab/.dsh'
/* A device is known by its id, a UUID given at registration that stays for as long as its key does. What other
   devices were allowed to do is recorded under it, so it is never given out again. The name is only a label and may
   repeat. Devices from before 0.8 have their first name as their id and keep it. */
const entry=/^restrict,command="\S+ \S+ bridge ([A-Za-z0-9_-]+) (owner|host)(?: ([A-Za-z0-9_-]+))?" ssh-ed25519 ([A-Za-z0-9+/]{68})(?: .*)?$/
const roles={owner:'客户端',host:'工作区主机'}
const [cmd,...args]=process.argv.slice(2)
function check(ok,why){if(!ok)throw Error(why)}
const lines=()=>readFileSync(keysFile,'utf8').split('\n').filter(Boolean)
const devices=()=>lines().map(l=>entry.exec(l)).filter(Boolean)
  .map(([,id,role,label,key])=>({id,role,key,label:label&&plainName(Buffer.from(label,'base64url').toString())||id}))
function saveKeys(list){
  const like=statSync(keysFile),tmp=keysFile+'.'+process.pid
  writeFileSync(tmp,list.map(l=>l+'\n').join(''),{flag:'wx',mode:0o600})
  chmodSync(tmp,like.mode&0o777)
  if(process.getuid()===0)chownSync(tmp,like.uid,like.gid)
  renameSync(tmp,keysFile)
}
// The key line in one piece, as it is copied, or as separate words. A name after it may have spaces.
function parseKey(words){
  const line=(words[0]||'').trim().split(/\s+/),[type,key,...comment]=line.length>1?line:words.slice(0,3)
  const raw=/^[A-Za-z0-9+/]{68}$/.test(key||'')?Buffer.from(key,'base64'):Buffer.alloc(0)
  check(type==='ssh-ed25519'&&raw.length===51&&raw.readUInt32BE(0)===11&&raw.subarray(4,15).toString()===type&&raw.readUInt32BE(15)===32,
    '公钥无效，请从 设置 → DSLINK 重新复制整条命令')
  return {key,label:words.slice(line.length>1?1:3).join(' ').trim()||comment.join(' ')}
}
const shown=d=>d.label+(d.id===d.label?'':'（ID '+d.id+'）')
function register(words){
  const role=words.includes('--host')?'host':'owner'
  const {key,label}=parseKey(words.filter(w=>w!=='--host'))
  const all=devices(),known=all.find(d=>d.key===key)
  if(known){
    check(known.role===role,'该公钥已登记为'+roles[known.role]+' '+shown(known))
    return console.log('设备已登记：'+shown(known)+'\n设备会在几秒内自动连接，无需重启。')
  }
  check(label&&plainName(label)===label,'设备名不能为空，最长 40 个字符，不能包含控制字符')
  const id=randomUUID(),twins=all.filter(d=>d.label===label)
  // The name travels encoded, so nothing in it can end the quotes or reach a shell.
  saveKeys([...lines(),`restrict,command="/opt/dsh-link/bin/node /opt/dsh-link/hub/hub.mjs bridge ${id} ${role} ${Buffer.from(label).toString('base64url')}" ssh-ed25519 ${key} ${label}`])
  console.log('登记成功：'+shown({id,label})+(twins.length?'\n已有 '+twins.length+' 台设备使用这个名称，它们按 ID 区分，互不影响。':'')+'\n设备会在几秒内自动连接，无需重启。')
}
// Who is there now and under which name. Devices can be renamed at any time, and only the relay hears about it.
const present=()=>new Promise(ok=>{
  const socket=connect(process.env.LINK_SOCKET??'/run/dsh-link/relay.sock')
  let text=''
  const done=()=>{socket.destroy();try{ok(JSON.parse(text))}catch{ok({})}}
  socket.setTimeout(3000,done).setEncoding('utf8').on('error',done).on('close',done).on('data',s=>{text+=s})
  socket.write('{"op":"devices"}\n')
})
async function everyone(){
  const now=await present()
  return devices().map(d=>({...d,label:plainName(now[d.id]?.name)||d.label,first:d.label,online:now[d.id]?.online===true}))
}
const row=d=>[d.label,d.id,roles[d.role],d.online?'在线':'离线'].join('\t')
async function remove(words){
  const all=await everyone(),exact=words[0]==='--id',want=words.slice(exact?1:0).join(' ').trim()
  const key=/^ssh-ed25519 ([A-Za-z0-9+/]{68})(?: |$)/.exec(want)?.[1]
  const full=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(want)
  // A device chooses its name, so a name that looks like the id of another one never counts.
  const hits=all.filter(d=>key?d.key===key:exact||full?d.id===want:
    [d.id,d.label,d.first].includes(want)||/^[0-9a-f-]{8,}$/.test(want)&&d.id.startsWith(want))
  check(hits.length,'没有名称或 ID 为 '+want+' 的设备。运行 dslink list 查看')
  check(hits.length===1,'有 '+hits.length+' 台设备符合 '+want+'，没有移除任何一台。请改用 dslink remove --id 加上第二列的 ID：\n'+hits.map(row).join('\n'))
  const [device]=hits
  saveKeys(lines().filter(l=>entry.exec(l)?.[1]!==device.id))
  // The key is gone, so ending its live bridge cannot be followed by a reconnect.
  if(process.getuid()===0)spawnSync('pkill',['-u','dshlink','-f','--',' bridge '+device.id+' (owner|host)( [A-Za-z0-9_-]+)?$'])
  console.log('已移除并断开：'+shown(device))
}
const isPrivate=ip=>/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cde]|::1)/i.test(ip)
function address(){
  const port=/^port (\d+)$/m.exec(execFileSync('sshd',['-T'],{encoding:'utf8',env:{...process.env,PATH:'/usr/sbin:/sbin:'+process.env.PATH}}))?.[1]
  const key=readFileSync('/etc/ssh/ssh_host_ed25519_key.pub','utf8').split(/\s+/)[1]
  // The address this administrator is connected to, when it is a public one.
  const via=(process.env.SSH_CONNECTION||'').split(' ')[2]
  const known=via&&!isPrivate(via)
  console.log((known?(via.includes(':')?'['+via+']':via):'<服务器公网IP>')+':'+port+'#'+key)
  if(!known)console.error('请把 <服务器公网IP> 换成你平时登录这台服务器用的 IP 或域名。若外部端口经过转发，端口也要相应修改。')
}
// Files in the workspace account are always touched as that account, never as root.
const asWorkspace=(script,path,input)=>execFileSync('runuser',['-u','dshlab','--','/bin/sh','-c',script,'sh',path],{encoding:'utf8',input:input??'',cwd:'/'})
const readWorkspace=path=>asWorkspace('if [ -e "$1" ]; then cat "$1"; fi',path)
const writeWorkspace=(path,text)=>asWorkspace('set -e; umask 077; : >"$1.new"; chmod 600 "$1.new"; cat >"$1.new"; mv "$1.new" "$1"',path,text)
const managed='# 由 dslink model 生成，重新运行该命令会覆盖\n'
function model([url,id,context='128000']){
  check(existsSync('/etc/systemd/system/dsh-workspace.service'),'这台服务器没有云端工作区。如需安装，请加 --workspace 重新运行安装脚本')
  const key=readFileSync(0,'utf8').trim()
  check(/^[\x21-\x7e]{8,512}$/.test(key)&&!/['"\\`$#]/.test(key),'API Key 格式无效')
  const patch=dshHome+'/cordis.patch.yml',current=readWorkspace(patch)
  check(!current||current.startsWith(managed),patch+' 已有自定义内容，请手动配置模型')
  const variable=url?'DSLINK_API_KEY':'DEEPSEEK_API_KEY'
  if(url){
    check(/^https?:\/\/[^\s]+$/.test(url)&&id&&/^[^\s]{1,200}$/.test(id)&&/^\d{4,8}$/.test(context),'用法：dslink model 接口地址 模型ID [上下文长度]')
    writeWorkspace(patch,managed+JSON.stringify([
      {id:'llm-pi-ai',config:{providers:{dslink:{displayName:new URL(url).host,apiKeyEnv:variable,api:'openai-completions',baseURL:url,models:[{id,name:id,contextWindow:Number(context)}]}}}},
      {id:'agent-default-model',config:{provider:'dslink',model:id}}
    ],null,2)+'\n')
  }else if(current)writeWorkspace(patch,managed+'[]\n')
  const env=dshHome+'/.env'
  writeWorkspace(env,readWorkspace(env).split('\n').filter(l=>l&&!l.startsWith(variable+'=')).concat(variable+'='+key,'').join('\n'))
  execFileSync('systemctl',['restart','dsh-workspace'])
  console.log('已保存，云端工作区正在重启。模型：'+(id||'DeepSeek 官方'))
}
try{
  if(cmd==='register'&&args.length)register(args)
  else if(cmd==='list'&&!args.length)for(const d of await everyone())console.log(row(d))
  else if(cmd==='remove'&&args.length)await remove(args)
  else if(cmd==='address'&&!args.length)address()
  else if(cmd==='model'&&args.length<=3)model(args)
  else{
    console.log(`dslink address                         显示客户端要填写的连接地址
dslink register '公钥' [设备名]         登记客户端，设备名可以重复
dslink register --host '公钥' [设备名]  登记另一台工作区主机
dslink list                            列出设备：名称、ID、类型、在线状态
dslink remove 设备名或ID                移除并断开设备，重名时用 --id 加上 ID
dslink model                           为云端工作区配置 DeepSeek 官方 API
dslink model 接口地址 模型ID [上下文]    配置兼容 OpenAI 的接口`)
    if(cmd&&cmd!=='help')process.exitCode=2
  }
}catch(e){console.error(e.code==='ENOENT'&&!existsSync(keysFile)?'未找到 '+keysFile+'，请在中心服务器上运行':e.message);process.exitCode=1}
