import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js'
import {pineSpec} from './lod.js'
// Local bounds of the built-in primitives before scale. Models need bounds measured on screen.
const unitBounds={box:[-.5,-.5,-.5,.5,.5,.5],sphere:[-.5,-.5,-.5,.5,.5,.5],cylinder:[-.5,-.5,-.5,.5,.5,.5]}
const round=n=>+n.toFixed(5)
// Turns local bounds [min x,y,z,max x,y,z] into extents and centre in metres with the object's scale.
export function scaledBox(bounds,scale){
 return {extent:[0,1,2].map(k=>round((bounds[k+3]-bounds[k])*Math.abs(scale[k]))),center:[0,1,2].map(k=>round((bounds[k]+bounds[k+3])/2*scale[k]))}
}
// The exported physics: the record as written, plus size and offset from the bounds when size is missing.
// The game never has to guess a size. convex and mesh are built by the game from the model.
export function colliderFor(row,bounds){
 const p=row.physics
 if(!p)return undefined
 const out={body:p.body,shape:p.shape,size:p.size,offset:p.offset,mass:p.mass,friction:p.friction,restitution:p.restitution}
 if(['box','sphere','capsule'].includes(p.shape)&&!p.size){
  const b=bounds||unitBounds[row.kind]
  if(!b)throw Error('Missing model bounds for physics · '+row.id)
  const {extent:[x,y,z],center}=scaledBox(b,row.scale)
  if(p.shape==='box')out.size=[x,y,z]
  else if(p.shape==='sphere')out.size={radius:round(Math.max(x,y,z)/2)}
  else{
   const radius=round(Math.max(x,z)/2)
   out.size={radius,height:Math.max(y,round(radius*2))}
  }
  out.offset=p.offset||center
 }
 return out
}
// The scene package is plain data for any game code: scene.json plus the original GLB and texture files.
// bounds maps object IDs to local model bounds. The screen measures them for objects with physics.
export function bundleScene(rows,files,maps=[],bounds=new Map()){
 const byFile=new Map(),output={}
 function pack(file,ext,id){
  const bytes=files.get(file)
  if(!bytes)throw Error('Missing asset · '+id)
  if(!byFile.has(file)){
   const path='assets/'+(ext==='glb'?'model':'texture')+'-'+(byFile.size+1)+'.'+ext
   byFile.set(file,path);output[path]=new Uint8Array(bytes)
  }
  return byFile.get(file)
 }
 const objects=rows.map(row=>{
  const {id,name,kind,position,rotation,scale,color,assetKey,note,sourceId,pine,shapes}=row
  const item={id,name,kind,position,rotation,scale,color,assetKey,note,sourceId,pine,shapes,physics:colliderFor(row,bounds.get(id))}
  if(kind==='glb'){
   item.parts=(row.parts||[row]).map(p=>({file:pack(p.file,'glb',id),index:p.index,nodePath:p.nodePath}))
   Object.assign(item,item.parts[0])
  }
  const texture=a=>a?.file?{id:a.id,file:pack(a.file,a.format,id)}:a
  if(row.paint)item.paint=row.paint.map(m=>({...m,
   maps:Object.fromEntries(Object.entries(m.maps).map(([k,a])=>[k,texture(a)])),
   patches:m.patches?.map(p=>({...p,texture:texture(p.texture)}))
  }))
  return item
 })
 // Zones are review marks in Map Editor, so only terrain and paths are exported.
 const features=maps.filter(m=>m.kind!=='zone').map(({id,name,kind,height,width,points,color,note})=>({id,name,kind,height,width,points,color,note}))
 output['scene.json']=strToU8(JSON.stringify({format:'aic.scene',version:1,unit:'m',upAxis:'Y',rotation:'XYZ degrees',pine:pineSpec,objects,maps:features},null,2))
 return zipSync(output,{level:6})
}
