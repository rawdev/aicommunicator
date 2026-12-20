import assert from 'node:assert/strict'
import * as T from 'three'
import {pine,pineSpec,external,updateLOD,disposeCache} from '../src/lod.js'
import {sceneRows} from './test-fixtures.mjs'
import {objectFor,exportGlb} from '../src/model.js'
const rows=sceneRows().map((item,i)=>({...item,id:'obj'+i})),cache=new Map()
const item=rows.find(x=>x.kind==='tree')
const instances=Array.from({length:100},(_,i)=>objectFor({...item,id:'id'+i},new Map(),cache))
assert.equal(cache.size,1)
const root=instances[0]
root.position.set(0,0,0);root.scale.setScalar(1)
assert.notDeepEqual(root.position.toArray(),instances[1].position.toArray())
const counts=root.children.map((o,i)=>{
 assert.equal(o.geometry,instances[1].children[i].geometry)
 o.geometry.computeBoundingBox()
 assert.ok(Math.abs(o.geometry.boundingBox.max.y-pineSpec.height)<1e-5)
 assert.ok(Math.abs(o.geometry.boundingBox.min.y)<1e-6)
 assert.deepEqual(o.geometry.attributes.position.array,pine(item,new Map()).children[i].geometry.attributes.position.array)
 return o.geometry.attributes.position.count/3
})
assert.ok(counts[0]>counts[1]&&counts[1]>counts[2])
const cam=new T.PerspectiveCamera(56,1,.1,1000)
for(const [z,i] of [[4,0],[10,0],[12,1],[10,1],[39,2],[32,2],[23,1],[4,0]]){
 cam.position.z=z;updateLOD(root,cam)
 assert.equal(root.detail.level,i)
 assert.equal(root.children.filter(m=>m.visible).length,1)
 assert.equal(root.userData.aicRecord,'id0')
}
let g=new T.Group()
for(const name of ['pine_LOD0','pine_LOD2']){const m=new T.Mesh(new T.BoxGeometry());m.name=name;g.add(m)}
external(g);assert.deepEqual(g.detail.missing,[1]);assert.deepEqual(g.detail.actual,[0,0,2]);updateLOD(g,cam,1);assert.equal(g.detail.levels[1],g.children[0]);updateLOD(g,cam,2);assert.ok(g.children[1].visible)
disposeCache(cache)
globalThis.FileReader=class{
 readAsArrayBuffer(blob){blob.arrayBuffer().then(bytes=>{this.result=bytes;this.onloadend()})}
}
const exportStage=new T.Group()
const lodTree=objectFor(item,new Map())
updateLOD(lodTree,cam)
exportStage.add(lodTree)
const rootChildren=async options=>{
 const file=await exportGlb(exportStage,options)
 const length=new DataView(file).getUint32(12,true)
 const json=JSON.parse(new TextDecoder().decode(new Uint8Array(file,20,length)))
 return json.nodes[json.scenes[0].nodes[0]].children.map(i=>json.nodes[i])
}
assert.equal((await rootChildren()).length,1)
assert.deepEqual((await rootChildren({lods:true})).map(n=>n.name),['LOD0','LOD1','LOD2'])
console.log('Pine triangles',counts,'shared assets and transition tests OK')
