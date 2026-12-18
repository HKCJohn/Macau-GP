'use strict';
// The server runs the same vehicle physics as the client.
//
// Rather than reimplementing the tyre model, the track and the car setup,
// the pieces are lifted out of the shipped bundle and replayed in a sandbox.
// That guarantees the server and the client agree on how the car behaves -
// the single most important property for an authoritative server.

const vm = require('vm');
const {
  readFileSlice, readFunction, readArray, readCarTable, findBundle,
} = require('./extract');

// Minimal stand-in for the bits of three.js the physics touches.
class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  clone() { return new Vec3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  lerp(v, t) {
    this.x += (v.x - this.x) * t;
    this.y += (v.y - this.y) * t;
    this.z += (v.z - this.z) * t;
    return this;
  }
  length() { return Math.hypot(this.x, this.y, this.z); }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
  normalize() {
    const l = this.length() || 1;
    this.x /= l; this.y /= l; this.z /= l;
    return this;
  }
}

function buildSim(gameRoot) {
  const { src, name } = findBundle(gameRoot);

  const parts = [];

  // --- constants and helpers the bundle expects around the track code -----
  parts.push(`
const L=6200
const keys=new Set()
const held=k=>+keys.has(k)
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n))
const cos=Math.cos,sin=Math.sin
const diff=a=>Math.atan2(sin(a),cos(a))
const wrap=n=>((n%L)+L)%L
const idx=z=>wrap(Math.floor(z))
const approach=(a,b,h,tau)=>a+(b-a)*(-Math.expm1(-h/tau))
`);

  // --- the track itself ---------------------------------------------------
  parts.push(readArray(src, 'const line=', 'line'));
  parts.push(readArray(src, 'const gradeStations=', 'gradeStations'));
  parts.push(readFunction(src, 'makeGuiaRoute'));

  // route + derived tables (lengths, angles, width, curvature)
  parts.push(readFileSlice(
    src,
    'const guia=makeGuiaRoute(),path=guia.road',
    'const curvature=angles.map((_,i)=>diff(angle(i+5)-angle(i-5))/10)',
    'route tables'));

  // road frame + the speed guide the AI drives to
  parts.push(readFileSlice(
    src,
    'const atHeight=z=>path[idx(z)].y',
    'for(let i=L-2;i>=0;i--)advisory[i]=Math.min(advisory[i],Math.sqrt(advisory[i+1]**2+2*lengths[i]*(11.5+.0011*advisory[i+1]**2)))',
    'road frame'));

  // --- the cars ----------------------------------------------------------
  {
    const i = src.indexOf('const garage=');
    if (i < 0) throw new Error('garage not found');
    const j = src.indexOf('cyl,seats}))', i);
    if (j < 0) throw new Error('garage map not found');
    parts.push(src.slice(i, j + 'cyl,seats}))'.length));
  }
  parts.push(readArray(src, 'const calibration=', 'calibration'));
  parts.push(readFileSlice(
    src,
    'for(const spec of garage){spec.baseWB=spec.wb;spec.wb=calibration[spec.id][2]}',
    'for(const spec of garage){spec.baseWB=spec.wb;spec.wb=calibration[spec.id][2]}',
    'garage wheelbase fix'));
  parts.push(readFileSlice(
    src,
    'const roster=garage.flatMap',
    'const trackWidth=1.67,G=9.81,R=.342,STEP=1/240',
    'roster and physics globals'));

  // --- the physics -------------------------------------------------------
  for (const fn of ['tuneCar', 'selectDrive', 'shiftPower', 'newCar', 'contact', 'integrate']) {
    parts.push(readFunction(src, fn));
  }
  // tuneCar() is invoked right after it is defined in the bundle.
  parts.push('tuneCar()');

  // --- collisions ---------------------------------------------------------
  parts.push(readFunction(src, 'wallContact'));
  parts.push(readFunction(src, 'contactBot'));

  // ABS / TC switches
  parts.push(readFileSlice(src, 'const aidAbs=', 'const aidTc=()=>assist&&driverAid.tc', 'abs/tc helpers'));

  // the driver-aid switches the physics reads
  parts.push(readFileSlice(src, 'const AID_KEY=', '}catch{}', 'driver aids'));

  // --- the per-frame car update, rewired for server-side input ------------
  let moveCar = readFunction(src, 'moveCar');
  moveCar = moveCar
    .replace('let steer=analog?.steer||updateKbSteer(h)', 'let steer=inputSteer')
    .replace("const go=held('DriveUp')||analog?.gas||0,shared=held('DriveDown')",
      'const go=inGas,shared=inBrake')
    .replace('const back=analog?.back||false', 'const back=inBack')
    .replace("p.handbrake=!!(held('Space')||held('KeyO')||analog?.handbrake)",
      'p.handbrake=inHandbrake')
    .replace("held('KeyN')||analog?.ers", 'inErs')
    .replace("const up=held('KeyE')||held('KeyQ')||held('KeyZ')||analog?.upshift||false",
      'const up=inUpshift')
    .replace("const down=held('KeyQ')||held('KeyZ')||analog?.downshift||false",
      'const down=inDownshift');
  parts.push(moveCar);

  // --- server-side scaffolding the extracted code expects ------------------
  parts.push(`
let analog=null,phys=newCar(),assist=true,solo=false,wall=0,accumulator=0,recovery=0,latestWarning=''
let bots=[]
let afterRain=false
let slipstream=1,wallHitStop=0
let inputSteer=0,inGas=0,inBrake=0,inBack=false,inHandbrake=false,inErs=false,inUpshift=false,inDownshift=false
let t=0,d=0,x=0,v=0,heading=0,rack=0,wheelAngle=0,boosting=false,e=100
let camHeading=0,bendCam=0,bank=0,zoom=0,prevUpshift=false
let state='race'
function updateCamLook(){}
// the client-only network hooks: the server simulates, it does not send
function netSendInput(){}
function netCorrect(){}
const NET={on:false,id:0,room:'',ws:null,remotes:new Map(),self:null,lastSend:0,status:'',serial:900}
function impactTone(){}
function doUpshift(){}
function doDownshift(){}
function spawnVehicle(){ phys=newCar(); d=x=v=rack=wheelAngle=0; heading=0; e=phys.energy }
function nearGap(n){return n-L*Math.round(n/L)}
`);

  const code = parts.join('\n');

  // `const`/`let` declarations stay inside the script scope, so hand the
  // interesting tables out explicitly.
  const exportTail = `
globalThis.__sim={
 path,lengths,angles,width,advisory,cornerGuide,garage,roster,calibration,
 roadK,slopes,runXY,curvature,guia
}
globalThis.__fn={idx,wrap,lane,half,angle,interpRoad,roadPlane,atHeight,metresAt}
globalThis.__state={}
for(const k of ['phys','d','x','v','heading','rack','wheelAngle','boosting','e',
 'camHeading','bendCam','bank','zoom','t','state','solo','assist','driverAid',
 'inputSteer','inGas','inBrake','inBack','inHandbrake','inErs','inUpshift',
 'inDownshift','recovery','wall','wallHitStop','slipstream','choice','carSpec',
 'prevUpshift','M','IZ','axle','FD','FRONT','REAR','bots','afterRain']){
 Object.defineProperty(globalThis.__state,k,{
  get:()=>eval(k),
  set:(v)=>{eval(k+'=v')}
 })
}
`;

  const sandbox = {
    T: { Vector3: Vec3 },
    Math, console,
    URLSearchParams,
    localStorage: { getItem: () => null, setItem: () => {} },
    performance: { now: () => Date.now() },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code + exportTail, sandbox, { filename: 'game-sim.js' });

  // expose what the room loop needs
  const ex = sandbox.__sim;
  return {
    bundle: name,
    code,
    ctx: sandbox,
    tables: ex,
    fn: sandbox.__fn,
    newCar: sandbox.newCar,
    moveCar: sandbox.moveCar,
    selectDrive: sandbox.selectDrive,
    nearGap: sandbox.nearGap,
    advisory: sandbox.advisory,
    lengths: sandbox.lengths,
    lane: sandbox.__fn.lane,
    half: sandbox.__fn.half,
    angle: sandbox.__fn.angle,
    idx: sandbox.__fn.idx,
    wrap: sandbox.__fn.wrap,
    L: sandbox.L,
    // mutable state the extracted code keeps on the sandbox
    state: sandbox,
  };
}

module.exports = { buildSim, Vec3 };
