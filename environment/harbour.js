// Classic script. Run after the pit buildings, grandstands and waterfront exist.
window.detailHarbour = function ({T, scene, point, angle, half}) {
  const {sin, cos, PI} = Math;
  const V = (x, y, z) => new T.Vector3(x, y, z);
  const steel = 0x56616b, ink = 0x202937, zinc = 0xa5b1af, ivory = 0xe2dfcd;
  const colours = new Map();
  const metal = new T.MeshPhongMaterial({vertexColors: true, side: T.DoubleSide,
    shininess: 28, specular: 0x292826});

  // One indexed batch per sight line. Keep independent normals at folded edges.
  function batch(name, material = metal) {
    const xyz = [], rgb = [], indices = [];
    function quad(a, b, c, d, tint, low = 1, high = low) {
      const i = xyz.length / 3;
      if (!colours.has(tint)) colours.set(tint, new T.Color(tint));
      const {r, g, b: blue} = colours.get(tint);
      xyz.push(a.x,a.y,a.z, b.x,b.y,b.z, c.x,c.y,c.z, d.x,d.y,d.z);
      rgb.push(r*low,g*low,blue*low, r*low,g*low,blue*low,
               r*high,g*high,blue*high, r*high,g*high,blue*high);
      indices.push(i,i+1,i+2, i,i+2,i+3);
    }
    // Sweep a rectangular or polygonal section along the actual brace axis.
    function rod(a, b, radius, tint, n = 4, tip = radius) {
      const axis = b.clone().sub(a).normalize();
      const u = V(0,0,0).crossVectors(axis, Math.abs(axis.y) > .96 ? V(1,0,0) : V(0,1,0)).normalize();
      const v = V(0,0,0).crossVectors(axis, u);
      let lastA, lastB;
      for (let i = 0; i <= n; i++) {
        const theta = (i + .5) * 2*PI/n;
        const dir = u.clone().multiplyScalar(cos(theta)).addScaledVector(v, sin(theta));
        const p = a.clone().addScaledVector(dir, radius);
        const q = b.clone().addScaledVector(dir, tip);
        if (i) quad(lastA, p, q, lastB, tint, .82, 1);
        lastA = p; lastB = q;
      }
    }
    function close() {
      if (!indices.length) return;
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
      geo.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const mesh = new T.Mesh(geo, material);
      mesh.name = name;
      scene.add(mesh);
      return mesh;
    }
    return {quad, rod, close};
  }

  // Local metres: +x towards driver's right, +f downtrack, y above deck.
  function frame(draw, d, offset = 0) {
    const p = point(d, offset), yaw = angle(d), c = cos(yaw), s = sin(yaw);
    const at = (x,y,f) => V(p.x+x*c+f*s, p.y+y, p.z+x*s-f*c);
    const beam = (a,b,r,t,n,end) => draw.rod(at(...a),at(...b),r,t,n,end);
    function box(x,y,f,w,h,l,t) {
      const rim = dy => [at(x-w/2,y+dy,f-l/2),at(x+w/2,y+dy,f-l/2),
                         at(x+w/2,y+dy,f+l/2),at(x-w/2,y+dy,f+l/2)];
      const a = rim(-h/2), b = rim(h/2);
      for (let i=0; i<4; i++) {
        const j = (i+1)%4;
        draw.quad(a[i],a[j],b[j],b[i],t,.79,1);
      }
      draw.quad(...a,t,.56);
      draw.quad(...b,t);
    }
    return {at, beam, box};
  }

  // Folded reflector hoods and inclined diffusers. No extra scene lights.
  function lamp(draw, at, x,y,f, side, w,h) {
    const corner = (u,v,k) => at(x+side*(k+.36*v),y+v-.36*k,f+u);
    const rim = (k,s) => [corner(-w*s,-h*s,k),corner(w*s,-h*s,k),
                          corner(w*s,h*s,k),corner(-w*s,h*s,k)];
    const back = rim(-.18,.39), front = rim(0,.5);
    draw.quad(...back,steel);
    for (let i=0; i<4; i++) {
      const j = (i+1)%4;
      draw.quad(back[i],back[j],front[j],front[i],zinc);
    }
    draw.quad(...front,ink);
    draw.quad(...rim(.012,.418),0xffefd0,1.08,1.76);
  }

  function raceControl() {
    const draw = batch('Guia | race control'), {at,beam,box} = frame(draw,16.6,-16.1);
    const arc = (i,r,y) => at(r*cos(PI*(i/32-.5)),y,r*sin(PI*(i/32-.5)));
    // Shadow reveals sit outside the original glazing, clear of the pit wall.
    const radius = Math.min(8.69,16.1-Math.max(half(8),half(16),half(25))-.42);
    if (radius > 8.53) for (let i=0; i<32; i++) {
      for (let j=0; j<4; j++) {
        const y = 6.04+j*4.06, lip = j===3 ? radius : radius-.065;
        draw.quad(arc(i,8.38,y),arc(i+1,8.38,y),arc(i+1,lip,y-.04),arc(i,lip,y-.04),steel);
        draw.quad(arc(i,lip,y-.04),arc(i+1,lip,y-.04),arc(i+1,lip,y+.065),arc(i,lip,y+.065),ivory,.48,1.2);
        if (j<3 && i%4===2) {
          draw.quad(arc(i,8.42,y+.71),arc(i,lip,y+.71),arc(i,lip,y+3.98),arc(i,8.42,y+3.98),zinc);
        }
      }
      if (i%4===1) {
        draw.quad(arc(i,6,5.946),arc(i+2,6,5.946),arc(i+2,6.32,5.946),arc(i,6.32,5.946),ivory,1.75);
      }
    }
    // Twin camera platforms look in opposite directions along the straight.
    for (const sign of [-1,1]) {
      const f = 5.4*sign;
      box(4.5,19.12,f,1.38,.42,1.16,steel);
      beam([4.5,19.28,f],[4.5,21.66,f],.112,zinc,8);
      box(4.5,21.43,f,1.58,.105,.15,steel);
      for (const x of [3.98,4.5,5.02]) lamp(draw,at,x,21.77,f,1,.45,.44);
      box(4.5,20.49,f,.48,.23,.54,ink);
      box(4.5,20.8,f+.2*sign,.47,.39,.99,ivory);
      box(4.5,21.01,f+.3*sign,.56,.065,1.18,zinc);
      beam([4.5,20.8,f+.68*sign],[4.5,20.8,f+.89*sign],.16,ink,8);
      box(4.5,20.8,f+.89*sign,.21,.21,.035,0x19384a);
    }
    // Lattice radio mast, aerials and two small microwave links on the service roof.
    const leg = (i,y) => [-5.88+.47*cos(i*2*PI/3),y,-1.72+.47*sin(i*2*PI/3)];
    for (let i=0; i<3; i++) {
      beam(leg(i,22.57),leg(i,27.74),.069,zinc);
      for (let j=0; j<6; j++) {
        const y=22.64+j*.84;
        beam(leg(i,y),leg(i+1,y),.044,steel);
        beam(leg(i,y),leg(i+1,y+.84),.038,zinc);
      }
    }
    box(-5.88,27.71,-1.72,.98,.11,.96,steel);
    beam([-5.88,27.71,-1.72],[-5.88,30.65,-1.72],.088,zinc,6,.032);
    box(-5.88,29.29,-1.72,.17,.36,.17,0xe35734);
    for (const [x,f,h] of [[-3.6,-7.7,26],[-4,5.2,24.6],[-6.8,16.7,25.2]]) {
      box(x,22.38,f,.68,.46,.69,steel);
      beam([x,22.5,f],[x,h,f],.093,zinc,6,.038);
      if (h<25) continue;
      beam([x,h-1.4,f],[x+.43,h-1.28,f],.17,steel,10,.53);
      beam([x+.43,h-1.28,f],[x+.54,h-1.26,f],.535,ivory,10,.016);
    }
    draw.close();
  }
  // Cloth is folded along the free edge. Each panel has a different wind phase.
  function pennant(draw, at, x,y,f,phase,tint) {
    const edge = (i,t) => {
      const s=i/7, bend=sin(phase+7*s);
      return at(x+s*(.27*bend-.27),y-t*1.16-.14*s*s+.093*bend*s,f+1.93*s);
    };
    for (let i=0; i<7; i++) {
      for (const [a,b,c] of [[0,.72,tint],[.72,.81,ivory],[.81,1,tint]]) {
        draw.quad(edge(i,b),edge(i+1,b),edge(i+1,a),edge(i,a),c,.72,1.08);
      }
    }
  }

  function pits() {
    const draw = batch('Guia | garage gantries');
    const teams = [0xad302b,0xb78526,0x15746a,0x31537b];
    for (let n=0; n<30; n++) {
      const d = (6110+10*n)%6200;
      if (d===10 || d===20 || d===130) continue;
      const {at,beam,box} = frame(draw,d);
      const stripe = teams[(n-(n>10?2:0)-(n>22?1:0))%4];
      // Narrow projecting awning below the original bay number strip.
      box(-15.64,3.86,0,1.01,.135,9.63,steel);
      box(-15.11,3.82,0,.088,.19,9.63,stripe);
      for (const f of [-4.38,4.38]) {
        beam([-16.12,3.13,f],[-15.29,3.8,f],.069,zinc);
        box(-15.3,3.68,f,.21,.16,.35,ink);
      }
      for (const f of [-2.39,2.39]) {
        draw.quad(at(-15.86,3.78,f-1.67),at(-15.63,3.78,f-1.67),
                  at(-15.63,3.78,f+1.67),at(-15.86,3.78,f+1.67),0xfff4d2,1.72);
      }
      if (d===30 || d===40) continue;
      // Raking fins frame the hospitality glass. Leave the handrails visible.
      for (const f of [-4.87,-.97,2.98]) {
        box(-15.96,6.35,f,.71,2.55,.11,zinc);
        box(-15.59,6.35,f,.078,2.56,.14,ivory);
      }
      box(-15.39,7.61,0,.31,.13,9.94,ink);
      box(-15.23,7.8,0,.075,.27,9.94,ivory);
      box(-15.26,7.97,0,.14,.081,9.94,stripe);
      if (d%20!==0) continue;
      // Use the existing flagpoles at multiples of 40.
      if (d%40) beam([-16.48,8.12,0],[-16.48,11.12,0],.059,zinc);
      pennant(draw,at,-16.48,10.97,0,n,teams[(n>>1)%4]);
      for (const f of [-3.61,3.61]) {
        beam([-15.94,8.1,f],[-15.94,9.66,f],.064,steel);
        beam([-17.03,8.1,f],[-15.94,9.41,f],.055,zinc);
        lamp(draw,at,-15.86,9.65,f,1,.87,.46);
      }
    }
    draw.close();
  }

  function stands() {
    const draw = batch('Guia | grandstand eaves');
    // Eight-station modules. Stop either side of the bridge at 133.
    for (let k=-160; k<=192; k+=8) {
      const d = (6200+k)%6200;
      if (Math.abs(d-133)<7 || half(d)>7.42) continue;
      const {at,beam,box} = frame(draw,d);
      const end = k===-160 || k===120 || k===144 || k===192;
      // Dark reveal under the original gold lip, longitudinal Warren truss.
      box(8.16,8.66,0,.22,.093,8.02,ink);
      box(8.11,9.36,0,.159,.087,8.03,ivory);
      beam([8.56,8.1,-4],[8.56,8.1,4],.084,zinc);
      for (let i=0; i<8; i++) {
        const y=i%2 ? 8.1 : 8.91;
        beam([8.56,y,i-4],[8.56,17.01-y,i-3],.046,steel);
      }
      for (const f of [-3.94,0]) {
        box(8.57,8.13,f,.145,.19,.29,steel);
        box(8.51,8.13,f,.06,.086,.16,zinc);
      }
      // Baffled PA cabinets face inwards, hung between the portal frames.
      if (k%16===0) {
        beam([9.64,9.31,0],[9.64,8.34,0],.058,zinc);
        box(9.64,8.17,0,.49,.74,.63,ink);
        for (let j=0; j<3; j++) box(9.9,7.95+.21*j,0,.04,.145,.54,steel);
      }
      if (k%32===0 || end) {
        const f = k===120 || k===192 ? 3.83 : -3.83;
        beam([8.62,9.32,f],[8.62,12.47,f],.106,steel,6,.073);
        beam([10.54,9.48,f],[8.62,11.03,f],.068,zinc);
        box(8.6,12.06,f,.22,.14,2.33,steel);
        for (const shift of [-.76,0,.76]) lamp(draw,at,8.41,12.28,f+shift,-1,.712,.51);
      }
      if (end) {
        const t=k===120 || k===192 ? 3.91 : -3.91;
        for (let i=0; i<3; i++) {
          const a=9.19+i*2.64, b=a+2.64, y=1.44+i*1.53;
          beam([a,.12,t],[b,y+1.53,t],.101,zinc);
          beam([a,y,t],[b,.12,t],.092,steel);
          beam([a,.12,t],[a,y,t],.12,steel);
        }
      }
    }
    draw.close();
  }

  function skyline(host) {
    // Share peninsulaSkyline's radial projection, atmospheric depth and window shader.
    const draw = batch('Guia | harbour crowns', host.material);
    const ring = (i,r,y) => V(-2381+r*cos(i*PI/12),y,2132+r*sin(i*PI/12));
    for (let i=0; i<24; i++) {
      // Observation-deck visor, radial ribs and the segmented lantern.
      for (const [r,y,R,Y,t] of [[27.8,213,30.1,214,steel],[30.1,214,30.1,215.1,ivory],
                               [28.6,220.2,30.4,221.4,ivory],[26.7,225,27,226.2,zinc]]) {
        draw.quad(ring(i,r,y),ring(i+1,r,y),ring(i+1,R,Y),ring(i,R,Y),t,.62,1.31);
      }
      draw.rod(ring(i,28.4,214.9),ring(i,29.4,221.1),.64,steel);
      if (i%2) continue;
      draw.rod(ring(i,10.1,196),ring(i,27.5,213.7),1.42,zinc,4,1.94);
      draw.rod(ring(i,25.2,227),ring(i,8.5,242),1.01,ivory);
      draw.rod(ring(i,13.9,19),ring(i,6.55,189),.98,zinc,4,.61);
    }
    for (const y of [244,269,296,316,335]) {
      const r=8.1-(y-244)*.062;
      draw.rod(ring(0,0,y),ring(0,0,y+2.1),r,y>310 ? 0xde6744 : ivory,10);
    }

    // Zone A cores have a pale cap. Read their actual corner vertices so the
    // parapets fit rotated and inset roofs without guessing building centres.
    const {position:p,color} = host.geometry.attributes;
    const cap = new T.Color(0xe8e4d1);
    const v = i => V(0,0,0).fromBufferAttribute(p,i);
    for (let i=0; i+3<p.count; i++) {
      if (p.getX(i)<250 || p.getX(i)>825 || p.getZ(i)>-510 || p.getZ(i)<-1250 || p.getY(i)<70) continue;
      if (Math.abs(color.getX(i)-cap.r)>.001 ||
          Math.abs(color.getY(i)-cap.g)>.001 || Math.abs(color.getZ(i)-cap.b)>.001) continue;
      const corners = [v(i),v(i+1),v(i+2),v(i+3)], a=corners[0];
      if (!corners.every(b=>b.y===a.y)) continue;
      const centre = a.clone().lerp(corners[2],.5);
      const scale = centre.distanceTo(a);
      if (scale<2 || scale>20) continue;
      const h = Math.min(5.4,scale*.58);
      const raised = (j,k,y) => {
        const q=centre.clone().lerp(corners[j%4],k);
        q.y+=y;
        return q;
      };
      for (let j=0; j<4; j++) {
        const band = (r,y,R,Y,t) => draw.quad(raised(j,r,y),raised(j+1,r,y),
          raised(j+1,R,Y),raised(j,R,Y),t,.65,1.09);
        band(.84,0,.84,h,0x65737a);
        band(.84,h*.64,.9,h*.74,zinc);
        band(.94,h,.94,h+.61,ivory);
        band(.94,h+.61,.005,h+.61,zinc);
        draw.rod(raised(j,.96,-.3),raised(j,.96,h+1.04),.44,ivory);
      }
      i+=3;
    }
    const mesh = draw.close();
    const geo = mesh.geometry;
    // Zero window metres selects solid cladding on the shared skyline shader.
    geo.setAttribute('uv',new T.BufferAttribute(new Float32Array(geo.attributes.position.count*2),2));
    mesh.userData.skyline = true;
    mesh.frustumCulled = false;
  }

  function glints(mat, sky, water, far) {
    // Insert once, in linear light before Three's output conversion. Preserve the
    // original water material identity used to suppress recursive mirror draws.
    const output = '#include <colorspace_fragment>';
    if (!mat.fragmentShader.includes(output) || mat.uniforms.guiaSun) return;
    Object.assign(mat.uniforms,{guiaSun:sky.lightDir, guiaAir:sky.airState,
      guiaTime:water.clock, guiaWaves:water.ripples});
    const sample = far ? `vec3 delta = sight;
      vec2 p = (cameraPosition+sight).xz*vec2(.016,.032);
      vec2 wave = texture2D(guiaWaves,p+guiaTime*.005).rg*2.-1.;` :
      `vec3 delta = xyz-cameraPosition;
      vec2 wave = ripple;`;
    mat.fragmentShader = `uniform vec3 guiaSun;
      uniform vec4 guiaAir;
      uniform sampler2D guiaWaves;
      uniform float guiaTime;
      ` + mat.fragmentShader.replace(output, `{
      ${sample}
      float rangeM = max(.01,length(delta));
      vec3 view = delta/rangeM;
      vec2 sun = guiaSun.xz/max(.001,length(guiaSun.xz));
      float across = dot(view.xz,vec2(-sun.y,sun.x));
      float forward = smoothstep(.65,.98,dot(view.xz,sun));
      float heightError = view.y + guiaSun.y;
      float cloud = clamp(guiaAir.x,0.,1.);
      float dusk = clamp(guiaAir.y,0.,1.);
      float strength = forward*(1.-cloud*.96)*(1.-smoothstep(900.,3200.,rangeM));
      // Narrow, broken specular path over a much broader warm reflection.
      float slope = across+wave.x*.14;
      float pitch = heightError-wave.y*.34;
      float sparkle = exp2(-960.*slope*slope-32.*pitch*pitch);
      float veil = exp2(-40.*across*across-6.*heightError*heightError);
      float path = exp2(-240.*across*across-12.*heightError*heightError);
      float soft = smoothstep(125.,670.,rangeM);
      vec3 tint = mix(vec3(1.,.84,.64),vec3(1.,.54,.18),dusk);
      gl_FragColor.rgb += strength*tint*(.21*veil+(.2+.17*soft)*path+
        mix(1.52,.39,soft)*sparkle);
      }
      ${output}`);
    mat.needsUpdate = true;
  }

  // Look up only the existing waterfront meshes. All live weather/time uniforms
  // remain owned by the main script; there is no additional frame callback.
  let sky, water, offshore, peninsula;
  scene.traverse(obj => {
    if (!obj.isMesh) return;
    const m=obj.material, u=m.uniforms;
    if (u?.airState && u.lightDir && u.pano) sky=u;
    if (u?.lakeView && u.ripples && u.clock) water=m;
    if (!obj.userData.skyline) return;
    if (u?.sunDir && m.fragmentShader.includes('varying vec3 sight')) offshore=m;
    if (m.isMeshLambertMaterial && !m.map && m.vertexColors && obj.geometry.index && obj.geometry.attributes.uv) peninsula=obj;
  });
  raceControl();
  pits();
  stands();
  if (peninsula) skyline(peninsula);
  if (sky && water) {
    glints(water,sky,water.uniforms,false);
    if (offshore) glints(offshore,sky,water.uniforms,true);
  }
};
