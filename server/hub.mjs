import net from 'node:net'
import {unlinkSync} from 'node:fs'
import {wire,validId,plainName} from './wire.js'
import {createRelay} from './relay.js'
const path=process.env.LINK_SOCKET??'/run/dsh-link/relay.sock'
const [,,command,id,role,label]=process.argv
const known=m=>validId(m.id)&&['owner','host'].includes(m.role)
if(command==='bridge'){
  // Values supplied by the administrator in authorized_keys, never SSH_ORIGINAL_COMMAND.
  if(!known({id,role}))process.exit(2)
  const conn=net.connect(path)
  conn.on('error',()=>process.exit(1)).on('close',()=>process.exit())
  conn.write(JSON.stringify({op:'hello',id,role,label:label?Buffer.from(label,'base64url').toString():id})+'\n')
  process.stdin.pipe(conn).pipe(process.stdout)
}else if(command==='serve'){
  process.umask(0o077)
  try{unlinkSync(path)}catch(e){if(e.code!=='ENOENT')throw e}
  const relay=createRelay((...line)=>console.log(...line))
  net.createServer(socket=>{
    let peer,said=false
    const send=wire(socket,socket,m=>{
      if(peer)return peer.receive(m)
      // Only this account and root can open the socket. The first line is the bridge's, everything after it comes from
      // the device, which must not introduce itself again after being turned away.
      if(said)return
      said=true
      if(m.op==='devices')return socket.end(JSON.stringify(relay.devices())+'\n')
      if(m.op!=='hello'||!known(m))return socket.destroy()
      peer=relay.join(m.id,m.role,send,()=>socket.destroy(),plainName(m.label)||m.id)
      if(!peer)socket.end('{"op":"busy"}\n')
    },()=>peer?.leave())
  }).listen(path,()=>console.log('DSLINK ready'))
}else process.exit(2)
