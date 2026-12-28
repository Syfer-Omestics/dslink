import {Duplex} from 'node:stream'
import {connect} from 'node:net'
import {permits,plainName,validAllow,wire} from '../server/wire.js'
import {validKey} from '../server/relay.js'
import {readAbout,readCatalog,readSessions} from './catalog.js'
import {gateway} from './gateway.js'
import {safetyCode} from './identity.js'
import {madeUp} from './names.js'
import {acceptTunnel,dialTunnel,fail} from './tunnel.js'
/* Every other device, however it is reached. A route is one way to a device: through a local server
   or through the server on the internet. Routes with the same device id become one entry, requests
   take the best route that works, and each route carries its own end-to-end tunnel. A route over SSH (ssh-host.js)
   only exists while it is connected, so choosing one never signs in anywhere. */
export function streamTo(session,id){
  const stream=session.request({':method':'POST',':path':'/'+id},{endStream:false})
  stream.on('error',()=>{})
  // Older Node 24 HTTP clients cork a trailing empty string with the headers and
  // body. HTTP/2 writev can corrupt that batch. Convert each write to bytes first.
  const socket=Duplex.from({readable:stream,writable:stream})
  socket.on('error',()=>{})
  socket.setNoDelay=socket.setKeepAlive=()=>socket
  socket.destroySoon=()=>socket.end()
  return socket
}
const NAMES='/names'
export function createLink({me,localPort,onLeave=()=>{},savePins=()=>{},graceMs=30000,preview,names}){
  const tunnels=new Map(),problems=new Map(),conflicts=new Map(),views=new Map(),absent=new Map()
  const accepted=new Set(),inbound=new Map(),told=new Set()
  let cloud,lan,ssh,access,allow=[],pins={},sharing=false

  // ---- names. Both ends of a tunnel keep one stream open and say what they are called, again whenever that changes.
  // A device from before this closes the stream, and is shown under its registered name.
  function calling(){
    const s=cloud?.state(),registered=s?.label||s?.self
    // A name that somebody gave this device on the server stays until it is given one here.
    return names.chosen()||(registered&&!madeUp(registered,me.id)?registered:names.own())
  }
  // The name of a device on the server. Its own word, over an encrypted connection, comes before the server's.
  const labelOf=(name,id)=>names&&(names.of(id)||plainName(cloud?.state()?.names?.[name]))
  function introduce(stream,id){
    const send=wire(stream,stream,m=>names.learn(id,m?.name),()=>{told.delete(send);stream.destroy()})
    told.add(send)
    send({name:calling()})
  }

  // ---- routes out
  function cloudRoutes(){
    const s=cloud?.state()
    return (s?.hosts||[]).map(name=>{
      const pin=pins[name],hint=s.keys?.[name],id=pin||(validKey(hint)?hint:undefined)
      return {key:'cloud|'+name,kind:'cloud',id,name,rank:2,open:()=>cloud.open(name),
        // The device must be the one the route is listed under, or a server could slip another one
        // into the place of a device already trusted. The first connection pins it, as SSH does.
        // A server that lies from the very start is caught by comparing the codes on both screens.
        verify(actual){
          if(id&&id!==actual){
            conflicts.set(name,actual)
            throw fail('设备身份已变化，已拒绝连接。若对方重装过系统或插件，请核对验证码后重新信任','identity')
          }
          if(!pin)pinDevice(name,actual)
        }}
    })
  }
  function pinDevice(name,id){pins={...pins,[name]:id};savePins(pins)}
  function devices(){
    const all=new Map()
    for(const route of [...(lan?.routes()||[]),...ssh?.routes()||[],...cloudRoutes()]){
      const id=route.id||route.name,d=all.get(id)
      // Stopped by the user, or kept to its SSH connection. Another way in never takes over by itself.
      if(!(ssh?.permits(id,route.kind)??true))continue
      if(d)d.routes.push(route)
      // What the user calls an SSH host is its name on every way.
      else all.set(id,{id,name:ssh?.label(id)||lan?.trusts(id)&&lan.name(id)||route.kind==='cloud'&&labelOf(route.name,id)||names?.of(id)||route.name,routes:[route]})
    }
    const list=[...all.values()].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:a.id<b.id?-1:1),count=new Map(names?[[calling(),1]]:[])
    for(const d of list){
      d.routes.sort((a,b)=>a.rank-b.rank||(a.key<b.key?-1:1))
      count.set(d.name,(count.get(d.name)||0)+1)
    }
    // Same name, different key: the start of the code tells them apart, the same way on every device. This computer
    // counts too, or its own name could stand for another one.
    for(const d of list)if(count.get(d.name)>1)d.label=d.name+' · '+(validKey(d.id)?safetyCode(d.id).slice(0,4):d.id.slice(0,8))
    return list
  }
  // A server chooses the names, so a name never stands in for an id.
  function find(to){
    const list=devices()
    return list.find(d=>d.id===to)||(validKey(to)?undefined:list.find(d=>d.routes.some(r=>r.kind==='cloud'&&r.name===to)))
  }
  function tunnel(route){
    let t=tunnels.get(route.key)
    if(!t){
      let id=route.id
      t=route.session?Promise.resolve(route.session):dialTunnel(route.open(),me,actual=>{route.verify(actual);id=actual})
      tunnels.set(route.key,t)
      const gone=()=>{if(tunnels.get(route.key)===t)tunnels.delete(route.key)}
      t.then(session=>{problems.delete(route.key);if(route.kind==='cloud')conflicts.delete(route.name);session.on('close',gone)
          if(!names||session.closed||session.destroyed)return
          const stream=session.request({':method':'POST',':path':NAMES},{endStream:false})
          stream.on('error',()=>{})
          introduce(stream,id)},
        e=>{problems.set(route.key,e.message);gone()})
    }
    return t
  }
  // The best connection that works, handed to `use`. With `only` no other kind is tried.
  async function reach(to,use,only){
    const routes=(find(to)?.routes||[]).filter(r=>!only||r.kind===only)
    let error=fail('设备离线或尚未授权','offline')
    for(const route of routes)try{return use(await tunnel(route),route)}catch(e){error=e}
    throw error
  }
  // One byte stream to the other device's DSH. The id lets that DSH recognise the request.
  const dial=(to,id)=>reach(to,session=>streamTo(session,id))
  // http.request takes its connection through a callback when it is not ready yet.
  const connector=to=>id=>(_,done)=>{dial(to,id).then(s=>done(null,s),done)}

  // ---- requests in
  const welcome={
    ssh:(from,id)=>!!access?.trusts(id),
    lan:(from,id)=>from===id&&!!lan?.trusts(id),
    // '*' is for workspace hosts, which serve every device registered on their server.
    cloud(from,id){
      if(!sharing||!permits(allow,from))return false
      if(!allow.includes(from))return true
      if(!pins[from])pinDevice(from,id)
      if(pins[from]===id)return true
      conflicts.set(from,id)
      return false
    }
  }
  const incoming=kind=>(from,channel)=>acceptTunnel(channel,me,id=>kind==='ssh'?access?.authorize(id):welcome[kind](from,id),(session,id)=>{
    const visitor={kind,from,id,session}
    accepted.add(visitor)
    session.on('close',()=>{accepted.delete(visitor);release(visitor)})
    session.on('stream',(stream,headers)=>{
      const path=String(headers[':path']),key=path.slice(1)
      stream.on('error',()=>{})
      // Taken back a moment ago: what is open ends shortly, and nothing new begins.
      if(kind==='ssh'&&!welcome.ssh(from,id))return stream.destroy()
      // Development previews have permissions of their own and never reach this DSH.
      if(preview&&path.startsWith('/preview/'))return preview(visitor,path,stream,headers)
      if(names&&path===NAMES){
        stream.respond({':status':200})
        return introduce(stream,id)
      }
      if(!/^[0-9a-f]{32}$/.test(key)||inbound.has(key))return stream.destroy()
      inbound.set(key,visitor)
      stream.respond({':status':200})
      const local=connect({host:'127.0.0.1',port:localPort()})
      // After a normal end the rest of the reply is still on its way out.
      local.on('error',()=>{}).on('close',()=>{if(!local.readableEnded)stream.destroy()})
      stream.on('close',()=>{local.destroy();if(inbound.delete(key))settle(id)})
      stream.pipe(local).pipe(stream)
    })
  })
  const nameOf=v=>v.kind==='lan'?lan?.name(v.id)||v.from:v.kind==='ssh'?access?.name(v.id)||v.from:labelOf(v.from,v.id)||v.from
  const settle=id=>{if(![...inbound.values()].some(v=>v.id===id))onLeave(id)}
  function release(visitor){
    let had=false
    for(const [key,v] of inbound)if(v===visitor)had=inbound.delete(key)
    if(had)settle(visitor.id)
  }
  // Access ends here at once, whatever the relay does with its side.
  function enforce(){
    for(const v of [...accepted])if(!welcome[v.kind](v.from,v.id)){
      accepted.delete(v)
      release(v)
      v.session.destroy()
    }
    const known=devices()
    // An open window outlives a short gap, such as moving from one server to another.
    for(const to of [...views.keys()])
      if(known.some(d=>d.id===to)){clearTimeout(absent.get(to));absent.delete(to)}
      else if(!absent.has(to))absent.set(to,setTimeout(forget,graceMs,to).unref())
    const live=new Set(known.flatMap(d=>d.routes.map(r=>r.key)))
    for(const [key,t] of tunnels)if(!live.has(key)){tunnels.delete(key);t.then(s=>s.destroy(),()=>{})}
    for(const key of problems.keys())if(!live.has(key))problems.delete(key)
  }
  function forget(to){
    const view=views.get(to)
    views.delete(to)
    clearTimeout(absent.get(to));absent.delete(to)
    view?.then(v=>v.close(),()=>{})
  }
  const codes=names=>Object.fromEntries(names.map(n=>[n,pins[n]||cloud?.state()?.keys?.[n]]).filter(([,id])=>validKey(id)).map(([n,id])=>[n,safetyCode(id)]))
  // What the devices behind these ids are called.
  const labels=list=>Object.fromEntries(list.map(n=>[n,labelOf(n,pins[n]||cloud?.state()?.keys?.[n])]).filter(([,label])=>label))
  return {
    incoming,changed:enforce,
    // This computer has another name now.
    renamed(){const name=calling();for(const send of told)send({name});cloud?.publish()},
    useLan(next){lan=next},
    // ssh: the SSH hosts of this computer. access: who may come in over SSH.
    useSsh(next,own){ssh=next;access=own},
    useCloud(start,settings){
      cloud?.close()
      allow=settings.allow||[];pins=settings.pins||{};sharing=settings.share===true
      conflicts.clear()
      cloud=undefined
      enforce()
      cloud=start({key:me.id,name:()=>names&&calling(),allow:()=>sharing?allow:[],changed:enforce,incoming:incoming('cloud')})
    },
    status(){
      const s=cloud?.state(),clients=s?.clients||[]
      return {
        self:s?.self,called:names&&calling(),online:s?.online||[],clients,codes:codes([...new Set([...clients,...allow])]),names:labels([...new Set([...clients,...allow,...conflicts.keys()])]),
        hosts:devices().map(d=>({id:d.id,name:d.label||d.name,via:d.routes[0].kind,code:validKey(d.id)?safetyCode(d.id):undefined,
          problem:problems.get(d.routes[0].key),
          changed:d.routes.map(r=>r.kind==='cloud'&&conflicts.get(r.name)).filter(Boolean).map(safetyCode)[0]})),
        changed:Object.fromEntries([...conflicts].map(([name,id])=>[name,safetyCode(id)])),
        error:cloud?.error()||'',sharing,allow,
        active:[...new Set([...inbound.values()].map(nameOf))],
        opened:[...views.keys()]
      }
    },
    visitor:key=>inbound.get(key),
    source:key=>inbound.get(key)?.id,
    visitorName:nameOf,
    // The devices that may come in, for permissions given before they ask.
    callers(){
      const list=new Map((lan?.status().members||[]).map(m=>[m.id,m.name]))
      for(const name of allow)if(pins[name]&&!list.has(pins[name]))list.set(pins[name],labelOf(name,pins[name])||name)
      for(const d of access?.status().devices||[])if(access.trusts(d.id)&&!list.has(d.id))list.set(d.id,d.name)
      return [...list].map(([id,name])=>({id,name,code:safetyCode(id)}))
    },
    // One connection to a device. Whoever takes it stays on it: a later, better route is not used by itself.
    hold:to=>reach(to,(session,route)=>({session,via:route.kind})),
    // Ports of this computer that DSLINK itself listens on.
    async ports(){return [lan?.port(),...await Promise.all([...views.values()].map(v=>v.then(x=>x.port,()=>{})))].filter(Boolean)},
    updateAllow(ids){
      if(!validAllow(ids)||JSON.stringify(ids)===JSON.stringify(allow))return
      // Ticking a device pins the identity whose code was on screen.
      for(const name of ids){
        const hint=cloud?.state()?.keys?.[name]
        if(!allow.includes(name)&&!pins[name]&&validKey(hint))pinDevice(name,hint)
        // Remembered, so that the list still says who this is while the device is away.
        if(pins[name]&&names&&!names.of(pins[name]))names.learn(pins[name],labelOf(name))
      }
      allow=ids
      cloud?.publish()
      enforce()
    },
    // code is the one the person saw, so a second change in the meantime is not accepted.
    trust(name,code){
      const id=conflicts.get(name)
      if(!id||safetyCode(id)!==code)return
      conflicts.delete(name)
      problems.delete('cloud|'+name)
      pinDevice(name,id)
      enforce()
    },
    share(enabled){sharing=enabled;cloud?.publish();enforce()},
    connector,
    async catalog(to){return readCatalog(connector(to))},
    async sessions(to,known,page){return readSessions(connector(to),known,page)},
    // The id is only certain once the device has proved it, which reading the versions does.
    async about(to){
      const about=await readAbout(connector(to))
      return {...about,id:find(to)?.id}
    },
    async open(to,parent){
      if(!validKey(to))await dial(to,'').then(s=>s.destroy()) // learn which device it is first
      const id=find(to)?.id
      if(!id)throw fail('设备离线或尚未授权','offline')
      if(!views.has(id))views.set(id,gateway(connector(id),parent))
      return (await views.get(id)).link()
    },
    forget,
    close(){
      cloud?.close();lan?.close();ssh?.close();access?.close()
      for(const to of [...views.keys()])forget(to)
      for(const v of accepted)v.session.destroy()
      for(const t of tunnels.values())t.then(s=>s.destroy(),()=>{})
    }
  }
}
