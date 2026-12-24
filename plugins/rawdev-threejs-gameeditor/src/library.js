import {t} from './lang.js'
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js'
import {components,regionMap} from './detail.js'
import * as T from 'three'
import {pineSpec,external} from './lod.js'

export const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
export function slotName(mat){return mat.name.trim()||'surface'}
export function inspectRoot(root){
 const copy=root.rigInfo?cloneRig(root):root.clone()
 copy.position.set(0,0,0);copy.quaternion.identity();copy.scale.setScalar(1)
 copy.updateMatrixWorld(true)
 const info=external(copy).detail
 const levels=info?[...new Set(info.actual)].sort():[0]
 const groups=info?[...new Set(info.levels)]:[copy]
 const slots=groups.map(group=>{
  const mats=new Map()
  group.traverse(m=>{
   if(!m.isMesh)return
   for(const mat of [].concat(m.material)){
    const key=slotName(mat)
    if(!m.geometry.attributes.uv||!mat.isMeshStandardMaterial||mats.has(key)&&mats.get(key)!==mat)mats.set(key,null)
    else mats.set(key,mat)
   }
  })
  return [...mats].filter(([k,v])=>v&&k.length<=120&&!k.startsWith('$')).map(([key])=>key)
 })
 const box=new T.Box3().setFromObject(copy)
 if(box.isEmpty())throw Error(t('빈 모델입니다.'))
 const motion=root.rigInfo?{motion:{...root.rigInfo,clips:root.animations.map((c,i)=>({name:c.name||'Clip '+(i+1),duration:+c.duration.toFixed(6)}))}}:{}
 return {...motion,components:components(copy),slots:slots[0].filter(key=>slots.every(l=>l.includes(key))),levels,bounds:[...box.min.toArray(),...box.max.toArray()].map(n=>+n.toFixed(5))}
}
export function resolveRows(objects,library){
 const byId=new Map(library.map(a=>[a.id,a]))
 function asset(id){
  if(!byId.has(id))throw Error(t('누락된 에셋 · ')+id)
  return byId.get(id)
 }
 const source=a=>({file:a.file,index:a.index,nodePath:a.nodePath,hash:a.hash})
 return objects.map(o=>{
  const row={...o}
  if(o.model){
   const a=asset(o.model)
   delete row.file;delete row.index
   if(a.kind==='pine'){
    row.kind='tree';row.color=a.color;row.pine={...pineSpec,height:a.height,seed:a.seed}
   }else{
    row.kind='glb'
    row.parts=a.kind==='lod'?a.parts.map(id=>source(asset(id))):[source(a)]
    Object.assign(row,row.parts[0])
   }
  }
  if(o.surfaces?.length)row.paint=o.surfaces.map(({slot,material})=>{
   const m=asset(material)
   const maps=Object.fromEntries(Object.entries(m.maps).map(([key,id])=>[key,asset(id)]))
   return {slot,color:m.color,roughness:m.roughness,repeat:m.repeat,maps}
  })
  if(o.regions?.length){
   row.paint=row.paint||[]
   for(const patch of o.regions){
    let m=row.paint.find(x=>x.slot===patch.slot)
    if(!m){m={slot:patch.slot,maps:{}};row.paint.push(m)}
    ;(m.patches??=[]).push({...patch,texture:patch.texture?asset(patch.texture):undefined})
   }
  }
  return row
 })
}
export function filesFor(rows){
 const files=new Map()
 for(const row of rows){
  if(row.kind==='glb')for(const p of row.parts||[row])files.set(p.file,{...p,type:'model',id:row.id})
  for(const m of row.paint||[])for(const tex of [...Object.values(m.maps),...(m.patches||[]).map(p=>p.texture).filter(Boolean)])if(tex.file)files.set(tex.file,{...tex,type:'texture',id:row.id})
 }
 return files
}
export async function decodeImage(bytes){
 const u=new Uint8Array(bytes),s=String.fromCharCode(...u.slice(0,12))
 const format=s.startsWith('\x89PNG\r\n\x1a\n')?'png':s.startsWith('\xff\xd8\xff')?'jpg':s.startsWith('RIFF')&&s.slice(8)==='WEBP'?'webp':null
 if(!format)throw Error(t('PNG, JPEG, WebP 또는 정적 GLB를 선택하세요.'))
 const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/'+(format==='jpg'?'jpeg':format)}),{colorSpaceConversion:'none',imageOrientation:'from-image'})
 const size=[bitmap.width,bitmap.height]
 if(size.some(n=>n>16384)){bitmap.close();throw Error(t('최대 이미지 크기는 16384px입니다.'))}
 return {bitmap,format,size}
}
function pattern(a){
 const n=256,c=document.createElement('canvas');c.width=c.height=n
 const ctx=c.getContext('2d'),data=ctx.createImageData(n,n)
 const [lo,hi]=a.colors.map(col=>[1,3,5].map(k=>parseInt(col.slice(k,k+2),16)))
 const wave=(v,k)=>Math.sin(2*Math.PI*k*v/n)
 for(let y=0,i=0;y<n;y++)for(let x=0;x<n;x++,i+=4){
  const v=a.pattern==='bark'?x+4*wave(y+a.seed,2)+3*wave(y+x,1):y+2*wave(x,2)
  const w=.5+.25*wave(v+a.seed,17)+.16*wave(v,43)+.09*wave(3*x+y,29)
  for(let k=0;k<3;k++)data.data[i+k]=lo[k]*(1-w)+hi[k]*w
  data.data[i+3]=255
 }
 ctx.putImageData(data,0,0);return c
}
const mapProps={baseColor:'map',normal:'normalMap',roughness:'roughnessMap',metalness:'metalnessMap',ao:'aoMap',height:'bumpMap'}
export function paintObject(obj,row,files){
 if(!row.paint?.length)return
 const found=new Set(),created=[],textures=new Map()
 const glb=row.kind==='glb'
 function paint(mat){
  const slot=glb||row.kind==='tree'?slotName(mat):'surface'
  const m=row.paint.find(p=>p.slot===slot)
  if(!m)return mat
  found.add(slot)
  const next=mat.clone();created.push(next)
  if(m.maps.baseColor||m.color){next.color.set(m.color||'#ffffff');next.vertexColors=false}
  if(m.roughness!==undefined||m.maps.roughness)next.roughness=m.roughness??1
  if(m.maps.metalness)next.metalness=1
  for(const [channel,a] of Object.entries(m.maps)){
   const key=JSON.stringify([a.id,channel,m.repeat])
   if(!textures.has(key)){
    const image=a.file?files.get(a.file)?.bitmap:pattern(a)
    if(!image)throw Error(t('텍스처 누락 · ')+row.id)
    const tex=new T.Texture(image)
    // ImageBitmap ignores flipY. Reverse V for non-glTF geometry using the UV transform.
    tex.flipY=false
    tex.wrapS=tex.wrapT=T.RepeatWrapping
    const [u,v]=m.repeat||[1,1]
    tex.repeat.set(u,glb?v:-v);tex.offset.y=glb?0:1
    tex.colorSpace=channel==='baseColor'?T.SRGBColorSpace:T.NoColorSpace
    tex.needsUpdate=true;textures.set(key,tex)
   }
   next[mapProps[channel]]=textures.get(key)
   if(channel==='height')next.bumpScale=.035
  }
  for(const channel of Object.keys(mapProps)){
   const patches=m.patches?.filter(p=>p.channel===channel)
   if(!patches?.length)continue
   const prop=mapProps[channel]
   const tex=regionMap(next[prop],patches,a=>a.file?files.get(a.file)?.bitmap:pattern(a))
   textures.set(tex.uuid,tex);next[prop]=tex
   if(channel==='height')next.bumpScale=.035
  }
  return next
 }
 obj.traverse(m=>{
  if(!m.isMesh)return
  const original=m.material
  m.material=Array.isArray(original)?original.map(paint):paint(original)
  if(!glb&&row.kind!=='tree'&&original!==m.material)original.dispose()
 })
 obj.releasePaint=()=>{for(const m of created)m.dispose();for(const tex of textures.values())tex.dispose()}
 if(found.size!==row.paint.length)throw Error(t('재질 슬롯 누락 · ')+row.id)
}
