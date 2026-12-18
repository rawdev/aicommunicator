import {build} from 'esbuild'
import fs from 'node:fs'
const read=p=>fs.readFileSync(p,'utf8')
fs.mkdirSync('dist',{recursive:true})
fs.writeFileSync('dist/logic.js',read('src/logic.js'))
async function bundle(path){
 const r=await build({entryPoints:[path],bundle:true,minify:true,write:false,legalComments:'inline',target:'es2022'})
 return r.outputFiles[0].text
}
const editor=await bundle('src/editor.js')
fs.writeFileSync('ui/index.html',read('src/ui.html').replace('/*MAP_CSS*/',()=>read('src/map.css')).replace('<!--MAP_ROOM-->',()=>read('src/map.html')).replace('/*MODEL_CSS*/',()=>read('src/model-review.css')).replace('<!--MODEL_ROOM-->',()=>read('src/model-review.html')).replace('/*APP*/',()=>editor.replaceAll('</script','<\\/script')))
