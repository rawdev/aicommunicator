import {t} from './lang.js'
import * as T from 'three'

// Named components must have an unambiguous mesh on every available detail level.
export function components(root){
 const groups=root.detail?[...new Set(root.detail.levels)]:[root]
 const maps=groups.map(group=>{
  const map=new Map()
  group.traverse(m=>{
   if(!m.isMesh||!m.geometry.attributes.position)return
   const name=String(m.userData.aicPart||m.userData.sourceId||m.name||'').replace(/(?:^|_)LOD[012]$/i,'').trim()
   const key=name||'body'
   if(key.length>120||key.startsWith('$'))return
   map.set(key,map.has(key)?null:m)
  })
  return map
 })
 const keys=[...maps[0].keys()].filter(k=>maps.every(map=>map.get(k))).slice(0,256)
 for(const map of maps)for(const k of keys)map.get(k).componentKey=k
 return keys
}
function deform(g,start,count,edit){
 const p=g.attributes.position,box=new T.Box3(),v=new T.Vector3()
 for(let i=start;i<start+count;i++)box.expandByPoint(v.fromBufferAttribute(p,i))
 const pivot=box.getCenter(new T.Vector3());pivot.y=box.min.y
 const h=Math.max(1e-6,box.max.y-box.min.y),shift=new T.Vector3().fromArray(edit.offset),scale=new T.Vector3().fromArray(edit.scale)
 for(let i=start;i<start+count;i++){
  v.fromBufferAttribute(p,i).sub(pivot)
  const width=1+(edit.taper-1)*v.y/h
  v.x*=width;v.z*=width;v.multiply(scale).add(pivot).add(shift)
  p.setXYZ(i,v.x,v.y,v.z)
 }
 p.needsUpdate=true
 g.computeVertexNormals();g.computeBoundingBox();g.computeBoundingSphere()
}
export function shapeObject(root,row){
 if(row.kind==='glb')components(root)
 else if(row.kind!=='tree')root.componentKey='body'
 if(!row.shapes?.length)return
 const modified=new Set(),found=new Set()
 root.traverse(m=>{
  if(!m.isMesh)return
  for(const edit of row.shapes){
   const pine=row.kind==='tree'
   if(!pine&&m.componentKey!==edit.part)continue
   if(!modified.has(m)){
    if(pine||row.kind==='glb')m.geometry=m.geometry.clone()
    modified.add(m)
   }
   const group=pine?m.geometry.groups[edit.part==='bark'?0:1]:null
   deform(m.geometry,group?.start||0,group?.count||m.geometry.attributes.position.count,edit)
   found.add(edit.part)
  }
 })
 root.releaseShape=()=>{if(row.kind==='tree'||row.kind==='glb')for(const m of modified)m.geometry.dispose()}
 if(found.size!==row.shapes.length){root.releaseShape();throw Error(t('부품을 찾지 못했습니다 · ')+row.id)}
}
function raster(w,h){
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h
 return canvas.getContext('2d')
}
// Bake in mesh UV coordinates, including the source map's repeat, flip and UV transform.
export function uvCanvas(map,base,max=2048){
 const image=map?.image
 const w=Math.min(max,image?.width||512),h=Math.min(max,image?.height||512)
 const ctx=raster(w,h)
 ctx.fillStyle=base;ctx.fillRect(0,0,w,h)
 if(!image)return ctx.canvas
 if(map.matrixAutoUpdate)map.updateMatrix()
 const [a,b,,c,d,,tx,ty]=map.matrix.elements
 const transform=new DOMMatrix([a,b,c,d,tx,ty])
 if(Math.abs(a*d-b*c)<1e-9)throw Error(t('UV 배율을 확인하세요.'))
 const inverse=transform.inverse()
 ctx.save();ctx.scale(w,h);ctx.transform(inverse.a,inverse.b,inverse.c,inverse.d,inverse.e,inverse.f)
 const pattern=ctx.createPattern(image,'repeat')
 pattern.setTransform(new DOMMatrix([1/image.width,0,0,(map.flipY?-1:1)/image.height,0,map.flipY?1:0]))
 ctx.fillStyle=pattern
 const xs=[tx,tx+a,tx+c,tx+a+c],ys=[ty,ty+b,ty+d,ty+b+d]
 ctx.fillRect(Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys))
 ctx.restore()
 return ctx.canvas
}
export function regionMap(map,patches,lookup){
 const channel=patches[0].channel
 const canvas=uvCanvas(map,channel==='normal'?'#8080ff':channel==='height'?'#808080':'#ffffff')
 const {width:w,height:h}=canvas,ctx=canvas.getContext('2d')
 for(const r of patches){
  const [x,y,x1,y1]=r.rect
  const rect=[x*w,y*h,(x1-x)*w,(y1-y)*h]
  ctx.globalAlpha=r.opacity
  if(r.texture)ctx.drawImage(lookup(r.texture),...rect)
  else{ctx.fillStyle=r.color;ctx.fillRect(...rect)}
 }
 const t=new T.CanvasTexture(canvas)
 t.flipY=false;t.colorSpace=channel==='baseColor'?T.SRGBColorSpace:T.NoColorSpace
 return t
}
