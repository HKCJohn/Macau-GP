// Classic script. Load before guia and call once after the street batches are built.
'use strict';
window.detailFort = function ({T, scene, point, angle, half}) {
  const {sin, cos, PI} = Math;
  const V = (x,y,z) => new T.Vector3(x,y,z);
  let seed = 12195;
  const random = () => (seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296;
  const pick = palette => palette[Math.floor(random()*palette.length)];

  // One opaque atlas for both sites. The lower left tile is lime plaster,
  // the right tile coarse granite. The rest of the surfaces sample white.
  const atlas = document.createElement('canvas');
  atlas.width = atlas.height = 1024;
  const ctx = atlas.getContext('2d');
  const rect = (x,y,w,h,c) => { ctx.fillStyle=c; ctx.fillRect(x,y,w,h); };
  rect(0,0,1024,1024,'#fff');
  const noise = ctx.createImageData(1024,512);
  const levels = [4,12,36,120].map(n => ({n, a:Float32Array.from({length:(n+1)**2},random)}));
  function sample({n,a},x,y) {
    const u=x*n/512, v=y*n/512, i=Math.floor(u), j=Math.floor(v), k=i+j*(n+1);
    return (a[k]*(1-u+i)+a[k+1]*(u-i))*(1-v+j)+(a[k+n+1]*(1-u+i)+a[k+n+2]*(u-i))*(v-j);
  }
  for(let y=0,k=0;y<512;y++) for(let x=0;x<1024;x++) {
    const rock=x>=512, u=x%512;
    const cloud=.4*sample(levels[0],u,y)+.28*sample(levels[1],u,y)+.2*sample(levels[2],u,y)+.12*sample(levels[3],u,y);
    const grit = random() + (rock ? sample(levels[3],u,y) : 0);
    const l = rock ? 135+88*cloud+44*grit : 202+62*cloud+15*grit;
    noise.data[k++]=l; noise.data[k++]=l; noise.data[k++]=l; noise.data[k++]=255;
  }
  ctx.putImageData(noise,0,512);
  const nameplate=[8,8,344,264], post=[368,8,336,222], grandPrix=[8,292,496,196], rule=[520,292,496,196];
  const dark='#191d24', chalk='#fff7df';
  ctx.textAlign='center'; ctx.textBaseline='middle';
  function label(str,x,y,size,width,c=dark,font='Arial, sans-serif') {
    ctx.font=`bold ${size}px ${font}`; ctx.fillStyle=c; ctx.fillText(str,x,y,width);
  }
  rect(...nameplate,'#dc907c');
  ctx.strokeStyle='#a56052'; ctx.lineWidth=3; ctx.strokeRect(16,16,328,240);
  ctx.shadowColor='#643f37'; ctx.shadowOffsetX=2; ctx.shadowOffsetY=3; ctx.shadowBlur=3;
  for(const [word,y,size] of [['QUARTEL',61,44],['DE',108,31],['S. FRANCISCO',156,45],['圣方济各兵营',218,40]])
    label(word,180,y,size,305,dark,'Georgia, serif');
  ctx.shadowColor='transparent';
  rect(...post,'#f4f1e9');
  label('MP 12',536,62,88,283); label('旗手站',536,136,53,262); label('FLAG MARSHAL POST',536,194,28,308);
  for(const [x,y] of [[381,21],[691,21],[381,217],[691,217]]) rect(x-3,y-3,6,6,'#8c8882');
  rect(...grandPrix,'#20222c'); rect(...rule,'#1c1e23');
  for(const x of [8,484,520,996]) rect(x,292,20,196,'#d9ac58');
  // The chequered ring narrows towards its open end.
  for(let j=0;j<4;j++) for(let i=0;i<24;i++) if((i+j)%2===0) {
    ctx.beginPath();
    for(const [k,r] of [[i,j],[i+1,j],[i+1,j+1],[i,j+1]]) {
      const a=-.48*PI-k*.069*PI, b=45+r*11;
      ctx.lineTo(179+cos(a)*b+sin(a)*17,390+sin(a)*b);
    }
    ctx.closePath(); ctx.fillStyle=chalk; ctx.fill();
  }
  for(const [i,str] of ['GRAND','PRIX','MACAU'].entries()) label(str,326,341+i*51,50,171,chalk,'Georgia, serif');
  label('禁止超车',768,333,51,390,chalk);
  label('PROIBIDA A ULTRAPASSAGEM',768,398,32,411,chalk);
  label('NO OVERTAKING',768,449,39,392,chalk);
  const tex = new T.CanvasTexture(atlas);
  tex.colorSpace=T.SRGBColorSpace; tex.anisotropy=8;
  const material = new T.MeshLambertMaterial({map:tex,vertexColors:true,side:T.DoubleSide});

  // Seamless packed relief. Red drives Three's physical bump mapping, green
  // holds low frequency lime wash, blue mineral flecks, alpha aggregate.
  function masonryMaterial() {
    const n=512, bytes=new Uint8ClampedArray(n*n*4);
    let state=3189;
    const rnd=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
    const layers=[4,8,16,32,64,128,256].map(size=>{
      const field=Float32Array.from({length:size*size},rnd), mask=size-1;
      return (x,y)=>{
        const u=x*size/n,v=y*size/n,i=u|0,j=v|0;
        const a=j*size,b=((j+1)&mask)*size,k=(i+1)&mask;
        const f=(u-i)**2*(3-2*(u-i)),g=(v-j)**2*(3-2*(v-j));
        return ((1-f)*field[a+i]+f*field[a+k])*(1-g)+((1-f)*field[b+i]+f*field[b+k])*g;
      };
    });
    for(let y=0,k=0;y<n;y++) for(let x=0;x<n;x++) {
      const wash=.49*layers[0](x,y)+.31*layers[1](x,y)+.2*layers[2](x,y);
      const grit=.45*layers[3](x,y)+.32*layers[4](x,y)+.23*layers[5](x,y);
      const sand=.56*layers[6](x,y)+.44*rnd();
      bytes[k++]=255*(.46*grit+.54*sand)-(sand<.18?55:0);
      bytes[k++]=128+370*(wash-.5); bytes[k++]=128+370*(grit-.5); bytes[k++]=255*sand;
    }
    const relief=new T.DataTexture(new Uint8Array(bytes.buffer),n,n);
    relief.wrapS=relief.wrapT=T.RepeatWrapping;
    relief.generateMipmaps=true; relief.minFilter=T.LinearMipmapLinearFilter;
    relief.magFilter=T.LinearFilter; relief.anisotropy=4; relief.needsUpdate=true;
    const mat=new T.MeshStandardMaterial({map:tex,vertexColors:true,side:T.DoubleSide,
      roughness:.84,metalness:0,bumpMap:relief,bumpScale:.0028});
    mat.onBeforeCompile=shader=>{
      shader.vertexShader='attribute float finishKind; varying vec4 vFort;\n'+shader.vertexShader.replace('#include <uv_vertex>',`
        #include <uv_vertex>
        vFort=vec4(position,finishKind);
        vec3 axis=abs(normal);
        vec2 plane=axis.z>.6?position.xy:(axis.x>.6?position.zy:position.xz);
        vBumpMapUv=plane*.82;
      `);
      shader.fragmentShader='varying vec4 vFort;\n'+shader.fragmentShader
        .replace('#include <roughnessmap_fragment>',`
          #include <roughnessmap_fragment>
          vec2 p=vFort.xy;
          float kind=vFort.w;
          vec4 grain=texture2D(bumpMap,vBumpMapUv);
          vec4 patchy=texture2D(bumpMap,p*.083+vec2(.31,.14));
          vec4 run=texture2D(bumpMap,p*vec2(.94,.079)+.018*patchy.g);
          float pits=1.-smoothstep(.09,.28,grain.a);
          float reliefWeight=0.;
          if(kind>.5 && kind<2.5){
            bool paint=kind<1.5;
            float ax=abs(p.x),level=p.y-sign(p.x)*1.08;
            float y=level>4.56?level-4.56:level;
            float eave=level>4.56?4.32:4.56;
            float spring=level>4.56?2.96:3.21;
            float bx=abs(mod(ax-3.22,4.004)-2.002);
            float dist=length(vec2(bx,max(0.,y-spring)))-(level>4.56?.875:.91);
            float lip=max(0.,eave-y);
            float dirt=.48*patchy.g+.32*patchy.b+.20*grain.g;
            float rain=smoothstep(.47,.83,.61*run.g+.24*run.b+.15*grain.g);
            float speck=.2*(grain.b-.5)+.24*(grain.a-.5)-.33*pits;
            float occlusion=0.;
            if(ax>3.22 && ax<23.25){
              float air=exp(-max(0.,dist)*10.)*smoothstep(.27,.5,y);
              float streak=exp(-abs(bx-.85)*8.)*(1.-smoothstep(.37,.52,y));
              float base=1.-smoothstep(.36,1.9,p.y-p.x*.103+.54*(dirt-.5));
              occlusion=.31*exp(-lip*6.)+.14*exp(-lip*1.9)*rain;
              occlusion+=.29*exp(-(ax-3.22)*4.6)+.22*exp(-(23.25-ax)*5.);
              occlusion+=.30*air+.18*base+.16*streak;
              occlusion+=rain*(.16*exp(-lip*.83)+.19*base+.16*streak);
            } else if(ax<=3.22){
              float arc=length(vec2(ax,max(0.,p.y-3.02)))-1.895;
              occlusion=.26*exp(-abs(arc)*8.)+.23*exp(-abs(p.y-5.01)*4.);
              occlusion+=.22*exp(-abs(ax-2.1)*7.)+.13*rain;
            }
            float chalk=smoothstep(.66,.84,.59*dirt+.29*grain.b+.12*grain.a);
            float crust=1.-smoothstep(.18,.36,.56*dirt+.22*run.g+.22*grain.b);
            diffuseColor.rgb*=1.+(dirt-.5)*.43+speck+(patchy.b-.5)*.15;
            diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.96,.756,.516),chalk*(paint?.33:.14));
            diffuseColor.rgb*=vec3(1.,.995,.98)-vec3(.21,.23,.22)*crust;
            diffuseColor.rgb*=1.-min(.66,occlusion)*(paint?1.:.64);
            roughnessFactor=clamp(.87+.19*(grain.b-.5)-.11*crust,.64,1.);
            reliefWeight=paint?.88:1.;
          } else if(kind>2.5 && kind<3.5){
            float fiber=texture2D(bumpMap,p*vec2(2.41,.12)).b;
            diffuseColor.rgb*=.78+.38*fiber+.11*grain.a;
            roughnessFactor=.59; reliefWeight=.32;
          } else if(kind>3.5){
            roughnessFactor=.26;
            diffuseColor.rgb*=.89+.24*patchy.b;
          }
        `).replace('#include <normal_fragment_maps>',`
          vec3 unbumped=normal;
          #include <normal_fragment_maps>
          normal=normalize(mix(unbumped,normal,reliefWeight));
        `).replace('#include <emissivemap_fragment>',`
          #include <emissivemap_fragment>
          // Warm bounce inside the jambs, with a cool sky glint on the glass.
          totalEmissiveRadiance+=diffuseColor.rgb*vec3(.108,.072,.043);
          if(kind>3.5) totalEmissiveRadiance+=vec3(.034,.045,.052)*(.75+.6*patchy.g);
        `);
    };
    return mat;
  }

  // Local x follows the approach, y is vertical, +z points to driver's right.
  // Keep vertices local so even the thin grille bars retain precision.
  function site(station,side,name) {
    const origin=point(station,side*half(station)), a=angle(station), cs=cos(a), sn=sin(a);
    const pos=[],rgb=[],uv=[],index=[],finishKinds=[], tint=new T.Color();
    const masonry=station===2191;
    function local(p) {
      const dx=p.x-origin.x, dz=p.z-origin.z;
      return V(sn*dx-cs*dz,p.y-origin.y,cs*dx+sn*dz);
    }
    function face(points,color,tile,u0=0,u1=1) {
      const start=pos.length/3;
      tint.setHex(color);
      if(masonry) {
        const kind=tile==='wood'?3:tile==='glass'?4:tile==='plaster'?1:
          tile==='lime'||tile==='stone'||color===0xffedd0?2:0;
        for(let i=0;i<points.length;i++) finishKinds.push(kind);
        // World-scale mapping in the shader keeps adjacent bays continuous.
        if(typeof tile==='string') tile=null;
      }
      if(tile==='stone') tile=[520+random()*240,520+random()*240,230,224];
      if(tile==='lime') tile=[7+random()*44,521+random()*48,437,437];
      const [x,y,w,h]=tile||[850,90,0,0];
      for(let i=0;i<points.length;i++) {
        const p=points[i]; pos.push(p.x,p.y,p.z); rgb.push(tint.r,tint.g,tint.b);
        if(tile && points.length>4) {
          const a=-PI/2+(i-.5)*2*PI/points.length;
          uv.push((x+w*(.5+.5*cos(a)))/1024,1-(y+h*(.5-.5*sin(a)))/1024);
        } else uv.push((x+w*(i===0||i===3?u0:u1))/1024,1-(y+h*(i<2?1:0))/1024);
        if(i>1) index.push(start,start+i-1,start+i);
      }
    }
    function prism(front,back,color,tile) {
      face(front,color,tile); face(back,color,tile);
      for(let i=0;i<front.length;i++) {
        const j=(i+1)%front.length;
        face([front[i],front[j],back[j],back[i]],color,tile);
      }
    }
    function box(x,y,z,w,h,d,c,tile) {
      const end=r=>[V(x-w/2,y-h/2,r),V(x+w/2,y-h/2,r),V(x+w/2,y+h/2,r),V(x-w/2,y+h/2,r)];
      prism(end(z+d/2),end(z-d/2),c,tile);
    }
    function rod(p,q,r,color,r2=r,n=6) {
      const axis=q.clone().sub(p).normalize();
      const u=V(0,0,1).cross(axis);
      if(u.lengthSq()<.001) u.set(1,0,0); else u.normalize();
      const v=axis.clone().cross(u);
      const ring=(m,radius)=>Array.from({length:n},(_,i)=>{
        const t=i*2*PI/n;
        return m.clone().addScaledVector(u,radius*cos(t)).addScaledVector(v,radius*sin(t));
      });
      prism(ring(p,r),ring(q,r2),color);
    }
    function finish() {
      const geometry=new T.BufferGeometry();
      geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
      geometry.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
      geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
      geometry.setIndex(index); geometry.computeVertexNormals(); geometry.computeBoundingSphere();
      if(masonry) geometry.setAttribute('finishKind',new T.Uint8BufferAttribute(finishKinds,1));
      const mesh=new T.Mesh(geometry,masonry?masonryMaterial():material);
      mesh.castShadow=masonry;
      mesh.name=name; mesh.position.copy(origin); mesh.rotation.y=PI/2-a;
      mesh.receiveShadow=true; mesh.updateMatrix(); mesh.matrixAutoUpdate=false;
      scene.add(mesh);
    }
    return {local,face,prism,box,rod,finish};
  }

  // São Francisco: two level terraces flanking a taller projecting gatehouse.
  function barracks() {
    const {local,face,prism,box,rod,finish}=site(2191,-1,'São Francisco · Quartel');
    const rose=0xf8a177, shell=0xffedd0, iron=0x47413a, bronze=0x95734c;
    const stones=[0xe7d6bc,0xeedfc9,0xf6e6cf,0xd9c9b4,0xe7d4bf];
    const front=-2.55, rear=-7.15, extent=23.24;
    const field=(a,b,y0,y1,z,c,tile=c===rose?'plaster':'lime')=>face([V(a,y0,z),V(b,y0,z),V(b,y1,z),V(a,y1,z)],c,tile);
    // Rusticated joints, with a bevel catching light along each stone arris.
    function ashlar(x,y,z,w,h,d,c) {
      const section=(f,t)=>[V(x-w/2+t,y-h/2+t,f),V(x+w/2-t,y-h/2+t,f),
        V(x+w/2-t,y+h/2-t,f),V(x-w/2+t,y+h/2-t,f)];
      const bevel=Math.min(.023,d*.35);
      prism(section(z-bevel,0),section(z-d,0),0xa48c74,'lime');
      const a=section(z-bevel,0),b=section(z,bevel);
      face(b,c,'lime');
      for(let i=0;i<4;i++) face([a[i],a[(i+1)%4],b[(i+1)%4],b[i]],i===0?0xbca690:c,'lime');
    }
    const relief=(xy,z,depth,c)=>prism(xy.map(([x,y])=>V(x,y,z)),xy.map(([x,y])=>V(x,y,z-depth)),c,'lime');
    // Arched openings have cut-out spandrels and a separate intrados. The
    // stonework projects towards the viewer, the timber and glass sit behind it.
    function arch(x,z,w,low,bottom,spring,top,r,gate=false) {
      const c=gate?0xd5c1ac:rose, trim=gate?.38:.207, count=gate?17:11;
      const depth=gate?1.04:.255, glass=z-depth, rim=z+(gate?.22:.12);
      const arc=(t,radius,h)=>V(x+radius*cos(t),spring+radius*sin(t),h);
      const reveal=gate?0x7f6b58:0x8c7765;
      for(const s of [-1,1]) {
        const inner=x+s*r;
        field(inner,x+s*w,low,top,z,c);
        face([V(inner,bottom,z),V(inner,spring,z),V(inner,spring,glass),V(inner,bottom,glass)],reveal);
        const rows=gate?7:4;
        for(let j=0;j<rows;j++) {
          const h=(spring-bottom)/rows;
          ashlar(inner+s*trim/2,bottom+(j+.5)*h,rim+.007*sin(j*3.7+x),trim,h-.012,rim-z+.023,pick(stones));
          if(gate) box(inner-s*.014,bottom+(j+.5)*h,z-depth*.48,.043,h-.017,depth*.95,0xad947a,'lime');
        }
        box(inner+s*trim/2,spring-.04,rim-.018,trim+.111,.13,.144,shell);
      }
      field(x-r,x+r,low,bottom,z,c);
      field(x-r,x+r,bottom,spring,glass,gate?0x583926:pick([0x546367,0x524f44,0x74654f]),gate?'wood':'glass');
      for(let i=0;i<count;i++) {
        const a=i*PI/count,b=(i+1)*PI/count;
        const p=arc(a,r,z),q=arc(b,r,z),u=arc(a,r,glass),v=arc(b,r,glass);
        face([p,q,V(q.x,top,z),V(p.x,top,z)],c,c===rose?'plaster':'lime');
        face([p,q,v,u],reveal,'lime'); face([V(x,spring,glass),u,v],0x586161,'glass');
        face([arc(a,r-.057,glass+.052),arc(b,r-.057,glass+.052),arc(b,r,glass+.052),arc(a,r,glass+.052)],iron);
        if(gate) {
          face([arc(a+.005,r-.013,z),arc(b-.005,r-.013,z),arc(b-.005,r-.013,glass+.08),arc(a+.005,r-.013,glass+.08)],pick(stones),'lime');
          face([arc(a,r+.395,z+.11),arc(b,r+.395,z+.11),arc(b,r+.462,z+.11),arc(a,r+.462,z+.11)],shell,'lime');
        }
        const keystone=i===(count-1)/2, R=r+trim+(keystone?.088:0);
        const slice=h=>[arc(a+.006,r,h),arc(a+.006,R,h),arc(b-.006,R,h),arc(b-.006,r,h)];
        prism(slice(rim+(keystone?.072:0)),slice(z-.012),keystone?shell:pick(stones),'lime');
        if(i && (gate||i%2)) rod(V(x,spring,glass+.042),arc(a,r,glass+.042),.018,iron,.018,4);
      }
      const height=spring-bottom, mid=(spring+bottom)/2;
      box(x,spring,glass+.045,r*2,.091,.078,iron);
      box(x,bottom-.048,z-.035,r*2+trim*2+.14,.138,depth+.37,gate?0x9e8d78:shell);
      if(gate) {
        for(const s of [-1,1]) {
          for(let i=0;i<7;i++) box(x+s*(i+.5)*r/7,mid,glass+.035,r/7-.011,height,.055,i%2?0x76503a:0x69432e,'wood');
          for(const f of [.27,.72]) {
            const u=x+s*r*.5, v=bottom+height*f;
            for(const t of [-1,1]) {
              box(u+t*.534,v,glass+.088,.058,.91,.057,0x966443,'wood');
              box(u,v+t*.461,glass+.088,1.114,.064,.057,0x936043,'wood');
            }
          }
          for(const f of [.1,.5,.9]) for(let i=1;i<=4;i++) {
            const u=x+s*r*i/5, v=bottom+height*f;
            rod(V(u,v,glass+.115),V(u,v,glass+.155),.036,bronze,.022);
          }
          for(let h of [bottom+.31,mid,spring-.28]) box(x+s*r/2,h,glass+.088,r-.04,.125,.061,iron);
          box(x+s*.17,mid+.16,glass+.149,.087,.27,.085,0xbf9b54);
        }
        box(x,mid,glass+.083,.085,height,.119,iron);
      } else {
        for(const s of [-1,1]) {
          const sx=x+s*r*.755, width=r*.48;
          box(sx,mid,glass+.048,width,height,.085,0x3c4339,'wood');
          for(const t of [-1,1]) box(sx+t*width*.47,mid,glass+.13,.041,height,.092,0x655f4b,'wood');
          const leaves=Math.round(height/.087), pitch=height/leaves;
          for(let j=0;j<leaves;j++) {
            const y=bottom+pitch*j, a=sx-width*.43,b=sx+width*.43;
            const left=V(a,y+.015,glass+.164), right=V(b,y+.015,glass+.164);
            face([left,right,V(b,y+pitch,glass+.098),V(a,y+pitch,glass+.098)],j%3?0x656754:0x5c6152,'wood');
            face([left,right,V(b,y+.004,glass+.163),V(a,y+.004,glass+.163)],0x867a60);
          }
          for(const f of [.065,.495,.932]) box(sx,bottom+height*f,glass+.173,width,.055,.043,0x464b40,'wood');
        }
        box(x,mid,glass+.05,.055,height,.065,iron);
        for(const f of [.33,.67]) box(x,bottom+height*f,glass+.05,r*1.19,.041,.062,iron);
      }
    }
    function cornice(x,z,w,y) {
      for(const [dy,h,d,c] of [[-.235,.041,.071,0xaf7154],[-.16,.124,.089,0xc38a70],[-.105,.034,.147,0x9a755c],[-.06,.068,.165,0xdfc7ac],[.04,.125,.25,shell],[.102,.027,.26,0xaa9477],[.139,.055,.33,0xe2c6a1],[.181,.034,.359,shell]])
        box(x,y+dy,z+d*.45,w+.045,h,d,c,'lime');
      const blocks=Math.ceil(w/1.34);
      for(let i=0;i<blocks;i++) ashlar(x-w/2+(i+.5)*w/blocks,y+.038,z+.267,w/blocks-.012,.119,.048,pick(stones));
    }
    for(const s of [-1,1]) {
      const span=extent-3.22, x=s*(3.22+span/2), e=s*extent;
      const floor=s*1.08, split=floor+4.56, high=floor+9.03;
      box(x,(high-3.6)/2,(rear+front-.51)/2,span,high+3.6,front-.51-rear,0xcc7868,'lime');
      for(const end of [s*3.22,e]) box(end,(high-3.6)/2,front-.29,.054,high+3.6,.58,rose,'lime');
      for(let k=0;k<5;k++) {
        const bx=s*(3.22+span*(k+.5)/5);
        arch(bx,front,span/10,-3.6,floor+.46,floor+3.21,split,.703);
        arch(bx,front,span/10,split,split+.37,split+2.96,high,.668);
      }
      cornice(x,front,span,split); cornice(x,front,span,high-.15);
      box(x,floor+.09,front+.054,span,.46,.134,0xaf7565,'lime');
      for(let i=0;i<26;i++) {
        const y=high-(i+.5)*.46;
        box(e-s*.245,y,front+.071,i%2?.48:.641,.446,.188,pick(stones),'lime');
      }
      // Hipped tile roof with stepped horizontal courses and a ridge cap.
      const ridge=(rear+front)/2;
      for(const side of [-1,1]) {
        for(let row=0;row<9;row++) {
          const edge=(sign,j)=>V(x+sign*(span/2-1.03+j*.14),high+.98-j*.102,ridge+side*j*.302);
          const p=edge(-1,row), q=edge(1,row), u=edge(1,row+1), v=edge(-1,row+1);
          face([v,u,q,p],pick([0xb56045,0xbe6846,0xa95940]),'lime');
          face([v,u,V(u.x,u.y-.042,u.z),V(v.x,v.y-.042,v.z)],0x874532);
        }
      }
      for(const sign of [-1,1]) {
        const tip=V(x+sign*(span/2-1.03),high+.98,ridge);
        face([tip,V(x+sign*(span/2+.23),high+.062,ridge-2.718),V(x+sign*(span/2+.23),high+.062,ridge+2.718)],0xaf5e42,'lime');
      }
      box(x,high+.97,ridge,span-1.9,.172,.224,0xcb7752);
      // Wall-mounted lanterns, stepped bracket, tapered glass and metal hood.
      for(const at of [3.82,15.35]) {
        const t=s*at, y=split-.17;
        box(t,y-.45,front+.31,.066,1.31,.065,iron);
        box(t,y-.09,front+.43,.073,.066,.86,iron);
        rod(V(t,y-.52,front+.31),V(t,y-.1,front+.83),.029,iron);
        const lamp=(dy,r,dh,r2,color)=>rod(V(t,y+dy,front+.81),V(t,y+dy+dh,front+.81),r,color,r2,4);
        lamp(0,.093,.14,.223,iron); lamp(.14,.161,.426,.245,0xffd68c);
        lamp(.566,.327,.193,.052,iron); lamp(.759,.054,.105,.022,bronze);
        for(let j=0;j<4;j++) rod(V(t+.16*cos(j*PI/2),y+.14,front+.81+.16*sin(j*PI/2)),V(t+.245*cos(j*PI/2),y+.566,front+.81+.245*sin(j*PI/2)),.019,iron);
      }
    }
    const z=front+.87;
    box(0,4.05,(rear+z-1.28)/2,6.43,12.86,z-1.28-rear,rose,'lime');
    arch(0,z,3.22,-2.38,.03,3.02,5.1,1.515,true);
    arch(0,z,3.22,5.1,5.53,8.25,10.48,1.014);
    for(const s of [-1,1]) {
      box(s*3.18,4.05,z-.655,.115,12.86,1.325,0xd5bca5,'lime');
      for(let i=0;i<25;i++) {
        const y=-1.625+i*.49;
        ashlar(s*2.644,y,z+.248+(i%2)*.011,i%2?1.021:1.116,.477,.323,pick(stones));
      }
      for(let h of [.38,5.08,10.18]) box(s*2.65,h,z+.176,1.227,.244,.532,shell);
      for(let i=0;i<9;i++) box(s*1.989,.27+i*.563,z+.039,.36,.539,.097,pick(stones),'lime');
    }
    cornice(0,z,6.54,5.1); cornice(0,z,6.62,10.41);
    // Stone balcony and recessed fanlight underneath the pediment.
    box(0,5.35,z+.32,3.92,.177,.91,shell);
    for(let j=-9;j<=9;j++) box(j*.195,5.88,z+.726,.033,.9,.037,iron);
    for(const h of [5.53,6.19,6.32]) box(0,h,z+.726,3.65,.054,.062,iron);
    for(const s of [-1,1]) box(s*1.793,5.87,z+.375,.046,.897,.735,iron);
    relief([[-3.27,10.48],[3.27,10.48],[0,13.11]],z+.093,3.14,rose);
    for(const s of [-1,1]) {
      for(const [y,h,f,color] of [[10.42,.238,.4,shell],[10.22,.133,.25,0xc5aa8b]])
        relief([[0,y+2.68],[3.45*s,y],[3.45*s,y+h],[0,y+2.68+h]],z+f,.48,color);
    }
    for(const [r,d,c] of [[.622,.195,0xb8937c],[.579,.255,shell],[.444,.298,0x997961],[.401,.34,0xded2b9]])
      rod(V(0,11.42,z+.098),V(0,11.42,z+d),r,c,r,24);
    relief([[-.225,11.62],[.225,11.62],[.176,11.332],[0,11.175],[-.176,11.332]],z+.391,.089,0x975549);
    box(0,11.441,z+.408,.064,.245,.04,shell); box(0,11.48,z+.409,.215,.065,.041,shell);
    box(0,13.325,z+.13,.219,.41,.292,shell);
    box(-11.23,1.99,front+.063,2.056,1.62,.155,0xb97667);
    face([V(-12.235,1.202,front+.144),V(-10.225,1.202,front+.144),V(-10.225,2.778,front+.144),V(-12.235,2.778,front+.144)],0xffffff,nameplate);
    // Close the sloped verge to the plinth without extending onto the race deck.
    const kerb=(j,u)=>local(point(j,-half(j)-u,.042));
    for(let j=2167;j<2215;j++) face([kerb(j,.21),kerb(j+1,.21),kerb(j+1,3.26),kerb(j,3.26)],0xa69583,'stone');
    finish();
  }

  function melco() {
    const {local,face,prism,box,rod,finish}=site(4680,1,'Melco · MP 12');
    const granite=[0xa59884,0x948b79,0x95816c,0x796e5d,0xa69a8c,0x867966];
    const iron=0x4b5052, rail=0xd6d4bf;
    // Keep the retaining wall on the island. The inner kerb only advances
    // ~20 cm per route sample at the apex, so lay the blocks by arc length.
    const edge=[],length=[0];
    for(let i=4674;i<=4707;i++) {
      const p=local(point(i,half(i)+.36));
      if(edge.length) length.push(length.at(-1)+edge.at(-1).distanceTo(p));
      edge.push(p);
    }
    const total=length.at(-1);
    function wallAt(d,y,offset=0) {
      let j=1;
      while(j<length.length-1 && length[j]<d) j++;
      const t=(d-length[j-1])/(length[j]-length[j-1]);
      const p=edge[j-1].clone().lerp(edge[j],t), a=angle(4673+j+t)-angle(4680);
      p.x-=offset*sin(a); p.z+=offset*cos(a); p.y=y;
      return p;
    }
    const top=1.13;
    for(let j=1;j<length.length;j++) {
      const a=length[j-1], b=length[j];
      face([wallAt(a,-2.47),wallAt(b,-2.47),wallAt(b,top),wallAt(a,top)],0x4e493e,'stone');
      face([wallAt(a,top),wallAt(b,top),V(.3,top,1.55)],0x857d6a,'stone');
    }
    for(let row=0;row<10;row++) {
      const cap=row===0, high=top-row*.349, low=high-.329;
      let d=0;
      while(d<total-.03) {
        let end=Math.min(total,d+.43+random()*.47);
        if(total-end<.25) end=total;
        const r=cap?-.151:-.068-random()*.059;
        const l=d+.009, h=end-.009, b=.024+random()*.048;
        const corners=[[l+b,low],[h-b,low],[h,low+b],[h,high-b],[h-b,high],[l+b,high],[l,high-b],[l,low+b]];
        const outer=corners.map(([x,y])=>wallAt(x,y,r+.02*random()));
        const inner=corners.map(([x,y])=>wallAt(x,y,.045));
        prism(outer,inner,cap?0xb4a997:pick(granite),'stone'); d=end;
      }
    }
    // Three open sides and signs for both legs and a low reverse camera.
    const cx=.86, cz=1.55, deck=top+.1, roof=deck+2.34;
    box(cx,top+.05,cz,2.05,.145,1.825,0x888678);
    for(const s of [-1,1]) for(const t of [-1,1]) {
      box(cx+s*.89,deck+1.15,cz+t*.759,.089,2.37,.093,rail);
      box(cx+s*.89,deck+.133,cz+t*.759,.133,.266,.133,iron);
    }
    box(cx,roof,cz,2.32,.11,2.024,iron);
    box(cx,roof+.076,cz,2.373,.071,2.09,0xe8e3d6);
    for(let j=-6;j<=6;j++) box(cx+j*.179,roof+.132,cz,.052,.055,2.083,0x9ca6a9);
    box(cx-.884,deck+.535,cz,.091,1.07,1.525,0x707775);
    for(const t of [-1,1]) {
      for(let y of [.145,.982]) box(cx,deck+y,cz+t*.759,1.783,.07,.07,rail);
      box(cx,deck+.542,cz+t*.765,1.7,.923,.061,iron);
      const sign=(s,h)=>V(cx+t*s*.82,deck+h,cz+t*.803);
      face([sign(-1,.094),sign(1,.094),sign(1,.99),sign(-1,.99)],0xffffff,post);
    }
    box(cx+.899,deck+.544,cz,.074,.999,1.601,iron);
    const endSign=(s,h)=>V(cx+.94,deck+h,cz-s*.778);
    face([endSign(-1,.075),endSign(1,.075),endSign(1,1.02),endSign(-1,1.02)],0xffffff,post);
    // Marshal in orange overalls, reflective bands, white helmet and ear defenders.
    const orange=0xf65b15, navy=0x22262c;
    const body=(x,h,z)=>V(cx+x,deck+h,cz+z);
    for(const t of [-1,1]) rod(body(.22,.02,t*.134),body(.22,.9,t*.108),.104,navy,.116);
    rod(body(.21,.78,0),body(.28,1.405,0),.202,orange,.259,9);
    rod(body(.256,1.146,0),body(.263,1.212,0),.242,0xece5b7,.248,9);
    rod(body(.276,1.363,0),body(.33,1.619,0),.109,0xb17452,.145,9);
    rod(body(.32,1.59,0),body(.33,1.726,0),.178,rail,.114,10);
    rod(body(.369,1.579,0),body(.369,1.605,0),.205,0xf4ece1,.205,10);
    box(cx+.446,deck+1.536,cz,.069,.064,.216,navy);
    for(const t of [-1,1]) {
      box(cx+.317,deck+1.55,cz+t*.135,.121,.158,.052,navy);
      const elbow=body(.495,1.096,t*.241), hand=body(.908,1.11,t*.183);
      rod(body(.248,1.354,t*.188),elbow,.113,orange,.097);
      rod(elbow,hand,.098,orange,.071);
      rod(hand,body(1.031,1.103,t*.164),.075,navy,.069);
    }
    // Folded fabric hangs from the handrail towards the nose of the island.
    const flag=(u,v)=>body(1+1.36*u,1.14-.035*u-v*(.79+.081*sin(4*u)),.16+.126*sin(7*u+v)+.049*cos(15*u-2*v));
    rod(body(.76,1.126,.175),body(2.39,1.112,.175),.025,0xcdb089);
    for(let i=0;i<14;i++) for(let j=0;j<4;j++) {
      const u=i/14,v=j/4;
      face([flag(u,v),flag(u+1/14,v),flag(u+1/14,v+.25),flag(u,v+.25)],0x059456);
    }
    // Replace the two central fence prints with a pair of arc-following boards.
    for(const [start,tile] of [[4688,grandPrix],[4692,rule]]) {
      const board=(t,h,extra=0)=>{
        const i=start+.095+3.81*t;
        return local(point(i,-half(i)-.17-extra,h));
      };
      for(let j=0;j<24;j++) {
        const l=j/24, r=(j+1)/24;
        face([board(l,1.135),board(r,1.135),board(r,2.47),board(l,2.47)],0xd9d6cb,tile,l,r);
        for(const h of [1.119,2.487]) face([board(l,h-.023),board(r,h-.023),board(r,h+.023),board(l,h+.023)],iron);
      }
    }
    finish();
  }
  barracks(); melco();
};
