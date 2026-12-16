/*
 * Saturno 3D de Órbita de afecto.
 * Escena WebGL (three.js) con Saturno, anillos con sombras reales, campo de estrellas,
 * nebulosa y una luna o estrella en órbita por cada carta.
 * Si el navegador no tiene WebGL, la página sigue funcionando con la imagen de respaldo.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const ui = window.OrbitUI;
const canvas = document.getElementById('saturnCanvas');
const sceneHost = document.getElementById('scene');
const moonsLayer = document.getElementById('moons');

function supportsWebGL() {
  try {
    const probe = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (probe.getContext('webgl2') || probe.getContext('webgl')));
  } catch {
    return false;
  }
}

if (ui && canvas && sceneHost && supportsWebGL()) {
  try {
    startSaturn();
  } catch (error) {
    console.warn('[Saturno 3D] No se pudo iniciar la escena 3D; se usa la imagen de respaldo.', error);
    ui.detachRenderer?.();
  }
}

function startSaturn() {
  /* ---------- Constantes de la escena ---------- */
  const R = 10; // radio ecuatorial de Saturno
  const OBLATE = 0.905; // Saturno está achatado en los polos
  const RING_IN = R * 1.11;
  const RING_OUT = R * 2.33;
  const SUN_DIR = new THREE.Vector3(0.62, 0.44, 0.82).normalize();
  // La luz acompaña a la cámara alrededor del eje vertical: Saturno siempre se ve iluminado
  // con el mismo ángulo elegante, mires desde donde mires.
  const DEFAULT_THETA = -0.38;
  const SUN_THETA_OFFSET = Math.atan2(SUN_DIR.x, SUN_DIR.z) - DEFAULT_THETA;
  const SUN_HORIZ = Math.hypot(SUN_DIR.x, SUN_DIR.z);
  const sunDir = SUN_DIR.clone();
  const reduceMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');

  const state = {
    width: 1,
    height: 1,
    portrait: false,
    motion: true,
    hovering: false,
    showcase: true,
    moveMode: false,
    drawerOpen: false,
    shiftX: 0,
    shiftY: 0,
    baseFov: 38,
    timeScale: 1,
    simTime: (Date.now() / 1000) % 100000, // reloj compartido: las dos ven el mismo cielo
    interacted: false,
    camAnim: null,
  };

  /* ---------- Utilidades ---------- */
  function hashString(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const smooth = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  /* ---------- Renderizador ---------- */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  let pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.setClearColor(0x03050b, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 7000);
  const smallScreen = Math.min(screen.width, screen.height) < 700;
  let composer = null; // postproceso (resplandor), se activa cuando carga
  let bloomPass = null;
  let bloomAllowed = !smallScreen || (window.devicePixelRatio || 1) <= 3;

  /* ---------- Shaders compartidos ---------- */
  const NOISE_GLSL = /* glsl */ `
    vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
    vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
    vec4 permute(vec4 x){return mod289(((x*34.0)+10.0)*x);}
    vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
    float snoise(vec3 v){
      const vec2 C=vec2(1.0/6.0,1.0/3.0);
      const vec4 D=vec4(0.0,0.5,1.0,2.0);
      vec3 i=floor(v+dot(v,C.yyy));
      vec3 x0=v-i+dot(i,C.xxx);
      vec3 g=step(x0.yzx,x0.xyz);
      vec3 l=1.0-g;
      vec3 i1=min(g.xyz,l.zxy);
      vec3 i2=max(g.xyz,l.zxy);
      vec3 x1=x0-i1+C.xxx;
      vec3 x2=x0-i2+C.yyy;
      vec3 x3=x0-D.yyy;
      i=mod289(i);
      vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
      float n_=0.142857142857;
      vec3 ns=n_*D.wyz-D.xzx;
      vec4 j=p-49.0*floor(p*ns.z*ns.z);
      vec4 x_=floor(j*ns.z);
      vec4 y_=floor(j-7.0*x_);
      vec4 x=x_*ns.x+ns.yyyy;
      vec4 y=y_*ns.x+ns.yyyy;
      vec4 h=1.0-abs(x)-abs(y);
      vec4 b0=vec4(x.xy,y.xy);
      vec4 b1=vec4(x.zw,y.zw);
      vec4 s0=floor(b0)*2.0+1.0;
      vec4 s1=floor(b1)*2.0+1.0;
      vec4 sh=-step(h,vec4(0.0));
      vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
      vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
      vec3 p0=vec3(a0.xy,h.x);
      vec3 p1=vec3(a0.zw,h.y);
      vec3 p2=vec3(a1.xy,h.z);
      vec3 p3=vec3(a1.zw,h.w);
      vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
      p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
      vec4 m=max(0.5-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
      m=m*m;
      return 105.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
    }
    float fbm(vec3 p){
      float a=0.5,s=0.0;
      for(int i=0;i<5;i++){s+=a*snoise(p);p=p*2.03+vec3(1.7,9.2,3.1);a*=0.5;}
      return s;
    }
    vec3 sphereDir(vec2 uv){
      float theta=(1.0-uv.y)*3.14159265;
      float phi=uv.x*6.2831853;
      return vec3(-cos(phi)*sin(theta),cos(theta),sin(phi)*sin(theta));
    }
  `;

  // Textura de Saturno (bandas, tormentas, polo azulado). Se genera una sola vez en la GPU.
  const PLANET_BAKE_FS = /* glsl */ `
    varying vec2 vUv;
    ${NOISE_GLSL}
    void main(){
      vec3 p=sphereDir(vUv);
      float lat=p.y;
      float warp=fbm(vec3(p.x*2.4,p.y*15.0,p.z*2.4))*0.030+fbm(vec3(p.x*7.0,p.y*46.0,p.z*7.0))*0.007;
      float y=lat+warp;
      float bands=0.46*sin(y*29.0+0.6)+0.26*sin(y*63.0+2.1)+0.16*sin(y*127.0+4.0)+0.09*sin(y*241.0+1.0);
      float t=0.5+0.5*bands/0.97;
      vec3 cDark=vec3(0.50,0.39,0.29);
      vec3 cMid=vec3(0.78,0.66,0.49);
      vec3 cLight=vec3(0.95,0.88,0.72);
      vec3 col=mix(cDark,cMid,smoothstep(0.0,0.55,t));
      col=mix(col,cLight,smoothstep(0.5,1.0,t));
      float eq=exp(-pow(lat/0.17,2.0));
      col=mix(col,vec3(0.97,0.91,0.74),eq*0.42);
      float southTint=smoothstep(0.1,0.6,-lat)*0.25;
      col=mix(col,col*vec3(0.92,0.86,0.80),southTint);
      float pole=smoothstep(0.87,0.985,abs(lat));
      col=mix(col,vec3(0.60,0.63,0.66),pole*0.5);
      float storms=fbm(vec3(p.x*10.0,p.y*64.0,p.z*10.0));
      col*=0.93+0.09*storms;
      float spot=smoothstep(0.72,0.95,snoise(p*3.0+vec3(5.0)))*smoothstep(0.35,0.2,abs(lat-0.42));
      col=mix(col,vec3(0.98,0.95,0.86),spot*0.35);
      gl_FragColor=vec4(clamp(col,0.0,1.0),1.0);
    }
  `;

  // Nebulosa violeta del fondo (en tonos parecidos a la foto original).
  const NEBULA_BAKE_FS = /* glsl */ `
    varying vec2 vUv;
    ${NOISE_GLSL}
    void main(){
      vec3 d=sphereDir(vUv);
      float n1=fbm(d*1.7+vec3(3.1,1.7,0.4));
      float n2=fbm(d*3.4+vec3(-2.0,5.0,1.0));
      float clouds=smoothstep(-0.05,0.85,n1*0.65+n2*0.45+0.2);
      float band=exp(-pow(dot(d,normalize(vec3(0.25,1.0,-0.35)))/0.5,2.0));
      float hue=fbm(d*2.1+7.0)*0.5+0.5;
      vec3 indigo=vec3(0.07,0.10,0.33);
      vec3 purple=vec3(0.26,0.11,0.42);
      vec3 magenta=vec3(0.40,0.13,0.33);
      vec3 col=mix(indigo,purple,hue);
      col=mix(col,magenta,smoothstep(0.62,0.9,fbm(d*4.0+11.0)*0.5+0.5)*0.45);
      col*=clouds*(0.3+0.7*band)*1.15;
      col*=0.55+0.45*smoothstep(-0.25,0.45,fbm(d*6.5+3.0));
      col+=vec3(0.014,0.016,0.034);
      gl_FragColor=vec4(clamp(col,0.0,1.0),1.0);
    }
  `;

  const FULLSCREEN_VS = /* glsl */ `
    varying vec2 vUv;
    void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }
  `;

  /* ---------- Texturas generadas ---------- */
  const bakeTargets = [];
  function createBake(fragmentShader, width, height) {
    const target = new THREE.WebGLRenderTarget(width, height, {
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
    });
    const entry = { target, fragmentShader };
    bakeTargets.push(entry);
    renderBake(entry);
    return target.texture;
  }
  function renderBake({ target, fragmentShader }) {
    const material = new THREE.ShaderMaterial({ vertexShader: FULLSCREEN_VS, fragmentShader, depthTest: false, depthWrite: false });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    const bakeScene = new THREE.Scene();
    bakeScene.add(quad);
    const bakeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    renderer.setRenderTarget(target);
    renderer.render(bakeScene, bakeCamera);
    renderer.setRenderTarget(null);
    quad.geometry.dispose();
    material.dispose();
  }

  // Perfil radial de los anillos: D, C, B, división de Cassini, A (con Encke y Keeler) y F.
  function makeRingTexture() {
    const W = 2048;
    const data = new Uint8Array(W * 4);
    const rand = mulberry32(1987);
    const lattice = (scale) => {
      const n = Math.ceil(W / scale) + 2;
      const values = Array.from({ length: n }, () => rand());
      return (i) => {
        const x = i / scale;
        const k = Math.floor(x);
        const f = x - k;
        const s = f * f * (3 - 2 * f);
        return values[k] * (1 - s) + values[k + 1] * s;
      };
    };
    const fine = lattice(2.2);
    const mid = lattice(9);
    const broad = lattice(41);
    const toByte = (v) => Math.round(clamp(v, 0, 1) * 255);
    for (let i = 0; i < W; i++) {
      const r = (RING_IN + ((RING_OUT - RING_IN) * (i + 0.5)) / W) / R;
      let density = 0;
      let color = [0.6, 0.56, 0.5];
      if (r < 1.236) {
        density = 0.035 * smooth(1.11, 1.2, r);
        color = [0.48, 0.45, 0.42];
      } else if (r < 1.527) {
        const t = (r - 1.236) / (1.527 - 1.236);
        density = 0.1 + 0.12 * t + 0.1 * Math.max(0, Math.sin(r * 420)) * mid(i);
        color = [0.58, 0.53, 0.47];
      } else if (r < 1.951) {
        const t = (r - 1.527) / (1.951 - 1.527);
        density = 0.68 + 0.26 * Math.sin(t * Math.PI * 0.85) + 0.06 * broad(i);
        color = [0.84 + 0.05 * t, 0.76 + 0.05 * t, 0.62 + 0.05 * t];
        density *= smooth(1.527, 1.545, r);
      } else if (r < 2.027) {
        density = 0.05 + 0.05 * mid(i);
        color = [0.42, 0.4, 0.38];
      } else if (r < 2.269) {
        density = 0.56 + 0.08 * broad(i);
        color = [0.78, 0.73, 0.65];
        density *= smooth(2.027, 2.04, r);
        if (r > 2.211 && r < 2.218) density *= 0.06; // división de Encke
        if (r > 2.2615 && r < 2.2645) density *= 0.2; // división de Keeler
      } else if (r > 2.316 && r < 2.33) {
        density = 0.34 * Math.exp(-Math.pow((r - 2.323) / 0.0035, 2));
        color = [0.84, 0.8, 0.74];
      }
      density *= 0.8 + 0.4 * fine(i);
      const shade = 0.8 + 0.28 * mid(i) + 0.08 * (broad(i) - 0.5);
      data[i * 4] = toByte(Math.pow(color[0] * shade, 1 / 1.1));
      data[i * 4 + 1] = toByte(Math.pow(color[1] * shade, 1 / 1.1));
      data[i * 4 + 2] = toByte(Math.pow(color[2] * shade, 1 / 1.1));
      data[i * 4 + 3] = toByte(density);
    }
    const texture = new THREE.DataTexture(data, W, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    return texture;
  }

  function canvasTexture(size, draw, height = size) {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = height;
    draw(c.getContext('2d'), size, height);
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  function makeMoonTexture() {
    const rand = mulberry32(42);
    const texture = canvasTexture(512, (g, w, h) => {
      g.fillStyle = '#bdbdbd';
      g.fillRect(0, 0, w, h);
      const blot = (x, y, r, v, a) => {
        for (const dx of [-w, 0, w]) {
          const grd = g.createRadialGradient(x + dx, y, 0, x + dx, y, r);
          grd.addColorStop(0, `rgba(${v},${v},${v},${a})`);
          grd.addColorStop(1, `rgba(${v},${v},${v},0)`);
          g.fillStyle = grd;
          g.beginPath();
          g.arc(x + dx, y, r, 0, Math.PI * 2);
          g.fill();
        }
      };
      for (let i = 0; i < 80; i++) blot(rand() * w, rand() * h, 12 + rand() * 60, Math.round(95 + rand() * 110), 0.32);
      for (let i = 0; i < 190; i++) {
        const x = rand() * w;
        const y = 24 + rand() * (h - 48);
        const r = 1.5 + Math.pow(rand(), 3) * 15;
        blot(x, y, r, 70, 0.55);
        g.strokeStyle = 'rgba(240,240,240,0.32)';
        g.lineWidth = Math.max(0.8, r * 0.18);
        g.beginPath();
        g.arc(x - r * 0.12, y - r * 0.12, r * 0.86, Math.PI * 0.9, Math.PI * 1.9);
        g.stroke();
      }
    }, 256);
    texture.anisotropy = 4;
    return texture;
  }

  const glowTexture = canvasTexture(128, (g, s) => {
    const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.12, 'rgba(255,255,255,0.75)');
    grd.addColorStop(0.35, 'rgba(255,255,255,0.18)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, s, s);
  });
  const spikeTexture = canvasTexture(256, (g, s) => {
    const line = (horizontal) => {
      const grd = horizontal ? g.createLinearGradient(0, 0, s, 0) : g.createLinearGradient(0, 0, 0, s);
      grd.addColorStop(0, 'rgba(255,255,255,0)');
      grd.addColorStop(0.5, 'rgba(255,255,255,0.95)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      if (horizontal) g.fillRect(0, s / 2 - 1.5, s, 3);
      else g.fillRect(s / 2 - 1.5, 0, 3, s);
    };
    line(true);
    line(false);
  });
  const haloTexture = canvasTexture(256, (g, s) => {
    g.strokeStyle = 'rgba(255,255,255,0.95)';
    g.lineWidth = 3;
    g.shadowColor = 'rgba(255,255,255,0.9)';
    g.shadowBlur = 10;
    g.beginPath();
    g.arc(s / 2, s / 2, s * 0.4, 0, Math.PI * 2);
    g.stroke();
  });

  const planetTexture = createBake(PLANET_BAKE_FS, smallScreen ? 1024 : 2048, smallScreen ? 512 : 1024);
  const nebulaTexture = createBake(NEBULA_BAKE_FS, smallScreen ? 1024 : 2048, smallScreen ? 512 : 1024);
  const ringTexture = makeRingTexture();
  const moonTexture = makeMoonTexture();

  /* ---------- Fondo: nebulosa y estrellas ---------- */
  const nebula = new THREE.Mesh(
    new THREE.SphereGeometry(3000, 64, 32),
    new THREE.ShaderMaterial({
      uniforms: { uMap: { value: nebulaTexture } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; varying vec2 vUv;
        void main(){
          gl_FragColor=vec4(pow(texture2D(uMap,vUv).rgb,vec3(2.2)),1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide,
      depthWrite: false,
    }),
  );
  nebula.renderOrder = -20;
  nebula.frustumCulled = false;
  scene.add(nebula);

  const starUniforms = { uTime: { value: 0 }, uPixelRatio: { value: pixelRatio } };
  function makeStars() {
    const rand = mulberry32(2024);
    const count = smallScreen ? 3200 : 5200;
    const bright = 46;
    const positions = new Float32Array((count + bright) * 3);
    const colors = new Float32Array((count + bright) * 3);
    const sizes = new Float32Array(count + bright);
    const phases = new Float32Array(count + bright);
    const spikes = new Float32Array(count + bright);
    const palette = [[1, 1, 1], [0.78, 0.86, 1], [1, 0.9, 0.78], [0.86, 0.8, 1]];
    for (let i = 0; i < count + bright; i++) {
      const u = rand() * 2 - 1;
      const t = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const radius = 2200;
      positions.set([radius * s * Math.cos(t), radius * u, radius * s * Math.sin(t)], i * 3);
      const c = palette[Math.floor(rand() * palette.length)];
      const isBright = i >= count;
      const intensity = isBright ? 1 : 0.35 + Math.pow(rand(), 2.2) * 0.75;
      colors.set([c[0] * intensity, c[1] * intensity, c[2] * intensity], i * 3);
      sizes[i] = isBright ? 16 + rand() * 18 : 1.2 + Math.pow(rand(), 3) * 2.6;
      phases[i] = rand();
      spikes[i] = isBright ? 1 : 0;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute('aSpike', new THREE.BufferAttribute(spikes, 1));
    const material = new THREE.ShaderMaterial({
      uniforms: starUniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aColor; attribute float aSize; attribute float aPhase; attribute float aSpike;
        uniform float uTime; uniform float uPixelRatio;
        varying vec3 vColor; varying float vSpike; varying float vTwinkle;
        void main(){
          vColor=aColor; vSpike=aSpike;
          vTwinkle=0.72+0.28*sin(uTime*(0.5+aPhase*1.8)+aPhase*40.0);
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
          gl_PointSize=aSize*uPixelRatio;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor; varying float vSpike; varying float vTwinkle;
        void main(){
          vec2 p=gl_PointCoord*2.0-1.0;
          float d=dot(p,p);
          float core=exp(-d*(vSpike>0.5?26.0:6.0));
          float spikes=0.0;
          if(vSpike>0.5){
            spikes=(exp(-abs(p.x)*34.0)*exp(-abs(p.y)*3.0)+exp(-abs(p.y)*34.0)*exp(-abs(p.x)*3.0))*0.7;
          }
          float a=(core+spikes)*vTwinkle;
          if(a<0.01) discard;
          gl_FragColor=vec4(vColor*a,1.0);
        }`,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = -10;
    return points;
  }
  const starField = makeStars();
  scene.add(starField);

  /* ---------- Luces (para las lunas) ---------- */
  const sunLight = new THREE.DirectionalLight(0xfff1df, 2.7);
  sunLight.position.copy(SUN_DIR).multiplyScalar(300);
  scene.add(sunLight);
  scene.add(new THREE.AmbientLight(0x5a6a9a, 0.22));

  /* ---------- Saturno ---------- */
  const system = new THREE.Group();
  system.rotation.set(0.1, 0, -0.2);
  scene.add(system);

  const viewUniforms = {
    uSunV: { value: new THREE.Vector3() },
    uCenterV: { value: new THREE.Vector3() },
    uRingNV: { value: new THREE.Vector3() },
    uRingIn: { value: RING_IN },
    uRingOut: { value: RING_OUT },
    uPlanetR: { value: R },
    uRing: { value: ringTexture },
  };

  const planetMaterial = new THREE.ShaderMaterial({
    uniforms: { ...viewUniforms, uMap: { value: planetTexture } },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos;
      void main(){
        vUv=uv;
        vec4 mv=modelViewMatrix*vec4(position,1.0);
        vViewPos=mv.xyz;
        vNormalV=normalize(normalMatrix*normal);
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap; uniform sampler2D uRing;
      uniform vec3 uSunV; uniform vec3 uCenterV; uniform vec3 uRingNV;
      uniform float uRingIn; uniform float uRingOut;
      varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos;
      void main(){
        vec3 N=normalize(vNormalV);
        vec3 V=normalize(-vViewPos);
        vec3 L=normalize(uSunV);
        vec3 albedo=pow(texture2D(uMap,vUv).rgb,vec3(2.2));
        float ndl=dot(N,L);
        float diffuse=max((ndl+0.06)/1.06,0.0);
        diffuse=pow(diffuse,0.9);
        // sombra de los anillos sobre el planeta
        float shadow=1.0;
        float denom=dot(L,uRingNV);
        if(abs(denom)>1e-4){
          float t=dot(uCenterV-vViewPos,uRingNV)/denom;
          if(t>0.0){
            vec3 hit=vViewPos+L*t;
            float r=length(hit-uCenterV);
            float rr=(r-uRingIn)/(uRingOut-uRingIn);
            if(rr>0.0&&rr<1.0){ shadow=1.0-texture2D(uRing,vec2(rr,0.5)).a*0.82; }
          }
        }
        float mu=max(dot(N,V),0.0);
        float limb=0.52+0.48*pow(mu,0.45);
        vec3 col=albedo*diffuse*shadow*limb*1.55;
        col+=albedo*vec3(0.018,0.02,0.03);
        float rim=pow(1.0-mu,3.2)*smoothstep(-0.15,0.55,ndl);
        col+=vec3(1.0,0.88,0.66)*rim*0.42;
        gl_FragColor=vec4(col,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const planet = new THREE.Mesh(new THREE.SphereGeometry(R, 160, 96), planetMaterial);
  planet.scale.y = OBLATE;
  system.add(planet);

  const atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.025, 96, 48),
    new THREE.ShaderMaterial({
      uniforms: { uSunV: viewUniforms.uSunV },
      vertexShader: /* glsl */ `
        varying vec3 vNormalV; varying vec3 vViewPos;
        void main(){ vec4 mv=modelViewMatrix*vec4(position,1.0); vViewPos=mv.xyz; vNormalV=normalize(normalMatrix*normal); gl_Position=projectionMatrix*mv; }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunV; varying vec3 vNormalV; varying vec3 vViewPos;
        void main(){
          vec3 N=normalize(vNormalV); vec3 V=normalize(-vViewPos);
          float fres=pow(1.0-abs(dot(N,V)),5.0);
          float lit=smoothstep(-0.25,0.6,dot(N,normalize(uSunV)));
          gl_FragColor=vec4(vec3(1.0,0.86,0.62)*fres*lit*0.55,1.0);
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  atmosphere.scale.y = OBLATE;
  system.add(atmosphere);

  const planetGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture, color: 0xffd9a8, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false }));
  planetGlow.scale.setScalar(R * 6.5);
  planetGlow.renderOrder = -5;
  system.add(planetGlow);

  const ringGeometry = new THREE.RingGeometry(RING_IN, RING_OUT, 256, 6);
  ringGeometry.rotateX(-Math.PI / 2);
  const ringMaterial = new THREE.ShaderMaterial({
    uniforms: viewUniforms,
    vertexShader: /* glsl */ `
      varying vec3 vViewPos; varying float vR;
      void main(){
        vR=length(position.xz);
        vec4 mv=modelViewMatrix*vec4(position,1.0);
        vViewPos=mv.xyz;
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uRing; uniform vec3 uSunV; uniform vec3 uCenterV; uniform vec3 uRingNV;
      uniform float uRingIn; uniform float uRingOut; uniform float uPlanetR;
      varying vec3 vViewPos; varying float vR;
      void main(){
        float t=(vR-uRingIn)/(uRingOut-uRingIn);
        vec4 prof=texture2D(uRing,vec2(t,0.5));
        float dens=prof.a;
        if(dens<0.004) discard;
        vec3 L=normalize(uSunV); vec3 V=normalize(-vViewPos); vec3 N=normalize(uRingNV);
        float sl=dot(N,L); float sv=dot(N,V);
        float sameSide=step(0.0,sl*sv);
        float litFace=0.32+0.9*pow(abs(sl),0.55);
        float backLit=(1.0-dens)*0.75+0.07;
        float illum=mix(backLit*0.6,litFace,sameSide);
        // sombra de Saturno sobre los anillos
        vec3 oc=vViewPos-uCenterV;
        float b=dot(oc,L);
        float shadow=1.0;
        if(b<0.0){ float d=length(oc-L*b); shadow=mix(0.05,1.0,smoothstep(uPlanetR*0.9,uPlanetR*1.0,d)); }
        float forward=pow(max(dot(-V,L),0.0),8.0)*(1.0-dens)*0.8;
        vec3 col=prof.rgb*(illum*shadow*1.12+forward);
        float opacity=1.0-pow(1.0-min(dens,0.97),1.0/max(abs(sv),0.07));
        gl_FragColor=vec4(col,opacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const rings = new THREE.Mesh(ringGeometry, ringMaterial);
  system.add(rings);

  /* ---------- Lunas y estrellas de las cartas ---------- */
  const moonGeometry = new THREE.SphereGeometry(1, 48, 32);
  const starCoreGeometry = new THREE.SphereGeometry(0.5, 24, 16);
  const bodies = new Map();
  const GOLD = new THREE.Color('#edc98f');
  const CONSTELLATION_SIZE = 8;

  /* ---------- Zonas lejanas: cinturón y constelaciones ----------
     Las 12 cartas más nuevas orbitan cerca de Saturno con todo detalle. Las demás se dibujan
     juntas en muy pocas llamadas de dibujo, así el cielo sigue fluido con cientos de cartas. */
  const farUniforms = { uViewportH: { value: 1 }, uSunV: viewUniforms.uSunV, uTime: starUniforms.uTime };
  const FAR_VS = /* glsl */ `
    attribute vec3 aColor; attribute float aSize; attribute float aSel; attribute float aPhase;
    uniform float uViewportH; uniform float uTime;
    varying vec3 vColor; varying float vSel; varying float vFade; varying float vTw;
    void main(){
      vec4 mv=modelViewMatrix*vec4(position,1.0);
      float dist=max(-mv.z,0.001);
      float px=aSize*(1.0+0.45*aSel)*projectionMatrix[1][1]*uViewportH*0.5/dist;
      gl_PointSize=clamp(px,3.0,180.0);
      vColor=aColor; vSel=aSel;
      vFade=smoothstep(5.0,16.0,dist);
      vTw=0.82+0.18*sin(uTime*(1.1+aPhase)+aPhase*40.0);
      gl_Position=projectionMatrix*mv;
    }`;
  const farMoonMaterial = new THREE.ShaderMaterial({
    uniforms: farUniforms,
    vertexShader: FAR_VS,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunV; varying vec3 vColor; varying float vSel; varying float vFade; varying float vTw;
      void main(){
        vec2 p=gl_PointCoord*2.0-1.0; p.y=-p.y;
        float r2=dot(p,p);
        if(r2>1.0||vFade<0.05) discard;
        vec3 n=vec3(p,sqrt(1.0-r2));
        float lit=max(dot(n,normalize(uSunV)),0.0);
        float grain=0.9+0.1*sin(p.x*9.0+p.y*7.0)*sin(p.y*11.0-p.x*5.0);
        vec3 col=vColor*(0.08+1.05*lit)*grain+vec3(1.0,0.86,0.6)*vSel*0.15;
        gl_FragColor=vec4(col,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const farStarMaterial = new THREE.ShaderMaterial({
    uniforms: farUniforms,
    vertexShader: FAR_VS,
    fragmentShader: /* glsl */ `
      varying vec3 vColor; varying float vSel; varying float vFade; varying float vTw;
      void main(){
        vec2 p=gl_PointCoord*2.0-1.0;
        float d=dot(p,p);
        float core=exp(-d*42.0);
        float glow=exp(-d*7.5)*0.5;
        float spikes=(exp(-abs(p.x)*30.0)*exp(-abs(p.y)*3.2)+exp(-abs(p.y)*30.0)*exp(-abs(p.x)*3.2))*0.5;
        float a=(core*1.5+glow+spikes)*vFade*(vTw+vSel*0.3);
        if(a<0.004) discard;
        gl_FragColor=vec4(mix(vColor,vec3(1.0),min(core*0.9,1.0)),min(a,1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  // Las constelaciones giran muy despacio, como la bóveda del cielo.
  const constellationGroup = new THREE.Group();
  system.add(constellationGroup);
  const beltLayer = { parent: system, moons: null, stars: null, moonBodies: [], starBodies: [] };
  const constellationLayer = { parent: constellationGroup, moons: null, stars: null, moonBodies: [], starBodies: [] };
  const FAR_LAYERS = [beltLayer, constellationLayer];
  const constellationLines = new Map();
  let farDirty = false;
  let beltCount = 0;
  // Con pocas cartas en el cinturón, este queda más cerca y la cámara lo encuadra para que se vean;
  // con muchas, se abre hacia afuera y rodea la escena.
  let beltCompact = true;

  function beltRange() {
    if (beltCompact) return state.portrait ? [40, 50] : [66, 80];
    return state.portrait ? [44, 68] : [70, 108];
  }

  // Polvo del cinturón: un anillo tenue que marca la zona aunque las cartas estén lejos.
  const beltDust = (() => {
    const rand = mulberry32(4242);
    const count = smallScreen ? 1600 : 3000;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const t = rand() * Math.PI * 2;
      const r = 1 + 0.54 * (rand() * 0.5 + rand() * 0.5);
      positions.set([Math.cos(t) * r, (rand() - 0.5) * 0.05, Math.sin(t) * r], i * 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const dust = new THREE.Points(geometry, new THREE.PointsMaterial({
      map: glowTexture, color: 0xcdb99a, size: 1.15, sizeAttenuation: true,
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    dust.frustumCulled = false;
    dust.renderOrder = 4;
    dust.visible = false;
    system.add(dust);
    return dust;
  })();

  // Forma fija de cada constelación (8 estrellas unidas como un trazo).
  const shapeCache = new Map();
  function constellationShape(group) {
    if (shapeCache.has(group)) return shapeCache.get(group);
    const rand = mulberry32(hashString(`constelacion:${group}`));
    const flat = [];
    let x = 0;
    let y = 0;
    let angle = rand() * Math.PI * 2;
    for (let s = 0; s < CONSTELLATION_SIZE; s++) {
      flat.push([x, y]);
      angle += (rand() - 0.5) * 2.0;
      const step = 24 + rand() * 18;
      x += Math.cos(angle) * step;
      y += Math.sin(angle) * step;
    }
    const mx = flat.reduce((sum, p) => sum + p[0], 0) / flat.length;
    const my = flat.reduce((sum, p) => sum + p[1], 0) / flat.length;
    // Que ninguna constelación mida más de ~85 de radio: así no invade a sus vecinas.
    const reach = Math.max(...flat.map(([px, py]) => Math.hypot(px - mx, py - my)));
    const fit = reach > 85 ? 85 / reach : 1;
    // Cuadrícula fija en el cielo: 24 lugares por capa (12 alrededor × 2 alturas), repartidos
    // para que las primeras constelaciones queden separadas entre sí.
    const shell = Math.floor(group / 24);
    const place = group % 24;
    const row = place % 2;
    const column = ((place >> 1) * 5) % 12;
    const theta = column * (Math.PI / 6) + row * (Math.PI / 12) + shell * 0.21 + 0.6;
    const elev = (row ? 0.4 : -0.06) + (rand() - 0.5) * 0.08;
    const radius = 440 + shell * 150 + rand() * 30;
    const dir = new THREE.Vector3(Math.cos(elev) * Math.sin(theta), Math.sin(elev), Math.cos(elev) * Math.cos(theta));
    const t1 = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    const t2 = dir.clone().cross(t1).normalize();
    const points = flat.map(([px, py]) => dir.clone().multiplyScalar(radius).addScaledVector(t1, (px - mx) * fit).addScaledVector(t2, (py - my) * fit));
    const edges = [];
    for (let s = 0; s < CONSTELLATION_SIZE - 1; s++) edges.push([s, s + 1]);
    if (rand() < 0.6) edges.push([1, 4 + Math.floor(rand() * 3)]);
    const shape = { points, edges, radius };
    shapeCache.set(group, shape);
    return shape;
  }

  function buildFarPoints(layer, kind, list) {
    const old = layer[kind];
    if (old) {
      layer.parent.remove(old);
      old.geometry.dispose();
    }
    layer[kind] = null;
    if (!list.length) return;
    const n = list.length;
    const positions = new Float32Array(n * 3);
    const colors = new Float32Array(n * 3);
    const sizes = new Float32Array(n);
    const selected = new Float32Array(n);
    const phases = new Float32Array(n);
    const white = new THREE.Color(0xffffff);
    const tint = new THREE.Color();
    list.forEach((body, i) => {
      body.anchor.position.toArray(positions, i * 3);
      tint.copy(white).lerp(body.color, kind === 'stars' ? 0.45 : 0.8);
      colors.set([tint.r, tint.g, tint.b], i * 3);
      sizes[i] = (kind === 'stars' ? 7.2 : 2.5) * body.size * body.zoneScale;
      phases[i] = body.twinkle % 1;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aSel', new THREE.BufferAttribute(selected, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    const points = new THREE.Points(geometry, kind === 'stars' ? farStarMaterial : farMoonMaterial);
    points.frustumCulled = false;
    points.renderOrder = kind === 'stars' ? 6 : -1;
    layer.parent.add(points);
    layer[kind] = points;
  }

  function rebuildConstellationLines() {
    for (const entry of constellationLines.values()) {
      constellationGroup.remove(entry.line);
      entry.line.geometry.dispose();
      entry.line.material.dispose();
    }
    constellationLines.clear();
    const groups = new Map();
    for (const body of bodies.values()) {
      if (!body.far || body.zone !== 'constellation' || body.group < 0) continue;
      if (!groups.has(body.group)) groups.set(body.group, []);
      groups.get(body.group)[body.slot] = body;
    }
    for (const [group, members] of groups) {
      const shape = constellationShape(group);
      const points = [];
      for (const [a, b] of shape.edges) if (members[a] && members[b]) points.push(shape.points[a], shape.points[b]);
      if (!points.length) continue;
      const line = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({ color: GOLD, transparent: true, opacity: 0.16, depthWrite: false }),
      );
      line.renderOrder = 5;
      constellationGroup.add(line);
      constellationLines.set(group, { line, members: members.filter(Boolean) });
    }
  }

  function rebuildFar() {
    farDirty = false;
    for (const layer of FAR_LAYERS) {
      layer.moonBodies = [];
      layer.starBodies = [];
    }
    for (const body of bodies.values()) {
      if (!body.far) continue;
      const layer = body.zone === 'belt' ? beltLayer : constellationLayer;
      (body.type === 'star' ? layer.starBodies : layer.moonBodies).push(body);
    }
    for (const layer of FAR_LAYERS) {
      buildFarPoints(layer, 'moons', layer.moonBodies);
      buildFarPoints(layer, 'stars', layer.starBodies);
    }
    rebuildConstellationLines();
    const hadBelt = beltCount > 0;
    const wasCompact = beltCompact;
    beltCount = beltLayer.moonBodies.length + beltLayer.starBodies.length;
    beltCompact = beltCount <= 12;
    if (beltCompact !== wasCompact) {
      for (const body of bodies.values()) if (body.zone === 'belt') setBeltOrbit(body);
      beltDust.scale.setScalar(beltRange()[0]);
    }
    if (hadBelt !== beltCount > 0 || beltCompact !== wasCompact) refitCamera();
  }

  function updateFarBuffers() {
    for (const layer of FAR_LAYERS) {
      for (const kind of ['moons', 'stars']) {
        const points = layer[kind];
        if (!points) continue;
        const list = kind === 'moons' ? layer.moonBodies : layer.starBodies;
        const pos = points.geometry.attributes.position;
        const sel = points.geometry.attributes.aSel;
        for (let i = 0; i < list.length; i++) {
          const p = list[i].anchor.position;
          pos.array[i * 3] = p.x;
          pos.array[i * 3 + 1] = p.y;
          pos.array[i * 3 + 2] = p.z;
          sel.array[i] = list[i].selectAmount;
        }
        pos.needsUpdate = true;
        sel.needsUpdate = true;
      }
    }
  }

  // Un solo halo dorado para la carta lejana elegida.
  const farHalo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTexture, color: GOLD, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  farHalo.renderOrder = 7;
  scene.add(farHalo);

  // Lugar elegido o movido a mano por la persona administradora (columna placement).
  const placementKey = (placement) => (placement ? JSON.stringify(placement) : '');
  function manualOrbit(placement) {
    if (!placement || typeof placement.u !== 'number' || typeof placement.phase !== 'number') return null;
    if (!Number.isFinite(placement.u) || !Number.isFinite(placement.phase)) return null;
    return { u: clamp(placement.u, 0, 1), phase: placement.phase };
  }
  function manualPosition(placement) {
    const pos = placement?.pos;
    if (!Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite)) return null;
    return new THREE.Vector3(pos[0], pos[1], pos[2]);
  }

  function setBeltOrbit(body) {
    const [min, max] = beltRange();
    body.a = min + body.u * (max - min);
    body.omega = 0.05 * Math.pow(30 / body.a, 1.5);
  }

  function createFarBody(item) {
    const rand = mulberry32(hashString(item.key));
    const body = {
      key: item.key,
      type: item.type,
      zone: item.zone,
      group: item.group || 0,
      slot: item.slot || 0,
      far: true,
      u: rand(),
      phase: rand() * Math.PI * 2,
      size: 0.82 + rand() * 0.42,
      twinkle: rand() * 10,
      selected: false,
      selectAmount: 0,
      blend: 1,
      color: new THREE.Color(),
      colorHex: '',
      el: null,
      lastStyle: { transform: '', z: '', hit: '', occluded: null },
    };
    body.anchor = new THREE.Object3D();
    body.pKey = placementKey(item.placement);
    if (item.zone === 'belt') {
      const euler = new THREE.Euler((rand() - 0.5) * 0.2, rand() * Math.PI * 2, 0, 'YXZ');
      body.e1 = new THREE.Vector3(1, 0, 0).applyEuler(euler);
      body.e2 = new THREE.Vector3(0, 0, 1).applyEuler(euler);
      body.lift = (rand() - 0.5) * 2.5;
      const manual = manualOrbit(item.placement);
      if (manual) {
        // Puesta a mano: órbita plana que pasa justo por donde la soltaron.
        body.u = manual.u;
        body.phase = manual.phase;
        body.e1.set(1, 0, 0);
        body.e2.set(0, 0, 1);
        body.lift = 0;
      }
      body.zoneScale = 0.62;
      setBeltOrbit(body);
      system.add(body.anchor);
    } else {
      body.home = manualPosition(item.placement)
        || constellationShape(Math.max(0, body.group)).points[body.slot % CONSTELLATION_SIZE].clone();
      body.anchor.position.copy(body.home);
      body.zoneScale = 2.5;
      constellationGroup.add(body.anchor);
    }
    body.radius = (item.type === 'star' ? 1.1 : 1.25 * body.size) * body.zoneScale;
    farDirty = true;
    return body;
  }

  function orbitRange() {
    return state.portrait ? [25.5, 37] : [30, 62];
  }
  function bodyScale() {
    return state.portrait ? 1.3 : 1;
  }

  function orbitRadius(body) {
    const [min, max] = orbitRange();
    return min + body.u * (max - min);
  }

  function buildOrbitLine(body) {
    const a = orbitRadius(body);
    const points = [];
    for (let i = 0; i <= 160; i++) {
      const t = (i / 160) * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(t) * a, 0, Math.sin(t) * a));
    }
    if (body.line) {
      body.line.geometry.dispose();
      body.line.geometry = new THREE.BufferGeometry().setFromPoints(points);
    } else {
      body.line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({ transparent: true, opacity: 0.12, depthWrite: false }),
      );
      body.pivot.add(body.line);
    }
    body.a = a;
    body.omega = 0.05 * Math.pow(30 / (state.portrait ? a * 1.1 : a), 1.5);
  }

  function createBody(item) {
    if (item.zone && item.zone !== 'near') return createFarBody(item);
    const rand = mulberry32(hashString(item.key));
    const body = {
      key: item.key,
      type: item.type,
      zone: 'near',
      group: 0,
      slot: 0,
      far: false,
      blend: 1,
      u: rand(),
      phase: rand() * Math.PI * 2,
      size: 0.82 + rand() * 0.42,
      spin: 0.1 + rand() * 0.25,
      twinkle: rand() * 10,
      selected: false,
      selectAmount: 0,
      el: null,
      lastStyle: { transform: '', z: '', hit: '', occluded: null },
    };
    body.pivot = new THREE.Object3D();
    body.pivot.rotation.order = 'YXZ';
    body.pivot.rotation.set((rand() - 0.5) * 0.36, rand() * Math.PI * 2, 0);
    body.pKey = placementKey(item.placement);
    const manual = manualOrbit(item.placement);
    if (manual) {
      // Puesta a mano: órbita plana que pasa justo por donde la soltaron.
      body.u = manual.u;
      body.phase = manual.phase;
      body.pivot.rotation.set(0, 0, 0);
    }
    system.add(body.pivot);

    body.anchor = new THREE.Group();
    body.pivot.add(body.anchor);

    if (item.type === 'star') {
      body.coreMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
      body.core = new THREE.Mesh(starCoreGeometry, body.coreMaterial);
      body.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      body.spikes = new THREE.Sprite(new THREE.SpriteMaterial({ map: spikeTexture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.9 }));
      body.anchor.add(body.core, body.glow, body.spikes);
      body.radius = 1.1;
    } else {
      body.material = new THREE.MeshStandardMaterial({ map: moonTexture, roughness: 0.96, metalness: 0 });
      body.mesh = new THREE.Mesh(moonGeometry, body.material);
      body.mesh.rotation.z = (rand() - 0.5) * 0.6;
      body.anchor.add(body.mesh);
      body.radius = 1.25 * body.size;
    }

    body.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTexture, color: GOLD, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    body.anchor.add(body.halo);
    buildOrbitLine(body);
    return body;
  }

  function updateBody(body, item) {
    const color = new THREE.Color(item.color);
    if (body.far) {
      if (body.colorHex !== item.color) {
        body.colorHex = item.color;
        body.color.copy(color);
        farDirty = true;
      }
    } else if (body.type === 'star') {
      body.coreMaterial.color.copy(new THREE.Color(0xffffff).lerp(color, 0.25));
      body.glow.material.color.copy(color);
      body.spikes.material.color.copy(new THREE.Color(0xffffff).lerp(color, 0.4));
    } else {
      body.material.color.copy(new THREE.Color(0xffffff).lerp(color, 0.85));
      body.material.emissive.copy(color).multiplyScalar(0.05);
    }
    if (body.line) body.line.material.color.copy(new THREE.Color(0xffffff).lerp(color, 0.55));
    body.selected = !!item.selected;
    body.nameLength = String(item.name || '').length;
    body.unread = !!item.unread;
    if (body.el !== item.el) {
      body.el = item.el;
      body.lastStyle = { transform: '', z: '', hit: '', occluded: null };
    }
  }

  function disposeBody(body) {
    if (body.far) {
      body.anchor.parent?.remove(body.anchor);
      farDirty = true;
      return;
    }
    system.remove(body.pivot);
    body.line.geometry.dispose();
    body.line.material.dispose();
    body.halo.material.dispose();
    if (body.type === 'star') {
      body.coreMaterial.dispose();
      body.glow.material.dispose();
      body.spikes.material.dispose();
    } else {
      body.material.dispose();
    }
  }

  function setBodies(list) {
    const seen = new Set();
    for (const item of list) {
      seen.add(item.key);
      const zone = item.zone || 'near';
      let body = bodies.get(item.key);
      let from = null;
      if (body && (body.type !== item.type || body.zone !== zone || body.group !== (item.group || 0) || body.slot !== (item.slot || 0) || body.pKey !== placementKey(item.placement))) {
        // Cambia de zona o de forma: se recrea y viaja suavemente a su nuevo lugar.
        from = body.anchor.getWorldPosition(new THREE.Vector3());
        disposeBody(body);
        body = null;
      }
      if (!body) {
        body = createBody({ ...item, zone });
        bodies.set(item.key, body);
        if (from) {
          body.anchor.parent.updateWorldMatrix(true, false);
          body.blendFrom = body.anchor.parent.worldToLocal(from);
          body.blend = 0;
        }
      }
      updateBody(body, item);
    }
    for (const [key, body] of bodies) {
      if (!seen.has(key)) {
        disposeBody(body);
        bodies.delete(key);
      }
    }
  }

  /* ---------- Cámara y controles ---------- */
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.enablePan = false;
  controls.rotateSpeed = 0.55;
  controls.zoomSpeed = 0.9;
  controls.minDistance = 22;
  controls.maxDistance = 2800;
  controls.minPolarAngle = 0.12;
  controls.maxPolarAngle = Math.PI - 0.12;
  controls.autoRotateSpeed = 0.35;
  controls.target.set(0, 0, 0);

  function fitDistance() {
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(state.baseFov / 2));
    const aspect = state.width / state.height;
    // Encuadra las órbitas cercanas; si hay un cinturón pequeño, también ese.
    const maxOrbit = beltCount && beltCompact ? beltRange()[1] : orbitRange()[1];
    const halfWidth = state.portrait ? maxOrbit + 1.5 : maxOrbit + 6;
    const halfHeight = state.portrait ? 40 : 36;
    return clamp(Math.max(halfWidth / (tanHalf * aspect), halfHeight / tanHalf), 50, 420);
  }
  // Ajusta la vista inicial cuando cambia lo que hay que encuadrar, sin mover una cámara que ya eligió la persona.
  function refitCamera() {
    if (state.camAnim?.kind === 'intro') {
      const to = defaultSpherical();
      state.camAnim.to.radius = to.radius;
      state.camAnim.to.phi = to.phi;
    } else if (!state.interacted && !state.camAnim && !state.drawerOpen) placeCamera(defaultSpherical());
  }
  function defaultSpherical() {
    return new THREE.Spherical(fitDistance(), state.portrait ? 0.98 : 1.2, DEFAULT_THETA);
  }
  function currentSpherical() {
    return new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  }
  function placeCamera(spherical) {
    camera.position.setFromSpherical(spherical).add(controls.target);
    camera.lookAt(controls.target);
  }
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  function animateCamera(to, duration, ease = easeOut, kind = 'move') {
    const from = currentSpherical();
    let dTheta = to.theta - from.theta;
    dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta));
    state.camAnim = { from, to: new THREE.Spherical(to.radius, to.phi, from.theta + dTheta), t: 0, duration, ease, kind };
  }
  function stepCamera(dt) {
    const anim = state.camAnim;
    if (!anim) return;
    anim.t = Math.min(1, anim.t + dt / anim.duration);
    const k = anim.ease(anim.t);
    placeCamera(new THREE.Spherical(
      THREE.MathUtils.lerp(anim.from.radius, anim.to.radius, k),
      THREE.MathUtils.lerp(anim.from.phi, anim.to.phi, k),
      THREE.MathUtils.lerp(anim.from.theta, anim.to.theta, k),
    ));
    if (anim.t >= 1) state.camAnim = null;
  }
  controls.addEventListener('start', () => {
    state.camAnim = null;
    if (!state.interacted) {
      state.interacted = true;
      document.body.classList.add('sky-interacted');
    }
  });

  // Desplaza el encuadre sin deformar la escena: x > 0 mueve Saturno a la izquierda, y > 0 lo sube.
  function applyProjection() {
    const { width: w, height: h, shiftX: sx, shiftY: sy } = state;
    if (Math.abs(sx) < 0.5 && Math.abs(sy) < 0.5) {
      camera.clearViewOffset();
      camera.fov = state.baseFov;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      return;
    }
    const fullW = w + 2 * Math.abs(sx);
    const fullH = h + 2 * Math.abs(sy);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(state.baseFov / 2)) * (fullH / h)));
    camera.setViewOffset(fullW, fullH, sx > 0 ? 2 * sx : 0, sy > 0 ? 2 * sy : 0, w, h);
  }

  const authGate = document.getElementById('authGate');
  const authCard = authGate?.querySelector('.auth-card');
  function shiftTargets() {
    const { width: w, height: h } = state;
    if (state.showcase && authGate && !authGate.hidden && authCard) {
      // En la pantalla de acceso, Saturno se coloca en el espacio libre junto a la tarjeta.
      const rect = authCard.getBoundingClientRect();
      if (rect.bottom > h * 0.8 && rect.top > h * 0.22) return [0, clamp(h / 2 - rect.top / 2, 0, h * 0.36)];
      if (rect.right < w * 0.55) return [-clamp(rect.right / 2, 0, w * 0.3), 0];
      return [0, 0];
    }
    if (state.drawerOpen && w >= 900) return [Math.min(220, w * 0.16), 0];
    return [0, 0];
  }

  function resize() {
    const w = Math.max(1, sceneHost.clientWidth);
    const h = Math.max(1, sceneHost.clientHeight);
    const wasPortrait = state.portrait;
    state.width = w;
    state.height = h;
    state.portrait = w / h < 0.85;
    state.baseFov = state.portrait ? 46 : 38;
    renderer.setSize(w, h, false);
    if (composer) { composer.setPixelRatio(pixelRatio); composer.setSize(w, h); }
    applyProjection();
    farUniforms.uViewportH.value = h * pixelRatio;
    beltDust.scale.setScalar(beltRange()[0]);
    if (wasPortrait !== state.portrait) {
      for (const body of bodies.values()) {
        if (!body.far) buildOrbitLine(body);
        else if (body.zone === 'belt') setBeltOrbit(body);
      }
    }
    if (state.camAnim?.kind === 'intro') refitCamera();
    else if (!state.interacted && !state.camAnim) placeCamera(defaultSpherical());
    else if (!state.camAnim) {
      const current = currentSpherical();
      current.radius = clamp(current.radius, controls.minDistance, controls.maxDistance);
      placeCamera(current);
    }
  }
  new ResizeObserver(resize).observe(sceneHost);
  resize();
  placeCamera(defaultSpherical());

  // Entrada cinematográfica: la cámara llega desde lejos hasta Saturno.
  if (!reduceMotionQuery.matches) {
    const target = defaultSpherical();
    placeCamera(new THREE.Spherical(target.radius * 2.6, 1.5, target.theta - 1.25));
    animateCamera(target, 3.6, easeInOut, 'intro');
  }

  // Gira la cámara para que la luna o estrella elegida quede al frente, a un lado de Saturno.
  const focusPos = new THREE.Vector3();
  const focusSpherical = new THREE.Spherical();
  const focusDir = new THREE.Vector3();
  const focusUp = new THREE.Vector3();
  const focusSide = new THREE.Vector3();
  const focusCam = new THREE.Vector3();
  function focusFarBody(body) {
    // La cámara se coloca detrás de la carta lejana, mirando hacia Saturno, de modo que la carta
    // quede un poco a un lado y un poco abajo del centro (con Saturno al fondo).
    body.anchor.getWorldPosition(focusPos).sub(controls.target);
    const distance = focusPos.length();
    const view = body.zone === 'belt' ? 40 : 110;
    const below = 0.08; // ángulo bajo el centro de la vista
    const aside = 0.14; // ángulo hacia un lado
    const k = (distance + view) / Math.max(distance, 1);
    const beta = below * k;
    const gamma = aside * k;
    focusDir.copy(focusPos).normalize();
    focusUp.set(0, 1, 0).addScaledVector(focusDir, -focusDir.y).normalize();
    focusSide.crossVectors(focusDir, focusUp).normalize();
    focusCam.copy(focusDir).multiplyScalar(Math.cos(beta) * Math.cos(gamma))
      .addScaledVector(focusUp, Math.sin(beta))
      .addScaledVector(focusSide, Math.cos(beta) * Math.sin(gamma))
      .normalize()
      .multiplyScalar(view)
      .add(focusPos);
    focusSpherical.setFromVector3(focusCam);
    focusSpherical.radius = clamp(focusSpherical.radius, controls.minDistance, controls.maxDistance);
    focusSpherical.phi = clamp(focusSpherical.phi, controls.minPolarAngle, controls.maxPolarAngle);
    animateCamera(focusSpherical.clone(), 1.6, easeInOut, 'focus');
  }
  function focusBody(key) {
    const body = bodies.get(key);
    if (!body) return;
    // Si todavía corre la entrada de cine (en equipos lentos dura más), la carta elegida tiene prioridad.
    if (state.camAnim?.kind === 'intro') state.camAnim = null;
    if (body.far) return focusFarBody(body);
    body.anchor.getWorldPosition(focusPos);
    const bodyTheta = Math.atan2(focusPos.x, focusPos.z);
    const current = currentSpherical();
    const options = [bodyTheta + 0.78, bodyTheta - 0.78];
    const delta = (t) => Math.abs(Math.atan2(Math.sin(t - current.theta), Math.cos(t - current.theta)));
    const theta = state.width >= 900 && state.drawerOpen ? options[0] : (delta(options[0]) <= delta(options[1]) ? options[0] : options[1]);
    const radius = clamp(current.radius, controls.minDistance, fitDistance() * 1.05);
    animateCamera(new THREE.Spherical(radius, clamp(current.phi, 0.75, 1.32), theta), 1.25, easeInOut, 'focus');
  }

  /* ---------- Postproceso: resplandor suave (se carga aparte; si falla, la escena sigue igual) ---------- */
  async function setupBloom() {
    try {
      const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }] = await Promise.all([
        import('three/addons/postprocessing/EffectComposer.js'),
        import('three/addons/postprocessing/RenderPass.js'),
        import('three/addons/postprocessing/UnrealBloomPass.js'),
        import('three/addons/postprocessing/OutputPass.js'),
      ]);
      const next = new EffectComposer(renderer);
      next.setPixelRatio(pixelRatio);
      next.setSize(state.width, state.height);
      next.addPass(new RenderPass(scene, camera));
      bloomPass = new UnrealBloomPass(new THREE.Vector2(state.width, state.height), 0.42, 0.55, 0.86);
      next.addPass(bloomPass);
      next.addPass(new OutputPass());
      composer = next;
    } catch (error) {
      console.info('[Saturno 3D] Sin resplandor (postproceso no disponible).', error);
    }
  }
  if (bloomAllowed) setupBloom();

  /* ---------- Superposición HTML (botones accesibles sobre cada cuerpo) ---------- */
  const worldPos = new THREE.Vector3();
  const projected = new THREE.Vector3();
  const rayDir = new THREE.Vector3();
  const centerWorld = new THREE.Vector3();

  function behindPlanet(cameraPos, target, distance, radius) {
    rayDir.copy(target).sub(cameraPos).divideScalar(distance);
    const ocx = cameraPos.x - centerWorld.x;
    const ocy = cameraPos.y - centerWorld.y;
    const ocz = cameraPos.z - centerWorld.z;
    const b = ocx * rayDir.x + ocy * rayDir.y + ocz * rayDir.z;
    const c = ocx * ocx + ocy * ocy + ocz * ocz - (R * 0.96) * (R * 0.96);
    const disc = b * b - c;
    if (disc < 0) return false;
    const t = -b - Math.sqrt(disc);
    return t > 0 && t < distance - radius * 0.4;
  }

  const labelBoxes = [];
  const visibleBodies = [];
  function overlaps(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }
  // Oculta los nombres que se encimarían (el más cercano a la cámara gana; el elegido siempre se ve).
  function layoutLabels() {
    visibleBodies.sort((a, b) => (b.body.selected - a.body.selected) || (b.body.unread - a.body.unread) || (a.distance - b.distance));
    labelBoxes.length = 0;
    const narrow = state.width < 760;
    const margin = 8;
    // Con el panel abierto en pantallas anchas, el borde útil termina donde empieza el panel.
    const right = !narrow && state.drawerOpen ? state.width - 18 - Math.min(400, state.width - 28) - margin : state.width - margin;
    let farLabels = 0;
    // Con pocas cartas lejanas se nombran todas (si caben); con muchas, solo las más grandes en pantalla.
    let farVisible = 0;
    for (const item of visibleBodies) if (item.body.far) farVisible++;
    const fewFar = farVisible <= 8;
    for (const item of visibleBodies) {
      const far = item.body.far;
      const priority = item.body.selected || item.body.unread;
      if (far && !priority && ((!fewFar && item.pxRadius < 9) || farLabels >= 6)) {
        if (item.body.lastStyle.labelHidden !== true) {
          item.body.el.toggleAttribute('data-label-hidden', true);
          item.body.lastStyle.labelHidden = true;
        }
        continue;
      }
      // Ancho aproximado de la etiqueta (DM Mono es monoespaciada) para evitar choques y bordes.
      const labelW = Math.min(narrow ? 104 : 142, (item.body.nameLength || 8) * (narrow ? 5.2 : 6.1) + 18 + (item.body.unread ? 11 : 0));
      // Mantener la etiqueta dentro de la pantalla cuando la luna está cerca del borde.
      const left = item.x - labelW / 2;
      const lx = Math.round(left < margin ? margin - left : (left + labelW > right && item.x < right ? right - (left + labelW) : 0));
      if (item.body.lastStyle.lx !== lx) {
        item.body.el.style.setProperty('--lx', `${lx}px`);
        item.body.lastStyle.lx = lx;
      }
      const box = { x: left + lx, y: item.y + item.hit / 2 - 6, w: labelW, h: 20 };
      if (far && !priority) farLabels++;
      // Tampoco debe tapar otra luna o estrella, ni la barra de arriba o la ayuda de abajo.
      const offScreen = !priority && (box.y < 64 || box.y + box.h > state.height - 44);
      const clash = offScreen || labelBoxes.some((other) => overlaps(box, other))
        || visibleBodies.some((other) => other !== item && overlaps(box, other.disc));
      if (!clash) labelBoxes.push(box);
      const hide = clash && !item.body.selected && !item.body.unread;
      if (item.body.lastStyle.labelHidden !== hide) {
        item.body.el.toggleAttribute('data-label-hidden', hide);
        item.body.lastStyle.labelHidden = hide;
      }
    }
  }

  function updateOverlay() {
    const { width: w, height: h } = state;
    visibleBodies.length = 0;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(state.baseFov / 2));
    centerWorld.setFromMatrixPosition(system.matrixWorld);
    for (const body of bodies.values()) {
      const el = body.el;
      if (!el) continue;
      body.anchor.getWorldPosition(worldPos);
      const distance = worldPos.distanceTo(camera.position);
      const radius = body.radius * body.anchor.scale.x;
      const occluded = behindPlanet(camera.position, worldPos, distance, radius);
      projected.copy(worldPos).project(camera);
      const outside = projected.z > 1 || Math.abs(projected.x) > 1.25 || Math.abs(projected.y) > 1.25;
      const x = (projected.x * 0.5 + 0.5) * w;
      const y = (-projected.y * 0.5 + 0.5) * h;
      const pxRadius = (radius / (distance * tanHalf)) * (h / 2);
      const hidden = occluded || outside || (body.far && distance < 7);
      const last = body.lastStyle;
      if (last.occluded !== hidden) { el.toggleAttribute('data-occluded', hidden); last.occluded = hidden; }
      if (hidden) continue; // lo que no se ve no se mueve en la página: ahorra trabajo con cientos de cartas
      const hit = body.far ? Math.round(clamp(pxRadius * 2 + 14, 30, 90)) : Math.round(clamp(pxRadius * 2 + 16, 40, 120));
      const transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-50%)`;
      const z = String(Math.max(1, 4000 - Math.round(distance * 2)));
      if (last.transform !== transform) { el.style.transform = transform; last.transform = transform; }
      if (last.z !== z) { el.style.zIndex = z; last.z = z; }
      if (last.hit !== hit) { el.style.setProperty('--hit', `${hit}px`); last.hit = hit; }
      const r = Math.max(6, pxRadius * 1.1);
      visibleBodies.push({ body, x, y, hit, distance, pxRadius, disc: { x: x - r, y: y - r, w: r * 2, h: r * 2 } });
    }
    layoutLabels();
  }

  // Pausar las órbitas mientras se apunta o se enfoca una carta, para poder tocarla con calma.
  moonsLayer.addEventListener('pointerover', (event) => { if (event.target.closest('.celestial-card')) state.hovering = true; });
  moonsLayer.addEventListener('pointerout', (event) => {
    if (!event.relatedTarget || !event.relatedTarget.closest?.('.celestial-card')) state.hovering = false;
  });
  moonsLayer.addEventListener('focusin', () => { state.hovering = true; });
  moonsLayer.addEventListener('focusout', () => { state.hovering = false; });

  /* ---------- Posición de cada cuerpo según su zona ---------- */
  const placeTarget = new THREE.Vector3();
  const dragWorld = new THREE.Vector3();
  function placeBody(body, dt) {
    if (body.dragPoint) {
      dragWorld.copy(body.dragPoint);
      system.localToWorld(dragWorld);
      body.anchor.parent.worldToLocal(dragWorld);
      body.anchor.position.copy(dragWorld);
      body.blend = 1;
      return;
    }
    if (body.zone === 'belt') {
      const angle = body.phase + body.omega * state.simTime;
      placeTarget.copy(body.e1).multiplyScalar(Math.cos(angle) * body.a).addScaledVector(body.e2, Math.sin(angle) * body.a);
      placeTarget.y += body.lift;
    } else if (body.zone === 'constellation') {
      placeTarget.copy(body.home);
    } else {
      const angle = body.phase + body.omega * state.simTime;
      placeTarget.set(Math.cos(angle) * body.a, 0, Math.sin(angle) * body.a);
    }
    if (body.blend < 1) {
      body.blend = Math.min(1, body.blend + dt / 1.8);
      body.anchor.position.lerpVectors(body.blendFrom, placeTarget, easeInOut(body.blend));
    } else {
      body.anchor.position.copy(placeTarget);
    }
  }

  /* ---------- Bucle de animación ---------- */
  const view = new THREE.Matrix4();
  let last = performance.now();
  let perfFrames = 0;
  let perfTime = 0;
  let perfChecks = 0;

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    const reduce = reduceMotionQuery.matches;
    const targetScale = state.motion && !reduce && !state.hovering && !state.drawerOpen && !state.moveMode ? 1 : 0;
    state.timeScale += (targetScale - state.timeScale) * Math.min(1, dt * 4);
    state.simTime += dt * state.timeScale;
    if (!reduce) starUniforms.uTime.value += dt;

    planet.rotation.y += dt * 0.035 * state.timeScale;

    const scale = bodyScale();
    let farSelected = null;
    for (const body of bodies.values()) {
      body.selectAmount += ((body.selected ? 1 : 0) - body.selectAmount) * Math.min(1, dt * 6);
      placeBody(body, dt);
      if (body.far) {
        body.anchor.scale.setScalar(1 + 0.32 * body.selectAmount);
        if (body.selectAmount > 0.01 && (!farSelected || body.selectAmount > farSelected.selectAmount)) farSelected = body;
        continue;
      }
      const s = scale * (1 + 0.32 * body.selectAmount);
      body.anchor.scale.setScalar(s);
      if (body.type === 'star') {
        const pulse = reduce ? 1 : 1 + 0.12 * Math.sin(starUniforms.uTime.value * 2.2 + body.twinkle);
        body.glow.scale.setScalar(6.2 * body.size * pulse);
        body.spikes.scale.setScalar(8.5 * body.size * pulse);
        body.spikes.material.rotation += dt * 0.12 * state.timeScale;
        body.core.scale.setScalar(body.size);
      } else {
        body.mesh.scale.setScalar(1.25 * body.size);
        body.mesh.rotation.y += dt * body.spin * state.timeScale;
      }
      const haloPulse = reduce ? 1 : 1 + 0.06 * Math.sin(now / 420);
      body.halo.scale.setScalar(body.radius * 3.6 * haloPulse);
      body.halo.material.opacity = 0.85 * body.selectAmount;
      body.line.material.opacity = 0.1 + 0.34 * body.selectAmount;
    }

    // Zonas lejanas
    constellationGroup.rotation.y = (state.simTime * 0.0022) % (Math.PI * 2);
    if (farDirty) rebuildFar();
    updateFarBuffers();
    beltDust.rotation.y = (state.simTime * 0.004) % (Math.PI * 2);
    const dustTarget = beltCount ? (smallScreen ? 0.42 : 0.32) : 0;
    beltDust.material.opacity += (dustTarget - beltDust.material.opacity) * Math.min(1, dt * 2);
    beltDust.visible = beltDust.material.opacity > 0.005;
    for (const entry of constellationLines.values()) {
      const active = entry.members.some((member) => member.selected);
      entry.line.material.opacity += ((active ? 0.55 : 0.16) - entry.line.material.opacity) * Math.min(1, dt * 4);
    }

    const [targetX, targetY] = shiftTargets();
    const dx = targetX - state.shiftX;
    const dy = targetY - state.shiftY;
    if (Math.abs(dx) > 0.3 || Math.abs(dy) > 0.3) {
      const k = Math.min(1, dt * 4);
      state.shiftX += dx * k;
      state.shiftY += dy * k;
      applyProjection();
    } else if (dx !== 0 || dy !== 0) {
      state.shiftX = targetX;
      state.shiftY = targetY;
      applyProjection();
    }

    controls.autoRotate = state.showcase && !reduce;
    if (state.camAnim) stepCamera(dt);
    else controls.update(dt);

    camera.updateMatrixWorld();
    system.updateMatrixWorld();
    // El fondo (nebulosa y estrellas) acompaña a la cámara: así nunca se sale de él al alejarse.
    starField.position.copy(camera.position);
    nebula.position.copy(camera.position);
    if (farSelected) {
      farSelected.anchor.getWorldPosition(farHalo.position);
      const haloPulse = reduce ? 1 : 1 + 0.06 * Math.sin(now / 420);
      farHalo.scale.setScalar(farSelected.radius * 3.6 * haloPulse);
      farHalo.material.opacity = 0.85 * farSelected.selectAmount;
    } else {
      farHalo.material.opacity = 0;
    }
    view.copy(camera.matrixWorldInverse);
    const camTheta = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
    const sunTheta = camTheta + SUN_THETA_OFFSET;
    sunDir.set(Math.sin(sunTheta) * SUN_HORIZ, SUN_DIR.y, Math.cos(sunTheta) * SUN_HORIZ);
    sunLight.position.copy(sunDir).multiplyScalar(300);
    viewUniforms.uSunV.value.copy(sunDir).transformDirection(view);
    viewUniforms.uCenterV.value.setFromMatrixPosition(system.matrixWorld).applyMatrix4(view);
    viewUniforms.uRingNV.value.set(0, 1, 0).transformDirection(system.matrixWorld).transformDirection(view);

    if (composer && bloomAllowed) composer.render(dt);
    else renderer.render(scene, camera);
    updateOverlay();

    // Si el equipo va lento, bajar la resolución para que todo siga fluido.
    if (perfChecks < 3) {
      perfFrames++;
      perfTime += dt;
      if (perfFrames >= 120) {
        const avg = perfTime / perfFrames;
        if (avg > 0.034 && composer && bloomAllowed) {
          bloomAllowed = false; // primero se apaga el resplandor
        } else if (avg > 0.034 && pixelRatio > 1) {
          pixelRatio = Math.max(1, pixelRatio - 0.5);
          renderer.setPixelRatio(pixelRatio);
          starUniforms.uPixelRatio.value = pixelRatio;
          resize();
        }
        perfFrames = 0;
        perfTime = 0;
        perfChecks++;
      }
    }
  }

  /* ---------- Pérdida de contexto WebGL (por ejemplo, en móviles) ---------- */
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    renderer.setAnimationLoop(null);
    ui.detachRenderer();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    bakeTargets.forEach(renderBake);
    ringTexture.needsUpdate = true;
    ui.attachRenderer(api);
    last = performance.now();
    renderer.setAnimationLoop(frame);
  });

  /* ---------- Mover cartas a mano (solo administración) ---------- */
  const dragRaycaster = new THREE.Raycaster();
  const dragNdc = new THREE.Vector2();
  const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const dragInverse = new THREE.Matrix4();
  let dragging = null;

  // Punto del plano de las órbitas (coordenadas del sistema) bajo el dedo o el ratón.
  function pointerToSystem(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    dragNdc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    dragRaycaster.setFromCamera(dragNdc, camera);
    system.updateWorldMatrix(true, false);
    dragInverse.copy(system.matrixWorld).invert();
    const ray = dragRaycaster.ray.clone().applyMatrix4(dragInverse);
    const hit = new THREE.Vector3();
    if (!ray.intersectPlane(dragPlane, hit)) return null;
    const d = Math.hypot(hit.x, hit.z);
    if (d > 900) hit.multiplyScalar(900 / d);
    return hit;
  }

  // Convierte el lugar donde se soltó en un "placement" que se guarda para las dos.
  function placementAt(point) {
    const d = Math.hypot(point.x, point.z);
    const angle = Math.atan2(point.z, point.x);
    const [n0, n1] = orbitRange();
    const [b0, b1] = beltRange();
    const round = (value, digits = 4) => Number(value.toFixed(digits));
    if (d <= (n1 + b0) / 2) {
      const u = clamp((d - n0) / (n1 - n0), 0, 1);
      const a = n0 + u * (n1 - n0);
      const omega = 0.05 * Math.pow(30 / (state.portrait ? a * 1.1 : a), 1.5);
      return { zone: 'near', u: round(u), phase: round(angle - omega * state.simTime) };
    }
    if (d <= b1 + 40) {
      const u = clamp((d - b0) / (b1 - b0), 0, 1);
      const a = b0 + u * (b1 - b0);
      const omega = 0.05 * Math.pow(30 / a, 1.5);
      return { zone: 'belt', u: round(u), phase: round(angle - omega * state.simTime) };
    }
    // Más lejos: una estrella libre en el cielo lejano (gira despacio con las constelaciones).
    constellationGroup.updateWorldMatrix(true, false);
    const local = constellationGroup.worldToLocal(system.localToWorld(point.clone()));
    return { zone: 'constellation', pos: [round(local.x, 1), round(local.y, 1), round(local.z, 1)] };
  }

  function beginDrag(key) {
    const body = bodies.get(key);
    if (!body) return false;
    if (dragging && dragging.body !== body) dragging.body.dragPoint = null;
    dragging = { body, placement: null };
    return true;
  }
  function dragTo(clientX, clientY) {
    if (!dragging) return null;
    // Si la carta se recreó mientras se arrastraba (llegó una actualización), seguir con la nueva.
    dragging.body = bodies.get(dragging.body.key) || dragging.body;
    const point = pointerToSystem(clientX, clientY);
    if (!point) return dragging.placement ? { zone: dragging.placement.zone } : null;
    dragging.body.dragPoint = point;
    dragging.placement = placementAt(point);
    return { zone: dragging.placement.zone };
  }
  function endDrag() {
    if (!dragging) return null;
    const { placement } = dragging;
    dragging = null;
    return placement;
  }
  // Si no se pudo guardar, la carta vuelve suavemente a su lugar.
  function releaseDrag(key) {
    const body = bodies.get(key);
    if (!body?.dragPoint) return;
    body.dragPoint = null;
    body.blendFrom = body.anchor.position.clone();
    body.blend = 0;
  }

  /* ---------- API para la interfaz ---------- */
  const api = {
    setBodies,
    zoomBy(factor) {
      const to = currentSpherical();
      to.radius = clamp(to.radius * factor, controls.minDistance, controls.maxDistance);
      animateCamera(to, 0.45);
    },
    focus(key) {
      focusBody(key);
    },
    recenter() {
      animateCamera(defaultSpherical(), 0.9);
    },
    overview() {
      // Se aleja hasta que se ve todo: lo cercano, el cinturón y las constelaciones.
      let extent = orbitRange()[1];
      for (const body of bodies.values()) {
        if (!body.far) continue;
        extent = Math.max(extent, body.zone === 'belt' ? beltRange()[1] + 4 : body.home.length() + 22);
      }
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(state.baseFov / 2));
      const aspect = Math.min(1, state.width / state.height);
      const radius = clamp((extent * 1.06) / (tanHalf * aspect), fitDistance() * 1.25, controls.maxDistance);
      const current = currentSpherical();
      animateCamera(new THREE.Spherical(radius, state.portrait ? 0.92 : 1.08, current.theta), 1.5, easeInOut, 'move');
    },
    setMotion(on) {
      state.motion = !!on;
    },
    setDrawerOpen(open) {
      state.drawerOpen = !!open;
    },
    setShowcase(on) {
      state.showcase = !!on;
    },
    setMoveMode(on) {
      state.moveMode = !!on;
      if (!on && dragging) {
        releaseDrag(dragging.body.key);
        dragging = null;
      }
    },
    beginDrag,
    dragTo,
    endDrag,
    releaseDrag,
  };

  renderer.setAnimationLoop(frame);
  ui.attachRenderer(api);
}
