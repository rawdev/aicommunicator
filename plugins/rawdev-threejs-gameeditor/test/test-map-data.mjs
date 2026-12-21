import assert from 'node:assert/strict'
import {unzipSync,strFromU8} from 'three/addons/libs/fflate.module.js'
import {Box3} from 'three'
import {featureMesh,measure,releaseMap} from '../src/map-geometry.js'
import {sceneRows} from './test-fixtures.mjs'
import {bundleScene} from '../src/package.js'
import '../dist/logic.js'
const plugin=globalThis.__aicPlugin
const s={records:{},files:{}}
const plan=(op,input)=>plugin.plan(s,{op,input},{stepIndex:0})
const apply=(op,input)=>{
 const r=plan(op,input)
 assert.ok(!r.error,JSON.stringify(r))
 const c=r.changes[0],id=c.prefix?'map'+(1+Object.keys(s.records).length):c.id
 if(!c.after)delete s.records[id]
 else s.records[id]={id,type:c.type,content:c.after}
 assert.deepEqual(plugin.validate(s,[id]),[])
 return id
}
const polygon=[[0,0],[6,0],[6,-5],[0,-5]]
const id=apply('map.add',{kind:'terrain',points:polygon,name:'언덕',height:3})
assert.equal(measure(polygon,true),30)
assert.equal(measure([[0,0],[3,4]],false),5)
for(const bad of [[[0,0],[1,1],[0,1],[1,0]],[[0,0],[1,0],[2,0]],[...polygon,[0,0]],[[0,1],[NaN,0],[1,2]],[[0,0],[0,1]]]){
 assert.ok(plan('map.edit',{id,points:bad}).error)
}
assert.ok(plan('map.edit',{id,width:2}).error)
apply('map.lock',{id,locked:true})
assert.ok(plan('map.edit',{id,height:2}).error)
assert.ok(plan('map.remove',{id}).error)
apply('map.lock',{id,locked:false})
apply('map.edit',{id,height:2})
apply('map.add',{kind:'path',name:'길',points:[[0,0],[3,4]],width:1})
const zone=apply('map.add',{kind:'zone',name:'후보',points:polygon,note:'not in game'})
const {maps}=plugin.project(s).json
assert.equal(maps.length,3)
const mesh=featureMesh(maps[0]),bounds=new Box3().setFromObject(mesh)
assert.ok(Math.abs(bounds.max.y-2)<1e-5&&Math.abs(bounds.min.z+5)<1e-5)
releaseMap(mesh)
const zip=unzipSync(bundleScene(sceneRows().map((row,i)=>({...row,id:'obj'+i})),new Map(),maps))
const text=strFromU8(zip['scene.json'])
assert.equal(JSON.parse(text).maps.length,2)
assert.ok(!text.includes('not in game'))
const pick=plugin.describeSelection(s,{selection:{rev:'h1',mapReview:{id,mode:'pick',points:[]}},current:'h2'})
assert.match(pick.text,/changed after pick/);assert.deepEqual(pick.targets,[id])
apply('map.remove',{id:zone})
assert.equal(plugin.project(s).json.maps.length,2)
console.log('PASS measurements, invalid geometry, locks, revisions, 3D, scene package maps, removal')
