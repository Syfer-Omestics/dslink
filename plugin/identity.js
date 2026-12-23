import {X509Certificate,createHash,createPrivateKey,createPublicKey,generateKeyPairSync,randomBytes,sign} from 'node:crypto'
import {linkSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
// A device is its key. Names are labels and may repeat, ids are derived from the key and cannot.
export const idOf=key=>createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex').slice(0,40)
export const validDevice=id=>typeof id==='string'&&/^[0-9a-f]{40}$/.test(id)
export const ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
// The first 100 bits of the id, for people to compare on two screens.
export function safetyCode(id){
  let bits=BigInt('0x'+id.slice(0,25)),out=''
  for(let i=0;i<20;i++){out=ALPHABET[Number(bits&31n)]+out;bits>>=5n}
  return out.match(/.{4}/g).join('-')
}

// Node cannot issue certificates, and TLS needs one to carry the key. This is the smallest valid
// self-signed X.509. Peers only read the public key from it and compare the id.
const der=(tag,...parts)=>{
  const body=Buffer.concat(parts),n=body.length
  return Buffer.concat([Buffer.from(n<128?[tag,n]:n<256?[tag,0x81,n]:[tag,0x82,n>>8,n&255]),body])
}
function certificate(key,spki){
  const algorithm=Buffer.from('300a06082a8648ce3d040302','hex') // ecdsa-with-SHA256
  const name=der(0x30,der(0x31,der(0x30,Buffer.from('0603550403','hex'),der(0x0c,Buffer.from('dslink')))))
  const time=t=>der(0x18,Buffer.from(t))
  const serial=randomBytes(16)
  serial[0]=serial[0]&0x7f|0x40
  const body=der(0x30,Buffer.from('a003020102','hex'),der(0x02,serial),algorithm,name,
    der(0x30,time('20200101000000Z'),time('99991231235959Z')),name,spki)
  const raw=der(0x30,body,algorithm,der(0x03,Buffer.alloc(1),sign('sha256',body,key)))
  return new X509Certificate(raw).toString()
}

// Created once, never overwritten: a new key would make this a different device to everyone else.
export function loadIdentity(dir){
  const file=join(dir,'identity.pem')
  let pem
  try{pem=readFileSync(file,'utf8')}catch(e){
    if(e.code!=='ENOENT')throw e
    mkdirSync(dir,{recursive:true,mode:0o700})
    const tmp=file+'.'+randomBytes(6).toString('hex')
    writeFileSync(tmp,generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'})
    try{linkSync(tmp,file)}catch(e){if(e.code!=='EEXIST')throw e}finally{unlinkSync(tmp)}
    pem=readFileSync(file,'utf8')
  }
  const key=createPrivateKey(pem),pub=createPublicKey(key)
  return {id:idOf(pub),key:pem,cert:certificate(key,pub.export({type:'spki',format:'der'}))}
}
