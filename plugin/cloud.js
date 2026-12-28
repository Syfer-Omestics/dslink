import {spawn} from 'node:child_process'
import {validId,validAllow,wire} from '../server/wire.js'
import {uplink} from './uplink.js'
// The connection to a server on the internet, through its SSH service.
export function cloud(config,{key,allow,changed,incoming,name}){
  const {alias}=config
  if(!validId(alias)||!validAllow(config.allow||[]))throw Error('请检查 SSH 别名及设备白名单')
  let child,up,retry,stopped=false,failures=0,error=''
  function connect(){
    if(stopped)return
    const args=['-T','-C','-o','BatchMode=yes','-o','ClearAllForwardings=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2']
    if(config.args)args.push(...config.args)
    else{
      args.push('-o','StrictHostKeyChecking=yes')
      if(config.sshConfig)args.push('-F',config.sshConfig)
      args.push('--',alias)
    }
    const current=child=spawn('ssh',args,{windowsHide:true})
    current.stderr.on('data',b=>{
      const s=b.toString()
      if(/permission denied/i.test(s))error='等待服务端登记公钥'
      else if(/host key verification|identification has changed/i.test(s))error='主机指纹验证失败，请核对服务端身份'
      else if(!/Permanently added/.test(s))error='SSH 连接失败，请检查地址和网络'
    })
    function offline(){
      if(child!==current)return
      child=null;current.kill()
      if(up.state())error='与服务端的连接已断开，正在重连'
      up.close()
      changed()
      // Slow down after five minutes, so a forgotten device does not look like a brute-force attempt.
      if(!stopped)retry=setTimeout(connect,++failures<60?5000:30000).unref()
    }
    current.on('error',()=>{error='无法启动 SSH，请检查 OpenSSH 客户端';offline()}).on('exit',offline)
    const send=wire(current.stdout,current.stdin,m=>{
      if(m.op==='busy')error='这台设备已有一个连接在线，旧连接失效后会自动恢复'
      else{
        if(m.op==='list'){error='';failures=0}
        up.receive(m)
      }
    },offline)
    up=uplink(send,{key,allow,changed,incoming,name})
  }
  connect()
  return {
    state:()=>up.state(),error:()=>error,publish:()=>up.publish(),open:to=>up.open(to),
    close(){stopped=true;clearTimeout(retry);child?.kill();up.close()}
  }
}
