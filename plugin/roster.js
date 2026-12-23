import {validDevice} from './identity.js'
import {isPlainObject,cleanLine,truncateChars} from './text.js'
// Who belongs to the local network: {id: {t, gone?, name, r}}. Each device keeps its own copy, and
// any two copies merge to the same result in any order, so nobody has to be in charge of the list.
// Membership (t, gone) and the label (r, name) merge separately: a rename can never undo a removal.
// Members already control each other's DSH, so entries carry no signatures of their own.
export const MEMBER_LIMIT=256
export const deviceName=s=>truncateChars(cleanLine(typeof s==='string'?s:''),40).trim()||'未命名设备'
const time=t=>Number.isSafeInteger(t)&&t>0
const valid=e=>isPlainObject(e)&&time(e.t)&&time(e.r)&&typeof e.name==='string'&&e.name===deviceName(e.name)&&(e.gone===undefined||e.gone===true)
export const validMembers=list=>isPlainObject(list)&&Object.keys(list).length<=MEMBER_LIMIT&&Object.entries(list).every(([id,e])=>validDevice(id)&&valid(e))
function join(a,b){
  // The later change wins. At the same moment removal wins, and the greater name.
  const m=b.t>a.t||b.t===a.t&&b.gone?b:a,n=b.r>a.r||b.r===a.r&&b.name>a.name?b:a
  return {t:m.t,...(m.gone&&{gone:true}),name:n.name,r:n.r}
}
export function mergeMembers(mine,theirs){
  if(!validMembers(theirs))return
  const next={...mine}
  for(const [id,e] of Object.entries(theirs))next[id]=join(next[id]||e,e)
  const same=Object.keys(next).every(id=>mine[id]&&['t','gone','name','r'].every(k=>mine[id][k]===next[id][k]))
  return same||Object.keys(next).length>MEMBER_LIMIT?undefined:next
}
// Always later than what they replace, even when another device's clock runs ahead.
const after=t=>Math.max(Date.now(),(t||0)+1)
export const admit=(members,id,name)=>({...members,[id]:{t:after(members[id]?.t),name,r:after(members[id]?.r)}})
export const expel=(members,id)=>({...members,[id]:{...members[id],t:after(members[id].t),gone:true}})
export const rename=(members,id,name)=>({...members,[id]:{...members[id],name,r:after(members[id].r)}})
