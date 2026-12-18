(function(){
'use strict'
const config={
 engine:{gearSpeeds:[25,35.7,46,57,68,79.6],upshift:.938,downshift:.622,efficiency:.958,openTau:.145,closeTau:.043},
 chassis:{frontCG:.375,otherCG:.345,rolling:.014,sideDrag:1.36,frontInertia:1.58,rearInertia:2.05},
 version:'1.0.0',STEP:1/240,G:9.81,R:.342,trackWidth:1.67,
 wall:{armco:{mu:.85,e:.06},cement:{mu:.98,e:.09},pack:{mu:1.25,e:.02},
  iterations:4,slop:.006,skin:.045,split:.72,safety:.5,scrubSpeed:5,wheelScrubFactor:.45,
  impactCooldown:.14,cutSeconds:[0,0,.24,.55,1.10],crushDrag:.85,yawDamping:1,
  bindStartG:.25,bindFullG:.85,bindTau:.06,
  threshold:.6,moderate:4.5,severe:8,crash:16,coachInterval:.15,coachSpeed:.9},
 brake:{biasOffset:.05,handApply:.002,handRelease:.085,minBias:.50,maxBias:.63,torquePerKg:12.5,handTorque:5800,
  absHz:18,releaseSlip:.12,applyTime:.081,releaseTime:.04,handLongCap:6.4,handLatHold:1.45,handDrag:.60},
 suspension:{heaveHz:2.6,pitchHz:2.8,rollHz:3,bump:.38,rebound:.72,arbF:17000,arbR:18500,
  bumpStop:.048,stopRate:2400000,maxDamping:3900,roadTau:.010,loadStep:1200},
 tire:{front:1.88,rear:1.94,loadExponent:.11,longSlip:.108,frontAngle:.106,rearAngle:.096,
  wetLoss:.24,kerb:.90,marbles:.97,edge:.55,dryPlateau:.77,wetPlateau:.68,lateralScale:1.10},
 steering:{max:.76,base:.045,range:.715,knee:13.8,counterGain:.82,casterGain:.22,driftCasterGain:.84,driftCasterStart:.35,highSpeedTau:.35,
  reverseTau:.025,inputTau:.105,returnTau:.046},
 lsd:{powerLock:195,coastLock:74,preload:24,viscosity:10},
 tc:{target:.105,minTarget:.055,latDrop:.035,driftBonus:.32,handGrace:.60,response:.028,recovery:.14},fairness:{rideLimit:.8},
 cars:[1,.993,1.015,.99,1.01,.995,1.006,1].map((brakeScale,id)=>({brakeScale,frontEngine:[0,4,5].includes(id)}))
}
let hash=2166136261
for(const c of JSON.stringify(config))hash=Math.imul(hash^c.charCodeAt(0),16777619)
config.configHash=(hash>>>0).toString(16).padStart(8,'0')
if(typeof module==='object'&&module.exports)module.exports=config
else window.GuiaPhysicsConfig=config
})()
