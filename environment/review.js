// Fixed race cameras. Off the regular game path, no lap or preference writes.
window.reviewGuia=({point,gl,metresAt,stationAt,advance,show})=>{
 const settings=new URLSearchParams(location.search)
 let shaderError=''
 gl.debug.onShaderError=(ctx,program,vs,fs)=>{
  shaderError=ctx.getShaderInfoLog(fs)||ctx.getShaderInfoLog(vs)||ctx.getProgramInfoLog(program)||'编译失败'
  const warning=document.createElement('pre')
  warning.style='position:fixed;inset:0 0 auto;z-index:40000;margin:0;padding:12px;color:white;background:#861924;white-space:pre-wrap'
  warning.textContent='渲染异常 · '+shaderError
  document.body.append(warning);document.title='渲染异常'
 }
 if(settings.get('shot')==='tour'){
  const length=metresAt(6199)+point(6199).distanceTo(point(0))
  const origin=Math.max(0,Number(settings.get('from'))||0)%length
  const speed=Math.min(120,Math.max(10,Number(settings.get('speed'))||40))
  let last,paused=false,travel=0,elapsed=0,frames=0,laps=0
  const label=document.createElement('output')
  label.style='position:fixed;left:14px;bottom:12px;padding:6px 12px;color:white;background:#101215c9;font:14px system-ui;border-radius:4px;z-index:5000'
  document.body.append(label)
  show(stationAt(origin),settings.get('weather')||'clearing')
  addEventListener('keydown',e=>{
   if(e.code==='Space'&&!e.repeat){paused=!paused;last=undefined}
   if(e.code==='Escape')location.replace('./')
   e.stopImmediatePropagation();e.preventDefault()
  },true)
  return {
   advance(now){
    if(shaderError)return
    const realDt=paused||last===undefined?0:(now-last)/1000
    last=now
    const dt=Math.min(.1,realDt)
    travel+=dt*speed;elapsed+=realDt
    const m=(origin+travel)%length
    advance(stationAt(m),dt,paused?0:speed)
    if(realDt>0)frames++
    if(Math.floor(travel/length)>laps){laps++;document.title=`全圈巡览 · 已走完 ${laps} 圈 · ${Math.round(length)} m · ${(frames/elapsed).toFixed(1)} FPS`}
    if(frames%12===1||paused||frames===0)label.textContent=`巡览 ${Math.floor(m)} / ${Math.round(length)} m　${paused?'已暂停':Math.round(frames/Math.max(.01,elapsed))+' FPS'}　已走完 ${laps} 圈`
   },pose(){},sample(){}
  }
 }
 // station, weather, camera (along, lateral, height), target, vertical FOV
 const views=[
  [4541,'drizzle',-12.8,2.98,8.15,1.1,-.48,.18,44],
  [4694,'clear',7.55,.44,1.15,0,.86,1.58,44],
  [6128,'sunset',-8.6,-.65,1.54,13,.4,.14,36],
  [3545,'sunset',-7.4,-2.45,1.82,6,2.92,.93,41],
  [2170,'clearing',.06,.57,1.39,12,-2.82,-.74,64],
  [1893,'clear',-6.54,-.18,.84,8,2.36,2.32,53]
 ]
 const names=['雨巷','发夹弯','主直道','海湾','兵营','葡京弯']
 const residential=settings.get('shot')==='streets'
 const scouting=settings.get('shot')==='survey'||residential
 if(scouting){
  const stations=residential?[2565,2585,2610,3644,3696,3748,3814,3891,4084,4108,4450,4477,4486,4500,4526,4540,4554,4582,4612,4651,4668,4883,4924,4950]:[2930,3036,3150,3420,3492,3515,3540,3600,3704,3780,4110,4245,4300,4340,4380,4430,5024,5240,5320,5370,5440,5570,5730,5910]
  views.length=names.length=0
  for(const z of stations){views.push(residential?[z,'drizzle',-11,1.55,7.7,1,-.65,1.6,48]:[z,'sunset',-8,-3.2,3.8,4,1.8,2.4,54]);names.push(String(z))}
 }
 const sheet=settings.get('shot')==='all'||scouting
 const cols=scouting?6:3,cellW=scouting?384:640,cellH=cellW*9/16
 let index=0,shot,frames,start,grid
 const compare=settings.has('compare')&&!sheet
 const refs=['04792','09612','14870','18871','27024','31195']
 let photo,nav,left
 if(compare){
  document.documentElement.style.overflow='hidden';document.body.style.overflow='hidden'
  const root=document.createElement('div')
  root.style='position:fixed;inset:0;z-index:20000;background:#101114;color:white;display:grid;place-content:center;font:14px system-ui'
  root.innerHTML=`<style>#pair{display:grid;grid-template-columns:1fr 1fr;width:min(100vw,calc((100vh - 94px)*2.6875));gap:0}#pair>*{display:block;position:static;width:100%;height:auto;aspect-ratio:1376/1024}#choices{display:flex;gap:5px;justify-content:center;margin-top:12px}#choices button{position:static;font:inherit;background:#292a30;color:#fff;padding:7px 12px;border:0;border-radius:4px;cursor:pointer;width:auto;height:auto}#choices button[aria-current=true]{background:#ffcc42;color:#121212}</style><div style="display:grid;grid-template-columns:1fr 1fr;text-align:center;padding-bottom:8px"><b>游戏实机</b><b>参考原图</b></div><div id="pair"><canvas width="1376" height="1024"></canvas><img alt="参考原图"></div><div id="choices"></div>`
  document.body.append(root);left=root.querySelector('canvas').getContext('2d');photo=root.querySelector('img');nav=root.querySelector('#choices')
  names.forEach((name,i)=>{const button=document.createElement('button');button.textContent=(i+1)+' '+name;button.onclick=()=>select(i);nav.append(button)})
 }
 if(sheet){
  grid=document.createElement('canvas');grid.width=cols*cellW;grid.height=views.length/cols*cellH
  grid.style='position:fixed;inset:0;width:100%;height:100%;object-fit:contain;z-index:9999;background:#101114'
  document.body.append(grid)
 }
 const select=i=>{
  index=i;shot=views[i];frames=0;start=0
  show(shot[0],shot[1])
  if(compare){
   photo.src=`environment/references/eimu-image-17974837${refs[i]}.png`
   Array.from(nav.children).forEach((b,j)=>b.setAttribute('aria-current',j===i))
   gl.setSize(1376,1024,false)
   settings.set('shot',i+1);history.replaceState(null,'','?'+settings)
  }
  document.title=names[i]+' · 取景中'
 }
 select(Math.min(5,Math.max(0,parseInt(settings.get('shot'),10)-1||0)))
 addEventListener('keydown',e=>{
  if(e.code==='Escape')location.replace('./')
  if(!sheet&&/^[1-6]$/.test(e.key))select(+e.key-1)
  if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
   shot[0]+=(e.shiftKey?10:1)*(e.key==='ArrowRight'?1:-1);select(index)
  }
  e.stopImmediatePropagation();e.preventDefault()
 },true)
 return {
  pose(camera,aim){
   if(compare)camera.aspect=1376/1024
   const [z,,back,u,height,forward,x,y,fov]=shot
   camera.position.copy(point(z+back,u,height));aim.copy(point(z+forward,x,y));camera.fov=fov
  },
  sample(now){
   if(shaderError)return
   frames++
   const surface=gl.domElement
   if(compare)left.drawImage(surface,0,0)
   if(frames===6){
    start=now
    document.title=names[index]+' · '+shot[0]+' · '+surface.width+'×'+surface.height
    if(sheet){
     const g=grid.getContext('2d'),x=index%cols*cellW,y=Math.floor(index/cols)*cellH
     g.drawImage(surface,x,y,cellW,cellH)
     if(scouting){g.fillStyle='black';g.fillRect(x,y,70,32);g.fillStyle='white';g.font='22px sans-serif';g.fillText(names[index],x+5,y+24)}
     if(index<views.length-1)select(index+1)
     else document.title=(scouting?'沿线取景 · ':'六段实机 · ')+(settings.has('original')?'原版':'改版')
    }
   }
   if(!sheet&&frames>6&&(frames-6)%60===0){
    document.title=names[index]+' · '+shot[0]+' · '+surface.width+'×'+surface.height+' · '+(60000/(now-start)).toFixed(1)+' FPS'
    start=now
   }
  }
 }
}
