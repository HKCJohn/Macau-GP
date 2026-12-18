(function(root){
'use strict'
// Guia driving feedback: audio synthesis on the shared game AudioContext,
// pooled Three.js particles, camera feedback and gamepad haptics.
//
// Coordinate conventions in guia (verified against the renderer):
//   Three.js car-local: -Z is forward, +X is right, +Y is up.
//   Physics body frame: +X (bodyX) is forward, +Y (bodyY) is right.
//   Therefore a physics body point maps to car-local coordinates as:
//       local = (bodyY, height, -bodyX)
//   and a physics wheel at (w.X forward, w.Y right) maps to:
//       local = (w.Y, wheelHeight, -w.X)
//   World positions are derived through carMesh.localToWorld() so the effect
//   always follows the real rendered car pose.

const clamp=(v,a,b)=>Math.min(b,Math.max(a,v))
const finite=(v,d=0)=>typeof v==='number'&&Number.isFinite(v)?v:d
const approach=(v,target,dt,tau)=>v+(target-v)*(-Math.expm1(-dt/Math.max(1e-4,tau)))

const MASTER_LEVEL=0.4
const ABS_HZ=17
const EMPTY={}

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------
let scene=null, THREE=null, mobileRender=false
let pools=null, scratchPos=null, scratchDir=null, scratchQuatOut={x:0,y:0,z:0}
let particlesVisible=true
let randState=0x9e3779b9
let lastSeq=null

// Audio
let audio=null, audioBuilt=false, audioEnabled=true, master=null, noiseBuffer=null, layers=null

// Camera feedback state (all values are reset by reset()).
const camState={
 time:0, raceMix:1,
 impactAmp:0, impactTime:0, seedA:0, seedB:0, seedC:0,
 scrape:0, kerb:0,
 lat:0, latVel:0, roll:0, rollVel:0, fov:0
}
const camOut={shakeX:0,shakeY:0,shakeZ:0,shakeRoll:0,latOffset:0,fovDelta:0}

// Haptics
const haptic={cooldown:0, lastImpactSeq:null, lastStrong:0, lastWeak:0}

function rand(){
 randState^=randState<<13;randState^=randState>>>17;randState^=randState<<5
 return (randState>>>0)/4294967296
}
function randSigned(){return rand()*2-1}

function clearOut(){
 camOut.shakeX=0;camOut.shakeY=0;camOut.shakeZ=0;camOut.shakeRoll=0;camOut.latOffset=0;camOut.fovDelta=0
 return camOut
}

// ---------------------------------------------------------------------------
// Audio: strictly reuse the context passed by the game. Never construct an
// AudioContext here. All continuous parameters are smoothed with
// setTargetAtTime so 30/60/120 FPS produce the same timbre.
// ---------------------------------------------------------------------------
function paramSet(param,value,time,tau=0.03){
 if(!param||typeof param.setTargetAtTime!=='function')return
 if(typeof value!=='number'||!Number.isFinite(value))return
 try{param.setTargetAtTime(value,finite(time),Math.max(0.0005,finite(tau,0.03)))}catch{}
}
function audioNow(){return audio&&typeof audio.currentTime==='number'&&Number.isFinite(audio.currentTime)?audio.currentTime:0}
function canNode(method){return audio&&typeof audio[method]==='function'}
function connect(a,b){try{if(a&&typeof a.connect==='function')a.connect(b)}catch{}return b}
function disconnect(nodes){for(const n of nodes){try{if(n&&typeof n.disconnect==='function')n.disconnect()}catch{}}}
function makeGain(value=0){
 if(!canNode('createGain'))return null
 try{
  const g=audio.createGain()
  // Anchor the param before smoothing: a fresh GainNode defaults to 1.0, which
  // would leak a full-level transient before setTargetAtTime takes over.
  if(typeof g.gain.setValueAtTime==='function')g.gain.setValueAtTime(value,audioNow())
  paramSet(g.gain,value,audioNow(),0.01)
  return g
 }catch{return null}
}
function makeFilter(type,freq,q=0.8){
 if(!canNode('createBiquadFilter'))return null
 try{
  const f=audio.createBiquadFilter()
  f.type=type
  paramSet(f.frequency,freq,audioNow(),0.02)
  if(f.Q!==undefined)paramSet(f.Q,q,audioNow(),0.02)
  return f
 }catch{return null}
}
function makeNoise(seconds=1.4){
 if(!canNode('createBuffer')||!canNode('createBufferSource'))return null
 try{
  const sr=finite(audio.sampleRate,48000)||48000
  const len=Math.max(1,Math.floor(sr*seconds))
  const buf=audio.createBuffer(1,len,sr)
  const data=buf.getChannelData(0)
  let s=0x1234567
  for(let i=0;i<data.length;i++){
   s^=s<<13;s^=s>>>17;s^=s<<5
   data[i]=((s>>>0)/2147483648-1)*0.7
  }
  return buf
 }catch{return null}
}
function startLoopNoise(){
 if(!noiseBuffer||!canNode('createBufferSource'))return null
 try{
  const src=audio.createBufferSource()
  src.buffer=noiseBuffer
  src.loop=true
  if(typeof src.start==='function')src.start(0)
  return src
 }catch{return null}
}
function startOsc(type,freq){
 if(!canNode('createOscillator'))return null
 try{
  const osc=audio.createOscillator()
  osc.type=type
  paramSet(osc.frequency,freq,audioNow(),0.01)
  if(typeof osc.start==='function')osc.start(0)
  return osc
 }catch{return null}
}
function stopNode(node,when){
 try{if(node&&typeof node.stop==='function')node.stop(finite(when))}catch{}
}

function buildAudio(){
 audioBuilt=true
 layers={}
 const now=audioNow()
 if(canNode('createGain')){
  try{master=audio.createGain();connect(master,audio.destination)}catch{master=null}
 }else master=null
 if(master){
  const mVal=audioEnabled?MASTER_LEVEL:0
  if(typeof master.gain.setValueAtTime==='function')master.gain.setValueAtTime(mVal,now)
  paramSet(master.gain,mVal,now,0.03)
 }
 noiseBuffer=makeNoise(1.4)

 // Continuous guardrail scrape: band-passed metallic noise.
 {
  const src=startLoopNoise(),filt=makeFilter('bandpass',1250,2.4),g=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master);layers.scrape={src,filt,gain:g.gain,nodes:[src,filt,g]}}
 }
 // Tire friction layers.
 {
  const src=startLoopNoise(),filt=makeFilter('bandpass',460,0.8),g=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master);layers.tireLight={src,filt,gain:g.gain,nodes:[src,filt,g]}}
 }
 {
  const src=startLoopNoise(),filt=makeFilter('bandpass',950,2.0),g=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master);layers.tireSqueal={src,filt,gain:g.gain,nodes:[src,filt,g]}}
 }
 {
  const src=startLoopNoise(),filt=makeFilter('bandpass',920,1.4),g=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master);layers.tireLock={src,filt,gain:g.gain,nodes:[src,filt,g]}}
 }
 {
  const src=startLoopNoise(),filt=makeFilter('highpass',3300,0.7),g=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master);layers.wetHiss={src,filt,gain:g.gain,nodes:[src,filt,g]}}
 }
 // Heavy-braking pad scrub: subtle low-mid carbon noise, never a tonal squeal.
 {
  const src=startLoopNoise(),filt=makeFilter('bandpass',620,1.1),g=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master);layers.brakeSqueal={src,filt,gain:g.gain,nodes:[src,filt,g]}}
 }
 // Aerodynamic wind rush: low-passed noise that only fades in near top speed.
 {
  const src=startLoopNoise(),filt=makeFilter('lowpass',380,0.6),g=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master);layers.wind={src,filt,gain:g.gain,nodes:[src,filt,g]}}
 }
 // ABS: low rumble whose gain is pulsed at ~17 Hz by an LFO on the AudioParam.
 {
  const osc=startOsc('sine',68),g=makeGain(0),lfo=startOsc('sine',ABS_HZ),depth=makeGain(0)
  if(osc&&g&&lfo&&depth){
   paramSet(lfo.frequency,ABS_HZ,now,0.05)
   connect(osc,g);connect(g,master);connect(lfo,depth);connect(depth,g.gain)
   layers.abs={osc,gain:g.gain,lfo,depth:depth.gain,nodes:[osc,g,lfo,depth]}
  }else{
   stopNode(osc,0);stopNode(lfo,0)
   disconnect([osc,g,lfo,depth])
  }
 }
 // Kerb rumble: low-passed noise + speed-modulated low tone.
 {
  const src=startLoopNoise(),filt=makeFilter('lowpass',140,0.7),g=makeGain(0)
  const osc=startOsc('triangle',34),tg=makeGain(0)
  if(src&&filt&&g){connect(src,filt);connect(filt,g);connect(g,master)}
  if(osc&&tg){connect(osc,tg);connect(tg,master)}
  layers.kerb={src,filt,gain:g?g.gain:null,osc,tone:tg?tg.gain:null,nodes:[src,filt,g,osc,tg].filter(Boolean)}
 }
}
function teardownAudio(){
 if(layers){
  for(const key of Object.keys(layers)){
   const l=layers[key]||{}
   stopNode(l.src,0);stopNode(l.osc,0);stopNode(l.lfo,0)
   if(l.nodes)disconnect(l.nodes)
  }
  layers=null
 }
 if(master){try{if(typeof master.disconnect==='function')master.disconnect()}catch{}}
 master=null;noiseBuffer=null;audioBuilt=false
}
function attachAudio(audioContext){
 if(!audioContext||typeof audioContext!=='object')return false
 if(audio===audioContext&&audioBuilt)return true
 if(audioBuilt)teardownAudio()
 audio=audioContext
 try{
  buildAudio()
  return audioBuilt
 }catch(err){
  try{teardownAudio()}catch{}
  audio=null
  return false
 }
}
function setAudioEnabled(enabled){
 audioEnabled=!!enabled
 if(audio&&master)paramSet(master.gain,audioEnabled?MASTER_LEVEL:0,audioNow(),0.03)
 return audioEnabled
}
function quiet(){
 return setAudioEnabled(false)
}

function envelope(param,amp,now,attack,hold,decay){
 if(!param)return
 paramSet(param,Math.max(0.0001,amp),now,attack)
 paramSet(param,0.0001,now+hold,decay)
}
function oneShotNoise(type,freq,q,amp,attack,hold,decay,duration,toFreq){
 if(!audio||!noiseBuffer||!canNode('createBufferSource'))return
 try{
  const src=audio.createBufferSource()
  src.buffer=noiseBuffer
  src.loop=true
  const filt=makeFilter(type,freq,q)
  const g=makeGain(0)
  const now=audioNow()
  if(!filt||!g){disconnect([src,filt,g]);return}
  if(toFreq!=null)paramSet(filt.frequency,toFreq,now+Math.max(0,hold*0.35),Math.max(0.02,decay))
  connect(src,filt);connect(filt,g);connect(g,master)
  envelope(g.gain,amp,now,attack,hold,decay)
  if(typeof src.start==='function')src.start(now)
  if(typeof src.stop==='function')src.stop(now+Math.max(duration,hold+decay*3.2))
  src.onended=()=>disconnect([src,filt,g])
 }catch{}
}
function oneShotTone(type,freq,amp,attack,hold,decay,duration,toFreq){
 if(!audio||!canNode('createOscillator'))return
 try{
  const osc=audio.createOscillator()
  osc.type=type
  const g=makeGain(0)
  const now=audioNow()
  if(!g){disconnect([osc,g]);return}
  paramSet(osc.frequency,freq,now,Math.max(0.002,attack*0.5))
  if(toFreq!=null)paramSet(osc.frequency,toFreq,now+Math.max(0,hold),Math.max(0.015,decay))
  connect(osc,g);connect(g,master)
  envelope(g.gain,amp,now,attack,hold,decay)
  if(typeof osc.start==='function')osc.start(now)
  if(typeof osc.stop==='function')osc.stop(now+Math.max(duration,hold+decay*3.2))
  osc.onended=()=>disconnect([osc,g])
 }catch{}
}
function triggerImpact(impact){
 if(!audio||!audioBuilt||!audioEnabled||!master)return
 const sev=clamp(Math.round(finite(impact&&impact.severity,1))||1,1,4)
 const speed=clamp(finite(impact&&impact.speed,0),0,35)
 const kind=impact&&impact.wallKind
 const vol=clamp(0.42+sev*0.13+speed*0.012,0.5,1)
 const durFactor=0.62+sev*0.16
 if(kind==='cement'){
  oneShotNoise('lowpass',260,0.8,vol*0.85,0.003,0.018+durFactor*0.04,0.055*durFactor,0.34*durFactor,120)
  oneShotNoise('bandpass',520,1.1,vol*0.28,0.003,0.012,0.035*durFactor,0.22*durFactor)
  oneShotTone('sine',92,vol*0.42,0.003,0.02,0.045*durFactor,0.3*durFactor,44)
 }else if(kind==='pack'){
  oneShotNoise('lowpass',150,0.7,vol*0.9,0.004,0.03+durFactor*0.05,0.075*durFactor,0.42*durFactor,85)
  oneShotTone('sine',62,vol*0.5,0.004,0.03,0.07*durFactor,0.38*durFactor,32)
 }else{
  // Armco / default: metallic resonance (short noise transient + modal ring).
  oneShotNoise('bandpass',2100,1.0,vol*0.62,0.002,0.014,0.04*durFactor,0.26*durFactor,1300)
  oneShotNoise('lowpass',380,0.7,vol*0.34,0.003,0.016,0.05*durFactor,0.22*durFactor)
  oneShotTone('triangle',523,vol*0.2,0.002,0.014,0.055*durFactor,0.34*durFactor,505)
  oneShotTone('sine',1387,vol*0.15,0.002,0.012,0.045*durFactor,0.3*durFactor,1340)
  oneShotTone('sine',2790,vol*0.1,0.002,0.01,0.03*durFactor,0.22*durFactor)
 }
}

function updateAudio(telemetry,dt,live,impact){
 if(!audio||!audioBuilt||!layers)return
 if(audio.state!=='running')return
 const now=audioNow()
 const on=audioEnabled?1:0
 const t=telemetry||EMPTY
 const speed=Math.max(0,finite(t.speedMs,0))
 const wet=clamp(finite(t.wetness,0),0,1)
 const scrape=on&&live&&t.wallContactActive
  ?clamp(Math.max(finite(t.scrapeIntensity,0),clamp(finite(t.wallSlideSpeed,0)/18,0,1)*0.55),0,1)
  :0
 if(layers.scrape){
  const slide=clamp(finite(t.wallSlideSpeed,0),0,30)
  paramSet(layers.scrape.gain,scrape*0.42,now,0.025)
  paramSet(layers.scrape.filt.frequency,900+slide*46+scrape*380,now,0.035)
  if(layers.scrape.filt.Q!==undefined)paramSet(layers.scrape.filt.Q,1.6+scrape*3.4,now,0.05)
 }
 const frontSlip=Math.abs(finite(t.frontTireSlip,0)),rearSlip=Math.abs(finite(t.rearTireSlip,0))
 const frontAng=Math.abs(finite(t.frontSlipAngleDeg,0)),rearAng=Math.abs(finite(t.rearSlipAngleDeg,0))
 const slipMag=clamp((frontSlip+rearSlip)*0.5+(frontAng+rearAng)/70,0,3)
 let locked=0,slipping=0
 if(Array.isArray(t.wheels))for(let i=0;i<t.wheels.length;i++){
  const w=t.wheels[i];if(!w)continue
  if(w.locked)locked++
  if(Math.abs(finite(w.combinedSlip,0))>1.05||Math.abs(finite(w.slipRatio,0))>0.14||Math.abs(finite(w.slipAngle,0))>0.17)slipping++
 }
 if(layers.tireLight)paramSet(layers.tireLight.gain,on*live*clamp((slipMag-0.25)*0.65,0,1)*clamp((speed-4)/10,0,1)*0.075,now,0.04)
 // Rubber howl: only past real slip thresholds and only once the car is moving,
 // so mild straight-line slip never produces a tyre sound.
 const squealTarget=clamp(clamp((slipMag-0.65)/1.0,0,1)*0.13+clamp((rearAng-8.5)/24,0,1)*0.10+clamp((frontAng-12)/26,0,1)*0.05,0,0.16)
 if(layers.tireSqueal){
  const squealAmt=clamp(squealTarget/0.16,0,1)
  paramSet(layers.tireSqueal.gain,on*live*squealTarget*clamp((speed-5)/10,0,1),now,0.045)
  paramSet(layers.tireSqueal.filt.frequency,clamp(920+squealAmt*290+clamp(speed/60,0,1)*30,920,1240),now,0.06)
  if(layers.tireSqueal.filt.Q!==undefined)paramSet(layers.tireSqueal.filt.Q,clamp(1.7+squealAmt*0.5,0.8,2.2),now,0.08)
 }
 if(layers.tireLock){
  // Locked-wheel scrub only: straight-line slip must never reach this layer.
  const lockAmt=locked>0&&speed>2.5?clamp(locked*0.45,0,0.9)*clamp(speed/12,0,1):0
  paramSet(layers.tireLock.gain,on*live*lockAmt*0.14,now,0.035)
 }
 if(layers.wetHiss){
  const hiss=on*live*wet*clamp(speed/44,0,1)*0.17
  paramSet(layers.wetHiss.gain,hiss,now,0.06)
 }
 const brake=clamp(finite(t.brake,0),0,1)
 if(layers.brakeSqueal){
  const sq=on&&live&&brake>0.72&&speed>14?1:0
  paramSet(layers.brakeSqueal.gain,sq*0.045,now,0.05)
  if(layers.brakeSqueal.filt)paramSet(layers.brakeSqueal.filt.frequency,580+brake*140,now,0.06)
 }
 if(layers.wind){
  const windNorm=clamp((speed-34)/42,0,1)
  paramSet(layers.wind.gain,on*live*windNorm*windNorm*0.15,now,0.08)
  if(layers.wind.filt)paramSet(layers.wind.filt.frequency,380+windNorm*580,now,0.1)
 }
 let absActive=!!t.absActive
 if(!absActive&&Array.isArray(t.wheels))for(let i=0;i<t.wheels.length;i++)if(t.wheels[i]&&t.wheels[i].absActive){absActive=true;break}
 if(layers.abs){
  const active=!!(on&&live&&absActive&&speed>1.5)
  paramSet(layers.abs.gain,active?0.34:0,now,0.03)
  paramSet(layers.abs.depth,active?0.3:0,now,0.035)
  paramSet(layers.abs.lfo.frequency,clamp(ABS_HZ+brake*0.9,16,18),now,0.08)
 }
 const kerb=clamp(finite(t.kerbIntensity,0),0,1)
 if(layers.kerb){
  const kAmt=on*live*kerb*clamp(speed/28,0.08,1)
  if(layers.kerb.gain)paramSet(layers.kerb.gain,kAmt*0.24,now,0.03)
  if(layers.kerb.tone)paramSet(layers.kerb.tone,kAmt*0.055,now,0.03)
  if(layers.kerb.osc)paramSet(layers.kerb.osc.frequency,22+clamp(speed,0,80)*0.52,now,0.05)
 }
 if(impact&&live)triggerImpact(impact)
}

// ---------------------------------------------------------------------------
// Particles: fully preallocated pools, custom point shader (alpha + size per
// particle). Budgets are halved on mobileRender. Nothing is allocated per frame.
// ---------------------------------------------------------------------------
const VERTEX_SHADER=[
 'attribute float size;',
 'attribute vec4 pcolor;',
 'varying vec4 vColor;',
 'void main(){',
 ' vColor=pcolor;',
 ' vec4 mv=modelViewMatrix*vec4(position,1.0);',
 ' gl_PointSize=max(1.0,size*(320.0/max(1.0,-mv.z)));',
 ' gl_Position=projectionMatrix*mv;',
 '}'
].join('\n')
const FRAGMENT_SHADER=[
 'varying vec4 vColor;',
 'void main(){',
 ' vec2 q=gl_PointCoord-0.5;',
 ' float r=dot(q,q);',
 ' if(r>0.25)discard;',
 ' float a=smoothstep(0.25,0.015,r);',
 ' gl_FragColor=vec4(vColor.rgb,vColor.a*a);',
 ' #include <tonemapping_fragment>',
 ' #include <colorspace_fragment>',
 '}'
].join('\n')

const POOL_BUDGET={
 spark:{desktop:56,mobile:28},
 smoke:{desktop:44,mobile:22},
 water:{desktop:32,mobile:16}
}
const POOL_BLEND={spark:'AdditiveBlending',smoke:'NormalBlending',water:'NormalBlending'}
const POOL_KEYS=['spark','smoke','water']

function createPool(kind,max){
 if(!THREE||!scene)return null
 try{
  const pos=new Float32Array(max*3)
  const col=new Float32Array(max*4)
  const size=new Float32Array(max)
  const geo=new THREE.BufferGeometry()
  const aPos=new THREE.BufferAttribute(pos,3)
  const aCol=new THREE.BufferAttribute(col,4)
  const aSize=new THREE.BufferAttribute(size,1)
  if(typeof geo.setAttribute==='function'){
   geo.setAttribute('position',aPos)
   geo.setAttribute('pcolor',aCol)
   geo.setAttribute('size',aSize)
  }else{
   geo.attributes={position:aPos,pcolor:aCol,size:aSize}
  }
  const blend=THREE[POOL_BLEND[kind]]??THREE.NormalBlending
  const mat=new THREE.ShaderMaterial({
   vertexShader:VERTEX_SHADER,
   fragmentShader:FRAGMENT_SHADER,
   transparent:true,
   depthWrite:false,
   depthTest:true,
   blending:blend
  })
  const points=new THREE.Points(geo,mat)
  points.frustumCulled=false
  points.renderOrder=kind==='spark'?8:6
  points.visible=particlesVisible
  if(typeof scene.add==='function')scene.add(points)
  const parts=new Array(max)
  for(let i=0;i<max;i++)parts[i]={active:false,life:0,maxLife:1,vx:0,vy:0,vz:0,size0:0.1,alpha0:0,r:1,g:1,b:1}
  return {kind,max,pos,col,size,aPos,aCol,aSize,geo,mat,points,parts,cursor:0,dirty:false}
 }catch{return null}
}

function buildPools(){
 destroyPools()
 if(!THREE||!scene)return
 const mobile=!!mobileRender
 const budget=k=>Math.max(4,Math.floor(POOL_BUDGET[k][mobile?'mobile':'desktop']))
 pools={
  spark:createPool('spark',budget('spark')),
  smoke:createPool('smoke',budget('smoke')),
  water:createPool('water',budget('water'))
 }
 if(!scratchPos&&THREE.Vector3)scratchPos=new THREE.Vector3()
 if(!scratchDir&&THREE.Vector3)scratchDir=new THREE.Vector3()
}
function destroyPools(){
 if(!pools)return
 for(const key of POOL_KEYS){
  const pool=pools[key];if(!pool)continue
  try{if(typeof scene?.remove==='function')scene.remove(pool.points)}catch{}
  try{pool.geo?.dispose?.()}catch{}
  try{pool.mat?.dispose?.()}catch{}
 }
 pools=null
}

function poolClear(pool){
 if(!pool)return
 for(let i=0;i<pool.max;i++){
  const p=pool.parts[i]
  p.active=false;p.life=0;p.vx=p.vy=p.vz=0
  pool.col[i*4]=0;pool.col[i*4+1]=0;pool.col[i*4+2]=0;pool.col[i*4+3]=0
  pool.size[i]=0
 }
 pool.dirty=true
}

// Find a free slot; otherwise reuse the oldest cursor slot so the pool never grows.
function allocPart(pool){
 if(!pool)return -1
 for(let k=0;k<pool.max;k++){
  const i=(pool.cursor+k)%pool.max
  if(!pool.parts[i].active){pool.cursor=(i+1)%pool.max;return i}
 }
 const i=pool.cursor
 pool.cursor=(i+1)%pool.max
 return i
}

// Convert physics body coordinates to world via carMesh.localToWorld().
// local = (bodyY, height, -bodyX) — see the header comment.
function bodyToWorld(carMesh,bx,by,height,out){
 const lx=by,ly=height,lz=-bx
 if(carMesh&&typeof carMesh.localToWorld==='function'){
  if(scratchPos){
   scratchPos.set(lx,ly,lz)
   carMesh.localToWorld(scratchPos)
   out.x=scratchPos.x;out.y=scratchPos.y;out.z=scratchPos.z
  }else if(typeof carMesh.localToWorld==='function'){
   const v=carMesh.localToWorld({x:lx,y:ly,z:lz})
   out.x=v.x;out.y=v.y;out.z=v.z
  }
  return out
 }
 if(carMesh&&carMesh.position){
  out.x=finite(carMesh.position.x)+lx
  out.y=finite(carMesh.position.y)+ly
  out.z=finite(carMesh.position.z)+lz
  return out
 }
 out.x=lx;out.y=ly;out.z=lz
 return out
}
// Convert a car-local direction vector to world direction without allocating.
function localDirToWorld(carMesh,lx,ly,lz){
 const q=carMesh&&carMesh.quaternion
 if(q&&typeof q==='object'&&scratchDir){
  if(typeof scratchDir.set==='function'&&typeof scratchDir.applyQuaternion==='function'){
   scratchDir.set(lx,ly,lz)
   scratchDir.applyQuaternion(q)
   scratchQuatOut.x=scratchDir.x;scratchQuatOut.y=scratchDir.y;scratchQuatOut.z=scratchDir.z
   return scratchQuatOut
  }
  const x=lx,y=ly,z=lz,qx=finite(q.x),qy=finite(q.y),qz=finite(q.z),qw=finite(q.w,1)
  const ix=qw*x+qy*z-qz*y, iy=qw*y+qz*x-qx*z, iz=qw*z+qx*y-qy*x, iw=-qx*x-qy*y-qz*z
  scratchQuatOut.x=ix*qw+iw*-qx+iy*-qz-iz*-qy
  scratchQuatOut.y=iy*qw+iw*-qy+iz*-qx-ix*-qz
  scratchQuatOut.z=iz*qw+iw*-qz+ix*-qy-iy*-qx
  return scratchQuatOut
 }
 scratchQuatOut.x=lx;scratchQuatOut.y=ly;scratchQuatOut.z=lz
 return scratchQuatOut
}

function spawnParticle(pool,wx,wy,wz,vx,vy,vz,size,life,r,g,b,alpha){
 if(!pool)return
 const i=allocPart(pool);if(i<0)return
 const p=pool.parts[i]
 p.active=true;p.life=life;p.maxLife=life
 p.vx=vx;p.vy=vy;p.vz=vz;p.size0=size;p.alpha0=alpha;p.r=r;p.g=g;p.b=b
 pool.pos[i*3]=wx;pool.pos[i*3+1]=wy;pool.pos[i*3+2]=wz
 pool.col[i*4]=r;pool.col[i*4+1]=g;pool.col[i*4+2]=b;pool.col[i*4+3]=alpha
 pool.size[i]=size
 pool.dirty=true
}

const wp={x:0,y:0,z:0}
const wp2={x:0,y:0,z:0}
let sparkAccum=0,smokeAccum=0,waterAccum=0

function activeContact(t){
 if(!t||!Array.isArray(t.contacts))return null
 let best=null,bestL=-1
 for(let i=0;i<t.contacts.length;i++){
  const c=t.contacts[i]
  if(c&&c.active&&finite(c.lambdaN,0)>bestL){best=c;bestL=finite(c.lambdaN,0)}
 }
 return best
}

function spawnImpactBurst(pool,impact,carMesh){
 if(!pool||!impact)return
 const sev=clamp(Math.round(finite(impact.severity,1))||1,1,4)
 const speed=clamp(finite(impact.speed,0),0,30)
 const bx=finite(impact.bodyX,0),by=finite(impact.bodyY,0)
 bodyToWorld(carMesh,bx,by,0.42,wp)
 const nx=-finite(impact.normalBodyY,0),nf=finite(impact.normalBodyX,0)
 const count=Math.min(pool.max,Math.round((mobileRender?4:7)+sev*(mobileRender?1.5:3)))
 const base=1.4+sev*1.15+Math.min(speed,24)*0.14
 for(let n=0;n<count;n++){
  const lx=nx*0.7+randSigned()*0.55
  const ly=0.35+rand()*0.75
  const lz=0.45+rand()*0.55+nf*0.8 // local +Z points toward the rear; +normalBodyX points inward
  const d=localDirToWorld(carMesh,lx,ly,lz)
  const mag=base*(0.55+rand()*0.8)
  spawnParticle(pool,wp.x+randSigned()*0.08,wp.y+randSigned()*0.06,wp.z+randSigned()*0.08,
   d.x*mag,d.y*mag,d.z*mag,0.06+rand()*0.07,0.22+rand()*0.34+sev*0.04,
   1,0.58+rand()*0.34,0.16+rand()*0.18,0.85+rand()*0.15)
 }
}

function spawnScrapeSparks(pool,t,carMesh,dt){
 if(!pool||!t.wallContactActive)return
 const scrape=clamp(Math.max(finite(t.scrapeIntensity,0),clamp(finite(t.wallSlideSpeed,0)/20,0,1)*0.5),0,1)
 if(scrape<=0.02)return
 sparkAccum+=dt*scrape*(mobileRender?24:62)
 if(sparkAccum<1)return
 let burst=Math.min(3,Math.floor(sparkAccum));sparkAccum-=burst
 const c=activeContact(t)
 let bx,by,nx,nf
 if(c){bx=finite(c.bodyX,0);by=finite(c.bodyY,0);nx=-finite(c.normalBodyY,0);nf=finite(c.normalBodyX,0)}
 else if(t.lastImpact&&finite(t.lastImpact.speed,0)>0){bx=finite(t.lastImpact.bodyX,0);by=finite(t.lastImpact.bodyY,0);nx=-finite(t.lastImpact.normalBodyY,0);nf=finite(t.lastImpact.normalBodyX,0)}
 else{const side=finite(t.wallSide,0)>=0?1:-1;bx=0;by=side*0.9;nx=-side;nf=0}
 bodyToWorld(carMesh,bx,by,0.34,wp)
 const speedF=clamp(finite(t.speedMs,0)/30,0.25,1.3)
 while(burst-->0){
  const lx=nx*0.45+randSigned()*0.35
  const ly=0.08+rand()*0.45
  const lz=0.55+rand()*0.7+nf*0.9
  const d=localDirToWorld(carMesh,lx,ly,lz)
  const mag=(1.6+scrape*3.2)*speedF*(0.6+rand()*0.7)
  spawnParticle(pool,wp.x+randSigned()*0.07,wp.y+randSigned()*0.05,wp.z+randSigned()*0.07,
   d.x*mag,d.y*mag,d.z*mag,0.05+rand()*0.05,0.18+rand()*0.24,1,0.55+rand()*0.3,0.12+rand()*0.16,0.75+rand()*0.2)
 }
}

function spawnTireSmoke(pool,t,carMesh,dt){
 if(!pool||!Array.isArray(t.wheels))return
 const wet=clamp(finite(t.wetness,0),0,1)
 // Heavy rain replaces smoke with water mist; keep smoke only when not soaked.
 if(wet>0.72)return
 let intensity=0
 for(let i=0;i<t.wheels.length;i++){
  const w=t.wheels[i];if(!w)continue
  const comb=Math.abs(finite(w.combinedSlip,0))
  const slip=Math.abs(finite(w.slipRatio,0))
  if(w.locked||comb>0.95||slip>0.11)intensity+=w.front?0.45:1
 }
 if(intensity<=0){smokeAccum=Math.max(0,smokeAccum-dt);return}
 smokeAccum+=dt*clamp(intensity,0,2)*(mobileRender?7.5:15)
 if(smokeAccum<1)return
 let burst=Math.min(3,Math.floor(smokeAccum));smokeAccum-=burst
 const speed=clamp(finite(t.speedMs,0),0,70)
 while(burst-->0){
  let chosen=null,fallback=null
  const n=t.wheels.length
  for(let k=0;k<n;k++){
   const w=t.wheels[(k+Math.floor(rand()*n))%n]
   if(!w)continue
   fallback=fallback||w
   const comb=Math.abs(finite(w.combinedSlip,0)),slip=Math.abs(finite(w.slipRatio,0))
   if(w.locked||comb>0.95||slip>0.11){chosen=w;break}
  }
  chosen=chosen||fallback
  if(!chosen)break
  bodyToWorld(carMesh,finite(chosen.X,0),finite(chosen.Y,0),0.08,wp)
  const lx=randSigned()*0.18,ly=0.16+rand()*0.32,lz=0.35+rand()*0.55
  const d=localDirToWorld(carMesh,lx,ly,lz)
  const mag=0.6+rand()*1.1+clamp(speed/70,0,1)*0.7
  const g=0.62+rand()*0.16
  spawnParticle(pool,wp.x+randSigned()*0.1,wp.y,wp.z+randSigned()*0.1,
   d.x*mag,d.y*mag,d.z*mag,0.5+rand()*0.5,0.7+rand()*0.7,g,g+0.02,g+0.06,0.28+rand()*0.1)
 }
}

function spawnWaterSpray(pool,t,carMesh,dt,nativeRainSpray){
 if(!pool||!Array.isArray(t.wheels))return
 const wet=clamp(finite(t.wetness,0),0,1)
 const speed=finite(t.speedMs,0)
 if(wet<=0.15||speed<7)return
 waterAccum+=dt*(mobileRender?8:17)*wet*clamp((speed-5)/32,0,1)*(nativeRainSpray?0.15:1)
 if(waterAccum<1)return
 let burst=Math.min(2,Math.floor(waterAccum));waterAccum-=burst
 while(burst-->0){
  const w=t.wheels[Math.floor(rand()*t.wheels.length)]
  if(!w)break
  if(w.front&&rand()<0.65)continue
  bodyToWorld(carMesh,finite(w.X,0)+0.35,finite(w.Y,0),0.06,wp)
  const lx=randSigned()*0.25,ly=0.22+rand()*0.35,lz=0.65+rand()*0.65
  const d=localDirToWorld(carMesh,lx,ly,lz)
  const mag=1.1+rand()*1.5+clamp(speed/60,0,1)*1.2
  spawnParticle(pool,wp.x,wp.y+rand()*0.05,wp.z,
   d.x*mag,d.y*mag,d.z*mag,0.34+rand()*0.34,0.32+rand()*0.3,
   0.78,0.86,0.94,0.24+rand()*0.1)
 }
}

function updateParticles(dt,t,args,impact,live){
 if(!pools)return
 // Spawn
 if(live){
  if(impact)spawnImpactBurst(pools.spark,impact,args.carMesh)
  spawnScrapeSparks(pools.spark,t,args.carMesh,dt)
  spawnTireSmoke(pools.smoke,t,args.carMesh,dt)
  spawnWaterSpray(pools.water,t,args.carMesh,dt,!!args.nativeRainSpray)
 }
 // Integrate + fade (no allocations).
 for(const key of POOL_KEYS){
  const pool=pools[key];if(!pool)continue
  const drag=key==='spark'?1.4:key==='smoke'?1.1:2.2
  const gravity=key==='spark'?-7.5:key==='smoke'?0.55:0.85
  const damp=Math.exp(-drag*dt)
  let anyActive=false
  for(let i=0;i<pool.max;i++){
   const p=pool.parts[i]
   if(!p.active)continue
   anyActive=true
   if(live){
    p.life-=dt
    if(p.life<=0){
     p.active=false
     pool.col[i*4+3]=0;pool.size[i]=0
     continue
    }
    p.vy+=gravity*dt
    p.vx*=damp;p.vy*=damp;p.vz*=damp
    pool.pos[i*3]+=p.vx*dt;pool.pos[i*3+1]+=p.vy*dt;pool.pos[i*3+2]+=p.vz*dt
    const k=p.life/p.maxLife
    pool.col[i*4]=p.r*(key==='spark'?0.35+0.65*k:1)
    pool.col[i*4+1]=p.g*(key==='spark'?0.35+0.65*k:1)
    pool.col[i*4+2]=p.b*(key==='spark'?0.35+0.65*k:1)
    pool.col[i*4+3]=p.alpha0*(key==='spark'?k:Math.min(1,k*1.8))
    pool.size[i]=p.size0*(key==='smoke'?1.4-k*0.4:key==='water'?1+ (1-k)*0.6:1)
   }
  }
  if(anyActive||pool.dirty){
   if(pool.aPos)pool.aPos.needsUpdate=true
   if(pool.aCol)pool.aCol.needsUpdate=true
   if(pool.aSize)pool.aSize.needsUpdate=true
   pool.dirty=false
  }
 }
}
function resetParticles(){
 sparkAccum=smokeAccum=waterAccum=0
 if(!pools)return
 for(const key of POOL_KEYS)poolClear(pools[key])
}

function setParticlesVisible(visible){
 particlesVisible=!!visible
 if(pools)for(const key of POOL_KEYS){
  const pool=pools[key]
  if(pool&&pool.points)pool.points.visible=particlesVisible
 }
 return particlesVisible
}

// ---------------------------------------------------------------------------
// Camera feedback: bump/impact shake, scrape micro-vibration, kerb buzz,
// lateral inertia & roll sway, and a smooth speed/acceleration FOV supplement.
// ---------------------------------------------------------------------------
function triggerCameraImpact(sev,speed,view){
 const ampScale=(view===1||view===3)?0.50:1 // cockpit view damped to avoid motion sickness
 camState.impactAmp=Math.max(camState.impactAmp,clamp(0.3+sev*0.17+clamp(speed,0,25)/25*0.2,0,1.05)*ampScale)
 camState.impactTime=0
 camState.seedA=rand()*6.283;camState.seedB=rand()*6.283;camState.seedC=rand()*6.283
}
function updateCamera(dt,t,args,impact,live){
 camState.time+=dt
 const view=args.view
 const driver=view===1||view===3
 let viewScale=driver?0.62:1
 if(args.trackShot)viewScale*=0.7
 const raceTarget=args.inRace===false?0:1
 camState.raceMix=approach(camState.raceMix,raceTarget,dt,0.22)
 const rm=camState.raceMix
 if(impact)triggerCameraImpact(clamp(Math.round(finite(impact.severity,1))||1,1,4),finite(impact.speed,0),view)

 const speed=finite(t.speedMs,finite(args.v,0))
 const ay=finite(t.ay,0)
 const ax=finite(t.ax,0)
 const slip=clamp(finite(t.bodySlipAngleDeg,0),-90,90)
 const wall=live&&t.wallContactActive?1:0
 const scrape=wall?clamp(Math.max(finite(t.scrapeIntensity,0),clamp(finite(t.wallSlideSpeed,0)/20,0,1)*0.5),0,1):0
 camState.scrape=approach(camState.scrape,scrape,dt,0.04)
 const kerb=live?clamp(finite(t.kerbIntensity,0),0,1)*clamp(speed/25,0.15,1):0
 camState.kerb=approach(camState.kerb,kerb,dt,0.035)

 // Impact: short damped multi-frequency shake.
 camState.impactAmp*=Math.exp(-dt*6.4)
 camState.impactTime+=dt
 let shakeX=0,shakeY=0,shakeZ=0,shakeRoll=0
 const imp=camState.impactAmp*rm*viewScale
 if(imp>0.0005){
  const it=camState.impactTime
  shakeX+=imp*0.105*Math.sin(it*71+camState.seedA)
  shakeY+=imp*0.08*Math.sin(it*93+camState.seedB)
  shakeZ+=imp*0.06*Math.cos(it*59+camState.seedC)
  shakeRoll+=imp*0.013*Math.sin(it*67+camState.seedA+1.3)
 }
 // Sustained scrape: fine high-frequency chatter.
 const scr=camState.scrape*rm*viewScale
 if(scr>0.001){
  const tm=camState.time
  shakeX+=scr*(0.004+0.018*scr)*Math.sin(tm*61.3)
  shakeY+=scr*(0.003+0.013*scr)*Math.cos(tm*77.1)
  shakeRoll+=scr*(0.0012+0.0045*scr)*Math.sin(tm*53.7)
 }
 // Kerb: short buzzy vertical vibration.
 const krb=camState.kerb*rm*viewScale
 if(krb>0.001){
  const tm=camState.time
  shakeY+=krb*(0.0035+0.011*Math.min(1,speed/50))*Math.sin(tm*132)
  shakeX+=krb*0.004*Math.sin(tm*118)
  shakeRoll+=krb*0.0025*Math.cos(tm*104)
 }
 // High-speed road/aero micro-shudder: barely perceptible, and only once the
 // car is really flying. Zero while paused or below the threshold.
 if(live&&speed>38){
  const tm=camState.time
  const hs=clamp((speed-38)/38,0,1)
  const vib=hs*hs*rm*viewScale
  shakeX+=vib*0.0045*Math.sin(tm*47.3)
  shakeY+=vib*0.005*Math.cos(tm*63.1)
  shakeRoll+=vib*0.0009*Math.sin(tm*39.7)
 }
 // Lateral inertia offset (metres) and subtle body-slip roll.
 const latTarget=clamp(-ay*0.0012-clamp(slip/90,-1,1)*0.010,-0.032,0.032)*rm*viewScale
 const latOmega=9,latZeta=0.8
 camState.latVel+=(latOmega*latOmega*(latTarget-camState.lat)-2*latZeta*latOmega*camState.latVel)*dt
 camState.lat+=camState.latVel*dt
 camState.lat=clamp(camState.lat,-0.045,0.045)
 const rollTarget=clamp(ay*0.0007+clamp(slip/65,-1,1)*0.006,-0.015,0.015)*rm*viewScale
 const rollOmega=10.5,rollZeta=0.85
 camState.rollVel+=(rollOmega*rollOmega*(rollTarget-camState.roll)-2*rollZeta*rollOmega*camState.rollVel)*dt
 camState.roll+=camState.rollVel*dt
 camState.roll=clamp(camState.roll,-0.025,0.025)
 // Dynamic FOV supplement (degrees), smoothed so it never snaps. The speed
 // term is progressive (linear + quadratic) so the widening builds with pace.
 const speedNorm=clamp((speed-12)/60,0,1)
 const speedFov=(0.35*speedNorm+0.65*speedNorm*speedNorm)*14.5
 const accelFov=clamp(ax*0.24,-3.2,3.0)
 const fovTarget=rm*viewScale*(speedFov+accelFov)
 camState.fov=approach(camState.fov,fovTarget,dt,0.16)
 camState.fov=clamp(camState.fov,-4.5,17.5)

 camOut.shakeX=finite(shakeX);camOut.shakeY=finite(shakeY);camOut.shakeZ=finite(shakeZ)
 camOut.shakeRoll=finite(camState.roll+shakeRoll);camOut.latOffset=finite(camState.lat)
 camOut.fovDelta=finite(camState.fov)
 return camOut
}

// ---------------------------------------------------------------------------
// Gamepad haptics (standard dual-rumble vibrationActuator), throttled.
// ---------------------------------------------------------------------------
function playRumble(strong,weak,duration){
 if(!root.navigator||typeof root.navigator.getGamepads!=='function')return false
 let pads
 try{pads=root.navigator.getGamepads()}catch{return false}
 if(!pads)return false
 for(let i=0;i<pads.length;i++){
  const pad=pads[i]
  const actuator=pad&&pad.vibrationActuator
  if(!actuator||typeof actuator.playEffect!=='function')continue
  try{
   const result=actuator.playEffect('dual-rumble',{
    startDelay:0,
    duration:Math.max(20,Math.round(duration)),
    strongMagnitude:clamp(strong,0,1),
    weakMagnitude:clamp(weak,0,1)
   })
   if(result&&typeof result.catch==='function')result.catch(()=>{})
   haptic.lastStrong=clamp(strong,0,1);haptic.lastWeak=clamp(weak,0,1)
   return true
  }catch{continue}
 }
 return false
}
function updateHaptics(dt,t,live,impact){
 haptic.cooldown=Math.max(0,haptic.cooldown-dt)
 if(!live)return
 const speed=finite(t.speedMs,0)
 // Edge-triggered impacts always take priority over continuous rumble so a
 // scrape/kerb pulse can never swallow a real collision on low-FPS frames.
 if(impact){
  const sev=clamp(Math.round(finite(impact.severity,1))||1,1,4)
  if(playRumble(0.35+sev*0.15,0.3+sev*0.1,110+sev*55))haptic.cooldown=Math.max(haptic.cooldown,0.055)
  return
 }
 if(haptic.cooldown>0)return
 const kerb=clamp(finite(t.kerbIntensity,0),0,1)
 const scrape=live&&t.wallContactActive?clamp(Math.max(finite(t.scrapeIntensity,0),clamp(finite(t.wallSlideSpeed,0)/20,0,1)*0.5),0,1):0
 const slip=clamp((Math.abs(finite(t.frontTireSlip,0))+Math.abs(finite(t.rearTireSlip,0)))*0.5+Math.abs(finite(t.frontSlipAngleDeg,0))/50,0,1)
 if(kerb>0.16&&speed>3){
  if(playRumble(0.04+0.06*kerb,0.14+0.3*kerb,45))haptic.cooldown=0.045
 }else if(scrape>0.08){
  if(playRumble(0.12+0.32*scrape,0.04+0.08*scrape,70))haptic.cooldown=0.07
 }else if(t.absActive&&speed>2){
  if(playRumble(0.18,0.1,40))haptic.cooldown=0.055
 }else if(slip>0.35&&speed>4){
  if(playRumble(0.03,0.1+0.16*slip,55))haptic.cooldown=0.085
 }
}

// ---------------------------------------------------------------------------
// Public lifecycle + per-frame update
// ---------------------------------------------------------------------------
function reset(){
 lastSeq=null
 // Camera
 camState.time=0;camState.raceMix=1;camState.impactAmp=0;camState.impactTime=0
 camState.scrape=0;camState.kerb=0;camState.lat=0;camState.latVel=0;camState.roll=0;camState.rollVel=0;camState.fov=0
 clearOut()
 // Haptics
 haptic.cooldown=0;haptic.lastImpactSeq=null;haptic.lastStrong=0;haptic.lastWeak=0
 // Particles
 resetParticles()
 // Audio: fade the continuous layers out; one-shots decay naturally.
 if(audio&&audioBuilt&&layers){
  const now=audioNow()
  for(const key of ['scrape','tireLight','tireSqueal','tireLock','wetHiss','brakeSqueal','wind']){
   const l=layers[key];if(l&&l.gain)paramSet(l.gain,0,now,0.03)
  }
  if(layers.abs){paramSet(layers.abs.gain,0,now,0.03);paramSet(layers.abs.depth,0,now,0.03)}
  if(layers.kerb){if(layers.kerb.gain)paramSet(layers.kerb.gain,0,now,0.03);if(layers.kerb.tone)paramSet(layers.kerb.tone,0,now,0.03)}
  if(master)paramSet(master.gain,audioEnabled?MASTER_LEVEL:0,now,0.03)
 }
 return api
}
function init(options={}){
 const opts=options||{}
 // Detach old pools from the previous scene before switching scene references.
 if(pools)destroyPools()
 scene=opts.scene||null
 THREE=opts.THREE||null
 mobileRender=!!opts.mobileRender
 scratchPos=null;scratchDir=null;scratchQuatOut={x:0,y:0,z:0}
 buildPools()
 // Keep audio state (the game calls attachAudio separately in enableMotor).
 return api
}
function update(args){
 const out=clearOut()
 const a=args&&typeof args==='object'?args:{}
 const t=a.telemetry&&typeof a.telemetry==='object'?a.telemetry:EMPTY
 const dt=clamp(finite(a.dt,1/60),0,0.1)
 const live=a.inRace!==false
 // impactSeq edge trigger: initialise on first sample, fire once per new seq.
 const seq=finite(t.impactSeq,0)
 let impact=null
 if(lastSeq===null)lastSeq=seq
 else if(seq>lastSeq){lastSeq=seq;impact=t.lastImpact&&typeof t.lastImpact==='object'?t.lastImpact:{severity:1,speed:0,wallKind:'armco'}}
 updateAudio(t,dt,live,impact)
 updateParticles(dt,t,a,impact,live)
 updateCamera(dt,t,a,impact,live)
 updateHaptics(dt,t,live,impact)
 return out
}

const api={init,attachAudio,setAudioEnabled,quiet,reset,update,setParticlesVisible}
if(typeof module==='object'&&module.exports)module.exports=api
else root.GuiaFeedback=api
})(typeof globalThis!=='undefined'?globalThis:this)
