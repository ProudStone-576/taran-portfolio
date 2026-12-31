// One room, baked light. Scrolling moves the camera from object to object; each object is a project.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const $ = id => document.getElementById(id), V = (x, y, z) => new THREE.Vector3(x, z, -y); // Blender axes in, three axes out
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
const still = matchMedia('(prefers-reduced-motion:reduce)').matches, canvas = $('c');
const DEBUG = window.__adj = {};

// ------------------------------------------------------------------ renderer
const gl = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
gl.toneMapping = THREE.NoToneMapping; gl.outputColorSpace = THREE.LinearSRGBColorSpace; gl.shadowMap.enabled = false;
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(60, 1, .02, 40);
scene.background = new THREE.Color(0x000000);

// light groups: x = lamps, y = night outside, z = dawn. Every surface has all three baked and mixes them live.
const U = {
  mix: { value: new THREE.Vector3(1, 1, 0) }, lm: { value: new THREE.Vector3(1, 1, 1) }, vc: { value: new THREE.Vector3(1, 1, 1) },
  A: { value: null }, B: { value: null }, C: { value: null }, key: { value: V(-.72, 1.66, 1.2) }, time: { value: 0 }, dawn: { value: 0 }, rain: { value: 1 }, aim: { value: new THREE.Vector4(0, -1, 0, 0) }, bulb: { value: V(-.7357, 1.781, 1.24) }
};
const GAIN = [2.5, 3.2, 2.1];
let lampOn = 1, dawn = 0;

// ------------------------------------------------------------------ baked-light material patch
function patch(m, room) {
  if (m.userData.p) return m; m.userData.p = 1;
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, { uMix: U.mix, uS: room ? U.lm : U.vc, uKey: U.key, uAim: U.aim, uBulb: U.bulb }, room ? { lA: U.A, lB: U.B, lC: U.C } : {});
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>
      varying vec3 vBW; varying vec3 vBN; ${room ? 'attribute vec2 uv1; varying vec2 vLm;' : 'attribute vec4 _lma; attribute vec4 _lmb; attribute vec4 _lmc; varying vec3 vBk; uniform vec3 uMix; uniform vec3 uS; uniform vec4 uAim; uniform vec3 uBulb;'}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
      vBW=(modelMatrix*vec4(transformed,1.)).xyz; vBN=normalize(mat3(modelMatrix)*objectNormal);
      ${room ? 'vLm=uv1;' : 'float am=mix(1.,mix(.42,2.1,smoothstep(.45,.97,dot(normalize(vBW-uBulb),uAim.xyz))),uAim.w);vBk=_lma.rgb*_lma.rgb*uS.x*uMix.x*am+_lmb.rgb*_lmb.rgb*uS.y*uMix.y+_lmc.rgb*_lmc.rgb*uS.z*uMix.z;'}`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vBW; varying vec3 vBN; uniform vec3 uKey; ${room ? 'varying vec2 vLm; uniform sampler2D lA,lB,lC; uniform vec3 uMix,uS; uniform vec4 uAim; uniform vec3 uBulb;' : 'varying vec3 vBk;'}`)
      .replace('#include <aomap_fragment>', `
      ${room ? 'vec3 a=texture2D(lA,vLm).rgb,b=texture2D(lB,vLm).rgb,c=texture2D(lC,vLm).rgb; float am=mix(1.,mix(.42,2.1,smoothstep(.45,.97,dot(normalize(vBW-uBulb),uAim.xyz))),uAim.w); vec3 bk=a*a*uS.x*uMix.x*am+b*b*uS.y*uMix.y+c*c*uS.z*uMix.z;' : 'vec3 bk=vBk;'}
      vec3 kd=normalize(uKey-vBW), gn=normalize(vBN)*(gl_FrontFacing?1.:-1.), wn=inverseTransformDirection(normal,viewMatrix);
      float det=clamp((.4+max(dot(wn,kd),0.))/(.4+max(dot(gn,kd),0.)),.35,1.7);
      float lum=dot(bk,vec3(.3,.55,.15));
      reflectedLight.indirectDiffuse=bk*det*material.diffuseColor;
      reflectedLight.directDiffuse=vec3(0.);
      reflectedLight.indirectSpecular*=.22+.78*smoothstep(0.,.35,lum);
      reflectedLight.directSpecular*=smoothstep(.05,.7,lum);`);
  };
  m.customProgramCacheKey = () => 'adj' + (room ? 1 : 0) + m.type; m.envMapIntensity = 1; return m;
}

// ------------------------------------------------------------------ what is outside the window
const OUT = `
uniform float uT,uDawn,uRain;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+1.),f.x),f.y);}
float fb(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*ns(p);p=p*2.03+7.;a*=.5;}return s;}
float bx(vec2 p,vec2 c,vec2 r){vec2 d=abs(p-c)-r;return 1.-smoothstep(0.,.0022,max(d.x,d.y));}
vec3 outside(vec3 d,float bl){            // d: world ray. az grows toward -z (north), looking along -x
  float az=atan(-d.z,-d.x), el=d.y+.045; vec2 q=vec2(az,el); float sea=smoothstep(.002+bl*.04,-.002-bl*.04,el);
  float cl=fb(vec2(az*3.+uT*.004,el*9.)); 
  vec3 n=mix(vec3(.010,.016,.034),vec3(.004,.007,.017),clamp(el*2.2,0.,1.))+vec3(.014,.017,.026)*cl*smoothstep(-.05,.35,el);
  float up=clamp(el*1.9,0.,1.);
  vec3 m=mix(vec3(1.55,.72,.32),vec3(.62,.52,.58),smoothstep(0.,.32,up)); m=mix(m,vec3(.24,.34,.52),smoothstep(.25,1.,up));
  m=mix(m,vec3(1.7,.86,.52),smoothstep(.3,1.,cl)*(1.-up)*.5);
  vec2 sd=q-vec2(-.27,.075); m+=vec3(3.6,1.9,.85)*exp(-dot(sd,sd)*46.)+vec3(16.,9.,4.4)*smoothstep(.034+bl*.05,.028-bl*.02,length(sd));
  vec2 w=vec2(az*60.,el*900./(1.+abs(el)*30.)+uT*.5);
  float rp=ns(w)*ns(w*1.9+3.);
  vec3 ns_=vec3(.006,.010,.020)+vec3(.012,.016,.026)*rp;
  vec3 ds=mix(vec3(.62,.42,.34),vec3(.16,.22,.31),clamp(-el*4.,0.,1.))*(.55+.9*rp)+vec3(9.,4.6,1.9)*exp(-abs(az+.27)*11.)*smoothstep(.22,.55,rp);
  vec3 c=mix(mix(n,m,uDawn),mix(ns_,ds,uDawn),sea);
  float isl=.022*fb(vec2(az*7.,2.))+.02*smoothstep(.25,.0,abs(az-.42)); float land=smoothstep(.002+bl*.03,-.002-bl*.03,el-isl)*(1.-sea)*smoothstep(.12,.2,az);
  c=mix(c,mix(vec3(.003,.005,.010),vec3(.20,.17,.21),uDawn),land);
  float nt=1.-uDawn*.96;                                     // harbour lights and Carrow Point's beam
  for(int i=0;i<11;i++){float f=float(i);vec2 p=vec2(-.62+f*.115+.05*sin(f*7.3),.006+.022*fract(f*.618));float r=.0035+bl*.035;float e=(r*r)/(.0035*.0035);
    vec3 lc=mod(f,3.)<1.?vec3(1.,.55,.2):(mod(f,3.)<2.?vec3(1.,.8,.55):vec3(.75,.9,1.));if(i==4)lc=vec3(1.,.12,.06);if(i==8)lc=vec3(.1,1.,.5);
    float g=smoothstep(r,r*.72,length(q-p));c+=lc*g*(9./pow(e,.62))*nt;
    float rx=abs(az-p.x-.004*sin(el*300.+uT*2.));c+=lc*nt*sea*exp(-rx*rx/(r*r*2.5+.00004))*exp(el*9.)*(.18+.5*rp)*.55;}
  float ph=fract(uT/7.5);float bm=exp(-pow((ph-.5)*17.,2.));vec2 lp=q-vec2(.42,.052);
  c+=vec3(1.,.93,.75)*(smoothstep(.012+bl*.04,.0,length(lp))*26.+.9*exp(-abs(lp.y)*70.-abs(lp.x)*3.5)+.10*exp(-length(lp)*6.))*bm*(1.-uDawn);
  vec2 f=q-vec2(.10-uT*.0011+.0,.004);                       // the ten past seven
  float sh=max(max(bx(f,vec2(0.,.004),vec2(.05,.0055)),bx(f,vec2(.006,.013),vec2(.034,.005))),max(bx(f,vec2(-.012,.0205),vec2(.012,.004)),bx(f,vec2(.016,.023),vec2(.0045,.008))));
  c=mix(c,vec3(.10,.09,.11),sh*uDawn*(1.-bl*2.));float wi=step(.55,fract((f.x)*160.))*bx(f,vec2(.004,.013),vec2(.03,.0014));c+=vec3(2.6,1.7,.8)*wi*uDawn*(1.-bl*2.);
  return c;}
`;
const outU = { uT: U.time, uDawn: U.dawn, uRain: U.rain };
const glassMat = new THREE.ShaderMaterial({
  uniforms: outU, vertexShader: `varying vec3 w;varying vec2 u;void main(){u=uv;vec4 p=modelMatrix*vec4(position,1.);w=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}`,
  fragmentShader: `varying vec3 w;varying vec2 u;${OUT}
  vec4 drops(vec2 p){                    // xy: surface tilt, z: how wet, w: rim
    vec2 n=vec2(0.);float a=0.;
    for(int k=0;k<3;k++){float s=k==0?26.:(k==1?52.:96.);vec2 g=p*s;vec2 i=floor(g),f=fract(g)-.5;float r=h1(i+float(k)*17.);vec2 o=(vec2(h1(i+3.1),h1(i+9.7))-.5)*.55;
      float life=fract(uT*(.018+.03*r)+r*9.);float R=(.1+.24*r*r)*smoothstep(0.,.08,life)*smoothstep(1.,.75,life)*step(.38,r)*uRain;vec2 d=f-o;d.x*=1.12;float l=length(d);float q=R>.004?1.-smoothstep(R*.55,R,l):0.;n+=d/max(R,.02)*q;a=max(a,q);}
    vec2 g=p*vec2(15.,2.4);float ci=floor(g.x);float r=h1(vec2(ci,4.));g.y+=uT*(.07+.22*r)+r*13.;vec2 i=vec2(ci,floor(g.y));float rr=h1(i+2.);
    vec2 f=fract(g)-vec2(.5,0.);f.x+=.17*sin(p.y*34.+rr*6.)*.5+(rr-.5)*.4;float y=f.y-.2;vec2 d=vec2(f.x/15.,y/2.4)*36.;float R=.34*step(.5,rr)*uRain;float q=R>.004?1.-smoothstep(R*.6,R,length(d)):0.;
    n+=d/max(R,.02)*q;a=max(a,q);float tr=smoothstep(.09,.02,abs(f.x))*smoothstep(0.,.05,y)*smoothstep(.78,.1,y)*step(.5,rr)*uRain;a=max(a,tr*.6);n.x+=f.x*6.*tr*.4;
    return vec4(n,a,0.);}
  void main(){vec3 d=normalize(w-cameraPosition);vec2 p=vec2(-w.z,w.y);vec4 k=drops(p);
    float fog=mix(.42,.035,k.z)*uRain+.02+.10*(1.-uRain)*0.;fog*=.55+.8*fb(p*5.);
    vec3 dd=normalize(d+vec3(0.,k.y*.55,-k.x*.55)*k.z);vec3 c=outside(dd,clamp(fog,0.,.5));
    c*=mix(1.,.80+.5*smoothstep(.9,-.6,k.y),k.z);c+=vec3(.5,.62,.8)*.010*uRain*(1.-k.z)*fb(p*8.)*(1.-uDawn);
    float fr=pow(1.-abs(d.x),4.);c=mix(c,c*.7,fr);c+=vec3(1.,.55,.25)*.02*(1.-uDawn)*fr;gl_FragColor=vec4(c,1.);}`
});

// ------------------------------------------------------------------ sunlight you can see in the air
const SUN = V(1, .24, -.41).normalize();
const beamMat = new THREE.ShaderMaterial({
  uniforms: { ...outU, sun: { value: SUN } }, transparent: true, depthWrite: false, depthTest: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
  vertexShader: `varying vec3 w;void main(){vec4 p=modelMatrix*vec4(position,1.);w=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}`,
  fragmentShader: `varying vec3 w;uniform vec3 sun;uniform float uT,uDawn;float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
  float n3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);float a=0.;for(int k=0;k<8;k++){vec3 o=vec3(k&1,(k>>1)&1,(k>>2)&1);vec3 q=i+o;vec3 b=mix(1.-f,f,o);a+=b.x*b.y*b.z*h(q.xy+q.z*7.7);}return a;}
  void main(){vec3 ro=cameraPosition,rd=normalize(w-ro);vec3 a=(vec3(-2.2,0.,-2.)-ro)/rd,b=(vec3(2.2,2.5,2.)-ro)/rd;vec3 mx=max(a,b);float t1=min(min(mx.x,mx.y),mx.z);t1=min(t1,length(w-ro)+4.);
    float s=0.,dt=t1/22.,t=dt*h(gl_FragCoord.xy+fract(uT)*61.);for(int i=0;i<22;i++,t+=dt){vec3 p=ro+rd*t;float k=(p.x+2.2)/sun.x;vec3 q=p-sun*k;float y=-q.z;float z=q.y;
      float m=smoothstep(-.12,-.02,y)*smoothstep(1.22,1.12,y)*smoothstep(.9,.95,z)*smoothstep(2.04,1.99,z);m*=smoothstep(.02,.045,abs(y-.55));m*=smoothstep(.005,.022,abs(z-1.28))*smoothstep(.005,.022,abs(z-1.68));
      s+=m*dt*(.55+.9*n3(p*3.2+vec3(uT*.05,-uT*.03,0.)))*exp(-k*.32);}
    float ph=pow(max(dot(rd,-sun),0.),5.)*2.2+.35;gl_FragColor=vec4(vec3(1.,.62,.32)*s*.06*ph*uDawn,1.);}`
});

// ------------------------------------------------------------------ load
let got = 0, want = 14e6;
async function grab(u, type = 'json') {
  const r = await fetch(u); if (!r.ok) throw new Error(u + ' ' + r.status);
  const rd = r.body.getReader(), ch = []; for (;;) { const { done, value } = await rd.read(); if (done) break; ch.push(value); got += value.length; $('load').textContent = `Lighting the room, ${Math.round(Math.min(.98, got / want) * 100)}%`; }
  const b = new Blob(ch); return type === 'json' ? JSON.parse(await b.text()) : b.arrayBuffer();
}
const groups = {}, node = {}, tl = new THREE.TextureLoader();
async function load() {
  const meta = await grab('./a/room.json'); want = meta.bytes * 1.34 + 4e5;
  const parts = await Promise.all(Array.from({ length: meta.parts }, (_, i) => grab(`./a/mesh${i}.json`)));
  const bin = new Uint8Array(meta.bytes); let o = 0; for (const [s] of parts) { const b = atob(s); for (let i = 0; i < b.length; i++) bin[o++] = b.charCodeAt(i); }
  const js = new TextEncoder().encode(JSON.stringify(meta.gltf)), pj = (4 - js.length % 4) % 4, pb = (4 - bin.length % 4) % 4, L = 28 + js.length + pj + bin.length + pb;
  const glb = new Uint8Array(L), dv = new DataView(glb.buffer); dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, L, true); dv.setUint32(12, js.length + pj, true); dv.setUint32(16, 0x4E4F534A, true);
  glb.set(js, 20); glb.fill(32, 20 + js.length, 20 + js.length + pj); const q = 20 + js.length + pj; dv.setUint32(q, bin.length + pb, true); dv.setUint32(q + 4, 0x004E4942, true); glb.set(bin, q + 8);
  const tex = await Promise.all(['a', 'b', 'c'].map(k => tl.loadAsync(`./a/light_${k}.webp`)));
  tex.forEach((t, i) => { t.flipY = false; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; U['ABC'[i]].value = t; });
  U.lm.value.set(meta.lm.A * GAIN[0], meta.lm.B * GAIN[1], meta.lm.C * GAIN[2]); U.vc.value.set(meta.vc.A * GAIN[0], meta.vc.B * GAIN[1], meta.vc.C * GAIN[2]);
  const g = await new GLTFLoader().parseAsync(glb.buffer, './a/'); setup(g.scene);
}
const aniso = Math.min(8, gl.capabilities.getMaxAnisotropy());
let shadeMat, bulbMat, lglass, radioMat, beam, dust, hands, tapeMat;
function setup(root) {
  scene.add(root); root.updateMatrixWorld(true);
  root.traverse(n => { node[n.name] = n; if (!n.isMesh) return;
    let p = n; while (p.parent && p.parent !== root) p = p.parent; const top = p.name, rk = top === 'room' ? 'r' : 'p'; if (!(n.material.userData.v ||= {})[rk]) { const v = n.material.userData.v, c = n.material.clone(); c.userData = {}; v[rk] = c; } const m = n.material = n.material.userData.v[rk]; n.userData.top = top; (groups[top.split('_')[0]] ||= []).push(n);
    for (const k of ['map', 'normalMap', 'roughnessMap']) if (m[k]) m[k].anisotropy = aniso;
    if (top === 'lampshade') { n.material = shadeMat ||= new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { e: { value: 1 }, amb: { value: 0 } }, vertexShader: 'varying vec3 p;varying vec3 nn;varying vec3 vv;void main(){vec4 w=modelMatrix*vec4(position,1.);p=w.xyz;nn=normalize(normalMatrix*normal);vv=(viewMatrix*w).xyz;gl_Position=projectionMatrix*viewMatrix*w;}', fragmentShader: 'varying vec3 p;varying vec3 nn;varying vec3 vv;uniform float e,amb;void main(){float y=(p.y-.975)/.16;float g=exp(-pow((y-.42)*1.35,2.));float a=atan(p.z+1.74,p.x-1.74);float w=.93+.07*sin(a*190.);float f=.72+.28*abs(dot(normalize(nn),normalize(-vv)));vec3 c=mix(vec3(1.,.42,.13),vec3(1.,.66,.33),g)*g*2.1*e;c+=vec3(.5,.4,.3)*amb;gl_FragColor=vec4(c*w*f,1.);}' }); return; }
    if (top.startsWith('lamp_Lamp_Fil') || top.startsWith('lamp_Lamp Fil')) { n.material = bulbMat ||= new THREE.MeshBasicMaterial({ color: 0xffffff }); return; }
    if (top.includes('Lamp_Glass') || top.includes('Lamp Glass')) { n.material = lglass ||= new THREE.MeshBasicMaterial({ transparent: true, opacity: .5, depthWrite: false, blending: THREE.AdditiveBlending }); return; }
    if (top.includes('GlassTrans')) { n.material = new THREE.MeshPhysicalMaterial({ color: 0xdfeee8, roughness: .03, metalness: 0, transparent: true, opacity: .16, depthWrite: false, side: THREE.DoubleSide, specularIntensity: 1 }); patch(n.material, false); n.renderOrder = 3; return; }
    if (top.startsWith('amber_5')) { const a = n.material = new THREE.MeshPhysicalMaterial({ map: m.map, normalMap: m.normalMap, color: 0xffb45a, roughness: .12, transparent: true, opacity: .62, depthWrite: false, clearcoat: 1, clearcoatRoughness: .05, emissive: 0x7a2c04, emissiveIntensity: .12 }); patch(a, false); n.renderOrder = 4; return; }
    if (m.name.startsWith('Pawn_Top')) { m.transmission = 0; m.transparent = false; m.roughness = .12; }
    if (m.transmission) m.transmission = 0; if (m.thickness) m.thickness = 0; if (m.sheen) m.sheen = 0; if (m.iridescence) m.iridescence = 0;
    if (top.startsWith('radio')) { radioMat = m; m.emissiveIntensity = 1.1; }
    if (m.name === 'linen' || top.startsWith('plant') || top === 'rug') m.side = THREE.DoubleSide;
    if (top.startsWith('chess')) m.envMapIntensity = 1.2;
    patch(m, top === 'room');
  });
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.34, 1.2), glassMat); pane.position.copy(V(-2.372, .55, 1.46)); pane.rotation.y = Math.PI / 2; scene.add(pane);
  beam = new THREE.Mesh(new THREE.BoxGeometry(4.38, 2.48, 3.98), beamMat); beam.position.set(0, 1.25, 0); beam.renderOrder = 9; beam.visible = false; scene.add(beam);
  // clock hands, running four minutes fast
  hands = new THREE.Group(); hands.position.copy(V(.27, 1.973, 1.66)); const hm = new THREE.MeshStandardMaterial({ color: 0x0c0b0a, roughness: .4 }), rm = new THREE.MeshStandardMaterial({ color: 0x7a1a10, roughness: .4 });
  const hand = (l, w, t, mt, z) => { const s = new THREE.Shape(); s.moveTo(-w, -t); s.lineTo(w, -t); s.lineTo(w * .45, l); s.lineTo(-w * .45, l); const h = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: .0014, bevelEnabled: false }), mt); h.position.z = z; hands.add(h); return h; };
  hands.h = hand(.072, .0052, .016, hm, .001); hands.m = hand(.108, .0038, .02, hm, .0036); hands.s = hand(.112, .0011, .03, rm, .006);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(.0065, .0065, .006, 20), hm); cap.rotation.x = Math.PI / 2; cap.position.z = .006; hands.add(cap); scene.add(hands);
  const spot = new THREE.PointLight(0xffb070, .9, 0, 2); spot.position.copy(V(-.735, 1.78, 1.2)); scene.add(spot); DEBUG.spot = spot;
  const win = new THREE.PointLight(0x6d92ff, .5, 0, 2); win.position.copy(V(-2.0, .55, 1.5)); scene.add(win); DEBUG.win = win;
  // dust
  const N = 420, pos = new Float32Array(N * 3), sd = new Float32Array(N); for (let i = 0; i < N; i++) { pos[i * 3] = -2.1 + Math.random() * 3.2; pos[i * 3 + 1] = .3 + Math.random() * 1.9; pos[i * 3 + 2] = -1.9 + Math.random() * 3; sd[i] = Math.random(); }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); dg.setAttribute('s', new THREE.BufferAttribute(sd, 1));
  dust = new THREE.Points(dg, new THREE.ShaderMaterial({ uniforms: { ...outU, sun: { value: SUN }, px: { value: 1 }, lamp: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute float s;uniform float uT,uDawn,px,lamp;uniform vec3 sun;varying float a;void main(){vec3 p=position+vec3(sin(uT*.11+s*40.),sin(uT*.07+s*70.)*.7,cos(uT*.09+s*90.))*.16;float k=(p.x+2.2)/sun.x;vec3 q=p-sun*k;float y=-q.z,z=q.y;float m=smoothstep(-.12,0.,y)*smoothstep(1.22,1.1,y)*smoothstep(.9,1.,z)*smoothstep(2.04,1.94,z);float l=exp(-dot(p-vec3(-.735,.95,-1.6),p-vec3(-.735,.95,-1.6))*3.2)*lamp;a=m*uDawn*.9+l*.38;vec4 v=viewMatrix*vec4(p,1.);gl_Position=projectionMatrix*v;gl_PointSize=clamp(px*(.0011+.0016*s)/-v.z,1.,9.);}`,
    fragmentShader: `varying float a;uniform float uDawn;void main(){float d=length(gl_PointCoord-.5);gl_FragColor=vec4(mix(vec3(1.,.62,.34),vec3(1.,.74,.48),uDawn)*a*smoothstep(.5,.1,d),1.);}` }));
  dust.frustumCulled = false; dust.renderOrder = 8; scene.add(dust);
  // seat each pawn's glass top on its own pawn
  for (const k in node) if (/^chess_.*_top$/.test(k)) { const t = node[k], b = node[k.slice(0, -4)]; if (!b) continue; const bb = new THREE.Box3().setFromObject(b), tb = new THREE.Box3().setFromObject(t), c = bb.getCenter(new THREE.Vector3()).sub(tb.getCenter(new THREE.Vector3())); t.position.x += c.x; t.position.z += c.z;
    const at = n => { let r; n.traverse(q => { if (q.isMesh) r = q; }); return r.geometry.attributes; }, A = at(t), B = at(b); for (const a of ['_lma', '_lmb', '_lmc']) { const m = [0, 0, 0], n = B[a].count; for (let i = 0; i < n; i++) { m[0] += B[a].getX(i) / n; m[1] += B[a].getY(i) / n; m[2] += B[a].getZ(i) / n; } for (let i = 0; i < A[a].count; i++) A[a].setXYZ(i, ...m.map(v => Math.min(1, v * 1.15))); } }
  // envelope at rest
  rest.letter = node.envletter.position.clone(); { const m = n => { let r; n.traverse(q => { if (q.isMesh) r = q; }); return r.geometry.attributes; }, A = m(node.envletter), B = m(node.envbody); for (const k of ['_lma', '_lmb', '_lmc']) { let q = [0, 0, 0], M = 0; for (let i = 0; i < B[k].count; i++) { const v = [B[k].getX(i), B[k].getY(i), B[k].getZ(i)], w = v[0] + v[1] + v[2]; if (w > M) M = w, q = v; } for (let i = 0; i < A[k].count; i++) A[k].setXYZ(i, ...q); } } node.envletter.visible = false;
  rigLamp(); buildNet(); buildHits(); applyLight(); probe();
}
const rest = {};

// ------------------------------------------------------------------ reflections are captured from the room itself
const cubeRT = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }), cube = new THREE.CubeCamera(.05, 30, cubeRT), pm = new THREE.PMREMGenerator(gl); let envRT;
cube.position.copy(V(-.25, .55, 1.15));
function probe() { const v = [beam?.visible, dust?.visible]; if (beam) beam.visible = false; if (dust) dust.visible = false; cube.update(gl, scene); const n = pm.fromCubemap(cubeRT.texture); envRT?.dispose(); envRT = n; scene.environment = n.texture; if (beam) beam.visible = v[0]; if (dust) dust.visible = v[1]; }
function applyLight() {
  const L = lampOn * (1 - dawn * .72); U.mix.value.set(L, 1 - dawn, dawn); U.dawn.value = dawn; U.key.value.copy(V(-.72, 1.66, 1.2)).lerp(V(-2.3, .5, 1.9), clamp(dawn * 1.4 + (1 - lampOn)));
  if (shadeMat) { shadeMat.uniforms.e.value = L; shadeMat.uniforms.amb.value = .02 + .35 * dawn; } if (bulbMat) bulbMat.color.setRGB(26 * L + .02, 13 * L + .015, 4.6 * L + .01); if (lglass) lglass.color.setRGB(11 * L + .02, 6 * L + .02, 2.3 * L + .02);
  if (DEBUG.spot) { DEBUG.spot.intensity = .9 * L; DEBUG.win.intensity = .35 * (1 - dawn) + 5 * dawn; DEBUG.win.color.setRGB(.42 + .58 * dawn, .57 + .05 * dawn, 1 - .62 * dawn); }
  if (beam) beam.visible = dawn > .02; if (dust) dust.material.uniforms.lamp.value = L;
}

// ------------------------------------------------------------------ lens: focus, glow, film
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), qs = new THREE.Scene(), qc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); qs.add(quad); quad.frustumCulled = false;
const VS = 'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}', pass = (f, un) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: 'varying vec2 u;' + f, uniforms: un, depthTest: false, depthWrite: false });
let rt, mips = []; const T = () => ({ value: null });
const down = pass(`uniform sampler2D t;uniform vec2 p;uniform float k;void main(){vec3 c=texture2D(t,u).rgb*4.;c+=texture2D(t,u+p).rgb+texture2D(t,u-p).rgb+texture2D(t,u+vec2(p.x,-p.y)).rgb+texture2D(t,u-vec2(p.x,-p.y)).rgb;c/=8.;if(k>0.){c=min(c,vec3(14.));float l=max(c.r,max(c.g,c.b));c*=smoothstep(.55,2.2,l);}gl_FragColor=vec4(c,1.);}`, { t: T(), p: { value: new THREE.Vector2() }, k: { value: 0 } });
const upm = pass(`uniform sampler2D t;uniform vec2 p;void main(){vec3 c=vec3(0.);c+=texture2D(t,u+vec2(-2.*p.x,0.)).rgb+texture2D(t,u+vec2(2.*p.x,0.)).rgb+texture2D(t,u+vec2(0.,2.*p.y)).rgb+texture2D(t,u-vec2(0.,2.*p.y)).rgb;c+=2.*(texture2D(t,u+p).rgb+texture2D(t,u-p).rgb+texture2D(t,u+vec2(p.x,-p.y)).rgb+texture2D(t,u+vec2(-p.x,p.y)).rgb);gl_FragColor=vec4(c/12.,1.);}`, { t: T(), p: { value: new THREE.Vector2() } }); upm.blending = THREE.AdditiveBlending; upm.transparent = true;
const fin = pass(`
  uniform sampler2D t,d,b;uniform vec2 r;uniform float n,f,fd,ap,uT,ex,fade,dawn;
  float lz(vec2 q){float z=texture2D(d,q).x;return n*f/(f-z*(f-n));}
  float coc(float z){return clamp(ap*abs(z-fd)/z,0.,1.);}
  float hh(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
  vec3 agx(vec3 c){const mat3 M=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104);const mat3 I=mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116);
    c=M*max(c,1e-10);c=clamp((log2(c)+12.47393)/16.5,0.,1.);vec3 x2=c*c,x4=x2*x2;c=15.5*x4*x2-40.14*x4*c+31.96*x4-6.868*x2*c+.4298*x2+.1191*c-.00232;float l=dot(c,vec3(.2126,.7152,.0722));c=pow(max(c,0.),vec3(1.22));c=mix(vec3(l),c,1.);c=l*0.+mix(vec3(dot(c,vec3(.2126,.7152,.0722))),c,1.24);return I*c;}
  void main(){float z=lz(u),c0=coc(z);vec3 s=texture2D(t,u).rgb;s=min(s,vec3(30.));float R=r.y*.013;vec3 acc=s;float w=1.;
    float an=hh(gl_FragCoord.xy)*6.283;
    for(int i=0;i<32;i++){float fi=float(i)+.5;float rr=sqrt(fi/32.);float a=fi*2.39996+an;vec2 o=vec2(cos(a),sin(a))*rr*R/r;vec2 q=u+o;float zz=lz(q),c=coc(zz);if(zz>z+.02)c=min(c,c0);float m=smoothstep(rr-.18,rr+.06,c);acc+=min(texture2D(t,q).rgb,vec3(30.))*m;w+=m;}
    vec3 c=acc/w;c+=texture2D(b,u).rgb*.085;c*=ex;vec2 v=u-.5;c*=1.-dot(v,v)*.72;
    c=agx(c);c=max(c,0.);c=mix(c,c*vec3(1.03,1.,.95),.6);float g=hh(gl_FragCoord.xy+fract(uT)*91.7)-.5;c+=g*.028*(1.-.6*dot(c,vec3(.33)));
    gl_FragColor=vec4(c*fade,1.);}`, { t: T(), d: T(), b: T(), r: { value: new THREE.Vector2() }, n: { value: .02 }, f: { value: 40 }, fd: { value: 2 }, ap: { value: .2 }, uT: U.time, ex: { value: 1 }, fade: { value: 0 }, dawn: U.dawn });
let W = 1, H = 1, dpr = Math.min(devicePixelRatio || 1, 2);
function size() {
  W = innerWidth; H = innerHeight; gl.setPixelRatio(dpr); gl.setSize(W, H, false); const w = Math.floor(W * dpr), h = Math.floor(H * dpr);
  rt?.dispose(); rt?.depthTexture?.dispose(); mips.forEach(m => m.dispose()); rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 }); rt.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  mips = []; for (let i = 1, a = w >> 1, b = h >> 1; i < 7 && b > 7 && a > 7; i++, a >>= 1, b >>= 1) mips.push(new THREE.WebGLRenderTarget(a, b, { type: THREE.HalfFloatType, depthBuffer: false }));
  cam.aspect = W / H; fin.uniforms.r.value.set(w, h); if (dust) dust.material.uniforms.px.value = h; cam.updateProjectionMatrix();
}
function draw(m, t) { quad.material = m; gl.setRenderTarget(t); gl.render(qs, qc); }
function render() {
  gl.setRenderTarget(rt); gl.clear(); gl.render(scene, cam);
  let src = rt.texture, sw = rt.width, sh = rt.height; mips.forEach((m, i) => { down.uniforms.t.value = src; down.uniforms.p.value.set(1 / sw, 1 / sh); down.uniforms.k.value = i ? 0 : 1; draw(down, m); src = m.texture; sw = m.width; sh = m.height; });
  gl.autoClear = false; for (let i = mips.length - 1; i > 0; i--) { upm.uniforms.t.value = mips[i].texture; upm.uniforms.p.value.set(.5 / mips[i].width, .5 / mips[i].height); draw(upm, mips[i - 1]); } gl.autoClear = true;
  fin.uniforms.t.value = rt.texture; fin.uniforms.d.value = rt.depthTexture; fin.uniforms.b.value = mips[0].texture; draw(fin, null);
}


// ------------------------------------------------------------------ Dum-E: cut the lamp at its elbow so the head can move
const head = new THREE.Group();
function rigLamp() {
  const joint = V(-.7357, 1.781, 1.452), cutY = 1.437, metal = groups.lamp.find(m => m.geometry.index.count > 9000) || groups.lamp[0]; head.position.copy(joint); scene.add(head);
  for (const m of groups.lamp) { if (m === metal) continue; head.attach(m); }
  const g = metal.geometry, P = g.attributes.position, ix = g.index.array, A = [], B = [], v = new THREE.Vector3(), M = metal.matrixWorld;
  for (let i = 0; i < ix.length; i += 3) { let y = 0; for (let k = 0; k < 3; k++) y += v.fromBufferAttribute(P, ix[i + k]).applyMatrix4(M).y / 3; (y < cutY ? A : B).push(ix[i], ix[i + 1], ix[i + 2]); }
  const h = metal.clone(); h.geometry = g.clone(); h.geometry.setIndex(A); g.setIndex(B); metal.parent.add(h); h.updateMatrixWorld(); head.attach(h);
}
// ------------------------------------------------------------------ AXIOM: a small network strung between the chess pieces
const SQ = (f, r) => V(-.75 + .1670 - (r) * .04779, 1.27 + (f - 3.5) * .04763, .46), NET = { g1: [6, 0], e1: [4, 0], f3: [5, 2], h6: [7, 5], c5: [2, 4], d7: [3, 6], b7: [1, 6], a8: [0, 7], g8: [6, 7] };
const EDGES = [['g1', 'e1'], ['g1', 'f3'], ['e1', 'c5'], ['f3', 'd7'], ['f3', 'h6'], ['h6', 'g8'], ['d7', 'g8'], ['c5', 'd7'], ['c5', 'b7'], ['b7', 'a8'], ['a8', 'g8'], ['e1', 'f3']], links = []; const net = { g: new THREE.Group(), path: [], busy: false, sent: 0, on: { value: 0 } };
function buildNet() {
  const top = k => { const p = SQ(...NET[k]); p.y += { g1: .150, g8: .150, h6: .140, c5: .140 }[k] || .100; return p; };
  for (const [a, b] of EDGES) { const p = top(a), q = top(b), m = p.clone().add(q).multiplyScalar(.5); m.y = Math.max(p.y, q.y) + .012 + p.distanceTo(q) * .16; const u = { uT: U.time, on: net.on, live: { value: 0 }, cut: { value: 0 }, dir: { value: 1 } };
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(p, m, q), 36, .0011, 6), new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: 'varying float x;void main(){x=uv.x;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: 'varying float x;uniform float uT,on,live,cut,dir;void main(){float k=dir>0.?x:1.-x;float d=fract(k*2.-uT*1.5);float p=smoothstep(.55,1.,d)*smoothstep(1.,.96,d);float gap=smoothstep(.0,.04,abs(x-.5)-.13*cut);vec3 c=mix(vec3(.20,.17,.12),vec3(1.5,.95,.42),live)*(.55+live*.5)+vec3(5.,3.2,1.5)*p*live;c=mix(c,vec3(2.2,.32,.16)*(.6+.4*sin(uT*14.)),cut);gl_FragColor=vec4(c*gap*on,1.);}' }));
    mesh.renderOrder = 6; net.g.add(mesh); links.push({ a, b, u, mesh, down: false }); }
  for (const k of ['g1', 'g8']) { const r = new THREE.Mesh(new THREE.RingGeometry(.017, .0195, 40), new THREE.ShaderMaterial({ uniforms: { on: net.on }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, vertexShader: 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'uniform float on;void main(){gl_FragColor=vec4(vec3(2.4,1.5,.65)*on,1.);}' })); r.rotation.x = -Math.PI / 2; r.position.copy(SQ(...NET[k])); r.position.y += .0165; net.g.add(r); }
  net.g.visible = false; scene.add(net.g); route();
}
function find() { const q = [['g1']], seen = new Set(['g1']); while (q.length) { const p = q.shift(), n = p.at(-1); if (n === 'g8') return p; for (const l of links) if (!l.down) { const m = l.a === n ? l.b : l.b === n ? l.a : 0; if (m && !seen.has(m)) { seen.add(m); q.push([...p, m]); } } } }
function route() { const p = find(); net.path = p || []; for (const l of links) { let v = 0; for (let i = 0; i + 1 < net.path.length; i++) if (l.a === net.path[i] && l.b === net.path[i + 1]) v = 1; else if (l.b === net.path[i] && l.a === net.path[i + 1]) v = -1; l.on = !!v; if (v) l.u.dir.value = v; } return p; }
const wait = ms => new Promise(r => setTimeout(r, still ? ms / 3 : ms)), say = (id, t, c = '') => { const n = $(id); n.textContent = t; n.className = 'say ' + c; };
async function cutLink() {
  if (net.busy) return; net.busy = true; $('cut').disabled = true; const live = links.filter(l => l.on), l = live[Math.floor(Math.random() * live.length)], nm = l => `${l.a} to ${l.b}`; l.down = true; l.on = false; links.forEach(x => x.on = false); snd.click(); say('net', 'Nothing is arriving at g8.', 'bad'); await wait(1100);
  say('net', `Fault found: ${nm(l)} has stopped answering.`, 'bad'); await wait(1400);
  if (route()) say('net', `Repair: sending traffic through ${net.path.slice(1, -1).join(', ')} instead.`); else { const back = links.find(x => x.down && x !== l) || l; back.down = false; route(); say('net', `No way round is left, so it brought ${nm(back)} back up.`); }
  snd.wood(); await wait(1500); for (let i = 0; i <= 20; i += 4) { say('net', `Checking: ${i} of 20 test messages arrived.`); await wait(150); } say('net', 'Checked: 20 of 20 test messages arrived.', 'good'); $('cut').disabled = false; $('cut').textContent = 'Cut another link'; net.busy = false;
}

// ------------------------------------------------------------------ the route: one stop per project
const STOPS = {
  intro: { eye: V(.98, -1.72, 1.52), at: V(-.72, 1.0, .88), wide: 1 },
  clock: { eye: V(.13, 1.02, 1.58), at: V(.27, 1.97, 1.655), pin: V(.27, 1.94, 1.66), hit: [[V(.27, 1.95, 1.66), .36, .12, .36]] },
  radio: { eye: V(.80, 1.02, 1.13), at: V(.95, 1.74, .87), pin: V(.93, 1.70, .92), hit: [[V(.93, 1.74, .87), .27, .24, .26]] },
  envelope: { eye: V(1.24, 1.36, 1.12), at: V(1.27, 1.63, .77), pin: V(1.27, 1.6, .78), hit: [[V(1.27, 1.6, .77), .22, .17, .06]] },
  amber: { eye: V(1.37, 1.33, .90), at: V(1.475, 1.59, .795), pin: V(1.475, 1.585, .82), hit: [[V(1.475, 1.585, .8), .13, .13, .12]] },
  books: { eye: V(1.02, 1.12, 1.52), at: V(1.26, 1.86, 1.47), pin: V(1.3, 1.84, 1.5), hit: [[V(1.32, 1.88, 1.66), 1.25, .2, .66]] },
  camera: { eye: V(-.42, -1.0, 1.42), at: V(-1.40, -.33, 1.24), pin: V(-1.42, -.38, 1.36), hit: [[V(-1.42, -.38, 1.28), .36, .4, .42], [V(-1.42, -.38, .6), .6, .6, 1.1]] },
  lamp: { eye: V(-.24, .66, 1.12), at: V(-.72, 1.76, 1.32), pin: V(-.735, 1.68, 1.3), hit: [[V(-.72, 1.75, 1.32), .42, .42, .4]] },
  chair: { eye: V(.82, .02, 1.12), at: V(.02, 1.22, .42), pin: V(.08, 1.2, .50), hit: [[V(.10, 1.26, .4), .6, .85, .75]] },
  board: { eye: V(-.12, .56, 1.02), at: V(-.76, 1.27, .53), pin: V(-.75, 1.27, .62), hit: [[V(-.75, 1.27, .54), .62, .62, .2]] },
  end: { eye: V(.52, .30, 1.30), at: V(-1.75, .86, .98), wide: 1 }
};
const KEYS = Object.keys(STOPS), N = KEYS.length, arts = KEYS.map(k => document.querySelector(`article[data-k=${k}]`)), road = $('road'), pins = {}, hits = [], ray = new THREE.Raycaster(), IX = Object.fromEntries(KEYS.map((k, i) => [k, i]));
const step = () => innerHeight * 1.3, resizeRoad = () => { road.style.height = (N - 1) * step() + innerHeight + 'px'; };
const jump = (k, now) => scrollTo({ top: IX[k] * step(), behavior: still || now ? 'instant' : 'smooth' });
function buildHits() {
  for (const [k, s] of Object.entries(STOPS)) { if (!s.hit) continue; for (const [c, x, y, z] of s.hit) { const m = new THREE.Mesh(new THREE.BoxGeometry(x, z, y)); m.position.copy(c); m.updateMatrixWorld(); m.userData.k = k; hits.push(m); }
    const b = document.createElement('button'), e = document.createElement('em'); b.className = 'pin off'; e.textContent = arts[IX[k]].dataset.n; b.setAttribute('aria-label', 'Go to ' + e.textContent); b.append(e); b.onclick = () => jump(k); $('pins').append(b); pins[k] = b; }
}
let pos = 0, ready = false; const sm = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * x * (x * (x * 6 - 15) + 10); };
const angs = v => [Math.atan2(v.x, v.z), Math.asin(clamp(v.y / v.length(), -1, 1))], vec = (y, p) => new THREE.Vector3(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p));
function shot(k) { const s = STOPS[k], asp = W / H, d = s.eye.clone().sub(s.at); return { p: s.wide ? s.eye.clone() : s.at.clone().add(d.multiplyScalar(asp < .8 ? 1.24 : 1.1)), at: s.at }; }
const LIFT = { intro: 1.25, clock: 1.75, books: 2.1, camera: 1.35, end: 1.7, lamp: 1.05 }; let lift = 1.25;
const look = { x: 0, y: 0, tx: 0, ty: 0 }; let off = [0, 0], fov = 0, active = -1, liveAt = -1; const ah = [];
function moveCam(dt, t) {
  const goal = scrollY / step(); pos += (goal - pos) * (still ? 1 : Math.min(1, dt * 6)); const i = clamp(Math.floor(pos), 0, N - 2), f = clamp(pos - i), e = sm(.26, .84, f), a = shot(KEYS[i]), b = shot(KEYS[i + 1]);
  const da = a.at.clone().sub(a.p), db = b.at.clone().sub(b.p), ga = angs(da), gb = angs(db), m = (x, y) => x + (y - x) * e, turn = Math.atan2(Math.sin(gb[0] - ga[0]), Math.cos(gb[0] - ga[0])), W0 = STOPS[KEYS[i]].wide ? 1 : 0, W1 = STOPS[KEYS[i + 1]].wide ? 1 : 0;
  look.x += (look.tx - look.x) * Math.min(1, dt * 4); look.y += (look.ty - look.y) * Math.min(1, dt * 4); const sw = still ? 0 : 1, wide = m(W0, W1), calm = active === IX.lamp || active === IX.amber ? .25 : 1;
  const drift = sw * ((f < .5 ? f : f - 1) * .12) * (1 - wide * .5), nx = sw * Math.sin(t * .41) * .0035 + look.x * (.16 + wide * .3) * calm + drift, ny = sw * Math.sin(t * .53 + 1) * .003 + look.y * .12 * calm;
  const far = a.at.distanceTo(b.at), p = a.p.clone().lerp(b.p, e), arc = Math.sin(e * Math.PI); p.y += arc * .05 * Math.min(1, far); p.z += arc * .16 * Math.min(1, far * .6) * (W0 || W1 ? 0 : 1); const th = ga[0] + turn * e + nx * wide, ph = m(ga[1], gb[1]) + ny * wide, r = m(da.length(), db.length()), c = p.clone().addScaledVector(vec(ga[0] + turn * e, m(ga[1], gb[1])), r);
  cam.position.copy(c).addScaledVector(vec(ga[0] + turn * e + nx, clamp(m(ga[1], gb[1]) + ny, -1.45, 1.2)), -r).lerp(p, wide); cam.position.x = clamp(cam.position.x, -2.08, 2.08); cam.position.z = clamp(cam.position.z, -1.9, 1.9);
  cam.lookAt(c.clone().lerp(cam.position.clone().add(vec(th, ph).multiplyScalar(r)), wide)); if (sw) cam.rotateZ(Math.sin(e * Math.PI * 2) * -.012 * Math.sign(turn));
  const asp = W / H, fw = asp < .8 ? 70 : asp < 1.3 ? 60 : 50, fn = asp < .8 ? 50 : 36, tf = m(W0 ? fw : fn, W1 ? fw : fn) + arc * 5; fov = fov ? fov + (tf - fov) * Math.min(1, dt * 7) : tf; cam.fov = fov;
  const side = W >= 900, hh = k => side ? 0 : Math.min(H * .6, (ah[k] || 300) + 16) * (STOPS[KEYS[k]].wide ? .55 : .5), tx = side ? -W * (.17 - wide * .09) : 0, ty = m(hh(i), hh(i + 1)); off[0] += (tx - off[0]) * Math.min(1, dt * 7); off[1] += (ty - off[1]) * Math.min(1, dt * 7);
  cam.setViewOffset(W, H, off[0], off[1], W, H); cam.updateProjectionMatrix();
  const u = fin.uniforms, fd = m(W0 ? 3.2 : da.length(), W1 ? 3 : db.length()); u.fd.value = fd; u.ap.value = .05 + .25 * (1 - wide) * (1 - arc * .7); lift = m(LIFT[KEYS[i]] || 1, LIFT[KEYS[i + 1]] || 1);
  const near = clamp(Math.round(pos), 0, N - 1); arts.forEach((n, k) => { const d = Math.abs(pos - k), o = 1 - sm(.26, .44, d), on = o > .01; if (on !== n._on) { n._on = on; n.classList.toggle('on', on); } if (on || n._o) { n.style.opacity = o; n.style.transform = `translate3d(0,${still ? 0 : ((k - pos) * 60).toFixed(1)}px,0)`; n._o = on; } const lv = o > .55 && ready; if (lv !== n._l) { n._l = lv; n.classList.toggle('live', lv); n.inert = !lv; } });
  if (near !== active) { const was = active; active = near; if (was >= 0) { snd.step(); leave(KEYS[was]); try { history.replaceState(null, '', near ? '#' + arts[near].dataset.id : location.pathname + location.search); } catch (e) {} } rail.forEach((b, k) => b.setAttribute('aria-current', k === near ? 'step' : 'false')); enter(KEYS[near]); }
  rail.forEach((b, k) => { const q = side ? clamp(1 - Math.abs(pos - k)) : clamp(pos - k + 1); if (Math.abs((b._q ?? -1) - q) > .004) { b._q = q; b.style.setProperty('--p', q.toFixed(3)); b.style.setProperty('--q', q > .5 ? 1 : 0); } });
  story(dt, t);
}
const measure = () => arts.forEach((a, k) => ah[k] = a.offsetHeight); new ResizeObserver(measure).observe(document.body); arts.forEach(a => new ResizeObserver(measure).observe(a));
const rail = arts.map((a, k) => { const b = document.createElement('button'), i = document.createElement('i'), n = document.createElement('span'); n.textContent = a.dataset.n; b.setAttribute('aria-label', a.dataset.n); b.append(n, i); b.onclick = () => jump(KEYS[k]); $('rail').append(b); return b; });
for (const h of document.querySelectorAll('h1,h2')) { const t = h.textContent; h.setAttribute('aria-label', t); h.replaceChildren(...t.split(' ').flatMap((w, i) => { const o = document.createElement('span'), n = document.createElement('span'); o.className = 'w'; o.setAttribute('aria-hidden', 'true'); n.textContent = w; n.style.setProperty('--i', i); o.append(n); return i ? [' ', o] : [o]; })); }

// ------------------------------------------------------------------ what each object does
let lampT = 1, lastProbe = 0, env0, glow = 0, scrubT = null, scrubAt = 0; const aim = new THREE.Vector3(-.3, .9, -.6), aimT = new THREE.Vector3().copy(aim), tq = new THREE.Quaternion(), DOWN = new THREE.Vector3(0, -1, 0); let poke = -9;
function enter(k) { if (k === 'clock') scrubTo(nowH(), true); if (k === 'camera' && !log.length) addLog('Room opened'); if (k === 'board' && !net.busy) say('net', 'Messages are travelling from g1 to g8.'); if (k === 'chair' && !$('task').childElementCount) deal(0); }
function leave(k) { if (k === 'clock') scrubT = null; if (k === 'radio') snd.hush(); }
function story(dt, t) {
  const near = (k, a, b) => sm(a, b, pos - IX[k]), here = k => clamp(1 - Math.abs(pos - IX[k]) * 2.4);
  const d = sm(IX.lamp + .6, N - 1.15, pos); if (Math.abs(d - dawn) > .0005 || Math.abs(lampT - lampOn) > .002) { dawn = d; lampOn += (lampT - lampOn) * Math.min(1, dt * 7); if (Math.abs(lampT - lampOn) <= .002) lampOn = lampT; U.rain.value = 1 - clamp(dawn * 1.5); applyLight(); snd.weather(U.rain.value); const s = dawn + lampOn * .6; if (Math.abs(s - lastProbe) > .16 || ((dawn === 1 || dawn === 0) && s !== lastProbe && lampOn === lampT)) { lastProbe = s; probe(); } }
  const n = node, L = n.envletter; if (!env0) env0 = { q: n.envflap.quaternion.clone(), off: n.envwax.position.clone().sub(n.envflap.position), lp: L.position.clone(), lq: L.quaternion.clone() };
  const o = near('envelope', -.34, -.04), l = near('envelope', -.14, .16), ax = new THREE.Vector3(1, 0, 0), q = new THREE.Quaternion().setFromAxisAngle(ax, -2.75 * o);
  n.envflap.quaternion.copy(env0.q).multiply(q); n.envwax.quaternion.copy(env0.q).multiply(q); n.envwax.position.copy(n.envflap.position).add(env0.off.clone().applyQuaternion(env0.q.clone().invert()).applyQuaternion(q).applyQuaternion(env0.q));
  L.visible = l > .001; L.position.copy(env0.lp).addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(env0.lq), l * .088); L.position.y += .0015 + l * .012 + Math.sin(l * Math.PI) * .01; L.quaternion.copy(env0.lq).multiply(new THREE.Quaternion().setFromAxisAngle(ax, .16 * l));
  // books come off the shelf one after another, as if somebody were checking them
  picks ||= pickBooks(); picks.forEach((b, i) => { const s = near('books', -.36 + i * .09, -.12 + i * .09) * (1 - near('books', .2, .44)); b.n.position.set(0, 0, s * (.052 + .012 * (i % 2))); });
  // amber
  if (amber) amber.rotation.y += ((turnT) - amber.rotation.y) * Math.min(1, dt * 7) + (here('amber') && !drag && !still ? dt * .12 : 0) * 0;
  // radio warms while it speaks
  glow += ((snd.talking ? 1 : 0) - glow) * Math.min(1, dt * 9); if (radioMat) radioMat.emissiveIntensity = 1.1 + glow * (1.6 + Math.sin(t * 31) * .5);
  // Dum-E looks at the pointer; left alone it looks around the room
  const hl = here('lamp'); if (hl > .02 && !still) { if (t - poke > 3.2) aimT.set(Math.sin(t * .7) * .62 + Math.sin(t * .31) * .25, .75 + Math.sin(t * .9) * .18, -.55 + Math.cos(t * .53) * .5); } else aimT.set(0, 1, 0);
  aim.lerp(aimT, Math.min(1, dt * 5.5)); const dir = new THREE.Vector3(aim.x, -Math.max(.42, aim.y), -aim.z).normalize().lerp(DOWN, 1 - hl).normalize(); tq.setFromUnitVectors(DOWN, dir); head.quaternion.copy(tq); U.aim.value.set(dir.x, dir.y, dir.z, hl * lampOn); U.bulb.value.copy(head.position).addScaledVector(dir, .2); DEBUG.spot.position.copy(U.bulb.value);
  // network
  const hb = here('board'); net.g.visible = hb > .01; net.on.value = Math.min(1, hb * 1.5); for (const k of links) { k.u.live.value += ((k.on ? 1 : 0) - k.u.live.value) * Math.min(1, dt * 5); k.u.cut.value += ((k.down ? 1 : 0) - k.u.cut.value) * Math.min(1, dt * 8); }
}
let picks = null, amber = null, turnT = 0; const pickBooks = () => { const c = new THREE.Vector3(), out = []; for (const k in node) if (/^book\d+$/.test(k)) { new THREE.Box3().setFromObject(node[k]).getCenter(c); if (c.y < 1.62 && c.x > .98 && c.x < 1.5) out.push({ n: node[k], x: c.x }); } out.sort((a, b) => a.x - b.x); return out.filter((_, i) => i % 3 === 1).slice(0, 5); };
function rigAmber() { const b = new THREE.Box3(); for (const m of groups.amber) b.expandByObject(m); amber = new THREE.Group(); b.getCenter(amber.position); scene.add(amber); for (const m of [...groups.amber]) amber.attach(m); }

// Shift Book
const nowH = () => { const d = new Date(); return Math.floor((d.getHours() + d.getMinutes() / 60) * 4) / 4; }, STAFF = [['Asha', 6, 14], ['Devon', 10, 18], ['Mei', 14, 21.5], ['Luis', 0, 6]], roster = $('roster'), scrub = $('scrub'), HH = h => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round(h % 1 * 60)).padStart(2, '0')}`; let covered = false;
STAFF.forEach(s => { const li = document.createElement('li'), n = document.createElement('span'), b = document.createElement('b'), i = document.createElement('i'); n.textContent = s[0]; i.style.setProperty('--a', s[1]); i.style.setProperty('--b', s[2]); b.append(i); li.append(n, b); roster.append(li); s.li = li; s.bar = i; });
const nowLine = document.createElement('li'); nowLine.className = 'now'; nowLine.setAttribute('aria-hidden', 'true'); const nl = document.createElement('i'); nowLine.append(nl); roster.append(nowLine);
function scrubTo(h, reset) { scrub.value = h; nl.style.left = h / 24 * 100 + '%'; scrub.setAttribute('aria-valuetext', HH(h)); if (reset) scrubT = null; const on = STAFF.filter(s => h >= s[1] && h < s[2]); STAFF.forEach(s => s.li.classList.toggle('on', on.includes(s))); const names = on.map(s => s[0]); if (names.length) say('who', `${HH(h)}. ${names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) + ' are' : names[0] + ' is'} on.`); else say('who', `${HH(h)}. Nobody is on.`, 'bad'); $('cover').hidden = names.length > 0 || covered; }
scrub.oninput = () => { scrubT = +scrub.value; scrubAt = performance.now(); scrubTo(scrubT); snd.tick(1); };
$('cover').onclick = () => { covered = true; STAFF[2][2] = 24; STAFF[2].bar.style.setProperty('--b', 24); STAFF[2].bar.animate?.([{ transform: 'scaleX(.75)' }, { transform: 'none' }], { duration: still ? 0 : 500, easing: 'cubic-bezier(.16,1,.3,1)' }); scrubTo(+scrub.value); say('who', 'Covered. Mei stays until midnight.', 'good'); snd.wood(); };

// EyeVoice
const WORDS = [['Yes', 'Yes.'], ['No', 'No, thank you.'], ['Water', 'Water, please.'], ['Window', 'Open the window, please.'], ['I’m okay', 'I’m okay.'], ['Morning', 'Good morning.']];
WORDS.forEach(([w, line], i) => { const b = document.createElement('button'), s = document.createElement('span'); let tm; s.textContent = w; b.append(s); const go = () => { b.classList.remove('dw'); b.classList.add('ok'); setTimeout(() => b.classList.remove('ok'), 700); say('said', '“' + line + '”', 'good'); snd.word(i); }, on = () => { clearTimeout(tm); b.classList.add('dw'); tm = setTimeout(go, 850); }, offf = () => { clearTimeout(tm); b.classList.remove('dw'); };
  b.addEventListener('pointerdown', on); b.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse' && navigator.userActivation?.hasBeenActive) on(); }); for (const k of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(k, e => { if (!(k === 'pointerup' && e.pointerType === 'mouse')) offf(); }); b.addEventListener('contextmenu', e => e.preventDefault()); b.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); go(); } }); $('words').append(b); });

// Aethon Sentinel: a real hash chain. Each entry's fingerprint is made from its text plus the fingerprint before it.
const log = [], TICK = 'M3 8.5l3.2 3.2L13 4.8', CROSS = 'M4 4l8 8M12 4l-8 8'; let sealing = Promise.resolve();
const hash = async t => { try { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(x => x.toString(16).padStart(2, '0')).join(''); } catch (e) { let h = 2166136261; for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(16).padStart(8, '0'); } };
const addLog = text => sealing = sealing.then(async () => { const d = new Date(), at = d.toTimeString().slice(0, 8), prev = log.at(-1)?.seal || 'start', t = `${at} ${text}`; log.push({ was: t, text: t, seal: await hash(prev + t) }); if (log.length > 4) log.shift(); await drawLog(); });
async function drawLog() { let prev = log.first ?? null, bad = -1; const rows = []; for (let i = 0; i < log.length; i++) { const e = log[i]; if (bad < 0 && e.text !== e.was) bad = i; const broken = bad >= 0, li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('span'), c = document.createElement('code'); s.textContent = e.text; c.textContent = (broken ? await hash((log[i - 1]?.seal || '') + e.text + bad) : e.seal).slice(0, 6); b.append(s, c); b.insertAdjacentHTML('beforeend', `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${broken ? CROSS : TICK}"/></svg>`); b.classList.toggle('bad', broken); b.setAttribute('aria-label', `${e.text}. ${broken ? 'Does not match' : 'Matches'}. Tamper with this entry`); b.onclick = () => { if (e.text !== e.was) return; log.forEach(x => x.text = x.was); e.text = e.was.slice(0, 9) + 'Nothing happened'; snd.click(); drawLog(); }; li.append(b); rows.push(li); }
  $('log').replaceChildren(...rows); $('undo').hidden = bad < 0; $('shoot').hidden = bad >= 0; if (bad < 0) say('chain', log.length > 1 ? 'Every entry matches. Tap one to change it.' : 'The record has started.'); else say('chain', bad < log.length - 1 ? `Caught. Entry ${bad + 1} was changed, so everything after it fails too.` : `Caught. Entry ${bad + 1} was changed.`, 'bad'); }
$('undo').onclick = () => { log.forEach(x => x.text = x.was); drawLog(); }; $('shoot').onclick = () => { snd.shutter(); $('flash').animate?.([{ opacity: 0 }, { opacity: still ? .1 : .85, offset: .08 }, { opacity: 0 }], { duration: 620, easing: 'ease-out' }); addLog('Photo taken'); };

// Dum-E
$('lampb').onclick = () => { snd.click(); lampT = lampT ? 0 : 1; $('lampb').textContent = lampT ? 'Switch it off' : 'Switch it on'; };
if (matchMedia('(hover:hover)').matches) $('lampcopy').textContent = 'A desk lamp that looks back. The real one follows your face; this one follows your pointer.';
function lookAtPointer(e) { if (active !== IX.lamp) return; poke = U.time.value; const x = e.clientX / W * 2 - 1, y = 1 - e.clientY / H * 2, side = W >= 900; aimT.set(clamp((x - (side ? .34 : 0)) * 1.1, -1, 1), clamp(.55 - (y - .1) * .9, .35, 1.4), -.75); }

// Kestrel: a sample first morning
const TASKS = [{ q: 'Monday, 08:40. The office printer is dead and payroll has to go out by noon. What do you do first?', o: [['Ask payroll what they need printed', 'Good call. They only need a PDF sent to the bank. The printer can wait until after lunch.', 1], ['Start fixing the printer', 'It takes two hours. Payroll never needed paper, but you didn’t know that because you didn’t ask.', 0], ['Order a new printer', 'It arrives on Thursday. Payroll is still waiting.', 0]] }, { q: 'Monday, 14:10. A customer says the website is slow. Your manager wants an answer by three.', o: [['Measure it before changing anything', 'It’s one oversized photo on the home page. You fix it and show the before and after times.', 1], ['Move to a bigger server', 'The bill doubles and the page is still slow.', 0], ['Say it looks fine to you', 'It does, on office wifi. The customer is on a phone.', 0]] }];
function deal(i) { const t = TASKS[i], p = document.createElement('p'), o = document.createElement('div'); p.textContent = t.q; o.className = 'opt'; for (const [a, r, ok] of t.o) { const b = document.createElement('button'); b.textContent = a; b.onclick = () => { snd.click(); const n = document.createElement('p'), row = document.createElement('div'); n.textContent = r; n.className = 'say ' + (ok ? 'good' : ''); row.className = 'row'; const add = (x, f, c) => { const z = document.createElement('button'); z.className = c; z.textContent = x; z.onclick = f; row.append(z); }; if (!ok) add('Try again', () => deal(i), 'act'); else if (TASKS[i + 1]) add('Next task', () => deal(i + 1), 'act'); else add('Start the day over', () => deal(0), 'act alt'); $('task').replaceChildren(n, row); }; o.append(b); } $('task').replaceChildren(p, o); }
$('cut').onclick = cutLink;

// ------------------------------------------------------------------ hands on
let drag = null; canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, m: 0, sx: look.tx, st: turnT }; lookAtPointer(e); });
addEventListener('pointermove', e => { lookAtPointer(e); if (drag) { const dx = e.clientX - drag.x; drag.m = Math.max(drag.m, Math.hypot(dx, e.clientY - drag.y)); if (drag.m > 8) { if (active === IX.amber) turnT = drag.st + dx / W * 7; else look.tx = clamp(drag.sx + dx / W * 2.4, -1.2, 1.2); } } else if (e.pointerType === 'mouse') { look.tx = (.5 - e.clientX / W) * .55; look.ty = (.5 - e.clientY / H) * .4; if (e.target === canvas) canvas.classList.toggle('hot', !!pick(e.clientX, e.clientY)); } });
const drop = e => { if (drag && e.type === 'pointerup' && drag.m < 9) { const k = pick(e.clientX, e.clientY); if (k && IX[k] !== active) jump(k); } if (drag && e.pointerType !== 'mouse') look.tx = 0; drag = null; }; addEventListener('pointerup', drop); addEventListener('pointercancel', drop);
function pick(x, y) { if (!ready) return; ray.setFromCamera(new THREE.Vector2(x / W * 2 - 1, 1 - y / H * 2), cam); return ray.intersectObjects(hits, false)[0]?.object.userData.k; }
addEventListener('keydown', e => { if ($('list').open || e.target.matches?.('input') || !/^(ArrowRight|ArrowLeft)$/.test(e.key)) return; jump(KEYS[clamp(Math.round(pos) + (e.key === 'ArrowRight' ? 1 : -1), 0, N - 1)]); });
const pv = new THREE.Vector3(); function movePins() { const show = ready && (pos < .22 || pos > N - 1.2); for (const k in pins) { pv.copy(STOPS[k].pin).project(cam); const y = (.5 - pv.y * .5) * H, x = (pv.x * .5 + .5) * W, on = show && pv.z < 1 && Math.abs(pv.x) < .93 && y > 80 && y < (W < 900 ? H - (ah[pos < 1 ? 0 : N - 1] || 300) - 14 : H - 40) && (W < 900 || x > W * .3 || pos < 1); if (on !== pins[k]._on) { pins[k]._on = on; pins[k].classList.toggle('off', !on); pins[k].tabIndex = on ? 0 : -1; } if (on) pins[k].style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`; } }

// ------------------------------------------------------------------ sound: the room is silent until asked
const snd = (() => {
  let ac, out, rain, sea, nb, on = false, voice, talking = false; const noise = s => { const b = ac.createBuffer(1, ac.sampleRate * s, ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return b; };
  const Nn = (buf, loop) => { const n = ac.createBufferSource(); n.buffer = buf; n.loop = loop; return n; }, G = v => { const g = ac.createGain(); g.gain.value = v; return g; }, F = (t, f, q = .7) => { const x = ac.createBiquadFilter(); x.type = t; x.frequency.value = f; x.Q.value = q; return x; }, ch = (...a) => (a.reduce((x, y) => (x.connect(y), y)), a[0]);
  const hit = (f, q, d, g, t = 0, ty = 'bandpass') => { if (!ac || !on) return; const n = Nn(nb), e = G(0), at = ac.currentTime + t; ch(n, F(ty, f, q), e, out); e.gain.setValueAtTime(g, at); e.gain.exponentialRampToValueAtTime(.0001, at + d); n.start(at, Math.random()); n.stop(at + d + .05); };
  function boot() { const A = window.AudioContext || window.webkitAudioContext; if (!A) return false; try { ac = new A(); out = G(0); out.connect(ac.destination); nb = noise(2); const lb = noise(7); rain = G(U.rain.value); rain.connect(out); ch(Nn(lb, true), F('lowpass', 520), G(.16), rain).start(); ch(Nn(lb, true), F('bandpass', 3400, .5), G(.028), rain).start(0, 2.2); sea = G(0); ch(Nn(lb, true), F('lowpass', 380), sea, out).start(0, 1); const pat = () => { if (U.rain.value > .1 && !document.hidden) hit(1800 + Math.random() * 3200, 5, .03 + Math.random() * .03, .03 * Math.random() * U.rain.value); setTimeout(pat, 30 + Math.random() * 130); }; pat(); return true; } catch (e) { ac = null; return false; } }
  return {
    get talking() { return talking; }, toggle(v = !on) { if (!ac && !boot()) return false; ac.resume?.(); on = v; out.gain.setTargetAtTime(on ? .9 : 0, ac.currentTime, .25); return on; },
    weather(r) { if (ac) { rain.gain.setTargetAtTime(r, ac.currentTime, .4); sea.gain.setTargetAtTime((1 - r) * .09, ac.currentTime, .8); } },
    tick(l) { hit(l ? 2600 : 2100, 9, .028, active === IX.clock ? .42 : .06); }, step() { hit(150, 1.2, .13, .16, 0, 'lowpass'); }, click() { hit(2400, 3, .02, .6); hit(900, 3, .03, .5, .05); }, wood() { hit(620, 7, .07, 1.1); hit(180, 2, .1, .6); }, shutter() { hit(3200, 2, .03, .9); hit(1100, 3, .05, .9, .07); hit(2600, 2, .03, .6, .13); },
    word(i) { voice?.pause(); voice = new Audio(`./a/say${i}.mp3`); talking = true; voice.onended = voice.onpause = () => talking = false; voice.play().catch(() => talking = false); }, hush() { voice?.pause(); }, sleep(h) { if (ac) h ? ac.suspend() : ac.resume(); }
  };
})();
$('snd').onclick = () => { const v = snd.toggle(); $('snd').setAttribute('aria-pressed', v); };
$('copy').onclick = async () => { try { await navigator.clipboard.writeText('contact@aethoncore.ca'); say2('Copied. Talk soon.'); } catch (e) { say2('Couldn’t copy here. The address is contact@aethoncore.ca'); } }; const say2 = t => { $('copied').textContent = t; };
$('home').onclick = () => jump('intro'); const list = $('list'); $('all').onclick = () => { list.showModal(); document.documentElement.style.overflow = 'hidden'; }; $('close').onclick = () => list.close(); list.addEventListener('close', () => document.documentElement.style.overflow = '');
const KIND = { clock: 'Scheduling, live', radio: 'Assistive tech', envelope: 'Android app', amber: 'Published research', books: 'Research platform', camera: 'Security', lamp: 'Robotics', chair: 'Learning', board: 'Networks' };
arts.slice(1, -1).forEach(a => { const li = document.createElement('li'), b = document.createElement('button'), h = document.createElement('b'), m = document.createElement('span'); h.textContent = a.dataset.n; m.textContent = KIND[a.dataset.k]; b.append(h, m); b.onclick = () => { list.close(); jump(a.dataset.k); }; li.append(b); list.querySelector('ul').append(li); });
document.addEventListener('visibilitychange', () => snd.sleep(document.hidden)); const byHash = () => { const a = arts.find(a => '#' + a.dataset.id === location.hash); return a?.dataset.k; }; addEventListener('hashchange', () => { const k = byHash(); if (k && IX[k] !== active) jump(k); });

// ------------------------------------------------------------------ run
let last = 0, sec = -1, slow = 0, frames = 0, lw = 0;
function frame(now) {
  requestAnimationFrame(frame); const raw = (now - last) / 1000, dt = Math.min(.05, raw || .016); last = now; U.time.value += dt;
  { const d = new Date(), s = d.getSeconds(), f = d.getMilliseconds() / 1000, k = s - Math.exp(-f * 26) * Math.cos(f * 60); let hm = -(d.getMinutes() + s / 60) * Math.PI / 30, hh = -(d.getHours() % 12 + d.getMinutes() / 60) * Math.PI / 6; if (scrubT !== null) { hm = -(scrubT % 1) * Math.PI * 2; hh = -(scrubT % 12) * Math.PI / 6; if (now - scrubAt > 9000) scrubTo(nowH(), true); } const go = (h, a) => { const c = h.rotation.z, df = Math.atan2(Math.sin(a - c), Math.cos(a - c)); h.rotation.z = c + df * Math.min(1, dt * 14); }; go(hands.m, hm); go(hands.h, hh); hands.s.rotation.z = -k * Math.PI / 30; if (s !== sec) { if (sec >= 0 && !document.hidden) snd.tick(s & 1); sec = s; } }
  moveCam(dt, U.time.value); movePins(); const fu = fin.uniforms; fu.fade.value = 1; fu.ex.value = (2.3 - dawn * .7 + (1 - lampOn) * 1.6 * (1 - dawn)) * lift; render();
  if (raw < .5 && ++frames > 40) { slow = slow * .95 + raw * .05; if (slow > .034 && dpr > .85 && frames > 90) { dpr = Math.max(.8, dpr * .8); size(); frames = 0; slow = 0; } }
}
function onSize() { const keep = pos; if (innerWidth === lw && Math.abs(innerHeight - H) < 140) return; lw = innerWidth; size(); resizeRoad(); measure(); if (ready) scrollTo({ top: Math.round(keep * step()), behavior: 'instant' }); }
addEventListener('resize', onSize); lw = innerWidth; size(); resizeRoad(); measure(); arts.forEach((a, i) => a.inert = i > 0); arts[0].classList.add('on', 'live'); arts[0].style.opacity = 1;
Object.assign(DEBUG, { jump, KEYS, STOPS, IX, cam, U, node, links, net, groups, set(p) { scrollTo({ top: p * step(), behavior: 'instant' }); pos = p; }, aim(x, y, z) { poke = 1e9; aimT.set(x, y, z); aim.copy(aimT); } });
load().then(() => { rigAmber(); size(); ready = true; const k = byHash(); if (k) { jump(k, true); pos = IX[k]; } $('load').textContent = 'Scroll, or tap something that glows'; DEBUG.ready = true; requestAnimationFrame(t => { last = t; frame(t); canvas.classList.add('in'); }); })
  .catch(e => { console.error(e); $('load').textContent = 'The 3D room could not be opened on this device. Every project is listed under Projects.'; DEBUG.err = String(e); });
