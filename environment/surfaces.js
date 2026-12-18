// Poly Haven, CC0: polyhaven.com/a/{worn_asphalt,grey_plaster_02,rusty_painted_metal}.
// These scans are sampled as data. Their mean luminance is removed before
// modulation so the track's paint, glass and existing facade atlas keep their hue.
window.prepareGuiaSurfaces=async function(T){
 const scans={}
 const files={stoneScan:'worn_asphalt_Diffuse',stoneSlope:'worn_asphalt_nor_gl',stoneRough:'worn_asphalt_Rough',
  railScan:'rusty_painted_metal_Diffuse',limeScan:'grey_plaster_02_Diffuse',limeSlope:'grey_plaster_02_nor_gl'}
 const loader=new T.TextureLoader()
 await Promise.all(Object.entries(files).map(async ([key,name])=>{
  const map=await loader.loadAsync(`environment/scans/${name}.jpg`)
  map.wrapS=map.wrapT=T.RepeatWrapping;map.anisotropy=8
  scans[key]={value:map}
 }))
 function bind(shader,names){
  for(const key of names)shader.uniforms[key]=scans[key]
  shader.fragmentShader=`uniform sampler2D ${names.join(',')};\n`+shader.fragmentShader
 }
 function street(shader,walls,sunDir){
  shader.uniforms.trackSun={value:sunDir}
  shader.fragmentShader='uniform vec3 trackSun;\n'+shader.fragmentShader
  if(walls){
   bind(shader,['railScan'])
   shader.fragmentShader=shader.fragmentShader.replace('float horizontal=abs(fract(h/.337)-.5);',`
    float horizontal=abs(fract(h/.337)-.5);
    vec2 enamelUV=vec2(streetPaint.x*.322,h*.65);
    vec3 pigment=texture2D(railScan,enamelUV).rgb;
    float oxides=texture2D(railScan,enamelUV*vec2(.34,1.23)+.26).g;
    float ridge=1.-smoothstep(.009,.035,abs(horizontal-.238));
    float abrasion=clamp(.16+ridge*.68+hit*.28+scrape*.36,.0,1.);
    float loss=smoothstep(.12,.31,pigment.g+oxides*.25+abrasion*.19-.21);
    float chrome=loss*abrasion*fade;
    vec3 bare=mix(vec3(.098,.052,.024),vec3(.38,.34,.26),smoothstep(.16,.37,pigment.g));
    diffuseColor.rgb=mix(diffuseColor.rgb,bare,chrome);
    diffuseColor.rgb*=mix(1.,clamp(.58+pigment.r*.72+oxides*.32,.57,1.14),fade);
    diffuseColor.rgb+=vec3(.09,.077,.046)*ridge*(.32+.68*loss)*fade;
    // Dragged paint, exposed steel and paired fasteners at the post spacing.
    vec2 dragUV=vec2(streetPaint.x*.068,h*2.1+.018*sin(streetPaint.x*1.39));
    float scores=texture2D(railScan,dragUV).g;
    float wornRib=smoothstep(.12,.35,scores+.16*hit+.18*ridge-.08)*fade;
    float cut=smoothstep(.24,.45,scores+.32*ridge+.21*scrape)*wornRib;
    diffuseColor.rgb*=1.-wornRib*(.16+.47*hit+.13*scar);
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.34,.29,.2),cut*(.33+.56*ridge));
    vec2 stud=vec2((fract(streetPaint.x/2.+.5)-.5)*2.,(fract(h/.337)-.5)*.337);
    float aa=min(.04,fwidth(streetPaint.x)*.45+.001);
    float pin=(1.-smoothstep(.013,.019+aa,length(stud)))*fade;
    diffuseColor.rgb*=1.-.7*(1.-smoothstep(.014,.029+aa,length(stud+vec2(.004,.008))))*fade;
    diffuseColor.rgb+=vec3(.36,.31,.23)*pin*(.6+.4*sign(stud.y));
    localPolish=clamp(.13+chrome*.58+ridge*.49+cut*.43+pin,.0,1.);`)
   .replace('specularStrength*=.15;', 'specularStrength*=.16+localPolish*.81;')
   .replace('#include <opaque_fragment>', `
    if(trackUV.z<-.5&&trackUV.z> -2.2){
     vec3 railN=inverseTransformDirection(normal,viewMatrix);
     vec3 V=normalize(cameraPosition-xyzPos);
     vec3 reflectedRail=reflect(-V,railN);
     float horizonRail=smoothstep(-.13,.34,reflectedRail.y);
     float skyBand=pow(1.-abs(dot(railN,V)),3.);
     float flake=texture2D(railScan,vec2(streetPaint.x*.48,trackUV.z*2.3)).g;
     float reflectance=clamp(.37+localPolish*.8+1.65*(flake-.22),.14,1.);
     float bronze=pow(max(0.,dot(reflectedRail,trackSun)),24.)*(1.-airState.x);
     vec3 bounce=mix(vec3(.019,.017,.014),vec3(.21,.24,.29),horizonRail);
     bounce+=vec3(.64,.33,.094)*bronze;
     outgoingLight*=vec3(.94,.76,.66)*(.75+.47*reflectance);
     outgoingLight+=bounce*reflectance*(.1+.74*skyBand)*fade;
    }
    #include <opaque_fragment>` )
   return
  }
  bind(shader,['stoneScan','stoneSlope','stoneRough'])
  shader.fragmentShader=shader.fragmentShader.replace('float x=trackUV.x,y=trackUV.y;',`
   vec3 skyAccess=diffuseColor.rgb;
   float x=trackUV.x,y=trackUV.y;`)
  .replace('microSlope*=1.-.64*smoothstep(.045,.22,distanceAA);',`
   // Two world-space scan scales. Directional wear stays in road metres.
   vec2 scanUV=plan*.293;
   vec2 broadUV=rot*plan*.096;
   float gritFine=texture2D(stoneScan,scanUV).g;
   float gritBroad=texture2D(stoneScan,broadUV).g;
   float binder=texture2D(stoneRough,scanUV).r;
   vec2 scanN=texture2D(stoneSlope,scanUV).rg*2.-1.;
   float polishLine=abs(abs(across+.12*sin(m*.07))-.84);
   float passing=(1.-smoothstep(.067,.45,polishLine+.054*(gritBroad-.25)))*(.31+.69*braking);
   float dragDust=texture2D(stoneScan,vec2(x*.42,m*.034)).g;
   float baseVariation=clamp(.96+1.73*(gritBroad-.22)+.72*(dragDust-.22),.63,1.36);
   float stoneVariation=clamp(1.+(gritFine-.22)*3.4,.51,1.72);
   diffuseColor.rgb*=skyAccess*mix(1.,baseVariation*stoneVariation,fade*.88);
   // Paired lock-ups wander around the racing line. Use metres along the
   // track for drift, local pressure and abrasion, world space for aggregate.
   float deposit=0.;
   for(int k=0;k<7;k++){
    float pass=float(k)-3.;
    float phase=pass*4.17;
    float drift=pass*.395+.29*sin(.093*m+phase)+.13*sin(m*.192-phase*3.1);
    float axlePath=across+drift+.019*(gritFine-.22);
    float lateral=abs(axlePath)-.84;
    float pressure=smoothstep(-.42,.68,sin(m*(.097+pass*.013)+phase+sign(axlePath)*.66)+.32*sin(m*.323-phase));
    float strip=1.-smoothstep(.047,.126+dx,abs(lateral));
    float cord=texture2D(noiseMap,vec2(lateral*.37+phase,m*.0018)).r;
    deposit+=strip*pressure*(.12+.86*braking)*(.22+.87*cord)*min(1.,.17/max(dx,.001));
   }
   deposit=(1.-exp(-deposit*1.46))*fade;
   diffuseColor.rgb*=1.-.21*passing*fade;
   diffuseColor.rgb*=mix(vec3(1.),vec3(1.06,.99,.92),fade);
   float scanVariation=clamp(1.7*(gritBroad-.22)+2.1*(gritFine-.22)+.9*(dragDust-.22),-.32,.34);
   roadRough=clamp(roadRough+.61*(binder-.88)-.11*deposit+.16*scanVariation,.47,.98);
   roadF0+=.004+.007*passing;
   microSlope=microSlope*.88+scanN*.39*fade;
   microSlope*=1.-.69*smoothstep(.045,.22,distanceAA);`)
  .replace('microSlope*=1.-.44*paintMask-.65*metalCover;',`
   microSlope*=1.-.44*paintMask-.65*metalCover;
   diffuseColor.rgb*=1.-deposit*(.78-.19*scanVariation)*(1.-metalCover);
   localPolish=clamp(localPolish+.19*deposit,0.,1.);`)
  .replace('reflectedLight.directSpecular*=1.-facets*(1.-.24*wetLevel);',`
   float tarWet=texture2D(stoneScan,vec2(trackUV.x*.23,streetPaint.x*.064)).g;
   float pebbles=texture2D(stoneScan,xyzPos.xz*.19).g;
   float sparkle=smoothstep(.16,.36,tarWet*.65+pebbles*.35);
   float film=mix(.29+1.25*sparkle,1.,smoothstep(.42,.89,airState.w));
   vec3 eyeRoad=normalize(cameraPosition-xyzPos);
   vec3 reflectedRoad=reflect(-eyeRoad,inverseTransformDirection(normal,viewMatrix));
   float lowSun=pow(max(dot(trackSun,reflectedRoad),0.),23.);
   float grazingSun=(1.-smoothstep(.26,.65,trackSun.y))*(1.-airState.x);
   float specBreak=clamp(.34+4.2*(pebbles-.22)+2.5*(tarWet-.216)+.43*localPolish,.05,1.42);
   reflectedLight.directSpecular+=reflectedLight.directDiffuse*vec3(2.9,2.3,1.69)*lowSun*grazingSun*specBreak;
   reflectedLight.directSpecular*=mix(film,1.,metalCover)*(1.-facets*(1.-.24*wetLevel));`)
  .replace('reflection*=vec3(1.13,1.12,1.12);',`
   reflectivity*=mix(.17+.64*patches+.14*islands,1.,smoothstep(.4,.83,saturation));
   reflection*=vec3(1.13,1.12,1.12);`)
 }
 function wall(shader){
  bind(shader,['limeScan','limeSlope'])
  shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',`
   #include <normal_fragment_maps>
   vec3 masonryPoint=cameraPosition+cityRay;
   vec3 masonryNormal=inverseTransformDirection(normal,viewMatrix);
   vec3 tangentU=normalize(cross(vec3(0.,1.,0.),masonryNormal)+vec3(.00001,0.,0.));
   vec2 plasterUV=vec2(dot(masonryPoint,tangentU),masonryPoint.y)*.347;
   float masonryMask=(1.-smoothstep(.62,.96,abs(masonryNormal.y)))*(1.-smoothstep(24.,99.,length(cityRay)));
   masonryMask*=1.-smoothstep(.01,.116,diffuseColor.b-diffuseColor.r);
   vec2 surfaceSlope=texture2D(limeSlope,plasterUV).rg*2.-1.;
   vec3 relief=tangentU*surfaceSlope.x+vec3(0.,surfaceSlope.y,0.);
   normal=normalize(normal+mat3(viewMatrix)*relief*(.67*masonryMask));
   float plaster=texture2D(limeScan,plasterUV).g;
   float seepage=texture2D(limeScan,plasterUV*vec2(.58,.115)+.19).g;
   float reliefShade=clamp(1.+1.68*(plaster-.495)+2.17*(seepage-.495),.5,1.27);
   float limeRun=texture2D(limeScan,plasterUV*vec2(2.45,.073)+.12*plaster).r;
   float streaksWall=(1.-smoothstep(.36,.54,limeRun))*(1.-smoothstep(.4,.58,seepage));
   float brokenPaint=smoothstep(.515,.63,plaster+.21*(seepage-.49));
   vec3 staining=vec3(.93,.91,.86)*reliefShade*(1.-.56*streaksWall);
   staining=mix(staining,vec3(1.12,1.06,.995),brokenPaint*.53);
   diffuseColor.rgb*=mix(vec3(1.),staining,masonryMask);`)
 }
 return {street,wall}
}
