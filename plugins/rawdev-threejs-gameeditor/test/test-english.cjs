// The English screen in a real browser: no Korean in any view, tooltip or help panel. Needs playwright (see docs/development.md).
const fs=require('fs'),assert=require('node:assert/strict')
require('../dist/logic.js')
const L=global.__aicPlugin,s={records:{},files:{}},hangul=/[가-힣]/
let seq=0
for(const step of [
 {op:'object.add',input:{kind:'box',name:'Ground',position:[0,-.35,0],scale:[13,.6,12],color:'#739f77'}},
 {op:'object.add',input:{kind:'tree',name:'Pine',position:[2,0,1],scale:[1,1,1],color:'#409757'}},
 {op:'map.add',input:{name:'Trail',kind:'path',width:2,points:[[0,0],[3,-5]]}}
]){
 const r=L.plan(s,step,{stepIndex:0});assert.ok(!r.error,JSON.stringify(r))
 for(const ch of r.changes){const id=ch.prefix?ch.prefix+(++seq):ch.id;s.records[id]={id,type:ch.type,content:ch.after}}
}
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright')
;(async()=>{
const browser=await chromium.launch({executablePath:process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--enable-unsafe-swiftshader']})
try{
 const p=await browser.newPage({viewport:{width:1300,height:800}}),errors=[]
 p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message))
 await p.exposeFunction('logic',m=>m==='readConcept'?{ok:true,base:'h1',instance:'p1',editing:{id:'p1'},body:L.project(s).json}:{ok:true})
 await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<iframe sandbox="allow-scripts" style="border:0;width:1280px;height:780px"></iframe>'}))
 await p.goto('http://localhost:4444/')
 await p.evaluate(html=>{
  addEventListener('message',async({data:d,source})=>{
   if(!d.method||typeof d.id!=='number')return
   const result=d.method==='capabilities'?{language:'en',edit:true,conceptPick:true,conceptSelection:true,files:{addFile:true,download:true}}:await logic(d.method)
   source.postMessage({aic:1,id:d.id,result},'*')
  })
  document.querySelector('iframe').srcdoc=html
 },fs.readFileSync('ui/index.html','utf8'))
 const f=p.frameLocator('iframe'),out=process.env.OUT||'dist'
 await f.locator('#list button').first().waitFor({state:'attached'})
 // Hidden parts count too: a panel may open later.
 const korean=()=>f.locator('body').evaluate(body=>{
  const found=[],it=document.createTreeWalker(body,NodeFilter.SHOW_TEXT)
  while(it.nextNode())if(it.currentNode.parentElement.tagName!=='SCRIPT'&&/[가-힣]/.test(it.currentNode.data))found.push(it.currentNode.data)
  for(const el of body.querySelectorAll('*'))for(const a of ['aria-label','placeholder','title','data-tip'])if(/[가-힣]/.test(el.getAttribute(a)||''))found.push(a+' '+el.getAttribute(a))
  return found
 })
 let tips=0
 async function check(name){
  // The timeline and model tools get their English when Model Editor opens, so they are checked there.
  const left=await korean()
  assert.deepEqual(left,[],name)
  for(const id of await f.locator('button:visible,select:visible,summary:visible').evaluateAll(els=>els.map((el,i)=>i))){
   const el=f.locator('button:visible,select:visible,summary:visible').nth(id)
   await el.dispatchEvent('pointerover',{pointerType:'mouse',buttons:0});await p.waitForTimeout(330)
   const tip=f.locator('#editorTip')
   if(await tip.isVisible()){tips++;assert.ok(!hangul.test(await tip.textContent()),name+' '+await tip.textContent())}
   await el.dispatchEvent('pointerout',{pointerType:'mouse'})
  }
  await f.locator('#editorHelp').click({force:true});await f.locator('#editorGuide').waitFor()
  assert.deepEqual(await korean(),[],name+' help')
  await p.screenshot({path:out+'/english-'+name+'.png'})
  await f.locator('#guideClose').click()
 }
 await f.locator('#openModel').click();await p.waitForTimeout(500);await check('model');await f.locator('#backScene').click()
 await check('scene')
 await f.locator('#files summary').click();assert.deepEqual(await korean(),[]);await p.screenshot({path:out+'/english-files.png'})
 await f.locator('#files summary').click()
 await f.locator('#openLibrary').click();await check('assets');await f.locator('#closeLibrary').click()
 await f.locator('#openMap').click();await check('map')
 for(const mode of ['point','path','area']){
  await f.locator('[data-mode='+mode+']').click();assert.deepEqual(await korean(),[],mode)
  for(let i=0;i<3;i++){await f.locator('#mapCanvas').click({position:{x:520+i*50,y:300+(i%2)*70}});assert.deepEqual(await korean(),[],mode+' '+i)}
 }
 assert.deepEqual(errors,[])
 assert.ok(tips>25,'tips '+tips)
 console.log('English screen without Korean OK, tooltips',tips)
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)})
