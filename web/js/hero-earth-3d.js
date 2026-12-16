import * as THREE from "/vendor/three.module.min.js";

/**
 * Apple Style B Liquid-Glass 3D Earth Hero:
 * - Pure optical water-drop Fresnel rim & subtle chromatic dispersion
 * - 360-deg mouse drag rotation with physical inertia
 * - Direct click on the 3D Earth enters the Footprint Globe (/map)
 */

function buildStudioEnvironment(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x1f2b3c);

  // Crisp bright pure-white top-left optical softbox (signature Apple glass catchlight)
  const topLeftKey = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 10),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(4.2, 4.4, 4.8), side: THREE.DoubleSide })
  );
  topLeftKey.position.set(-5, 8, 7);
  topLeftKey.lookAt(0, 0, 0);
  envScene.add(topLeftKey);

  // Warm champagne-pearl right fill
  const warmRight = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 2.7, 2.5), side: THREE.DoubleSide })
  );
  warmRight.position.set(10, 3, 4);
  warmRight.lookAt(0, 0, 0);
  envScene.add(warmRight);

  // Cool glacial optical rim strip on left
  const coolLeft = new THREE.Mesh(
    new THREE.PlaneGeometry(10, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 3.2, 3.9), side: THREE.DoubleSide })
  );
  coolLeft.position.set(-10, -1, 5);
  coolLeft.lookAt(0, 0, 0);
  envScene.add(coolLeft);

  // Soft white lower specular bounce
  const bottomBounce = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 2.0, 2.3), side: THREE.DoubleSide })
  );
  bottomBounce.position.set(0, -9, 4);
  bottomBounce.rotation.x = -Math.PI / 2;
  envScene.add(bottomBounce);

  // Razor-sharp curved white highlight ribbon
  const specRibbon = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 15),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(5.5, 5.6, 5.8), side: THREE.DoubleSide })
  );
  specRibbon.position.set(4, 6, 9);
  specRibbon.lookAt(0, 0, 0);
  envScene.add(specRibbon);

  const renderTarget = pmrem.fromScene(envScene, 0.03);
  pmrem.dispose();
  return renderTarget.texture;
}

function createAppleLiquidFresnelMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uHover: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vNormalW;
      varying vec3 vViewDirW;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewDirW = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform float uHover;
      varying vec3 vNormalW;
      varying vec3 vViewDirW;
      void main() {
        float ndotv = clamp(dot(normalize(vNormalW), normalize(vViewDirW)), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 3.2);
        float tightRim = pow(1.0 - ndotv, 6.5);

        // Signature Apple Style B pure white liquid glass rim + whisper cool/warm optical edge
        vec3 n = normalize(vNormalW);
        vec3 coolTint = vec3(0.74, 0.90, 1.00);
        vec3 warmTint = vec3(1.00, 0.87, 0.78);
        vec3 rimColor = mix(coolTint, warmTint, smoothstep(-0.6, 0.7, n.x));
        vec3 pureWhite = vec3(1.0);

        // Curved water-droplet specular catchlight at upper-left
        vec3 lightDir = normalize(vec3(-0.48, 0.62, 0.62));
        vec3 halfVec = normalize(lightDir + normalize(vViewDirW));
        float specDot = pow(max(dot(n, halfVec), 0.0), 42.0);
        float softSpec = pow(max(dot(n, halfVec), 0.0), 9.0) * 0.16;

        float boost = 1.0 + uHover * 0.35;
        vec3 col = rimColor * fresnel * 0.55 * boost
                 + pureWhite * tightRim * 0.82 * boost
                 + pureWhite * (specDot * 0.9 + softSpec);

        float alpha = clamp((fresnel * 0.62 + tightRim * 0.72 + specDot * 0.75 + softSpec) * boost, 0.0, 0.95);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function createBiconvexLensGeometry(radius = 0.72, thickness = 0.24, segments = 48) {
  const pts = [];
  const halfT = thickness / 2;
  const edgeT = halfT * 0.28;
  const steps = 16;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const r = t * radius;
    const y = edgeT + (halfT - edgeT) * Math.cos(t * Math.PI * 0.5);
    pts.push(new THREE.Vector2(r, y));
  }
  pts.push(new THREE.Vector2(radius, edgeT * 0.65));
  pts.push(new THREE.Vector2(radius, -edgeT * 0.65));
  for (let i = steps; i >= 0; i--) {
    const t = i / steps;
    const r = t * radius;
    const y = -(edgeT + (halfT - edgeT) * Math.cos(t * Math.PI * 0.5));
    pts.push(new THREE.Vector2(r, y));
  }
  return new THREE.LatheGeometry(pts, segments);
}

function latLonToVector3(latDeg, lonDeg, radius) {
  const phi = ((90 - latDeg) * Math.PI) / 180;
  const theta = ((lonDeg + 180) * Math.PI) / 180;
  const x = -radius * Math.sin(phi) * Math.cos(theta);
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return new THREE.Vector3(x, y, z);
}

export class HeroEarth3D {
  constructor(containerEl, { onEarthClick } = {}) {
    this.containerEl = containerEl;
    this.onEarthClick = onEarthClick;
    this.rafId = null;
    this.disposed = false;

    this.rotY = -2.25;
    this.rotX = 0.22;
    this.velY = 0;
    this.velX = 0;
    this.isDragging = false;
    this.dragMoved = 0;
    this.lastX = 0;
    this.lastY = 0;
    this.mouseX = 0;
    this.mouseY = 0;
    this.isHoveringEarth = false;
    this.hoverAmount = 0;
    this.earthScale = 1.0;

    this.raycaster = new THREE.Raycaster();
    this.pointerNDC = new THREE.Vector2(99, 99);

    this._init();
  }

  _init() {
    const w = this.containerEl.clientWidth || 640;
    const h = this.containerEl.clientHeight || 540;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(36, w / h, 0.1, 100);
    this.camera.position.set(0, 0, 10.6);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.24;
    this.containerEl.appendChild(this.renderer.domElement);

    const envTex = buildStudioEnvironment(this.renderer);
    this.scene.environment = envTex;

    this.scene.add(new THREE.AmbientLight(0xeef5ff, 0.55));

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.6);
    keyLight.position.set(-5, 6, 7);
    this.scene.add(keyLight);

    const warmRim = new THREE.DirectionalLight(0xffece0, 2.0);
    warmRim.position.set(7, 3, 5);
    this.scene.add(warmRim);

    const bottomFill = new THREE.PointLight(0xd8e8ff, 1.5, 18);
    bottomFill.position.set(0, -6, 5);
    this.scene.add(bottomFill);

    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);

    // 1. Apple Style B Liquid-Glass Earth Group
    this.earthGroup = new THREE.Group();
    this.rootGroup.add(this.earthGroup);

    const appleGlassEarthMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(0xf7fbff),
      transmission: 0.96,
      opacity: 1,
      transparent: true,
      roughness: 0.03,
      metalness: 0.0,
      ior: 1.52,
      thickness: 1.9,
      iridescence: 0.65,
      iridescenceIOR: 1.33,
      iridescenceThicknessRange: [120, 380],
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.85,
      attenuationColor: new THREE.Color(0xe6f2ff),
      attenuationDistance: 6.0,
    });

    this.earthShell = new THREE.Mesh(new THREE.SphereGeometry(2.08, 72, 72), appleGlassEarthMat);
    this.earthGroup.add(this.earthShell);

    // Apple Style B pure-optical Fresnel & water-drop specular coat
    this.fresnelMat = createAppleLiquidFresnelMaterial();
    const fresnelShell = new THREE.Mesh(new THREE.SphereGeometry(2.125, 72, 72), this.fresnelMat);
    this.earthGroup.add(fresnelShell);

    // Frosted white-silver continents + fine lat/lon glass wireframe
    const texLoader = new THREE.TextureLoader();
    texLoader.load("/assets/earth-frosted-map.png", (earthTex) => {
      if (this.disposed) return;
      earthTex.colorSpace = THREE.SRGBColorSpace;
      earthTex.anisotropy = 8;

      const continentMat = new THREE.MeshPhysicalMaterial({
        map: earthTex,
        transparent: true,
        opacity: 0.94,
        roughness: 0.28,
        metalness: 0.05,
        clearcoat: 0.85,
        clearcoatRoughness: 0.1,
        side: THREE.DoubleSide,
        depthWrite: false,
      });

      const continentMesh = new THREE.Mesh(new THREE.SphereGeometry(2.105, 72, 72), continentMat);
      this.earthGroup.add(continentMesh);
    });

    // Subtle internal flowing iridescent liquid-glass waves inside the droplet globe
    this.innerWaveGroup = new THREE.Group();
    this.earthGroup.add(this.innerWaveGroup);

    const waveCurvePts = [];
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const r = 1.32 + Math.sin(a * 3) * 0.16;
      const y = Math.sin(a * 2) * 0.4;
      waveCurvePts.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    const waveCurve = new THREE.CatmullRomCurve3(waveCurvePts, true);
    const liquidWaveMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(0xf2f8ff),
      transmission: 0.78,
      roughness: 0.05,
      metalness: 0.08,
      ior: 1.5,
      thickness: 0.75,
      iridescence: 0.95,
      iridescenceIOR: 1.42,
      iridescenceThicknessRange: [180, 560],
      clearcoat: 1.0,
      envMapIntensity: 1.9,
      transparent: true,
      opacity: 0.76,
    });

    const waveMesh1 = new THREE.Mesh(new THREE.TubeGeometry(waveCurve, 96, 0.13, 24, true), liquidWaveMat);
    waveMesh1.rotation.z = 0.28;
    waveMesh1.position.y = 0.22;
    this.innerWaveGroup.add(waveMesh1);

    const waveMesh2 = new THREE.Mesh(new THREE.TubeGeometry(waveCurve, 84, 0.1, 20, true), liquidWaveMat);
    waveMesh2.rotation.z = -0.34;
    waveMesh2.rotation.y = 1.4;
    waveMesh2.position.y = -0.34;
    waveMesh2.scale.setScalar(0.84);
    this.innerWaveGroup.add(waveMesh2);

    // Subtle luminous pearl footprint beacons for 大兴安岭 & 长白山
    const pinMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const pinHaloMat = new THREE.MeshBasicMaterial({
      color: 0xbfe8ff,
      transparent: true,
      opacity: 0.45,
    });
    const footprints = [
      { lat: 51.672, lon: 122.421 },
      { lat: 42.006, lon: 128.055 },
    ];
    for (const fp of footprints) {
      const pos = latLonToVector3(fp.lat, fp.lon, 2.14);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 16), pinMat);
      dot.position.copy(pos);
      const halo = new THREE.Mesh(new THREE.SphereGeometry(0.105, 16, 16), pinHaloMat);
      halo.position.copy(pos);
      this.earthGroup.add(dot, halo);
    }

    // 2. Surrounding Floating Apple Liquid-Glass Camera Lenses & Water Droplets
    const opticalLensMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(0xfafcff),
      transmission: 0.96,
      roughness: 0.025,
      metalness: 0.0,
      ior: 1.54,
      thickness: 0.9,
      iridescence: 0.55,
      iridescenceIOR: 1.34,
      iridescenceThicknessRange: [130, 360],
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMapIntensity: 2.1,
      transparent: true,
    });

    this.floaters = [];

    const addFloater = (mesh, basePos, baseRot, amp = 0.1, speed = 0.9, phase = 0) => {
      mesh.position.set(...basePos);
      mesh.rotation.set(...baseRot);
      this.rootGroup.add(mesh);
      this.floaters.push({
        mesh,
        baseY: basePos[1],
        baseRotZ: baseRot[2],
        amp,
        speed,
        phase,
      });
    };

    addFloater(
      new THREE.Mesh(createBiconvexLensGeometry(0.68, 0.22, 48), opticalLensMat),
      [-2.62, 1.22, 0.45],
      [0.35, 0.2, 1.18],
      0.11,
      0.85,
      0.2
    );
    addFloater(
      new THREE.Mesh(createBiconvexLensGeometry(0.84, 0.24, 48), opticalLensMat),
      [-2.52, -1.68, 0.7],
      [0.25, -0.3, -1.05],
      0.13,
      0.75,
      1.6
    );
    addFloater(
      new THREE.Mesh(createBiconvexLensGeometry(0.82, 0.24, 48), opticalLensMat),
      [2.65, 1.48, 0.3],
      [0.32, 0.25, -1.12],
      0.12,
      0.8,
      2.4
    );

    const ringLens = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.145, 28, 64), opticalLensMat);
    addFloater(ringLens, [2.72, -1.35, 0.55], [0.5, 0.72, 0.3], 0.1, 0.9, 3.8);

    addFloater(
      new THREE.Mesh(createBiconvexLensGeometry(0.42, 0.14, 36), opticalLensMat),
      [1.36, -2.35, 0.65],
      [0.95, 0.2, 0.55],
      0.08,
      1.1,
      4.5
    );

    const dropletConfigs = [
      { r: 0.26, pos: [-1.42, 2.38, 0.6], amp: 0.12, speed: 1.0, phase: 0.8 },
      { r: 0.18, pos: [3.35, -1.92, 0.4], amp: 0.1, speed: 1.15, phase: 2.1 },
      { r: 0.065, pos: [-1.18, -2.25, 0.9], amp: 0.08, speed: 1.3, phase: 3.0 },
      { r: 0.055, pos: [1.38, 2.18, 0.7], amp: 0.09, speed: 1.25, phase: 4.2 },
      { r: 0.045, pos: [2.85, -0.35, 0.8], amp: 0.07, speed: 1.4, phase: 5.1 },
    ];
    for (const d of dropletConfigs) {
      const orb = new THREE.Mesh(new THREE.SphereGeometry(d.r, 32, 32), opticalLensMat);
      addFloater(orb, d.pos, [0, 0, 0], d.amp, d.speed, d.phase);
    }

    this._bindEvents();
    this._startLoop();
  }

  _hitTestEarth(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    this.pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const hits = this.raycaster.intersectObject(this.earthShell, false);
    return hits.length > 0;
  }

  _bindEvents() {
    const dom = this.renderer.domElement;

    this._onPointerDown = (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      this.isDragging = true;
      this.dragMoved = 0;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.velX = 0;
      this.velY = 0;
      this.containerEl.classList.add("dragging");
    };

    this._onPointerMove = (e) => {
      const rect = this.containerEl.getBoundingClientRect();
      if (rect.width && rect.height) {
        this.mouseX = (e.clientX - rect.left) / rect.width - 0.5;
        this.mouseY = (e.clientY - rect.top) / rect.height - 0.5;
        const lx = Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100));
        const ly = Math.max(4, Math.min(96, ((e.clientY - rect.top) / rect.height) * 100));
        this.containerEl.style.setProperty("--lx", `${lx.toFixed(1)}%`);
        this.containerEl.style.setProperty("--ly", `${ly.toFixed(1)}%`);
      }

      if (!this.isDragging) {
        const over = this._hitTestEarth(e.clientX, e.clientY);
        if (over !== this.isHoveringEarth) {
          this.isHoveringEarth = over;
          this.containerEl.classList.toggle("earth-hovered", over);
        }
        return;
      }

      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.dragMoved += Math.hypot(dx, dy);

      this.rotY += dx * 0.0085;
      this.rotX = Math.max(-1.05, Math.min(1.05, this.rotX + dy * 0.0065));
      this.velY = dx * 0.0045;
      this.velX = dy * 0.003;
    };

    this._onPointerUp = (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.containerEl.classList.remove("dragging");

      // Direct click on the 3D Earth (not a drag) -> open Footprint Globe (/map)
      if (this.dragMoved <= 6 && this._hitTestEarth(e.clientX, e.clientY)) {
        if (this.onEarthClick) this.onEarthClick();
      }
    };

    this._onPointerLeave = () => {
      this.isHoveringEarth = false;
      this.containerEl.classList.remove("earth-hovered");
    };

    this._onResize = () => {
      if (this.disposed) return;
      const w = this.containerEl.clientWidth || 640;
      const h = this.containerEl.clientHeight || 540;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };

    dom.addEventListener("pointerdown", this._onPointerDown);
    this.containerEl.addEventListener("pointerleave", this._onPointerLeave);
    window.addEventListener("pointermove", this._onPointerMove);
    window.addEventListener("pointerup", this._onPointerUp);
    window.addEventListener("resize", this._onResize);
  }

  _startLoop() {
    const clock = new THREE.Clock();

    const animate = () => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();

      if (!this.isDragging) {
        this.rotY += this.velY + 0.0028;
        this.rotX = Math.max(-1.05, Math.min(1.05, this.rotX + this.velX));
        this.velY *= 0.94;
        this.velX *= 0.94;
      }

      // Smooth Apple hover scale & Fresnel specular intensification
      const targetHover = this.isHoveringEarth && !this.isDragging ? 1.0 : 0.0;
      this.hoverAmount += (targetHover - this.hoverAmount) * 0.1;
      this.fresnelMat.uniforms.uHover.value = this.hoverAmount;

      const targetScale = 1.0 + this.hoverAmount * 0.036;
      this.earthScale += (targetScale - this.earthScale) * 0.1;
      this.earthGroup.scale.setScalar(this.earthScale);

      this.earthGroup.rotation.y = this.rotY;
      this.earthGroup.rotation.x = this.rotX;

      this.innerWaveGroup.rotation.y = -t * 0.18;
      this.innerWaveGroup.rotation.x = Math.sin(t * 0.4) * 0.14;

      this.rootGroup.rotation.y += (this.mouseX * 0.16 - this.rootGroup.rotation.y) * 0.05;
      this.rootGroup.rotation.x += (this.mouseY * 0.12 - this.rootGroup.rotation.x) * 0.05;

      for (const f of this.floaters) {
        f.mesh.position.y = f.baseY + Math.sin(t * f.speed + f.phase) * f.amp;
        f.mesh.rotation.z = f.baseRotZ + Math.sin(t * f.speed * 0.6 + f.phase) * 0.04;
      }

      this.renderer.render(this.scene, this.camera);
    };

    animate();
  }

  destroy() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    const dom = this.renderer?.domElement;
    if (dom) {
      dom.removeEventListener("pointerdown", this._onPointerDown);
    }
    this.containerEl.removeEventListener("pointerleave", this._onPointerLeave);
    window.removeEventListener("pointermove", this._onPointerMove);
    window.removeEventListener("pointerup", this._onPointerUp);
    window.removeEventListener("resize", this._onResize);
    this.renderer?.dispose();
    if (dom && dom.parentNode) dom.parentNode.removeChild(dom);
  }
}
