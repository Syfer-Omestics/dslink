import tls from 'node:tls'
import http2 from 'node:http2'
import {idOf} from './identity.js'
// Device-to-device encryption: mutually authenticated TLS 1.3 that ends in the two devices, with
// HTTP/2 inside so that one handshake serves every request. Relays only ever carry the TLS records.
const E2E='dslink-e2e/1'
const WINDOW=2*1024*1024 // what may be in flight per device pair, so a slow receiver never fills a relay
const options={settings:{initialWindowSize:1024*1024,enablePush:false},maxSessionMemory:256}
export const tlsOptions=(me,alpn)=>({key:me.key,cert:me.cert,ALPNProtocols:[alpn],minVersion:'TLSv1.3',requestCert:true,rejectUnauthorized:false})

// Certificates are self-signed, so the chain is not checked. The handshake still proves that the
// peer holds the key, and callers must compare this id with the device they expect.
export function peerId(socket,alpn){
  const cert=socket.getPeerX509Certificate()
  return cert&&socket.alpnProtocol===alpn?idOf(cert.publicKey):undefined
}
export function fail(message,code){return Object.assign(Error(message),{code})}
export function secureClient(options,me,alpn,ms=15000){
  return new Promise((resolve,reject)=>{
    const socket=tls.connect({...tlsOptions(me,alpn),checkServerIdentity(){},...options})
    const done=(f,v)=>{clearTimeout(timer);socket.off('error',bad).off('close',closed);f(v)}
    const bad=e=>{
      socket.on('error',()=>{}).destroy()
      done(reject,/^ERR_SSL_/.test(e.code)?fail('对方的 DSLINK 版本不支持端到端加密，请升级','outdated'):fail('连接失败','offline'))
    }
    const closed=()=>bad({})
    const timer=setTimeout(()=>bad({}),ms)
    socket.on('error',bad).on('close',closed).once('secureConnect',()=>{
      const id=peerId(socket,alpn)
      if(!id)return bad({})
      socket.on('error',()=>socket.destroy())
      done(resolve,{socket,id})
    })
  })
}

// verify(id) decides whether the device at the other end is the one the caller asked for.
export async function dialTunnel(channel,me,verify){
  try{
    const {socket,id}=await secureClient({socket:channel},me,E2E)
    verify(id)
    const session=http2.connect('https://dslink',{createConnection:()=>socket,...options})
    session.on('error',()=>{}).on('close',()=>channel.destroy())
    // The other device sends its settings only after accepting this one.
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{session.destroy();reject(fail('对方没有回应','offline'))},15000)
      session.once('close',()=>{clearTimeout(timer);reject(fail('对方没有允许这台设备访问','refused'))})
      session.once('remoteSettings',()=>{clearTimeout(timer);resolve()})
    })
    session.setLocalWindowSize(WINDOW)
    return session
  }catch(e){channel.destroy();throw e}
}
export function acceptTunnel(channel,me,authorize,ready){
  // A server that never listens: it only runs the handshake on this one channel.
  tls.createServer({...tlsOptions(me,E2E),handshakeTimeout:15000},socket=>{
    const id=peerId(socket,E2E)
    socket.on('error',()=>socket.destroy())
    const enter=yes=>{
      if(!yes||socket.destroyed){channel.destroy();return}
      const session=http2.performServerHandshake(socket,options)
      session.on('error',()=>{}).on('close',()=>channel.destroy())
      session.setLocalWindowSize(WINDOW)
      ready(session,id)
    }
    // An answer may take a while. The other side waits, and gives up by itself.
    const answer=!!id&&authorize(id)
    if(answer instanceof Promise)answer.then(enter)
    else enter(answer)
  }).on('tlsClientError',()=>channel.destroy()).emit('connection',channel)
}
