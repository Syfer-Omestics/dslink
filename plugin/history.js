import {createHash} from 'node:crypto'

// Compare the actual events displayed by the viewer, not the session's updatedAt.
// Both ends hash the JSON wire representation, in sequence order. An object
// whose keys were reordered costs a retransmission but never masks a change.
export const HISTORY='history.ranges.v1'
export const eventTag=event=>createHash('sha256').update(JSON.stringify(event)).digest('hex')

export async function compareHistory(controller,{address,throughSeq,first,tags},signal){
  if(!Number.isSafeInteger(first)||first<0||!Number.isSafeInteger(throughSeq)||
    !Array.isArray(tags)||!tags.length||tags.length>256||first+tags.length-1>throughSeq||
    tags.some(tag=>tag!==null&&!(typeof tag==='string'&&/^[0-9a-f]{64}$/.test(tag))))throw Error('invalid range')
  const beforeSeq=first+tags.length
  // DSH counts messages, not events. A page of N messages covers at least N events.
  const page=await controller.events({address,throughSeq,beforeSeq,maxMessages:tags.length},signal)
  const slice=page.records.slice(-tags.length)
  if(page.cursor!==throughSeq||slice.length!==tags.length||
    slice.some((x,i)=>x.type!=='event'||x.event.seq!==first+i))throw Error('incomplete range')
  return {first,throughSeq,count:tags.length,records:slice.filter((x,i)=>!tags[i]||eventTag(x.event)!==tags[i])}
}
