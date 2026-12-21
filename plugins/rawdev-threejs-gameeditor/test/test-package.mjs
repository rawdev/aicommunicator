import assert from 'node:assert/strict'
import {unzipSync,strFromU8} from 'three/addons/libs/fflate.module.js'
import {bundleScene} from '../src/package.js'
import {resolveRows,filesFor} from '../src/library.js'
import {pineSpec} from '../src/lod.js'
import {sceneRows} from './test-fixtures.mjs'
const read=zip=>{
 const entries=unzipSync(zip)
 return {entries,scene:JSON.parse(strFromU8(entries['scene.json']))}
}
// Primitives and pines only: the package is scene.json and nothing else.
const rows=sceneRows().map((row,i)=>({...row,id:'obj'+(i+1),note:i===3?'spawn here':''}))
const plain=read(bundleScene(rows,new Map()))
assert.deepEqual(Object.keys(plain.entries),['scene.json'])
const {scene}=plain
assert.equal(scene.format,'aic.scene');assert.equal(scene.version,1);assert.equal(scene.unit,'m');assert.equal(scene.upAxis,'Y')
assert.deepEqual(scene.pine,pineSpec)
assert.equal(scene.objects.length,40)
const crate=scene.objects[3]
for(const key of ['id','name','kind','position','rotation','scale','color','assetKey','note'])assert.ok(key in crate,key)
assert.deepEqual([crate.id,crate.name,crate.kind,crate.note],['obj4','Crate 3','box','spawn here'])
assert.equal(scene.objects[30].assetKey,'spruce')
assert.equal(scene.maps.length,0)
// Records written before roles were removed keep their field in AIC, but the package leaves it out.
const old=read(bundleScene([{...rows[0],role:'track'}],new Map())).scene
assert.ok(!('role' in old.objects[0]))
const text=strFromU8(plain.entries['scene.json'])
for(const word of ['role','game','logic','forest-run','player'])assert.ok(!text.includes(word),word)
console.log('Scene package with 40 placements, field list, notes and no game fields OK')

// GLB and texture originals: only referenced files, each packed once, missing files fail.
const library=[
 {id:'ast1',kind:'model',name:'Hero',version:1,file:'f-model',hash:'a'.repeat(64),index:0,key:'Hero',slots:['skin'],levels:[0],bounds:[0,0,0,1,2,1],motion:{bones:12,fps:30,clips:[{name:'Walk',duration:1}]}},
 {id:'ast2',kind:'texture',name:'Skin',version:1,file:'f-tex',hash:'b'.repeat(64),format:'png',size:[8,8]},
 {id:'ast3',kind:'material',name:'Skin',version:1,maps:{baseColor:'ast2'}},
 {id:'ast4',kind:'texture',name:'Unused',version:1,file:'f-unused',hash:'c'.repeat(64),format:'jpg',size:[8,8]}
]
const objects=[
 {...rows[0],id:'obj1',kind:'box',model:'ast1',assetKey:'hero',surfaces:[{slot:'skin',material:'ast3'}]},
 {...rows[1],id:'obj2',kind:'box',model:'ast1',name:'Hero copy'},
 {...rows[2],id:'obj3',kind:'glb',file:'f-direct',index:2,name:'Placed GLB'}
]
const resolved=resolveRows(objects,library)
const needed=filesFor(resolved)
assert.deepEqual([...needed.keys()].sort(),['f-direct','f-model','f-tex'])
const bytes=new Map([['f-model',new Uint8Array([1,2,3])],['f-tex',new Uint8Array([4,5])],['f-direct',new Uint8Array([6])],['f-unused',new Uint8Array([7])]])
const maps=[
 {id:'map1',kind:'path',name:'Trail',points:[[0,0],[3,4]],width:2,height:0,color:'#eac384',note:'main road',locked:false},
 {id:'map2',kind:'zone',name:'Draft area',points:[[0,0],[1,0],[0,1]],height:0,color:'#6bb9ef',note:'not in game',locked:false}
]
const full=read(bundleScene(resolved,bytes,maps))
const files=Object.keys(full.entries).sort()
assert.deepEqual(files,['assets/model-1.glb','assets/model-3.glb','assets/texture-2.png','scene.json'])
assert.deepEqual([...full.entries['assets/model-1.glb']],[1,2,3])
const [hero,copy,direct]=full.scene.objects
assert.equal(hero.kind,'glb');assert.equal(hero.file,'assets/model-1.glb');assert.equal(hero.parts[0].file,'assets/model-1.glb')
assert.equal(copy.file,'assets/model-1.glb')
assert.equal(hero.paint[0].maps.baseColor.file,'assets/texture-2.png')
assert.equal(direct.file,'assets/model-3.glb');assert.equal(direct.index,2)
assert.deepEqual(full.scene.maps,[{id:'map1',name:'Trail',kind:'path',height:0,width:2,points:[[0,0],[3,4]],color:'#eac384',note:'main road'}])
assert.ok(!strFromU8(full.entries['scene.json']).includes('not in game'))
assert.throws(()=>bundleScene(resolved,new Map([['f-model',new Uint8Array(1)]])),/Missing asset/)
// A rebuild after an edit does not change the earlier package.
const before=bundleScene(rows,new Map())
rows[3].position=[9,9,9]
assert.deepEqual(read(before).scene.objects[3].position,[-2,.4,-24])
assert.deepEqual(read(bundleScene(rows,new Map())).scene.objects[3].position,[9,9,9])
console.log('Referenced GLB and texture originals, shared files, maps without zones, missing file and rebuild OK')

// Physics: written as stored, with size and offset computed from bounds when size is missing.
{
 const base={rotation:[0,0,0],color:'#5ccbb3',assetKey:'',note:'',sourceId:''}
 const physRows=[
  {...base,id:'p1',name:'Floor',kind:'box',position:[0,0,0],scale:[10,.5,8],physics:{body:'static',shape:'box'}},
  {...base,id:'p2',name:'Ball',kind:'sphere',position:[0,3,0],scale:[2,2,2],physics:{body:'dynamic',shape:'sphere',mass:3}},
  {...base,id:'p3',name:'Hero',kind:'glb',file:'f-model',index:0,position:[1,0,1],scale:[1,1,1],physics:{body:'kinematic',shape:'capsule',friction:.9}},
  {...base,id:'p4',name:'Rock',kind:'glb',file:'f-model',index:0,position:[4,0,0],scale:[-2,1,1],physics:{body:'static',shape:'box',offset:[0,.2,0]}},
  {...base,id:'p5',name:'Crate',kind:'box',position:[2,1,0],scale:[1,1,1],physics:{body:'dynamic',shape:'box',size:[.9,.9,.9],restitution:.1}},
  {...base,id:'p6',name:'Cliff',kind:'glb',file:'f-model',index:0,position:[0,0,9],scale:[1,1,1],physics:{body:'static',shape:'mesh'}},
  {...base,id:'p7',name:'Barrel',kind:'glb',file:'f-model',index:0,position:[0,0,6],scale:[1,1,1],physics:{body:'dynamic',shape:'convex'}},
  {...base,id:'p8',name:'Decor',kind:'cylinder',position:[0,0,0],scale:[1,1,1]}
 ]
 const heroBounds=[-.3,0,-.2,.3,1.8,.2]
 const bounds=new Map([['p3',heroBounds],['p4',[-1,0,-.5,1,.6,.5]]])
 const out=read(bundleScene(physRows,new Map([['f-model',new Uint8Array([1])]]),[],bounds)).scene.objects
 const byId=Object.fromEntries(out.map(o=>[o.id,o]))
 assert.deepEqual(byId.p1.physics,{body:'static',shape:'box',size:[10,.5,8],offset:[0,0,0]})
 assert.deepEqual(byId.p2.physics,{body:'dynamic',shape:'sphere',size:{radius:1},offset:[0,0,0],mass:3})
 assert.deepEqual(byId.p3.physics,{body:'kinematic',shape:'capsule',size:{radius:.3,height:1.8},offset:[0,.9,0],friction:.9})
 // A negative scale keeps a positive size and mirrors the centre. A given offset is kept.
 assert.deepEqual(byId.p4.physics,{body:'static',shape:'box',size:[4,.6,1],offset:[0,.2,0]})
 assert.deepEqual(byId.p5.physics,{body:'dynamic',shape:'box',size:[.9,.9,.9],restitution:.1})
 assert.deepEqual(byId.p6.physics,{body:'static',shape:'mesh'})
 assert.deepEqual(byId.p7.physics,{body:'dynamic',shape:'convex'})
 assert.ok(!('physics' in byId.p8))
 // A short model gets a capsule no shorter than its diameter.
 const flat=read(bundleScene([{...physRows[2]}],new Map([['f-model',new Uint8Array([1])]]),[],new Map([['p3',[-1,0,-1,1,.5,1]]]))).scene.objects[0]
 assert.deepEqual(flat.physics.size,{radius:1,height:2})
 // A model without measured bounds cannot get a computed size.
 assert.throws(()=>bundleScene([physRows[2]],new Map([['f-model',new Uint8Array([1])]])),/Missing model bounds for physics · p3/)
 const centred=read(bundleScene([{...physRows[3],scale:[2,1,1]}],new Map([['f-model',new Uint8Array([1])]]),[],new Map([['p4',[0,0,0,1,1,1]]]))).scene.objects[0]
 assert.deepEqual(centred.physics.size,[2,1,1])
 const noOffset=read(bundleScene([{...physRows[3],scale:[-2,1,1],physics:{body:'static',shape:'box'}}],new Map([['f-model',new Uint8Array([1])]]),[],new Map([['p4',[0,0,0,1,1,1]]]))).scene.objects[0]
 assert.deepEqual(noOffset.physics.offset,[-1,.5,.5])
 console.log('Physics in scene.json, sizes and offsets from bounds and scale, convex and mesh without size OK')
}
