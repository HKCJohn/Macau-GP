(function(){
'use strict'
const node=typeof module==='object'&&module.exports
const defaults=node?require('./physics-config.js'):window.GuiaPhysicsConfig
const {sin,cos}=Math,clamp=(x,a,b)=>Math.max(a,Math.min(x,b))
function createCarParams(carSpec,row,config=defaults){
 const {trackWidth,R,G}=config,b=config.brake,s=config.suspension,tune=config.cars[carSpec.id]
 const M=carSpec.weight,axle=row[2],FD=carSpec.bias,REAR=axle*FD,FRONT=axle-REAR
 const CG=(tune?.frontEngine||carSpec.layout==='前置')?config.chassis.frontCG:config.chassis.otherCG
 const IZ=M*(axle*axle*.175+.38)
 const gears=config.engine.gearSpeeds.map(u=>carSpec.redline*.953*R/(u*9.549))
 const [length,width,,noseLength]=row,tailLength=length-noseLength
 const footprint=[[noseLength,-.89],[noseLength,.89],[-tailLength,-.91],[-tailLength,.91],[axle/2,-width/2],[axle/2,width/2],[-axle/2,-width/2],[-axle/2,width/2]]
 const brakeBias=clamp(FD+b.biasOffset,b.minBias,b.maxBias)
 const brakeTorque=M*b.torquePerKg*(tune?.brakeScale??1)
 const omega=2*Math.PI*s.heaveHz,K=M*omega**2
 const pitchI=K*FRONT*REAR/(2*Math.PI*s.pitchHz)**2
 const rollI=(K/4+s.arbF+s.arbR)*trackWidth**2/(2*Math.PI*s.rollHz)**2
 return {M,IZ,CG,axle,FD,REAR,FRONT,gears,footprint,carSpec,config,trackWidth,R,G,brakeBias,brakeTorque,omega,K,pitchI,rollI}
}
// Select a direction only once the driven axle has slowed down. A brake
// pedal is always a brake, even when held at standstill on a slope.
function selectDrive(p,h,forward,brake,back){
 const command=back?-1:forward>.04?1:0
 const change=command && (command<0)!==p.reverse
 let gas=p.reverse?(back?1:0):forward
 if(change){
  if(Math.abs(p.u)>.27||Math.abs(p.w)>.95||brake>.05){
   gas=0; brake=Math.max(brake,back?1:forward)
  }else{
   p.reverse=command<0;p.gear=0
   p.gas=p.shift=p.cut=0
   gas=back?1:forward
  }
 }
 p.backView=approach(p.backView,p.reverse?1:0,h,.19)
 return [gas,brake]
}
function shiftPower(p,h){
 const {M,R,gears,carSpec,config:{engine}}=p.car
 if(p.reverse){
  const shaft=Math.max(0,-(p.wheels[1].omega+p.wheels[3].omega)*.5)
  p.rpm=approach(p.rpm,clamp(shaft*202,1750+1300*p.gas,5600),h,.065)
  const speed=-p.u
  const pull=4.8*p.gas*clamp((7.25-speed)/1.62,0,1)
  const drag=(1-p.gas)*1.65*Math.tanh(speed*1.8)+clamp((speed-7.25)*3,0,4)
  return M*R*(drag-pull)
 }
 const omega=Math.max(0,(p.wheels[1].omega+p.wheels[3].omega)*.5),red=carSpec.redline
 p.shift=Math.max(0,p.shift-h);p.cut=Math.max(0,p.cut-h)
 const clutch=p.handbrake>.5?1:0
 if(!p.shift&&!clutch){
  let sync=Math.max(p.u,0)/R*gears[p.gear]*9.549/red
  if(p.gear<5&&sync>engine.upshift&&p.gas>.24){p.gear++;p.shift=.205;p.cut=.065}
  else if(p.gear>0&&sync<engine.downshift){p.gear--;p.shift=.17;p.cut=.038}
 }
 const ratio=gears[p.gear],shaft=omega*ratio*9.549
 const target=clutch?Math.max(2200,red*(.32+.62*p.gas)):Math.max(1900+1800*p.gas,shaft)
 p.rpm=approach(p.rpm,Math.min(target,red*1.04),h,clutch&&target<p.rpm?.18:.047)
 if(clutch)return 0
 const rev=p.rpm/red,limit=clamp((1.025-shaft/red)*17,0,1)
 const curve=clamp(1.0-1.48*(rev-.64)**2,.49,1)
 const hi=clamp((p.u*3.6-205)/5,0,1)
 const power=carSpec.kw*1000*(1+carSpec.adjust*.01*hi)
 const torque=Math.min(power/(.10472*p.rpm),power/(.10472*red*.745)*curve)
 const drive=p.cut?0:torque*p.gas*limit
 const coast=(1-p.gas)*clamp((p.u-2)/9,0,1)*(32+56*rev)
 return (drive-coast)*ratio*engine.efficiency
}

const approach=(a,b,h,tau)=>a+(b-a)*(-Math.expm1(-h/tau))

const four=()=>[0,0,0,0]
function createState(car,speed=0){
 const {M,FRONT,REAR,trackWidth,R,G,FD,gears,carSpec}=car
 const wheels=[-1,1].flatMap(side=>[true,false].map(front=>({
  front,X:front?FRONT:-REAR,Y:side*trackWidth/2,spin:0,omega:speed/R,steer:0,
  load:M*G*(front?FD:1-FD)*.5,slip:0,angle:0,usage:0,fx:0,fy:0,
  inertia:front?car.config.chassis.frontInertia:car.config.chassis.rearInertia
 })))
 let gear=0
 while(gear<5&&speed*gears[gear]/R*9.549>carSpec.redline*.95)gear++
 const p={car,wheels,reverse:false,shiftHold:0,backView:0,u:speed,w:0,r:0,ax:0,ay:0,rack:0,steer:0,gas:0,brake:0,gear,rpm:Math.max(1900,speed*gears[gear]/R*9.549),
  shift:0,cut:0,impactCut:0,impactCooldown:0,wallBind:0,tc:0,abs:0,rollRate:0,down:0,
  energy:100,boost:false,dx:0,dy:0,yawStep:0,fx:0,fy:0}

 for(const w of wheels)Object.assign(w,{suspZ:0,suspVz:0,zRoad:0,dampingForce:0,pressure:1,tcScale:1,kerbHeight:0,onKerb:false,locked:false,absActive:false,tcActive:false,combinedSlip:0,capacity:0})
 const contacts=Array.from({length:8},(_,vertexIndex)=>({active:false,vertexIndex,bodyX:0,bodyY:0,normalBodyX:0,normalBodyY:0,depth:0,vnPre:0,vt:0,lambdaN:0,lambdaT:0,scrub:0,mu:0,wallKind:null,isNew:false}))
 const lastImpact={seq:0,severity:0,speed:0,normalImpulse:0,tangentialImpulse:0,bodyX:0,bodyY:0,normalBodyX:0,normalBodyY:0,wallKind:null,slide:0}
 const telemetry={wheels:Array.from({length:4},()=>({})),brakePressure:four(),suspensionCompression:four(),suspensionDamping:four()}
 return Object.assign(p,{telemetry,contacts,lastImpact,stepCount:0,dt:car.config.STEP,handbrake:0,handPressure:0,handGrace:0,driveTorque:0,lsdTorque:0,absEnabled:true,tcEnabled:true,
  pitch:0,heave:0,rollAngle:0,pitchRate:0,heaveRate:0,suspZ:four(),suspVz:four(),zRoad:four(),
  wallContactActive:false,wallSide:0,wallMaterial:null,wallNormalImpulse:0,wallTangentialImpulse:0,wallImpactSpeed:0,wallSlideSpeed:0,wallContactDuration:0,wallSeverity:0,contactCount:0,impactSeq:0,scrapeIntensity:0,safetyClampCount:0,
  kerbIntensity:0,wetness:0,rain:0,d:0,x:0,lane:0,half:0,lapWallImpacts:0,lapSevereImpacts:0,lapWallRideSeconds:0,lapClean:true,currentVehicleState:'GRIP',stateTime:0,candidate:'GRIP',hold:0,previousImpactSpeed:0})
}
function resetState(p,car=p.car,speed=0){return Object.assign(p,createState(car,speed))}

// Positive heave is up, positive pitch raises the nose, positive roll raises the right side.
// Static springs support gravity. Aero and road curvature excite the sprung mass once.
function suspension(p,t,d,side,a,b,h,gravity,vertical,c){
 const {M,FD,CG,K,omega,pitchI,rollI,trackWidth,axle}=p.car,s=c.suspension
 let lift=-p.down-M*vertical,pitch=CG*p.fx+.021*axle*p.down,roll=CG*p.fy
 p.kerbIntensity=0
 for(let i=0;i<4;i++){
  const w=p.wheels[i],z=d+(a*w.X-b*w.Y)/t.lengths[t.idx(d)],offset=side+b*w.X+a*w.Y
  w.kerbHeight=t.sampleKerb(z,offset)
  w.onKerb=w.kerbHeight>0
  w.surface=w.onKerb?c.tire.kerb:t.half(z)-Math.abs(offset)<c.tire.edge?c.tire.marbles:1
  p.kerbIntensity=Math.max(p.kerbIntensity,w.kerbHeight/.04)
  const road=approach(w.zRoad,w.kerbHeight,h,s.roadTau)
  w.suspVz=p.suspVz[i]=(road-w.zRoad)/h-p.heaveRate-w.X*p.pitchRate-w.Y*p.rollRate
  p.zRoad[i]=w.zRoad=road
  p.suspZ[i]=w.suspZ=road-p.heave-w.X*p.pitch-w.Y*p.rollAngle
 }
 for(let i=0;i<4;i++){
  const w=p.wheels[i],share=(w.front?FD:1-FD)*.5,k=K*share
  const damping=2*k/omega*(w.suspVz>0?s.bump:s.rebound)
  w.dampingForce=clamp(damping*w.suspVz,-s.maxDamping,s.maxDamping)
  const arb=(w.front?s.arbF:s.arbR)*(w.suspZ-p.suspZ[i^2])
  const stop=s.stopRate*Math.max(0,w.suspZ-s.bumpStop)**2
  const base=gravity*share
  w.load=Math.max(0,clamp(base+k*w.suspZ+w.dampingForce+arb+stop,w.load-s.loadStep,w.load+s.loadStep))
  const force=w.load-base
  lift+=force;pitch+=force*w.X;roll+=force*w.Y
 }
 p.heaveRate+=h*lift/M;p.pitchRate+=h*pitch/pitchI;p.rollRate+=h*roll/rollI
 p.heave+=h*p.heaveRate;p.pitch+=h*p.pitchRate;p.rollAngle+=h*p.rollRate
}
function contact(w,p,h,drive,grip,c){
 const {R,brakeTorque,brakeBias}=p.car,{brake:B,tire:T,tc}=c
 // Resolve the velocity of this patch into its steered frame.
 const co=cos(w.steer),si=sin(w.steer)
 const u=p.u-p.r*w.Y, v=p.w+p.r*w.X
 const vx=u*co+v*si,vy=v*co-u*si
 const reg=Math.hypot(vx,2.2)
 const load=w.load

 const mu=(1-grip*T.wetLoss)*w.surface*(w.front?T.front:T.rear)*Math.pow(2400/Math.max(500,load),T.loadExponent)
 const max=w.capacity=mu*load,plateau=T.dryPlateau+(T.wetPlateau-T.dryPlateau)*grip
 const lat=-vy/(reg*(w.front?T.frontAngle:T.rearAngle))
 w.angle=Math.atan2(-vy,reg)
 const slip0=(w.omega*R-vx)/reg,hand=w.front?0:p.handPressure
 const request=p.brake*brakeTorque*(w.front?brakeBias:1-brakeBias)*.5
 const abs=p.absEnabled&&!hand&&request>0&&Math.abs(vx)>1.7
 const release=abs&&-slip0*Math.sign(vx)>B.releaseSlip-.025*Math.min(1,Math.abs(lat))
 if(!abs)w.pressure=1
 else if(release)w.pressure=Math.max(0,w.pressure-h*B.absHz*2.6)
 else w.pressure=Math.min(1,w.pressure+h*B.absHz*(.48+.35*sin(p.stepCount*h*2*Math.PI*B.absHz)))
 w.absActive=w.pressure<.999
 if(w.absActive)p.abs=.09
 const brake=request*w.pressure+hand*B.handTorque
 const driftSlide=p.handGrace>0
 const regulating=p.tcEnabled&&!hand&&!w.front&&drive*(p.reverse?-1:1)>0
 const tcTarget=driftSlide?tc.target+tc.driftBonus:Math.max(tc.minTarget,tc.target-tc.latDrop*Math.min(1.5,Math.abs(lat)))
 const target=clamp(1-6*(slip0*Math.sign(drive)-tcTarget),0,1)
 w.tcScale=regulating?approach(w.tcScale,target,h,target<w.tcScale?tc.response:tc.recovery):1
 w.tcActive=w.tcScale<.99
 if(w.tcActive)p.tc=.09
 drive*=w.tcScale
 if(!w.front)p.driveTorque+=drive
 // Resolve wheel inertia faster than the chassis near standstill (high slip stiffness).
 const n=clamp(Math.ceil(h*1.92*max*R*R/(T.longSlip*reg*w.inertia)),1,30)
 const dt=h/n,invI=dt/w.inertia
 let fx=0,fy=0,slip=0
 for(let j=0;j<n;j++){
  slip=(w.omega*R-vx)/reg
  let long=slip/T.longSlip
  const hCap=(B.handLongCap||6.4)/(1+(B.handLatHold||1.45)*Math.abs(lat))
  const longEff=hand>0?long*(1-hand)+clamp(long,-hCap,hCap)*hand:long
  const q2=longEff*longEff+lat*lat
  const scale=max*(plateau+(1.08-plateau)/(1+.14*q2*q2))*Math.tanh(1.72*Math.sqrt(q2))/Math.sqrt(q2+1e-15)
  const force=longEff*scale
  fx+=force*(1-hand*(1-(B.handDrag??.60)));fy+=lat*scale*T.lateralScale
  let next=w.omega+(drive-R*force)*invI
  w.omega=Math.sign(next)*Math.max(0,Math.abs(next)-brake*invI)
  w.spin=(w.spin+w.omega*dt)%(2*Math.PI)
 }
 fx/=n;fy/=n
 w.usage=Math.hypot(fx,fy)/Math.max(1,max)
 w.slip=slip
 w.fx=co*fx-si*fy;w.fy=si*fx+co*fy

 w.locked=Math.abs(vx)>2&&slip*Math.sign(vx)<-.8
 w.combinedSlip=Math.hypot(slip/T.longSlip,lat)
}
function integrate(p,h,input,gas,brake,grade,camber,vertical,t,d,side,a,b,c){
 const {M,G,axle,IZ,carSpec}=p.car,S=c.steering
 const speed=Math.hypot(p.u,p.w)
 p.abs=p.absEnabled?Math.max(0,p.abs-h):0;p.tc=p.tcEnabled&&!p.handbrake?Math.max(0,p.tc-h):0
 const beta=p.u>2?Math.atan2(p.w-p.car.REAR*p.r,Math.max(Math.abs(p.u),2)):0
 const counter=p.rack*beta>0
 const inputTau=S.inputTau*(1+S.highSpeedTau*clamp((speed-18)/45,0,1))
 p.rack=approach(p.rack,input,h,p.rack*input<0?S.reverseTau:input?inputTau:S.returnTau)
 if(!input&&Math.abs(p.rack)<.001)p.rack=0
 const baseLock=Math.min(S.max,S.base+S.range/(1+(speed/S.knee)**2))
 const lock=counter?Math.min(S.max,baseLock+Math.abs(beta)*S.counterGain):baseLock
 const satGain=S.casterGain+(S.driftCasterGain||0)*clamp((Math.abs(beta)-(S.driftCasterStart||.35))/.22,0,1)
 const sat=satGain>0&&p.u>3&&input*beta>=0?clamp(beta*satGain*clamp((Math.abs(beta)-.05)/.10,0,1)*(1-Math.abs(p.rack)*.85),-.72,.72):0
 p.steer=clamp(lock*p.rack+sat,-S.max,S.max)
 p.gas=approach(p.gas,gas,h,gas>p.gas?c.engine.openTau:c.engine.closeTau)
 p.brake=approach(p.brake,brake,h,brake?c.brake.applyTime:c.brake.releaseTime)
 if(p.brake<.0001&&!brake)p.brake=0
 if(p.gas<.0001&&!gas)p.gas=0
 p.boost=false
 p.energy=clamp(p.energy+h*(p.boost?-17*p.gas:Math.min(8,p.brake*speed*.19)),0,100)
 let drive=shiftPower(p,h)
 if((p.reverse?-drive:drive)>0)drive*=p.impactCut?0:1-p.wallBind
 p.impactCut=Math.max(0,p.impactCut-h)

 const L=c.lsd,delta=p.wheels[3].omega-p.wheels[1].omega
 const limit=L.preload+(drive*(p.reverse?-1:1)>0?L.powerLock:L.coastLock)
 const lsd=p.lsdTorque=clamp(delta*L.viscosity,-limit,limit)
 p.driveTorque=0
 const down=p.down=carSpec.aero*p.u*p.u
 const gravity=M*G/Math.sqrt(1+grade*grade+camber*camber),weight=gravity
 suspension(p,t,d,side,a,b,h,gravity,vertical,c)
 const k=Math.tan(p.steer)/axle
 let fx=0,fy=0,moment=0
 for(let i=0;i<4;i++){
  const w=p.wheels[i]
  w.steer=w.front?Math.atan2(axle*k,1-w.Y*k):0
  contact(w,p,h,w.front?0:drive*.5+(w.Y<0?lsd:-lsd),p.wetness,c)
  fx+=w.fx;fy+=w.fy;moment+=w.X*w.fy-w.Y*w.fx
 }
 p.fx=fx;p.fy=fy
 p.ax=(fx-carSpec.drag*p.u*Math.abs(p.u)-c.chassis.rolling*(weight+down)*Math.tanh(p.u*.72)-gravity*grade)/M
 p.ay=(fy-c.chassis.sideDrag*p.w*Math.abs(p.w)-gravity*camber)/M
 // Linear momentum is advanced in the old body frame, then expressed in the new frame.
 const dr=moment/IZ*h
 p.yawStep=(p.r+dr*.5)*h
 p.r+=dr
 p.dx=(p.u+p.ax*h*.5)*h;p.dy=(p.w+p.ay*h*.5)*h
 let u=p.u+p.ax*h,w=p.w+p.ay*h
 p.u=u*cos(p.yawStep)+w*sin(p.yawStep)
 p.w=w*cos(p.yawStep)-u*sin(p.yawStep)
 if(speed<.27&&p.gas<.01&&(p.brake>.06||p.handbrake||Math.abs(grade)<.012)&&Math.abs(p.r)<.15){
  p.u=p.w=p.r=p.dx=p.dy=p.yawStep=p.ax=p.ay=p.fx=p.fy=0

  p.pitch=p.heave=p.rollAngle=p.pitchRate=p.heaveRate=p.rollRate=p.down=0
  for(let i=0;i<4;i++){
   const w=p.wheels[i]
   w.omega=w.slip=w.angle=w.usage=w.fx=w.fy=w.combinedSlip=w.dampingForce=0
   w.load=gravity*(w.front?p.car.FD:1-p.car.FD)*.5
   w.zRoad=w.suspZ=p.zRoad[i]=p.suspZ[i]=w.kerbHeight
   w.suspVz=p.suspVz[i]=0
  }
 }
}

function energy(p,{M,IZ}){return .5*M*(p.u*p.u+p.w*p.w)+.5*IZ*p.r*p.r}
function offsetOf(q,t){return q.off??q.side??q.offset??(q.x||0)*t.lane(q.d)}
function solveWallContact(p,car,t,q,h=car.config.STEP,c=car.config){
 const {M,IZ,footprint,R}=car,B=c.wall,d=q.d,side=offsetOf(q,t)
 const rel=(q.heading??t.angle(d))-t.angle(d),a=cos(rel),b=sin(rel)
 const i0=t.idx(d),k=(t.roadK[i0]+(t.roadK[t.idx(d+1)]-t.roadK[i0])*(d-Math.floor(d)))/t.lengths[i0]
 const before=energy(p,car),was=p.wallContactActive
 let peak=null,count=0
 for(let i=0;i<8;i++){
  const v=p.contacts[i],X=footprint[i][0],Y=footprint[i][1]
  const f=X*a-Y*b,l=side+X*b+Y*a,ratio=Math.max(.15,1-k*l)
  const theta=rel-Math.atan2(k*f,ratio),off=l-k*f*f/(Math.hypot(ratio,k*f)+ratio)
  const z=d+f/Math.max(.6,ratio),sign=Math.sign(off),depth=Math.abs(off)-t.half(z)+B.skin
  const nx=sign*sin(theta),ny=sign*cos(theta),lever=X*ny-Y*nx,arm=X*nx+Y*ny
  v.isNew=depth>0&&!v.active;v.active=depth>0;v.depth=depth
  v.bodyX=X;v.bodyY=Y;v.normalBodyX=nx;v.normalBodyY=ny;v.sign=sign
  v.lever=lever;v.arm=arm;v.wallKind=t.wallMaterialAt(z,sign)
  const material=B[v.wallKind]
  v.mu=material.mu;v.lambdaN=v.lambdaT=v.split=0
  v.vnPre=p.u*nx+p.w*ny+p.r*lever;v.vt=-p.u*ny+p.w*nx+p.r*arm
  if(!v.active)continue
  // Regularize sliding friction near rest so a car can pull away.
  v.scrub=Math.tanh(Math.abs(v.vt)/B.scrubSpeed)
  count++
  v.bounce=v.vnPre>B.threshold?v.vnPre*material.e:0
  if(!peak||v.vnPre>peak.vnPre)peak=v
 }
 // Pseudo velocities share the contact Jacobian but never enter physical momentum.
 let U=0,W=0,A=0
 for(let pass=0;count&&pass<B.iterations;pass++)for(const v of p.contacts){
  if(!v.active)continue
  const nx=v.normalBodyX,ny=v.normalBodyY,l=v.lever,r=v.arm
  const invN=1/M+l*l/IZ,invT=1/M+r*r/IZ
  const dn=Math.max(-v.lambdaN,(p.u*nx+p.w*ny+p.r*l+v.bounce)/invN)
  v.lambdaN+=dn;p.u-=nx*dn/M;p.w-=ny*dn/M;p.r-=l*dn/IZ
  const limit=v.mu*v.lambdaN*v.scrub
  const dt=clamp(v.lambdaT+(-p.u*ny+p.w*nx+p.r*r)/invT,-limit,limit)-v.lambdaT
  v.lambdaT+=dt;p.u+=ny*dt/M;p.w-=nx*dt/M;p.r-=r*dt/IZ
  const bias=B.split*Math.max(0,v.depth-B.slop)/h
  const ds=Math.max(-v.split,(U*nx+W*ny+A*l+bias)/invN)
  v.split+=ds;U-=nx*ds/M;W-=ny*ds/M;A-=l*ds/IZ
 }
 const speed=p.wallImpactSpeed=Math.max(0,peak?.vnPre??0)
 p.wallSeverity=!count||!before?0:speed>=B.crash?4:speed>=B.severe?3:speed>=B.moderate?2:1
 p.wallNormalImpulse=p.wallTangentialImpulse=0
 for(const v of p.contacts)if(v.active){
  p.wallNormalImpulse+=v.lambdaN;p.wallTangentialImpulse+=v.lambdaT
 }
 // Filter sustained wheel-arch loading separately from the initial shock.
 const pressure=was&&speed<B.threshold&&Math.abs(peak?.vt??0)>.9?p.wallNormalImpulse/(M*h*car.G):0
 p.wallBind=approach(p.wallBind,clamp((pressure-B.bindStartG)/(B.bindFullG-B.bindStartG),0,1),h,B.bindTau)
 if(p.wallSeverity>=2&&p.wallNormalImpulse>0){
  // Distributed crush resists yaw and shears along the barrier. Bound
  // plastic loss by the normal impulse and never reverse the slide.
  const crush=p.wallNormalImpulse/M*(1-B.threshold/speed)
  const nx=peak.normalBodyX,ny=peak.normalBodyY,vt=-ny*p.u+nx*p.w
  const loss=vt*Math.tanh(B.crushDrag*crush/B.moderate)
  p.u+=ny*loss;p.w-=nx*loss
  p.r/=1+B.yawDamping*crush/B.moderate
  p.impactCut=Math.max(p.impactCut,B.cutSeconds[p.wallSeverity])
 }
 p.r=clamp(p.r,-12,12)
 const after=energy(p,car)
 if(after>before){
  const scale=Math.sqrt(before/after)
  p.u*=scale;p.w*=scale;p.r*=scale
 }
 q.d+=h*(U*a-W*b)/Math.max(.37,t.roadPlane(d,side).step)
 q.heading=t.diff((q.heading??t.angle(d))+A*h)
 const off=side+h*(U*b+W*a),bound=t.half(q.d)-B.safety
 if(Math.abs(off)>bound)p.safetyClampCount++
 const fixed=clamp(off,-bound,bound)
 if('off' in q)q.off=fixed
 if('side' in q)q.side=fixed
 if('offset' in q)q.offset=fixed
 p.d=q.d;p.half=t.half(q.d);p.lane=t.lane(q.d);p.x=q.x=fixed/p.lane
 for(const v of p.contacts)if(v.active){
  for(const w of p.wheels)if(w.Y*v.normalBodyY>0){
   const loss=B.wheelScrubFactor*v.scrub*v.lambdaN*R*.5/w.inertia
   w.omega=Math.sign(w.omega)*Math.max(0,Math.abs(w.omega)-loss)
  }
 }
 p.contactCount=count;p.wallContactActive=!!count&&before>0
 p.wallContactDuration=count&&before>0?p.wallContactDuration+h:0
 p.wallSide=peak?.sign??0;p.wallMaterial=peak?.wallKind??null
 p.wallSlideSpeed=Math.abs(peak?.vt??0)
 p.impactCooldown=Math.max(0,p.impactCooldown-h)
 p.scrapeIntensity=count?clamp(p.wallSlideSpeed/20,0,1)*clamp(p.wallNormalImpulse/(M*h*5),0,1):0
 const edge=!was||peak?.isNew||p.previousImpactSpeed<B.threshold
 if(speed>=B.threshold&&((edge&&!p.impactCooldown)||p.wallSeverity>p.lastImpact.severity)){
  p.impactCooldown=B.impactCooldown
  p.lapWallImpacts++
  if(speed>=B.severe)p.lapSevereImpacts++
  Object.assign(p.lastImpact,{seq:++p.impactSeq,severity:p.wallSeverity,speed,normalImpulse:p.wallNormalImpulse,
   tangentialImpulse:p.wallTangentialImpulse,bodyX:peak.bodyX,bodyY:peak.bodyY,normalBodyX:peak.normalBodyX,
   normalBodyY:peak.normalBodyY,wallKind:peak.wallKind,slide:peak.vt})
 }
 p.previousImpactSpeed=speed
 if(count&&p.wallSlideSpeed>.9){
  p.lapWallRideSeconds+=h
  if(Math.abs(p.lapWallRideSeconds-c.fairness.rideLimit)<1e-12)p.lapWallRideSeconds=c.fairness.rideLimit
 }
 p.lapClean=!p.lapSevereImpacts&&p.lapWallRideSeconds<c.fairness.rideLimit
 return fixed
}
function classify(p,h){
 const w=p.wheels,beta=Math.abs(Math.atan2(p.w,Math.abs(p.u)+.01))*180/Math.PI
 const front=Math.max(w[0].combinedSlip,w[2].combinedSlip),rear=Math.max(w[1].combinedSlip,w[3].combinedSlip)
 const last=p.currentVehicleState
 let next=p.wallContactActive?'WALL_CONTACT':Math.hypot(p.u,p.w)<2?'GRIP':
  beta>28||Math.abs(p.r)>2.4?'SPIN_OUT':beta>=8&&rear>1?'CONTROLLED_OVERSTEER':
  front>1.2&&front>rear*1.25&&Math.abs(p.steer)>.035?'UNDERSTEER':
  Math.max(front,rear)>1.14||beta>5?'LIGHT_SLIP':Math.max(front,rear)>.74?'NEAR_LIMIT':'GRIP'
 if(next==='GRIP'||next==='NEAR_LIMIT'){
  if(['SPIN_OUT','LIGHT_SLIP','CONTROLLED_OVERSTEER','UNDERSTEER'].includes(last))next='RECOVERY'
  if(last==='RECOVERY'&&p.stateTime<.35)next=last
 }
 p.stateTime+=h
 if(next!==p.candidate){p.candidate=next;p.hold=0}
 p.hold+=h
 if(last!==next&&(p.hold>=.035||p.wallContactActive)){p.currentVehicleState=next;p.stateTime=0}
}
function stepVehicle(p,car,t,q,input={},env={},h=car.config.STEP,c=car.config){
 const d=q.d,heading=q.heading??t.angle(d),side=offsetOf(q,t)
 const rel=heading-t.angle(d),a=cos(rel),b=sin(rel),plane=t.roadPlane(d,side)
 const along=p.u*a-p.w*b
 p.stepCount++;p.dt=h
 p.wetness=clamp(env.wet??env.wetness??env.grip??0,0,1);p.rain=env.rain??0
 p.absEnabled=input.absEnabled??env.absEnabled??p.absEnabled
 p.tcEnabled=input.tcEnabled??env.tcEnabled??p.tcEnabled
 p.handbrake=clamp(input.handbrake||0,0,1)
 const slipNow=p.u>3?Math.abs(Math.atan2(p.w,Math.abs(p.u))):0
 p.handGrace=p.handbrake>0?c.tc.handGrace:Math.max(0,p.handGrace-h*(slipNow>.14&&p.gas>.25?.25:1.6))
 p.handPressure=approach(p.handPressure,p.handbrake,h,p.handbrake>p.handPressure?c.brake.handApply:c.brake.handRelease)
 if(p.handPressure<.001)p.handPressure=0
 const [gas,brake]=selectDrive(p,h,clamp(input.gas??input.throttle??input.forward??0,0,1),clamp(input.brake||0,0,1),input.back??input.reverse)
 integrate(p,h,clamp(input.steer??input.steering??0,-1,1),gas,brake,plane.slope*a,-plane.slope*b,plane.normalK*along*along,t,d,side,a,b,c)
 const ds=(p.dx*a-p.dy*b)/Math.max(.37,plane.step),mid=heading-t.angle(d+.5*ds)
 const off=side+p.dx*sin(mid)+p.dy*cos(mid)
 q.d=Math.max(-100,d+ds);q.heading=t.diff(heading+p.yawStep);q.x=off/t.lane(q.d)
 if('off' in q)q.off=off
 if('side' in q)q.side=off
 if('offset' in q)q.offset=off
 solveWallContact(p,car,t,q,h,c)
 classify(p,h)
 return q
}

const fields='stepCount dt brake handbrake u w ax ay gear reverse rpm impactCut wallBind driveTorque lsdTorque absEnabled tcEnabled pitchRate rollRate heaveRate wallContactActive wallSide wallMaterial wallNormalImpulse wallTangentialImpulse wallImpactSpeed wallSlideSpeed wallContactDuration wallSeverity contactCount contacts impactSeq lastImpact scrapeIntensity safetyClampCount kerbIntensity wetness rain d x lane half lapWallImpacts lapSevereImpacts lapWallRideSeconds lapClean currentVehicleState'.split(' ')
const wheelFields='front X Y combinedSlip usage fx fy load omega spin steer dampingForce onKerb kerbHeight locked absActive tcActive'.split(' ')
function getTelemetry(p){
 const t=p.telemetry,{M,IZ,config}=p.car
 for(let i=0;i<fields.length;i++)t[fields[i]]=p[fields[i]]
 t.physicsVersion=config.version;t.configHash=config.configHash
 t.speedMs=Math.hypot(p.u,p.w);t.speedKmh=t.speedMs*3.6
 t.throttle=p.gas;t.steering=p.rack;t.steerRad=p.steer;t.yawRate=p.r;t.lateralVelocity=p.w
 t.bodySlipAngleDeg=Math.atan2(p.w,Math.abs(p.u))*180/Math.PI
 t.kineticEnergy=.5*M*(p.u*p.u+p.w*p.w);t.rotationalEnergy=.5*IZ*p.r*p.r;t.totalEnergy=t.kineticEnergy+t.rotationalEnergy
 t.absActive=p.abs>0;t.tcActive=p.tc>0
 t.pitchRad=p.pitch;t.rollRad=p.rollAngle;t.heaveM=p.heave
 for(let i=0;i<4;i++){
  const w=p.wheels[i],v=t.wheels[i]
  for(let j=0;j<wheelFields.length;j++)v[wheelFields[j]]=w[wheelFields[j]]
  v.slipRatio=w.slip;v.slipAngle=w.angle
  t.suspensionCompression[i]=v.compression=w.suspZ;v.compressionRate=w.suspVz
  t.suspensionDamping[i]=w.dampingForce;t.brakePressure[i]=p.brake*w.pressure
 }
 const a=p.wheels[0],b=p.wheels[1],c=p.wheels[2],d=p.wheels[3]
 t.frontTireSlip=(a.slip+c.slip)*.5;t.rearTireSlip=(b.slip+d.slip)*.5
 t.frontSlipAngleDeg=(a.angle+c.angle)*90/Math.PI;t.rearSlipAngleDeg=(b.angle+d.angle)*90/Math.PI
 t.frontGripUsage=(a.usage+c.usage)*.5;t.rearGripUsage=(b.usage+d.usage)*.5
 t.frontGripAvail=a.capacity+c.capacity;t.rearGripAvail=b.capacity+d.capacity
 return t
}
const api={createCarParams,createState,resetState,selectDrive,stepVehicle,solveWallContact,getTelemetry}
if(node)module.exports=api
else window.GuiaPhysics=api
})()
