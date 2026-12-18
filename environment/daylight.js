// First-order diffuse transfer. Height field and sampling distances in metres.
window.bakeGuiaSky=function({T,scene,blocks,facade,roadMat,sun,sunDir}){
 const bounds=new T.Box2(),p=new T.Vector2()
 for(const b of blocks)for(let i=7;i<b.length;i+=2)bounds.expandByPoint(p.set(b[i]*.1,b[i+1]*.1))
 bounds.expandByScalar(100)
 const origin=bounds.min,w=Math.ceil(bounds.max.x-origin.x),h=Math.ceil(bounds.max.y-origin.y)
 const roofs=new Float32Array(w*h)
 roofs.fill(-100)
 const finish=new Uint8Array(w*h)
 // Representative linear albedos for plaster, glazed tile, office glass and concrete.
 const paint=[[.28,.275,.25],[.49,.416,.331],[.22,.259,.31],[.45,.39,.342],[.31,.30,.285]]
 for(const b of blocks){
  const poly=[]
  for(let i=7;i<b.length;i+=2)poly.push(new T.Vector2(b[i]*.1-origin.x,b[i+1]*.1-origin.y))
  const box=new T.Box2().setFromPoints(poly)
  for(let row=Math.floor(box.min.y);row<=box.max.y;row++){
   const cuts=[],y=row+.5
   for(let i=0;i<poly.length;i++){
    const a=poly[i],v=poly[(i+1)%poly.length]
    if((a.y>y)!==(v.y>y))cuts.push(a.x+(v.x-a.x)*(y-a.y)/(v.y-a.y))
   }
   cuts.sort((a,b)=>a-b)
   for(let j=0;j<cuts.length;j+=2)for(let x=Math.ceil(cuts[j]-.5);x<cuts[j+1]-.5;x++){
    const id=row*w+x;if(roofs[id]<b[2]*.1){roofs[id]=b[2]*.1;finish[id]=b[3]%paint.length}
   }
  }
 }
 const rays=Array.from({length:16},(_,i)=>{
  const a=2*Math.PI*(i+.3125)/16,dx=Math.cos(a),dz=Math.sin(a)
  return {dx,dz,taps:[2,4,7,11,16,22,30,40,53,69,86].map(d=>[Math.round(dx*d)+w*Math.round(dz*d),1/d])}
 })
 // The highest visible roof in each direction determines the sky aperture.
 // Store the directional moment of incoming wall radiance for changes of sun angle.
 function transfer(x,y,z,nx,nz,road){
  const ix=Math.floor(x-origin.x),iz=Math.floor(z-origin.y),base=ix+w*iz
  if(ix<87||ix>=w-87||iz<87||iz>=h-87)return [1,0,0,0,0,0]
  let visible=0,total=0,r=0,g=0,b=0,mx=0,mz=0
  for(const {dx,dz,taps} of rays){
   const weight=road?1:nx*dx+nz*dz
   if(weight<.1)continue
   let slope=0,id=0
   for(const [offset,inv] of taps){
    const elevation=(roofs[base+offset]-y)*inv
    if(elevation>slope){slope=elevation;id=base+offset}
   }
   const aperture=1/(1+slope*slope)
   visible+=aperture*weight;total+=weight
   if(!id)continue
   const blocked=(1-aperture)*weight,reflectance=paint[finish[id]]
   r+=blocked*reflectance[0];g+=blocked*reflectance[1];b+=blocked*reflectance[2]
   mx-=dx*blocked;mz-=dz*blocked
  }
  if(!total)return [1,0,0,0,0,0]
  const k=1/total
  return [visible*k,r*k,g*k,b*k,mx*k,mz*k]
 }
 const v=new T.Vector3(),normal=new T.Vector3(),baked=new Set()
 scene.traverse(m=>{
  const road=m.material===roadMat
  if(!m.isMesh||(!road&&m.material!==facade)||baked.has(m.geometry))return
  const {position,normal:n}=m.geometry.attributes
  if(!n)return
  baked.add(m.geometry)
  const sky=new Float32Array(position.count*4),incoming=new Float32Array(position.count*2)
  const seen=new Map()
  for(let i=0;i<position.count;i++){
   v.fromBufferAttribute(position,i);normal.fromBufferAttribute(n,i)
   const dir=road?0:Math.round(Math.atan2(normal.z,normal.x)*5)+17
   const id=((Math.round(v.x)*10000+Math.round(v.z))*1000+Math.round(v.y/2))*40+dir
   let t=seen.get(id)
   if(!t){
    t=transfer(v.x,v.y+.6,v.z,normal.x,normal.z,road);seen.set(id,t)
   }
   sky[4*i]=t[0];sky[4*i+1]=t[1];sky[4*i+2]=t[2];sky[4*i+3]=t[3]
   incoming[2*i]=t[4];incoming[2*i+1]=t[5]
  }
  m.geometry.setAttribute('skyTransfer',new T.BufferAttribute(sky,4))
  m.geometry.setAttribute('bounceAxis',new T.BufferAttribute(incoming,2))
 })
 for(const material of [facade,roadMat]){
  const compile=material.onBeforeCompile,cache=material.customProgramCacheKey()
  material.customProgramCacheKey=()=>cache+'-irradiance'
  material.onBeforeCompile=function(shader,renderer){
   compile.call(this,shader,renderer)
   shader.uniforms.bounceSun={value:sunDir}
   shader.uniforms.bounceLight={value:sun.color}
   shader.uniforms.bouncePower={get value(){return sun.intensity}}
   const vary='varying vec4 vTransfer;varying vec2 vBounce;\n'
   shader.vertexShader=vary+'attribute vec4 skyTransfer;attribute vec2 bounceAxis;\n'+shader.vertexShader.replace('#include <begin_vertex>',
    '#include <begin_vertex>\n vTransfer=skyTransfer;vBounce=bounceAxis;')
   shader.fragmentShader=vary+'uniform vec3 bounceSun,bounceLight;uniform float bouncePower;\n'+shader.fragmentShader.replace('#include <lights_fragment_end>',`#include <lights_fragment_end>
    float skyFraction=clamp(vTransfer.x,0.,1.);
    vec3 bounced=vTransfer.yzw;
    float orientation=max(0.,dot(vBounce,bounceSun.xz));
    float exposed=orientation/max(.1,1.-skyFraction);
    vec3 ambient=vec3(.14,.16,.20)+vec3(.86,.84,.8)*skyFraction+.49*bounced;
    reflectedLight.indirectDiffuse*=ambient;
    reflectedLight.indirectDiffuse+=diffuseColor.rgb*bounced*bounceLight*(.083*bouncePower)*(.08+.65*exposed);
   `)
  }
  material.needsUpdate=true
 }
}
