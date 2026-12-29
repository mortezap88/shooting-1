import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import {
  GRP_CASING,
  GRP_FLOOR,
  MAX_BLOOD_DECALS,
  MAX_BLOOD_POOLS,
  MAX_BULLET_HOLES,
  MAX_CASINGS,
  MAX_DROPLETS,
  MAX_DUST,
  MAX_TRACERS,
  MAX_WOUND_DECALS,
} from './config';
import type { PhysicsWorld } from './physics';

interface DropletState {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  size: number;
}

interface DustState {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
  grow: number;
}

interface TracerState {
  active: boolean;
  age: number;
  maxAge: number;
}

interface CasingEntry {
  active: boolean;
  body: CANNON.Body;
  age: number;
  settled: boolean;
  lengthScale: number;
  radiusScale: number;
  hotVaporLeft: number;
  vaporTimer: number;
}

const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _look = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _zeroMat = new THREE.Matrix4().compose(
  new THREE.Vector3(0, -100, 0),
  new THREE.Quaternion(),
  new THREE.Vector3(0, 0, 0),
);

function makeOrganicSplatterTex(isPool: boolean): THREE.CanvasTexture {
  const size = isPool ? 256 : 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  if (isPool) {
    // Single irregular asymmetric noise-distorted puddle silhouette (ZERO clover/flower circles!)
    const pts = 72;
    const baseR = size * 0.34;
    const path = new Path2D();
    for (let i = 0; i <= pts; i++) {
      const ang = (i / pts) * Math.PI * 2;
      // Layered incommensurate harmonic noise warps perimeter organically
      const warp =
        1.0
        + 0.16 * Math.sin(ang * 2.0 + 0.7)
        + 0.11 * Math.cos(ang * 3.0 - 1.1)
        + 0.08 * Math.sin(ang * 5.0 + 2.3)
        + 0.05 * Math.cos(ang * 7.0 + 0.4)
        + 0.03 * Math.sin(ang * 11.0 - 0.9);
      const r = baseR * warp;
      const x = c + Math.cos(ang) * r;
      const y = c + Math.sin(ang) * r * 0.92;
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    }
    path.closePath();

    // Soft outer wet dark-crimson fringe
    ctx.save();
    ctx.filter = 'blur(4px)';
    ctx.fillStyle = 'rgba(112, 10, 14, 0.52)';
    ctx.fill(path);
    ctx.restore();

    // Main deep arterial wet pool body
    const grad = ctx.createRadialGradient(c - size * 0.04, c - size * 0.03, size * 0.04, c, c, size * 0.42);
    grad.addColorStop(0, 'rgba(42, 2, 4, 0.97)');
    grad.addColorStop(0.55, 'rgba(72, 5, 8, 0.94)');
    grad.addColorStop(0.88, 'rgba(104, 10, 14, 0.80)');
    grad.addColorStop(1, 'rgba(104, 10, 14, 0)');
    ctx.fillStyle = grad;
    ctx.fill(path);

    // Subtle glossy wet specular glint near center-top
    const glint = ctx.createRadialGradient(c - size * 0.07, c - size * 0.09, 2, c - size * 0.07, c - size * 0.09, size * 0.14);
    glint.addColorStop(0, 'rgba(225, 190, 190, 0.22)');
    glint.addColorStop(0.5, 'rgba(185, 120, 120, 0.08)');
    glint.addColorStop(1, 'rgba(185, 120, 120, 0)');
    ctx.save();
    ctx.clip(path);
    ctx.fillStyle = glint;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();
  } else {
    // Compact irregular droplet splatter
    const pts = 32;
    const baseR = size * 0.28;
    ctx.beginPath();
    for (let i = 0; i <= pts; i++) {
      const ang = (i / pts) * Math.PI * 2;
      const warp = 1.0 + 0.22 * Math.sin(ang * 3 + 0.5) + 0.14 * Math.cos(ang * 5 - 1.2) + 0.08 * Math.sin(ang * 9 + 0.8);
      const x = c + Math.cos(ang) * baseR * warp;
      const y = c + Math.sin(ang) * baseR * warp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    const grad = ctx.createRadialGradient(c, c, 2, c, c, size * 0.36);
    grad.addColorStop(0, 'rgba(58, 3, 6, 0.94)');
    grad.addColorStop(0.65, 'rgba(104, 8, 12, 0.84)');
    grad.addColorStop(1, 'rgba(118, 12, 16, 0)');
    ctx.fillStyle = grad;
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeSoftPuffTex(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.55, 'rgba(235,235,235,0.35)');
  g.addColorStop(1, 'rgba(220,220,220,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Deterministic pre-allocated object pools & ring buffers.
 * ALL InstancedMesh pools explicitly set `frustumCulled = false` and `instanceMatrix.needsUpdate = true`.
 * Zero per-shot allocations & zero setTimeout-faked sounds.
 */
export class SimPools {
  private readonly scene: THREE.Scene;
  private readonly physics: PhysicsWorld;

  private readonly bulletHoleGeo: THREE.CircleGeometry;
  private readonly bulletHoleMat: THREE.MeshBasicMaterial;
  private readonly bulletHoles: THREE.Mesh[] = [];
  private bulletHoleCursor = 0;

  private readonly bloodSplatterTex: THREE.CanvasTexture;
  private readonly bloodDecalGeo: THREE.PlaneGeometry;
  private readonly bloodDecalMat: THREE.MeshBasicMaterial;
  private readonly bloodDecals: THREE.Mesh[] = [];
  private bloodDecalCursor = 0;

  private readonly bloodPoolTex: THREE.CanvasTexture;
  private readonly bloodPoolGeo: THREE.PlaneGeometry;
  private readonly bloodPoolMat: THREE.MeshBasicMaterial;
  private readonly bloodPools: THREE.Mesh[] = [];
  private readonly poolScales: number[] = [];
  private bloodPoolCursor = 0;

  private readonly woundGeo: THREE.PlaneGeometry;
  private readonly woundMat: THREE.MeshBasicMaterial;
  private readonly wounds: THREE.Mesh[] = [];
  private woundCursor = 0;

  // Slightly oversized ~1.8x 9mm brass casings for clear visual readability
  private readonly casingGeo: THREE.LatheGeometry;
  private readonly casingMat: THREE.MeshStandardMaterial;
  private readonly casingMesh: THREE.InstancedMesh;
  private readonly casings: CasingEntry[] = [];
  private casingCursor = 0;

  private readonly dropletGeo: THREE.SphereGeometry;
  private readonly dropletMat: THREE.MeshBasicMaterial;
  private readonly dropletMesh: THREE.InstancedMesh;
  private readonly droplets: DropletState[] = [];
  private dropletCursor = 0;

  private readonly dustGeo: THREE.SphereGeometry;
  private readonly dustMat: THREE.MeshBasicMaterial;
  private readonly dustMesh: THREE.InstancedMesh;
  private readonly dust: DustState[] = [];
  private dustCursor = 0;
  private readonly dustColor = new THREE.Color();
  private readonly puffTex: THREE.CanvasTexture;

  private readonly tracerGeo: THREE.BoxGeometry;
  private readonly tracerMat: THREE.MeshBasicMaterial;
  private readonly tracers: THREE.Mesh[] = [];
  private readonly tracerStates: TracerState[] = [];
  private tracerCursor = 0;

  constructor(scene: THREE.Scene, physics: PhysicsWorld) {
    this.scene = scene;
    this.physics = physics;

    this.bloodSplatterTex = makeOrganicSplatterTex(false);
    this.bloodPoolTex = makeOrganicSplatterTex(true);
    this.puffTex = makeSoftPuffTex();

    // 1. Floor bullet holes (120)
    this.bulletHoleGeo = new THREE.CircleGeometry(0.032, 10);
    this.bulletHoleMat = new THREE.MeshBasicMaterial({
      color: 0x2f333a,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    for (let i = 0; i < MAX_BULLET_HOLES; i++) {
      const m = new THREE.Mesh(this.bulletHoleGeo, this.bulletHoleMat);
      m.visible = false;
      scene.add(m);
      this.bulletHoles.push(m);
    }

    // 2. Floor blood decals stamped ONLY from gravity-simulated droplet hits (150)
    this.bloodDecalGeo = new THREE.PlaneGeometry(0.18, 0.18);
    this.bloodDecalMat = new THREE.MeshBasicMaterial({
      map: this.bloodSplatterTex,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    for (let i = 0; i < MAX_BLOOD_DECALS; i++) {
      const m = new THREE.Mesh(this.bloodDecalGeo, this.bloodDecalMat);
      m.rotation.x = -Math.PI * 0.5;
      m.visible = false;
      scene.add(m);
      this.bloodDecals.push(m);
    }

    // 3. Gradual floor blood pools anchored under lowest resting wound (10)
    this.bloodPoolGeo = new THREE.PlaneGeometry(1.0, 1.0);
    this.bloodPoolMat = new THREE.MeshBasicMaterial({
      map: this.bloodPoolTex,
      transparent: true,
      opacity: 0.90,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    for (let i = 0; i < MAX_BLOOD_POOLS; i++) {
      const m = new THREE.Mesh(this.bloodPoolGeo, this.bloodPoolMat);
      m.rotation.x = -Math.PI * 0.5;
      m.visible = false;
      scene.add(m);
      this.bloodPools.push(m);
      this.poolScales.push(0);
    }

    // 4. Bone-parented wound decals (120)
    this.woundGeo = new THREE.PlaneGeometry(0.088, 0.088);
    this.woundMat = new THREE.MeshBasicMaterial({
      map: this.bloodSplatterTex,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    for (let i = 0; i < MAX_WOUND_DECALS; i++) {
      const m = new THREE.Mesh(this.woundGeo, this.woundMat);
      m.visible = false;
      this.wounds.push(m);
    }

    // 5. Realistic metallic brass casings (9x19mm base: radius 0.0058m, length 0.023m; beveled + rim groove + hollow mouth)
    this.casingGeo = new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.0, -0.0115),
        new THREE.Vector2(0.0056, -0.0115),
        new THREE.Vector2(0.0058, -0.0108), // beveled case head
        new THREE.Vector2(0.0058, -0.0092), // extractor rim
        new THREE.Vector2(0.0046, -0.0086), // extractor groove
        new THREE.Vector2(0.0046, -0.0074),
        new THREE.Vector2(0.0058, -0.0066), // main case wall
        new THREE.Vector2(0.0056, 0.0110),
        new THREE.Vector2(0.0052, 0.0115), // hollow mouth lip
        new THREE.Vector2(0.0044, 0.0115),
        new THREE.Vector2(0.0044, 0.0065), // inner mouth cavity
      ],
      12,
    );
    this.casingGeo.rotateZ(Math.PI * 0.5); // cylinder axis aligns along local X
    this.casingMat = new THREE.MeshStandardMaterial({
      color: 0xb89242, // brushed semi-gloss brass/bronze (kills neon yellow cans!)
      metalness: 0.88,
      roughness: 0.28,
    });
    this.casingMesh = new THREE.InstancedMesh(this.casingGeo, this.casingMat, MAX_CASINGS);
    this.casingMesh.frustumCulled = false;
    this.casingMesh.castShadow = true;
    this.casingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.casingMesh);

    for (let i = 0; i < MAX_CASINGS; i++) {
      const body = new CANNON.Body({
        mass: 0.008,
        material: physics.casingMaterial,
        shape: new CANNON.Box(new CANNON.Vec3(0.0115, 0.0058, 0.0058)),
        collisionFilterGroup: GRP_CASING,
        collisionFilterMask: GRP_FLOOR,
        linearDamping: 0.12,
        angularDamping: 0.30,
      });
      body.position.set(0, -100, 0);
      this.casingMesh.setMatrixAt(i, _zeroMat);
      this.casings.push({
        active: false,
        body,
        age: 0,
        settled: false,
        lengthScale: 1.2,
        radiusScale: 1.2,
        hotVaporLeft: 0,
        vaporTimer: 0,
      });
    }
    this.casingMesh.instanceMatrix.needsUpdate = true;

    // 6. Gravity-simulated crimson blood droplets (160)
    this.dropletGeo = new THREE.SphereGeometry(0.012, 6, 5);
    this.dropletMat = new THREE.MeshBasicMaterial({ color: 0x8f0d14 });
    this.dropletMesh = new THREE.InstancedMesh(this.dropletGeo, this.dropletMat, MAX_DROPLETS);
    this.dropletMesh.frustumCulled = false;
    this.dropletMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.dropletMesh);
    for (let i = 0; i < MAX_DROPLETS; i++) {
      this.dropletMesh.setMatrixAt(i, _zeroMat);
      this.droplets.push({
        active: false,
        age: 0,
        maxAge: 0.8,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        size: 1,
      });
    }
    this.dropletMesh.instanceMatrix.needsUpdate = true;

    // 7. Floor dust / blood mist puffs (48)
    this.dustGeo = new THREE.SphereGeometry(0.08, 6, 5);
    this.dustMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.puffTex,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    });
    this.dustMesh = new THREE.InstancedMesh(this.dustGeo, this.dustMat, MAX_DUST);
    this.dustMesh.frustumCulled = false;
    this.dustMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.dustMesh);
    for (let i = 0; i < MAX_DUST; i++) {
      this.dustMesh.setMatrixAt(i, _zeroMat);
      this.dustMesh.setColorAt(i, new THREE.Color(0xc8cbd1));
      this.dust.push({
        active: false,
        age: 0,
        maxAge: 0.45,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        scale: 0.5,
        grow: 2.0,
      });
    }
    this.dustMesh.instanceMatrix.needsUpdate = true;
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;

    // 8. Short-lived ballistic tracers (12)
    this.tracerGeo = new THREE.BoxGeometry(0.0038, 0.0038, 1);
    this.tracerMat = new THREE.MeshBasicMaterial({
      color: 0xffd78c,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    for (let i = 0; i < MAX_TRACERS; i++) {
      const m = new THREE.Mesh(this.tracerGeo, this.tracerMat);
      m.visible = false;
      scene.add(m);
      this.tracers.push(m);
      this.tracerStates.push({ active: false, age: 0, maxAge: 0.048 });
    }
  }

  public spawnBulletHole(point: THREE.Vector3, normal: THREE.Vector3): void {
    const m = this.bulletHoles[this.bulletHoleCursor];
    this.bulletHoleCursor = (this.bulletHoleCursor + 1) % MAX_BULLET_HOLES;
    m.position.copy(point).addScaledVector(normal, 0.004);
    _quat.setFromUnitVectors(_zAxis, normal);
    m.quaternion.copy(_quat);
    m.rotateZ(Math.random() * Math.PI * 2);
    const s = 0.8 + Math.random() * 0.55;
    m.scale.set(s, s, 1);
    m.visible = true;
  }

  public spawnWoundDecal(
    bone: THREE.Group,
    worldPoint: THREE.Vector3,
    worldNormal: THREE.Vector3,
    isHead: boolean,
  ): THREE.Vector3 {
    const m = this.wounds[this.woundCursor];
    this.woundCursor = (this.woundCursor + 1) % MAX_WOUND_DECALS;
    m.parent?.remove(m);

    bone.updateWorldMatrix(true, false);
    const localPos = bone.worldToLocal(worldPoint.clone());
    const invNormalMat = new THREE.Matrix3().getNormalMatrix(bone.matrixWorld).invert();
    const localNorm = worldNormal.clone().applyMatrix3(invNormalMat).normalize();
    if (localNorm.lengthSq() < 0.01) localNorm.set(0, 0, 1);

    m.position.copy(localPos).addScaledVector(localNorm, 0.006);
    _quat.setFromUnitVectors(_zAxis, localNorm);
    m.quaternion.copy(_quat);
    m.rotateZ(Math.random() * Math.PI * 2);
    const s = isHead ? 0.68 : 0.9 + Math.random() * 0.4;
    m.scale.set(s, s, 1);
    m.visible = true;
    bone.add(m);
    return localPos;
  }

  public spawnFloorBloodDecal(x: number, z: number, scaleMult = 1.0): void {
    const m = this.bloodDecals[this.bloodDecalCursor];
    this.bloodDecalCursor = (this.bloodDecalCursor + 1) % MAX_BLOOD_DECALS;
    m.position.set(x, 0.005, z);
    m.rotation.set(-Math.PI * 0.5, 0, Math.random() * Math.PI * 2);
    const s = (0.35 + Math.random() * 0.72) * scaleMult;
    m.scale.set(s, s * (0.7 + Math.random() * 0.5), 1);
    m.visible = true;
  }

  public allocateBloodPool(x: number, z: number): number {
    const id = this.bloodPoolCursor;
    this.bloodPoolCursor = (this.bloodPoolCursor + 1) % MAX_BLOOD_POOLS;
    const m = this.bloodPools[id];
    m.position.set(x, 0.004, z);
    m.rotation.set(-Math.PI * 0.5, 0, Math.random() * Math.PI * 2);
    this.poolScales[id] = 0.08;
    m.scale.set(0.08, 0.07, 1);
    m.visible = true;
    return id;
  }

  public growBloodPool(poolId: number, dt: number, maxRadius = 0.95): void {
    if (poolId < 0 || poolId >= MAX_BLOOD_POOLS) return;
    const cur = this.poolScales[poolId];
    if (cur >= maxRadius) return;
    const next = Math.min(maxRadius, cur + dt * 0.14);
    this.poolScales[poolId] = next;
    this.bloodPools[poolId].scale.set(next, next * 0.88, 1);
  }

  public spawnCasing(
    worldPos: THREE.Vector3,
    rightDir: THREE.Vector3,
    upDir: THREE.Vector3,
    fwdDir: THREE.Vector3,
    playerVel: THREE.Vector3,
    ejectForceScale = 1.0,
    lengthScale = 1.2,
    radiusScale = 1.2,
    isAutoBurst = false,
  ): void {
    const idx = this.casingCursor;
    this.casingCursor = (this.casingCursor + 1) % MAX_CASINGS;
    const entry = this.casings[idx];

    if (!entry.active) {
      this.physics.world.addBody(entry.body);
      this.physics.registerBodyAudio(entry.body, 'casing_floor');
      entry.active = true;
    }
    this.physics.resetCasingBounces(entry.body);
    entry.age = 0;
    entry.settled = false;
    entry.lengthScale = lengthScale;
    entry.radiusScale = radiusScale;
    entry.hotVaporLeft = isAutoBurst ? 0.24 : 0;
    entry.vaporTimer = 0.04;

    const b = entry.body;
    b.wakeUp();
    b.position.set(worldPos.x, worldPos.y, worldPos.z);
    // Orient right-side-up with subtle random roll variation
    b.quaternion.setFromEuler(
      (Math.random() - 0.5) * 0.45,
      Math.atan2(fwdDir.x, fwdDir.z) + (Math.random() - 0.5) * 0.5,
      (Math.random() - 0.5) * 0.45,
    );

    const force = Math.max(0.25, ejectForceScale);
    const ejectRight = (1.7 + Math.random() * 1.2) * force; // +X right 1.7–2.9 m/s
    const ejectUp = (1.5 + Math.random() * 1.1) * force; // +Y up 1.5–2.6 m/s
    const ejectBack = -(0.3 + Math.random() * 0.8) * force; // +Z back 0.3–1.1 m/s (fwdDir is -Z)
    b.velocity.set(
      playerVel.x + rightDir.x * ejectRight + upDir.x * ejectUp + fwdDir.x * ejectBack,
      playerVel.y + rightDir.y * ejectRight + upDir.y * ejectUp + fwdDir.y * ejectBack,
      playerVel.z + rightDir.z * ejectRight + upDir.z * ejectUp + fwdDir.z * ejectBack,
    );
    const spinSign = Math.random() < 0.5 ? -1 : 1;
    b.angularVelocity.set(
      (18 + Math.random() * 24) * spinSign,
      (14 + Math.random() * 22) * (Math.random() < 0.5 ? -1 : 1),
      -(18 + Math.random() * 24),
    );
  }

  public getRestingCasingCount(): number {
    let n = 0;
    for (let i = 0; i < MAX_CASINGS; i++) {
      if (this.casings[i].active && this.casings[i].settled) n += 1;
    }
    return n;
  }

  public spawnBloodSpray(
    worldPoint: THREE.Vector3,
    rayDir: THREE.Vector3,
    normal: THREE.Vector3,
    isHeadshot: boolean,
  ): void {
    const count = isHeadshot ? 26 : 16;
    for (let i = 0; i < count; i++) {
      const d = this.droplets[this.dropletCursor];
      this.dropletCursor = (this.dropletCursor + 1) % MAX_DROPLETS;
      d.active = true;
      d.age = 0;
      d.maxAge = 0.75 + Math.random() * 0.65;
      d.pos.copy(worldPoint);
      d.size = (isHeadshot ? 0.95 : 0.75) + Math.random() * 0.85;

      const isExit = i < count * 0.62;
      const dir = isExit ? rayDir : normal;
      const spd = (isExit ? 2.2 : 1.1) + Math.random() * (isHeadshot ? 3.8 : 2.6);
      d.vel.set(
        dir.x * spd + (Math.random() - 0.5) * 2.2,
        dir.y * spd + 0.5 + Math.random() * (isHeadshot ? 2.1 : 1.5),
        dir.z * spd + (Math.random() - 0.5) * 2.2,
      );
    }

    for (let i = 0; i < (isHeadshot ? 3 : 2); i++) {
      const p = this.dust[this.dustCursor];
      this.dustMesh.setColorAt(this.dustCursor, this.dustColor.setHex(0x880b10));
      this.dustCursor = (this.dustCursor + 1) % MAX_DUST;
      p.active = true;
      p.age = 0;
      p.maxAge = 0.36 + Math.random() * 0.16;
      p.pos.copy(worldPoint).addScaledVector(rayDir, i * 0.08);
      p.vel.set(
        rayDir.x * 1.1 + (Math.random() - 0.5) * 0.6,
        0.25 + Math.random() * 0.5,
        rayDir.z * 1.1 + (Math.random() - 0.5) * 0.6,
      );
      p.scale = isHeadshot ? 1.15 : 0.78;
      p.grow = 2.6;
    }
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
  }

  public spawnFloorDust(worldPoint: THREE.Vector3, reflectDir: THREE.Vector3): void {
    for (let i = 0; i < 6; i++) {
      const p = this.dust[this.dustCursor];
      this.dustMesh.setColorAt(this.dustCursor, this.dustColor.setHex(0xb8bcc4));
      this.dustCursor = (this.dustCursor + 1) % MAX_DUST;
      p.active = true;
      p.age = 0;
      p.maxAge = 0.28 + Math.random() * 0.18;
      p.pos.copy(worldPoint).add(new THREE.Vector3(0, 0.03, 0));
      p.vel.set(
        reflectDir.x * (0.9 + Math.random() * 1.2) + (Math.random() - 0.5) * 1.2,
        0.85 + Math.random() * 1.4,
        reflectDir.z * (0.9 + Math.random() * 1.2) + (Math.random() - 0.5) * 1.2,
      );
      p.scale = 0.55 + Math.random() * 0.4;
      p.grow = 2.1;
    }
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
  }

  /** Subtle rising propellant smoke wisp from muzzle / ejection port */
  public spawnSmokeWisp(worldPoint: THREE.Vector3, fwdDir: THREE.Vector3): void {
    const p = this.dust[this.dustCursor];
    this.dustMesh.setColorAt(this.dustCursor, this.dustColor.setHex(0xd4d7dc));
    this.dustCursor = (this.dustCursor + 1) % MAX_DUST;
    p.active = true;
    p.age = 0;
    p.maxAge = 0.42 + Math.random() * 0.22;
    p.pos.copy(worldPoint);
    p.vel.set(
      fwdDir.x * 0.45 + (Math.random() - 0.5) * 0.14,
      0.32 + Math.random() * 0.18,
      fwdDir.z * 0.45 + (Math.random() - 0.5) * 0.14,
    );
    p.scale = 0.38 + Math.random() * 0.16;
    p.grow = 1.4;
    if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true;
  }

  public spawnTracer(start: THREE.Vector3, end: THREE.Vector3): void {
    const dist = start.distanceTo(end);
    if (dist < 0.18) return;
    const idx = this.tracerCursor;
    this.tracerCursor = (this.tracerCursor + 1) % MAX_TRACERS;
    const m = this.tracers[idx];
    const s = this.tracerStates[idx];
    s.active = true;
    s.age = 0;
    s.maxAge = 0.048;
    _pos.copy(start).add(end).multiplyScalar(0.5);
    m.position.copy(_pos);
    m.lookAt(end);
    m.scale.set(1, 1, Math.min(dist, 48));
    m.visible = true;
  }

  public update(
    dt: number,
    gravity: number,
    onHotCasingVapor?: (pos: THREE.Vector3) => void,
  ): void {
    // 1. Casings synced straight from cannon-es rigid bodies (frustumCulled = false!)
    let casingDirty = false;
    for (let i = 0; i < MAX_CASINGS; i++) {
      const c = this.casings[i];
      if (!c.active) continue;
      casingDirty = true;
      c.age += dt;
      const b = c.body;
      _quat.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      // Casing cylinder length lies along local X; compute vertical extent from orientation
      const sinTilt = Math.min(1, Math.abs(2 * (_quat.x * _quat.y + _quat.w * _quat.z)));
      const cosTilt = Math.sqrt(Math.max(0, 1 - sinTilt * sinTilt));
      const minFloorY = 0.0115 * c.lengthScale * sinTilt + 0.0058 * c.radiusScale * cosTilt;
      if (b.position.y < minFloorY) {
        b.position.y = minFloorY;
        if (b.velocity.y < 0) b.velocity.y *= -0.34;
      }
      // Gently tip casings that try to balance upright on their flat case head / mouth
      if (!c.settled && c.age > 0.20 && b.position.y <= minFloorY + 0.022 && sinTilt > 0.42) {
        b.angularVelocity.z += (b.angularVelocity.z >= 0 ? 1 : -1) * 5.2 * dt;
      }
      // Manual sleep once settled flat on floor (speed < 0.08 m/s)
      if (!c.settled && c.age > 0.25 && b.position.y <= minFloorY + 0.018 && sinTilt <= 0.35) {
        const spd = b.velocity.length();
        const angSpd = b.angularVelocity.length();
        if (spd < 0.08 && angSpd < 0.45) {
          b.velocity.set(0, 0, 0);
          b.angularVelocity.set(0, 0, 0);
          c.settled = true;
        }
      }
      // Optional hot-brass vapor wisp on freshly ejected AUTO casings
      if (c.hotVaporLeft > 0 && onHotCasingVapor) {
        c.hotVaporLeft -= dt;
        c.vaporTimer -= dt;
        if (c.vaporTimer <= 0) {
          c.vaporTimer = 0.075;
          _pos.set(b.position.x, b.position.y, b.position.z);
          onHotCasingVapor(_pos);
        }
      }
      _pos.set(b.position.x, b.position.y, b.position.z);
      _quat.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      _scale.set(c.lengthScale, c.radiusScale, c.radiusScale);
      _mat4.compose(_pos, _quat, _scale);
      this.casingMesh.setMatrixAt(i, _mat4);
    }
    if (casingDirty) this.casingMesh.instanceMatrix.needsUpdate = true;

    // 2. Gravity-driven blood droplets stamping floor decals ONLY on real floor collision
    let dropDirty = false;
    for (let i = 0; i < MAX_DROPLETS; i++) {
      const d = this.droplets[i];
      if (!d.active) continue;
      dropDirty = true;
      d.age += dt;
      if (d.age >= d.maxAge) {
        d.active = false;
        this.dropletMesh.setMatrixAt(i, _zeroMat);
        continue;
      }
      d.vel.y += gravity * dt;
      d.vel.multiplyScalar(Math.exp(-0.9 * dt));
      d.pos.addScaledVector(d.vel, dt);

      if (d.pos.y <= 0.008) {
        this.spawnFloorBloodDecal(d.pos.x, d.pos.z, 0.45 + d.size * 0.45);
        d.active = false;
        this.dropletMesh.setMatrixAt(i, _zeroMat);
        continue;
      }
      const stretch = Math.min(3.5, 1.0 + d.vel.length() * 0.34);
      _look.copy(d.pos).add(d.vel);
      _mat4.lookAt(d.pos, _look, _up);
      _quat.setFromRotationMatrix(_mat4);
      _scale.set(d.size * 0.72, d.size * 0.72, d.size * stretch);
      _mat4.compose(d.pos, _quat, _scale);
      this.dropletMesh.setMatrixAt(i, _mat4);
    }
    if (dropDirty) this.dropletMesh.instanceMatrix.needsUpdate = true;

    // 3. Dust / blood mist puffs
    let dustDirty = false;
    for (let i = 0; i < MAX_DUST; i++) {
      const p = this.dust[i];
      if (!p.active) continue;
      dustDirty = true;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.dustMesh.setMatrixAt(i, _zeroMat);
        continue;
      }
      p.vel.multiplyScalar(Math.exp(-3.4 * dt));
      p.pos.addScaledVector(p.vel, dt);
      p.scale += p.grow * dt;
      const fade = 1 - p.age / p.maxAge;
      const s = p.scale * fade;
      _quat.identity();
      _scale.set(s, s, s);
      _mat4.compose(p.pos, _quat, _scale);
      this.dustMesh.setMatrixAt(i, _mat4);
    }
    if (dustDirty) this.dustMesh.instanceMatrix.needsUpdate = true;

    // 4. Short-lived tracers
    for (let i = 0; i < MAX_TRACERS; i++) {
      const s = this.tracerStates[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.tracers[i].visible = false;
      }
    }
  }

  public clearAll(): void {
    for (let i = 0; i < MAX_BULLET_HOLES; i++) this.bulletHoles[i].visible = false;
    for (let i = 0; i < MAX_BLOOD_DECALS; i++) this.bloodDecals[i].visible = false;
    for (let i = 0; i < MAX_BLOOD_POOLS; i++) {
      this.bloodPools[i].visible = false;
      this.poolScales[i] = 0;
    }
    for (let i = 0; i < MAX_WOUND_DECALS; i++) {
      const w = this.wounds[i];
      w.visible = false;
      w.parent?.remove(w);
    }
    for (let i = 0; i < MAX_CASINGS; i++) {
      const c = this.casings[i];
      if (c.active) {
        this.physics.unregisterBodyAudio(c.body);
        this.physics.world.removeBody(c.body);
        c.active = false;
      }
      c.settled = false;
      c.age = 0;
      c.hotVaporLeft = 0;
      c.body.position.set(0, -100, 0);
      c.body.velocity.set(0, 0, 0);
      c.body.angularVelocity.set(0, 0, 0);
      this.casingMesh.setMatrixAt(i, _zeroMat);
    }
    this.casingMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MAX_DROPLETS; i++) {
      this.droplets[i].active = false;
      this.dropletMesh.setMatrixAt(i, _zeroMat);
    }
    this.dropletMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MAX_DUST; i++) {
      this.dust[i].active = false;
      this.dustMesh.setMatrixAt(i, _zeroMat);
    }
    this.dustMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MAX_TRACERS; i++) {
      this.tracerStates[i].active = false;
      this.tracers[i].visible = false;
    }
  }

  public dispose(): void {
    this.clearAll();
    this.bulletHoleGeo.dispose();
    this.bulletHoleMat.dispose();
    this.bloodSplatterTex.dispose();
    this.bloodPoolTex.dispose();
    this.puffTex.dispose();
    this.bloodDecalGeo.dispose();
    this.bloodDecalMat.dispose();
    this.bloodPoolGeo.dispose();
    this.bloodPoolMat.dispose();
    this.woundGeo.dispose();
    this.woundMat.dispose();
    this.casingGeo.dispose();
    this.casingMat.dispose();
    this.dropletGeo.dispose();
    this.dropletMat.dispose();
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.tracerGeo.dispose();
    this.tracerMat.dispose();
  }
}
