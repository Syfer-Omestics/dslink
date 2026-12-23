import dgram from 'node:dgram'
import os from 'node:os'
import {validDevice} from './identity.js'
import {isPlainObject} from './text.js'
// Finds local servers by multicast, with subnet broadcast for access points that drop it.
// Announcements are hints. A connection is accepted only after TLS proves the id.
const GROUP='239.255.76.54'
// Point-to-point tunnels and the 198.18.0.0/15 range used by proxy apps lead to no neighbours.
export const lanInterfaces=()=>Object.values(os.networkInterfaces()).flat()
  .filter(i=>i.family==='IPv4'&&!i.internal&&i.netmask!=='255.255.255.255'&&!/^198\.1[89]\./.test(i.address))
function broadcast({address,netmask}){
  const mask=netmask.split('.')
  return address.split('.').map((n,i)=>n&mask[i]|~mask[i]&255).join('.')
}
export function discovery({port,interfaces,beacon,found}){
  const senders=new Map()
  let answered=0,reply,closed=false
  const receiver=dgram.createSocket({type:'udp4',reuseAddr:true})
  function send(message){
    const data=Buffer.from(JSON.stringify({dslink:1,...message}))
    for(const s of senders.values())if(s.ready)for(const to of [GROUP,s.broadcast])s.socket.send(data,port,to,()=>{})
  }
  function announce(){const b=beacon();if(b)send(b)}
  // Interfaces come and go with Wi-Fi, docks and VPNs.
  function refresh(){
    if(closed)return
    const now=new Map(interfaces().map(i=>[i.address,i]))
    for(const [address,s] of senders)if(!now.has(address)){senders.delete(address);s.socket.close()}
    for(const [address,i] of now)if(!senders.has(address)){
      const s={socket:dgram.createSocket('udp4'),broadcast:broadcast(i)}
      senders.set(address,s)
      s.socket.on('error',()=>{if(senders.get(address)===s){senders.delete(address);s.socket.close()}})
      s.socket.bind(0,address,()=>{
        try{
          s.socket.setMulticastInterface(address)
          s.socket.setBroadcast(true)
          s.ready=true
        }catch{}
        try{receiver.addMembership(GROUP,address)}catch{}
        announce()
        if(!beacon())send({ask:true})
      })
    }
  }
  receiver.on('error',()=>{}).on('message',(data,from)=>{
    let m
    try{m=data.length<=1024&&JSON.parse(data)}catch{return}
    if(!isPlainObject(m)||m.dslink!==1)return
    if(m.ask===true){
      // Several devices asking at once share one reply.
      reply??=setTimeout(()=>{reply=undefined;answered=Date.now();announce()},Math.max(0,answered+500-Date.now()))
    }else if(validDevice(m.id)&&Number.isSafeInteger(m.boot)&&(m.bye===true||Number.isInteger(m.port)&&m.port>0&&m.port<65536))found(m,from.address)
  }).bind({port,exclusive:false},refresh)
  const timers=[setInterval(announce,5000).unref(),setInterval(refresh,10000).unref()]
  return {
    announce,send,
    close(){
      closed=true
      timers.forEach(clearInterval);clearTimeout(reply)
      receiver.close()
      // Lets a final announcement leave before the sockets go.
      setTimeout(()=>{for(const s of senders.values())s.socket.close();senders.clear()},100)
    }
  }
}
