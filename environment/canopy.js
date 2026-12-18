// Broadleaf branches grow from the verge. The same alpha-cut leaves are
// visible to the sun, the vehicle probes and the race cameras.
window.makeGuiaCanopy=function({T,scene,point,angle,half}){
 let state=1793
 const rand=()=>((state=Math.imul(state,1664525)+1013904223>>>0)/4294967296)
 const atlas=document.createElement('canvas');atlas.width=atlas.height=512
 const ctx=atlas.getContext('2d')
 function twig(x,y,a,length,depth){
  const u=x+Math.sin(a)*length,v=y-Math.cos(a)*length
  ctx.lineWidth=.55+depth*.87;ctx.strokeStyle='#594828'
  ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,v);ctx.stroke()
  if(depth){
   for(let i=-1;i<=1;i++)twig(u,v,a+i*(.42+rand()*.69)+rand()*.44-.22,length*(.54+rand()*.32),depth-1)
  }else for(let j=0;j<9;j++){
   const dx=rand()*48-24,dy=rand()*49-23,s=7+rand()*12
   ctx.save();ctx.translate(u+dx,v+dy);ctx.rotate(a+(rand()-.5)*3.6)
   ctx.fillStyle=['#718039','#a6ad55','#58652a','#98994c','#899d46','#b6b95b'][Math.floor(rand()*6)]
   ctx.beginPath();ctx.moveTo(0,s);ctx.quadraticCurveTo(-s*.86,0,0,-s);ctx.quadraticCurveTo(s*.76,0,0,s);ctx.fill()
   ctx.strokeStyle='#d9d58666';ctx.lineWidth=.93;ctx.beginPath();ctx.moveTo(0,s);ctx.lineTo(-.4,-s*.92);ctx.stroke();ctx.restore()
  }
 }
 twig(258,493,-.04,121,4);twig(266,416,.91,103,3);twig(236,418,-.89,98,3)
 const map=new T.CanvasTexture(atlas);map.colorSpace=T.SRGBColorSpace;map.anisotropy=4
 const leaves=new T.MeshLambertMaterial({map,side:T.DoubleSide,alphaTest:.57,alphaToCoverage:true})
 leaves.onBeforeCompile=s=>{
  s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>',`
   outgoingLight+=diffuseColor.rgb*vec3(.22,.25,.15)*(gl_FrontFacing?.38:1.);
   #include <opaque_fragment>`)
 }
 const wood=new T.MeshLambertMaterial({color:0x645445}),up=new T.Vector3(0,1,0)
 const branch=new T.CylinderGeometry(.64,1,1,6,1,true)
 const spray=new T.PlaneGeometry(1,1,2,2);spray.translate(0,.5,0)
 const pos=spray.attributes.position
 for(let i=0;i<pos.count;i++)pos.setZ(i,.34*pos.getY(i)**2-.49*pos.getX(i)**2)
 spray.computeVertexNormals()
 const dummy=new T.Object3D(),groups=new Map()
 function tree(z,side,reach){
  const base=point(z,side*(half(z)+1.6+rand()*1.4),-.86)
  const key=Math.floor(base.x/64)+','+Math.floor(base.z/64)
  if(!groups.has(key))groups.set(key,[[],[]])
  const [limbs,clusters]=groups.get(key),a=angle(z)
  function limb(start,end,r){
   dummy.position.lerpVectors(start,end,.5);dummy.scale.set(r,start.distanceTo(end),r)
   dummy.quaternion.setFromUnitVectors(up,end.clone().sub(start).normalize());dummy.updateMatrix();limbs.push(dummy.matrix.clone())
  }
  const fork=base.clone();fork.y+=4.1+rand()*1.4
  limb(base,fork,.23+rand()*.13)
  for(let i=0;i<7;i++){
   const bearing=a+i*2.4,extent=1.1+rand()*2.7
   const elbow=fork.clone().add(new T.Vector3(Math.cos(bearing)*extent*.46,1.6+rand()*1.5,Math.sin(bearing)*extent*.46))
   const inward=reach*(i<3?.98:.4)*(.8+.4*rand())
   const end=fork.clone().add(new T.Vector3(Math.cos(bearing)*extent-side*inward*Math.cos(a),3.7+rand()*4.2,Math.sin(bearing)*extent-side*inward*Math.sin(a)))
   limb(fork,elbow,.145);limb(elbow,end,.087)
   for(let j=0;j<4;j++){
    const yaw=bearing+j*2.4+rand(),r=rand()*1.56
    const tip=end.clone().add(new T.Vector3(Math.cos(yaw)*r,rand()*1.8-.9,Math.sin(yaw)*r))
    limb(end,tip,.027)
    for(let n=0;n<3;n++){
     const size=1.21+rand()*1.51
     dummy.scale.set(size,size*(.65+rand()*.41),size);dummy.position.copy(tip)
     dummy.rotation.set(.59+rand()*1.75,yaw+n*2.09,rand()*.94-.47,'YXZ');dummy.updateMatrix()
     clusters.push([dummy.matrix.clone(),new T.Color().setRGB(.44+rand()*.49,.53+rand()*.4,.42+rand()*.45)])
    }
   }
  }
 }
 for(const [from,to,side,step,reach] of [[2142,2258,1,13,3.9],[2226,2320,-1,16,3],[2395,2490,1,17,3.4],[2770,3020,1,19,3],[3108,3508,1,23,2.5],[3600,3650,-1,16,2.9],[3775,3910,1,16,4],[4160,4330,-1,16,4],[4658,4711,-1,9,5.1],[4737,4814,1,16,3.3],[5440,5790,1,22,2.8]]){
  for(let z=from;z<to;z+=step+rand()*4)tree(z,side,reach)
 }
 const patches=[]
 for(const [limbs,clusters] of groups.values()){
  const trunk=new T.InstancedMesh(branch,wood,limbs.length),crown=new T.InstancedMesh(spray,leaves,clusters.length)
  limbs.forEach((matrix,i)=>trunk.setMatrixAt(i,matrix))
  clusters.forEach(([matrix,tint],i)=>{crown.setMatrixAt(i,matrix);crown.setColorAt(i,tint)})
  for(const mesh of [trunk,crown]){mesh.castShadow=mesh.receiveShadow=true;mesh.computeBoundingBox();scene.add(mesh)}
  patches.push([trunk,crown,crown.boundingBox])
 }
 return eye=>{for(const [wood,leaf,bounds] of patches)wood.visible=leaf.visible=bounds.distanceToPoint(eye)<185}
}
