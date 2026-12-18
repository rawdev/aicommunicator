import assert from 'node:assert/strict'
import '../dist/logic.js'
const L=globalThis.__aicPlugin,s={records:{},files:{glb1:{}}}
function plan(op,input,as){return L.plan(s,{op,input,as},{stepIndex:0})}
function apply(op,input,as){
 const r=plan(op,input,as)
 assert.ok(!r.error,op+' '+r.summary)
 for(const c of r.changes){
  if(c.after)s.records[c.id]={id:c.id,type:c.type,content:c.after}
  else delete s.records[c.id]
 }
 assert.deepEqual(L.validate(s,Object.keys(s.records)),[])
 return r
}
// The operation list and guide describe a general scene editor only.
const desc=L.describe()
const names=desc.operations.map(o=>o.op)
assert.ok(!names.some(n=>n.startsWith('logic.')),names.join())
for(const op of ['object.add','object.edit','object.lock','object.material','object.model','object.part','object.region','object.remove','map.add','map.edit','map.lock','map.remove','asset.import','asset.lod','asset.pine','asset.pattern','asset.material','scene.output'])assert.ok(names.includes(op),op)
const text=JSON.stringify(desc)
for(const word of ['forest-run','Pinebound','hurdle','checkpoint','logic.jump','runner','decor, track'])assert.ok(!text.includes(word),word)
assert.match(desc.aiGuide,/Scene package ZIP/)
assert.match(desc.aiGuide,/Flowchart and Code Viewer/)
for(const op of ['logic.jump','logic.edit','logic.revert'])assert.ok(plan(op,{}).error,op)
// Objects: add, edit, lock and remove. Role is no longer an input.
assert.ok(plan('object.add',{name:'Gate',role:'checkpoint'}).error)
apply('object.add',{name:'Crate',position:[1,.5,-2]},'obj1')
assert.ok(!('role' in s.records.obj1.content))
apply('object.add',{name:'Hero',kind:'glb',file:'glb1',index:0,assetKey:'hero',note:'player spawn'},'obj2')
assert.ok(plan('object.add',{name:'Lost',kind:'glb',file:'missing',index:0}).error)
apply('object.edit',{id:'obj1',position:[2,.5,-2]})
apply('object.lock',{id:'obj1',locked:true})
assert.ok(plan('object.edit',{id:'obj1',position:[0,0,0]}).error)
assert.ok(plan('object.remove',{id:'obj1'}).error)
apply('object.lock',{id:'obj1',locked:false})
apply('object.remove',{id:'obj1'})
assert.equal(s.records.obj1,undefined)
// Older records may still carry a role from earlier builds. Validation ignores it.
s.records.old1={id:'old1',type:'object',content:{role:'hurdle',kind:'box',name:'Log',position:[0,.4,-12],rotation:[0,0,0],scale:[6,.8,.65],color:'#ae5433',note:'',assetKey:'',sourceId:'',locked:false}}
s.records.old2={id:'old2',type:'object',content:{...s.records.old1.content,role:'something-else',name:'Odd'}}
assert.deepEqual(L.validate(s,['old1','old2']),[])
apply('object.edit',{id:'old1',position:[0,.4,-13]})
apply('asset.pine',{name:'Pine',height:3.4,seed:1,color:'#35815b'},'ast1')
apply('object.model',{id:'old1',model:'ast1'})
apply('object.part',{id:'old1',part:'bark',scale:[1.2,1,1.2]})
apply('object.region',{id:'old2',slot:'surface',layer:'moss',channel:'baseColor',rect:[0,0,.5,.5],color:'#336633'})
const json=L.project(s).json
assert.deepEqual(Object.keys(json).sort(),['assets','maps','objects','outputs'])
assert.ok(!L.project(s).text.includes('Logic records'))
assert.match(L.describeSelection(s,{selection:{objects:['obj2']}}).text,/player spawn/)
console.log('Operation list without game logic, object ops, locks and records with an old role field OK')
