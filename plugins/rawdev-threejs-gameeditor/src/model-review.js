import {animationReview} from './animation.js'
import * as T from 'three'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {objectFor,parse,release} from './model.js'
import {resolveRows,filesFor,slotName,digest,decodeImage} from './library.js'
import {disposeCache,updateLOD} from './lod.js'

const $=id=>document.getElementById(id)
const vec=v=>v.toArray().map(x=>+x.toFixed(6))
const materials=m=>[].concat(m.material)
const node=(tag,text,cls)=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n}
const modelAsset=a=>['model','lod','pine'].includes(a?.kind)
const local={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}
const aliases={bark:'줄기',leaves:'잎',cones:'솔방울',body:'몸체'}
export function createModelReview({state,read,report,exit,notify,loadFile}){
 const room=$('modelRoom'),canvas=$('modelCanvas'),input=$('modelSource'),level=$('modelLod')
 const scene=new T.Scene(),cam=new T.PerspectiveCamera(36,1,.01,1000)
 const light=new T.DirectionalLight(0xfff0dc,2.25),rim=new T.DirectionalLight(0xc3eaff,1.7)
 light.position.set(4,7,5);rim.position.set(-4,5,-4)
 scene.add(light,rim,new T.HemisphereLight(0xf4faff,0xacc1d9,1.72))
 const controls=new OrbitControls(cam,canvas)
 let renderer,root,source,part='',pins=[],start,epoch=0,rev,dispose,pristine=new Map(),korean=true
 const tr=(a,b)=>korean?a:b
 const pretty=k=>korean&&Object.hasOwn(aliases,k)?aliases[k]+' · '+k:k
 const open=()=>!room.hidden
 const lod=()=>root?.detail?.actual?.[root.detail.level]??root?.detail?.level??0
 const meshPart=(m,mat)=>m.componentKey||(source.row.kind==='tree'?slotName(mat):null)
 const drafts=new Map()
 let draftId=''
 function switchDraft(id){
  const box=$('said')
  if(id===draftId)return
  if(box.value||pins.length)drafts.set(draftId,{text:box.value,pins,rev,part})
  else drafts.delete(draftId)
  draftId=id
  box.value=drafts.get(id)?.text||''
  box.oninput()
 }
 const send=()=>report(payload())
 const motion=animationReview({scene,draw,send,fit,tr})
 let preferMotion=false
 function payload(){
  if(!root||!source||!open()||rev!==state().base)return null
  const {asset,placement}=source
  return {rev,objects:placement?[placement.id]:[],asset:asset?.id||null,
   modelReview:{motion:motion.data(),scope:placement?'placement':'source',part:part||null,lod:lod(),pins,
    view:vec(cam.getWorldDirection(new T.Vector3())),eye:vec(cam.position),target:vec(controls.target)}}
 }
 function draw(){
  if(!renderer||!open())return
  renderer.render(scene,cam)
  for(const [i,n] of Array.from($('pins').children).entries()){
   const p=new T.Vector3().fromArray(pins[i].local).project(cam)
   const now=motion.data(),mark=pins[i].motion
   n.hidden=(mark?.index!==now?.index||mark?.frame!==now?.frame)||p.z>1||p.z< -1||!!(part&&part!==pins[i].part)||pins[i].lod!==lod()
   n.style.left=((p.x+1)*50)+'%';n.style.top=((1-p.y)*50)+'%'
  }
  if(root)$('modelInfo').textContent='LOD '+lod()+'  ·  '+renderer.info.render.triangles.toLocaleString()+tr(' 삼각형',' triangles')
 }
 controls.addEventListener('change',draw)
 function resize(){
  if(!open()||!renderer||!canvas.clientWidth||!canvas.clientHeight)return
  cam.aspect=canvas.clientWidth/canvas.clientHeight;cam.updateProjectionMatrix()
  renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);draw()
 }
 new ResizeObserver(resize).observe(canvas)
 function fit(direction=[.48,.19,1]){
  if(!root)return
  const bounds=new T.Box3().setFromObject(root)
  if(bounds.isEmpty())return
  const size=bounds.getSize(new T.Vector3()),center=bounds.getCenter(new T.Vector3())
  const dir=new T.Vector3(...direction).normalize(),right=new T.Vector3().crossVectors(cam.up,dir).normalize(),up=new T.Vector3().crossVectors(dir,right)
  const tan=Math.tan(T.MathUtils.degToRad(cam.fov/2))
  let distance=.001
  for(let i=0;i<8;i++){
   const v=new T.Vector3(i&1?bounds.max.x:bounds.min.x,i&2?bounds.max.y:bounds.min.y,i&4?bounds.max.z:bounds.min.z).sub(center)
   distance=Math.max(distance,v.dot(dir)+Math.max(1.14*Math.abs(v.dot(up)),1.12*Math.abs(v.dot(right))/cam.aspect)/tan)
  }
  const span=Math.max(size.length(),.001)
  controls.minDistance=span*.015;controls.maxDistance=distance*20
  cam.near=span*.0002;cam.far=distance*30;cam.updateProjectionMatrix()
  cam.position.copy(center).addScaledVector(dir,distance);controls.target.copy(center);controls.update();draw()
 }
 function updateCredit(row,files){
  const label=$('modelCredit')
  label.hidden=true;label.textContent='';label.title=''
  if(row?.kind!=='glb')return
  const sources=(row.parts||[row]).map(p=>files.get(p.file)?.glbGenerator)
  if(!sources.length||sources.some(g=>!g))return
  const exporters=[...new Set(sources.map(g=>/\bBlender\b/i.test(g)?'Blender':/three\.js/i.test(g)?'three.js':g))]
  label.textContent='GLB · '+exporters.join(' / ')
  label.title=[...new Set(sources)].join(' / ')
  label.hidden=false
 }
 function clear(){
  updateCredit()
  epoch++;motion.clear();if(root)scene.remove(root)
  if(root?.rigInfo)root.traverse(m=>m.skeleton?.dispose())
  dispose?.();dispose=null;root=null;source=null;pristine.clear();pins=[];part=''
  for(const id of ['reviewName','reviewMeta','reviewScope','scopeHelp','modelInfo','parts','pins','pinList','modelLod'])$(id).replaceChildren()
  $('pinCount').textContent=tr('수정 지점','Pins');$('resetPins').disabled=true
  $('modelTools').hidden=$('studioHint').hidden=true
  draw()
 }
 function updatePins(){
  $('pinCount').textContent=tr('수정 지점 ','Pins ')+pins.length+' / 8'
  $('resetPins').disabled=!pins.length
  $('pins').replaceChildren();$('pinList').replaceChildren()
  pins.forEach((p,i)=>{
   $('pins').append(node('span',i+1))
   const line=node('div','','row'),info=node('button','','jumpPin'),remove=node('button','×')
   info.append(node('b',pretty(p.part||p.slot)+(p.bone?' · '+p.bone:'')),node('small',(p.motion?p.motion.clip+' · F'+p.motion.frame:'LOD '+p.lod)+' · '+p.local.map(x=>x.toFixed(2)).join(', ')))
   info.dataset.tip=tr('이 지점을 찍은 시점과 자세로 돌아갑니다.','Restore pin view')
   info.onclick=()=>{
    motion.restore(p.motion)
    level.value=String(p.lod);updateLOD(root,cam,p.lod)
    part=p.isolated||'';filter()
    controls.target.fromArray(p.target);cam.position.fromArray(p.eye)
    controls.update();draw();send()
   }
   remove.ariaLabel=tr('지점 삭제 ','Remove pin ')+(i+1)
   remove.onclick=()=>{pins.splice(i,1);updatePins()}
   line.append(node('span',i+1,'pinNumber'),info,remove);$('pinList').append(line)
  })
  if(pins.length&&motion.active())$('pinList').lastElementChild?.scrollIntoView({block:'nearest'})
  draw();send()
 }
 function filter(){
  if(!root)return
  for(const [mesh,original] of pristine){
   mesh.material=original;mesh.visible=true
  }
  if(root.detail){
   const d=root.detail
   for(const group of d.levels)group.visible=group===d.levels[d.level]
  }
  const keys=new Set()
  root.traverseVisible(m=>{if(m.isMesh)for(const mat of materials(m)){
   const k=meshPart(m,mat);if(k)keys.add(k)
  }})
  if(!keys.has(part))part=''
  if(part)root.traverseVisible(m=>{
   if(!m.isMesh)return
   if(Array.isArray(m.material)){
    m.material=m.material.map(mat=>meshPart(m,mat)===part?mat:invisible)
   }else m.visible=meshPart(m,m.material)===part
  })
  $('parts').replaceChildren()
  for(const k of ['',...keys]){
   const b=node('button',k?pretty(k):tr('전체','All'))
   b.setAttribute('aria-pressed',String(k===part));b.onclick=()=>{part=k;filter();send()}
   $('parts').append(b)
  }
  draw()
 }
 const invisible=new T.MeshBasicMaterial({visible:false})
 level.onchange=()=>{
  if(!root)return
  updateLOD(root,cam,Number(level.value));filter();send()
 }
 $('resetPins').onclick=()=>{pins=[];updatePins()}
 $('modelFit').onclick=()=>fit()
 $('frontView').onclick=()=>fit([0,0,1])
 $('sideView').onclick=()=>fit([1,0,0])
 $('overView').onclick=()=>fit([0,1,.0001])
 canvas.addEventListener('pointerdown',e=>{start=e.button===0&&e.isPrimary?[e.clientX,e.clientY]:null})
 canvas.addEventListener('pointercancel',()=>{start=null})
 canvas.addEventListener('pointerup',e=>{
  const from=start;start=null
  if(!root||!from||Math.hypot(e.clientX-from[0],e.clientY-from[1])>4)return
  if(pins.length>=8){notify(tr('표시할 수 있는 지점은 최대 8개입니다.','Up to eight pins.'));return}
  motion.hold()
  const rect=canvas.getBoundingClientRect(),ray=new T.Raycaster(),list=[]
  ray.setFromCamera({x:2*(e.clientX-rect.left)/rect.width-1,y:1-2*(e.clientY-rect.top)/rect.height},cam)
  root.traverseVisible(m=>{if(m.isMesh){if(m.isSkinnedMesh){m.computeBoundingBox();m.computeBoundingSphere()}list.push(m)}})
  const material=h=>Array.isArray(h.object.material)?h.object.material[h.face.materialIndex]:h.object.material
  const h=ray.intersectObjects(list,false).find(h=>h.face&&material(h)?.visible)
  if(!h){if(motion.active())send();return}
  const mat=material(h),m=h.object,path=[]
  for(let n=m;n&&n!==root;n=n.parent)path.unshift(n.parent.children.indexOf(n))
  let bone=null
  const xyz=i=>m.getVertexPosition(i,new T.Vector3()).applyMatrix4(m.matrixWorld)
  const triangle=new T.Triangle(xyz(h.face.a),xyz(h.face.b),xyz(h.face.c))
  if(m.isSkinnedMesh){
   const w=triangle.getBarycoord(h.point,new T.Vector3())?.toArray()||[1,0,0]
   const weights=new Map()
   const {skinWeight,skinIndex}=m.geometry.attributes
   ;[h.face.a,h.face.b,h.face.c].forEach((v,i)=>{
    for(let k=0;k<4;k++){
     const joint=skinIndex.getComponent(v,k)
     weights.set(joint,(weights.get(joint)||0)+w[i]*skinWeight.getComponent(v,k))
    }
   })
   bone=m.skeleton.bones[[...weights].sort((a,b)=>b[1]-a[1])[0][0]]?.name||null
  }
  pins.push({local:vec(h.point),normal:vec(triangle.getNormal(new T.Vector3())),bone,motion:motion.data(),
   eye:vec(cam.position),target:vec(controls.target),isolated:part,
   path,mesh:m.name.slice(0,120),face:h.faceIndex,part:meshPart(m,mat),slot:slotName(mat).slice(0,120),uv:h.uv?vec(h.uv):null,
   lod:lod(),view:vec(cam.getWorldDirection(new T.Vector3()))})
  updatePins()
  notify(tr('위 대화창에 지점 번호와 원하는 수정을 적어 주세요.','Describe the change above using the pin number.'))
  if(matchMedia('(pointer:fine)').matches)$('said').focus({preventScroll:true})
 })

 async function show(id){
  if(motion.active())preferMotion=true
  switchDraft(id||'@empty')
  clear();send()
  const {objects,library,base}=state(),token=epoch
  rev=base
  const placement=objects.find(o=>o.id===id)
  const asset=library.find(a=>a.id===(placement?placement.model:id))
  if(!placement&&!asset){
   $('modelEmpty').textContent=tr('GLB를 가져오거나 장면에서 모델을 선택하세요.','Import a GLB or select a model in the scene.');return
  }
  $('modelEmpty').textContent=tr('모델을 읽고 있습니다…','Loading model…')
  const files=new Map(),cache=new Map()
  let model,row
  const cleanup=()=>{
   model?.releasePaint?.();model?.releaseShape?.()
   if(model&&row.kind!=='glb'&&row.kind!=='tree')release(model)
   disposeCache(cache)
   for(const f of files.values())if(f.bitmap)f.bitmap.close();else release(f)
  }
  try{
   row=resolveRows([{...(placement||{id,name:asset.name,model:id}),...local}],library)[0]
   for(const [file,a] of filesFor([row])){
    const bytes=await read(file)
    if(a.hash&&await digest(bytes)!==a.hash)throw Error(tr('원본 파일이 변경되었습니다.','Source file changed.'))
    files.set(file,a.type==='model'?await parse(bytes):await decodeImage(bytes))
    if(epoch!==token){cleanup();return}
   }
   model=objectFor(row,files,cache)
   if(epoch!==token){cleanup();return}
   dispose=cleanup;root=model;source={asset,placement,row}
   updateCredit(row,files)
   root.traverse(m=>{if(m.isMesh&&m.visible)pristine.set(m,m.material)})
   // A mesh can itself be an inactive LOD at startup.
   for(const m of root.detail?.levels||[])if(m.isMesh)pristine.set(m,m.material)
   scene.add(root)
   const levels=root.detail?[...new Set(root.detail.actual||[0,1,2])].sort():[0]
   level.replaceChildren(...levels.map(i=>new Option('LOD '+i,i)))
   level.disabled=levels.length===1
   updateLOD(root,cam,levels[0])
   const used=asset?objects.filter(o=>o.model===asset.id):[]
   $('reviewScope').textContent=placement?tr('이 배치만','This placement'):tr('모델 원본','Model source')
   $('reviewName').textContent=placement?.name||asset.name
   $('reviewMeta').textContent=[placement?.id,asset?asset.id+' · v'+asset.version:row.file,asset?tr('직접 배치 ','Direct uses ')+used.length:null].filter(Boolean).join('  ·  ')
   $('scopeHelp').textContent=placement?tr('이 객체의 수정만 요청합니다. 공유 원본은 유지합니다.','Only this object is in scope. The shared source stays unchanged.'):tr('Blender에서 수정할 부분을 표시하세요. 기존 배치는 자동으로 바뀌지 않습니다.','Mark changes for Blender. Existing placements stay unchanged.')
   $('modelEmpty').textContent=''
   $('modelTools').hidden=$('studioHint').hidden=false
   const draft=drafts.get(id)
   if(draft&&draft.rev===rev){pins=draft.pins;part=draft.part}
   motion.bind(root,preferMotion)
   resize();filter();fit(motion.active()?[1,.18,.38]:undefined);updatePins()
   if(preferMotion&&!motion.active())notify(tr('이 모델에 동작이 없습니다. 동작이 있는 GLB를 선택하세요.','Choose a GLB with animation clips.'))
  }catch(e){
   if(token===epoch){
    if(!dispose)cleanup()
    clear();$('modelEmpty').textContent=e.message;notify(e.message,true);send()
   }else cleanup()
  }
 }
 function populate(keep){
  const {selected,objects,library,asset}=state()
  const choices=new Map()
  const picked=selected.length===1?objects.find(o=>o.id===selected[0]):null
  if(picked)choices.set(picked.id,tr('이 배치 · ','Placement · ')+picked.name+'  '+picked.id)
  for(const a of [...library].reverse().filter(modelAsset))choices.set(a.id,tr('모델 원본 · ','Source · ')+a.name+'  v'+a.version)
  for(const o of objects)if(!o.model&&o.kind==='glb'&&!choices.has(o.id))choices.set(o.id,tr('배치 · ','Placement · ')+o.name+'  '+o.id)
  input.replaceChildren(...Array.from(choices,([id,name])=>new Option(name,id)))
  const hasMotion=id=>library.find(a=>a.id===id)?.motion?.clips?.length
  const defaultAnimated=preferMotion&&(hasMotion(picked?.model)?picked.id:hasMotion(asset)?asset:[...library].reverse().find(a=>hasMotion(a.id))?.id)
  const id=keep!==undefined?keep:defaultAnimated||(choices.has(asset)?asset:input.value)
  input.value=id||''
  if(keep&&!choices.has(keep)){switchDraft('@empty');clear();send();$('modelEmpty').textContent=tr('대상이 삭제되었습니다. 모델을 다시 선택하세요.','Target removed. Choose a model.');return}
  show(input.value)
 }
 input.onchange=()=>show(input.value)
 function close(){
  if(!open())return
  switchDraft('')
  room.hidden=true;document.body.classList.remove('reviewing')
  for(const el of room.parentElement.children)el.inert=false
  clear();exit()
 }
 function enter(withMotion=false){
  preferMotion=withMotion
  if(open())return
  korean=state().korean
  for(const n of room.querySelectorAll('[data-en]'))if(!korean)n.textContent=n.dataset.en
  room.hidden=false;document.body.classList.add('reviewing')
  for(const el of room.parentElement.children)el.inert=el!==room
  if(!renderer){
   renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true})
   renderer.setPixelRatio(Math.min(devicePixelRatio,2))
  }
  populate()
 }
 $('backScene').onclick=close
 $('reviewImport').onclick=()=>{close();loadFile()}
 function refresh(){
  if(!open()||rev===state().base)return
  const id=input.value
  for(const d of drafts.values()){d.pins=[];d.part=''}
  populate(id||undefined)
  notify(tr('장면이 갱신되어 수정 지점을 초기화했습니다. 대상을 확인하세요.','Scene updated. Check the target and mark points again.'))
 }
 return {enter,open,close,refresh,fit,payload,motion,reset:()=>{part='';pins=[];filter();updatePins()}}
}
