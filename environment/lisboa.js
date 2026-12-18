// Load as a classic script. Call once after placeLandmarks() and buildLisboa().
'use strict';
window.detailLisboa = function ({T, scene, point, angle, half}) {
  const name = 'Lisboa • architectural details';
  const existing = scene.getObjectByName(name);
  if (existing) return existing;

  const {sin, cos, PI, hypot} = Math;
  const pivot = point(1890), c = -.376, s = -Math.sqrt(1 - c*c);
  const hotelX = pivot.x + 32*c + 103*s, hotelZ = pivot.z + 32*s - 103*c;
  // placeLandmarks uses corrected survey scales, not track-relative coordinates.
  // Find its unindexed 11 x 60 fan and use the two opposite basal vertices.
  const fan = scene.children.find(m => {
    const p = m.geometry?.attributes.position;
    return m.isMesh && p?.count === 3960 && m.material.shininess === 87 &&
      p.getY(0) === 0 && p.getY(1) === 16 && p.getY(3959) === 209;
  });
  const base = fan?.geometry.attributes.position;
  const gx = base ? (base.getX(0) + base.getX(180)) / 2 : -1700.437;
  const gz = base ? (base.getZ(0) + base.getZ(180)) / 2 : 887.270;

  // One opaque atlas. Gutters protect the smaller signs at racing distances.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const b = canvas.getContext('2d');
  function rect(x,y,w,h,color) {
    b.fillStyle = color;
    b.fillRect(x,y,w,h);
  }
  function gradient(y,h,...colors) {
    const g = b.createLinearGradient(0,y,0,y+h);
    colors.forEach((color,i) => g.addColorStop(i/(colors.length-1),color));
    return g;
  }
  function stroke(color,w) {
    b.lineWidth = w;
    b.strokeStyle = color;
    b.stroke();
  }
  rect(0,0,1024,1024,'#fff');
  const glass = [4,4,624,480], arch = [644,4,184,304], lit = [836,4,184,304];
  const grand = [6,506,1012,144], hotel = [6,666,640,352];
  const white = [900,410,1,1];
  // Eight panels by four storeys, with staggered blinds behind the mullions.
  for (let j=0;j<4;j++) for (let i=0;i<8;i++) {
    const x=4+i*78, y=4+j*120, k=(17*i+7*j)%13;
    rect(x-4,y-4,86,128,'#685335');
    rect(x,y,76,116,gradient(y,116,'#978665','#fff1ba','#cfb585','#b59661'));
    rect(x+3,y+8,69,102,k<4?'#51373136':'#f4e7c21c');
    if (k%3) for (let u=6;u<72;u+=6) rect(x+u,y+9,2,52+k*4,'#fef6e04f');
    rect(x,y,76,4,'#ffedab');
    rect(x,y+5,76,5,'#483825');
    rect(x+1,y,3,116,'#ffe6a1');
    rect(x+4,y+80,68,3,'#6a583c8d');
    rect(x+35,y+9,3,107,'#826339');
  }
  for (const [x,y,w,h] of [arch,lit]) {
    rect(x-4,y-4,w+8,h+8,gradient(y,h,'#948169','#f8ecd2','#d5bd97'));
    b.save();
    b.translate(x,y);
    b.beginPath();
    b.moveTo(16,241);
    b.lineTo(16,93);
    b.arc(92,93,76,PI,2*PI);
    b.lineTo(168,241);
    b.lineTo(92,289);
    b.closePath();
    b.fillStyle = x===arch[0] ? gradient(20,260,'#38262a','#79483b','#4f4948','#28333e') :
      gradient(20,260,'#62342a','#efb364','#875549','#433238');
    b.fill();
    stroke('#916339',9);
    b.save();
    b.clip();
    for (let u=26;u<165;u+=8) rect(u,38,3,225,'#f8c78b24');
    for (const u of [44,90,136]) rect(u,14,4,272,'#c3a579');
    for (const v of [92,222]) rect(8,v,168,5,'#be9a6b');
    for (let k=1;k<6;k++) {
      b.beginPath(); b.moveTo(92,94); b.lineTo(92+77*cos(k*PI/6),94-77*sin(k*PI/6));
      stroke('#dfbd7f',3);
    }
    b.restore();
    for (const u of [12,172]) {
      b.beginPath(); b.arc(u,276,10,0,2*PI); b.fillStyle='#a97535'; b.fill();
      stroke('#ffeac3',3);
    }
    b.restore();
  }
  function lettering(text,x,y,w,size,color) {
    b.font = `900 ${size}px Arial, "Noto Sans CJK SC", sans-serif`;
    b.textAlign = 'center'; b.textBaseline = 'middle';
    b.save(); b.translate(x,y); b.scale(w / b.measureText(text).width,1);
    b.strokeStyle='#381b12'; b.lineWidth=7; b.strokeText(text,0,3);
    b.shadowColor=color; b.shadowBlur=7; b.fillStyle=color; b.fillText(text,0,0);
    b.restore();
  }
  rect(0,500,1024,156,gradient(500,156,'#ab834b','#473832','#423b33','#876334'));
  lettering('GRAND',233,584,407,116,'#ffe9ae');
  lettering('LISBOA',792,584,405,116,'#ffe9ae');
  b.save(); b.translate(512,627);
  for (let i=-2;i<=2;i++) {
    b.save(); b.rotate(i*.52); b.beginPath(); b.moveTo(0,0);
    b.quadraticCurveTo(-29,-38,0,-111+Math.abs(i)*15);
    b.quadraticCurveTo(29,-38,0,0);
    b.fillStyle=i===0?'#f76339':'#af3323'; b.fill(); stroke('#ffdfa1',5); b.restore();
  }
  b.restore();
  rect(0,660,652,364,gradient(660,364,'#583832','#322e2a','#3b3230'));
  for (let x=10;x<652;x+=17) rect(x,660,3,364,'#8d796457');
  lettering('葡京酒店',326,731,541,103,'#ff5745');
  lettering('HOTEL',326,844,515,130,'#ffdf87');
  lettering('LISBOA',326,957,597,130,'#ffdf87');

  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  const skin = new T.MeshPhongMaterial({map,vertexColors:true,side:T.DoubleSide,
    shininess:44,specular:0x433524});
  // Reuse the game's haze and sky lookup. Keep reflections off the masonry and
  // keep lettering luminous on the shadowed side, without extra lights/passes.
  const haze = fan?.material.onBeforeCompile;
  skin.onBeforeCompile = shader => {
    if (haze) haze(shader);
    const reflection = shader.uniforms.skyView ? `
      if (vMapUv.x < .62 && vMapUv.y > .52) {
        vec3 N = inverseTransformDirection(normal, viewMatrix);
        vec3 R = reflect(normalize(cityRay), N);
        vec2 skyUV = vec2(atan(R.z,R.x)*.159155+.198, asin(clamp(R.y,-1.,1.))*.31831+.505);
        vec3 goldSky = texture2D(skyView, skyUV).rgb * vec3(1.25,.88,.48);
        outgoingLight += goldSky * diffuseColor.rgb * .72;
      }` : '';
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', reflection + `
      if (vMapUv.y < .51) outgoingLight += diffuseColor.rgb * 1.25;
      #include <opaque_fragment>`);
  };
  skin.customProgramCacheKey = () => 'lisboa-detail-' + !!haze;

  const group = new T.Group();
  group.name = name;
  const xyz=[], uv=[], rgb=[], indices=[], color=new T.Color();
  function quad(a,b,c,d,tint,slot=white,u=0,v=0,r=1,t=1) {
    const n=xyz.length/3, [x,y,w,h]=slot;
    color.setHex(tint);
    for (const p of [a,b,c,d]) {
      xyz.push(p.x,p.y,p.z);
      rgb.push(color.r,color.g,color.b);
    }
    const left=(x+w*u)/1024, right=(x+w*r)/1024;
    const bottom=1-(y+h*t)/1024, top=1-(y+h*v)/1024;
    uv.push(left,bottom,right,bottom,right,top,left,top);
    indices.push(n,n+1,n+2,n,n+2,n+3);
  }
  function finish(label) {
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
    g.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
    g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
    g.setIndex(indices); g.computeVertexNormals(); g.computeBoundingSphere();
    const mesh=new T.Mesh(g,skin);
    mesh.name=label; mesh.userData.skyline=true;
    mesh.matrixAutoUpdate=false;
    group.add(mesh);
    xyz.length=rgb.length=uv.length=indices.length=0;
  }
  const brass=0xe6ad51, glint=0xffe09a, bronze=0x86552d, ivory=0xffefd7;
  const mix=(a,b,v)=>a.clone().lerp(b,v);

  // Grand Lisboa. Each row gives centre height, tip height and the two radii.
  // Paired rows step inward under the next petal. The old flutes and pipes
  // stay inside this shell; the original elliptical podium remains exposed.
  const rows = [
    [58,58,18.6,17.5],[84,84,23,18.5],[106,106,34.5,20.3],[121,127,43,21],
    [131,149,54,22],[132,150,49,21.5],[145,167,55,23],[146,168,49,22],
    [160,183,53,23],[161,184,43.5,22],[176,200,49,21.4],
    [184,191,38,17.8],[193,196,30,13.2],[202,203,15,8],[209.8,209.8,1.4,1.4]
  ];
  const sides=48;
  function petal(j,i,offset=0) {
    const [h,tip,w,d]=rows[j], a=2*PI*i/sides, k=sin(a);
    const u=(w+offset)*k, v=(d+offset)*cos(a);
    return new T.Vector3(gx+.71*u+.704*v,h+(tip-h)*Math.abs(k)**2.6,gz-.704*u+.71*v);
  }
  const tones=[0xf9da90,0xf6e9c5,0xdeb36b,0xcda76d,0xf7d997,0xffedbc];
  for (let j=0;j<rows.length-1;j++) for (let i=0;i<sides;i++) {
    const a=petal(j,i), b=petal(j,i+1), d=petal(j+1,i), e=petal(j+1,i+1);
    if (j===4 || j===6 || j===8) {
      quad(a,b,e,d,bronze);
      continue;
    }
    const lip=j===3 || j===5 || j===7 || j===9;
    const tone=j>=10 ? 0xd6b884 : tones[(i+Math.floor(i/6))%6];
    const columns=j<2 || j>=12 ? 1 : 2;
    const u=(i*columns%8)/8;
    quad(a,b,e,d,tone,glass,u,0,u+columns/8,j===1?1:.75);
    // Creased brass fins follow the changing curvature all the way up the fan.
    if (i%3===0 && j<13) {
      const p=petal(j,i,.7), q=petal(j+1,i,.7);
      quad(petal(j,i-.10),p,q,petal(j+1,i-.10),bronze);
      quad(p,petal(j,i+.10),petal(j+1,i+.10),q,i%6?brass:glint);
    }
    if (lip || j===11) {
      const p=petal(j+1,i,.28), q=petal(j+1,i+1,.28);
      quad(mix(a,d,.92),mix(b,e,.92),q,p,glint);
      quad(p,q,e,d,brass);
    }
  }
  // Return the skirt towards the narrower waist. Close the top with a finial.
  for (let i=0;i<sides;i++) {
    quad(petal(0,i,-1.1),petal(0,i+1,-1.1),petal(0,i+1),petal(0,i),bronze);
    quad(petal(14,i),petal(14,i+1),petal(14,i+1,-1.32),petal(14,i,-1.32),glint);
  }
  // Follow the bowed top storey, with the emblem centred over the stem.
  const plaque=(k,t,o)=>mix(petal(9,k,o),petal(10,k,o),t);
  for (let i=-5;i<5;i++) {
    quad(plaque(i,.31,1.25),plaque(i+1,.31,1.25),plaque(i+1,.85,1.25),plaque(i,.85,1.25),
      0xffffff,grand,(i+5)/10,0,(i+6)/10,1);
    for (const t of [.31,.85]) {
      quad(plaque(i,t,.05),plaque(i+1,t,.05),plaque(i+1,t,1.25),plaque(i,t,1.25),brass);
    }
  }
  finish('Grand Lisboa • lotus');

  // Hotel Lisboa. Work in the surveyed world XZ plane and local elevations.
  const at=(a,r,h)=>new T.Vector3(hotelX+r*cos(a),pivot.y+h,hotelZ+r*sin(a));
  function course(r,h,R,H,tone,n=32) {
    for (let i=0;i<n;i++) {
      const a=-2*PI*i/n, f=-2*PI*(i+1)/n;
      quad(at(a,r,h),at(f,r,h),at(f,R,H),at(a,R,H),tone);
    }
  }
  // Build one continuous front across a run of bays. The window lies behind
  // the projecting archivolt, its inner reveal and the faceted stone piers.
  function arcade(path,lo,hi,floors) {
    const n=path.length-1, pitch=(hi-lo)/floors;
    for (let i=0;i<n;i++) {
      const [x,z]=path[i], [X,Z]=path[i+1], w=hypot(X-x,Z-z);
      const p=(u,h,o=0)=>new T.Vector3(x+(X-x)*u-(Z-z)*o/w,pivot.y+h,z+(Z-z)*u+(X-x)*o/w);
      quad(p(0,lo,.48),p(.065,lo,.28),p(.065,hi,.28),p(0,hi,.48),ivory);
      quad(p(.935,lo,.28),p(1,lo,.48),p(1,hi,.48),p(.935,hi,.28),0xdbc19a);
      quad(p(.065,lo),p(.065,lo,.28),p(.065,hi,.28),p(.065,hi),bronze);
      quad(p(.935,lo,.28),p(.935,lo),p(.935,hi),p(.935,hi,.28),bronze);
      for (let j=0;j<floors;j++) {
        const h=lo+j*pitch, top=h+pitch;
        quad(p(0,h),p(1,h),p(1,top),p(0,top),0xffffff,(i*5+j*3)%13===2?lit:arch);
        // The scalloped sill links successive arches into the diamond lattice.
        const rim=[[.5,.07],[.89,.22],[.89,.68],[.776,.857],[.5,.93],
          [.224,.857],[.11,.68],[.11,.22],[.5,.07]];
        const rimPoint=([u,v],k,d)=>p(.5+(u-.5)*k,h+pitch*(.5+(v-.5)*k),d);
        for (let k=1;k<rim.length;k++) {
          const a=rim[k-1], f=rim[k];
          const l=rimPoint(a,1,.24), r=rimPoint(f,1,.24);
          quad(l,r,rimPoint(f,1.11,.19),rimPoint(a,1.11,.19),ivory);
          quad(rimPoint(a,.96,0),rimPoint(f,.96,0),r,l,k===1||k===8?brass:0x9d7652);
        }
      }
      quad(p(0,hi,.56),p(1,hi,.56),p(1,hi+.32,.56),p(0,hi+.32,.56),ivory);
      quad(p(0,hi),p(1,hi),p(1,hi,.56),p(0,hi,.56),bronze);
    }
  }
  function arc(r,n,start=0,end=-2*PI) {
    return Array.from({length:n+1},(_,i)=>{
      const a=start+(end-start)*i/n;
      return [hotelX+r*cos(a),hotelZ+r*sin(a)];
    });
  }
  // Offset the first three faces of districtPlan way 4996, miter the corners
  // and cut the first run at the two intersections with the round pavilion.
  const wing=[[-1576.9,1065.9],[-1527.3,1037],[-1516.7,999.1],[-1551.2,942.8]];
  const normals=wing.slice(1).map(([x,z],i)=>{
    const dx=x-wing[i][0], dz=z-wing[i][1], w=hypot(dx,dz);
    return [-dz/w,dx/w];
  });
  const outer=wing.map(([x,z],i)=>{
    const [a,b]=normals[Math.max(i-1,0)], [u,v]=normals[Math.min(i,2)];
    const d=.75/(1+a*u+b*v);
    return [x+d*(a+u),z+d*(b+v)];
  });
  const [nx,nz]=normals[0], axis=Math.atan2(nz,nx), radius=18.45;
  const span=Math.acos(((outer[0][0]-hotelX)*nx+(outer[0][1]-hotelZ)*nz)/radius);
  const bow=arc(radius,8,axis+span,axis-span);
  const street=[];
  function run(a,b) {
    const dx=b[0]-a[0], dz=b[1]-a[1], n=Math.max(1,Math.round(hypot(dx,dz)/3.7));
    for (let i=0;i<n;i++) street.push([a[0]+dx*i/n,a[1]+dz*i/n]);
  }
  run(outer[0],bow[0]);
  street.push(...bow.slice(0,-1));
  run(bow[8],outer[1]); run(outer[1],outer[2]); run(outer[2],outer[3]);
  street.push(outer[3]);
  arcade(street,17.95,33.38,4);
  arcade(arc(radius,28),34,43.05,2);
  course(18.45,33.78,18.45,34,brass);
  course(18.55,43.37,18.85,43.91,brass);
  course(18.85,43.91,14.25,45.35,0x725041);
  arcade(arc(14.25,24),45.35,50.2,1);
  course(14.78,50.52,14.5,51.1,brass);
  course(14.5,51.1,12.9,51.45,ivory);
  // Copper dome, radial seams, clerestory, cupola and the original flagpole.
  const roof=[[12.9,51.45],[11.4,53.6],[8.2,55.18],[3.45,56.18]];
  for (let i=1;i<roof.length;i++) {
    const [r,h]=roof[i-1], [R,H]=roof[i];
    course(r,h,R,H,0x604943);
    for (let k=0;k<16;k++) {
      const a=PI*k/8;
      quad(at(a-.012,r+.04,h+.09),at(a+.012,r+.04,h+.09),at(a+.025,R+.04,H+.09),at(a-.025,R+.04,H+.09),brass);
    }
  }
  course(3.45,56.18,3.6,56.65,ivory,16);
  course(3.25,56.65,3.25,59,0x453530,16);
  for (let i=0;i<12;i++) {
    const a=i*PI/6;
    quad(at(a-.066,3.4,56.65),at(a+.066,3.4,56.65),at(a+.066,3.4,59),at(a-.066,3.4,59),ivory);
  }
  course(3.68,59,3.68,59.42,glint,16);
  course(3.68,59.42,2.3,60.87,0x795439,16);
  course(2.3,60.87,.35,61.74,brass,16);
  course(.38,62.32,.77,62.84,brass,8);
  course(.77,62.84,.12,63.64,glint,8);
  // The hotel's lettering faces the approach, not the rapidly turning apex.
  const approach=point(1820), face=Math.atan2(approach.z-hotelZ,approach.x-hotelX);
  const sign=(k,h,r)=>at(face+.665-1.33*k/12,r,h);
  for (let i=0;i<12;i++) {
    quad(sign(i,45.4,15.63),sign(i+1,45.4,15.63),sign(i+1,54.8,15.63),sign(i,54.8,15.63),
      0xffffff,hotel,i/12,0,(i+1)/12,1);
    for (const h of [45.26,54.8]) {
      quad(sign(i,h,15.67),sign(i+1,h,15.67),sign(i+1,h+.14,15.67),sign(i,h+.14,15.67),brass);
      quad(sign(i,h,15.67),sign(i+1,h,15.67),sign(i+1,h,14.9),sign(i,h,14.9),bronze);
    }
  }
  finish('Hotel Lisboa • arcade');
  scene.add(group);
  return group;
};
