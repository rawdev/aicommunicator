// Every Korean text on the screen has English. The screen is Korean only when AIC says ko.
import assert from 'node:assert/strict'
import fs from 'node:fs'
const hangul=/[가-힣]/,read=f=>fs.readFileSync(new URL('../src/'+f,import.meta.url),'utf8')
const lang=read('lang.js')
const en=Function(lang.slice(lang.indexOf('const en='),lang.indexOf('export let korean'))+';return en')()
for(const [ko,text] of Object.entries(en))assert.ok(text&&!hangul.test(text),'English for '+ko)
const missing=[]
let used=0
for(const f of fs.readdirSync(new URL('../src/',import.meta.url)).filter(f=>f.endsWith('.js')&&!['lang.js','tooltips.js'].includes(f))){
 for(const [i,line] of read(f).split('\n').entries()){
  for(const m of line.matchAll(/'((?:[^'\\]|\\.)*)'/g)){
   if(!hangul.test(m[1]))continue
   used++
   // t('…') looks it up. tr('…','…') and korean?…:… carry both texts on the same line.
   const both=/\btr\(|korean\?/.test(line)&&!Object.hasOwn(en,m[1])&&!line.slice(0,m.index).endsWith('t(')
   if(!both&&!Object.hasOwn(en,m[1])&&!line.includes('const aliases='))missing.push(f+':'+(i+1)+' '+m[1])
  }
 }
}
// HTML: text between tags and the aria-label and placeholder values
for(const f of ['ui.html','map.html','animation.html','model-review.html'])for(const [i,line] of read(f).split('\n').entries()){
 for(const m of line.matchAll(/<([a-z0-9]+)([^>]*)>([^<]*)|(?:^|>)([^<>]+)/g)){
  const text=m[3]??m[4]
  if(text&&hangul.test(text)){used++;if(!/data-en=/.test(m[2]||'')&&!Object.hasOwn(en,text))missing.push(f+':'+(i+1)+' '+text)}
 }
 for(const m of line.matchAll(/(?:aria-label|placeholder)="([^"]*)"/g))if(hangul.test(m[1])){used++;if(!Object.hasOwn(en,m[1]))missing.push(f+':'+(i+1)+' '+m[1])}
}
assert.deepEqual(missing,[])
assert.ok(used>150)
const tips=read('tooltips.js')
const lists=Function(tips.slice(tips.indexOf('const tips='),tips.indexOf('export function installTips'))+';return {tips,tipsEn,guides,guidesEn,can,canEn}')()
for(const name of ['tips','guides','can']){
 const ko=lists[name],english=lists[name+'En']
 assert.deepEqual(Object.keys(english),Object.keys(ko))
 for(const k of Object.keys(ko)){
  assert.ok(!hangul.test(JSON.stringify(english[k])),name+' '+k)
  if(Array.isArray(ko[k]))assert.equal(english[k].length,ko[k].length)
 }
}
console.log('English for every Korean screen text OK',used)
