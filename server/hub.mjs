import net from 'node:net'
import {unlinkSync} from 'node:fs'
import {wire,validId} from './wire.js'
import {createRelay} from './relay.js'
const path=process.env.LINK_SOCKET??'/run/dsh-link/relay.sock'
const [,,command,id,role]=process.argv
const known=m=>validId(m.id)&&['owner','host'].includes(m.role)
if(command==='bridge'){
  // Values supplied by the administrator in authorized_keys, never SSH_ORIGINAL_COMMAND.
  if(!known({id,role}))process.exit(2)
  const conn=net.connect(path)
  conn.on('error',()=>process.exit(1)).on('close',()=>process.exit())
  conn.write(JSON.stringify({op:'hello',id,role})+'\n')
  process.stdin.pipe(conn).pipe(process.stdout)
}else if(command==='serve'){
  process.umask(0o077)
  try{unlinkSync(path)}catch(e){if(e.code!=='ENOENT')throw e}
  const relay=createRelay((...line)=>console.log(...line))
  net.createServer(socket=>{
    let peer
    const send=wire(socket,socket,m=>{
      if(peer)return peer.receive(m)
      if(m.op!=='hello'||!known(m))return socket.destroy()
      peer=relay.join(m.id,m.role,send,()=>socket.destroy())
      if(!peer)socket.end('{"op":"busy"}\n')
    },()=>peer?.leave())
  }).listen(path,()=>console.log('DSLINK ready'))
}else process.exit(2)
