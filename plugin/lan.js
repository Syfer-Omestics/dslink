import tls from 'node:tls'
import {BlockList,isIP} from 'node:net'
import {createHmac,randomInt,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {join as path} from 'node:path'
import {wire} from '../server/wire.js'
import {createRelay} from '../server/relay.js'
import {ALPHABET,safetyCode,validDevice} from './identity.js'
import {discovery,lanInterfaces} from './discovery.js'
import {fail,peerId,secureClient,tlsOptions} from './tunnel.js'
import {MEMBER_LIMIT,admit,deviceName,expel,mergeMembers,rename,validMembers} from './roster.js'
import {isPlainObject} from './text.js'
import {uplink} from './uplink.js'
/* The local network. Any member can run a server, and every member connects to every server it can
   find, so the network is the union of all servers. There is no leader to elect: servers are
   interchangeable switches, the member list merges without conflicts (roster.js), and a device seen
   through several servers is still one device because its id is its key (link.js picks the route). */
export const LAN_PORT=47654
const ALPN='dslink-lan/1',PAIRING_MS=600000,FRESH_MS=20000
const stretch=promisify(scrypt)
const reasons={
  code:'配对码不正确',expired:'配对码已过期，请在对方电脑上重新生成',removed:'本机已被移出这个局域网网络，需要重新配对',
  busy:'这台设备已有一个连接在线，旧连接失效后会自动恢复',later:'对方正忙，请稍后重试',full:'对方网络的设备数量已达上限'
}
// Lets the last message out, without waiting for a device that is no longer there.
const hangUp=socket=>{socket.end();setTimeout(()=>socket.destroy(),2000).unref()}
export const plainCode=code=>String(code||'').toUpperCase().replace(/[^A-Z0-9]/g,'')
// Bound to this TLS connection, so a proof captured or relayed by someone in the middle is useless.
export const pairingKey=(code,socket)=>stretch(plainCode(code),socket.exportKeyingMaterial(32,'EXPORTER-dslink-pairing',Buffer.alloc(0)),32,{N:32768,maxmem:67108864})
export const prove=(key,side,client,server)=>createHmac('sha256',key).update([side,client,server].join('|')).digest('hex')
const same=(a,b)=>typeof a==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
export function lanAddress(value,port=LAN_PORT){
  const m=/^(\[[0-9a-f:]+\]|[a-z0-9][a-z0-9.-]{0,252})(?::(\d{1,5}))?$/i.exec(String(value||'').trim())
  if(!m||Number(m[2])>65535||Number(m[2])===0)throw fail('请填写对方显示的局域网地址，例如 192.168.1.5')
  return {host:m[1].replace(/[\[\]]/g,''),port:Number(m[2]||port)}
}
const validAddress=a=>{try{return typeof a==='string'&&a.length<80&&!!isIP(lanAddress(a).host)}catch{return false}}
// Local servers never answer the public internet, even on a machine with a public address.
function neighbour(address,interfaces){
  const list=new BlockList(),v4=/^::ffff:([\d.]+)$/i.exec(address||'')?.[1]
  for(const [net,bits] of [['10.0.0.0',8],['172.16.0.0',12],['192.168.0.0',16],['169.254.0.0',16],['100.64.0.0',10],['127.0.0.0',8]])list.addSubnet(net,bits,'ipv4')
  for(const [net,bits] of [['fc00::',7],['fe80::',10],['::1',128]])list.addSubnet(net,bits,'ipv6')
  for(const i of interfaces())if(i.cidr)list.addSubnet(i.address,Number(i.cidr.split('/')[1]),'ipv4')
  const ip=v4||(address||'').split('%')[0]
  return !!isIP(ip)&&list.check(ip,isIP(ip)===6?'ipv6':'ipv4')
}

export function createLan({dir,me,name,port=LAN_PORT,interfaces=lanInterfaces,changed=()=>{},incoming}){
  const file=path(dir,'lan.json'),boot=Date.now()*1000+randomInt(1000)
  const links=new Map(),guests=new Set(),nearby=new Map(),tries=new Map()
  let local,radio,pairing,verifying=0,searching=0,yielded=0,notice='',closed=false
  name=deviceName(name)
  const alone=()=>({serve:false,members:admit({},me.id,name),servers:{}})
  let state=load()
  function load(){
    let saved
    try{saved=JSON.parse(readFileSync(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
    if(!saved)return alone()
    if(!validMembers(saved.members)||!saved.members[me.id]||saved.members[me.id].gone)throw Error('invalid lan.json')
    const servers=Object.fromEntries(Object.entries(saved.servers||{}).filter(([id,l])=>validDevice(id)&&Array.isArray(l)&&l.every(validAddress)))
    const members=saved.members[me.id].name===name?saved.members:rename(saved.members,me.id,name)
    return {serve:saved.serve===true,members,servers}
  }
  function save(){
    mkdirSync(dir,{recursive:true,mode:0o700})
    writeFileSync(file+'.new',JSON.stringify(state,null,2),{mode:0o600})
    renameSync(file+'.new',file)
  }
  const trusts=id=>id!==me.id&&!!state.members[id]&&!state.members[id].gone
  const mates=()=>Object.keys(state.members).filter(trusts)
  const active=()=>!closed&&(state.serve||mates().length>0||Date.now()<searching)
  const everyone=()=>[...links.values(),...guests]
  const tell=message=>{for(const l of everyone())l.send(message)}

  // ---- membership
  function adopt(members){
    state.members=members
    for(const id of Object.keys(state.servers))if(!trusts(id))delete state.servers[id]
    save()
    // Removed devices hear about it first, then lose the connection.
    tell({op:'members',members})
    for(const l of everyone())if(!trusts(l.id))l.close()
    changed();sync()
  }
  function merge(list){
    const next=mergeMembers(state.members,list)
    if(!next)return
    if(next[me.id].gone)return reset(reasons.removed)
    adopt(next)
  }
  function reset(why=''){
    notice=why
    state=alone();pairing=undefined;searching=0
    save()
    for(const l of everyone())l.close()
    tries.clear();nearby.clear()
    changed();sync()
  }
  const servers=()=>Object.fromEntries([...links.values()].filter(l=>validAddress(l.address)).map(l=>[l.id,[l.address]]))
  function remember(id,addresses){
    const next=[...new Set([...addresses,...(state.servers[id]||[])])].slice(0,6)
    if(JSON.stringify(next)===JSON.stringify(state.servers[id]))return
    state.servers[id]=next
    save()
  }
  // Messages between members that are not for the relay. Only called for authenticated members.
  function control(m){
    if(m.op==='members'){merge(m.members);return true}
    if(m.op==='servers'){
      // Learning servers from each other covers devices whose Wi-Fi drops multicast.
      if(isPlainObject(m.servers))for(const [id,list] of Object.entries(m.servers).slice(0,64))
        if(trusts(id)&&Array.isArray(list)&&list.length<=6&&list.every(validAddress)&&!links.has(id)){
          const known=state.servers[id]||[],fresh=list.filter(a=>!known.includes(a))
          if(fresh.length)remember(id,[...known,...fresh].slice(-6))
        }
      return true
    }
  }

  // ---- this device as a server
  function greet(socket){
    const id=peerId(socket,ALPN),{relay}=local
    socket.on('error',()=>socket.destroy())
    if(!id||id===me.id)return socket.destroy()
    socket.setNoDelay(true).setKeepAlive(true,10000)
    let guest,checking=false
    const timer=setTimeout(()=>{if(!guest)socket.destroy()},30000).unref()
    function deny(reason){
      const entry=state.members[id]
      send({op:'denied',reason:reason||(entry?.gone?'removed':'unknown'),members:entry?.gone&&reason!=='code'?{[id]:entry}:{}})
      hangUp(socket)
    }
    function welcome(proof){
      if(relay.busy(id))return deny('busy')
      guest={id,send,close:()=>{guest.peer?.leave();hangUp(socket)}}
      guests.add(guest)
      send({op:'welcome',proof,members:state.members,servers:servers()})
      guest.peer=relay.join(id,'owner',send,()=>hangUp(socket))
    }
    async function pair(m){
      if(!pairing||Date.now()>pairing.until)return deny('expired')
      if(!state.members[id]&&Object.keys(state.members).length>=MEMBER_LIMIT)return deny('full')
      if(verifying>=4)return deny('later') // each check costs 32 MB on purpose
      const now=pairing
      verifying++
      const key=await pairingKey(now.code,socket).finally(()=>{verifying--})
      if(!same(m.proof,prove(key,'client',id,me.id))){
        if(++now.failures>=20&&pairing===now)pairing=undefined
        return deny('code')
      }
      // Checking took a moment. The device may have gone, the code been replaced or the server turned off.
      if(socket.destroyed)return
      if(pairing!==now||local?.relay!==relay)return deny('expired')
      state.members=admit(state.members,id,deviceName(m.name))
      welcome(prove(key,'server',id,me.id))
      adopt(state.members)
    }
    const send=wire(socket,socket,m=>{
      if(guest)return control(m)||guest.peer.receive(m)
      if(checking)return
      if(m.op==='hello')return trusts(id)?welcome():deny()
      if(m.op!=='pair')return socket.destroy()
      checking=true
      pair(m).catch(()=>socket.destroy()).finally(()=>{checking=false})
    },()=>{
      clearTimeout(timer)
      if(guest){guests.delete(guest);guest.peer?.leave()}
      socket.destroy()
    })
  }
  function startServer(){
    const relay=createRelay(),server=tls.createServer({...tlsOptions(me,ALPN),handshakeTimeout:10000})
    const mine=local={relay,server,port:0}
    let peer
    // The server's own device joins its relay like any other, without a socket.
    mine.up=uplink(m=>queueMicrotask(()=>peer.receive(m)),{key:me.id,allow:()=>['*'],changed,incoming})
    peer=relay.join(me.id,'owner',m=>queueMicrotask(()=>mine.up.receive(m)),()=>{})
    server.maxConnections=256
    server.on('connection',raw=>{if(!neighbour(raw.remoteAddress,interfaces))raw.destroy()})
      .on('secureConnection',socket=>local===mine?greet(socket):socket.destroy())
      .on('tlsClientError',(e,socket)=>socket.destroy())
      .on('error',e=>{
        if(local!==mine)return
        // Another program, or a second DSH on this computer, may hold the usual port.
        if(e.code==='EADDRINUSE'&&!mine.retried){mine.retried=true;return server.listen(0)}
        notice='无法开启本地服务端：'+(e.code||'未知错误')
        stopServer()
      })
      .on('listening',()=>{if(local===mine){mine.port=server.address().port;radio?.announce();changed()}})
      .listen(port)
  }
  function stopServer(){
    if(!local)return
    radio?.send({id:me.id,boot,bye:true})
    const {relay,server,up}=local
    local=undefined
    for(const g of [...guests])g.close()
    up.close();relay.close();server.close()
    changed()
  }

  // ---- this device as a client
  async function connect(address,{expect,code}={}){
    const {socket,id}=await secureClient(lanAddress(address,port),me,ALPN,8000)
    const refuse=(...why)=>{socket.destroy();throw fail(...why)}
    if(id===me.id)refuse('这是本机的地址')
    if(expect&&id!==expect)refuse('对方身份与发现的设备不一致','identity')
    if(!code&&!trusts(id))refuse('需要配对码','code')
    socket.setNoDelay(true).setKeepAlive(true,10000)
    const key=code&&await pairingKey(code,socket)
    if(socket.destroyed)refuse('连接已断开，请重试','offline')
    return new Promise((resolve,reject)=>{
      let link
      const timer=setTimeout(()=>{socket.destroy();reject(fail('对方没有回应，请重试','offline'))},20000)
      const send=wire(socket,socket,m=>{
        if(link)return control(m)||link.up.receive(m)
        if(m.op==='denied'){
          reject(fail(reasons[m.reason]||'对方拒绝了连接',m.reason))
          if(!code)merge(m.members)
          return socket.destroy()
        }
        if(m.op!=='welcome'||!validMembers(m.members)||code&&!same(m.proof,prove(key,'server',me.id,id))){
          reject(fail('对方无法证明知道配对码，已中止','identity'))
          return socket.destroy()
        }
        // This device may have left the network, or removed the other one, while waiting for the reply.
        if(!code&&!trusts(id)){reject(fail('已退出这个网络','code'));return socket.destroy()}
        clearTimeout(timer)
        links.get(id)?.close()
        link={id,address,send,close:()=>hangUp(socket),up:uplink(send,{key:me.id,allow:()=>['*'],changed,incoming})}
        links.set(id,link)
        remember(id,validAddress(address)?[address]:[])
        if(code){
          // Pairing also undoes an earlier removal on either side, then joins the two member lists.
          notice=''
          state.members=admit(state.members,id,m.members[id]?.name||deviceName())
          adopt(mergeMembers(state.members,m.members)||state.members)
        }else{
          merge(m.members)
          send({op:'members',members:state.members})
        }
        control({op:'servers',servers:m.servers})
        tell({op:'servers',servers:servers()})
        changed()
        resolve(id)
      },()=>{
        clearTimeout(timer)
        socket.destroy()
        reject(fail('连接已断开，请重试','offline'))
        if(!link)return
        link.up.close()
        if(links.get(id)===link)links.delete(id)
        changed()
      })
      send(code?{op:'pair',proof:prove(key,'client',me.id,id),name}:{op:'hello'})
    })
  }
  const fresh=id=>{const n=nearby.get(id);return n?[...n.addresses.keys()].reverse():[]}
  async function reach(id){
    const t=tries.get(id)||{next:0,wait:0,turn:0}
    tries.set(id,t)
    if(t.busy||links.has(id)||Date.now()<t.next)return
    const list=[...new Set([...fresh(id),...(state.servers[id]||[])])]
    if(!list.length)return
    t.busy=true
    try{
      await connect(list[t.turn++%list.length],{expect:id})
      t.wait=0;t.turn=0
    }catch{t.wait=Math.min(nearby.has(id)?5000:30000,t.wait*2||1000)}
    t.busy=false
    t.next=Date.now()+t.wait
  }

  // ---- discovery
  function heard(m,host){
    if(m.id===me.id){
      // The same identity elsewhere: a second DSH of this user, or a copied settings folder.
      // The one that started first keeps the server.
      if(m.boot!==boot&&!m.bye&&m.boot<boot&&state.serve){
        if(!yielded)notice='另一个 DSH 正在用同一身份提供本地服务端，这里已自动让出'
        yielded=Date.now()
        sync()
      }else if(m.boot>boot&&!m.bye)radio?.announce()
      return
    }
    if(m.bye){if(nearby.get(m.id)?.boot===m.boot)nearby.delete(m.id);return changed()}
    let n=nearby.get(m.id)
    if(!n||n.boot!==m.boot){
      if(!n&&nearby.size>=128)return
      n={addresses:new Map()}
      nearby.set(m.id,n)
      // It has just started, so earlier failures no longer count.
      const t=tries.get(m.id)
      if(t)t.next=t.wait=t.turn=0
    }
    const address=host+':'+m.port
    n.boot=m.boot;n.name=deviceName(m.name);n.seen=Date.now()
    n.addresses.delete(address);n.addresses.set(address,Date.now())
    if(trusts(m.id))reach(m.id)
  }
  // Brings what is running in line with the settings. Safe to call at any time.
  let asked=0
  function sync(){
    if(yielded&&Date.now()-yielded>FRESH_MS){yielded=0;notice=''}
    if(state.serve&&!yielded&&!closed){if(!local)startServer()}
    else stopServer()
    if(!state.serve||pairing&&Date.now()>pairing.until)pairing=undefined
    if(active()){
      radio??=discovery({port,interfaces,found:heard,beacon:()=>local?.port&&{id:me.id,boot,name,port:local.port}})
      if(Date.now()-asked>(Date.now()<searching?3000:15000)){asked=Date.now();radio.send({ask:true})}
    }else{radio?.close();radio=undefined}
    for(const [id,n] of nearby){
      for(const [a,t] of n.addresses)if(Date.now()-t>FRESH_MS)n.addresses.delete(a)
      if(!n.addresses.size)nearby.delete(id)
    }
    if(active())for(const id of new Set([...nearby.keys(),...Object.keys(state.servers)]))if(trusts(id))reach(id)
  }
  const timer=setInterval(sync,2000).unref()
  sync()

  function newCode(){
    pairing={code:Array.from({length:8},()=>ALPHABET[randomInt(32)]).join(''),until:Date.now()+PAIRING_MS,failures:0}
  }
  function routes(){
    const out=[]
    for(const [server,up] of [...(local?[[me.id,local.up]]:[]),...[...links.values()].map(l=>[l.id,l.up])])
      for(const id of up.state()?.hosts||[])if(trusts(id))
        out.push({key:server+'|'+id,kind:'lan',id,name:state.members[id].name,rank:server===me.id||server===id?0:1,open:()=>up.open(id),
          verify(actual){if(actual!==id)throw fail('对方身份不匹配，已拒绝连接','identity')}})
    return out
  }
  return {
    trusts,routes,
    name:id=>state.members[id]?.name,
    port:()=>local?.port,
    serve(on){
      notice='';yielded=0
      state.serve=!!on
      save()
      if(on)newCode()
      sync()
    },
    newCode(){if(state.serve)newCode()},
    find(){searching=Date.now()+120000;asked=0;sync()},
    // target is a device found nearby, or an address typed by hand.
    async join(target,code){
      if(plainCode(code).length!==8)throw fail('请填写对方电脑上显示的 8 位配对码')
      const list=validDevice(target)?fresh(target):[target]
      if(!list.length)throw fail('对方已不在线，请重新查找')
      let error
      for(const address of list.slice(0,4))
        try{return await connect(address,{expect:validDevice(target)?target:undefined,code})}
        catch(e){error=e;if(e.code!=='offline')break}
      throw error
    },
    // Every member hears about it, also those that are away now, as soon as they meet one that knows.
    rename(next){
      next=deviceName(next)
      if(next===name)return
      name=next
      adopt(rename(state.members,me.id,name))
      radio?.announce()
    },
    remove(id){if(trusts(id))adopt(expel(state.members,id))},
    leave(){
      tell({op:'members',members:expel(state.members,me.id)})
      reset()
    },
    status(){
      const online=new Set(routes().map(r=>r.id)),label=id=>state.members[id]?.name
      return {
        serve:state.serve,running:!!local?.port,name,code:safetyCode(me.id),notice,searching:Date.now()<searching,
        pairing:pairing&&local?.port?{code:pairing.code.replace(/^(.{4})/,'$1-'),until:pairing.until}:undefined,
        addresses:local?.port?interfaces().map(i=>i.address+(local.port===LAN_PORT?'':':'+local.port)):[],
        servers:[...(local?.port?[{id:me.id,name,self:true}]:[]),...[...links.keys()].map(id=>({id,name:label(id)}))],
        nearby:[...nearby].filter(([id])=>!trusts(id)).map(([id,n])=>({id,name:n.name,code:safetyCode(id)})),
        members:mates().map(id=>({id,name:label(id),code:safetyCode(id),online:online.has(id)}))
      }
    },
    close(){
      closed=true
      clearInterval(timer)
      stopServer()
      radio?.close()
      for(const l of links.values())l.close()
    }
  }
}
