import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js'
import {pineSpec} from './lod.js'
// The scene package is plain data for any game code: scene.json plus the original GLB and texture files.
export function bundleScene(rows,files,maps=[]){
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
  const item={id,name,kind,position,rotation,scale,color,assetKey,note,sourceId,pine,shapes}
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
