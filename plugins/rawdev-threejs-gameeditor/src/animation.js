import * as T from 'three'
const $=id=>document.getElementById(id)
// Review time is in GLB seconds. The ruler displays one-based Blender frames.
export function animationReview({scene,draw,send,fit,tr}){
 const bar=$('timeline'),toggle=$('animateMode'),clips=$('clips'),slider=$('scrub'),play=$('playMotion')
 let root,mixer,action,clip,skeleton,grid,frame=1,first=1,last=1,count=1,fps=30,raf=0,prev=0,enabled=false
 const active=()=>enabled&&!!clip
 const timeFor=f=>Math.min(clip.duration,(f-1)/fps)
 function data(){
  if(!active())return null
  return {clip:clips.options[clips.selectedIndex].text,index:+clips.value,frame,fps,
   seconds:+timeFor(frame).toFixed(6),duration:+clip.duration.toFixed(6),range:[first,last],
   secondsRange:[+timeFor(first).toFixed(6),+timeFor(last).toFixed(6)],loop:$('loopMotion').checked}
 }
 function pause(){
  cancelAnimationFrame(raf);raf=0
  play.textContent=tr('▶ 재생','▶ Play');play.setAttribute('aria-pressed','false')
 }
 function render(t){
  if(!active())return
  action.enabled=true;action.paused=true;action.time=t;mixer.update(0)
  root.updateMatrixWorld(true)
  frame=Math.min(count,Math.round(t*fps)+1)
  slider.value=frame
  $('frameRead').textContent=frame+' / '+count+' F'
  $('motionTime').textContent=t.toFixed(3)+' s'
  $('frameRead').title=clip.duration.toFixed(3)+' s · '+fps+' fps'
  draw()
 }
 function seek(f,report=true){
  if(!active())return
  pause()
  render(timeFor(Math.max(1,Math.min(count,f))))
  if(report)send()
 }
 function hold(){if(active())seek(frame,false)}
 function updateRange(){
  $('rangeRead').textContent=first+' – '+last+' F'
  $('frameBand').style.left=((first-1)/(count-1)*100)+'%'
  $('frameBand').style.width=((last-first)/(count-1)*100)+'%'
 }
 function run(){
  if(!active())return
  if(raf){seek(frame);return}
  if(frame<first||frame>=last)seek(first,false)
  let time=timeFor(frame)
  prev=performance.now()
  play.textContent=tr('Ⅱ 정지','Ⅱ Pause');play.setAttribute('aria-pressed','true')
  function tick(now){
   time+=Math.max(0,now-prev)*.001*Number($('motionSpeed').value);prev=now
   if(time>=timeFor(last)){
    if(!$('loopMotion').checked){seek(last);return}
    time=timeFor(first)+(time-timeFor(first))%Math.max(.00001,timeFor(last)-timeFor(first))
   }
   render(time);raf=requestAnimationFrame(tick)
  }
  raf=requestAnimationFrame(tick)
 }
 function choose(index,report=true){
  pause()
  mixer.stopAllAction();clips.value=String(index)
  clip=root.animations[index]
  action=mixer.clipAction(clip);action.setLoop(T.LoopOnce,1);action.clampWhenFinished=true;action.play()
  first=1;last=count=Math.max(2,Math.round(clip.duration*fps)+1)
  slider.min=1;slider.max=count
  $('ticks').style.setProperty('--step',100/Math.min(120,count-1)+'%')
  updateRange();seek(1,report)
 }
 function change(on,report=true){
  pause();enabled=on&&!!root?.animations.length
  bar.hidden=!enabled
  $('modelRoom').classList.toggle('motion',enabled)
  toggle.setAttribute('aria-pressed',String(enabled))
  toggle.textContent=enabled?tr('모델 보기','Model view'):tr('애니메이션','Animation')
  $('studioTitle').textContent=enabled?'Animation Editor':'Model Editor'
  $('studioHint').hidden=enabled
  $('modelLod').hidden=enabled
  $('bones').hidden=!enabled||!root?.rigInfo?.bones
  if(skeleton)skeleton.visible=enabled&&$('bones').getAttribute('aria-pressed')==='true'
  if(grid)grid.visible=enabled
  if(enabled){
   choose(+clips.value||0,false)
   if(report)fit([1,.18,.38])
  }else{
   mixer?.stopAllAction();root?.updateMatrixWorld(true);draw()
  }
  if(report)send()
 }
 function clear(){
  pause()
  if(mixer){mixer.stopAllAction();mixer.uncacheRoot(root)}
  if(skeleton){scene.remove(skeleton);skeleton.dispose()}
  if(grid){scene.remove(grid);grid.dispose()}
  root=mixer=clip=action=grid=skeleton=null
  toggle.hidden=true;change(false,false)
 }
 function bind(model,on){
  root=model
  toggle.hidden=!root.animations?.length
  if(toggle.hidden)return
  fps=root.rigInfo?.fps||30
  mixer=new T.AnimationMixer(root)
  clips.replaceChildren(...root.animations.map((c,i)=>new Option(c.name||'Clip '+(i+1),i)))
  $('bones').setAttribute('aria-pressed','false')
  if(root.rigInfo?.bones){
   skeleton=new T.SkeletonHelper(root);skeleton.material.depthTest=false
   skeleton.material.transparent=true;skeleton.renderOrder=100;scene.add(skeleton)
  }
  const h=new T.Box3().setFromObject(root).getSize(new T.Vector3()).length()
  grid=new T.GridHelper(Math.max(h*2,.01),20,0x728999,0x566b7d)
  grid.material.transparent=true;grid.material.opacity=.35;scene.add(grid)
  $('rate').textContent=fps+' fps · '+(root.rigInfo?.bones||0)+tr('개 뼈',' bones')
  change(on,false)
 }
 function restore(mark){
  if(!mark){if(enabled)change(false,false);return}
  if(!root.animations[mark.index])return
  if(!enabled)change(true,false)
  if(+clips.value!==mark.index)choose(mark.index,false)
  ;[first,last]=mark.range;updateRange()
  seek(mark.frame,false)
 }
 toggle.onclick=()=>change(!enabled)
 $('bones').onclick=()=>{
  if(!skeleton)return
  skeleton.visible=!skeleton.visible;$('bones').setAttribute('aria-pressed',String(skeleton.visible));draw()
 }
 play.onclick=run
 clips.onchange=()=>choose(+clips.value)
 slider.oninput=()=>seek(+slider.value,false)
 slider.onchange=send
 $('prevFrame').onclick=()=>seek(frame-1)
 $('nextFrame').onclick=()=>seek(frame+1)
 $('rangeIn').onclick=()=>{hold();first=Math.min(frame,count-1);last=Math.max(last,first+1);updateRange();send()}
 $('rangeOut').onclick=()=>{hold();last=Math.max(frame,2);first=Math.min(first,last-1);updateRange();send()}
 $('rangeAll').onclick=()=>{first=1;last=count;updateRange();send()}
 $('loopMotion').onchange=send
 document.addEventListener('visibilitychange',()=>{if(document.hidden&&raf)hold()})
 return {bind,clear,hold,seek,data,active,run,restore,step:d=>seek(frame+d)}
}
