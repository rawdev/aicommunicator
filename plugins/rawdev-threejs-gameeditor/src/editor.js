import {installTips} from './tooltips.js'
import {createMapEditor} from './map.js'
import {createModelReview} from './model-review.js'
import {uvCanvas} from './detail.js'
import {resolveRows,filesFor,digest,decodeImage,slotName} from './library.js'
import {packLibrary,unpackLibrary,inspectFile} from './transfer.js'
let library=[],selectedAsset=null,review=null,importing=false
const selectionIds=()=>{
 const p=payload()
 return [...p.objects,...(p.mapReview?.id?[p.mapReview.id]:[]),...(p.asset?[p.asset]:[])]
}
import {bundleScene,colliderFor,scaledBox} from './package.js'
import {updateLOD,disposeCache} from './lod.js'
import * as T from 'three'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {parse,objectFor,transform,exportGlb,release} from './model.js'
const en={"장면 패키지 ZIP":"Scene package ZIP","LOD 자동":"Auto LOD","GLB 열기":"Open GLB","상자":"Box","나무":"Tree","원기둥":"Cylinder","구":"Sphere","＋ 추가":"＋ Add","미리보기 GLB":"Preview GLB","배치 JSON":"Placement JSON","이동 W":"Move W","회전 E":"Rotate E","크기 R":"Scale R","맞춤 F":"Fit F","위에서":"Top","격자":"Grid","GLB 가져오기":"Import GLB","드래그 · 시점 회전　 우클릭 · 이동　 휠 · 확대　 Shift + 클릭 · 다중 선택":"Drag to orbit · Right drag to pan · Wheel to zoom · Shift-click to select multiple","객체":"Objects","이름":"Name","색상":"Color","고정밀 에셋 키":"High-detail asset key","설계 메모":"Design note","잠금":"Lock","복제":"Duplicate","삭제":"Delete","선택을 AI에 전달":"Send selection to AI","AIC 연결 중…":"Connecting to AIC…","Y ↑　1칸 = 1m":"Y ↑　1 grid step = 1 m","취소":"Cancel","원본 파일을 확인하세요.":"Check the original file.","선택 전달 완료":"Selection sent","잠금 해제":"Unlock","저장 완료 · ":"Saved · ","저장됨 · ":"Saved · ","장면 객체 ":"Objects ","　·　선택 ":" · Selected ","개 선택":" selected","위치 · m":"Position · m","회전 · °":"Rotation · °","크기 · 배율":"Scale","보기 전용 · 편집 화면으로 전환하세요":"View only","편집 준비 완료":"Ready"," 복사":" copy"," 다시 저장":" save again","GLB 읽는 중…":"Loading GLB…","개 객체를 삭제할까요?":" objects to delete?","내 변경 유지":"Keep mine","상대 변경 유지":"Keep theirs","동시 수정 충돌 · ":"Conflict · ","에셋 키 지정됨 · 외부 도구에서 연결 필요":"Key assigned · link in destination","가져온 메시 · 원본 연결 미확인":"Imported mesh · source not verified","대리 도형 · 원본 미지정":"Proxy · no asset assigned","작업을 완료하지 못했습니다.":"Operation failed","AIC 파일 저장 지원을 확인하세요.":"AIC file saving unavailable","장면 전체":"Whole scene","객체 목록":"Objects","파일":"Files","AI에게 보내기 ↑":"Send to AI ↑","어떤 장면을 만들까요?":"What would you like to create?","위 대화창에 원하는 장면을 설명하거나, 에셋에서 GLB를 가져오세요.":"Describe a scene in the top bar, or import a GLB in Assets.","장면 패키지 ZIP에는 scene.json과 참조한 GLB와 텍스처 원본이 들어갑니다.":"The scene package ZIP holds scene.json and the referenced GLB and texture originals.","클릭으로 선택　·　Shift + 클릭으로 추가 선택　·　드래그로 시점 회전　·　휠로 확대":"Click to select · Shift-click to add · Drag to orbit · Scroll to zoom"}
Object.assign(en,{'맵 에디터':'Map Editor','애니메이션':'Animation','모델 에디터':'Model Editor','모델 에디터에서 보기':'Open in Model Editor','UV 영역':'UV region','표면 선택':'Pick surface','충돌 모양':'Collision shapes','변경 전':'Before','에셋':'Assets','에셋 라이브러리':'Asset library','파일 가져오기':'Import file','새 버전 가져오기':'Reimport','등록':'Register','라이브러리 전체 ZIP 저장':'Save full library ZIP','객체와 에셋을 선택하고 상단에서 AI에게 요청하세요.':'Select an object and asset, then tell the AI what to change.'})
let korean=true
const t=s=>korean?s:en[s]||s
function language(c){
 korean=c.language==='ko'
 if(korean)return
 document.documentElement.lang='en'
 const it=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
 while(it.nextNode()){let n=it.currentNode;if(n.parentElement.tagName!=='SCRIPT'&&Object.hasOwn(en,n.data))n.data=en[n.data]}
 $('said').placeholder='Tell the AI what to change';$('search').placeholder='Search name or ID'
}
const $=id=>document.getElementById(id)
function msg(text,bad=false){$('msg').textContent=text;$('msg').className=bad?'bad':''}
function error(e){msg(e.message||String(e),true)}
const wait=new Map()
let serial=0,concept,cap={},objects=[],picked=[],canEdit=false,busy=false,failed=false,sending=false,active=false,again=false,first=true
const cache=new Map(),assets=new Map(),models=new Map(),frames=[]
function call(method,params={}){
 return new Promise((resolve,reject)=>{const id=++serial;wait.set(id,{resolve,reject});parent.postMessage({aic:1,id,method,params},'*')})
}
function check(r){if(!r?.ok)throw Error(r?.summary||r?.error||t('작업을 완료하지 못했습니다.'));return r}
window.addEventListener('message',({source,data:d})=>{
 if(source!==parent||d?.aic!==1)return
 if(d.event==='change'){refresh();return}
 if(d.event==='focus'){if(studio.open())return;const id=d.targets?.find(id=>models.has(id));if(id)fit(false,[id]);return}
 const p=wait.get(d.id);if(!p)return;wait.delete(d.id)
 if(d.error)p.reject(Error(d.error));else p.resolve(d.result)
})
window.addEventListener('unhandledrejection',e=>error(e.reason))
const canvas=$('canvas'),view=$('view'),scene=new T.Scene(),stage=new T.Group(),camera=new T.PerspectiveCamera(43,1,.02,5000)
const renderer=new T.WebGLRenderer({canvas,antialias:true})
renderer.setPixelRatio(Math.min(2,devicePixelRatio))
scene.background=new T.Color('#1c2a38')
const orbit=new OrbitControls(camera,canvas)
const grid=new T.GridHelper(100,100,0x748e98,0x354959)
grid.position.y=-.265;grid.material.transparent=true;grid.material.opacity=.45
const sun=new T.DirectionalLight(0xfff0da,2.3);sun.position.set(6,10,4)
scene.add(stage,grid,sun,new T.HemisphereLight(0xf0faff,0xa8b8cc,1.8))
camera.position.set(10,9,14);orbit.update()
const beforeStage=new T.Group(),beforeCache=new Map()
let beforeFiles=new Set(),visibleFiles=new Set(),showBefore=false,showCollision=false,dragUV=null
scene.add(beforeStage);beforeStage.visible=false
const envelope=new T.Mesh(new T.CylinderGeometry(.18,.18,2.6,16).translate(0,1.3,0),new T.MeshBasicMaterial({color:0xffbd67,wireframe:true,depthTest:false}))
envelope.renderOrder=99;envelope.visible=false;scene.add(envelope)
// Collision shapes: wireframes of the stored physics data. The editor never simulates.
const physicsLayer=new T.Group(),bodyColors={static:0x7fb2ff,dynamic:0xffb35c,kinematic:0xd98cff}
const bodyLines=Object.fromEntries(Object.entries(bodyColors).map(([k,color])=>[k,new T.LineBasicMaterial({color,depthTest:false,transparent:true,opacity:.9})]))
const bodyWires=Object.fromEntries(Object.entries(bodyColors).map(([k,color])=>[k,new T.MeshBasicMaterial({color,wireframe:true,depthTest:false,transparent:true,opacity:.6})]))
let physicsDirty=true
physicsLayer.visible=false;scene.add(physicsLayer)
// Bounds of a placed object in its own unscaled local space, the same space as asset bounds.
function localBounds(obj){
 obj.updateMatrixWorld(true)
 const inverse=obj.matrixWorld.clone().invert(),box=new T.Box3(),part=new T.Box3(),m=new T.Matrix4()
 obj.traverse(o=>{
  if(!o.isMesh)return
  if(!o.geometry.boundingBox)o.geometry.computeBoundingBox()
  box.union(part.copy(o.geometry.boundingBox).applyMatrix4(m.multiplyMatrices(inverse,o.matrixWorld)))
 })
 return box.isEmpty()?null:[...box.min.toArray(),...box.max.toArray()]
}
function drawPhysics(){
 for(const c of physicsLayer.children)c.traverse(o=>o.geometry?.dispose())
 physicsLayer.clear();physicsDirty=false
 for(const o of objects){
  const m=models.get(o.id)
  if(!o.physics||!m)continue
  const bounds=localBounds(m)
  if(!bounds)continue
  const p=colliderFor(o,bounds),holder=new T.Group()
  let shape
  if(p.shape==='box')shape=new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(...p.size)),bodyLines[p.body])
  else if(p.shape==='sphere')shape=new T.Mesh(new T.SphereGeometry(p.size.radius,16,10),bodyWires[p.body])
  else if(p.shape==='capsule')shape=new T.Mesh(new T.CapsuleGeometry(p.size.radius,Math.max(0,p.size.height-2*p.size.radius),4,12),bodyWires[p.body])
  else{
   // convex and mesh come from the model in the game. The screen shows the model bounding box.
   const {extent,center}=scaledBox(bounds,o.scale)
   shape=new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(...extent.map(v=>Math.max(v,.001)))),bodyLines[p.body])
   shape.position.fromArray(center)
  }
  if(p.offset)shape.position.fromArray(p.offset)
  shape.renderOrder=98
  holder.position.copy(m.position);holder.quaternion.copy(m.quaternion)
  holder.add(shape);holder.userData.aicRecord=o.id
  physicsLayer.add(holder)
 }
}
function discard(group,memory){
 for(const obj of group.children){
  obj.releasePaint?.();obj.releaseShape?.();if(obj.rigInfo)obj.traverse(m=>m.skeleton?.dispose())
  if(!obj.isImportedAsset&&!obj.detail){obj.geometry.dispose();obj.material.dispose()}
 }
 disposeCache(memory);group.clear()
}
function changeView(before){
 showBefore=before
 stage.visible=!before;beforeStage.visible=before
 mapEditor.compare(before)
 $('beforeLabel').hidden=!before
 $('compare').textContent=before?(korean?'변경 후':'After'):(korean?'변경 전':'Before')
 $('compare').setAttribute('aria-pressed',String(before))
 if(before){
  $('files').open=false;$('drawer').hidden=$('library').hidden=true
 }
}
$('compare').onclick=()=>{changeView(!showBefore);panel()}
$('collision').onclick=()=>{showCollision=!showCollision;$('collision').setAttribute('aria-pressed',String(showCollision));draw()}
const uvMaps={baseColor:'map',roughness:'roughnessMap',metalness:'metalnessMap',ao:'aoMap',height:'bumpMap',normal:'normalMap'}
function slotMaterials(){
 const map=new Map(),o=current()[0]
 if(picked.length!==1||!o)return map
 const asset=library.find(a=>a.id===o.model)
 const allowed=asset?.slots||(o.kind==='tree'?['bark','leaves']:o.kind==='glb'?[]:['surface'])
 const preview=showBefore?beforeStage.children.find(m=>m.userData.aicRecord===o.id):models.get(o.id)
 preview?.traverseVisible(m=>{
  if(!m.isMesh)return
  for(const mat of [].concat(m.material))if(allowed.includes(slotName(mat)))map.set(slotName(mat),mat)
 })
 return map
}
function showUV(){
 const slots=slotMaterials()
 if(!slots.size){$('uvPanel').hidden=true;return}
 $('library').hidden=$('drawer').hidden=true;$('files').open=false
 $('uvSlot').replaceChildren(...[...slots.keys()].map(k=>new Option(k,k)))
 if(slots.has(surface?.slot))$('uvSlot').value=surface.slot
 $('uvPanel').hidden=false;drawUV()
}
function drawUV(){
 if($('uvPanel').hidden)return
 const key=$('uvSlot').value,channel=$('uvChannel').value
 const mat=slotMaterials().get(key)
 if(!mat){$('uvPanel').hidden=true;return}
 const map=mat[uvMaps[channel]]
 const base=channel==='baseColor'?'#'+mat.color.getHexString():channel==='normal'?'#8080ff':'#aaaaaa'
 const ctx=$('uvMap').getContext('2d'),n=ctx.canvas.width
 ctx.fillStyle=base;ctx.fillRect(0,0,n,n)
 if(map)ctx.drawImage(uvCanvas(map,base,512),0,0,n,n)
 ctx.lineWidth=1
 for(let i=1;i<8;i++){
  ctx.fillStyle='#88aab750';ctx.fillRect(n*i/8,0,1,n);ctx.fillRect(0,n*i/8,n,1)
 }
 const selected=surface?.slot===key?surface:null
 const rect=selected?.rect
 if(rect){
  const [u,v,x,y]=rect,box=[u*n,v*n,(x-u)*n,(y-v)*n]
  ctx.fillStyle='#4fffc43b';ctx.fillRect(...box);ctx.lineWidth=3;ctx.strokeStyle='#6fffd8';ctx.strokeRect(...box)
 }else if(selected?.uv){
  const [u,v]=selected.uv;ctx.beginPath();ctx.arc(u*n,v*n,6,0,Math.PI*2);ctx.fillStyle='#ffbc5f';ctx.fill()
 }
 $('uvCoords').textContent=rect?'UV  '+rect.slice(0,2).join(', ')+' → '+rect.slice(2).join(', '):'UV  0, 0 → 1, 1'
}
$('uv').onclick=()=>{if($('uvPanel').hidden)showUV();else $('uvPanel').hidden=true}
$('closeUv').onclick=()=>{$('uvPanel').hidden=true}
$('uvSlot').onchange=()=>{surface={slot:$('uvSlot').value,channel:$('uvChannel').value};select(picked)}
$('uvChannel').onchange=()=>{surface={...surface,slot:$('uvSlot').value,channel:$('uvChannel').value};select(picked)}
function uvPoint(e){
 const b=$('uvMap').getBoundingClientRect()
 return [(e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height].map(x=>+Math.min(1,Math.max(0,x)).toFixed(4))
}
$('uvMap').onpointerdown=e=>{if(showBefore)return;dragUV=uvPoint(e);$('uvMap').setPointerCapture(e.pointerId)}
$('uvMap').onpointermove=e=>{
 if(!dragUV)return
 const [u,v]=dragUV,[x,y]=uvPoint(e)
 const rect=x!==u&&y!==v?[Math.min(u,x),Math.min(v,y),Math.max(u,x),Math.max(v,y)]:null
 surface={slot:$('uvSlot').value,channel:$('uvChannel').value,uv:[x,y],rect}
 drawUV()
}
$('uvMap').onpointerup=e=>{if(!dragUV)return;$('uvMap').onpointermove(e);dragUV=null;select(picked)}
$('uvMap').onpointercancel=()=>{dragUV=null}
function draw(){
 for(const m of (showBefore?beforeStage:stage).children)updateLOD(m,camera,Number($('lod').value))
 const chosen=picked.length===1&&(showBefore?beforeStage.children.find(m=>m.userData.aicRecord===picked[0]):models.get(picked[0]))
 envelope.visible=!!(chosen?.isPine&&showCollision)
 if(envelope.visible){envelope.position.copy(chosen.position);envelope.quaternion.copy(chosen.quaternion);envelope.scale.copy(chosen.scale)}
 if(showCollision&&!showBefore&&physicsDirty)drawPhysics()
 physicsLayer.visible=showCollision&&!showBefore
 $('collision').disabled=!chosen?.isPine&&!objects.some(o=>o.physics)
 for(const b of frames)b.visible=!showBefore
 $('level').textContent=chosen?.detail?'LOD '+(chosen.detail.actual?.[chosen.detail.level]??chosen.detail.level):chosen?.isImportedAsset?'GLB · 1 LOD':''
 renderer.render(scene,camera)
}
$('lod').onchange=draw
new ResizeObserver(()=>{const w=view.clientWidth,h=view.clientHeight;if(!w||!h)return;camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);draw()}).observe(view)
orbit.addEventListener('change',draw)
function fit(top=false,ids=picked,extra=[]){
 const bounds=new T.Box3()
 for(const id of ids.length?ids:models.keys()){const m=models.get(id);if(m)bounds.expandByObject(m)}
 for(const m of mapEditor.geometry.children)if((!ids.length||ids.includes(m.userData.mapId))&&m.visible)bounds.expandByObject(m)
 for(const [x,z] of extra)bounds.expandByPoint(new T.Vector3(x,0,z))
 if(bounds.isEmpty())bounds.setFromCenterAndSize(new T.Vector3(),new T.Vector3(8,5,8))
 const center=bounds.getCenter(new T.Vector3()),radius=Math.max(.25,bounds.getSize(new T.Vector3()).length()/2)
 const size=bounds.getSize(new T.Vector3())
 const wide=!top&&size.z>size.x*2&&camera.aspect>1.25
 const dir=top?new T.Vector3(0,1,.0001).normalize():wide?new T.Vector3(1,.95,.29).normalize():new T.Vector3(.77,.79,1).normalize()
 const right=new T.Vector3().crossVectors(camera.up,dir).normalize(),up=new T.Vector3().crossVectors(dir,right)
 const tan=Math.tan(T.MathUtils.degToRad(camera.fov/2))
 let distance=radius*.7
 for(let i=0;i<8;i++){
  const v=new T.Vector3(i&1?bounds.max.x:bounds.min.x,i&2?bounds.max.y:bounds.min.y,i&4?bounds.max.z:bounds.min.z).sub(center)
  distance=Math.max(distance,v.dot(dir)+Math.max(Math.abs(v.dot(up))*1.32,Math.abs(v.dot(right))*1.12/camera.aspect)/tan)
 }
 orbit.target.copy(center);camera.position.copy(center).addScaledVector(dir,distance)
 camera.near=Math.min(.02,distance/1000);camera.far=Math.max(5000,distance*10);camera.updateProjectionMatrix();orbit.update();draw()
}
let point=null,surface=null
const marker=new T.Mesh(new T.SphereGeometry(.12,12,8),new T.MeshBasicMaterial({color:0xffd077,depthTest:false}))
marker.renderOrder=100;marker.visible=false;scene.add(marker)
function pick(id,multi,location=null,detail=null){point=multi?null:location;surface=multi?null:detail
 $('files').open=false
 $('drawer').hidden=!multi
 if(!id&&multi)return
 select(!id?[]:!multi?[id]:picked.includes(id)?picked.filter(x=>x!==id):[...picked,id])
}
let down
canvas.addEventListener('pointerdown',e=>{down=e.button===0?[e.clientX,e.clientY]:null})
canvas.addEventListener('pointerup',e=>{
 if(showBefore||!down||Math.hypot(e.clientX-down[0],e.clientY-down[1])>4)return
 const rect=canvas.getBoundingClientRect(),ray=new T.Raycaster()
 ray.setFromCamera({x:2*(e.clientX-rect.left)/rect.width-1,y:1-2*(e.clientY-rect.top)/rect.height},camera)
 let hit=ray.intersectObjects(mapEditor.three()?[...stage.children,...mapEditor.geometry.children]:stage.children,true).find(hit=>{
  for(let m=hit.object;m;m=m.parent)if(!m.visible)return false
  return true
 })
 const pt=hit?.point||ray.ray.intersectPlane(new T.Plane(new T.Vector3(0,1,0),0),new T.Vector3())
 if(mapEditor.three()){
  let node=hit?.object
  while(node&&!node.userData.mapId&&!node.userData.aicRecord)node=node.parent
  mapEditor.pick3d(node?.userData.mapId||node?.userData.aicRecord,pt)
  return
 }
 const mat=hit?.object.material
 const touched=Array.isArray(mat)?mat[hit.face?.materialIndex]:mat
 const detail=touched?{slot:slotName(touched),part:hit.object.componentKey||(hit.object.parent?.isPine?slotName(touched):null),uv:hit.uv?.toArray().map(v=>+v.toFixed(5))||null}:null
 hit=hit?.object
 while(hit&&hit.parent!==stage)hit=hit.parent
 pick(hit?.userData.aicRecord,e.shiftKey,pt?.toArray().map(x=>+x.toFixed(3)),detail)
})
function payload(){
 if(mapEditor.open())return mapEditor.payload()
 if(studio.open())return studio.payload()
 return {rev:concept.base,objects:[...picked],asset:selectedAsset,surface,point,view:camera.getWorldDirection(new T.Vector3()).toArray().map(v=>+v.toFixed(4))}
}
function select(ids,report=true){
 if(picked.length!==ids.length||picked.some((id,i)=>id!==ids[i]))$('uvPanel').hidden=true
 picked=ids
 if(!report||ids.length!==1)surface=null
 if(!report)point=null
 panel()
 if(report&&cap.conceptPick&&canEdit)call('setPick',ids.length||point||selectedAsset?{base:concept.base,records:selectionIds(),payload:payload()}:null).catch(error)
 if(report&&picked.length&&!busy)msg(korean?'선택한 대상에 대한 요청을 입력하세요.':'Describe the change for this selection.')
 if(report&&canEdit&&matchMedia('(pointer:fine)').matches&&!$('said').disabled)$('said').focus({preventScroll:true})
}
function button(text,fn){let b=document.createElement('button');b.textContent=text;b.onclick=fn;return b}
function shareState(){
 if(mapEditor.open()){
  const s=mapEditor.selection()
  $('count').textContent='객체 '+objects.length+'  ·  맵 '+mapEditor.rows().length
  $('target').textContent=s.title;$('target').title=s.detail;$('clear').hidden=false
  $('said').placeholder=s.placeholder
  $('said').disabled=!canEdit||!cap.conceptSelection
  $('share').disabled=$('said').disabled||!s.valid||busy||active||sending||!$('said').value.trim()
  return
 }
 if(studio.open()){
  const v=studio.payload()
  $('said').disabled=!canEdit||!cap.conceptSelection||!v
  $('share').disabled=$('said').disabled||busy||active||sending||!$('said').value.trim()
  $('reviewImport').disabled=!canEdit||busy||active||importing||sending
  $('modelSource').disabled=sending
  $('backScene').disabled=sending
  $('clear').hidden=!v?.modelReview.pins.length&&!v?.modelReview.part
  const name=v?.objects[0]?(korean?'이 배치 ':'Placement ')+v.objects[0]:v?.asset?(korean?'원본 ':'Source ')+v.asset:'Model Editor'
  const m=v?.modelReview
  const label=[name,m?.motion?.clip,m?.part,m?.pins.length?m.pins.length+(korean?'개 지점':' pins'):null].filter(Boolean).join(' · ')
  $('target').textContent=label;$('target').title=label
  $('said').placeholder=m?.motion?(korean?'예) 이 구간에서 앞발이 땅에 더 일찍 닿게 해줘':'Describe the change to this motion range'):(korean?'번호를 지정하고 원하는 변경을 적어 주세요':'Describe the change using the pin numbers')
  return
 }
 const available=!showBefore&&canEdit&&cap.conceptSelection&&!busy&&!active&&!!concept
 $('said').disabled=showBefore||!canEdit||!cap.conceptSelection
 $('share').disabled=!available||sending||!($('said').value.trim()||picked.length||point||selectedAsset)
}
function clearPick(){if(mapEditor.open())return mapEditor.reset();if(studio.open())return studio.reset();point=null;selectedAsset=null;select([])}
$('clear').onclick=clearPick
$('browse').onclick=()=>{$('uvPanel').hidden=true;$('library').hidden=true;$('files').open=false;$('drawer').hidden=!$('drawer').hidden;if(!$('drawer').hidden)$('search').focus()}
$('files').ontoggle=()=>{if($('files').open)$('uvPanel').hidden=$('drawer').hidden=$('library').hidden=true}
$('search').oninput=()=>panel()
$('said').oninput=()=>{const s=$('said');s.style.height='auto';s.style.height=Math.min(105,s.scrollHeight)+'px';shareState()}
const current=()=>objects.filter(o=>picked.includes(o.id))
function panel(){

 for(const b of frames){scene.remove(b);b.dispose()}frames.length=0
 const selected=current(),one=selected.length===1?selected[0]:null
 $('count').textContent=t('장면 객체 ')+objects.length+t('　·　선택 ')+selected.length
 $('empty').hidden=objects.length>0||mapEditor.rows().length>0||!canEdit
 const list=$('list'),scroll=list.scrollTop;list.replaceChildren()
 for(const o of objects){
  const b=button('',e=>pick(o.id,e.shiftKey)),mark=document.createElement('i'),name=document.createElement('span'),small=document.createElement('small')
  mark.style.background=o.kind==='glb'?'#b5a3ec':o.color;name.textContent=o.name;small.textContent=(o.locked?'🔒 ':'')+o.id
  const missing=models.get(o.id)?.detail?.missing
  if(missing?.length){small.textContent='⚠ '+small.textContent;small.style.color='#ffce79'}
  b.append(mark,name,small);b.title=missing?.length?o.name+' · Missing LOD '+missing.join(', '):o.name;b.ondblclick=()=>fit()
  if(picked.includes(o.id)){
   b.className='sel'
   const m=models.get(o.id)
   if(m){const box=new T.BoxHelper(m,o.locked?0xffab64:0x9fffd7);frames.push(box);scene.add(box)}
  }
  if((o.name+' '+o.id).toLowerCase().includes($('search').value.trim().toLowerCase()))list.append(b)
 }
 list.scrollTop=scroll
 const ro=showBefore||!canEdit||busy||active
 $('openMap').disabled=$('openAnimation').disabled=$('openModel').disabled=busy||active||showBefore||importing||sending
 $('compare').disabled=active||busy||!(beforeStage.children.length||mapEditor.hasBefore())
 $('uv').disabled=showBefore||!slotMaterials().size
 $('uvSlot').disabled=$('uvChannel').disabled=showBefore
 for(const id of ['browse','openLibrary'])$(id).disabled=showBefore
 drawUV()
 const missing=one&&models.get(one.id)?.detail?.missing
 const label=selected.length?selected.map(o=>o.name+(o.locked?' 🔒':'')).join(', '):point?(korean?'바닥 지점':'Ground point'):t('장면 전체')
 $('target').textContent=selected.length>2?selected[0].name+(korean?' 외 ':' + ')+(selected.length-1):label
 $('target').title=label+' '+picked.join(', ')+(point?' · '+point.join(', '):'')
 if(surface&&one)$('target').textContent+=' · '+surface.slot+(surface.rect?' · UV':'')
 const asset=library.find(a=>a.id===selectedAsset)
 if(asset)$('target').textContent=(selected.length||point?$('target').textContent+' + ':'')+asset.name+' v'+asset.version
 $('clear').hidden=!selected.length&&!point&&!asset
 libraryPanel(ro||importing)
 $('said').placeholder=!canEdit?(korean?'보기 전용':'Read only'):!cap.conceptSelection?(korean?'현재 호스트에서 AI 전달을 지원하지 않습니다.':'AI sharing unavailable'):selected.length?(korean?'선택한 대상을 어떻게 바꿀까요? 예) 옮기기, 고정, 떨어지게, 튕기게':'What should change here? e.g. move it, fix it in place, make it fall or bounce'):point?(korean?'이 위치에 무엇을 추가할까요?':'What belongs here?'):(korean?'장면에서 대상을 클릭하거나 전체 장면에 대해 요청하세요':'Pick an object or describe a change to the scene')
 marker.visible=!showBefore&&!!point&&!selected.length
 if(marker.visible){marker.position.fromArray(point);marker.scale.setScalar(Math.max(1,camera.position.distanceTo(marker.position)*.018))}
 if(missing?.length)msg((korean?'누락된 LOD ':'Missing LOD ')+missing.join(', '),true)
 $('load').disabled=ro
 for(const id of ['glb','lodGlb','json','zip'])$(id).disabled=ro||(!objects.length&&(id!=='json'||!mapEditor.rows().length))||(id!=='json'&&failed)
 shareState()
 draw()
}
function libraryPanel(ro){
 $('importAsset').disabled=ro
 $('assetZip').disabled=ro||!library.length
 $('commitAsset').disabled=ro
 const chosen=library.find(a=>a.id===selectedAsset)
 $('inspectAsset').hidden=!['model','lod','pine'].includes(chosen?.kind)
 $('inspectAsset').disabled=busy||active||importing||sending
 $('reimport').disabled=ro||!chosen?.file||library.some(a=>a.previous===selectedAsset)
 const cards=$('cards')
 cards.replaceChildren()
 const uses=new Map(library.map(a=>[a.id,new Set()]))
 function mark(id,o){
  if(!uses.has(id)||uses.get(id).has(o))return
  uses.get(id).add(o)
  const a=library.find(a=>a.id===id)
  for(const dep of a.parts||Object.values(a.maps||{}))mark(dep,o)
 }
 for(const o of objects){mark(o.model,o);for(const surface of o.surfaces||[])mark(surface.material,o);for(const patch of o.regions||[])if(patch.texture)mark(patch.texture,o)}
 for(const a of [...library].reverse()){
  const b=button('',()=>{
   selectedAsset=selectedAsset===a.id?null:a.id
   select(picked)
  })
  const title=document.createElement('span'),info=document.createElement('small')
  title.textContent=a.name+'  ·  v'+a.version
  const users=[...uses.get(a.id)]
  info.textContent=[a.id,a.motion?.clips?.map(c=>'▶ '+c.name).join(' / '),a.size?.join(' × '),a.slots?.join(' / '),(korean?'배치 ':'Uses ')+users.length,users.some(o=>o.locked)?'🔒':''].filter(Boolean).join(' · ')
  const badge=document.createElement('b')
  badge.textContent=({texture:'IMG',model:'GLB',material:'PBR',pattern:'TEX',lod:'LOD',pine:'3D'})[a.kind]
  badge.className='type '+a.kind
  b.append(badge,title,info);b.title=users.map(o=>o.id+' '+o.name).join(', ')
  if(a.previous)b.title+=' · '+a.previous+' → '+a.id
  if(selectedAsset===a.id)b.className='sel'
  cards.append(b)
 }
}
$('openLibrary').onclick=()=>{
 $('uvPanel').hidden=true
 $('drawer').hidden=true;$('files').open=false
 $('library').hidden=!$('library').hidden
 if(!$('library').hidden)libraryPanel(!canEdit||busy||active||importing)
}
$('closeLibrary').onclick=()=>{$('library').hidden=true}
function cancelReview(){review=null;$('branch').replaceChildren();$('branch').hidden=true;$('review').hidden=true;$('previewImage').hidden=true}
$('cancelAsset').onclick=cancelReview
async function inspectImport(previous){
 if(importing||!canEdit)return
 cancelReview()
 const base=concept.base
 importing=true;panel()
 try{
  const r=await call('pickFile')
  if(r.cancelled)return
  const {id,fileName}=check(r).file
  const bytes=await assetBytes(id)
  let steps,files
  const zip=new Uint8Array(bytes)[0]===0x50
  if(zip){
   if(previous)throw Error('에셋 ZIP은 새로 가져오기를 선택하세요.')
   const unpacked=await unpackLibrary(bytes)
   steps=unpacked.steps;files=unpacked.files
  }else{
   let items=await inspectFile(bytes,fileName,$('previewImage'),true)
   if(previous){
    items=items.filter(a=>a.kind===previous.kind&&(a.kind==='texture'||a.key&&a.key===previous.key))
    if(items.length!==1)throw Error('같은 원본 ID 또는 고유한 루트 이름이 필요합니다.')
    const a=items[0]
    if(a.hash===previous.hash)throw Error('동일한 파일입니다. 현재 버전을 유지합니다.')
    if(a.components&&previous.components&&previous.components.some(part=>!a.components.includes(part))&&objects.some(o=>o.model===previous.id&&o.shapes?.some(shape=>!a.components.includes(shape.part))))throw Error('수정한 부품이 없어 새 버전 연결을 보류했습니다.')
    if(a.slots&&JSON.stringify([...a.slots].sort())!==JSON.stringify([...previous.slots].sort()))throw Error('UV 또는 재질 슬롯이 변경되어 등록을 보류했습니다.')
    a.previous=previous.id
   }else{
     items=items.filter(a=>!library.some(b=>a.hash===b.hash&&a.index===b.index&&JSON.stringify(a.nodePath||[])===JSON.stringify(b.nodePath||[])))
    if(!items.length)throw Error('이미 등록한 파일입니다.')
   }
   steps=items.map(a=>({op:'asset.import',input:{...a,file:id}}))
   if(!previous&&items[0].kind==='model'){
    const menu=$('branch')
    if(items.some(a=>!a.nodePath))menu.add(new Option(korean?'최상위 모델 모두':'All root models','all'))
    items.forEach((a,i)=>menu.add(new Option(a.trail,String(i))))
    menu.hidden=menu.options.length<=1
   }
  }
  const info=steps.map(({input:a})=>[a.name,a.size?.join(' × '),a.levels?'LOD '+a.levels.join('/'):'',a.slots?.join(' / '),a.components?.length?(korean?'부품 ':'Parts ')+a.components.join(', '):'',a.bounds?'XYZ '+a.bounds.slice(0,3).map((v,k)=>(a.bounds[k+3]-v).toFixed(2)).join(' × ')+' m':''].filter(Boolean).join(' · '))
  const menu=$('branch')
  function chooseBranch(){
   const indices=steps.map((_,i)=>i).filter(i=>!menu.options.length||(menu.value==='all'?!steps[i].input.nodePath:i===Number(menu.value)))
   review={base,files,steps:indices.map(i=>steps[i])}
   $('details').textContent=[fileName||'Import',Math.ceil(bytes.byteLength/1024)+' KiB',previous?previous.id+' v'+previous.version+' → v'+(previous.version+1):'',previous?.levels?'기존 LOD '+previous.levels.join('/')+' · XYZ '+previous.bounds.slice(0,3).map((v,k)=>(previous.bounds[k+3]-v).toFixed(2)).join(' × ')+' m':'',...indices.map(i=>info[i]),korean?'등록 후에도 현재 장면은 유지됩니다.':'Registration keeps all placements unchanged.'].filter(Boolean).join('\n')
  }
  menu.onchange=chooseBranch;chooseBranch();$('review').hidden=false
 }finally{importing=false;panel()}
}
$('importAsset').onclick=()=>inspectImport()
$('reimport').onclick=()=>inspectImport(library.find(a=>a.id===selectedAsset))
$('commitAsset').onclick=async()=>{
 if(!review||importing||!canEdit)return
 const {base,steps,files}=review
 if(base!==concept.base){cancelReview();throw Error('장면이 변경되었습니다. 파일을 다시 확인하세요.')}
 const old=new Set(library.map(a=>a.id))
 importing=true;panel()
 try{
  const batch=structuredClone(steps),ids=new Map()
  if(files)for(const step of batch){
   const a=step.input
   if(!a.file)continue
   if(!ids.has(a.file)){
    const existing=library.find(x=>x.hash===a.hash)
    const id=existing?.file||check(await call('addFile',{name:a.file.slice(6),data:files[a.file]})).file.id
    ids.set(a.file,id)
   }
   a.file=ids.get(a.file)
  }
  if(await send(batch,base)){
   cancelReview()
   selectedAsset=library.find(a=>!old.has(a.id))?.id||null
   select(picked)
   msg(korean?'에셋 등록 완료 · 적용할 대상을 선택하고 상단에서 요청하세요.':'Registered. Select a target and ask the AI.')
  }
 }finally{importing=false;panel()}
}
$('assetZip').onclick=async()=>{
 if(!canEdit||importing)return
 importing=true;panel()
 try{
  const data=await packLibrary(library,assetBytes)
  const r=check(await call('addFile',{name:'library.zip',data}))
  await download(r.file.id,'zip')
 }finally{importing=false;panel()}
}
async function assetBytes(file){
 const res=check(await call('readFile',{file,original:true}))
 if(res.blob)return res.blob.arrayBuffer()
 if(res.originalRemoved)throw Error('원본 파일이 제거되었습니다.')
 if(!res.dataUrl)throw Error(t('원본 파일을 확인하세요.'))
 return Uint8Array.from(atob(res.dataUrl.split(',')[1]),s=>s.charCodeAt(0)).buffer
}
async function readAsset(file){return parse(await assetBytes(file))}
let refreshing
function refresh(){
 if(active){again=true;return refreshing}
 refreshing=refreshScene()
 return refreshing
}
async function refreshScene(){
 active=true
 try{
 do{
  again=false
  const c=await call('readConcept')
  if(c.ok===false)throw Error(c.summary)
  concept=c;const data=c.withOthers||c.body
  canEdit=cap.edit!==false&&(!c.editing||c.editing.id===c.instance)
  const prior=objects;objects=data.objects;library=data.assets||[];failed=false
  if(!library.some(a=>a.id===selectedAsset))selectedAsset=null
  if(prior.length&&!busy&&JSON.stringify(prior)!==JSON.stringify(objects))msg(korean?'업데이트된 장면을 표시했습니다.':'Scene updated.')
  const rows=resolveRows(objects,library),needed=filesFor(rows)
  changeView(false)
  const sceneChanged=(prior.length||mapEditor.rows().length)&&(JSON.stringify(prior)!==JSON.stringify(objects)||JSON.stringify(mapEditor.rows())!==JSON.stringify(data.maps||[]))
  if(sceneChanged){
   discard(beforeStage,beforeCache)
   beforeFiles=visibleFiles
   for(const [key,meshes] of cache)beforeCache.set(key,meshes)
   cache.clear()
   if(stage.children.length)beforeStage.add(...stage.children.slice())
  }else discard(stage,cache)
  visibleFiles=new Set(needed.keys())
  models.clear();physicsDirty=true
  for(const [file,model] of assets)if(!needed.has(file)&&!beforeFiles.has(file)){if(model.bitmap)model.bitmap.close();else release(model);assets.delete(file)}
  for(const [file,a] of needed)if(!assets.has(file))try{
   const bytes=await assetBytes(file)
   if(a.hash&&await digest(bytes)!==a.hash)throw Error(a.id+' · 원본 파일 변경')
   assets.set(file,a.type==='model'?await parse(bytes):await decodeImage(bytes))
  }catch(e){failed=true;error(e)}
  for(const o of rows)try{
   const obj=objectFor(o,assets,cache);obj.isPine=o.kind==='tree';obj.isImportedAsset=o.kind==="glb";stage.add(obj);models.set(o.id,obj)
  }catch(e){failed=true;error(e)}
  const remaining=picked.filter(id=>objects.some(o=>o.id===id))
  if(prior.length&&JSON.stringify(prior)!==JSON.stringify(objects)){surface=null;point=null}
  if(remaining.length!==picked.length){point=null;msg(korean?'선택 대상이 변경되었습니다. 다시 확인하세요.':'Selection changed. Check targets.',true)}
  picked=remaining
  studio.refresh()
  mapEditor.refresh(data,c.base,sceneChanged)
  if(first&&(objects.length||mapEditor.rows().length)){first=false;fit();if(!failed)msg(canEdit?(korean?'대상을 클릭하고 상단에서 AI에게 요청하세요.':'Pick an object and tell the AI what to change.'):t('보기 전용 · 편집 화면으로 전환하세요'))}
  $('saved').replaceChildren()
  for(const out of data.outputs||[])$('saved').append(button(out.format.toUpperCase()+t(' 다시 저장'),()=>download(out.file,out.format)))
  $('conflict').replaceChildren()
  for(const x of c.conflicts||[]){
   const div=document.createElement('div');div.textContent=t('동시 수정 충돌 · ')+x.id
   const ids=c.conflicts.filter(y=>y.sides.some(s=>x.sides.some(t=>s.revision===t.revision))).map(y=>y.id)
   if(canEdit)for(const [key,label] of [['mine',t('내 변경 유지')],['theirs',t('상대 변경 유지')]])div.append(button(label,()=>send([],c.base,{resolves:ids,take:key})))
   $('conflict').append(div)
  }
  panel()
  if(c.renderToken)parent.postMessage({aic:1,event:'rendered',token:c.renderToken},'*')
 }while(again)
 }catch(e){error(e)}finally{active=false;panel()}
}
async function send(steps,base=concept.base,extra={}){
 if(!canEdit||busy)return false
 busy=true
 try{
  const result=check(await call('applyOperation',{base,steps,...extra}))
  msg(t('저장됨 · ')+result.revision)
  return true
 }catch(e){error(e);return false}
 finally{busy=false;await refresh()}
}
async function add(steps,frame=false,base=concept.base){
 const old=new Set(objects.map(o=>o.id))
 if(await send(steps,base)){
  select(objects.filter(o=>!old.has(o.id)).map(o=>o.id))
  if(frame){select([]);fit()}
 }
}
$('share').onclick=async()=>{
 if($('share').disabled||!concept)return
 if(studio.open()&&studio.motion.active())studio.motion.hold()
 const said=$('said').value,recordIds=selectionIds(),params={base:concept.base,role:'change',said:said.trim(),records:recordIds,payload:payload()}
 sending=true;shareState()
 try{
  check(await call('shareSelection',params))
  if($('said').value===said&&JSON.stringify(params.payload.mapReview)===JSON.stringify(payload()?.mapReview)&&params.payload.modelReview?.scope===payload()?.modelReview?.scope&&JSON.stringify(recordIds)===JSON.stringify(payload()&&selectionIds())){$('said').value='';$('said').oninput()}
  msg(korean?'AI에게 전달했습니다.':'Sent to AI.')
 }catch(e){error(e)}finally{sending=false;shareState()}
}
$('top').onclick=()=>fit(true);$('fit').onclick=()=>fit()
$('grid').onclick=()=>{grid.visible=!grid.visible;draw()}
window.addEventListener('keydown',e=>{
 if(mapEditor.open()){
  if(e.key==='Escape'&&!e.isComposing&&!sending)mapEditor.close()
  if(!e.target.matches('input,textarea,select')&&!e.ctrlKey&&!e.metaKey&&e.key.toLowerCase()==='f')mapEditor.fit()
  return
 }
 if(studio.open()){
  if(e.key==='Escape'&&!e.isComposing&&!sending)studio.close()
  if(studio.motion.active()&&!e.target.matches('input,textarea,select,button')&&!e.isComposing){
   if(e.code==='Space'){e.preventDefault();studio.motion.run()}
   if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();studio.motion.step(e.key==='ArrowRight'?1:-1)}
  }
  if(!e.target.matches('input,textarea,select')&&!e.ctrlKey&&!e.metaKey&&e.key.toLowerCase()==='f')studio.fit()
  return
 }
 if(e.key==='Escape'&&!e.isComposing){if(showBefore){changeView(false);panel();return}if(!$('uvPanel').hidden){$('uvPanel').hidden=true;return}if(!$('library').hidden){$('library').hidden=true;return}if($('files').open)$('files').open=false;else if(!$('drawer').hidden)$('drawer').hidden=true;else {clearPick();$('said').blur()}return}
 if(e.target.matches('input,textarea,select')||e.ctrlKey||e.metaKey)return
 if(e.key.toLowerCase()==='f')fit()
})
$('load').onclick=async()=>{
 const base=concept.base
 const r=await call('pickFile');if(r.cancelled)return;check(r)
 msg(t('GLB 읽는 중…'))
 const model=await readAsset(r.file.id)
 const steps=model.children.map((o,index)=>{
  const source=String(o.userData.aicSource||o.userData.aicRecord||o.userData.sourceId||'').slice(0,180)
  return {op:'object.add',input:{name:(o.name.trim()||'GLB '+(index+1)).slice(0,120),kind:'glb',file:r.file.id,index,sourceId:source,assetKey:String(o.userData.aicAssetKey||"").slice(0,180),...transform(o)}}
 })
 release(model)
 await add(steps,true,base)
}
async function download(file,format){
 const r=await call('downloadFile',{file,fileName:'scene-'+file+'.'+format})
 if(!r.cancelled)msg(t('저장 완료 · ')+check(r).fileName)
}
async function buildPackage(){
 if(concept.conflicts?.length)throw Error('편집 충돌을 먼저 해결하세요.')
 const rows=resolveRows(objects,library),files=new Map(),mapSnapshot=mapEditor.rows(),bounds=new Map()
 for(const [file,a] of filesFor(rows)){
  const bytes=await assetBytes(file)
  if(a.hash&&await digest(bytes)!==a.hash)throw Error(a.id+' · 원본 파일 변경')
  files.set(file,bytes)
 }
 // Physics without a size gets it from the model on screen, so measure those objects here.
 for(const o of rows)if(o.physics&&!o.physics.size&&models.has(o.id))bounds.set(o.id,localBounds(models.get(o.id)))
 return bundleScene(rows,files,mapSnapshot,bounds)
}
$('lodGlb').onclick=async()=>{
 try{
  const base=concept.base
  const data=await exportGlb(stage,{lods:true})
  const r=await call('addFile',{name:'scene-lod.glb',data});if(r.cancelled)return;check(r)
  if(await send([{op:'scene.output',input:{file:r.file.id,format:'glb'}}],base))await download(r.file.id,'glb')
 }catch(e){error(e)}
}
for(const format of ['glb','json','zip'])$(format).onclick=async()=>{
 const base=concept.base
 if(!cap.files?.addFile||!cap.files.download)throw Error(t('AIC 파일 저장 지원을 확인하세요.'))
 const data=format==='zip'?await buildPackage():format==='glb'?await exportGlb(stage):new TextEncoder().encode(JSON.stringify({version:1,base,unit:'m',upAxis:'Y',rotation:'XYZ degrees',space:'scene',mode:'placement-only',replaceGeometry:false,maps:mapEditor.rows(),assets:library,objects:objects.map(o=>({...o,representation:o.kind==='glb'?'imported':'proxy',binding:o.assetKey?'asset-reference':o.sourceId?'verify-source':'unassigned'}))},null,2))
 const r=await call('addFile',{name:'scene.'+format,data});if(r.cancelled)return;check(r)
 if(await send([{op:'scene.output',input:{file:r.file.id,format}}],base))await download(r.file.id,format)
}
$('said').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();$('share').click()}}
const mapEditor=createMapEditor({
 scene,stage,notify:msg,render:draw,
 focus(id,pts){fit(false,id?[id]:[],pts)},
 report(sendPick){
  shareState()
  if(sendPick&&canEdit&&cap.conceptPick)call('setPick',mapEditor.selection().valid?{base:concept.base,records:selectionIds(),payload:payload()}:null).catch(error)
 },
 exit(id){
  select(id?[id]:[])
  if(id)fit(false,[id])
  msg('장면 보기로 돌아왔습니다.')
 }
})
$('openMap').onclick=()=>{
 if(sending||!concept)return
 $('library').hidden=$('drawer').hidden=$('uvPanel').hidden=true
 $('files').open=false
 const id=picked.length===1?picked[0]:null
 selectedAsset=null;select([],false)
 mapEditor.enter(id)
 msg('지점이나 범위를 표시하고 상단에서 AI에게 요청하세요.')
}
const studio=createModelReview({
 state:()=>({base:concept?.base,selected:picked,asset:selectedAsset,objects,library,korean}),
 read:assetBytes,notify:msg,
 report(v){
  shareState()
  if(canEdit&&cap.conceptPick)call('setPick',v?{base:concept.base,records:selectionIds(),payload:v}:null).catch(error)
 },
 exit(){
  panel()
  if(canEdit&&cap.conceptPick)call('setPick',picked.length||selectedAsset||point?{base:concept.base,records:selectionIds(),payload:payload()}:null).catch(error)
  msg(korean?'장면 보기로 돌아왔습니다.':'Back in the scene.')
 },
 loadFile(){
  if($('library').hidden)$('openLibrary').click()
  $('importAsset').click()
 }
})
$('openAnimation').onclick=$('openModel').onclick=$('inspectAsset').onclick=e=>{
 if(sending)return
 $('library').hidden=$('drawer').hidden=$('uvPanel').hidden=true
 $('files').open=false
 studio.enter(e.currentTarget.id==='openAnimation')
 msg(e.currentTarget.id==='openAnimation'?(korean?'재생을 멈추고 구간과 부위를 지정한 뒤 AI에게 요청하세요.':'Pause and select a frame range or a body part.'):korean?'모델에서 수정할 곳을 표시하고 상단에서 AI에게 요청하세요.':'Mark points on the model and describe the changes above.')
}
installTips(()=>mapEditor.open()?'map':studio.open()?(studio.motion.active()?'animation':'model'):'scene')
parent.postMessage({aic:1,event:'ready',rendered:true},'*')
call('capabilities').then(c=>{cap=c;language(c);refresh()}).catch(error)
