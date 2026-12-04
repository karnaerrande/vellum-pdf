import {indexPageOperations} from '../ridulian.mjs';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
const results=[];
for(const pages of [10,100,500]){
 const slices=Array.from({length:pages},(_,i)=>[i*800,(i+1)*800]);
 const ops=Array.from({length:pages*400},(_,i)=>({id:i,y:(i*7919)%(pages*800)-10,h:i%251===0?1800:20}));
 const baseline=()=>slices.map(([top,bot])=>ops.filter(o=>o.y+o.h>top&&o.y<bot));
 const indexed=()=>indexPageOperations(ops,slices);
 assert.deepEqual(indexed(),baseline());
 const measure=fn=>{const times=[];for(let i=0;i<5;i++){const t=performance.now();fn();times.push(performance.now()-t)}return times.sort((a,b)=>a-b)[2]};
 const old=measure(baseline),next=measure(indexed);results.push({pages,operations:ops.length,baseline_ms:old,indexed_ms:next,speedup:old/next,equal:true});
}
console.log(JSON.stringify(results,null,2));
