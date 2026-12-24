import * as T from 'three'
import {korean,t} from './lang.js'
import {featureMesh,measure,releaseMap} from './map-geometry.js'

const $=id=>document.getElementById(id)
const layers=[
 ['terrain','지형','#609f79'],['path','경로','#eac384'],['zone','영역','#6bb9ef'],
 ['object','장면 객체','#6ed6ac']
]
const category=o=>o.points?o.kind:'object'
const distance=([x,z],[a,b])=>Math.hypot(x-a,z-b)
const corners=o=>{
 const [x,,z]=o.position,dx=Math.abs(o.scale[0])/2,dz=Math.abs(o.scale[2])/2
 return [[x-dx,z-dz],[x+dx,z+dz]]
}
const place=o=>[o.position[0],o.position[2]]
const rounded=p=>p.map(v=>+v.toFixed(2))
const describe=(p,area)=>measure(p,area).toFixed(2)+(area?' m²':' m')
const names={pick:'선택',point:'지점',path:'경로',area:'영역'}

export function createMapEditor({scene,stage,notify,report,exit,focus,render}){
 const room=$('mapRoom'),canvas=$('mapCanvas'),ctx=canvas.getContext('2d')
 const open=()=>!room.hidden,three=()=>open()&&canvas.hidden
 const geometry=new T.Group(),overlay=new T.Group(),previous=new T.Group()
 previous.visible=false
 scene.add(geometry,overlay,previous)
 const hidden=new Set()
 let maps=[],objects=[],rev,selected=null,mode='pick',points=[],zoom=4,cx=0,cz=0,w=0,h=0,drag=null,dirty=false
 const visible=o=>!hidden.has(category(o))
 const object=()=>objects.find(o=>o.id===selected)
 const feature=()=>maps.find(m=>m.id===selected)
 const current=()=>feature()||object()
 const inPlan=p=>[w/2+(p[0]-cx)*zoom,h/2+(p[1]-cz)*zoom]
 const world=([x,y])=>[(x-w/2)/zoom+cx,(y-h/2)/zoom+cz]
 function payload(){
  return {rev,objects:object()?[selected]:[],asset:null,mapReview:{mode,points:points.map(p=>p.slice()),id:feature()?.id||null}}
 }
 function guidance(){
  const row=current(),n=points.length
  if(dirty)return [t('장면이 바뀌었어요. 대상을 다시 선택하세요.'),t('수정할 대상을 다시 선택하세요')]
  if(row)return [row.locked?t('잠긴 대상입니다. 수정하려면 먼저 잠금 해제를 요청하세요.'):t('선택한 대상의 변경 내용을 위에 적고 AI에게 보내세요.'),row.locked?t('예) 이 항목의 잠금을 풀어줘'):row.kind==='path'?t('예) 이 길의 폭을 3m로 넓혀줘'):row.kind==='terrain'?t('예) 이 지형의 높이를 2m로 바꿔줘'):t('선택한 대상을 어떻게 바꿀까요?')]
  if(mode==='pick')return [three()?t('드래그로 회전하고 수정할 대상을 누르세요.'):t('대상을 누르거나 경로·영역을 선택하세요.'),t('예) 이 길 옆에 나무를 심어줘')]
  const required={point:1,path:2,area:3}[mode]
  const example={point:t('예) 여기에 소나무 한 그루를 심어줘'),path:t('예) 이 경로에 폭 2m의 흙길을 만들어줘'),area:t('예) 이 영역에 높이 1m의 지형을 만들어줘')}[mode]
  const next=n>=required?t('위에 원하는 변경을 적고 AI에게 보내세요.'):mode==='point'?t('지도에 한 곳을 찍으세요.'):mode==='path'?(n?t('끝점이나 꺾이는 곳을 한 번 더 찍으세요.'):t('길을 시작할 위치를 찍으세요.')):(korean?'외곽을 따라 '+(3-n)+'곳'+(n?' 더':'')+' 찍으세요. 끝은 자동으로 연결됩니다.':'Mark '+(3-n)+(n?' more':'')+' point'+(3-n>1?'s':'')+' along the edge. The last point joins the first.')
  return [next,n>=required?example:next]
 }
 function selection(){
  const row=current()
  const detail=row?.points||points
  const area=row?row.kind!=='path':mode==='area'
  return {
   placeholder:guidance()[1],
   title:row?row.name+(row.locked?' 🔒':''):points.length?t(names[mode])+' · '+points.length:t('맵 전체'),
   detail:row?.position?row.id+'  ·  XYZ '+rounded(row.position).join(', ')+' m':
    detail.length?(row?row.id+'  ·  ':'')+(detail.length===1?'XZ '+detail[0].join(', ')+' m':describe(detail,area))+
    (row?(korean?'  ·  높이 ':'  ·  Height ')+row.height+' m'+(row.width?(korean?'  ·  폭 ':'  ·  Width ')+row.width+' m':''):(korean?'  ·  저장 전':'  ·  not saved')):
    (korean?'객체 '+objects.length+'개  ·  맵 레코드 '+maps.length+'개':'Objects '+objects.length+'  ·  Map records '+maps.length),
   valid:!dirty&&(mode==='pick'||points.length>=({point:1,path:2,area:3})[mode])
  }
 }
 function path(p,close=false){
  ctx.beginPath()
  p.forEach((v,i)=>{const xy=inPlan(v);if(i)ctx.lineTo(...xy);else ctx.moveTo(...xy)})
  if(close)ctx.closePath()
 }
 function dot(x,y,r,color){
  ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fillStyle=color;ctx.fill()
 }
 const labels=[]
 function label(x,y,str,color='#d4e7eb',avoid=true){
  const text=str.length>20?str.slice(0,20)+'…':str
  ctx.font='600 12px system-ui';ctx.textBaseline='middle'
  const size=ctx.measureText(text).width
  if(avoid){
   if(x<0||x>w||y<0||y>h)return
   x=Math.min(x,w-size-10)
   const offset=[0,-25,25,-50,50].find(d=>y+d>=12&&y+d<=h-12&&!labels.some(([l,t,r])=>x<r+15&&x+size+15>l&&Math.abs(y+d-t)<24))
   if(offset===undefined)return
   y+=offset;labels.push([x,y,x+size])
  }
  ctx.fillStyle='#102333ee';ctx.beginPath();ctx.roundRect(x-6,y-11,size+12,22,5);ctx.fill()
  ctx.fillStyle=color;ctx.fillText(text,x,y)
 }
 function paint(){
  if(!open()||three()||!w||!h)return
  labels.length=0
  ctx.clearRect(0,0,w,h)
  const step=10**Math.floor(Math.log10(80/zoom)),gap=step*zoom*(step*zoom<26?5:1)
  const [u,v]=inPlan([0,0])
  ctx.lineWidth=1;ctx.strokeStyle='#243947';ctx.beginPath()
  for(let x=u%gap;x<w;x+=gap){ctx.moveTo(x,0);ctx.lineTo(x,h)}
  for(let y=v%gap;y<h;y+=gap){ctx.moveTo(0,y);ctx.lineTo(w,y)}
  ctx.stroke()
  ctx.lineCap='round';ctx.lineJoin='round'
  for(const kind of ['terrain','path','zone'])for(const m of maps)if(m.kind===kind&&visible(m)){
   path(m.points,kind!=='path')
   ctx.strokeStyle=m.color;ctx.lineWidth=kind==='path'?Math.max(2,m.width*zoom):1.5
   if(kind!=='path'){ctx.fillStyle=m.color+(kind==='zone'?'35':'99');ctx.fill()}
   if(kind==='zone')ctx.setLineDash([6,4])
   ctx.stroke();ctx.setLineDash([])
   if(selected===m.id){
    ctx.strokeStyle='#ffffff';ctx.lineWidth=2;ctx.stroke()
    for(const p of m.points)dot(...inPlan(p),4,'#fff')
   }
  }
  for(const o of objects){
   if(!visible(o))continue
   const [x,y]=inPlan(place(o))
   const pine=o.kind==='tree'
   const radius=Math.max(2,Math.min(30,zoom*(pine?.8:.48)*Math.abs(o.scale[0])))
   dot(x,y,radius,pine?'#245948':'#638aa7')
   dot(x,y,radius*.66,pine?'#459475':'#9ed2ee')
  }
  if(object()){
   const [x,y]=inPlan(place(object()))
   ctx.beginPath();ctx.arc(x,y,10,0,2*Math.PI);ctx.lineWidth=2;ctx.strokeStyle='#ffeb96';ctx.stroke()
   label(x+13,y-18,object().name,'#ffeb96')
  }
  for(const m of maps)if(visible(m)){
   const [x,y]=inPlan(m.points[0])
   label(x+8,y-12,m.name,m.color)
  }
  if(points.length){
   path(points,mode==='area')
   ctx.lineWidth=2;ctx.strokeStyle='#84ffe1';ctx.fillStyle='#65fed224';ctx.setLineDash([7,4])
   if(mode==='area')ctx.fill()
   ctx.stroke();ctx.setLineDash([])
   points.forEach((p,i)=>{const [x,y]=inPlan(p);dot(x,y,5,'#a1ffe3');label(x+10,y-10,String(i+1),'#d4e7eb',false)})
  }
  ctx.lineWidth=2;ctx.strokeStyle='#a4c2d0'
  const right=w-22,len=gap>90?gap/2:gap
  ctx.beginPath();ctx.moveTo(right-len,h-87);ctx.lineTo(right,h-87);ctx.stroke()
  label(right-Math.max(46,len),h-103,+(len/zoom).toPrecision(3)+' m','#d4e7eb',false)
  label(right-36,151,'↑ −Z','#d4e7eb',false)
 }
 function resize(){
  if(!open()||three())return
  w=canvas.clientWidth;h=canvas.clientHeight
  const d=Math.min(devicePixelRatio,2)
  canvas.width=Math.round(w*d);canvas.height=Math.round(h*d);ctx.setTransform(d,0,0,d,0,0);paint()
 }
 new ResizeObserver(resize).observe(canvas)
 function fit(single=false){
  const target=single&&current()
  const pts=target?target.points||corners(target):[...objects.filter(visible).flatMap(corners),...maps.filter(visible).flatMap(m=>m.points),...points]
  if(three()){focus(target?.id,pts);return}
  if(!pts.length)pts.push([-10,-10],[10,10])
  let x=Infinity,z=Infinity,a=-Infinity,b=-Infinity
  for(const [i,j] of pts){x=Math.min(x,i);a=Math.max(a,i);z=Math.min(z,j);b=Math.max(b,j)}
  const left=$('mapRail').hidden?0:200
  zoom=Math.max(.0001,Math.min(100,Math.max(60,w-left-114)/Math.max(a-x,6),Math.max(60,h-116)/Math.max(b-z,6)))
  cx=(x+a)/2-(left-40)/2/zoom;cz=(z+b)/2+22/zoom
  paint()
 }
 function refreshWorld(){
  for(const node of geometry.children){
   const m=maps.find(a=>a.id===node.userData.mapId)
   node.visible=three()?visible(m):m.kind!=='zone'
  }
  const rows=new Map(objects.map(o=>[o.id,o]))
  for(const m of stage.children){
   const o=rows.get(m.userData.aicRecord)
   if(o)m.visible=!three()||visible(o)
  }
  releaseMap(overlay)
  if(three()){
   const item=selected&&(geometry.children.find(m=>m.userData.mapId===selected)||stage.children.find(m=>m.userData.aicRecord===selected))
   if(item)overlay.add(new T.BoxHelper(item,0xffdf83))
   if(points.length){
    const vertices=points.map(([x,z])=>new T.Vector3(x,.09,z))
    const geom=new T.BufferGeometry().setFromPoints(vertices)
    const line=mode==='area'?T.LineLoop:T.Line
    overlay.add(new line(geom,new T.LineBasicMaterial({color:0x81ffdc,depthTest:false})),new T.Points(geom,new T.PointsMaterial({color:0x98ffe7,size:8,sizeAttenuation:false,depthTest:false})))
    overlay.children.forEach(m=>m.renderOrder=99)
   }
  }
  render()
 }
 function update(send=true){
  const sel=selection()
  $('mapName').textContent=sel.title;$('mapDetails').textContent=sel.detail
  $('mapUndo').disabled=!points.length
  for(const b of $('mapModes').children)b.setAttribute('aria-pressed',String(b.dataset.mode===mode))
  for(const b of $('mapIndex').children)b.setAttribute('aria-pressed',String(b.dataset.id===selected))
  $('mapGuide').textContent=guidance()[0]
  paint()
  if(three())refreshWorld()
  report(send)
 }
 function choose(id=null){
  mode='pick';selected=id;points=[];dirty=false;update()
 }
 function addPoint(p){
  if(points.length>=64){notify(t('최대 64개 지점을 지정할 수 있습니다.'));return}
  const q=rounded(p)
  if(mode==='point')points=[]
  if(points.some(a=>distance(a,q)===0))return
  if(q.some(n=>Math.abs(n)>100000)){notify(t('맵 좌표가 허용 범위를 벗어났습니다.'));return}
  selected=null;dirty=false;points.push(q);update()
 }
 function hit(pos){
  let nearest=null,best=11
  for(const o of objects)if(visible(o)){
   const d=distance(pos,inPlan(place(o)))
   if(d<best){best=d;nearest=o.id}
  }
  if(nearest)return nearest
  const d=canvas.width/w
  for(const m of maps.slice().reverse())if(visible(m)){
   path(m.points,m.kind!=='path');ctx.lineWidth=m.kind==='path'?Math.max(10,zoom*m.width):8
   if(ctx.isPointInStroke(pos[0]*d,pos[1]*d)||m.kind!=='path'&&ctx.isPointInPath(pos[0]*d,pos[1]*d))return m.id
  }
 }
 function clickAt(id,p){
  if(mode!=='pick')addPoint(p)
  else if(id)choose(id)
  else{mode='point';addPoint(p)}
 }
 canvas.onpointerdown=e=>{
  if(e.button!==0)return
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,cx,cz,moved:false};canvas.setPointerCapture(e.pointerId)
 }
 canvas.onpointermove=e=>{
  if(!drag||e.pointerId!==drag.id)return
  const x=e.clientX-drag.x,y=e.clientY-drag.y
  if(Math.hypot(x,y)>4)drag.moved=true
  if(drag.moved){cx=drag.cx-x/zoom;cz=drag.cz-y/zoom;paint()}
 }
 canvas.onpointercancel=()=>drag=null
 canvas.onpointerup=e=>{
  if(!drag||e.pointerId!==drag.id)return
  if(!drag.moved){
   const rect=canvas.getBoundingClientRect(),p=[e.clientX-rect.left,e.clientY-rect.top]
   clickAt(hit(p),world(p))
  }
  drag=null
 }
 function scale(f,p=[w/2,h/2]){
  const a=world(p)
  zoom=Math.max(.0001,Math.min(500,zoom*f))
  const b=world(p)
  cx+=a[0]-b[0];cz+=a[1]-b[1];paint()
 }
 canvas.onwheel=e=>{e.preventDefault();scale(Math.exp(-e.deltaY*.001),[e.offsetX,e.offsetY])}
 $('mapPlus').onclick=()=>scale(1.4);$('mapMinus').onclick=()=>scale(1/1.4)
 $('mapFit').onclick=()=>fit(false)
 $('mapUndo').onclick=()=>{points.pop();update()}
 for(const b of $('mapModes').children)b.onclick=()=>{selected=null;mode=b.dataset.mode;points=[];dirty=false;update()}
 function rail(){
  $('layerList').replaceChildren();$('mapIndex').replaceChildren()
  for(const [key,title,color] of layers){
   const l=document.createElement('label'),c=document.createElement('input'),swatch=document.createElement('i'),n=document.createElement('small')
   c.type='checkbox';c.checked=!hidden.has(key);swatch.style.background=color
   n.textContent=[...objects,...maps].filter(o=>category(o)===key).length
   c.onchange=()=>{
    if(c.checked)hidden.delete(key);else hidden.add(key)
    if(current()&&!visible(current()))choose()
    rail();update(false)
   }
   l.append(c,swatch,t(title),n);$('layerList').append(l)
  }
  for(const m of maps.filter(visible)){
   const b=document.createElement('button');b.textContent=m.name+(m.locked?' 🔒':'')
   b.setAttribute('aria-label',m.name+' · '+m.id);b.dataset.id=m.id;b.dataset.note=m.note
   b.onclick=()=>{choose(m.id);fit(true)}
   $('mapIndex').append(b)
  }
  if(!$('mapIndex').children.length)$('mapIndex').textContent=maps.length?t('표시할 항목 없음'):t('경로나 영역을 찍고 AI에게 생성을 요청하세요.')
 }
 function toggleRail(show){
  $('mapRail').hidden=!show;$('mapLayers').setAttribute('aria-pressed',String(show))
 }
 $('mapLayers').onclick=()=>toggleRail($('mapRail').hidden)
 function switchView(is3d){
  canvas.hidden=is3d
  $('plan2d').setAttribute('aria-pressed',String(!is3d));$('plan3d').setAttribute('aria-pressed',String(is3d))
  $('mapPlus').hidden=$('mapMinus').hidden=is3d
  if(!is3d){refreshWorld();resize();if(current()&&((object()?[place(object())]:feature().points).every(p=>{const [x,y]=inPlan(p);return x<0||x>w||y<0||y>h})))fit(true)}
  update(false)
  if(is3d)fit(!!current())
 }
 $('plan2d').onclick=()=>switchView(false);$('plan3d').onclick=()=>switchView(true)
 function enter(id){
  room.hidden=false;room.parentElement.classList.add('mapping')
  hidden.clear();toggleRail(room.clientWidth>620);rail()
  points=[];mode='pick';selected=id||null;dirty=false
  switchView(false);fit(!!current());report(true)
 }
 function close(){
  const o=object()
  room.hidden=true;room.parentElement.classList.remove('mapping')
  refreshWorld();exit(o?.id)
 }
 $('mapExit').onclick=close
 function refresh(data,base,changed){
  const stale=open()&&rev!==base&&(points.length||selected)
  if(changed){
   releaseMap(previous)
   for(const m of maps)if(m.kind!=='zone')previous.add(featureMesh(m))
  }
  rev=base;objects=data.objects;maps=data.maps||[]
  releaseMap(geometry)
  for(const m of maps)geometry.add(featureMesh(m))
  if(open()){
   if(stale){selected=null;points=[];mode='pick';dirty=!!$('said').value.trim();notify(t('장면이 갱신되어 선택을 초기화했습니다. 새 대상을 선택하세요.'))}
   rail();update(false)
  }
  refreshWorld()
 }
 return {open,three,enter,close,refresh,selection,payload,geometry,reset:()=>choose(),fit:()=>fit(!!current()),rows:()=>maps,
  hasBefore:()=>!!previous.children.length,compare(before){geometry.visible=!before;previous.visible=before},
  pick3d(id,p){if(id&&mode==='pick')choose(id);else if(p)clickAt(null,[p.x,p.z])}}
}
