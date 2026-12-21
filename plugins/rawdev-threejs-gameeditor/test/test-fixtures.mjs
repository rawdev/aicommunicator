// A plain test scene with 40 placements: ground and crates (0-9), lamps (10-23) and pines (24-39).
// It is only used by the tests and is not shipped in the plugin.
export function sceneRows(){
 const rows=[]
 const add=(name,position,scale,color,kind='box')=>rows.push({name,position,scale,color,kind,rotation:[0,0,0],assetKey:kind==='tree'?'spruce':'',sourceId:'',locked:false,note:''})
 add('Ground',[0,-.12,-40],[12,.24,94],'#8fb26a')
 for(let i=0;i<9;i++)add('Crate '+(i+1),[i%2?2:-2,.4,-8*(i+1)],[.8,.8,.8],'#ae5433')
 for(let i=0;i<14;i++)add('Lamp '+(i+1),[i%2?3:-3,1.2,-6*(i+1)],[.4,.4,.4],'#ffcc36','sphere')
 for(let i=0;i<16;i++){
  const k=1.45+(i%3)*.36
  add('Pine '+(i+1),[i%2?4.65:-4.65,0,-5*i],[k,k,k],'#247955','tree')
 }
 return rows
}
