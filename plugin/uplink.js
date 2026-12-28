import {Duplex} from 'node:stream'
import {randomBytes} from 'node:crypto'
import {transmit} from '../server/wire.js'
// This device's end of one relay connection, whichever way the relay is reached.
export function uplink(send,{key,allow,changed,incoming,name}){
  const channels=new Map()
  let state,beat,closed=false
  function channel(id){
    const c=new Duplex({
      read(){},
      write(chunk,_,done){transmit(send,id,chunk);done()},
      destroy(error,done){if(channels.delete(id))send({op:'close',id});done(error)}
    })
    c.on('error',()=>{})
    channels.set(id,c)
    return c
  }
  const publish=()=>{if(state)send({op:'publish',allow:allow(),key,name:name?.()})}
  return {
    publish,
    state:()=>state,
    open(to){
      const id=randomBytes(16).toString('hex'),c=channel(id)
      send({op:'open',to,id})
      return c
    },
    receive(m){
      if(closed)return
      const {op,id}=m
      if(op==='list'){
        const first=!state
        state=m
        if(first){
          publish()
          if(m.beat){send({op:'ping'});beat=setInterval(()=>send({op:'ping'}),15000).unref()}
        }
        return changed()
      }
      if(op==='incoming'){
        if(channels.has(id))return send({op:'close',id})
        return incoming(m.from,channel(id))
      }
      const c=channels.get(id)
      if(op==='data')c?.push(Buffer.from(m.body,'base64'))
      else if(op==='close'&&c){
        channels.delete(id)
        c.push(null)
        setImmediate(()=>c.destroy())
      }
    },
    close(){
      closed=true;state=undefined
      clearInterval(beat)
      for(const c of [...channels.values()]){channels.delete(c);c.destroy()}
      channels.clear()
    }
  }
}
