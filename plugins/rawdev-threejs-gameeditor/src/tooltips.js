import {korean} from './lang.js'
// All tips are local UI. Never send a selection or invoke an editor command from help.
const tips={
 editorHelp:'현재 화면의 사용 순서와 AI에게 보낼 예시를 봅니다.',
 clear:'현재 선택과 표시를 해제합니다. 저장된 객체는 그대로 유지됩니다.',
 share:'선택 정보와 요청을 AI에게 보냅니다. Enter로 보내고 Shift + Enter로 줄을 바꿉니다.',
 openMap:'장면을 지도로 보고 지점, 길, 영역을 표시해 AI에게 수정을 요청합니다.',
 openModel:'선택한 모델을 돌려 보고 바꿀 표면에 번호를 찍습니다.',
 openAnimation:'동작을 재생하고 고칠 프레임과 부위를 표시합니다. 애니메이션이 있는 GLB가 필요합니다.',
 browse:'이름이나 레코드 ID로 객체를 찾습니다. 항목을 두 번 누르면 화면에 맞춥니다.',
 openLibrary:'모델과 이미지를 등록하거나 새 버전을 가져옵니다.',
 uv:'객체 하나를 선택한 뒤 재질과 텍스처에서 수정할 부분을 지정합니다.',
 compare:'직전 장면과 현재 장면을 같은 시점에서 번갈아 봅니다. 변경 전 화면은 보기 전용입니다.',
 collision:'물리 데이터가 있는 객체의 충돌 모양을 선으로 겹쳐 봅니다. 파랑은 고정, 주황은 동적, 보라는 키네마틱 물체입니다. 선택한 소나무에는 충돌 기준도 표시합니다. 장면은 바뀌지 않습니다.',
 fit:'선택한 객체를 화면에 맞춥니다. 선택이 없으면 장면 전체를 보여 줍니다. 단축키 F',
 top:'선택 대상이나 전체 장면을 위에서 내려다봅니다.',
 grid:'바닥의 1m 간격 격자를 표시하거나 숨깁니다.',
 lod:'거리에 따라 모델 정밀도를 바꾸거나 한 단계로 고정합니다. 0이 가장 정밀합니다.',
 files:'GLB를 열거나 현재 장면을 미리보기 GLB, 배치 JSON, 장면 패키지 ZIP으로 저장합니다.',
 load:'GLB 모델을 장면에 바로 배치합니다. 원본 버전 관리는 에셋에서 가져오세요.',
 glb:'현재 정밀도로 장면 객체의 미리보기 GLB를 저장합니다. 맵과 애니메이션 원본까지 보관하려면 장면 패키지 ZIP을 사용하세요.',
 json:'배치와 맵 좌표를 JSON으로 저장합니다. 모델 파일은 별도입니다.',
 zip:'게임 코드가 읽을 scene.json과 사용한 GLB, 텍스처 원본을 묶습니다. 길과 지형은 들어가고 검토용 영역은 빠집니다.',
 mapExit:'선택한 객체를 유지한 채 장면으로 돌아갑니다. 아직 보내지 않은 지도 표시는 사라집니다.',
 plan2d:'위에서 본 지도입니다. 드래그로 이동하고 휠이나 +와 −로 확대·축소하세요.',
 plan3d:'같은 대상을 입체로 확인합니다. 드래그로 회전하고 휠로 거리를 조절하세요.',
 pick:'지도 위의 객체나 왼쪽 목록의 이름을 고르세요. 빈 곳을 누르면 위치가 표시됩니다.',
 point:'한 곳을 찍고 위에 “여기에 소나무 한 그루를 심어줘”라고 입력해 보세요.',
 path:'시작점과 끝점을 차례로 찍으세요. 꺾이는 곳도 찍은 뒤 “폭 2m의 흙길을 만들어줘”라고 요청하세요.',
 area:'외곽을 따라 세 곳 이상 찍으세요. 마지막 점은 자동으로 연결됩니다. 위에 “이곳에 1m 높이의 지형을 만들어줘”라고 요청하세요.',
 mapUndo:'마지막에 찍은 점 하나를 취소합니다. 전체를 지우려면 상단의 ×를 누르세요.',
 mapLayers:'지형, 경로, 영역과 장면 객체를 따로 보거나 숨깁니다. 목록에서 저장된 항목도 찾을 수 있습니다.',
 mapPlus:'지도 중심을 확대합니다. 마우스 휠로는 가리킨 곳을 확대할 수 있어요.',
 mapMinus:'지도를 축소해 주변을 확인합니다.',
 mapFit:'표시 중인 전체 맵을 화면에 맞춥니다. 선택한 대상만 보려면 F를 누르세요.',
 backScene:'검토 화면을 닫고 원래 장면으로 돌아갑니다.',
 modelSource:'배치 하나 또는 모델 원본을 고릅니다. 수정 요청이 적용될 범위를 확인하세요.',
 animateMode:'모델과 애니메이션 검토 화면을 전환합니다.',
 reviewImport:'에셋에서 GLB 파일을 가져와 검토할 모델로 등록합니다.',
 modelFit:'현재 모델이 화면에 들어오도록 카메라를 맞춥니다. 단축키 F',
 frontView:'모델을 정면에서 봅니다.',sideView:'모델을 옆에서 봅니다.',overView:'모델을 위에서 봅니다.',
 bones:'모델에 뼈대를 겹쳐 관절의 위치와 움직임을 확인합니다.',
 modelLod:'검토할 모델 정밀도를 고릅니다. 숫자가 작을수록 정밀합니다.',
 resetPins:'찍어 둔 수정 지점을 모두 지웁니다. 모델은 그대로 유지됩니다.',
 clips:'검토할 애니메이션을 고릅니다.',prevFrame:'한 프레임 뒤로 이동합니다. 왼쪽 방향키',
 nextFrame:'한 프레임 앞으로 이동합니다. 오른쪽 방향키',playMotion:'선택한 구간을 재생하거나 멈춥니다. 스페이스바',
 motionSpeed:'검토용 재생 속도를 바꿉니다. 원본 동작 시간은 유지됩니다.',
 loopMotion:'선택한 구간을 반복해서 봅니다.',scrub:'원하는 프레임으로 이동한 뒤 모델 표면을 눌러 수정 지점을 표시하세요.',
 rangeIn:'현재 프레임을 검토 구간의 시작으로 지정합니다.',rangeOut:'현재 프레임을 검토 구간의 끝으로 지정합니다.',
 rangeAll:'시작과 끝을 초기화해 전체 동작을 봅니다.',
 importAsset:'GLB 모델, 이미지 또는 에셋 ZIP을 가져옵니다.',reimport:'선택한 에셋의 새 버전을 등록합니다. 기존 배치는 자동으로 바뀌지 않습니다.',
 inspectAsset:'선택한 원본을 모델 에디터에서 검토합니다.',assetZip:'이전 버전까지 포함한 에셋 라이브러리를 저장합니다.',
 commitAsset:'검사한 파일을 에셋에 등록합니다.',cancelAsset:'등록을 취소하고 라이브러리로 돌아갑니다.',
 branch:'가져올 모델 전체 또는 하위 부품을 고릅니다.',uvSlot:'수정할 재질을 고릅니다.',uvChannel:'색상이나 거칠기 등 확인할 텍스처 채널을 고릅니다.',
 closeLibrary:'에셋 목록을 닫습니다.',closeUv:'표면 선택 창을 닫습니다.'
}
// The same keys in English. test/test-language.mjs checks that none is missing.
const tipsEn={
 editorHelp:'Shows the steps for this view and an example request for the AI.',
 clear:'Clears the current selection and marks. Saved objects stay as they are.',
 share:'Sends the selection and your request to the AI. Enter sends, Shift + Enter starts a new line.',
 openMap:'Shows the scene as a map where you mark points, paths and areas and ask the AI for changes.',
 openModel:'Turn the selected model and put numbered pins on the surfaces to change.',
 openAnimation:'Play a motion and mark the frames and parts to fix. It needs a GLB with animation.',
 browse:'Finds objects by name or record ID. Double-click an item to fit it in the view.',
 openLibrary:'Register models and images, or bring in new versions.',
 uv:'Select one object, then choose the part of its material or texture to change.',
 compare:'Switches between the previous and the current scene from the same camera. The previous scene is read only.',
 collision:'Draws the collision shapes of objects that have physics data. Blue is static, orange is dynamic and purple is kinematic. A selected pine also shows its collision reference. The scene does not change.',
 fit:'Fits the selected objects in the view, or the whole scene when nothing is selected. Shortcut F',
 top:'Looks at the selection or the whole scene from above.',
 grid:'Shows or hides the 1 m grid on the ground.',
 lod:'Changes the model detail with distance, or keeps one level. 0 is the most detailed.',
 files:'Open a GLB, or save the scene as Preview GLB, Placement JSON or Scene package ZIP.',
 load:'Places a GLB model directly in the scene. Import it in Assets to keep versions of the original.',
 glb:'Saves a preview GLB of the scene objects at the current detail. Use Scene package ZIP to keep the maps and original animations.',
 json:'Saves placements and map coordinates as JSON. Model files are separate.',
 zip:'Packs scene.json for your game code with the GLB and texture originals in use. Paths and terrain are included, review areas are not.',
 mapExit:'Goes back to the scene and keeps the selected object. Map marks that you have not sent are cleared.',
 plan2d:'The map from above. Drag to move, and zoom with the wheel or + and −.',
 plan3d:'Shows the same things in 3D. Drag to rotate and use the wheel to move closer or away.',
 pick:'Choose an object on the map or a name in the list on the left. Clicking an empty place marks its position.',
 point:'Mark one place, then type “Plant a pine tree here” above.',
 path:'Click the start and the end in order, and each turn between them. Then ask “Make a 2 m wide dirt path”.',
 area:'Click three or more places along the edge. The last point joins the first. Then ask “Raise this into terrain 1 m high”.',
 mapUndo:'Removes the last point. To clear them all, press × at the top.',
 mapLayers:'Shows or hides terrain, paths, areas and scene objects. The list also helps you find saved items.',
 mapPlus:'Zooms in on the middle of the map. The mouse wheel zooms in on the place you point at.',
 mapMinus:'Zooms out to show more of the map.',
 mapFit:'Fits the whole visible map in the view. Press F to see only the selection.',
 backScene:'Closes this view and goes back to the scene.',
 modelSource:'Choose one placement or the model source. Check what your request will apply to.',
 animateMode:'Switches between the model view and the animation view.',
 reviewImport:'Brings in a GLB file through Assets and registers it as a model to review.',
 modelFit:'Fits the model in the view. Shortcut F',
 frontView:'Looks at the model from the front.',sideView:'Looks at the model from the side.',overView:'Looks at the model from above.',
 bones:'Draws the skeleton over the model so you can check the joints and how they move.',
 modelLod:'Chooses the detail level to review. A smaller number is more detailed.',
 resetPins:'Removes all pins. The model stays as it is.',
 clips:'Chooses the animation to review.',prevFrame:'Goes back one frame. Left arrow key',
 nextFrame:'Goes forward one frame. Right arrow key',playMotion:'Plays or pauses the selected range. Space bar',
 motionSpeed:'Changes the playback speed for review. The timing of the original motion stays.',
 loopMotion:'Repeats the selected range.',scrub:'Go to a frame, then click the model surface to mark what to change.',
 rangeIn:'Starts the review range at the current frame.',rangeOut:'Ends the review range at the current frame.',
 rangeAll:'Clears the start and end to show the full motion.',
 importAsset:'Brings in a GLB model, an image or an asset ZIP.',reimport:'Registers a new version of the selected asset. Existing placements do not change by themselves.',
 inspectAsset:'Opens the selected source in Model Editor.',assetZip:'Saves the asset library with all earlier versions.',
 commitAsset:'Registers the checked file as an asset.',cancelAsset:'Cancels and goes back to the library.',
 branch:'Chooses the whole model or one of its parts to import.',uvSlot:'Chooses the material to change.',uvChannel:'Chooses the texture channel to look at, such as color or roughness.',
 closeLibrary:'Closes the asset list.',closeUv:'Closes the surface panel.'
}
const guides={
 scene:['장면 에디터','객체를 누르거나 빈 바닥에서 위치를 고르세요.','위 대화창에 원하는 수정을 적고 AI에게 보내세요.','예시  “이 나무만 길에서 2m 더 멀리 옮겨줘.”'],
 map:['맵 에디터','지점은 한 곳, 경로는 두 곳 이상, 영역은 테두리를 따라 세 곳 이상 찍으세요.','위 대화창에 원하는 결과를 적고 AI에게 보내세요. 점을 찍는 동안에는 맵이 바뀌지 않아요.','예시  “이 경로에 폭 2m의 흙길을 만들어줘.”'],
 model:['모델 에디터','대상을 고르고 드래그로 돌려 보세요. 고칠 표면을 누르면 번호가 붙습니다.','번호와 수정 범위를 위 대화창에 함께 적으세요.','예시  “1번 꼬리 끝의 흰 털을 더 풍성하게 해줘.”'],
 animation:['애니메이션 에디터','시간 막대로 프레임을 고르고 시작과 끝을 지정하세요.','움직이는 모델을 누르면 재생이 멈추고 해당 자세에 번호가 붙습니다.','예시  “이 구간에서 1번 앞발이 지면에 닿도록 해줘.”']
}
const guidesEn={
 scene:['Scene view','Click an object, or a place on the empty ground.','Type the change in the top bar and send it to the AI.','Example: “Move only this tree 2 m farther from the path.”'],
 map:['Map Editor','Click one place for a point, two or more for a path, and three or more along the edge for an area.','Type what you want in the top bar and send it to the AI. Marking points does not change the map.','Example: “Make a 2 m wide dirt path along this line.”'],
 model:['Model Editor','Choose a target and drag to turn it. Click a surface to put a numbered pin on it.','In the top bar, write the pin number and what to change.','Example: “Make the white fur at the tip of the tail, pin 1, fuller.”'],
 animation:['Animation Editor','Pick a frame on the time bar and set the start and the end.','Click the moving model to pause it and put a numbered pin on that pose.','Example: “In this range, make the front paw at pin 1 touch the ground.”']
}
// What a person can ask for on each screen. Only what works is listed; limits live in the aiGuide.
const can={
 scene:[
  '배치: 모델을 놓고, 옮기고, 돌리고, 크기를 바꾸고, 복제하거나 지웁니다.',
  '모양: 기본 도형의 색, 모델의 재질과 텍스처를 바꾸고, 새로 가져온 모델 버전으로 바꿉니다.',
  '이름: 게임 코드가 찾을 이름, 키, 설계 메모를 붙입니다.',
  '물리 고정: 땅, 벽, 나무처럼 움직이지 않고 다른 물체를 막게 합니다.',
  '물리 움직임: 떨어지고, 부딪히고, 밀리고, 구르게 합니다. 무게를 정할 수 있습니다.',
  '물리 표면: 공처럼 튕기게, 더 미끄럽게 또는 덜 미끄럽게 합니다.',
  '물리 조종: 캐릭터나 움직이는 발판처럼 게임 코드가 움직이고 다른 물체를 밀게 합니다.',
  '충돌 모양: 상자, 공, 캡슐, 모델 모양 중에서 정하고 크기를 맞춥니다. [충돌 모양] 버튼으로 확인합니다.'
 ]
}
const canEn={
 scene:[
  'Placement: place, move, turn, resize, duplicate or remove models.',
  'Look: change the color of basic shapes and the material and texture of models, or switch to a newly imported model version.',
  'Names: give an object a name, a key or a design note that your game code can find.',
  'Fixed physics: make ground, walls or trees stay still and block other objects.',
  'Moving physics: let an object fall, collide, be pushed and roll. You can set its weight.',
  'Surface physics: make an object bounce like a ball, or make it more or less slippery.',
  'Controlled physics: let game code move a character or a moving platform that pushes other objects.',
  'Collision shape: choose a box, a sphere, a capsule or the shape of the model, and set the size. Check it with [Collision shapes].'
 ]
}
export function installTips(screen){
 const $=id=>document.getElementById(id)
 const tip=$('editorTip'),help=$('editorHelp'),guide=$('editorGuide')
 let owner=null,timer,held=null,block=null,pinned=false
 const control=node=>node.closest?.('button,select,summary,#loopMotion,#scrub,#layerList label')
 function description(el){
  if(el.closest('#layerList'))return korean?'이 레이어를 표시하거나 숨깁니다. 저장된 데이터는 바뀌지 않습니다.':'Shows or hides this layer. Saved data does not change.'
  if(el.closest('#mapIndex'))return el.dataset.id+(korean?' · 지도에서 이 항목을 선택하고 확대합니다.':' · Selects this item on the map and zooms in.')+(el.dataset.note?' '+el.dataset.note.slice(0,95):'')
  if(el.closest('#parts'))return korean?'선택한 부위만 따로 보고 수정할 지점을 표시합니다.':'Shows only this part so you can put pins on it.'
  if(el.closest('#pinList'))return el.dataset.tip||(korean?'이 지점만 지웁니다. 뒤 번호가 바뀝니다.':'Removes only this pin. The pins after it get new numbers.')
  if(el.id==='share'&&screen()==='map'&&el.disabled)return $('said').disabled?(korean?'이 화면을 편집할 수 있을 때 요청을 보낼 수 있습니다.':'You can send a request when this screen can be edited.'):$('mapGuide').textContent
  return (korean?tips:tipsEn)[el.dataset.mode||el.id||(el.tagName==='SUMMARY'?'files':'')]
 }
 function hide(){
  clearTimeout(timer)
  if(owner)owner.removeAttribute('aria-describedby')
  owner=null;pinned=false;tip.hidden=true
 }
 function show(el,keep=false){
  hide()
  if(!el?.getClientRects().length||!guide.hidden)return
  const text=description(el)
  if(!text)return
  owner=el;pinned=keep
  tip.textContent=text;tip.hidden=false
  el.setAttribute('aria-describedby',tip.id)
  const rect=el.getBoundingClientRect(),x=(rect.left+rect.right-tip.offsetWidth)/2
  let y=rect.bottom+9
  if(y+tip.offsetHeight>innerHeight-6)y=rect.top-tip.offsetHeight-9
  tip.style.left=Math.max(6,Math.min(x,innerWidth-tip.offsetWidth-6))+'px'
  tip.style.top=Math.max(6,y)+'px'
 }
 function closeGuide(){
  guide.hidden=true;help.setAttribute('aria-expanded','false')
 }
 help.onclick=()=>{
  hide()
  if(!guide.hidden){closeGuide();return}
  const [title,first,next,sample]=(korean?guides:guidesEn)[screen()]
  $('guideTitle').textContent=korean?title+' 사용법':'How to use '+title
  $('guideFirst').textContent=first;$('guideNext').textContent=next;$('guideSample').textContent=sample
  const list=(korean?can:canEn)[screen()]||[]
  $('guideCan').hidden=!list.length
  $('guideCanList').replaceChildren(...list.map(text=>{const li=document.createElement('li');li.textContent=text;return li}))
  help.setAttribute('aria-expanded','true');guide.hidden=false
  guide.style.top=Math.min(help.getBoundingClientRect().bottom+10,innerHeight*.35)+'px'
 }
 $('guideClose').onclick=()=>{closeGuide();help.focus({preventScroll:true});hide()}
 document.addEventListener('pointerover',e=>{
  if(e.pointerType==='touch'||pinned||e.buttons)return
  const el=control(e.target)
  if(!el||el.contains(e.relatedTarget))return
  hide();timer=setTimeout(()=>show(el),310)
 })
 document.addEventListener('pointerout',e=>{
  const el=control(e.target)
  if(!pinned&&el&&!el.contains(e.relatedTarget))hide()
 })
 document.addEventListener('focusin',e=>{
  const el=control(e.target)
  if(el?.matches(':focus-visible')&&!held)show(el)
  if(!guide.hidden&&!guide.contains(e.target)&&e.target!==help)closeGuide()
 })
 document.addEventListener('focusout',()=>{if(!pinned)hide()})
 document.addEventListener('pointerdown',e=>{
  hide();held=null;block=null
  if(!guide.contains(e.target)&&!help.contains(e.target))closeGuide()
  const el=control(e.target)
  if(e.pointerType!=='touch'||!el||!description(el)||el.matches('select,input'))return
  held={x:e.clientX,y:e.clientY,id:e.pointerId}
  timer=setTimeout(()=>{block=el;show(el,true)},480)
 },true)
 document.addEventListener('pointermove',e=>{
  if(held?.id===e.pointerId&&Math.hypot(e.clientX-held.x,e.clientY-held.y)>9){held=null;hide()}
 },true)
 for(const type of ['pointerup','pointercancel'])document.addEventListener(type,e=>{
  if(held?.id===e.pointerId){clearTimeout(timer);held=null}
 },true)
 document.addEventListener('contextmenu',e=>{if(held||pinned)e.preventDefault()},true)
 document.addEventListener('click',e=>{
  if(block?.contains(e.target)&&e.detail!==0){e.preventDefault();e.stopImmediatePropagation();block=null;return}
  hide()
 },true)
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&(!tip.hidden||!guide.hidden)){
   e.stopPropagation();e.preventDefault()
   if(!guide.hidden)$('guideClose').click()
   hide()
  }
 },true)
 document.addEventListener('scroll',hide,true)
 window.addEventListener('resize',()=>{hide();closeGuide()})
 window.addEventListener('blur',hide)
}
