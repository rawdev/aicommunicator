import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

export const pineSpec={generator:'pine',version:1,seed:482,height:3.22,pivot:'base',levels:[0,1,2],collision:{kind:'cylinder',radius:.18,height:2.6}}
const random=seed=>()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)
function pineGeometry(level,color,spec){
 const geo=[],rng=random(spec.seed)
 function part(g,x,y,z,c){
  g=g.toNonIndexed()
  g.translate(x,y,z)
  const colors=new Float32Array(g.attributes.position.count*3)
  for(let i=0;i<colors.length;i+=3)c.toArray(colors,i)
  g.setAttribute('color',new T.BufferAttribute(colors,3))
  geo.push(g)
 }
 const base=new T.Color(color)
 part(new T.CylinderGeometry(.105,.18,1.35,[10,7,4][level]),0,.675,0,new T.Color('#895440'))
 // Keep the major whorls, trunk and crown tip fixed across all levels.
 for(let i=0;i<3;i++){
  const y=.66+i*.64,r=.95-i*.195,h=i===2?spec.height-y:1.48-i*.12
  const c=base.clone().multiplyScalar(.72+i*.22)
  part(new T.ConeGeometry(r,h,[14,9,5][level]),0,y+h/2,0,c)
  for(let n=0;n<10;n++){
   const a=n*Math.PI/5+i*.37,dy=rng()*.11,shade=.74+rng()*.36
   if(level===2||level===1&&n%2)continue
   part(new T.ConeGeometry(.31*r,.57*h,level?4:6),Math.sin(a)*r*.71,y+h*.245+dy,Math.cos(a)*r*.71,c.clone().multiplyScalar(shade))
  }
 }
 const merged=mergeGeometries(geo)
 const bark=geo[0].attributes.position.count
 merged.addGroup(0,bark,0)
 merged.addGroup(bark,merged.attributes.position.count-bark,1)
 merged.computeVertexNormals()
 return merged
}
export function pine(item,cache,spec=pineSpec){
 const key=JSON.stringify([item.assetKey,item.color,spec])
 if(!cache.has(key)){
  const mat=['bark','leaves'].map(name=>new T.MeshStandardMaterial({name,flatShading:true,vertexColors:true,roughness:.9}))
  cache.set(key,spec.levels.map(i=>new T.Mesh(pineGeometry(i,item.color,spec),mat)))
 }
 const root=new T.Group()
 root.add(...cache.get(key).map(m=>m.clone()))
 return setup(root,root.children,spec.height)
}
function setup(root,levels,height){
 root.detail={levels:[...levels],height,level:0}
 root.detail.levels.forEach((o,i)=>o.visible=i===0)
 return root
}
// External convention: all direct children of a GLB root are named LOD0, LOD1, LOD2.
export function external(root){
 const levels=[]
 for(const child of root.children){
  const m=/^(?:.*_)?LOD([012])$/i.exec(child.name)
  if(!m||levels[+m[1]])return root
  levels[+m[1]]=child
 }
 if(!levels.length)return root
 const first=levels.find(Boolean)
 const bounds=new T.Box3().setFromObject(first.clone())
 setup(root,[first,levels[1]||levels[0]||first,levels[2]||levels[1]||first],Math.max(.1,bounds.max.y-bounds.min.y))
 root.detail.missing=[0,1,2].filter(i=>!levels[i])
 root.detail.actual=root.detail.levels.map(m=>levels.indexOf(m))
 return root
}
const world=new T.Vector3()
export function updateLOD(root,camera,force=-1){
 const d=root.detail
 if(!d)return
 const dist=camera.position.distanceTo(root.getWorldPosition(world))
 const size=d.height*Math.abs(root.scale.y)*camera.projectionMatrix.elements[5]/(2*Math.max(.01,dist))
 let i=d.level
 if(force>=0)i=force
 else if(size>.34)i=0
 else if(size<.086)i=2
 else if(i===0&&size<.28||i===2&&size>.112)i=1
 if(i!==d.level){
  d.levels[d.level].visible=false
  d.levels[i].visible=true
  d.level=i
 }
}
export function disposeCache(cache){
 for(const meshes of cache.values()){
  for(const m of meshes)m.geometry.dispose()
  for(const mat of meshes[0].material)mat.dispose()
 }
 cache.clear()
}
