import {validAllow,permits,plainName} from './wire.js'
// Switches opaque channels between connected devices. Nothing is written to disk and there are no
// keys here: devices speak TLS with each other inside a channel, and anything else is refused.
const encrypted=body=>body.startsWith('FgM') // base64 of 16 03, a TLS handshake record
export const validKey=key=>typeof key==='string'&&/^[0-9a-f]{40}$/.test(key)
export function createRelay(log=()=>{}){
  const peers=new Map(),channels=new Map()
  // The last name each device gave itself. Labels for people only, and gone with this process.
  const named=new Map(),nameOf=p=>named.get(p.id)||p.label
  function list(){
    const all=[...peers.values()]
    for(const p of all){
      const owner=p.role==='owner',others=owner?all.filter(t=>t!==p):[]
      p.send({op:'list',beat:true,self:p.id,label:p.label,role:p.role,
        hosts:others.filter(t=>permits(t.allow,p.id)).map(t=>t.id),
        online:owner?all.map(t=>t.id):[],
        clients:others.filter(t=>t.role==='owner').map(t=>t.id),
        names:Object.fromEntries(others.filter(nameOf).map(t=>[t.id,nameOf(t)])),
        // Only a hint for display. Devices prove their identity to each other in the TLS handshake.
        keys:Object.fromEntries(others.filter(t=>t.key).map(t=>[t.id,t.key]))})
    }
  }
  function cut(id,pair,except){
    channels.delete(id)
    for(const q of [pair.from,pair.to])if(q!==except)q.send({op:'close',id})
  }
  function drop(p){
    p.close()
    if(peers.get(p.id)!==p)return
    peers.delete(p.id)
    for(const [id,pair] of channels)if(pair.from===p||pair.to===p)cut(id,pair,p)
    log('offline',p.id)
    list()
  }
  function receive(p,m){
    if(peers.get(p.id)!==p)return
    if(m.op==='ping'){p.beat=Date.now();return}
    if(m.op==='publish'){
      if(!validAllow(m.allow))return drop(p)
      p.allow=m.allow
      p.key=validKey(m.key)?m.key:undefined
      const name=plainName(m.name)
      if(name)named.set(p.id,name)
      else named.delete(p.id)
      for(const [id,pair] of channels)if(pair.to===p&&!permits(p.allow,pair.from.id))cut(id,pair)
      return list()
    }
    if(!/^[0-9a-f]{32}$/.test(m.id))return drop(p)
    if(m.op==='open'){
      const to=peers.get(m.to)
      if(p.role!=='owner'||!to||to===p||!permits(to.allow,p.id)||channels.has(m.id)||channels.size>=1024)
        return p.send({op:'close',id:m.id})
      channels.set(m.id,{from:p,to})
      return to.send({op:'incoming',id:m.id,from:p.id})
    }
    const pair=channels.get(m.id)
    if(pair?.from!==p&&pair?.to!==p)return
    if(m.op==='close')return cut(m.id,pair,p)
    if(m.op!=='data'||typeof m.body!=='string')return drop(p)
    if(!pair.secure&&!(pair.secure=p===pair.from&&encrypted(m.body)))return cut(m.id,pair)
    ;(pair.from===p?pair.to:pair.from).send({op:'data',id:m.id,body:m.body})
  }
  // Clients that announce a heartbeat are released soon after sleep or a network change.
  const timer=setInterval(()=>{
    for(const p of peers.values())if(p.beat&&Date.now()-p.beat>40000)drop(p)
  },10000)
  // One connection per device. A silent one gives way to a new one, for example after sleep.
  function busy(id){
    const p=peers.get(id)
    if(p&&p.beat&&Date.now()-p.beat>25000)drop(p)
    return peers.has(id)
  }
  return {
    busy,
    // For the administrator's command.
    devices:()=>Object.fromEntries([...new Set([...named.keys(),...peers.keys()])].map(id=>[id,{name:named.get(id),online:peers.has(id)}])),
    // The caller has already authenticated the id. The label is the name it was registered with.
    join(id,role,send,close,label){
      if(busy(id))return
      const p={id,role,send,close,label,allow:[]}
      peers.set(id,p)
      log('online',id)
      list()
      return {receive:m=>receive(p,m),leave:()=>drop(p)}
    },
    close(){clearInterval(timer);for(const p of [...peers.values()])p.close()}
  }
}
