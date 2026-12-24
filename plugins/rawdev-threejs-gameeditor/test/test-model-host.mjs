// End-to-end test against a disposable, loopback-only AIC installation.
import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import assert from 'node:assert/strict'
import {unzipSync} from 'three/addons/libs/fflate.module.js'
const require=createRequire(import.meta.url)
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright')
const cli=process.env.TEST_AIC_CLI||path.join(path.dirname(process.execPath),'node_modules','aicommunicator','bin','aic.js')
const sdk=createRequire(cli)
const {Client}=sdk('@modelcontextprotocol/sdk/client/index.js')
const {StdioClientTransport}=sdk('@modelcontextprotocol/sdk/client/stdio.js')
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'scene-check-'))
const data=path.join(temp,'data'),folder=path.join(temp,'results')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^AIC_|^CODEX_|^PG|^MSSQL|^DATABASE_URL/i.test(k)))
env.AIC_HOME=data;env.AIC_NO_STATS='1';env.AIC_NO_BROWSER='1';env.AIC_NO_CODEX_SERVER='1';env.AIC_NO_CODEX_WATCH='1'
const socket=net.createServer()
await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve))
const port=String(socket.address().port)
await new Promise(resolve=>socket.close(resolve))
const args=['--data',data,'--port',port]
function aic(...params){
 return execFileSync(process.execPath,[cli,...params,...args],{env,encoding:'utf8',windowsHide:true,timeout:45000,stdio:['ignore','pipe','pipe']}).trim()
}
const bridge=new Client({name:'scene-local-test',version:'1.0.0'})
let browser,page,started=false,connected=false,frame,phase='init'
async function call(name,params={}){
 const r=await bridge.callTool({name,arguments:params})
 const value=r.content[0].text
 if(r.isError)throw Error('Rejected '+name+' '+value.slice(0,250))
 try{return JSON.parse(value)}catch{return value}
}
const work='Scene verification'
async function main(){
 phase='install'
 aic('plugin','install',process.env.TEST_PACKAGE||`./rawdev.threejs-gameeditor-${JSON.parse(fs.readFileSync('manifest.json','utf8')).version}.tgz`,'--yes')
 aic('start','--background');started=true
 const status=JSON.parse(aic('status','--json'))
 assert.equal(String(status.port),port);assert.equal(status.lan,false)
 console.log('Local clean AIC',status.version)
 phase='bridge'
 await bridge.connect(new StdioClientTransport({command:process.execPath,args:[cli,'bridge','--no-start',...args],env}))
 connected=true
 const inventory=await call('list_documents')
 assert.equal(inventory.documents.length,0)
 phase='browser'
 browser=await chromium.launch({executablePath:process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--enable-unsafe-swiftshader']})
 page=await browser.newPage({viewport:{width:1440,height:980}})
 page.setDefaultTimeout(9000)
 const pageErrors=[]
 page.on('pageerror',e=>pageErrors.push(e.name))
 // Pass only this disposable instance's screen address straight to its browser.
 const localScreen=aic('open','--print').match(/http:\/\/[^\s]+/)?.[0]
 if(new URL(localScreen).port!==port)throw Error('Unexpected port')
 await page.goto(localScreen,{waitUntil:'domcontentloaded'})
 await page.waitForTimeout(800)
 if(await page.locator('[data-more-kinds]').isVisible())await page.locator('[data-more-kinds]').click()
 await page.locator('.home-new .kind-tile').filter({hasText:'three.js game editor'}).click()
 await page.locator('.home-title').fill(work)
 await page.locator('.home-title').press('Enter')
 await page.waitForTimeout(950)
 const document=(await call('list_documents')).documents.find(x=>x.title===work)?.id
 assert.ok(document,'Missing isolated test document')
 const saved=await call('set_work_folder',{document,path:folder,done:true})
 if(saved.ok===false)throw Error('Test folder failed '+saved.error)
 await call('read_changes',{document})
 await call('describe_document',{document,operations:['asset.material','object.material','object.part','object.region']})
 for(let pass=0;pass<24&&!frame;pass++){
  for(const f of page.frames())if(await f.locator('#openMap').count()){frame=f;break}
  if(!frame)await page.waitForTimeout(300)
 }
 if(!frame)throw Error('Missing scene frame')
 const el=id=>frame.locator('#'+id),click=id=>el(id).click()
 phase='native picker'
 await click('openLibrary')
 await page.waitForTimeout(450)
 async function pick(file){
  const [picker]=await Promise.all([page.waitForEvent('filechooser',{timeout:20000}),click('importAsset')])
  await picker.setFiles(file)
  await el('commitAsset').waitFor()
  await click('commitAsset')
  await el('review').waitFor({state:'hidden'})
 }
 const fixture=await page.evaluate(()=>{
  const c=document.createElement('canvas');c.width=c.height=128
  const ctx=c.getContext('2d')
  for(let x=0;x<128;x++)for(let y=0;y<128;y++){
   const k=Math.floor(28*Math.sin(x*.6+Math.sin(y/11)) + 17*Math.sin(x*2.2+y*.14))
   ctx.fillStyle='rgb('+(120+k)+','+(75+k)+','+(44+k)+')';ctx.fillRect(x,y,1,1)
  }
  return c.toDataURL().split(',')[1]
 })
 const fixturePath=path.join(temp,'bark.png')
 fs.writeFileSync(fixturePath,Buffer.from(fixture,'base64'))
 await pick(fixturePath)
 phase='model picker'
 const payload=unzipSync(fs.readFileSync('dist/assets-package.zip'))
 const glbPath=path.join(temp,'model.glb')
 fs.writeFileSync(glbPath,payload[Object.keys(payload).find(k=>k.endsWith('.glb'))])
 await pick(glbPath)
 await el('cards').locator('button').nth(1).waitFor()
 phase='model pins'
 console.log('model loaded',await el('target').textContent(),await el('cards').innerText(),await el('inspectAsset').evaluate(e=>e.outerHTML))
 await click('inspectAsset')
 await el('modelTools').waitFor()
 const rect=await el('modelCanvas').boundingBox()
 await page.mouse.click(rect.x+rect.width*.5,rect.y+rect.height*.55)
 await frame.locator('#pins span').first().waitFor({state:'attached'})
 await el('said').fill('1번 지점을 블렌더에서 수정해줘')
 await click('share')
 await page.waitForTimeout(550)
 const selection=JSON.stringify(await call('read_selection',{document}))
 if(!selection.includes('Pin 1')||!selection.includes('model source in Blender')||!selection.includes('1번 지점'))throw Error('Host selection '+selection.slice(0,250))
 console.log('PASS AIC selection contains pin, source and instruction')
 await click('backScene');await click('openLibrary')
 phase='finish test input'
 await page.getByRole('button',{name:/^(완료|Done)$/}).click()
 await page.waitForTimeout(400)
 phase='bind via MCP'
 const read=()=>call('read_concept',{document,form:'json'})
 // The plugin has no sample scene, so the AI places the 40 test objects first.
 const {sceneRows}=await import('./test-fixtures.mjs')
 const seeded=await call('apply_operation',{document,base_revision:(await read()).base,steps:sceneRows().map(({locked,...input})=>({op:'object.add',input})),done:true,request_id:'local-scene-seed'})
 if(!seeded.ok)throw Error('Seed '+JSON.stringify(seeded).slice(0,350))
 await el('list').locator('button').nth(39).waitFor({state:'attached'})
 const state=await read(),scene=state.withOthers||state.body
 const tree=scene.objects.find(x=>x.kind==='tree')
 assert.equal(scene.objects.length,40)
 const tex=scene.assets.find(a=>a.kind==='texture'),model=scene.assets.find(a=>a.kind==='model')
 assert.ok(tex&&model)
 const steps=[
  {op:'asset.material',as:'$newmat',input:{name:'Bark',maps:{baseColor:tex.id}}},
  {op:'object.material',input:{id:tree.id,slot:'bark',material:'$newmat'}},
  {op:'object.part',input:{id:tree.id,part:'bark',scale:[1.4,1,1.4]}},
  {op:'object.region',input:{id:tree.id,layer:'moss',slot:'bark',rect:[0,.1,.6,.4],channel:'baseColor',color:'#709533'}},
  {op:'object.model',input:{id:scene.objects.filter(o=>o.kind==='tree')[1].id,model:model.id}}
 ]
 const result=await call('apply_operation',{document,base_revision:state.base,steps,done:true,request_id:'local-scene-test'})
 if(!result.ok)throw Error('AI edit '+JSON.stringify(result).slice(0,350))
 await page.waitForTimeout(850)
 if(await el('closeLibrary').isVisible())await click('closeLibrary')
 await click('compare');await click('compare')
 phase='export'
 await frame.locator('summary').click()
 await click('zip')
 for(let i=0;i<45;i++){
  const zip=fs.readdirSync(folder,{recursive:true}).find(p=>p.endsWith('.zip'))
  if(zip){
   const bytes=fs.readFileSync(path.join(folder,zip))
   const entries=unzipSync(bytes),rows=JSON.parse(new TextDecoder().decode(entries['scene.json'])).objects
   const edited=rows.find(x=>x.id===tree.id)
   assert.equal(edited.shapes[0].scale[0],1.4)
   assert.equal(edited.paint[0].patches[0].layer,'moss')
   assert.ok(rows.some(x=>x.kind==='glb'))
   assert.equal(pageErrors.length,0)
   fs.writeFileSync('dist/host-package.zip',bytes)
   console.log('PASS actual AIC file picker, GLB + PNG, MCP edits, comparison and work-folder scene package',rows.length,bytes.length)
   return
  }
  await page.waitForTimeout(300)
 }
 throw Error('No file written')
}
try{await main()}catch(e){
 const safe=t=>String(t).replace(/https?:\S+|[a-zA-Z0-9_-]{28,}/g,'…').slice(0,350)
 console.error('Phase',phase,safe(e.message))
 if(page)await page.screenshot({path:'dist/'+path.basename(process.argv[1],'.mjs')+'-fail.png'}).catch(()=>{})
 if(frame)await frame.locator('body').screenshot({path:'dist/model-host-debug.png',timeout:2000}).catch(()=>{})
 if(page)console.error('Screen',safe(await page.locator('body').innerText().catch(()=>'')))
 if(frame)console.error('Plugin',safe(await frame.locator('#msg').innerText().catch(()=>'')))
 process.exitCode=1
}finally{
 if(browser)await browser.close()
 if(connected)await bridge.close()
 if(started)aic('stop')
}
