import {Duplex} from 'node:stream'
/* Keeps a large download in a preview from holding up the terminal on the same connection. HTTP/2 alone
   lets a megabyte queue up in front of every other message. Here a sender has only so much on its way that
   a ping sent behind it comes back nearly as fast as on an idle line. That works in both directions, on
   slow and fast lines, and asks nothing of the other device. */
const START=64*1024,LEAST=32*1024,MOST=1024*1024,PART=16384
const paces=new WeakMap()
function pace(session){
  let budget=START,quickest=Infinity,flying=0,fresh=0,pings=0,cut=0,full=false
  const waiting=[]
  function ping(){
    if(!fresh||pings>=8||pings&&fresh<budget/8)return
    const bytes=fresh,at=performance.now(),back=(error,ms)=>{
      pings--;flying-=bytes
      if(!error){
        quickest=Math.min(quickest,ms)
        // One round trip that was too slow counts once, however many pings were part of it.
        if(ms>quickest+60){if(at>cut){budget=Math.max(LEAST,budget*.7);cut=performance.now()}}
        else if(full&&ms<quickest+35)budget=Math.min(MOST,budget+8192)
      }
      full=waiting.length>0
      for(let room=budget-flying;waiting.length&&room>0;){const next=waiting.shift();room-=next.bytes;next.done()}
      if(!error)ping()
    }
    fresh=0;pings++
    try{if(!session.ping(back))back(true)}catch{back(true)}
  }
  return (bytes,done)=>{
    flying+=bytes;fresh+=bytes
    ping()
    if(flying<budget)done()
    else{full=true;waiting.push({bytes,done})}
  }
}
// The stream, with what is written to it held to that pace.
export function paced(session,stream){
  if(!paces.has(session))paces.set(session,pace(session))
  const sent=paces.get(session)
  // A stream that the other side broke off still ends, as if it were complete.
  const whole=()=>stream.readableEnded&&stream.writableFinished&&!stream.aborted
  const d=new Duplex({
    read(){stream.resume()},
    write(chunk,_,done){
      const next=()=>{
        const part=chunk.subarray(0,PART)
        chunk=chunk.subarray(PART)
        stream.write(part,e=>e?done(e):sent(part.length,chunk.length?next:done))
      }
      next()
    },
    final(done){stream.end(()=>done())},
    destroy(e,done){if(!whole())stream.destroy();done(e)}
  })
  stream.on('data',b=>{if(!d.push(b))stream.pause()}).on('end',()=>{if(!stream.aborted)d.push(null)})
    .on('close',()=>{if(!whole())d.destroy()})
  d.on('error',()=>{})
  d.setNoDelay=d.setKeepAlive=()=>d
  d.destroySoon=()=>d.end()
  return d
}
