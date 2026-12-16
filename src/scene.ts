import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Sky } from "three/addons/objects/Sky.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { V } from "./math";
import { AIR_G } from "./physics";
import type { Frame, HeatmapMode, SampledFrame, TimeOfDay, Vec3 } from "./types";

interface ArmPivot {
  obj: THREE.Object3D;
  side: number;
  baseRotX: number;
  baseRotZ: number;
}

interface CarSlot {
  root: THREE.Group;
  placeholder: THREE.Group | null;
  armPivots: ArmPivot[];
  raise: number;
}

export interface FrameTelemetry {
  speedKmh: number;
  gForce: number;
}

export class CoasterScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly trackGroup: THREE.Group;
  readonly guideGroup: THREE.Group;
  readonly flagGroup: THREE.Group;
  readonly trainGroup: THREE.Group;
  readonly ghostGroup: THREE.Group;

  private sky: Sky;
  private stars: THREE.Points;
  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private sunDir = new THREE.Vector3();
  private cloudGroup: THREE.Group;
  private envPropsGroup: THREE.Group;
  private stationAnchor: THREE.Group;
  private stationStilts: THREE.InstancedMesh | null = null;
  private ferrisRotor: THREE.Object3D | null = null;
  private trainCars: CarSlot[] = [];
  private ghostCar: THREE.Group;

  private matRail: THREE.MeshStandardMaterial;
  private matSpine: THREE.MeshStandardMaterial;
  private matTie: THREE.MeshStandardMaterial;
  private matPole: THREE.MeshStandardMaterial;
  private matFooting: THREE.MeshStandardMaterial;
  private matCatwalk: THREE.MeshStandardMaterial;
  private matChain: THREE.MeshStandardMaterial;
  private matBrakeFin: THREE.MeshStandardMaterial;
  private matGoalArch: THREE.MeshStandardMaterial;
  private matGuide: THREE.MeshStandardMaterial;

  private lastW = 0;
  private lastH = 0;
  private canvas: HTMLCanvasElement;
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();

  timeOfDay: TimeOfDay = "day";
  heatmapMode: HeatmapMode = "normal";

  private readonly _m4 = new THREE.Matrix4();
  private readonly _vR = new THREE.Vector3();
  private readonly _vU = new THREE.Vector3();
  private readonly _vF = new THREE.Vector3();
  private readonly _vP = new THREE.Vector3();
  private readonly _q = new THREE.Quaternion();
  private readonly _s = new THREE.Vector3();

  private readonly TRACK_COLORS = {
    rail:        new THREE.Color(0xd0d9e6),
    railLift:    new THREE.Color(0xf59227),
    railBrake:   new THREE.Color(0xe04238),
    railStation: new THREE.Color(0x3ab86f),
    railAuto:    new THREE.Color(0x4cb8e6),
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xc7dff2, 0.002);

    this.camera = new THREE.PerspectiveCamera(58, 1, 0.12, 1200);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = envRT.texture;
    this.scene.environmentIntensity = 0.65;

    this.sky = new Sky();
    this.sky.scale.setScalar(1500);
    this.scene.add(this.sky);

    this.stars = this.createStarfield();
    this.stars.visible = false;
    this.scene.add(this.stars);

    this.hemiLight = new THREE.HemisphereLight(0xaad6ff, 0x4b6a3b, 0.85);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff6e5, 2.35);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 340;
    this.sunLight.shadow.camera.left = -95;
    this.sunLight.shadow.camera.right = 95;
    this.sunLight.shadow.camera.top = 95;
    this.sunLight.shadow.camera.bottom = -95;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.matRail = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.24,
      metalness: 0.72,
    });
    this.matSpine = new THREE.MeshStandardMaterial({
      color: 0x354860,
      roughness: 0.34,
      metalness: 0.75,
    });
    this.matTie = new THREE.MeshStandardMaterial({
      color: 0x455870,
      roughness: 0.4,
      metalness: 0.7,
    });
    this.matPole = new THREE.MeshStandardMaterial({
      color: 0x5c6e84,
      roughness: 0.44,
      metalness: 0.62,
    });
    this.matFooting = new THREE.MeshStandardMaterial({
      color: 0xb8b5ae,
      roughness: 0.88,
      metalness: 0.05,
    });
    this.matCatwalk = new THREE.MeshStandardMaterial({
      color: 0x6c7580,
      roughness: 0.62,
      metalness: 0.55,
    });
    this.matChain = new THREE.MeshStandardMaterial({
      color: 0x26292e,
      roughness: 0.5,
      metalness: 0.82,
    });
    this.matBrakeFin = new THREE.MeshStandardMaterial({
      color: 0xd93830,
      roughness: 0.35,
      metalness: 0.65,
    });
    this.matGoalArch = new THREE.MeshStandardMaterial({
      color: 0xe6352e,
      roughness: 0.35,
      metalness: 0.25,
      emissive: 0x551010,
      emissiveIntensity: 0.45,
    });
    this.matGuide = new THREE.MeshStandardMaterial({
      color: 0xf7b733,
      roughness: 0.35,
      emissive: 0x774b00,
      emissiveIntensity: 0.5,
    });

    this.buildEnvironment();
    this.cloudGroup = this.buildClouds();
    this.scene.add(this.cloudGroup);

    this.envPropsGroup = new THREE.Group();
    this.scene.add(this.envPropsGroup);

    this.stationAnchor = new THREE.Group();
    this.scene.add(this.stationAnchor);

    this.trainGroup = new THREE.Group();
    this.scene.add(this.trainGroup);
    for (let i = 0; i < 3; i++) {
      const root = new THREE.Group();
      const placeholder = this.makeFallbackCar(i === 0);
      root.add(placeholder);
      this.trainGroup.add(root);
      this.trainCars.push({ root, placeholder, armPivots: [], raise: 0 });
    }

    this.ghostGroup = new THREE.Group();
    this.ghostCar = this.makeGhostCar();
    this.ghostGroup.add(this.ghostCar);
    this.ghostGroup.visible = false;
    this.scene.add(this.ghostGroup);

    this.trackGroup = new THREE.Group();
    this.scene.add(this.trackGroup);

    this.guideGroup = new THREE.Group();
    this.scene.add(this.guideGroup);

    this.flagGroup = new THREE.Group();
    this.scene.add(this.flagGroup);

    this.applyTimeOfDay("day");
    void this.loadBlenderAssets();
  }

  private createStarfield(): THREE.Points {
    const count = 900;
    const pos = new Float32Array(count * 3);
    let seed = 777;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < count; i++) {
      const theta = rnd() * Math.PI * 2;
      const phi = Math.acos(0.15 + rnd() * 0.85);
      const r = 680;
      pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      pos[i * 3 + 1] = r * Math.cos(phi);
      pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color: 0xeef5ff, size: 2.6, sizeAttenuation: true });
    return new THREE.Points(geo, mat);
  }

  private createParkGroundTexture(): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#568a44";
    ctx.fillRect(0, 0, 512, 512);
    let s = 42;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 1800; i++) {
      const x = rnd() * 512;
      const y = rnd() * 512;
      const r = 6 + rnd() * 24;
      ctx.fillStyle = rnd() > 0.5 ? "rgba(110,165,78,0.16)" : "rgba(52,102,42,0.16)";
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "rgba(255,255,255,0.035)";
    for (let x = 0; x < 512; x += 64) ctx.fillRect(x, 0, 32, 512);
    for (let i = 0; i < 8000; i++) {
      ctx.fillStyle = rnd() > 0.5 ? "rgba(145,195,95,0.22)" : "rgba(38,76,30,0.22)";
      ctx.fillRect(rnd() * 512, rnd() * 512, 2, 3);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(34, 34);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  private createPlazaTexture(): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#c9c4ba";
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = "rgba(90,85,78,0.28)";
    ctx.lineWidth = 2;
    for (let i = 0; i <= 256; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 256);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(256, i);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(6, 6);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private buildEnvironment(): void {
    const groundMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1100, 1100),
      new THREE.MeshStandardMaterial({
        map: this.createParkGroundTexture(),
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.receiveShadow = true;
    this.scene.add(groundMesh);

    const plazaMat = new THREE.MeshStandardMaterial({
      map: this.createPlazaTexture(),
      roughness: 0.85,
      metalness: 0.02,
    });
    const plaza = new THREE.Mesh(new THREE.CylinderGeometry(19, 19.5, 0.08, 36), plazaMat);
    plaza.position.set(0, 0.02, 4.5);
    plaza.receiveShadow = true;
    this.scene.add(plaza);

    const pathGeo = new THREE.PlaneGeometry(7.5, 165);
    const path1 = new THREE.Mesh(pathGeo, plazaMat);
    path1.rotation.x = -Math.PI / 2;
    path1.position.set(0, 0.04, -75);
    path1.receiveShadow = true;
    this.scene.add(path1);

    const segs = 96;
    const pos: number[] = [];
    const idx: number[] = [];
    const col: number[] = [];
    const cBase = new THREE.Color(0x4b7847);
    const cPeak = new THREE.Color(0x6d936c);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rIn = 270;
      const rOut = 480;
      const h =
        18 +
        26 * Math.sin(a * 3.0 + 0.5) * Math.sin(a * 3.0 + 0.5) +
        14 * Math.cos(a * 7.0 + 1.2) +
        8 * Math.sin(a * 11.0);
      pos.push(Math.cos(a) * rIn, -1, Math.sin(a) * rIn);
      col.push(cBase.r, cBase.g, cBase.b);
      pos.push(Math.cos(a) * (rIn + 90), Math.max(6, h), Math.sin(a) * (rIn + 90));
      col.push(cPeak.r, cPeak.g, cPeak.b);
      pos.push(Math.cos(a) * rOut, -2, Math.sin(a) * rOut);
      col.push(cBase.r, cBase.g, cBase.b);
    }
    for (let i = 0; i < segs; i++) {
      const k = i * 3;
      idx.push(k, k + 3, k + 1, k + 1, k + 3, k + 4);
      idx.push(k + 1, k + 4, k + 2, k + 2, k + 4, k + 5);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const hills = new THREE.Mesh(
      g,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 })
    );
    this.scene.add(hills);
  }

  private buildClouds(): THREE.Group {
    const cgAll = new THREE.Group();
    const cMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0,
      transparent: true,
      opacity: 0.88,
    });
    const sphereGeo = new THREE.SphereGeometry(1, 10, 8);
    let cs = 999;
    const rnd = () => {
      cs = (cs * 1103515245 + 12345) & 0x7fffffff;
      return cs / 0x7fffffff;
    };
    for (let i = 0; i < 24; i++) {
      const cg = new THREE.Group();
      const ang = rnd() * Math.PI * 2;
      const rad = 90 + rnd() * 260;
      cg.position.set(Math.cos(ang) * rad, 78 + rnd() * 55, Math.sin(ang) * rad);
      const puffs = 3 + Math.floor(rnd() * 3);
      for (let j = 0; j < puffs; j++) {
        const m = new THREE.Mesh(sphereGeo, cMat);
        const sx = 9 + rnd() * 11;
        m.scale.set(sx, sx * (0.42 + rnd() * 0.16), sx * (0.65 + rnd() * 0.25));
        m.position.set((j - puffs / 2) * 9, (rnd() - 0.5) * 3, (rnd() - 0.5) * 6);
        cg.add(m);
      }
      cgAll.add(cg);
    }
    return cgAll;
  }

  private enableShadows(obj: THREE.Object3D): void {
    obj.traverse((n) => {
      if ((n as THREE.Mesh).isMesh) {
        n.castShadow = true;
        n.receiveShadow = true;
      }
    });
  }

  private makeFallbackCar(isLead: boolean): THREE.Group {
    const g = new THREE.Group();
    const mBody = new THREE.MeshStandardMaterial({ color: 0xcc1820, roughness: 0.22, metalness: 0.25 });
    const mStripe = new THREE.MeshStandardMaterial({ color: 0xfac820, roughness: 0.25, metalness: 0.35 });
    const mDark = new THREE.MeshStandardMaterial({ color: 0x262b35, roughness: 0.45, metalness: 0.8 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.65, 2.2), mBody);
    body.position.set(0, 0.45, 0);
    g.add(body);
    if (isLead) {
      const nose = new THREE.Mesh(new THREE.SphereGeometry(0.6, 14, 10), mBody);
      nose.scale.set(1.04, 0.56, 1.1);
      nose.position.set(0, 0.42, 1.15);
      g.add(nose);
    }
    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.1, 2.1), mStripe);
    trim.position.set(0, 0.58, 0);
    g.add(trim);
    const bogie = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.16, 1.9), mDark);
    bogie.position.set(0, 0.1, 0);
    g.add(bogie);
    this.enableShadows(g);
    return g;
  }

  private makeGhostCar(): THREE.Group {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x3be8ff,
      emissive: 0x1aa8cc,
      emissiveIntensity: 0.65,
      transparent: true,
      opacity: 0.52,
      roughness: 0.2,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.72, 2.4), mat);
    body.position.set(0, 0.48, 0);
    g.add(body);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 8), mat);
    nose.scale.set(1.04, 0.56, 1.1);
    nose.position.set(0, 0.44, 1.25);
    g.add(nose);
    return g;
  }

  private collectArmPivots(obj: THREE.Object3D): ArmPivot[] {
    const list: ArmPivot[] = [];
    obj.traverse((n) => {
      if (n.name && n.name.startsWith("ArmPivot_")) {
        const side = n.name.endsWith("_L") ? -1 : 1;
        list.push({ obj: n, side, baseRotX: n.rotation.x, baseRotZ: n.rotation.z });
      }
    });
    return list;
  }

  private async loadBlenderAssets(): Promise<void> {
    const gltfLoader = new GLTFLoader();
    const loadGLB = (url: string) =>
      new Promise<THREE.Group>((resolve, reject) => {
        gltfLoader.load(url, (gltf) => resolve(gltf.scene), undefined, (err) => reject(err));
      });

    try {
      const [leadScene, midScene] = await Promise.all([
        loadGLB("./assets/coaster_car_lead.glb"),
        loadGLB("./assets/coaster_car_mid.glb"),
      ]);
      for (let i = 0; i < 3; i++) {
        const model = (i === 0 ? leadScene : midScene).clone(true);
        this.enableShadows(model);
        const slot = this.trainCars[i];
        if (slot.placeholder) {
          slot.root.remove(slot.placeholder);
          slot.placeholder = null;
        }
        slot.root.add(model);
        slot.armPivots = this.collectArmPivots(model);
      }
    } catch (e) {
      console.warn("Blender車両GLBの読み込みをスキップ（フォールバック使用）:", e);
    }

    try {
      const stScene = await loadGLB("./assets/station_building.glb");
      this.enableShadows(stScene);
      this.stationAnchor.add(stScene);
    } catch (e) {
      console.warn("駅舎GLBの読み込みをスキップ:", e);
    }

    try {
      const fw = await loadGLB("./assets/ferris_wheel.glb");
      this.enableShadows(fw);
      fw.position.set(92, 0, -72);
      fw.rotation.y = -0.55;
      this.envPropsGroup.add(fw);
      fw.traverse((n) => {
        if (n.name === "Wheel_Rotor") this.ferrisRotor = n;
      });
    } catch (e) {
      console.warn("観覧車GLBの読み込みをスキップ:", e);
    }

    try {
      const pav = await loadGLB("./assets/park_pavilion.glb");
      this.enableShadows(pav);
      const p1 = pav.clone(true);
      p1.position.set(-56, 0, -48);
      this.envPropsGroup.add(p1);
      const p2 = pav.clone(true);
      p2.position.set(58, 0, 56);
      p2.rotation.y = 0.7;
      this.envPropsGroup.add(p2);
    } catch (e) {
      console.warn("パビリオンGLBの読み込みをスキップ:", e);
    }

    try {
      const [pine, oak] = await Promise.all([
        loadGLB("./assets/tree_pine.glb"),
        loadGLB("./assets/tree_deciduous.glb"),
      ]);
      this.enableShadows(pine);
      this.enableShadows(oak);
      let seed = 12345;
      const rnd = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
      for (let i = 0; i < 150; i++) {
        const a = rnd() * Math.PI * 2;
        const d = 40 + rnd() * 210;
        const x = Math.cos(a) * d;
        const z = Math.sin(a) * d;
        if (Math.abs(x) < 10 && z < 0 && z > -165) continue;
        if (Math.hypot(x - 92, z + 72) < 26) continue;
        if (Math.hypot(x + 56, z + 48) < 14 || Math.hypot(x - 58, z - 56) < 14) continue;
        const tree = (rnd() > 0.45 ? pine : oak).clone(true);
        const sc = 0.78 + rnd() * 0.65;
        tree.position.set(x, 0, z);
        tree.scale.setScalar(sc);
        tree.rotation.y = rnd() * Math.PI * 2;
        this.envPropsGroup.add(tree);
      }
    } catch (e) {
      console.warn("木GLBの読み込みをスキップ:", e);
    }
  }

  applyTimeOfDay(mode: TimeOfDay): void {
    this.timeOfDay = mode;
    const uniforms = this.sky.material.uniforms;

    if (mode === "night") {
      this.sky.visible = false;
      this.scene.background = new THREE.Color(0x0b1428);
      this.stars.visible = true;
      this.cloudGroup.visible = false;
      this.sunDir.set(0.4, 0.75, -0.5).normalize();
      this.sunLight.color.setHex(0x88b4ff);
      this.sunLight.intensity = 1.1;
      this.hemiLight.color.setHex(0x4b6ba8);
      this.hemiLight.groundColor.setHex(0x101826);
      this.hemiLight.intensity = 0.55;
      (this.scene.fog as THREE.FogExp2).color.setHex(0x0d1830);
      (this.scene.fog as THREE.FogExp2).density = 0.0022;
      this.renderer.toneMappingExposure = 1.12;
      this.scene.environmentIntensity = 0.35;
      // ネオンレール発光
      this.matRail.emissive.setHex(0x28c8ff);
      this.matRail.emissiveIntensity = 0.55;
    } else if (mode === "sunset") {
      this.sky.visible = true;
      this.scene.background = null;
      this.stars.visible = false;
      this.cloudGroup.visible = true;
      const phi = THREE.MathUtils.degToRad(90 - 5.5);
      const theta = THREE.MathUtils.degToRad(228);
      this.sunDir.setFromSphericalCoords(1, phi, theta);
      uniforms["sunPosition"].value.copy(this.sunDir);
      uniforms["turbidity"].value = 10.0;
      uniforms["rayleigh"].value = 3.8;
      uniforms["mieCoefficient"].value = 0.008;
      uniforms["mieDirectionalG"].value = 0.88;
      this.sunLight.color.setHex(0xff944d);
      this.sunLight.intensity = 2.75;
      this.hemiLight.color.setHex(0xffbe8f);
      this.hemiLight.groundColor.setHex(0x3a2e38);
      this.hemiLight.intensity = 0.65;
      (this.scene.fog as THREE.FogExp2).color.setHex(0xe39e74);
      (this.scene.fog as THREE.FogExp2).density = 0.0018;
      this.renderer.toneMappingExposure = 0.94;
      this.scene.environmentIntensity = 0.65;
      this.matRail.emissive.setHex(0x000000);
      this.matRail.emissiveIntensity = 0;
    } else {
      this.sky.visible = true;
      this.scene.background = null;
      this.stars.visible = false;
      this.cloudGroup.visible = true;
      const phi = THREE.MathUtils.degToRad(90 - 36);
      const theta = THREE.MathUtils.degToRad(138);
      this.sunDir.setFromSphericalCoords(1, phi, theta);
      uniforms["sunPosition"].value.copy(this.sunDir);
      uniforms["turbidity"].value = 1.6;
      uniforms["rayleigh"].value = 2.1;
      uniforms["mieCoefficient"].value = 0.003;
      uniforms["mieDirectionalG"].value = 0.76;
      this.sunLight.color.setHex(0xfff6e5);
      this.sunLight.intensity = 2.45;
      this.hemiLight.color.setHex(0x8ec8ff);
      this.hemiLight.groundColor.setHex(0x4b6a3b);
      this.hemiLight.intensity = 0.82;
      (this.scene.fog as THREE.FogExp2).color.setHex(0xb4d6f4);
      (this.scene.fog as THREE.FogExp2).density = 0.0013;
      this.renderer.toneMappingExposure = 1.02;
      this.scene.environmentIntensity = 0.65;
      this.matRail.emissive.setHex(0x000000);
      this.matRail.emissiveIntensity = 0;
    }
    this.updateSunPosition(new THREE.Vector3(0, 10, 0));
  }

  updateSunPosition(targetVec: THREE.Vector3): void {
    this.sunLight.target.position.copy(targetVec);
    this.sunLight.position.copy(targetVec).addScaledVector(this.sunDir, 155);
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (w !== this.lastW || h !== this.lastH) {
      this.lastW = w;
      this.lastH = h;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = Math.max(0.2, w / h);
      this.camera.updateProjectionMatrix();
    }
  }

  private clearGroup(grp: THREE.Group): void {
    while (grp.children.length) {
      const c = grp.children.pop() as THREE.Mesh;
      if (c.geometry) c.geometry.dispose();
    }
  }

  private heatColorSpeed(kmh: number): THREE.Color {
    const t = Math.max(0, Math.min(1, kmh / 95));
    const col = new THREE.Color();
    // 青(遅い) → シアン → 黄 → 赤(速い)
    col.setHSL((1 - t) * 0.64, 0.92, 0.52);
    return col;
  }

  private heatColorG(g: number): THREE.Color {
    if (g < 0.3) return new THREE.Color(0x2f88ff); // ふわっと（青）
    if (g <= 3.5) return new THREE.Color(0x28c76f); // あんぜん（緑）
    if (g <= 5.0) return new THREE.Color(0xff9f43); // ドキドキ（オレンジ）
    return new THREE.Color(0xee3838); // きけん（赤）
  }

  private frameColor(fr: Frame, index: number, telemetry?: FrameTelemetry[]): THREE.Color {
    if (telemetry && telemetry[index]) {
      if (this.heatmapMode === "speed") return this.heatColorSpeed(telemetry[index].speedKmh);
      if (this.heatmapMode === "gforce") return this.heatColorG(telemetry[index].gForce);
    }
    if (fr.auto) return this.TRACK_COLORS.railAuto;
    if (fr.lift) return this.TRACK_COLORS.railLift;
    if (fr.brake) return this.TRACK_COLORS.railBrake;
    if (fr.st) return this.TRACK_COLORS.railStation;
    return this.TRACK_COLORS.rail;
  }

  private buildTubeGeometry(
    frameList: Frame[],
    getCenter: (fr: Frame) => Vec3,
    radius: number,
    radialSegs: number,
    getColor: ((fr: Frame, idx: number) => THREE.Color) | null
  ): THREE.BufferGeometry | null {
    const nF = frameList.length;
    if (nF < 2) return null;
    const ringVerts = radialSegs;
    const positions = new Float32Array(nF * ringVerts * 3);
    const normals = new Float32Array(nF * ringVerts * 3);
    const colors = getColor ? new Float32Array(nF * ringVerts * 3) : null;
    const indices: number[] = [];

    const cosA: number[] = [];
    const sinA: number[] = [];
    for (let j = 0; j < ringVerts; j++) {
      const a = (j / ringVerts) * Math.PI * 2;
      cosA.push(Math.cos(a));
      sinA.push(Math.sin(a));
    }

    for (let i = 0; i < nF; i++) {
      const fr = frameList[i];
      const ctr = getCenter(fr);
      const col = getColor ? getColor(fr, i) : null;
      for (let j = 0; j < ringVerts; j++) {
        const nx = fr.r[0] * cosA[j] + fr.u[0] * sinA[j];
        const ny = fr.r[1] * cosA[j] + fr.u[1] * sinA[j];
        const nz = fr.r[2] * cosA[j] + fr.u[2] * sinA[j];
        const idx = (i * ringVerts + j) * 3;
        positions[idx] = ctr[0] + nx * radius;
        positions[idx + 1] = ctr[1] + ny * radius;
        positions[idx + 2] = ctr[2] + nz * radius;
        normals[idx] = nx;
        normals[idx + 1] = ny;
        normals[idx + 2] = nz;
        if (colors && col) {
          colors[idx] = col.r;
          colors[idx + 1] = col.g;
          colors[idx + 2] = col.b;
        }
      }
    }

    for (let i = 0; i < nF - 1; i++) {
      const a0 = i * ringVerts;
      const b0 = (i + 1) * ringVerts;
      for (let j = 0; j < ringVerts; j++) {
        const jn = (j + 1) % ringVerts;
        indices.push(a0 + j, b0 + j, b0 + jn);
        indices.push(a0 + j, b0 + jn, a0 + jn);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    if (colors) geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.setIndex(indices);
    return geo;
  }

  private setMatrixFromFrame(
    mat: THREE.Matrix4,
    fr: Frame,
    offR: number,
    offU: number,
    offF: number,
    sx: number,
    sy: number,
    sz: number
  ): void {
    this._vR.set(fr.r[0], fr.r[1], fr.r[2]);
    this._vU.set(fr.u[0], fr.u[1], fr.u[2]);
    this._vF.set(fr.f[0], fr.f[1], fr.f[2]);
    this._vP
      .set(fr.p[0], fr.p[1], fr.p[2])
      .addScaledVector(this._vR, offR)
      .addScaledVector(this._vU, offU)
      .addScaledVector(this._vF, offF);
    mat.makeBasis(this._vR, this._vU, this._vF);
    mat.scale(this._s.set(sx, sy, sz));
    mat.setPosition(this._vP);
  }

  buildTrackMeshes(
    frames: Frame[],
    startY: number,
    courseConnected: boolean,
    telemetry?: FrameTelemetry[]
  ): void {
    this.clearGroup(this.trackGroup);
    if (frames.length < 2) return;

    const GA = 0.55;
    for (const sd of [-1, 1]) {
      const g = this.buildTubeGeometry(
        frames,
        (fr) => V.add(fr.p, V.mul(fr.r, sd * GA)),
        0.082,
        8,
        (fr, i) => this.frameColor(fr, i, telemetry)
      );
      if (g) {
        const mesh = new THREE.Mesh(g, this.matRail);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.trackGroup.add(mesh);
      }
    }

    {
      const g = this.buildTubeGeometry(
        frames,
        (fr) => V.add(fr.p, V.mul(fr.u, -0.34)),
        0.145,
        10,
        null
      );
      if (g) {
        const mesh = new THREE.Mesh(g, this.matSpine);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.trackGroup.add(mesh);
      }
    }

    const tieFrames: Frame[] = [];
    const liftFrames: Frame[] = [];
    const brakeFrames: Frame[] = [];
    for (let i = 0; i < frames.length; i++) {
      if (i % 3 === 0) tieFrames.push(frames[i]);
      if (frames[i].lift && i % 2 === 0) liftFrames.push(frames[i]);
      if (frames[i].brake && i % 2 === 0) brakeFrames.push(frames[i]);
    }

    if (tieFrames.length) {
      const tieGeo = new THREE.BoxGeometry(1, 1, 1);
      const ties = new THREE.InstancedMesh(tieGeo, this.matTie, tieFrames.length * 3);
      ties.castShadow = true;
      ties.receiveShadow = true;
      let idx = 0;
      for (const fr of tieFrames) {
        this.setMatrixFromFrame(this._m4, fr, 0, -0.18, 0, GA * 2 + 0.16, 0.08, 0.14);
        ties.setMatrixAt(idx++, this._m4);
        this.setMatrixFromFrame(this._m4, fr, -GA, -0.1, 0, 0.08, 0.22, 0.12);
        ties.setMatrixAt(idx++, this._m4);
        this.setMatrixFromFrame(this._m4, fr, GA, -0.1, 0, 0.08, 0.22, 0.12);
        ties.setMatrixAt(idx++, this._m4);
      }
      ties.instanceMatrix.needsUpdate = true;
      this.trackGroup.add(ties);
    }

    if (liftFrames.length) {
      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const chainMesh = new THREE.InstancedMesh(boxGeo, this.matChain, liftFrames.length);
      const walkMesh = new THREE.InstancedMesh(boxGeo, this.matCatwalk, liftFrames.length * 3);
      walkMesh.castShadow = true;
      walkMesh.receiveShadow = true;
      let wi = 0;
      for (let i = 0; i < liftFrames.length; i++) {
        const fr = liftFrames[i];
        this.setMatrixFromFrame(this._m4, fr, 0, -0.08, 0, 0.2, 0.09, 1.05);
        chainMesh.setMatrixAt(i, this._m4);
        this.setMatrixFromFrame(this._m4, fr, 1.15, -0.14, 0, 0.78, 0.06, 1.02);
        walkMesh.setMatrixAt(wi++, this._m4);
        this.setMatrixFromFrame(this._m4, fr, 1.52, 0.82, 0, 0.05, 0.05, 1.06);
        walkMesh.setMatrixAt(wi++, this._m4);
        this.setMatrixFromFrame(this._m4, fr, 1.52, 0.34, 0, 0.045, 0.96, 0.045);
        walkMesh.setMatrixAt(wi++, this._m4);
      }
      chainMesh.instanceMatrix.needsUpdate = true;
      walkMesh.instanceMatrix.needsUpdate = true;
      this.trackGroup.add(chainMesh, walkMesh);
    }

    if (brakeFrames.length) {
      const finGeo = new THREE.BoxGeometry(1, 1, 1);
      const finMesh = new THREE.InstancedMesh(finGeo, this.matBrakeFin, brakeFrames.length * 2);
      let fi = 0;
      for (const fr of brakeFrames) {
        this.setMatrixFromFrame(this._m4, fr, -0.14, -0.05, 0, 0.04, 0.16, 0.92);
        finMesh.setMatrixAt(fi++, this._m4);
        this.setMatrixFromFrame(this._m4, fr, 0.14, -0.05, 0, 0.04, 0.16, 0.92);
        finMesh.setMatrixAt(fi++, this._m4);
      }
      finMesh.instanceMatrix.needsUpdate = true;
      this.trackGroup.add(finMesh);
    }

    const poles: Vec3[] = [];
    for (let i = 0; i < frames.length; i += 22) {
      const A = frames[i];
      if (A.st && i < 18) continue;
      if (A.u[1] <= 0.25) continue;
      const top = V.add(A.p, V.mul(A.u, -0.38));
      if (top[1] > 0.9) poles.push(top);
    }
    if (poles.length) {
      const cylGeo = new THREE.CylinderGeometry(0.2, 0.24, 1, 12);
      const footGeo = new THREE.CylinderGeometry(0.55, 0.72, 0.55, 12);
      const poleInst = new THREE.InstancedMesh(cylGeo, this.matPole, poles.length);
      const footInst = new THREE.InstancedMesh(footGeo, this.matFooting, poles.length);
      poleInst.castShadow = true;
      poleInst.receiveShadow = true;
      footInst.castShadow = true;
      footInst.receiveShadow = true;
      poles.forEach((top, i) => {
        const h = top[1];
        this._m4.compose(
          new THREE.Vector3(top[0], h / 2, top[2]),
          this._q.identity(),
          this._s.set(1, h, 1)
        );
        poleInst.setMatrixAt(i, this._m4);
        this._m4.compose(
          new THREE.Vector3(top[0], 0.27, top[2]),
          this._q.identity(),
          this._s.set(1, 1, 1)
        );
        footInst.setMatrixAt(i, this._m4);
      });
      poleInst.instanceMatrix.needsUpdate = true;
      footInst.instanceMatrix.needsUpdate = true;
      this.trackGroup.add(poleInst, footInst);
    }

    this.stationAnchor.position.set(0, startY, 0);
    if (this.stationStilts) {
      this.trackGroup.remove(this.stationStilts);
      this.stationStilts = null;
    }
    if (startY > 0.5) {
      const stiltGeo = new THREE.CylinderGeometry(0.22, 0.26, startY, 10);
      const stiltInst = new THREE.InstancedMesh(stiltGeo, this.matPole, 6);
      stiltInst.castShadow = true;
      stiltInst.receiveShadow = true;
      let si = 0;
      for (const sx of [-2.4, 2.4]) {
        for (const sz of [0.6, 4.5, 8.4]) {
          this._m4.compose(
            new THREE.Vector3(sx, startY / 2 - 0.15, sz),
            this._q.identity(),
            this._s.set(1, 1, 1)
          );
          stiltInst.setMatrixAt(si++, this._m4);
        }
      }
      stiltInst.instanceMatrix.needsUpdate = true;
      this.stationStilts = stiltInst;
      this.trackGroup.add(stiltInst);
    }

    if (frames.length > 2 && !courseConnected) {
      const E = frames[frames.length - 1];
      const gGeo = new THREE.BoxGeometry(1, 1, 1);
      const goalMesh = new THREE.InstancedMesh(gGeo, this.matGoalArch, 3);
      goalMesh.castShadow = true;
      this.setMatrixFromFrame(this._m4, E, -1.35, 1.05, 0, 0.18, 2.1, 0.18);
      goalMesh.setMatrixAt(0, this._m4);
      this.setMatrixFromFrame(this._m4, E, 1.35, 1.05, 0, 0.18, 2.1, 0.18);
      goalMesh.setMatrixAt(1, this._m4);
      this.setMatrixFromFrame(this._m4, E, 0, 2.15, 0, 2.95, 0.36, 0.22);
      goalMesh.setMatrixAt(2, this._m4);
      goalMesh.instanceMatrix.needsUpdate = true;
      this.trackGroup.add(goalMesh);
    }
  }

  buildGuideMeshes(
    courseConnected: boolean,
    hasPieces: boolean,
    userEndFrame: Frame | null,
    startY: number
  ): void {
    this.clearGroup(this.guideGroup);
    if (courseConnected || !hasPieces || !userEndFrame) return;
    const a = userEndFrame.p;
    const b: Vec3 = [0, startY, 0];
    const d = V.sub(b, a);
    const len = V.len(d);
    if (len < 0.5) return;
    const f = V.norm(d);
    const segCount = Math.floor((len - 1.0) / 3.2) + 1;
    if (segCount <= 0) return;
    const geo = new THREE.CylinderGeometry(0.07, 0.07, 1.65, 8);
    const inst = new THREE.InstancedMesh(geo, this.matGuide, segCount);
    const dir = new THREE.Vector3(f[0], f[1], f[2]);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    let idx = 0;
    for (let s = 1; s < len - 0.3 && idx < segCount; s += 3.2) {
      const mid = V.add(a, V.mul(f, s + 0.82));
      this._m4.compose(
        new THREE.Vector3(mid[0], mid[1], mid[2]),
        quat,
        this._s.set(1, 1, 1)
      );
      inst.setMatrixAt(idx++, this._m4);
    }
    inst.count = idx;
    inst.instanceMatrix.needsUpdate = true;
    this.guideGroup.add(inst);
  }

  // 予想フラッグの配置
  setPredictionFlag(fr: SampledFrame | null): void {
    this.clearGroup(this.flagGroup);
    if (!fr) return;
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.3 });
    const flagMat = new THREE.MeshStandardMaterial({
      color: 0xffb300,
      emissive: 0x884400,
      emissiveIntensity: 0.45,
      side: THREE.DoubleSide,
    });
    const base = V.add(fr.p, V.mul(fr.r, 1.15));
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.4, 8), poleMat);
    pole.position.set(base[0], base[1] + 1.7, base[2]);
    const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.9), flagMat);
    cloth.position.set(base[0] + 0.78, base[1] + 2.85, base[2]);
    this.flagGroup.add(pole, cloth);
  }

  pickTrackFrameIndex(clientX: number, clientY: number, frames: Frame[]): number | null {
    if (!frames.length) return null;
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.trackGroup.children, false);
    if (!hits.length) return null;
    const hitPt = hits[0].point;
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < frames.length; i++) {
      const p = frames[i].p;
      const d =
        (p[0] - hitPt.x) * (p[0] - hitPt.x) +
        (p[1] - hitPt.y) * (p[1] - hitPt.y) +
        (p[2] - hitPt.z) * (p[2] - hitPt.z);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  placeCar(
    index: number,
    fr: SampledFrame,
    dt: number,
    isRunning: boolean,
    gForce: number,
    visible: boolean
  ): void {
    const slot = this.trainCars[index];
    if (!slot) return;
    slot.root.visible = visible;
    this._vR.set(fr.r[0], fr.r[1], fr.r[2]);
    this._vU.set(fr.u[0], fr.u[1], fr.u[2]);
    this._vF.set(fr.f[0], fr.f[1], fr.f[2]);
    this._vP.set(fr.p[0], fr.p[1], fr.p[2]).addScaledVector(this._vU, 0.14);
    this._m4.makeBasis(this._vR, this._vU, this._vF);
    slot.root.position.copy(this._vP);
    slot.root.quaternion.setFromRotationMatrix(this._m4);

    const targetRaise = isRunning && gForce < AIR_G ? 1 : 0;
    slot.raise += (targetRaise - slot.raise) * Math.min(1, dt * 10);
    for (const ap of slot.armPivots) {
      ap.obj.rotation.x = ap.baseRotX - slot.raise * 2.15;
      ap.obj.rotation.z = ap.baseRotZ + ap.side * slot.raise * 0.35;
    }
  }

  placeGhost(fr: SampledFrame | null): void {
    if (!fr) {
      this.ghostGroup.visible = false;
      return;
    }
    this.ghostGroup.visible = true;
    this._vR.set(fr.r[0], fr.r[1], fr.r[2]);
    this._vU.set(fr.u[0], fr.u[1], fr.u[2]);
    this._vF.set(fr.f[0], fr.f[1], fr.f[2]);
    this._vP.set(fr.p[0], fr.p[1], fr.p[2]).addScaledVector(this._vU, 0.22);
    this._m4.makeBasis(this._vR, this._vU, this._vF);
    this.ghostCar.position.copy(this._vP);
    this.ghostCar.quaternion.setFromRotationMatrix(this._m4);
  }

  tickAmbient(dt: number): void {
    if (this.ferrisRotor) this.ferrisRotor.rotation.z += dt * 0.14;
    this.cloudGroup.rotation.y += dt * 0.004;
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
