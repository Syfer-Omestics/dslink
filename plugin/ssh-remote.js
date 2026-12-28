import {spawn} from 'node:child_process'
import {Duplex} from 'node:stream'
import {problem,validInstance} from './ssh-config.js'
import {validDevice} from './identity.js'
import {cleanLine,isPlainObject,truncateChars} from './text.js'
/* What runs on an SSH host. The command given to ssh is always LAUNCHER, letter for letter, and every login shell
   reads it the same way. The script to run and its values follow on standard input, each with a known length, so no
   value is ever part of a command. The scripts are constants of this file, for /bin/sh and the tools of any Linux. */
export const LAUNCHER="sh -c 'IFS= read -r n && s=$(dd bs=1 count=\"$n\" 2>/dev/null) && eval \"$s\"'"
export function request(script,values=[]){
  if(/[^\x00-\x7f]/.test(script))throw Error('scripts are ASCII')
  for(const v of values)if(/[\r\n\0]/.test(String(v))||String(v).length>4096)throw Error('invalid value')
  return script.length+'\n'+script+values.map(v=>v+'\n').join('')
}
// The first thing any answer says. Whatever comes before it was written by the login scripts of that account.
const MARK='DSLINK/1\n'
const POLLUTED='这个账户的登录脚本会向标准输出写内容，SSH 接入无法使用。请让 ~/.bashrc 等脚本只在交互登录时输出'

// Only this side of ssh's own messages is looked at. They are never shown, logged or sent anywhere.
export function reason(stderr,code){
  const s=stderr
  if(/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|no matching host key|host key is known for/i.test(s))return problem('HOST_KEY_CHANGED','这台主机的 SSH 身份与核对过的不同，已停止。请重新核对指纹')
  if(/Permission denied|Too many authentication failures|sign_and_send_pubkey|no such identity|Load key |agent refused/i.test(s))return problem('LOGIN_DENIED','登录被拒绝，请检查用户名和所选的密钥')
  if(code===255||/Could not resolve|Connection (?:refused|reset|closed|timed out)|timed out|No route to host|Network is unreachable|Broken pipe|kex_exchange|not responding/i.test(s))return problem('SSH_OFFLINE','与这台主机的网络连接已断开')
}
export function start(args,run=spawn){
  const child=run('ssh',[...args,LAUNCHER],{windowsHide:true,stdio:['pipe','pipe','pipe']})
  let stderr='',gone
  child.stdin.on('error',()=>{})
  child.stdout.on('error',()=>{})
  child.stderr.on('error',()=>{}).on('data',b=>{if(stderr.length<65536)stderr+=b})
  const exited=new Promise(resolve=>{
    child.on('error',e=>resolve(gone=e.code==='ENOENT'?problem('SSH_UNAVAILABLE','没有找到 OpenSSH 客户端。请先安装它，局域网与公网连接不受影响'):problem('SSH_OFFLINE','无法启动 SSH')))
    child.on('close',code=>resolve(gone??=reason(stderr,code)||{exit:code}))
  })
  return {child,exited}
}

/* One request on a connection of its own. `body` is a stream that follows the values, `line` sees every line of the
   answer as it comes. With `ready` the input stays open and is handed over for a conversation. Answers are short;
   anything longer, or not in this form, ends the request. */
export async function ask(args,script,values,{run,body,line,ready,signal,timeout=30000,limit=262144}={}){
  signal?.throwIfAborted()
  const {child,exited}=start(args,run),lines=[]
  let text='',size=0,begun=false,bad,settled=false
  const stop=e=>{bad??=e;child.kill()}
  const abort=()=>stop(signal.reason),timer=timeout&&setTimeout(()=>stop(problem('SSH_OFFLINE','这台主机没有及时回应')),timeout)
  signal?.addEventListener('abort',abort,{once:true})
  child.stdout.setEncoding('utf8').on('data',s=>{
    if(bad)return
    text+=s;size+=s.length
    if(size>limit)return stop(problem('BRIDGE_UNAVAILABLE','这台主机的回答不符合协议'))
    if(!begun){
      if(text.length<MARK.length&&MARK.startsWith(text))return
      if(!text.startsWith(MARK))return stop(problem('BRIDGE_UNAVAILABLE',POLLUTED,{polluted:true}))
      begun=true;text=text.slice(MARK.length)
    }
    for(let i;(i=text.indexOf('\n'))>=0;){const l=text.slice(0,i);text=text.slice(i+1);lines.push(l);line?.(l,child.stdin)}
  })
  child.stdin.write(request(script,values))
  if(body)body.on('error',e=>stop(e)).pipe(child.stdin)
  else if(ready)ready(child.stdin)
  else child.stdin.end()
  try{
    const end=await exited
    settled=true
    if(bad)throw bad
    if(end instanceof Error)throw end
    if(!begun)throw problem('HOST_UNSUPPORTED','这台主机不能运行接入所需的命令，请确认它是 Linux，且这个账户可以登录 shell')
    return {lines,exit:end.exit}
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(!settled)child.kill();body?.destroy?.()}
}

// ---- looking, without changing anything
const ENV=`LC_ALL=C PATH="$PATH:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export LC_ALL PATH
umask 077
base="$HOME/.local/share/dslink"
rt="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
echo DSLINK/1
`
export const PROBE=ENV+`p() { printf '%s\\t%s\\n' "$1" "$2"; }
p os "$(uname -s)"
p arch "$(uname -m)"
p distro "$( . /etc/os-release 2>/dev/null; printf '%s %s' "$ID" "$VERSION_ID")"
p libc "$(getconf GNU_LIBC_VERSION 2>/dev/null)"
p user "$(id -un)"
p uid "$(id -u)"
p home "$HOME"
[ -d "$HOME" ] && [ -w "$HOME" ] && [ -O "$HOME" ] && p writable 1
d="$HOME/.local/share"
[ -d "$d" ] || d="$HOME"
p free "$(df -Pk "$d" 2>/dev/null | awk 'NR==2{print $4}')"
findmnt -no OPTIONS -T "$d" 2>/dev/null | grep -q noexec && p noexec 1
for t in tar gzip awk sha256sum cat mkdir systemctl; do command -v $t >/dev/null 2>&1 || p missing $t; done
if [ -d "$rt" ] && [ -O "$rt" ]; then p runtime 1; fi
XDG_RUNTIME_DIR="$rt" systemctl --user show-environment >/dev/null 2>&1 && p manager 1
p linger "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)"
[ -L "$base" ] && p link 1
if [ -f "$base/lock/info" ] && kill -0 "$(cat "$base/lock/pid" 2>/dev/null)" 2>/dev/null; then p busy "$(head -c 512 "$base/lock/info" | tr -d '\\n\\r\\t')"; fi
for f in "$rt"/dslink/*/instance.json; do
  d="\${f%/instance.json}"
  [ -f "$f" ] && [ -O "$f" ] && [ ! -L "$d" ] && [ -S "$d/bridge.sock" ] && [ -O "$d/bridge.sock" ] && p running "$(head -c 2048 "$f" | tr -d '\\n\\r\\t')"
done
for f in "$base"/instances/*/state/install.json; do
  [ -f "$f" ] && [ -O "$f" ] && p managed "$(head -c 2048 "$f" | tr -d '\\n\\r\\t')"
done
ps -u "$(id -u)" -o args= 2>/dev/null | grep -Eq '(@deepseek-ai/[d]sh/|(^|/)[d]sh )' && p dsh 1
echo end
`
const word=(s,n=80)=>truncateChars(cleanLine(String(s??'')),n)
const version=v=>typeof v==='string'&&/^\d+\.\d+\.\d+[\w.+-]{0,40}$/.test(v)?v:undefined
const json=s=>{try{const v=JSON.parse(s);return isPlainObject(v)?v:undefined}catch{}}
export async function probe(args,options){
  const {lines}=await ask(args,PROBE,[],options),one={},many={missing:[],running:[],managed:[]}
  if(lines.at(-1)!=='end')throw problem('BRIDGE_UNAVAILABLE','这台主机的回答不完整，请重试')
  for(const l of lines.slice(0,-1)){
    const i=l.indexOf('\t'),k=l.slice(0,i),v=l.slice(i+1)
    if(Object.hasOwn(many,k)){if(many[k].length<50)many[k].push(v)}
    else one[k]??=v
  }
  const running=many.running.map(json).filter(r=>r&&r.protocol===1&&!r.hidden&&validInstance(r.instance)&&validDevice(r.device))
    .map(r=>({instance:r.instance,device:r.device,name:word(r.name,40)||'未命名设备',dsh:version(r.dsh),dslink:version(r.dslink),managed:r.managed===true}))
  const managed=many.managed.map(json).filter(r=>r&&r.schema===1&&validInstance(r.instance))
    .map(r=>({instance:r.instance,device:validDevice(r.device)?r.device:undefined,name:word(r.name,40),version:version(r.version),dsh:version(r.dsh),data:Number.isInteger(r.data)?r.data:undefined,state:word(r.state,20),digest:/^[0-9a-f]{64}$/.test(r.digest)?r.digest:undefined}))
  return {
    os:word(one.os),arch:{x86_64:'x64',aarch64:'arm64',arm64:'arm64'}[one.arch]||word(one.arch),distro:word(one.distro),libc:/^glibc (\d+\.\d+)/.exec(one.libc||'')?.[1],
    user:word(one.user),uid:Number(one.uid),home:word(one.home,300),writable:one.writable==='1',free:Number(one.free)*1024||0,noexec:one.noexec==='1',
    missing:many.missing.map(x=>word(x,20)),runtime:one.runtime==='1',manager:one.manager==='1',linger:one.linger==='yes',link:one.link==='1',
    busy:one.busy===undefined?undefined:json(one.busy)||{},running,managed,dsh:one.dsh==='1'
  }
}

// ---- the way in
/* Waits for a service that is still starting, but not for one that somebody stopped, then hands the connection to the fixed program of that instance. The
   folder has to belong to this account alone, so nobody else can stand in for the instance. */
export const BRIDGE=ENV.replace('echo DSLINK/1\n','')+`IFS= read -r id
case $id in *[!0-9a-f]*|'') exit 64;; esac
d="$rt/dslink/$id"
i=0
u="dslink-$id.service"
while [ ! -S "$d/bridge.sock" ] && [ $i -lt 50 ]; do
  sleep 0.4; i=$((i+1))
  if [ $i -ge 10 ] && [ -f "$HOME/.config/systemd/user/$u" ] && [ ! -d "$base/lock" ]; then
    case $(XDG_RUNTIME_DIR="$rt" systemctl --user is-active "$u" 2>/dev/null) in inactive|failed) break;; esac
  fi
done
if [ -L "$rt/dslink" ] || [ -L "$d" ] || [ ! -O "$rt/dslink" ] || [ ! -O "$d" ] || [ ! -O "$d/bridge.sock" ] || [ ! -O "$d/run" ] || [ "$(stat -c %a "$d" 2>/dev/null || stat -f %Lp "$d")" != 700 ]; then
  echo 'DSLINK-BRIDGE/1 unavailable'
  exit 69
fi
exec /bin/sh "$d/run"
`
const HELLO=/^DSLINK-BRIDGE\/1 ([0-9a-f]{16}) ([0-9a-f]{40})\n/
const away=()=>problem('BRIDGE_UNAVAILABLE','远端的 DSH 没有运行，或还没有允许 SSH 接入')
// Resolves once the instance itself has answered. What follows is one byte stream to it, both ways.
export async function bridge(args,instance,{run,signal,timeout=45000}={}){
  signal?.throwIfAborted()
  const {child,exited}=start(args,run)
  let abort,timer
  try{
    const ready=new Promise((resolve,reject)=>{
      let head=Buffer.alloc(0)
      abort=()=>reject(signal.reason)
      signal?.addEventListener('abort',abort,{once:true})
      timer=setTimeout(()=>reject(problem('SSH_OFFLINE','这台主机没有及时回应')),timeout)
      exited.then(end=>reject(end instanceof Error?end:away()))
      child.stdout.on('data',function read(b){
        head=Buffer.concat([head,b])
        const text=head.toString('latin1'),m=HELLO.exec(text)
        if(!m){
          if(text.startsWith('DSLINK-BRIDGE/1 unavailable\n'))return reject(away())
          const like='DSLINK-BRIDGE/1 '
          if(head.length>200||!like.startsWith(text.slice(0,like.length)))reject(problem('BRIDGE_UNAVAILABLE',POLLUTED,{polluted:true}))
          return
        }
        child.stdout.off('data',read).pause()
        resolve({instance:m[1],device:m[2],rest:head.subarray(m[0].length)})
      })
    })
    child.stdin.write(request(BRIDGE,[instance]))
    const hello=await ready
    if(hello.instance!==instance)throw problem('PEER_CHANGED','这台主机上的 DSH 实例与登记的不同，已停止。请重新检查环境')
    return {...hello,exited,channel:duplex(child,hello.rest)}
  }catch(e){child.kill();throw e}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
}
function duplex(child,rest){
  const channel=new Duplex({
    read(){child.stdout.resume()},
    write(chunk,_,done){child.stdin.write(chunk,done)},
    final(done){child.stdin.end(done)},
    destroy(e,done){child.kill();done(e)}
  })
  channel.on('error',()=>{})
  if(rest.length)channel.push(rest)
  child.stdout.on('data',b=>{if(!channel.push(b))child.stdout.pause()}).on('end',()=>channel.push(null))
  child.on('close',()=>channel.destroy())
  return channel
}

// ---- bringing a package over
// Says how much of it is already there, whole and checked, or in part from an earlier attempt of this device.
export const OFFER=ENV+`IFS= read -r digest
IFS= read -r size
IFS= read -r from
case "$digest$size$from" in *[!0-9a-f]*) exit 64;; esac
if [ -L "$base" ] || [ -L "$base/packages" ]; then echo refused; exit 0; fi
mkdir -p "$base/packages" && chmod 700 "$base" "$base/packages" || { echo refused; exit 0; }
f="$base/packages/$digest.tar.gz"
if [ -f "$f" ]; then
  if [ "$(sha256sum "$f" | cut -c1-64)" = "$digest" ]; then echo have; exit 0; fi
  rm -f "$f"
fi
f="$base/packages/$digest.$from.part"
[ -L "$f" ] && rm -f "$f"
n=0
[ -f "$f" ] && n=$(wc -c <"$f")
if [ "$n" -gt "$size" ]; then rm -f "$f"; n=0; fi
echo "at $((n))"
`
export const RECEIVE=ENV+`IFS= read -r digest
IFS= read -r size
IFS= read -r from
IFS= read -r at
case "$digest$size$from$at" in *[!0-9a-f]*) exit 64;; esac
f="$base/packages/$digest.$from.part"
n=0
[ -f "$f" ] && [ ! -L "$f" ] && n=$(wc -c <"$f")
[ "$((n))" = "$at" ] || { echo moved; exit 0; }
cat >>"$f" || { echo full; exit 0; }
n=$(wc -c <"$f")
[ "$((n))" = "$size" ] || { echo "at $((n))"; exit 0; }
if [ "$(sha256sum "$f" | cut -c1-64)" != "$digest" ]; then rm -f "$f"; echo corrupt; exit 0; fi
mv "$f" "$base/packages/$digest.tar.gz" && echo have
`
export const DISCARD=ENV+`IFS= read -r digest
IFS= read -r from
case "$digest$from" in *[!0-9a-f]*) exit 64;; esac
rm -f "$base/packages/$digest.$from.part" "$base/packages/$digest.tar.gz"
echo done
`
/* Unpacks a package that is already checked, into a new folder of this operation, after looking at every name in it.
   Then the program inside takes over this connection: it reads one line of JSON and answers in lines of JSON. */
export const UNPACK=ENV+`IFS= read -r digest
IFS= read -r op
IFS= read -r files
IFS= read -r bytes
case "$digest$op$files$bytes" in *[!0-9a-f]*) exit 64;; esac
f="$base/packages/$digest.tar.gz"
s="$base/staging/$op"
no() { rm -rf "$s"; printf '{"error":"%s"}\\n' "$1"; exit 0; }
[ -L "$base" ] || [ -L "$base/staging" ] && no refused
[ "$(sha256sum "$f" 2>/dev/null | cut -c1-64)" = "$digest" ] || no corrupt
echo '{"stage":"unpack"}'
tar -tvzf "$f" --numeric-owner --quoting-style=escape | awk -v files="$files" -v bytes="$bytes" '
  { t=substr($1,1,1); p=$0; sub(/^[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ /,"",p); n++; b+=$3
    if((t!="-" && t!="d") || p ~ /^\\// || p ~ /(^|\\/)\\.\\.(\\/|$)/ || p ~ /\\\\/ || n>files || b>bytes) { bad=1; exit } }
  END { exit (bad || !n) ? 1 : 0 }' || no archive
mkdir -p "$base/staging" && mkdir "$s" || no refused
tar -xzf "$f" -C "$s" --no-same-owner --no-same-permissions || no space
[ -x "$s/node/bin/node" ] && [ -f "$s/host/host.mjs" ] || no archive
exec "$s/node/bin/node" "$s/host/host.mjs"
`
// The same program, of an instance that is already installed.
export const MANAGE=ENV+`IFS= read -r id
case $id in *[!0-9a-f]*|'') exit 64;; esac
d="$base/instances/$id"
if [ -L "$base" ] || [ -L "$d" ] || [ ! -O "$d" ] || [ ! -x "$d/current/node/bin/node" ]; then echo '{"error":"absent"}'; exit 0; fi
exec "$d/current/node/bin/node" "$d/current/host/host.mjs"
`
