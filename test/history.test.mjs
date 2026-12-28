import test from 'node:test'
import assert from 'node:assert/strict'
import {compareHistory,eventTag} from '../plugin/history.js'

const address={kind:'session',sessionId:'s'}
const records=Array.from({length:120},(_,seq)=>({type:'event',event:{seq,type:'turn/start',data:{text:'正文 '+seq}}}))
test('range comparison honors the pinned cursor and trims earlier events in the DSH message window',async()=>{
  const signal=new AbortController().signal
  const controller={events:(r,s)=>{
    assert.equal(s,signal)
    assert.deepEqual(r,{address,throughSeq:115,beforeSeq:110,maxMessages:10})
    return {cursor:115,records:records.slice(0,110)}
  }}
  const tags=records.slice(100,110).map(x=>eventTag(x.event))
  tags[3]=null
  tags[6]=eventTag({...records[106].event,data:{text:'old'}})
  const diff=await compareHistory(controller,{address,first:100,throughSeq:115,tags},signal)
  assert.deepEqual(diff.records,[records[103],records[106]])
})
test('out of bounds, incomplete and unstable ranges are not accepted',async()=>{
  const request={address,first:2,throughSeq:119,tags:[null,null]}
  const controller={events:()=>assert.fail('invalid input reached DSH')}
  for(const fields of [{tags:[]},{tags:[1]},{tags:['x']},{first:-1},{first:119},{throughSeq:NaN},{throughSeq:500,tags:Array(257).fill(null)}])
    await assert.rejects(compareHistory(controller,{...request,...fields}),/invalid range/)
  for(const page of [{cursor:120,records:records.slice(0,4)},{cursor:119,records:[]},{cursor:119,records:[records[2],records[7]]}])
    await assert.rejects(compareHistory({events:()=>page},request),/incomplete range/)
})
