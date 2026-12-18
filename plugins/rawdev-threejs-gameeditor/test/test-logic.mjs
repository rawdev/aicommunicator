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

// Physics is optional data for the game. Valid shapes, the mesh and mass rules, and null removal.
assert.match(desc.aiGuide,/Rapier/)
assert.match(desc.aiGuide,/mesh is only allowed with body static/)
apply('object.add',{name:'Ground',kind:'box',scale:[20,1,20],physics:{body:'static',shape:'box'}},'obj3')
assert.deepEqual(s.records.obj3.content.physics,{body:'static',shape:'box'})
apply('object.add',{name:'Plain',physics:null},'obj4')
assert.ok(!('physics' in s.records.obj4.content))
for(const physics of [
 {body:'dynamic',shape:'box',size:[1,2,.5],offset:[0,1,0],mass:12,friction:.8,restitution:.2},
 {body:'dynamic',shape:'sphere',size:{radius:.4}},
 {body:'kinematic',shape:'capsule',size:{radius:.3,height:1.8},friction:0},
 {body:'dynamic',shape:'capsule',size:{radius:.5,height:1}},
 {body:'dynamic',shape:'convex',restitution:1},
 {body:'static',shape:'mesh',friction:.4}
]){
 apply('object.edit',{id:'obj2',physics})
 assert.deepEqual(s.records.obj2.content.physics,physics)
}
const reject=(physics,pattern)=>{
 const r=plan('object.edit',{id:'obj2',physics})
 assert.ok(r.error,JSON.stringify(physics))
 if(pattern)assert.match(r.summary,pattern)
}
reject({body:'dynamic',shape:'mesh'},/mesh is only allowed with body static/)
reject({body:'kinematic',shape:'mesh'},/mesh is only allowed with body static/)
reject({body:'static',shape:'box',mass:5},/only for dynamic/)
reject({body:'kinematic',shape:'box',mass:5},/only for dynamic/)
reject({body:'dynamic',shape:'box',mass:0},/above 0/)
reject({shape:'box'},/body/)
reject({body:'static'},/shape/)
reject({body:'static',shape:'cone'},/shape/)
reject({body:'static',shape:'box',size:[1,0,1]},/box/)
reject({body:'static',shape:'box',size:[1,1]},/box/)
reject({body:'static',shape:'sphere',size:[1,1,1]},/sphere/)
reject({body:'static',shape:'sphere',size:{radius:-1}},/sphere/)
reject({body:'static',shape:'capsule',size:{radius:.5,height:.8}},/capsule/)
reject({body:'static',shape:'capsule',size:{radius:.5}},/capsule/)
reject({body:'static',shape:'convex',size:[1,1,1]},/no size/)
reject({body:'static',shape:'mesh',offset:[0,1,0]},/no offset/)
reject({body:'static',shape:'box',offset:[0,'1',0]},/offset/)
reject({body:'static',shape:'box',friction:-.1},/friction/)
reject({body:'static',shape:'box',restitution:1.5},/restitution/)
reject({body:'static',shape:'box',density:3},/Unknown physics fields: density/)
reject([],/object/)
reject('box',/object/)
assert.ok(plan('object.add',{name:'Bad',physics:{body:'dynamic',shape:'mesh'}}).error)
// The selection shares the stored physics with the AI.
assert.match(L.describeSelection(s,{selection:{objects:['obj2']}}).text,/"physics":\{"body":"static","shape":"mesh","friction":0.4\}/)
// Other edits keep physics, and null removes it.
apply('object.edit',{id:'obj2',note:'hero'})
assert.equal(s.records.obj2.content.physics.shape,'mesh')
apply('object.edit',{id:'obj2',physics:null})
assert.ok(!('physics' in s.records.obj2.content))
// A stored record with broken physics fails validation.
s.records.bad1={id:'bad1',type:'object',content:{...s.records.obj4.content,physics:{body:'dynamic',shape:'mesh'}}}
assert.equal(L.validate(s,['bad1']).length,1)
delete s.records.bad1
console.log('Physics fields, mesh and mass rules, defaults left out, null removal and selection text OK')
