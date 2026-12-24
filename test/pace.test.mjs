// A large download on a slow line, and what waits behind it.
import test from 'node:test'
import assert from 'node:assert/strict'
import http2 from 'node:http2'
import {createHash,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {Duplex} from 'node:stream'
import {paced} from '../plugin/pace.js'
const RATE=2500,DELAY=20 // bytes per ms, about 20 Mbit/s, and ms one way
function line(){
  let one,two
  const end=other=>{
    let free=0,timer
    const queue=[],run=()=>{
      while(queue.length&&queue[0].at<=performance.now())other().push(queue.shift().b)
      timer=queue.length?setTimeout(run,Math.max(1,queue[0].at-performance.now())):undefined
    }
    return new Duplex({read(){},write(b,_,done){
      for(let i=0;i<b.length;i+=4096){
        const part=b.subarray(i,i+4096)
        free=Math.max(free,performance.now())+part.length/RATE
        queue.push({at:free+DELAY,b:part})
      }
      timer??=setTimeout(run,1)
      done() // as the relay does: it takes everything at once
    }})
  }
  one=end(()=>two);two=end(()=>one)
  return [one,two]
}
async function pair(t,handle){
  const [x,y]=line(),options={settings:{initialWindowSize:1024*1024}}
  const server=http2.performServerHandshake(y,options),client=http2.connect('http://line',{createConnection:()=>x,...options})
  for(const s of [server,client])s.on('error',()=>{}).setLocalWindowSize(2*1024*1024)
  server.on('stream',s=>{s.on('error',()=>{}).respond();handle(paced(server,s))})
  t.after(()=>{client.destroy();server.destroy()})
  await once(client,'remoteSettings')
  return {server,client,stream(){const s=client.request({':method':'POST',':path':'/'},{endStream:false});return paced(client,s.on('error',()=>{}))},
    ping:()=>new Promise((ok,no)=>client.ping((e,ms)=>e?no(e):ok(ms)))}
}
const sum=async s=>{const h=createHash('sha256');let n=0;for await(const b of s){h.update(b);n+=b.length}return n+' '+h.digest('hex')}
for(const up of [false,true])test((up?'an upload':'a download')+' uses the line, keeps it free for others, and arrives whole',async t=>{
  const body=randomBytes(5e6),want=await sum([body])
  let got
  const c=await pair(t,s=>{if(up)got=sum(s);else{s.resume();s.end(body)}})
  await c.ping()
  const began=performance.now(),s=c.stream(),waits=[]
  if(up){s.resume();s.end(body);await new Promise(r=>setTimeout(r,100))}else{s.end();got=sum(s)}
  let over;got.then(()=>{over=performance.now()-began})
  while(!over){waits.push(await c.ping());await new Promise(r=>setTimeout(r,20))}
  waits.sort((a,b)=>a-b)
  assert.equal(await got,want)
  const p90=waits[Math.floor(waits.length*.9)]
  assert(p90<2*DELAY+110,'others waited '+p90+' ms')
  assert(over<2*5e6/RATE,'took '+over+' ms')
})
test('streams that end or break off take only themselves along',async t=>{
  const seen=[]
  const c=await pair(t,s=>{seen.push(s);s.write(Buffer.alloc(300000))})
  const [a,b,d]=[c.stream(),c.stream(),c.stream()]
  let n=0;d.on('data',x=>{n+=x.length})
  await once(a,'readable')
  a.destroy() // unread, with more on its way
  while(n<300000)await new Promise(r=>setTimeout(r,10))
  assert(!b.destroyed&&!d.destroyed)
  const gone=once(d,'close');d.end();seen[2].end();await gone
  assert(d.readableEnded)
  const broken=once(b,'close');b.resume();seen[1].destroy();await broken
  assert(!b.readableEnded,'a stream that broke off does not look complete')
  assert(seen[0].destroyed)
})
