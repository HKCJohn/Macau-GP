// Street-level secondary geometry. Every bay uses the original footprint frame.
window.makeStreetDetail=function(T,scene,mobile){
 const cells=new Map(),batches=[],lamps=[]
 const lens=new T.MeshBasicMaterial({color:new T.Color(3.8,2.15,.78)})
 const pools=mobile?[]:[0,1].map(()=>{
  const lamp=new T.PointLight(0xffbd72,0,8,2);scene.add(lamp);return lamp
 })
 const steel=new T.MeshStandardMaterial({roughness:.57,metalness:.19})
 const cube=new T.BoxGeometry(),up=new T.Vector3(0,1,0),dummy=new T.Object3D()
 const palette=[0x514d46,0x5e645e,0x6b6863,0x41474b,0x83827b]
 const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=1024
 const g=canvas.getContext('2d')
 let noise=32422
 const random=()=>((noise=Math.imul(noise,1664525)+1013904223>>>0)/4294967296)
 // Glazed ceramic, with dirt collecting in mortar and runoff beneath sills.
 g.fillStyle='#756d60';g.fillRect(0,0,1024,1024)
 for(let i=0;i<32;i++)for(let j=0;j<32;j++){
  const n=158+random()*28
  g.fillStyle=`rgb(${n+7},${n+2},${n-9})`;g.fillRect(i*32,j*32,30.7,30.7)
  g.fillStyle='#fff3ce65';g.fillRect(i*32,j*32,30,1)
 }
 for(let j=0;j<3;j++)for(let i=0;i<2200;i++){
  const x=random()*1024,y=random()*1024,w=random()*[3,14,48][j],h=w*random()*5
  g.fillStyle=['#3a302642','#443b2815','#372e1c07'][j];g.fillRect(x,y,w,h)
 }
 const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;map.wrapS=map.wrapT=T.RepeatWrapping;map.anisotropy=8
 const tiles=new T.MeshStandardMaterial({map,roughness:.76,bumpMap:map,bumpScale:.026,vertexColors:true,side:T.DoubleSide})
 const makePlaque=(name,street)=>{
  const c=document.createElement('canvas');c.width=768;c.height=320;const b=c.getContext('2d')
  b.fillStyle='#e0dbc9';b.fillRect(0,0,768,320);b.strokeStyle=b.fillStyle='#182947';b.lineWidth=9;b.strokeRect(10,10,748,300);b.lineWidth=2;b.strokeRect(21,21,726,278)
  b.textAlign='center';b.font='bold 90px serif';b.fillText(name,384,144,690);b.font='bold 48px serif';b.fillText(street,384,235,680)
  const m=new T.CanvasTexture(c);m.colorSpace=T.SRGBColorSpace;m.anisotropy=8
  return new T.MeshStandardMaterial({map:m,roughness:.4})
 }
 const plaques=[makePlaque('东 望 洋 斜 巷','CALÇADA DA GUIA'),makePlaque('渔 民 街','RUA DOS PESCADORES')]
 function front({local,hash,z,seed,edge,range,W,fh,ground,columns,bw,shafts,gallery,ledge,floors}){
  if(range>(mobile?12:20)||W<3.6)return
  const at=local(0,0,0),forward=local(0,0,1).sub(at).normalize(),yaw=Math.atan2(forward.x,forward.z)
  const key=Math.floor(at.x/55)+','+Math.floor(at.z/55)
  if(!cells.has(key))cells.set(key,{group:new T.Group(),boxes:[],pos:[],uv:[],col:[]})
  const cell=cells.get(key)
  const stash=color=>{dummy.updateMatrix();cell.boxes.push([dummy.matrix.clone(),color])}
  function box(x,y,f,w,h,d,c){dummy.position.copy(local(x,y,f));dummy.rotation.set(0,yaw,0);dummy.scale.set(w,h,d);stash(c)}
  function rod(a,b,w,c){
   const A=local(...a),B=local(...b);dummy.position.lerpVectors(A,B,.5);dummy.scale.set(w,A.distanceTo(B),w)
   dummy.quaternion.setFromUnitVectors(up,B.sub(A).normalize());stash(c)
  }
  function band(x,y,width,h,f,base){
   for(const [u,v] of [[0,0],[1,0],[0,1],[1,0],[1,1],[0,1]]){
    cell.pos.push(...local(x+(u-.5)*width,y+h*v,f).toArray());cell.uv.push((x+u*width)*.31,(y+v*h)*.31)
    const k=base*(v?.43:1);cell.col.push(k,k*.98,k*.94)
   }
  }
  const face=gallery?ledge+.03:.055,metal=palette[seed%5]
  const levels=Math.min(mobile?2:range<14?5:3,floors)
  for(let level=0;level<levels;level++){
   const y=ground+fh*level
   band(0,y+fh*.773,W,fh*.217,face,.68+hash(edge+level)*.33)
   box(0,y+fh-.045,face+.052,W,.095,.187,0x999489)
   for(let k=0;k<columns;k++){
    const x=(k+.5)*bw-W*.5,id=4127+edge+level*333+k*31
    if(shafts.has(k)){
     if(level)continue
     for(let i=0;i<2;i++){
      const u=x-bw*.37+.138*i
      box(u,ground+levels*fh*.5,face+.088,.078,levels*fh,.078,i?0x615545:0x938b7a)
      for(let t=0;t<levels*2;t++)box(u,ground+.52+t*fh*.5,face+.085,.103,.05,.127,0x47423b)
     }
     continue
    }
    if(hash(id)>.56||mobile&&level>0)continue
    const w=bw*.804,b=y+fh*.317,top=y+fh*.763,depth=face+.29
    box(x,b-.06,depth-.126,w+.14,.085,.405,0x77776a)
    box(x,top+.053,depth-.133,w+.17,.075,.44,0x918f84)
    for(const h of [b,b+.28,top-.22,top])box(x,h,depth,w,.028,.029,metal)
    const bars=Math.ceil(w/.141)
    for(let j=0;j<=bars;j++)box(x+w*(j/bars-.5),(b+top)*.5,depth,.017,top-b,.019,metal)
    for(const u of [x-w*.5,x+w*.5])for(const h of [b,top])box(u,h,depth-.15,.035,.036,.32,metal)
    if(hash(id+2)<.27){
     for(const u of [-1,1])rod([x+w*.48*u,top-.14,face],[x+w*.48*u,top-.34,face+.56],.027,0x504f45)
     const cloth=[0x80362c,0x284f50,0x635346][seed%3]
     for(let j=0;j<10;j++){
      dummy.position.copy(local(x+(j-4.5)*w*.105,top-.19,face+.28));dummy.rotation.set(.338,yaw,0,'YXZ');dummy.scale.set(w*.105,.024,.596);stash(j%2?cloth:0xb5a58a)
     }
     box(x,top-.34,face+.55,w*1.05,.122,.03,cloth)
    }
   }
  }
  const h=Math.max(3.56,ground+.4)
  for(let line=0;line<3;line++){
   const steps=Math.max(6,Math.ceil(W/1.2)),sag=.18+hash(edge+line)*.48
   const cable=i=>[W*(i/steps-.5),h+.17*line-sag*Math.sin(Math.PI*i/steps),face+.28+line*.048]
   for(let i=0;i<steps;i++)rod(cable(i),cable(i+1),.022,0x201e1b)
  }
  if(W>6&&range<14){
   const u=-(W*.5-1.26),v=face+.72
   box(u,3.78,face+.38,.062,.067,.77,0x302c29)
   rod([u,3.42,face],[u,3.78,v-.09],.044,0x302c29)
   for(const y of [3.17,3.67])box(u,y,v,.38,.063,.38,0x292720)
   box(u,3.729,v,.07,.12,.076,0x2e2c22)
   for(const i of [-.132,.132])for(const j of [-.132,.132])box(u+i,3.42,v+j,.027,.48,.027,0x39352d)
   const glass=new T.Mesh(new T.BoxGeometry(.257,.46,.257),lens)
   glass.position.copy(local(u,3.42,v));glass.rotation.y=yaw;cell.group.add(glass)
   lamps.push({position:local(u,3.38,v+.2),distance:0})
   const x=W*.5-1.28,plaque=new T.Mesh(new T.PlaneGeometry(1.68,.7),plaques[z>4650?1:0])
   box(x,3.08,face+.095,1.72,.749,.14,0x3c3931);plaque.rotation.y=yaw;plaque.position.copy(local(x,3.08,face+.172));cell.group.add(plaque)
  }
 }
 function finish(){
  for(const {group,boxes,pos,uv,col} of cells.values()){
   const m=new T.InstancedMesh(cube,steel,boxes.length)
   boxes.forEach(([matrix,colour],i)=>{m.setMatrixAt(i,matrix);m.setColorAt(i,new T.Color(colour))})
   m.computeBoundingSphere();m.castShadow=m.receiveShadow=true;group.add(m)
   const geo=new T.BufferGeometry()
   for(const [name,data,n] of [['position',pos,3],['uv',uv,2],['color',col,3]])geo.setAttribute(name,new T.Float32BufferAttribute(data,n))
   geo.computeVertexNormals();const cladding=new T.Mesh(geo,tiles);cladding.receiveShadow=true;group.add(cladding)
   group.name='Guia / window ironwork';group.visible=false;scene.add(group);batches.push([group,m.boundingSphere])
  }
  cells.clear()
 }
 function update(eye,field){
  for(const [group,bounds] of batches)group.visible=bounds.distanceToPoint(eye)<(mobile?48:110)
  if(!pools.length)return
  for(const lamp of lamps)lamp.distance=lamp.position.distanceToSquared(eye)
  lamps.sort((a,b)=>a.distance-b.distance)
  // Keep the nearest four sources, softly fading the last ones as they leave the field.
  const limit=Math.min(1600,lamps[field.length]?.distance??1600)
  for(let i=0;i<field.length;i++){
   const lamp=lamps[i],v=field[i]
   if(!lamp){v.set(0,0,0,0);continue}
   const p=lamp.position
   v.set(p.x,p.y,p.z,Math.min(1,Math.max(0,(limit-lamp.distance)/Math.max(1,.35*limit))))
  }
  const weather=window.guiaWeather
  for(const [i,pool] of pools.entries()){
   const lamp=lamps[i]
   if(!lamp){pool.intensity=0;continue}
   pool.position.copy(lamp.position)
   pool.intensity=(3+14*weather.dusk+23*weather.rain)*Math.max(0,1-lamp.distance/1200)
  }
 }
 return {front,finish,update}
}
