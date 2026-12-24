import {t} from './lang.js'
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js'
import {shapeObject} from './detail.js'
import {paintObject} from './library.js'
import {pine,external} from './lod.js'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
const rad=T.MathUtils.degToRad, deg=T.MathUtils.radToDeg
export function transform(o){
 return {position:o.position.toArray(),rotation:o.rotation.toArray().slice(0,3).map(deg),scale:o.scale.toArray()}
}
export async function parse(bytes){
 const view=new DataView(bytes)
 if(bytes.byteLength<28||view.getUint32(0,true)!==0x46546c67||view.getUint32(4,true)!==2||view.getUint32(8,true)!==bytes.byteLength)throw Error(t('GLB 2.0 파일을 선택하세요.'))
 const json=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,view.getUint32(12,true))))
 if(json.nodes?.some(n=>n.weights)||json.meshes?.some(m=>m.primitives.some(p=>p.targets)))throw Error('Morph targets are not supported.')
 if(json.scenes?.length!==1||json.extensionsUsed?.some(x=>/draco|meshopt|basisu|gpu_instancing/.test(x)))throw Error(t('단일 장면의 비압축 GLB만 지원합니다.'))
 if(json.buffers?.some(b=>b.uri!=null)||json.images?.some(i=>i.uri!=null||!['image/jpeg','image/png','image/webp'].includes(i.mimeType)))throw Error(t('모델과 PNG, JPEG 또는 WebP를 포함한 GLB로 저장하세요.'))
 // AIC forbids fetch and blob URLs. Decode embedded image buffers directly.
 const loader=new GLTFLoader()
 let textureError=false
 loader.register(parser=>({name:'AIC_embedded',beforeRoot(){
  parser.loadImageSource=async index=>{
   try{
    const image=parser.json.images[index],data=await parser.getDependency('bufferView',image.bufferView)
    const bitmap=await createImageBitmap(new Blob([data],{type:image.mimeType}),{colorSpaceConversion:'none'})
    const texture=new T.Texture(bitmap);texture.needsUpdate=true;return texture
   }catch(e){textureError=true;throw e}
  }
 }}))
 const {scene,animations}=await loader.parseAsync(bytes,'')
 if(animations.length||json.skins?.length){
  if(scene.children.length!==1){
   if(animations.length)throw Error(t('애니메이션은 하나의 루트 아래에 묶어서 내보내세요.'))
   const grouped=new T.Group()
   grouped.name='RiggedScene';grouped.add(...scene.children.slice());scene.add(grouped)
  }
  const root=scene.children[0]
  let count=0
  root.traverse(o=>{if(o.isBone)count++})
  root.animations=animations
  root.rigInfo={bones:count,fps:Number.isFinite(root.userData.aicFps)?T.MathUtils.clamp(root.userData.aicFps,1,240):30}
 }
 if(textureError||!scene.children.length)throw Error(t('비어 있거나 텍스처를 읽을 수 없는 장면입니다.'))
 scene.glbGenerator=typeof json.asset?.generator==='string'?json.asset.generator.trim():''
 return scene
}
export function objectFor(item,assets,cache=new Map(),spec){
 let obj
 const mesh=(geo,color)=>new T.Mesh(geo,new T.MeshStandardMaterial({color,roughness:.8}))
 if(item.kind==='glb'){
  const nodes=(item.parts||[item]).map(p=>{
   const node=(p.nodePath||[]).reduce((root,i)=>root?.children[i],assets.get(p.file)?.children[p.index])
   if(!node)throw Error(t('원본 노드를 찾지 못했습니다. ')+item.id)
   if(node.rigInfo){
    const copy=cloneRig(node)
    copy.rigInfo={...node.rigInfo};copy.animations=node.animations
    copy.traverse(m=>{if(m.isSkinnedMesh)m.frustumCulled=false})
    return copy
   }
   return node.clone()
  })
  if(nodes.length===1)obj=external(nodes[0])
  else{
   obj=new T.Group()
   nodes.forEach((node,i)=>{
    node.name='LOD'+i;node.position.set(0,0,0);node.quaternion.identity();node.scale.setScalar(1);obj.add(node)
   })
   external(obj)
  }
 }else if(item.kind==='tree'){
  obj=pine(item,cache,item.pine||spec)
 }else obj=mesh(item.kind==='box'?new T.BoxGeometry():item.kind==='sphere'?new T.SphereGeometry(.5,28,18):new T.CylinderGeometry(.5,.5,1,28),item.color)
 shapeObject(obj,item)
 paintObject(obj,item,assets)
 obj.name=item.name;obj.position.fromArray(item.position);obj.rotation.set(...item.rotation.map(rad),'XYZ');obj.scale.fromArray(item.scale)
 obj.userData={...obj.userData,aicRecord:item.id,aicSource:item.sourceId||obj.userData.aicSource||item.id,aicAssetKey:item.assetKey,aicPreview:true}
 obj.updateMatrixWorld(true)
 return obj
}
export async function exportGlb(group,{lods=false}={}){
 const scene=new T.Scene()
 for(const child of group.children){
  const copy=child.rigInfo?cloneRig(child):child.clone()
  if(child.detail&&lods){
   const unique=new Set()
   child.detail.levels.forEach((level,i)=>{
    if(unique.has(level))return
    unique.add(level)
    const node=copy.children[child.children.indexOf(level)]
    node.name='LOD'+i
    node.visible=true
   })
  }else if(child.detail)for(const c of [...copy.children])if(!c.visible)copy.remove(c)
  scene.add(copy)
 }
 return new GLTFExporter().parseAsync(scene,{binary:true,onlyVisible:false,trs:true})
}
export function release(root){
 root.traverse(o=>{o.skeleton?.dispose();o.geometry?.dispose();for(const mat of [].concat(o.material||[])){for(const v of Object.values(mat))if(v?.isTexture){v.dispose();v.image?.close?.()}mat.dispose()}})
}
