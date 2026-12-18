import * as T from 'three'

// Scene view and Map Editor use the same metre-based geometry. Only review mode draws zones.
export function featureMesh(record){
 const {kind,height:h,points,width,color,id}=record
 const group=new T.Group()
 group.userData.mapId=id
 const zone=kind==='zone'
 const mat=new T.MeshStandardMaterial({color,side:T.DoubleSide,roughness:1,transparent:zone,opacity:zone?.32:1,depthWrite:!zone})
 if(kind==='path'){
  const y=h+.025
  const joint=new T.CircleGeometry(width/2,24).rotateX(-Math.PI/2)
  points.forEach(([x,z],i)=>{
   const cap=new T.Mesh(joint,mat)
   cap.position.set(x,y,z);group.add(cap)
   if(!i)return
   const [a,b]=points[i-1],dx=x-a,dz=z-b
   const seg=new T.Mesh(new T.PlaneGeometry(width,Math.hypot(dx,dz)).rotateX(-Math.PI/2),mat)
   seg.position.set((a+x)/2,y,(b+z)/2)
   seg.rotation.y=Math.atan2(dx,dz)
   group.add(seg)
  })
 }else{
  const shape=new T.Shape(points.map(([x,z])=>new T.Vector2(x,-z)))
  const geometry=zone?new T.ShapeGeometry(shape):new T.ExtrudeGeometry(shape,{depth:h,bevelEnabled:false})
  const mesh=new T.Mesh(geometry.rotateX(-Math.PI/2),mat)
  if(zone)mesh.position.y=h+.045
  group.add(mesh)
 }
 return group
}
export function releaseMap(group){
 const materials=new Set(),geometries=new Set()
 group.traverse(o=>{if(o.material)materials.add(o.material);if(o.geometry)geometries.add(o.geometry)})
 for(const item of [...materials,...geometries])item.dispose()
 group.clear()
}
export function measure(p,closed){
 let n=0
 for(let i=0;i<p.length;i++){
  const [x,z]=p[i],[u,v]=p[(i+1)%p.length]
  if(closed)n+=x*v-u*z
  else if(i+1<p.length)n+=Math.hypot(x-u,z-v)
 }
 return closed?Math.abs(n)/2:n
}
