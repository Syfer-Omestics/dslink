import {spawn} from 'node:child_process'
import {Duplex} from 'node:stream'
import {connect} from 'node:net'
import {wire,transmit,validId,validAllow,permits} from './wire.js'
import {readCatalog} from './catalog.js'
import {gateway} from './gateway.js'

export function relay(config,localPort,onLeave=()=>{}) {
  const {alias}=config
  let allow=config.allow||[]
  if(!validId(alias)||!validAllow(allow)) throw Error('请检查 SSH 别名及设备白名单')
  const streams=new Map(), inbound=new Map(), views=new Map()
  let state={hosts:[],online:[]}, sharing=config.share===true, child, stopped=false, retry, beat, failures=0, send, error=''
  function publish(){if(state.self)send({op:'publish',allow:sharing?allow:[]})}
  function forget(target) {
    const view=views.get(target)
    views.delete(target)
    view?.then(v=>v.close(),()=>{})
  }
  function track(id,s,owner) {
    streams.set(id,s)
    if(owner) inbound.set(id,owner)
    s.on('error',()=>s.destroy()).on('close',()=>{
      if (streams.get(id)===s) {streams.delete(id);send({op:'close',id})}
      if(inbound.delete(id) && ![...inbound.values()].includes(owner)) onLeave(owner)
    })
    return s
  }
  function dial(to,id) {
    const out=send
    const s=new Duplex({
      read(){}, write(chunk,_,done){transmit(out,id,chunk);done()},
      final(done){done()}
    })
    s.setTimeout=s.setNoDelay=s.setKeepAlive=()=>s
    track(id,s)
    out({op:'open',to,id})
    return s
  }
  function receive(m){
    const {id,op}=m
    if(op==='list'){
      const first=!state.self
      state=m; error=''; failures=0
      if(m.beat&&!beat)beat=setInterval(()=>send({op:'ping'}),15000).unref()
      for(const to of views.keys()) if(!state.hosts.includes(to)) forget(to)
      if(first){publish();if(m.beat)send({op:'ping'})}
      return
    }
    if(op==='busy'){error='这台设备已有一个连接在线，旧连接失效后会自动恢复';return}
    if(op==='incoming'){
      if(!sharing||!permits(allow,m.from)||streams.has(id))return send({op:'close',id})
      const out=send
      const s=track(id,connect({host:'127.0.0.1',port:localPort()}),m.from)
      s.on('data',c=>transmit(out,id,c))
      return
    }
    const s=streams.get(id)
    if(!s)return
    if(op==='close'){
      streams.delete(id)
      if(inbound.has(id))s.destroy()
      else {s.push(null);s.resume()}
    } else if(op==='data'){
      const buf=Buffer.from(m.body,'base64')
      if(Math.max(s.writableLength,s.readableLength)>8388608)return s.destroy()
      if(inbound.has(id))s.write(buf)
      else s.push(buf)
    }
  }
  function connectHub(){
    if(stopped)return
    const args=['-T','-C','-o','BatchMode=yes','-o','ClearAllForwardings=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2']
    if(config.args)args.push(...config.args)
    else{
      args.push('-o','StrictHostKeyChecking=yes')
      if(config.sshConfig)args.push('-F',config.sshConfig)
      args.push('--',alias)
    }
    child=spawn('ssh',args,{windowsHide:true})
    const current=child
    child.stderr.on('data',b=>{
      const s=b.toString()
      if(/permission denied/i.test(s))error='等待服务端登记公钥'
      else if(/host key verification|identification has changed/i.test(s))error='主机指纹验证失败，请核对服务端身份'
      else if(!/Permanently added/.test(s))error='SSH 连接失败，请检查地址和网络'
    })
    function offline(){
      if(child!==current)return
      child=null;current.kill()
      clearInterval(beat);beat=null
      if(state.self)error='与服务端的连接已断开，正在重连'
      state={hosts:[],online:[]}
      for(const to of views.keys())forget(to)
      for(const s of streams.values())s.destroy()
      streams.clear()
      // Slow down after five minutes, so a forgotten device does not look like a brute-force attempt.
      if(!stopped)retry=setTimeout(connectHub,++failures<60?5000:30000).unref()
    }
    child.on('error',()=>{error='无法启动 SSH，请检查 OpenSSH 客户端';offline()}).on('exit',offline)
    send=wire(child.stdout,child.stdin,receive,offline)
  }
  connectHub()
  return {
    status:()=>({...state,error,sharing,allow,active:[...new Set(inbound.values())],opened:[...views.keys()]}),
    source:id=>sharing && inbound.get(id),
    updateAllow(ids){
      if(validAllow(ids)&&JSON.stringify(ids)!==JSON.stringify(allow)){allow=ids;publish()}
    },
    share(enabled){
      sharing=enabled
      if(!enabled)for(const id of inbound.keys())streams.get(id)?.destroy()
      publish()
    },
    async catalog(to) {
      if(!state.hosts.includes(to))throw Error('offline')
      return readCatalog(id=>dial(to,id))
    },
    async open(to,parent){
      if(!state.hosts.includes(to))throw Error('设备离线或尚未授权')
      if(!views.has(to))views.set(to,gateway(id=>dial(to,id),parent))
      return (await views.get(to)).link()
    },
    forget,
    close(){stopped=true;clearTimeout(retry);child?.kill()}
  }
}
