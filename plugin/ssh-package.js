import {createHash} from 'node:crypto'
import {createReadStream,createWriteStream,existsSync,mkdirSync,readdirSync,rmSync,statSync} from 'node:fs'
import {readFile,rename,writeFile} from 'node:fs/promises'
import {delimiter,join} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {Readable} from 'node:stream'
import {execute,problem} from './ssh-config.js'
import {isPlainObject} from './text.js'
/* The package that a managed host gets: Node, DSH and DSLINK for one kind of computer, built by this project's
   release workflow. It is always the version of this DSLINK. The list of packages counts only when GitHub's signed
   build record says that workflow made it for that version tag, and a package counts only when it is in the list.
   A checksum next to a download would prove neither, so without a verifier nothing is installed. */
export const REPO='Syfer-Omestics/dslink',WORKFLOW='.github/workflows/release.yml',LIST='dslink-host.json'
const MOST={size:700e6,bytes:3e9,files:200000}
const number=(n,most)=>Number.isSafeInteger(n)&&n>0&&n<=most
const versionText=v=>typeof v==='string'&&/^\d+\.\d+\.\d+[\w.+-]{0,40}$/.test(v)
export function validList(list,version){
  return isPlainObject(list)&&list.schema===1&&list.version===version&&list.protocol===1&&versionText(list.dsh)&&versionText(list.node)&&Number.isSafeInteger(list.data)&&
    isPlainObject(list.packages)&&Object.entries(list.packages).every(([k,p])=>/^linux-(?:x64|arm64)$/.test(k)&&p?.file==='dslink-host-'+k+'.tar.gz'&&
      /^[0-9a-f]{64}$/.test(p.sha256)&&number(p.size,MOST.size)&&number(p.bytes,MOST.bytes)&&number(p.files,MOST.files))
}
export async function digest(file,signal){
  const hash=createHash('sha256')
  for await(const b of createReadStream(file,{signal}))hash.update(b)
  return hash.digest('hex')
}
// An app started from the desktop often lacks the folders a terminal has.
export function findGh(env=process.env,exists=existsSync){
  const exe=process.platform==='win32'?'gh.exe':'gh'
  const folders=[...(env.PATH||env.Path||'').split(delimiter),'/opt/homebrew/bin','/usr/local/bin','/usr/bin',env.ProgramFiles&&join(env.ProgramFiles,'GitHub CLI')]
  return folders.filter(Boolean).map(f=>join(f,exe)).find(f=>exists(f))
}
const unverified=message=>problem('PACKAGE_UNVERIFIED',message)
export async function verifyOrigin(file,{repo=REPO,workflow=WORKFLOW,ref,run=execute,gh=findGh()}={}){
  if(!gh)throw unverified('自动安装需要用 GitHub CLI（gh）核实安装包来源，本机没有找到它。请安装并登录 gh，或由主机持有者手动安装后再接入')
  const r=await run(gh,['attestation','verify',file,'--repo',repo,'--signer-workflow',repo+'/'+workflow,...ref?['--source-ref',ref]:[],'--deny-self-hosted-runners','--format','json'],{timeout:60000})
  let records
  try{records=JSON.parse(r.stdout)}catch{}
  if(r.ok&&Array.isArray(records)&&records.length)return
  if(/gh auth login|GH_TOKEN/i.test(r.stderr+r.stdout))throw unverified('核实安装包来源需要登录 GitHub CLI。请在终端运行 gh auth login 后重试')
  throw unverified('无法确认安装包由 DSLINK 的发布流程生成，已停止。远端没有任何改动')
}
export function createPackages({dir,version,repo=REPO,run=execute,fetcher=(...a)=>fetch(...a),verify=verifyOrigin}){
  const root=join(dir,'packages'),home=join(root,version),source='https://github.com/'+repo+'/releases/download/v'+version+'/'
  let listing
  async function download(name,file,{signal,size,progress}={}){
    const part=file+'.part'
    let at=0
    try{at=statSync(part).size}catch{}
    if(size&&at>=size){rmSync(part,{force:true});at=0}
    let r
    try{r=await fetcher(source+name,{signal,headers:at?{range:'bytes='+at+'-'}:{}})}
    catch(e){signal?.throwIfAborted();throw unverified('无法下载安装包，请检查本机到 GitHub 的网络')}
    if(r.status===404)throw unverified('DSLINK '+version+' 没有发布可用于自动安装的包')
    if(!r.ok||!r.body)throw unverified('无法下载安装包（HTTP '+r.status+'）')
    if(r.status!==206)at=0
    let done=at
    const most=size||1e6
    try{
      await pipeline(Readable.fromWeb(r.body),async function*(input){
        for await(const b of input){done+=b.length;if(done>most)throw unverified('下载的内容与发布清单不符，已停止');progress?.(done,size);yield b}
      },createWriteStream(part,{flags:at?'a':'w',mode:0o600}),{signal})
    }catch(e){signal?.throwIfAborted();if(e.ssh){rmSync(part,{force:true});throw e}throw unverified('下载安装包时网络中断，重试会接着下载')}
    await rename(part,file)
  }
  // Which versions a package of this release holds. The answer has been checked against its build record.
  function describe(signal){
    return listing??=(async()=>{
      mkdirSync(home,{recursive:true,mode:0o700})
      const file=join(home,LIST),mark=join(home,'verified')
      if(!existsSync(file))await download(LIST,file,{signal})
      const sum=await digest(file)
      if(await readFile(mark,'utf8').catch(()=>'')!==sum){
        try{await verify(file,{repo,ref:'refs/tags/v'+version,run})}
        catch(e){if(!/gh/.test(e.message))rmSync(file,{force:true});throw e}
        await writeFile(mark,sum,{mode:0o600})
      }
      let list
      try{list=JSON.parse(await readFile(file,'utf8'))}catch{}
      if(!validList(list,version)){rmSync(file,{force:true});throw unverified('发布清单无效，已停止')}
      return list
    })().catch(e=>{listing=undefined;throw e})
  }
  return {
    folder:home,describe,
    async obtain(arch,{signal,progress}={}){
      const list=await describe(signal),p=list.packages['linux-'+arch]
      if(!p)throw problem('HOST_UNSUPPORTED','没有适用于这种架构的安装包')
      const file=join(home,p.file)
      const good=async()=>existsSync(file)&&statSync(file).size===p.size&&await digest(file,signal)===p.sha256
      if(!await good()){
        rmSync(file,{force:true})
        await download(p.file,file,{signal,size:p.size,progress})
        if(!await good()){rmSync(file,{force:true});throw unverified('下载的安装包与发布清单不符，已停止')}
      }
      // Packages of other versions are of no use any more.
      for(const v of readdirSync(root))if(v!==version&&versionText(v))rmSync(join(root,v),{recursive:true,force:true})
      return {...p,path:file,version,dsh:list.dsh,node:list.node,data:list.data}
    }
  }
}
