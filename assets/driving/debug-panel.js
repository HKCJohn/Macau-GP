(function(root){
'use strict'
// Developer-only physics overlay. Hidden by default; F8 or ?debug=1 toggles it.
const stateColors={
 GRIP:'#6ee7a8',NEAR_LIMIT:'#d7e86a',LIGHT_SLIP:'#ffd166',CONTROLLED_OVERSTEER:'#ff9f43',
 UNDERSTEER:'#ff7b54',SPIN_OUT:'#ff5d73',RECOVERY:'#67d6ff',WALL_CONTACT:'#ff5ec4'
}
let config=null,panel=null,els=null,visible=false,built=false,lastRender=0,lastTelemetry=null,keyBound=false

const WHEEL_SLOT_TO_PHYSICS=[0,2,1,3]
const safeCall=(fn,...args)=>{try{return typeof fn==='function'?fn(...args):undefined}catch{return undefined}}
const finite=v=>typeof v==='number'&&Number.isFinite(v)
const fmt=(v,digits=1,suffix='')=>finite(v)?v.toFixed(digits)+suffix:'—'
const fmtSigned=(v,digits=2,suffix='')=>finite(v)?(v>=0?'+':'')+v.toFixed(digits)+suffix:'—'
const fmtInt=(v,suffix='')=>finite(v)?Math.round(v).toLocaleString('en-US')+suffix:'—'
const fmtPct=v=>finite(v)?(v*100).toFixed(0)+'%':'—'
const fmtEnergy=v=>{
 if(!finite(v))return '—'
 if(Math.abs(v)>=1e6)return (v/1e6).toFixed(2)+' MJ'
 if(Math.abs(v)>=1e3)return (v/1e3).toFixed(1)+' kJ'
 return v.toFixed(0)+' J'
}
const arrayAt=(arr,i)=>{if(Array.isArray(arr))return arr[i];return undefined}
// Resolve FL/FR/RL/RR from wheel objects (front + Y sign) so the display is
// independent of array ordering, falling back to the contract's 4-value array.
function orderedWheels(t,arrayKey,wheelKey,scale){
 const out=[null,null,null,null]
 const wheels=t&&Array.isArray(t.wheels)?t.wheels:null
 if(wheels){
  for(let k=0;k<wheels.length;k++){
   const w=wheels[k]
   if(!w||typeof w.front!=='boolean'||!finite(w.Y))continue
   const idx=w.front?(w.Y<0?0:1):(w.Y<0?2:3)
   let v=wheelKey?w[wheelKey]:undefined
   if(!finite(v))v=arrayAt(t[arrayKey],k)
   if(finite(v))out[idx]=v*scale
  }
  for(let i=0;i<4;i++){
   if(out[i]!=null)continue
   const pi=WHEEL_SLOT_TO_PHYSICS[i]
   let v=wheelKey?wheels[pi]?.[wheelKey]:undefined
   if(!finite(v))v=arrayAt(t[arrayKey],pi)
   if(finite(v))out[i]=v*scale
  }
  return out
 }
 for(let i=0;i<4;i++){const v=arrayAt(t[arrayKey],i);if(finite(v))out[i]=v*scale}
 return out
}
function nowMs(){
 try{return root.performance&&typeof root.performance.now==='function'?root.performance.now():Date.now()}
 catch{return Date.now()}
}
function debugParamOn(){
 try{
  const search=String(root.location?.search||'')
  const p=new URLSearchParams(search)
  const v=p.get('debug')
  return v==='1'||v==='true'
 }catch{return false}
}

function css(el,styles){if(!el||!el.style)return;for(const k of Object.keys(styles))el.style[k]=styles[k]}

function makeRow(label,key,opts={}){
 const row=document.createElement('div')
 css(row,{display:'flex',alignItems:'baseline',justifyContent:'space-between',gap:'10px',padding:'1px 0'})
 const name=document.createElement('span')
 name.textContent=label
 css(name,{color:'#8ea2b8',whiteSpace:'nowrap',fontSize:'11px',letterSpacing:'.02em'})
 const value=document.createElement('span')
 value.textContent='—'
 css(value,{color:opts.color||'#e8f1fb',textAlign:'right',fontVariantNumeric:'tabular-nums',whiteSpace:'nowrap',fontWeight:opts.bold?'700':'500',overflow:'hidden',textOverflow:'ellipsis'})
 row.append(name,value)
 if(els)els[key]=value
 return row
}
function makeSection(title){
 const h=document.createElement('div')
 h.textContent=title
 css(h,{margin:'8px 0 3px',paddingTop:'6px',borderTop:'1px solid rgba(120,160,200,.18)',color:'#7fb4e8',fontSize:'10px',fontWeight:'700',letterSpacing:'.12em',textTransform:'uppercase'})
 return h
}
function makeButton(id,label){
 const b=document.createElement('button')
 b.type='button';b.textContent=label;b.id=id;b.tabIndex=-1
 css(b,{flex:'1',cursor:'pointer',border:'1px solid rgba(130,170,210,.4)',borderRadius:'5px',padding:'4px 6px',background:'rgba(24,40,58,.85)',color:'#cfe2f5',font:'700 11px ui-monospace,SFMono-Regular,Consolas,monospace',letterSpacing:'.04em'})
 return b
}

function build(){
 if(built||typeof document==='undefined'||!document.createElement)return
 built=true
 els={}
 panel=document.createElement('div')
 panel.id='guiaDebugPanel'
 panel.setAttribute('role','region')
 panel.setAttribute('aria-label','Vehicle Physics Debug')
 panel.setAttribute('aria-hidden','true')
 css(panel,{
  position:'fixed',top:'10px',right:'10px',zIndex:'9500',width:'min(380px,calc(100vw - 20px))',
  maxHeight:'calc(100dvh - 20px)',overflowY:'auto',overscrollBehavior:'contain',
  background:'rgba(6,12,19,.88)',color:'#e8f1fb',border:'1px solid rgba(120,165,210,.38)',
  borderRadius:'9px',padding:'10px 12px 12px',boxSizing:'border-box',
  font:'12px/1.42 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
  boxShadow:'0 10px 34px rgba(0,0,0,.5)',backdropFilter:'blur(7px)',
  pointerEvents:'auto',userSelect:'none',textAlign:'left'
 })

 const head=document.createElement('div')
 css(head,{display:'flex',alignItems:'flex-start',justifyContent:'space-between',gap:'8px',marginBottom:'2px'})
 const titles=document.createElement('div')
 const title=document.createElement('div')
 title.textContent='Vehicle Physics Debug'
 css(title,{font:'800 13px/1.25 ui-monospace,SFMono-Regular,Consolas,monospace',letterSpacing:'.03em',color:'#f2f7ff'})
 const version=document.createElement('div')
 version.textContent='version — · config —'
 css(version,{marginTop:'2px',color:'#7f95ad',fontSize:'10px',letterSpacing:'.03em'})
 els.version=version
 titles.append(title,version)
 const close=document.createElement('button')
 close.type='button';close.textContent='×';close.title='關閉 (F8)';close.setAttribute('aria-label','關閉物理調試面板')
 css(close,{flex:'0 0 auto',width:'24px',height:'24px',lineHeight:'20px',textAlign:'center',cursor:'pointer',border:'1px solid rgba(130,170,210,.35)',borderRadius:'6px',background:'rgba(24,40,58,.9)',color:'#dbe8f7',font:'700 16px/1 ui-monospace,monospace',padding:'0'})
 close.onclick=ev=>{ev?.stopPropagation?.();setVisible(false)}
 head.append(titles,close)
 panel.append(head)

 // Live assist toggles + status.
 const assistRow=document.createElement('div')
 css(assistRow,{display:'flex',gap:'6px',margin:'7px 0 2px'})
 els.absBtn=makeButton('guiaDebugAbs','ABS ON')
 els.tcBtn=makeButton('guiaDebugTc','TC ON')
 els.absBtn.onclick=ev=>{ev?.stopPropagation?.();safeCall(config?.onToggleAbs);refreshAssistButtons(true);ev?.currentTarget?.blur?.()}
 els.tcBtn.onclick=ev=>{ev?.stopPropagation?.();safeCall(config?.onToggleTc);refreshAssistButtons(true);ev?.currentTarget?.blur?.()}
 assistRow.append(els.absBtn,els.tcBtn)
 panel.append(assistRow)

 panel.append(makeSection('Motion'))
 panel.append(makeRow('Speed','speed'))
 panel.append(makeRow('Throttle','throttle'))
 panel.append(makeRow('Brake','brake'))
 panel.append(makeRow('Handbrake','handbrake'))
 panel.append(makeRow('Steering','steering'))

 panel.append(makeSection('Tires'))
 panel.append(makeRow('Front Tire Slip','frontSlip'))
 panel.append(makeRow('Rear Tire Slip','rearSlip'))
 panel.append(makeRow('Front Grip','frontGrip'))
 panel.append(makeRow('Rear Grip','rearGrip'))

 panel.append(makeSection('Body'))
 panel.append(makeRow('Yaw Rate','yaw'))
 panel.append(makeRow('Lateral Velocity','lateral'))

 panel.append(makeSection('Suspension'))
 panel.append(makeRow('Suspension Compression','suspComp'))
 panel.append(makeRow('Suspension Damping','suspDamp'))

 panel.append(makeSection('Collision'))
 panel.append(makeRow('Collision Normal Impulse','colNormal'))
 panel.append(makeRow('Collision Tangential Impulse','colTang'))
 panel.append(makeRow('Wall Contact Duration','wallDuration'))
 panel.append(makeRow('Wall Severity','wallSeverity'))
 panel.append(makeRow('Wall Material','wallMaterial'))

 panel.append(makeSection('State'))
 panel.append(makeRow('Current Vehicle State','vehicleState',{bold:true}))
 panel.append(makeRow('Energy (KE + RE)','energy'))
 panel.append(makeRow('Lap Clean / Impacts / WallRide','lap'))
 panel.append(makeRow('Safety Clamp','safety'))

 if(document.body&&typeof document.body.appendChild==='function')document.body.appendChild(panel)
 else if(document.documentElement?.appendChild)document.documentElement.appendChild(panel)
 setVisible(debugParamOn())
}

function refreshAssistButtons(force){
 if(!els||!els.absBtn)return
 const assist=safeCall(config?.getAssistState)||{}
 const t=lastTelemetry||{}
 const abs=assist.absEnabled??t.absEnabled
 const tc=assist.tcEnabled??t.tcEnabled
 const absActive=!!lastTelemetry?.absActive
 const tcActive=!!lastTelemetry?.tcActive
 els.absBtn.textContent='ABS '+(abs===false?'OFF':abs===true?'ON':'—')+(absActive?' ●':'')
 els.tcBtn.textContent='TC '+(tc===false?'OFF':tc===true?'ON':'—')+(tcActive?' ●':'')
 css(els.absBtn,{color:abs===false?'#8ea2b8':absActive?'#ffd166':'#8ff0c0',borderColor:absActive?'#ffd166':'rgba(130,170,210,.4)'})
 css(els.tcBtn,{color:tc===false?'#8ea2b8':tcActive?'#ffd166':'#8ff0c0',borderColor:tcActive?'#ffd166':'rgba(130,170,210,.4)'})
 if(force&&panel&&visible)renderNow()
}

function applyVersion(t){
 if(!els||!els.version)return
 let v=t?.physicsVersion
 let h=t?.configHash
 if(v==null||h==null){
  const cfg=safeCall(config?.getConfig)
  if(v==null)v=cfg?.version
  if(h==null)h=cfg?.configHash
 }
 const text='version '+(v??'—')+' · config '+(h??'—')
 if(els.version.textContent!==text)els.version.textContent=text
}

function renderNow(){
 if(!els)return
 const t=lastTelemetry||{}
 const set=(el,text)=>{if(el&&el.textContent!==text)el.textContent=text}
 applyVersion(t)
 set(els.speed,fmt(t.speedKmh,1,' km/h')+' · '+fmt(t.speedMs,2,' m/s'))
 set(els.throttle,fmtPct(t.throttle))
 set(els.brake,fmtPct(t.brake))
 set(els.handbrake,finite(t.handbrake)?(t.handbrake>0.02?fmtPct(t.handbrake)+' ON':'0% OFF'):'—')
 set(els.steering,fmtSigned(t.steering,2)+(finite(t.steerRad)?' · '+fmtSigned(t.steerRad*180/Math.PI,1,'°'):''))

 set(els.frontSlip,fmtSigned(t.frontTireSlip,2)+' · α '+fmtSigned(t.frontSlipAngleDeg,1,'°'))
 set(els.rearSlip,fmtSigned(t.rearTireSlip,2)+' · α '+fmtSigned(t.rearSlipAngleDeg,1,'°'))
 set(els.frontGrip,fmtInt(t.frontGripAvail,' N')+' · '+fmtPct(t.frontGripUsage))
 set(els.rearGrip,fmtInt(t.rearGripAvail,' N')+' · '+fmtPct(t.rearGripUsage))

 set(els.yaw,fmtSigned(t.yawRate,2,' rad/s'))
 set(els.lateral,fmtSigned(t.lateralVelocity,2,' m/s')+' · β '+fmtSigned(t.bodySlipAngleDeg,1,'°'))

 const comp=orderedWheels(t,'suspensionCompression','compression',1000).map(v=>finite(v)?v.toFixed(1):'—')
 set(els.suspComp,'FL '+comp[0]+' · FR '+comp[1]+' · RL '+comp[2]+' · RR '+comp[3]+' mm')
 const damp=orderedWheels(t,'suspensionDamping','dampingForce',1).map(v=>finite(v)?Math.round(v).toString():'—')
 set(els.suspDamp,'FL '+damp[0]+' · FR '+damp[1]+' · RL '+damp[2]+' · RR '+damp[3]+' N')

 set(els.colNormal,fmt(t.wallNormalImpulse,1,' N·s'))
 set(els.colTang,fmt(t.wallTangentialImpulse,1,' N·s'))
 set(els.wallDuration,fmt(t.wallContactDuration,2,' s'))
 const sev=finite(t.wallSeverity)?Math.round(t.wallSeverity):0
 set(els.wallSeverity,(sev||0)+' / 4'+(t.wallContactActive?'  (contact)':''))
 set(els.wallMaterial,t.wallMaterial==null?'—':String(t.wallMaterial))

 const stateName=typeof t.currentVehicleState==='string'&&t.currentVehicleState?t.currentVehicleState:'—'
 if(els.vehicleState){
  set(els.vehicleState,stateName)
  const color=stateColors[stateName]||'#e8f1fb'
  css(els.vehicleState,{color})
 }
 const ke=finite(t.kineticEnergy)?t.kineticEnergy:0
 const re=finite(t.rotationalEnergy)?t.rotationalEnergy:0
 set(els.energy,'KE '+fmtEnergy(ke)+' + RE '+fmtEnergy(re)+' = '+fmtEnergy(finite(t.totalEnergy)?t.totalEnergy:ke+re))
 const impacts=finite(t.lapWallImpacts)?Math.round(t.lapWallImpacts):null
 const severe=finite(t.lapSevereImpacts)?Math.round(t.lapSevereImpacts):null
 const clean=t.lapClean===true?'CLEAN':t.lapClean===false?'DIRTY':'—'
 set(els.lap,clean+' · '+fmtInt(impacts)+' hit'+(impacts===1?'':'s')+(severe!=null?' · '+severe+' severe':'')+' · '+fmt(t.lapWallRideSeconds,2,' s'))
 set(els.safety,fmtInt(t.safetyClampCount))

 refreshAssistButtons(false)
}

function render(){
 if(!els)return
 if(!lastTelemetry){
  const t=safeCall(config?.getTelemetry)
  if(t&&typeof t==='object')lastTelemetry=t
 }
 renderNow()
}

function update(telemetry){
 if(!visible)return
 if(telemetry&&typeof telemetry==='object')lastTelemetry=telemetry
 if(!panel)return
 const now=nowMs()
 if(now-lastRender<45)return
 lastRender=now
 render()
}

function setVisible(value){
 visible=!!value
 if(panel){
  panel.style.display=visible?'block':'none'
  panel.setAttribute('aria-hidden',visible?'false':'true')
 }
 if(visible){lastRender=0;render()}
 return visible
}
function toggle(){return setVisible(!visible)}
function isVisible(){return visible}

function bindKeys(){
 if(keyBound)return
 keyBound=true
 try{
  const target=typeof window!=='undefined'?window:root
  if(target&&typeof target.addEventListener==='function'){
   target.addEventListener('keydown',event=>{
    if(event.code==='F8'||event.key==='F8'){
     if(typeof event.preventDefault==='function')event.preventDefault()
     toggle()
    }
   })
  }
 }catch{}
}

function init(options={}){
 config=Object.assign({getTelemetry:null,getConfig:null,onToggleAbs:null,onToggleTc:null,getAssistState:null},options||{})
 build()
 bindKeys()
 if(!panel)visible=debugParamOn()
 lastRender=0
 render()
 return api
}

const api={init,setVisible,toggle,isVisible,update}
if(typeof module==='object'&&module.exports)module.exports=api
else root.GuiaDebugPanel=api
})(typeof globalThis!=='undefined'?globalThis:this)
