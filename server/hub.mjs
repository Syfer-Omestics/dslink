import net from 'node:net'
import {unlinkSync} from 'node:fs'
import {wire, validId, validAllow, permits} from './wire.js'
const path = process.env.LINK_SOCKET ?? '/run/dsh-link/relay.sock'
const [, , command, id, role] = process.argv
if (command === 'bridge') {
  // Values supplied by the administrator in authorized_keys, never SSH_ORIGINAL_COMMAND.
  if (!validId(id) || !['owner','host'].includes(role)) process.exit(2)
  const conn = net.connect(path)
  conn.on('error', () => process.exit(1)).on('close', () => process.exit())
  conn.write(JSON.stringify({op:'hello',id,role})+'\n')
  process.stdin.pipe(conn).pipe(process.stdout)
} else if (command === 'serve') {
  process.umask(0o077)
  try { unlinkSync(path) } catch(e) { if (e.code !== 'ENOENT') throw e }
  const peers = new Map(), channels = new Map()
  function list() {
    for (const p of peers.values()) p.send({op:'list',beat:true,self:p.id,role:p.role,
      hosts:[...peers.values()].filter(t => t !== p && p.role==='owner' && permits(t.allow,p.id)).map(t=>t.id),
      online:p.role==='owner'?[...peers.keys()]:[],
      clients:p.role==='owner'?[...peers.values()].filter(t=>t!==p&&t.role==='owner').map(t=>t.id):[]})
  }
  function drop(p) {
    p.socket.destroy()
    if (peers.get(p.id)!==p) return
    peers.delete(p.id)
    for (const [id,pair] of channels) if(pair.includes(p)) {
      channels.delete(id)
      pair.find(q=>q!==p).send({op:'close',id})
    }
    console.log('offline',p.id)
    list()
  }
  // Clients that announce a heartbeat are released soon after sleep or a network change.
  setInterval(()=>{
    for(const p of peers.values()) if(p.beat&&Date.now()-p.beat>40000) drop(p)
  },10000)
  net.createServer(socket=>{
    const p={socket,allow:[]}
    p.send=wire(socket,socket,m=>{
      if(!p.id) {
        if(m.op!=='hello'||!validId(m.id)||!['owner','host'].includes(m.role)) return socket.destroy()
        if(peers.has(m.id)) return socket.end(JSON.stringify({op:'busy'})+'\n')
        p.id=m.id; p.role=m.role
        peers.set(p.id,p)
        console.log('online',p.id)
        return list()
      }
      if(m.op==='ping') {p.beat=Date.now();return}
      if(m.op==='publish') {
        if(!validAllow(m.allow)) return drop(p)
        p.allow=m.allow
        for(const [id,[src,dst]] of channels) if(dst===p && !permits(p.allow,src.id)) {
          channels.delete(id)
          for(const q of [src,dst]) q.send({op:'close',id})
        }
        return list()
      }
      if(!/^[0-9a-f]{32}$/.test(m.id)) return drop(p)
      if(m.op==='open') {
        const target=peers.get(m.to)
        if(p.role!=='owner'||!target||target===p||!permits(target.allow,p.id)||channels.has(m.id)||channels.size>=256)
          return p.send({op:'close',id:m.id})
        channels.set(m.id,[p,target])
        return target.send({op:'incoming',id:m.id,from:p.id})
      }
      const pair=channels.get(m.id)
      if(!pair?.includes(p)) return
      if(m.op==='close') channels.delete(m.id)
      else if(m.op!=='data'||typeof m.body!=='string') return drop(p)
      pair.find(q=>q!==p).send({op:m.op,id:m.id,body:m.body})
    },()=>drop(p))
  }).listen(path,()=>console.log('DSLINK ready'))
} else process.exit(2)
