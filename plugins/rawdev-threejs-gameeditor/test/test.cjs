const fs=require('fs'),assert=require('node:assert/strict')
require('../dist/logic.js')
const L=global.__aicPlugin,s={records:{},files:{}}
// A small test scene sent as an AI reply. It is not part of the plugin.
function sampleSteps(){
 const parts=[]
 function add(kind,name,position,scale,color){parts.push({op:'object.add',input:{kind,name,position,scale,color}})}
 add('box','숲섬',[0,-.35,0],[13,.6,12],'#739f77')
 add('box','시냇물',[0,-.01,0],[13,.1,2.6],'#48aecb')
 for(let i=0;i<5;i++)add('box','다리 '+(i+1),[0,.19,(i-2)*.62],[2.5,.28,.55],'#cd9156')
 for(const z of [-3.7,3.7])add('box',z>0?'남쪽 길':'북쪽 길',[0,.02,z],[2.35,.15,4.4],'#dcc395')
 for(const [x,z,k] of [[-5,-4,1.4],[-3,-3,1],[-4,3,1.1],[4,-4,1.35],[5,-2,.87],[5,4,1.1],[3,3,.8]])add('tree','소나무 '+parts.length,[x,0,z],[k,k,k],k>1?'#218069':'#409757')
 for(const x of [-3,3])add('cylinder','바위 '+(x<0?'A':'B'),[x,.27,0],[1.6,.55,1.6],'#f2b550')
 return parts
}
let seq=0,revision=0
function apply(steps){
 const copy=structuredClone(s),aliases=new Map()
 for(const [stepIndex,step] of steps.entries()){
  const resolved=JSON.parse(JSON.stringify(step.input,(_,v)=>aliases.get(v)||v))
  const r=L.plan(copy,{...step,input:resolved},{stepIndex})
  if(r.error)return {ok:false,...r}
  for(const ch of r.changes){
   const id=ch.prefix?ch.prefix+(++seq):ch.id
   if(step.as)aliases.set(step.as,id)
   if(ch.after)copy.records[id]={id,type:ch.type,content:ch.after}
   else delete copy.records[id]
  }
 }
 assert.deepEqual(L.validate(copy,Object.keys(copy.records)),[])
 s.records=copy.records;return {ok:true,revision:'h'+(++revision)}
}
assert.ok(apply([{op:'object.add',input:{}}]).ok)
assert.ok(apply([{op:'object.lock',input:{id:'obj1',locked:true}}]).ok)
for(const op of ['object.edit','object.remove'])assert.equal(apply([{op,input:{id:'obj1'}}]).ok,false)
assert.equal(apply([{op:'object.add',input:{scale:[0,1,1]}}]).ok,false)
s.records={};seq=0
console.log('logic OK')
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright')
;(async()=>{
const browser=await chromium.launch({executablePath:process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--enable-unsafe-swiftshader']})
try{
 const p=await browser.newPage({viewport:{width:1100,height:710}})
 p.setDefaultTimeout(12000)
 const pageErrors=[]
 p.on('pageerror',e=>{console.log('ERROR',e.message);pageErrors.push(e.message)})
 p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,240))})
 await p.exposeFunction('logic',(method,params)=>{
  if(method==='readConcept')return {ok:true,base:'h'+revision,instance:'p1',editing:{id:'p1'},body:L.project(s).json}
  if(method==='applyOperation')return apply(params.steps)
  if(method==='register')s.files[params.id]=params
  return {ok:true}
 })
 await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<iframe sandbox="allow-scripts" style="border:0;width:1080px;height:690px"></iframe>'}))
 await p.goto('http://localhost:4444/')
 await p.evaluate(html=>{
  window.files={};window.saved=[]
  addEventListener('message',async({data:d,source})=>{
   if(!d.method||typeof d.id!=='number')return
   if(d.method==='shareSelection')window.sent=d.params
   const m=d.method,a=d.params;let result
   if(m==='capabilities')result={language:'ko',edit:true,conceptPick:true,conceptSelection:true,files:{addFile:true,download:true}}
   else if(m==='addFile'){
    const id='file-'+(1+Object.keys(files).length);files[id]=a.data;await logic('register',{id});result={ok:true,file:{id}}
   }else if(m==='downloadFile'){saved.push(a.file);result={ok:true,fileName:a.fileName}}
   else if(m==='pickFile')result={ok:true,file:{id:window.pickId||'file-1',fileName:window.pickName}}
   else if(m==='readFile')result={ok:true,blob:new Blob([files[a.file]])}
   else result=await logic(m,a)
   source.postMessage({aic:1,id:d.id,result},'*')
  })
  document.querySelector('iframe').srcdoc=html
 },fs.readFileSync('ui/index.html','utf8').replace('<meta charset="utf-8">',`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'">`))
 const f=p.frameLocator('iframe'),click=id=>f.locator('#'+id).click()
 try{
 async function aiReply(steps){
   assert.ok(apply(steps).ok)
   await p.locator('iframe').evaluate(el=>el.contentWindow.postMessage({event:'change',aic:1},'*'))
   await p.waitForTimeout(250)
 }
 const file=async id=>{if(!(await f.locator('#files').evaluate(el=>el.open)))await f.locator('summary').click();await click(id)}
 assert.equal(await f.locator('input[type=number],nav [data-mode],#del,#copy,#lock,#demo,#course').count(),0)
 await f.locator('#empty').waitFor()
 assert.match(await f.locator('#empty').textContent(),/GLB/)
 assert.equal(await f.locator('#zip').textContent(),'장면 패키지 ZIP')
 await f.locator('#said').fill('빈 장면에 길을 만들어줘')
 await f.locator('#said').press('Enter')
 await p.waitForFunction(()=>window.sent?.said==='빈 장면에 길을 만들어줘')
 assert.equal(revision,2)
 if(process.env.ASSETS){
  const {sceneRows}=await import('./test-fixtures.mjs')
  await aiReply(sceneRows().map(({locked,...input})=>({op:'object.add',input})))
  await f.locator('#list button').nth(39).waitFor({state:'attached'})
  await file('glb');await p.waitForFunction(()=>saved.length===1)
  await click('openLibrary')
  async function pickImage(format,color){
   await p.evaluate(async ([format,color])=>{
    const c=document.createElement('canvas');c.width=32;c.height=16
    const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,32,16)
    ctx.fillStyle='#674123';ctx.fillRect(4,0,3,16)
    const blob=await new Promise(resolve=>c.toBlob(resolve,'image/'+format))
    const id=window.pickId='file-'+(Object.keys(files).length+1)
    files[id]=await blob.arrayBuffer();window.pickName='bark.'+format
    await logic('register',{id})
   },[format,color])
  }
  async function commit(id){
   await click(id);await f.locator('#commitAsset').waitFor()
   await click('commitAsset');await f.locator('#review').waitFor({state:'hidden'})
  }
  await pickImage('png','#aa7755')
  await commit('importAsset')
  assert.equal(s.records.ast42.content.format,'png')
  await pickImage('webp','#844522')
  await commit('reimport')
  assert.equal(s.records.ast43.content.version,2)
  assert.equal(s.records.ast43.content.previous,'ast42')
  await pickImage('jpeg','#9e6633')
  await commit('importAsset')
  assert.equal(s.records.ast44.content.format,'jpg')
  await click('browse');await f.locator('#list button').nth(24).click()
  await f.locator('#said').fill('이 나무에만 적용해줘');await click('share')
  await p.waitForFunction(()=>window.sent?.payload.asset==='ast44')
  assert.deepEqual(await p.evaluate(()=>sent.records),['obj25','ast44'])
  assert.equal(s.records.obj25.content.surfaces,undefined)
  await aiReply([{op:'asset.material',input:{name:'Bark',maps:{baseColor:'ast43'},repeat:[2,2]}}])
  await aiReply([{op:'object.material',input:{id:'obj25',slot:'bark',material:'ast45'}}])
  assert.equal(s.records.obj26.content.surfaces,undefined)
  await click('fit');await click('uv')
  const rect=await f.locator('#uvMap').boundingBox()
  await p.mouse.move(rect.x+35,rect.y+28)
  await p.mouse.down()
  await p.mouse.move(rect.x+178,rect.y+120,{steps:7})
  await p.mouse.up()
  await f.locator('#said').fill('줄기의 선택 영역에만 이끼를 입혀줘')
  await p.waitForTimeout(250)
  await p.screenshot({path:'dist/surface.png'})
  await click('share')
  await p.waitForFunction(()=>window.sent?.payload.surface?.rect?.length===4)
  const uv=await p.evaluate(()=>window.sent.payload.surface)
  assert.equal(uv.slot,'bark');assert.equal(uv.channel,'baseColor')
  assert.equal(s.records.obj25.content.regions,undefined)
  await aiReply([
   {op:'object.region',input:{id:'obj25',slot:'bark',layer:'moss',rect:uv.rect,color:'#2a9b48',channel:'baseColor'}},
   {op:'object.part',input:{id:'obj25',part:'leaves',scale:[1.2,1,1.2],taper:.7}}
  ])
  const pixel=()=>f.locator('#uvMap').evaluate(c=>Array.from(c.getContext('2d').getImageData(90,75,1,1).data))
  const colored=await pixel()
  assert.deepEqual(colored,[42,155,72,255])
  await click('collision');await click('compare')
  assert.notDeepEqual(await pixel(),colored)
  assert.ok(await f.locator('#said').isDisabled())
  await click('compare');await click('collision')
  assert.deepEqual(await pixel(),colored)
  await click('openLibrary');await f.locator('#cards button').nth(3).waitFor()
  await p.waitForTimeout(350);await p.screenshot({path:'dist/assets.png'})
  await p.evaluate(()=>{window.pickId='file-1';window.pickName='scene.glb'})
  await commit('importAsset')
  assert.equal(L.project(s).json.assets.filter(x=>x.kind==='model').length,40)
  const imported=L.project(s).json.assets.find(a=>a.key==='obj25')
  assert.ok(imported)
  await aiReply([{op:'object.model',input:{id:'obj26',model:imported.id}}])
  await aiReply([{op:'asset.pine',input:{name:'Pine',height:3.8,color:'#34785a',seed:18}},{op:'asset.pattern',input:{name:'Grain',pattern:'grain',colors:['#80623a','#b47742'],seed:37}}])
  await aiReply([{op:'object.model',input:{id:'obj27',model:'ast86'}},{op:'asset.material',input:{name:'Wood',maps:{baseColor:'ast87'}}}])
  await aiReply([{op:'object.material',input:{id:'obj27',slot:'bark',material:'ast88'}}])
  await p.evaluate(()=>{window.pickId='file-1';window.pickName='subtree.glb'})
  await click('importAsset')
  await f.locator('#commitAsset').waitFor()
  const child=await f.locator('#branch option').evaluateAll(opts=>opts.find(o=>o.textContent.includes(' / '))?.value)
  assert.ok(child)
  await f.locator('#branch').selectOption(child)
  await click('commitAsset');await f.locator('#review').waitFor({state:'hidden'})
  const branch=L.project(s).json.assets.find(a=>a.nodePath?.length)
  assert.ok(branch)
  await aiReply([{op:'object.model',input:{id:'obj28',model:branch.id}}])
  await click('assetZip');await p.waitForFunction(()=>saved.length===2)
  await file('zip');await p.waitForFunction(()=>saved.length===3)
  const pack=Buffer.from(await p.evaluate(()=>Array.from(files[saved[2]])))
  const {unzipSync}=await import('three/addons/libs/fflate.module.js')
  const contents=unzipSync(pack)
  const scene=JSON.parse(Buffer.from(contents['scene.json']))
  assert.equal(scene.format,'aic.scene')
  assert.ok(!Object.keys(contents).some(k=>/index\.html|game\.js|logic\.json/.test(k)))
  const rows=scene.objects
  assert.equal(rows[24].paint[0].patches[0].layer,'moss')
  assert.equal(rows[24].shapes[0].taper,.7)
  assert.ok(rows[27].parts[0].nodePath.length)
  assert.equal(Object.keys(contents).filter(k=>k.startsWith('assets/')).length,2)
  assert.ok(Object.keys(contents).some(k=>k.endsWith('.webp')))
  fs.writeFileSync('dist/assets-package.zip',pack)
  await file('glb');await p.waitForFunction(()=>saved.length===4)
  const n=L.project(s).json.assets.length
  s.records={};revision++
  await p.locator('iframe').evaluate(el=>el.contentWindow.postMessage({event:'change',aic:1},'*'))
  await p.waitForTimeout(250)
  await p.evaluate(()=>{window.pickId=saved[1];window.pickName='library.zip'})
  await click('openLibrary');await commit('importAsset')
  const restored=L.project(s).json.assets
  assert.equal(restored.length,n)
  assert.deepEqual(restored.find(a=>a.nodePath?.length).nodePath,branch.nodePath)
  assert.equal(restored.find(a=>a.name==='Bark').maps.baseColor,restored.find(a=>a.version===2).id)
  console.log('Library import and reimport, AI-only assignment, scene package ZIP, preview GLB and asset ZIP round trip OK',n)
  return
 }
 await aiReply(sampleSteps())
 await f.locator('#list button').nth(17).waitFor({state:'attached'})
 await click('openMap')
 assert.deepEqual(await f.locator('#layerList label').allTextContents(),['지형0','경로0','영역0','장면 객체18'])
 await p.waitForTimeout(200);await p.screenshot({path:'dist/map.png'})
 await click('mapExit')
 await f.locator('#canvas').click({position:{x:540,y:300}})
 await f.locator('#said').fill('여기만 바꿔줘')
 await f.locator('#said').press('Enter')
 await p.waitForFunction(()=>window.sent?.said==='여기만 바꿔줘')
 const hit=await p.evaluate(()=>window.sent)
 assert.equal(hit.payload.point.length,3)
 assert.ok(hit.payload.surface.slot)
 assert.equal(hit.payload.surface.uv.length,2)
 assert.equal(hit.records.length,1)
 assert.match(L.describeSelection(s,{selection:hit.payload}).text,/Clicked point XYZ/)
 await click('browse')
 await f.locator('#list button').nth(10).click()
 await f.locator('#said').fill('위치를 조정하고 잠가줘')
 await f.locator('#said').press('Shift+Enter')
 assert.equal((await f.locator('#said').inputValue()).endsWith('\n'),true)
 await f.locator('#said').press('Enter')
 await p.waitForFunction(()=>window.sent?.records[0]==='obj11')
 assert.equal(s.records.obj11.content.position[0],-3)
 await aiReply([{op:'object.edit',input:{id:'obj11',position:[2.25,0,-3],assetKey:'pine_A'}},{op:'object.lock',input:{id:'obj11',locked:true}}])
 assert.equal(s.records.obj11.content.locked,true)
 // Physics data: the Collision shapes button draws it, and the package gets sizes measured on screen.
 assert.ok(await f.locator('#collision').isEnabled())
 await click('clear')
 assert.ok(await f.locator('#collision').isDisabled())
 await aiReply([{op:'object.edit',input:{id:'obj1',physics:{body:'static',shape:'box'}}},{op:'object.edit',input:{id:'obj12',physics:{body:'dynamic',shape:'capsule',mass:40}}}])
 await click('collision')
 assert.equal(await f.locator('#collision').getAttribute('aria-pressed'),'true')
 await p.waitForTimeout(200);await p.screenshot({path:'dist/physics.png'})
 await click('collision')
 await p.screenshot({path:'dist/preview.png'})
 await file('glb');await p.waitForFunction(()=>saved.length===1)
 await file('json');await p.waitForFunction(()=>saved.length===2)
 await file('load');await f.locator('#list button').nth(35).waitFor({state:'attached'})
 assert.equal(s.records.obj21.content.sourceId,'obj1')
 assert.equal(s.records.obj31.content.assetKey,'pine_A')
 const layout=await p.evaluate(()=>JSON.parse(new TextDecoder().decode(files['file-2'])))
 assert.equal(layout.replaceGeometry,false);assert.equal(layout.objects[10].assetKey,'pine_A')
 assert.equal(layout.objects[10].position[0],2.25)
 await file('zip');await p.waitForFunction(()=>saved.length===3)
 const {unzipSync}=await import('three/addons/libs/fflate.module.js')
 const pack=unzipSync(Buffer.from(await p.evaluate(()=>Array.from(files[saved[2]]))))
 assert.deepEqual(Object.keys(pack).sort(),['assets/model-1.glb','scene.json'])
 const packed=JSON.parse(Buffer.from(pack['scene.json'])).objects
 assert.equal(packed.length,36);assert.equal(packed.find(o=>o.id==='obj31').assetKey,'pine_A')
 assert.deepEqual(packed.find(o=>o.id==='obj1').physics,{body:'static',shape:'box',size:[13,.6,12],offset:[0,0,0]})
 const capsule=packed.find(o=>o.id==='obj12').physics
 assert.equal(capsule.mass,40);assert.ok(capsule.size.radius>0&&capsule.size.height>=2*capsule.size.radius&&capsule.offset[1]>0,JSON.stringify(capsule))
 assert.ok(!('physics' in packed.find(o=>o.id==='obj2')))
 await p.setViewportSize({width:480,height:760})
 await p.locator('iframe').evaluate(i=>i.style.width='448px')
 await p.waitForTimeout(200)
 assert.ok(await f.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth))
 assert.deepEqual(pageErrors,[])
 console.log('GLB, JSON and scene package round trip',await p.evaluate(()=>Object.values(files).map(x=>x.byteLength)),L.project(s).json.objects.length)
 }catch(e){console.log(await f.locator('#msg').textContent({timeout:1000}).catch(()=>''));throw e}
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
