/* Builds the package for managed SSH hosts, and the list that vouches for it.
     node host/build.mjs package x64|arm64 OUT     Node, DSH and DSLINK in one archive. Needs GNU tar and npm
     node host/build.mjs list OUT                  dslink-host.json for all archives in OUT
   The release workflow runs both and signs the result. A package made anywhere else has no such record, and
   DSLINK does not install it by itself. */
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chmodSync,cpSync,createReadStream,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
export const NODE='24.24.0',DSH='0.4.0-rc.2',PNPM='11.28.5'
// The format of DSH's session database in this DSH. Another number means an update cannot be undone by going back.
export const DATA=3
const DIGESTS={x64:'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',arm64:'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8'}
const {version}=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
const [,,what,...rest]=process.argv
const run=(file,args,options)=>execFileSync(file,args,{stdio:['ignore','inherit','inherit'],...options})
async function sha256(file){const h=createHash('sha256');for await(const b of createReadStream(file))h.update(b);return h.digest('hex')}
function walk(dir,see){
  for(const f of readdirSync(dir)){const p=join(dir,f),s=lstatSync(p);see(p,s);if(s.isDirectory())walk(p,see)}
}
async function build(arch,out){
  if(!DIGESTS[arch])throw Error('x64 or arm64')
  const work=mkdtempSync(join(tmpdir(),'dslink-host-')),tree=join(work,'tree'),app=join(tree,'app')
  try{
    mkdirSync(app,{recursive:true});mkdirSync(join(tree,'node','bin'),{recursive:true})
    const archive=process.env.NODE_ARCHIVE||join(work,'node.tar.gz'),name='node-v'+NODE+'-linux-'+arch
    if(!existsSync(archive))run('curl',['-fsSL','--retry','2','https://nodejs.org/dist/v'+NODE+'/'+name+'.tar.gz','-o',archive])
    if(await sha256(archive)!==DIGESTS[arch])throw Error('Node archive does not match its checksum')
    run('tar',['-xzf',archive,'-C',join(tree,'node'),'--strip-components=1',name+'/bin/node',name+'/LICENSE'])
    // The installed tree is taken from a folder when one is given, so a build can be repeated without a network.
    if(process.env.APP_TREE)cpSync(process.env.APP_TREE,app,{recursive:true,verbatimSymlinks:true})
    else run('npm',['install','--prefix',app,'--ignore-scripts','--no-audit','--no-fund','--os=linux','--cpu='+arch,'--libc=glibc','@deepseek-ai/dsh@'+DSH,'pnpm@'+PNPM])
    // Links are only npm's shortcuts to commands. The package holds plain files and folders, nothing else.
    walk(app,(p,s)=>{if(s.isSymbolicLink()){if(!dirname(p).endsWith('.bin'))throw Error('unexpected link '+p);rmSync(p)}})
    const installed=JSON.parse(readFileSync(join(app,'node_modules/@deepseek-ai/dsh/package.json'),'utf8')).version
    if(installed!==DSH)throw Error('DSH is '+installed)
    const database=readFileSync(join(app,'node_modules/@deepseek-ai/dsh-session-persistence-sqlite/lib/index.js'),'utf8')
    if(!database.includes('PRAGMA user_version = '+DATA+'`'))throw Error('the session database of this DSH has another format than '+DATA)
    mkdirSync(join(tree,'bin'))
    const wrapper=(name,...to)=>{writeFileSync(join(tree,'bin',name),'#!/bin/sh\nd=$(cd "$(dirname "$0")/.." && pwd -P)\nexec '+to.map(x=>'"$d/'+x+'"').join(' ')+' "$@"\n');chmodSync(join(tree,'bin',name),0o755)}
    wrapper('node','node/bin/node')
    wrapper('dsh','node/bin/node','app/node_modules/@deepseek-ai/dsh/lib/bin.js')
    wrapper('pnpm','node/bin/node','app/node_modules/pnpm/bin/pnpm.mjs')
    for(const f of ['package.json','cordis.patch.yml','plugin','server/wire.js','server/relay.js','LICENSE','THIRD_PARTY.md'])cpSync(join(root,f),join(tree,'package',f),{recursive:true,filter:p=>!p.endsWith('.DS_Store')})
    mkdirSync(join(tree,'host'))
    cpSync(join(root,'host/host.mjs'),join(tree,'host/host.mjs'))
    writeFileSync(join(tree,'release.json'),JSON.stringify({version,dsh:DSH,node:NODE,data:DATA,arch}))
    let files=1,bytes=0
    walk(tree,(p,s)=>{files++;if(s.isFile())bytes+=s.size;else if(!s.isDirectory())throw Error('not a plain file: '+p)})
    mkdirSync(out,{recursive:true})
    const file='dslink-host-linux-'+arch+'.tar.gz'
    run('tar',['--sort=name','--mtime=@0','--owner=0','--group=0','--numeric-owner','--mode=u+rw,go+r,go-w','-C',tree,'-czf',join(out,file),'.'])
    writeFileSync(join(out,file+'.json'),JSON.stringify({file,size:statSync(join(out,file)).size,sha256:await sha256(join(out,file)),files,bytes}))
    console.log(file,readFileSync(join(out,file+'.json'),'utf8'))
  }finally{rmSync(work,{recursive:true,force:true})}
}
function list(out){
  const packages=Object.fromEntries(['x64','arm64'].map(a=>['linux-'+a,join(out,'dslink-host-linux-'+a+'.tar.gz.json')]).filter(([,f])=>existsSync(f)).map(([k,f])=>[k,JSON.parse(readFileSync(f,'utf8'))]))
  if(!Object.keys(packages).length)throw Error('no packages in '+out)
  writeFileSync(join(out,'dslink-host.json'),JSON.stringify({schema:1,version,protocol:1,dsh:DSH,node:NODE,data:DATA,packages},null,2)+'\n')
  console.log('dslink-host.json',version,Object.keys(packages).join(' '))
}
if(what==='package')await build(rest[0],resolve(rest[1]))
else if(what==='list')list(resolve(rest[0]))
else{console.error('usage: node host/build.mjs package x64|arm64 OUT | list OUT');process.exit(2)}
