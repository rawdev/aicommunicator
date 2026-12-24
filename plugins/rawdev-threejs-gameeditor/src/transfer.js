import {t} from './lang.js'
import {strToU8,strFromU8,zipSync,unzipSync} from 'three/addons/libs/fflate.module.js'
import {parse,release} from './model.js'
import {digest,decodeImage,inspectRoot} from './library.js'
const bad=()=>{throw Error(t('에셋 ZIP의 경로, 버전, 참조 또는 파일이 올바르지 않습니다.'))}
const limit=256*1024*1024
const safeName=(v,fallback)=>String(v||'').trim().replace(/^\$/,'_').slice(0,120)||fallback
export async function inspectFile(bytes,name,canvas,deep=false){
 const hash=await digest(bytes)
 if(canvas)canvas.hidden=true
 if(new Uint8Array(bytes)[0]!==0x67){
  const {format,size,bitmap}=await decodeImage(bytes)
  if(canvas){
   canvas.width=256;canvas.height=92
   const ratio=Math.min(256/size[0],92/size[1]),w=size[0]*ratio,h=size[1]*ratio
   canvas.getContext('2d').drawImage(bitmap,(256-w)/2,(92-h)/2,w,h);canvas.hidden=false
  }
  bitmap.close()
  return [{kind:'texture',name:safeName(name,'Texture'),hash,size,format}]
 }
 const scene=await parse(bytes)
 try{
  const records=[],counts=new Map()
  function walk(o,index,nodePath,parents){
   const key=String(o.userData.aicSource||o.userData.sourceId||o.userData.aicRecord||o.name||'').trim().slice(0,200)
   const title=safeName(o.name,name||'GLB '+(index+1))
   const trail=[...parents,title]
   const childMesh=deep&&!o.rigInfo&&nodePath.length<64?o.children.map((c,i)=>walk(c,index,[...nodePath,i],trail)).some(Boolean):!!o.getObjectByProperty('isMesh',true)
   const included=o.isMesh||childMesh
   if(included){
    counts.set(key,(counts.get(key)||0)+1)
    records.push({o,key,trail,index,nodePath,title})
   }
   return included
  }
  scene.children.forEach((o,index)=>walk(o,index,[],[]))
  if(!records.length)throw Error(t('불러올 메시가 없습니다.'))
  return records.reverse().sort((a,b)=>a.index-b.index||a.nodePath.length-b.nodePath.length).map(({o,key,trail,index,nodePath,title})=>{
   const info={kind:'model',hash,index,key:counts.get(key)===1&&!key.startsWith('$')?key:'',name:title,...inspectRoot(o)}
   if(nodePath.length)info.nodePath=nodePath
   Object.defineProperty(info,'trail',{value:trail.join(' / ')})
   return info
  })
 }finally{release(scene)}
}
const path=a=>'files/'+a.hash+'.'+(a.format||'glb')
export async function packLibrary(library,read){
 const out={},entries=[]
 let size=0
 const byId=new Map(library.map(a=>[a.id,a])),ordered=new Set(),stack=new Set()
 function visit(id){
  if(ordered.has(id))return
  const a=byId.get(id)
  if(!a||stack.has(id))bad()
  stack.add(id)
  for(const dep of [a.previous,...(a.parts||[]),...Object.values(a.maps||{})])if(dep)visit(dep)
  stack.delete(id);ordered.add(id)
 }
 for(const a of library)visit(a.id)
 for(const id of ordered){
  const {file,...a}=byId.get(id)
  if(file){
   const p=path(a)
   if(!out[p]){
    const bytes=await read(file)
    if(await digest(bytes)!==a.hash)bad()
    size+=bytes.byteLength
    out[p]=new Uint8Array(bytes)
   }
   a.path=p
  }
  entries.push(a)
 }
 out['library.json']=strToU8(JSON.stringify({format:'aic.scene.assets',version:1,entries}))
 if(size+out['library.json'].length>limit||entries.length>200||out['library.json'].length>2*1024*1024)throw Error(t('에셋 ZIP은 200개, 256 MiB 이내로 구성하세요.'))
 return zipSync(out,{level:4})
}
export async function unpackLibrary(bytes){
 const names=new Set()
 let total=0
 const files=unzipSync(new Uint8Array(bytes),{filter:f=>{
  if(names.has(f.name)||!/^files\/[a-f0-9]{64}\.(glb|png|jpg|webp)$/.test(f.name)&&f.name!=='library.json')bad()
  names.add(f.name);total+=f.originalSize
  if(total>limit||names.size>201||f.name==='library.json'&&f.originalSize>2*1024*1024)bad()
  return true
 }})
 if(!files['library.json'])bad()
 const {format,version,entries}=JSON.parse(strFromU8(files['library.json']))
 if(format!=='aic.scene.assets'||version!==1||!Array.isArray(entries)||!entries.length||entries.length>200)bad()
 const verified=new Map(),refs=new Map(),steps=[],history=new Map()
 const ref=id=>refs.get(id)||bad()
 for(const {id,kind,name,previous,version,series,...a} of entries){
  if(typeof id!=='string'||refs.has(id)||typeof name!=='string'||name.startsWith('$')||!name.trim())bad()
  const input={name}
  const parent=history.get(previous)
  if(previous){
   if(!parent||parent.version+1!==version||series!==parent.series||parent.next)bad()
   parent.next=id;input.previous=ref(previous)
  }else if(version!==1||series!==undefined)bad()
  history.set(id,{version,series:series||id})
  let op='asset.'+kind
  if(['model','texture'].includes(kind)){
   op='asset.import'
   if(!files[a.path]||path(a)!==a.path)bad()
   if(!verified.has(a.path)){
    const data=files[a.path]
    verified.set(a.path,await inspectFile(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),name,null,true))
   }
   const meta=verified.get(a.path).find(m=>m.index===a.index&&JSON.stringify(m.nodePath||[])===JSON.stringify(a.nodePath||[]))
   if(!meta||meta.hash!==a.hash||meta.kind!==kind||meta.format!==a.format)bad()
   Object.assign(input,meta,{name,file:a.path})
  }else if(kind==='material'){
   input.maps=Object.fromEntries(Object.entries(a.maps).map(([k,v])=>[k,ref(v)]))
   for(const k of ['color','repeat','roughness'])if(a[k]!==undefined)input[k]=a[k]
  }else if(kind==='lod')input.parts=a.parts.map(ref)
  else if(kind==='pine')Object.assign(input,{height:a.height,seed:a.seed,color:a.color})
  else if(kind==='pattern')Object.assign(input,{pattern:a.pattern,seed:a.seed,colors:a.colors})
  else bad()
  const as='$asset'+steps.length
  steps.push({op,input,as});refs.set(id,as)
 }
 if(verified.size+1!==names.size)bad()
 return {steps,files}
}
