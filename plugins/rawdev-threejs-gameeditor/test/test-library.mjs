import assert from 'node:assert/strict'
import * as T from 'three'
import {zipSync,unzipSync,strToU8} from 'three/addons/libs/fflate.module.js'
import '../dist/logic.js'
import {objectFor} from '../src/model.js'
import {resolveRows,filesFor,inspectRoot} from '../src/library.js'
import {packLibrary,unpackLibrary} from '../src/transfer.js'
import {sceneRows} from './test-fixtures.mjs'
const L=globalThis.__aicPlugin,state={records:{},files:{f1:{},f2:{},f3:{}}}
function run(op,input,ok=true){
 const id='id'+Object.keys(state.records).length
 const res=L.plan(state,{op,input,as:id},{stepIndex:0})
 if(!ok){assert.ok(res.error,op+' should fail');return}
 assert.ok(!res.error,res.summary)
 for(const c of res.changes)state.records[c.id]={id:c.id,type:c.type,content:c.after}
 assert.deepEqual(L.validate(state,Object.keys(state.records)),[])
 return id
}
for(const {locked,...o} of sceneRows())run('object.add',o)
const data=()=>L.project(state).json
assert.equal(data().objects.length,40)
const model={kind:'model',name:'Pine',file:'f1',hash:'a'.repeat(64),key:'root',index:0,levels:[0],slots:['bark'],bounds:[-.5,0,-.5,.5,3,.5]}
const a=run('asset.import',model)
run('asset.import',model,false)
const v2={...model,hash:'b'.repeat(64),file:'f2',previous:a}
for(const patch of [{key:'other'},{key:''},{slots:[]},{file:'missing'},{levels:[1,1]}])run('asset.import',{...v2,...patch},false)
const b=run('asset.import',v2)
assert.equal(state.records[b].content.series,a)
assert.equal(state.records[b].content.version,2)
const c=run('asset.import',{...model,file:'f3',hash:'c'.repeat(64),bounds:[-1,0,-1,1,10,1]})
run('asset.lod',{name:'Set',parts:[a,c]},false)
const lod=run('asset.lod',{name:'Set',parts:[a,b]})
const img=run('asset.import',{name:'wood',kind:'texture',hash:'f'.repeat(64),file:'f3',format:'png',size:[8,8]})
const material=run('asset.material',{name:'bark',maps:{baseColor:img,roughness:img,metalness:img,normal:img,ao:img,height:img}})
const id='id24',prev=structuredClone(state.records[id].content)
run('object.material',{id,slot:'bark',material})
run('object.model',{id,model:a})
run('object.model',{id,model:b})
run('object.model',{id,model:a})
assert.deepEqual(state.records[id].content,{...prev,surfaces:[{slot:'bark',material}],model:a})
run('object.material',{id,slot:'leaves',material},false)
run('object.model',{id,model:lod})
run('object.lock',{id,locked:true})
run('object.model',{id,model:b},false)
run('object.material',{id,slot:'bark',material:''},false)
const rows=resolveRows(data().objects,data().assets)
assert.equal(filesFor(rows).size,3)
const files=new Map()
for(const file of ['f1','f2']){
 const group=new T.Group(),mesh=new T.Mesh(new T.BoxGeometry(),new T.MeshStandardMaterial({name:'bark'}))
 group.add(mesh);files.set(file,group)
 assert.deepEqual(inspectRoot(mesh).slots,['bark'])
}
files.set('f3',{bitmap:{}})
const obj=objectFor(rows[24],files)
assert.equal(obj.detail.levels.length,3)
const mat=obj.children[0].material
assert.equal(mat.map.colorSpace,T.SRGBColorSpace)
assert.equal(mat.normalMap.colorSpace,T.NoColorSpace)
assert.equal(files.get('f1').children[0].material.map,null)
assert.ok(mat.roughnessMap&&mat.metalnessMap&&mat.aoMap&&mat.bumpMap)
const many=resolveRows(Array.from({length:100},(_,n)=>({...prev,id:'obj'+n,model:a})),data().assets)
assert.equal(filesFor(many).size,1)
assert.equal(new Set(many.map(row=>objectFor(row,files).geometry)).size,1)
const invalid=zipSync({'../unsafe':new Uint8Array(2)})
await assert.rejects(unpackLibrary(invalid))
const pkg=await packLibrary([{name:'Wood',kind:'pattern',version:1,id:'tex',colors:['#cc4111','#333333'],seed:1,pattern:'bark'}])
const unpacked=await unpackLibrary(pkg)
assert.equal(unpacked.steps[0].op,'asset.pattern')
const bad=unzipSync(pkg)
bad['library.json']=strToU8(JSON.stringify({format:'aic.scene.assets',version:1,entries:[{name:'Lost',id:'m',kind:'model',hash:model.hash,path:'files/'+model.hash+'.glb'}]}))
await assert.rejects(unpackLibrary(zipSync(bad)))
await assert.rejects(packLibrary([{...model,id:'ast1'}],()=>new Uint8Array(12)))
console.log('40 placements, 100 instances, 6 PBR channels, LOD, reimport, rollback, locks and invalid ZIP checks OK')
const target='id25',before=data().objects.find(o=>o.id===target),cache=new Map()
const pristine=objectFor(before,new Map(),cache)
const part={id:target,part:'bark',scale:[1.75,1,1.75],offset:[0,0,0],taper:1.1}
run('object.part',{...part,id},false)
run('object.part',{...part,part:'bad'},false)
run('object.part',{...part,scale:[1,-1,0]},false)
run('object.part',part)
const shaped=objectFor(data().objects.find(o=>o.id===target),new Map(),cache)
for(let i=0;i<3;i++){
 const original=pristine.children[i].geometry,copy=shaped.children[i].geometry
 assert.notEqual(original,copy)
 const split=copy.groups[0].count*3
 const a=original.attributes.position.array,b=copy.attributes.position.array
 assert.deepEqual(a.slice(split),b.slice(split))
 assert.notDeepEqual(a.slice(0,split),b.slice(0,split))
 assert.ok(Math.abs(copy.boundingBox.min.y)<1e-6)
}
const patch={id:target,layer:'moss',slot:'bark',rect:[.25,.2,.75,.5],channel:'baseColor',texture:img}
run('object.region',{...patch,id},false)
run('object.region',{...patch,rect:[0,1,0,0]},false)
run('object.region',{...patch,color:'#cc3399'},false)
run('object.region',patch)
assert.ok(L.extractRefs(state.records[target]).some(x=>x.to===img))
run('object.region',{id:target,slot:'bark',layer:'moss',reset:true})
run('object.part',{id:target,part:'bark',reset:true})
assert.equal(state.records[target].content.shapes.length,0)
assert.equal(state.records[target].content.regions.length,0)
console.log('Independent mesh edits across 3 LODs, UV validation and resets OK')
