import {readFileSync,writeFileSync,renameSync,statSync,chownSync,chmodSync,existsSync} from 'node:fs'
import {execFileSync,spawnSync} from 'node:child_process'
import {validId} from './wire.js'
const keysFile=process.env.DSLINK_KEYS??'/home/dshlink/.ssh/authorized_keys'
const dshHome='/home/dshlab/.dsh'
const entry=/^restrict,command="\S+ \S+ bridge ([A-Za-z0-9_-]+) (owner|host)" ssh-ed25519 ([A-Za-z0-9+/]{68})(?: .*)?$/
const roles={owner:'客户端',host:'工作区主机'}
const [cmd,...args]=process.argv.slice(2)
function check(ok,why){if(!ok)throw Error(why)}
const lines=()=>readFileSync(keysFile,'utf8').split('\n').filter(Boolean)
const devices=()=>lines().map(l=>entry.exec(l)).filter(Boolean).map(([,id,role,key])=>({id,role,key}))
function saveKeys(list){
  const like=statSync(keysFile),tmp=keysFile+'.'+process.pid
  writeFileSync(tmp,list.map(l=>l+'\n').join(''),{flag:'wx',mode:0o600})
  chmodSync(tmp,like.mode&0o777)
  if(process.getuid()===0)chownSync(tmp,like.uid,like.gid)
  renameSync(tmp,keysFile)
}
function parseKey(words){
  const [type,key,comment,name,...extra]=words.join(' ').trim().split(/\s+/)
  const raw=/^[A-Za-z0-9+/]{68}$/.test(key||'')?Buffer.from(key,'base64'):Buffer.alloc(0)
  check(!extra.length&&type==='ssh-ed25519'&&raw.length===51&&raw.readUInt32BE(0)===11&&raw.subarray(4,15).toString()===type&&raw.readUInt32BE(15)===32,
    '公钥无效，请从 设置 → DSLINK 重新复制整条命令')
  const id=name||comment
  check(validId(id),'设备名只能包含字母、数字、- 和 _，最长 40 个字符')
  return {key,id}
}
function register(words){
  const role=words.includes('--host')?'host':'owner'
  let {key,id}=parseKey(words.filter(w=>w!=='--host'))
  const all=devices(),known=all.find(d=>d.key===key)
  if(known){
    check(known.role===role,'该公钥已登记为'+roles[known.role]+' '+known.id)
    id=known.id
  }else{
    check(!all.some(d=>d.id===id),'设备名 '+id+' 已被另一把密钥使用。可在命令末尾加一个新名称')
    saveKeys([...lines(),`restrict,command="/opt/dsh-link/bin/node /opt/dsh-link/hub/hub.mjs bridge ${id} ${role}" ssh-ed25519 ${key} ${id}`])
  }
  console.log((known?'设备已登记：':'登记成功：')+id+'\n设备会在几秒内自动连接，无需重启。')
}
const online=id=>spawnSync('pgrep',['-u','dshlink','-f','--',' bridge '+id+' (owner|host)$']).status===0
function remove(id){
  const device=devices().find(d=>d.id===id)
  check(device,'没有名为 '+id+' 的设备')
  saveKeys(lines().filter(l=>entry.exec(l)?.[1]!==id))
  // The key is gone, so ending its live bridge cannot be followed by a reconnect.
  if(process.getuid()===0)spawnSync('pkill',['-u','dshlink','-f','--',' bridge '+id+' (owner|host)$'])
  console.log('已移除并断开：'+id)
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
  else if(cmd==='list'&&!args.length)for(const {id,role} of devices())console.log([id,roles[role],online(id)?'在线':'离线'].join('\t'))
  else if(cmd==='remove'&&args.length===1)remove(args[0])
  else if(cmd==='address'&&!args.length)address()
  else if(cmd==='model'&&args.length<=3)model(args)
  else{
    console.log(`dslink address                         显示客户端要填写的连接地址
dslink register '公钥' [设备名]         登记客户端
dslink register --host '公钥' [设备名]  登记另一台工作区主机
dslink list                            列出设备及在线状态
dslink remove 设备名                    移除并断开设备
dslink model                           为云端工作区配置 DeepSeek 官方 API
dslink model 接口地址 模型ID [上下文]    配置兼容 OpenAI 的接口`)
    if(cmd&&cmd!=='help')process.exitCode=2
  }
}catch(e){console.error(e.code==='ENOENT'&&!existsSync(keysFile)?'未找到 '+keysFile+'，请在中心服务器上运行':e.message);process.exitCode=1}
