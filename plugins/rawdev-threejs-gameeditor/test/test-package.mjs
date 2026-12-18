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
