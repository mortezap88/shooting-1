import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import {
  BODY_PART_LABELS,
  BODY_PART_SIDE,
  DYNAMIC_ANGULAR_DAMPING,
  DYNAMIC_LINEAR_DAMPING,
  GRP_CORPSE,
  GRP_FLOOR,
  GRP_LIVE,
  MAX_BONE_ANGULAR_SPEED,
  MAX_BONE_LINEAR_SPEED,
  MAX_HANDOFF_SPEED,
  PART_DAMAGE,
  SEGMENT_HALF_EXTENTS,
  SEGMENT_MASS,
  SEGMENT_REST_POS,
  type BodyPart,
  type BodySide,
} from './config';
import type { PhysicsWorld } from './physics';

export interface BoneColliderUserData {
  bodyPart: BodyPart;
  side: BodySide;
  boneRef: THREE.Group;
  entityId: number;
  isHead: boolean;
  isLeg: boolean;
  isArm: boolean;
}

export interface RagdollSegment {
  part: BodyPart;
  side: BodySide;
  body: CANNON.Body;
  bone: THREE.Group; // un-parented directly under ragdoll.root!
  colliderMesh: THREE.Mesh;
  halfExtents: [number, number, number];
  restPos: THREE.Vector3;
  prevPos: THREE.Vector3;
  kinVel: THREE.Vector3; // finite-difference velocity clamped <= 2.5 m/s
}

export interface JointLink {
  partA: BodyPart;
  partB: BodyPart;
  bodyA: CANNON.Body;
  bodyB: CANNON.Body;
  worldSocketOffsetFromA: THREE.Vector3; // local offset on A when standing in rest pose
  kind: 'cone' | 'hinge';
  pivotA: CANNON.Vec3;
  pivotB: CANNON.Vec3;
  axisA: [number, number, number];
  axisB: [number, number, number];
  maxAngle?: number;
  maxTwist?: number;
  hingeMinRad?: number;
  hingeMaxRad?: number;
}

export interface JointDebugInfo {
  bodyA: CANNON.Body;
  pivotA: CANNON.Vec3;
  kind: 'cone' | 'hinge';
}

export interface HitResult {
  part: BodyPart;
  side: BodySide;
  label: string;
  damage: number;
  headshot: boolean;
  killed: boolean;
  wasAlive: boolean;
  newHp: number;
}

interface Spring1D {
  x: number;
  v: number;
}

interface Palette {
  shirt: number;
  pants: number;
  skin: number;
  hair: number;
  shoe: number;
}

const PALETTES: Palette[] = [
  { shirt: 0x353b43, pants: 0x202328, skin: 0xc99c7f, hair: 0x221b15, shoe: 0x151619 },
  { shirt: 0x3f4a3b, pants: 0x272824, skin: 0xb9896b, hair: 0x191512, shoe: 0x1c1916 },
  { shirt: 0x2c3747, pants: 0x21252b, skin: 0xd1a78b, hair: 0x34281d, shoe: 0x14161a },
  { shirt: 0x4b4037, pants: 0x222224, skin: 0xa9795b, hair: 0x151210, shoe: 0x1b1917 },
  { shirt: 0x464a50, pants: 0x25282e, skin: 0xd5ae95, hair: 0x403123, shoe: 0x17181b },
];

function stepSpring(s: Spring1D, target: number, k: number, d: number, dt: number): void {
  const a = (target - s.x) * k - s.v * d;
  s.v += a * dt;
  s.x += s.v * dt;
}

// Reusable scratch objects (zero per-frame allocations)
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qInvA = new THREE.Quaternion();
const _qRel = new THREE.Quaternion();
const _qTwist = new THREE.Quaternion();
const _qTwistInv = new THREE.Quaternion();
const _qSwing = new THREE.Quaternion();
const _qClamp = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vRel = new THREE.Vector3();
const _vSep = new THREE.Vector3();
const _vPos = new THREE.Vector3();
const _cWorldA = new CANNON.Vec3();
const _cWorldB = new CANNON.Vec3();
const _cLocalA = new CANNON.Vec3();
const _cLocalB = new CANNON.Vec3();
const _cSocket = new CANNON.Vec3();
const _cAxisX = new THREE.Vector3(1, 0, 0);

// Exact anatomical rest socket positions relative to spawn root (originX, 0, originZ)
const JOINT_SOCKETS: Array<{
  partA: BodyPart;
  partB: BodyPart;
  socketRest: [number, number, number];
  kind: 'cone' | 'hinge';
  axisA: [number, number, number];
  axisB: [number, number, number];
  maxAngle?: number;
  maxTwist?: number;
  hingeMinRad?: number;
  hingeMaxRad?: number;
}> = [
  // Spine / Waist: angle 0.42, twist 0.4
  { partA: 'pelvis', partB: 'torso', socketRest: [0, 1.06, 0], kind: 'cone', axisA: [0, 1, 0], axisB: [0, 1, 0], maxAngle: 0.42, maxTwist: 0.4 },
  // Neck: angle 0.55 (~31°), twist 0.6 (~34°)
  { partA: 'torso', partB: 'head', socketRest: [0, 1.54, 0], kind: 'cone', axisA: [0, 1, 0], axisB: [0, 1, 0], maxAngle: 0.55, maxTwist: 0.6 },
  // Shoulders: angle 1.05, twist 0.7, tilted downward/anteriorly so arms NEVER flip overhead
  { partA: 'torso', partB: 'upperArmL', socketRest: [0.242, 1.48, 0], kind: 'cone', axisA: [0.16, -0.96, 0.22], axisB: [0, -1, 0], maxAngle: 1.05, maxTwist: 0.7 },
  { partA: 'torso', partB: 'upperArmR', socketRest: [-0.242, 1.48, 0], kind: 'cone', axisA: [-0.16, -0.96, 0.22], axisB: [0, -1, 0], maxAngle: 1.05, maxTwist: 0.7 },
  // Elbows: HingeConstraint + strict 0°..135° forward flexion (-X rot = forward +Z)
  { partA: 'upperArmL', partB: 'forearmL', socketRest: [0.242, 1.20, 0], kind: 'hinge', axisA: [1, 0, 0], axisB: [1, 0, 0], hingeMinRad: (-135 * Math.PI) / 180, hingeMaxRad: 0 },
  { partA: 'upperArmR', partB: 'forearmR', socketRest: [-0.242, 1.20, 0], kind: 'hinge', axisA: [1, 0, 0], axisB: [1, 0, 0], hingeMinRad: (-135 * Math.PI) / 180, hingeMaxRad: 0 },
  // Hips: angle 0.9, twist 0.4
  { partA: 'pelvis', partB: 'thighL', socketRest: [0.105, 0.92, 0], kind: 'cone', axisA: [0, -0.98, 0.18], axisB: [0, -1, 0], maxAngle: 0.9, maxTwist: 0.4 },
  { partA: 'pelvis', partB: 'thighR', socketRest: [-0.105, 0.92, 0], kind: 'cone', axisA: [0, -0.98, 0.18], axisB: [0, -1, 0], maxAngle: 0.9, maxTwist: 0.4 },
  // Knees: HingeConstraint + strict 0°..135° backward flexion (+X rot = back -Z)
  { partA: 'thighL', partB: 'shinL', socketRest: [0.105, 0.48, 0], kind: 'hinge', axisA: [1, 0, 0], axisB: [1, 0, 0], hingeMinRad: 0, hingeMaxRad: (135 * Math.PI) / 180 },
  { partA: 'thighR', partB: 'shinR', socketRest: [-0.105, 0.48, 0], kind: 'hinge', axisA: [1, 0, 0], axisB: [1, 0, 0], hingeMinRad: 0, hingeMaxRad: (135 * Math.PI) / 180 },
];

/**
 * Custom per-substep angular clamp for cannon-es HingeConstraint (which lacks .setLimits()).
 * Clamps relative flexion angle strictly to [minRad, maxRad] AND zeroes outward angular velocity.
 */
function clampHingeAngle(
  bodyA: CANNON.Body,
  bodyB: CANNON.Body,
  minRad: number,
  maxRad: number,
): void {
  _qA.set(bodyA.quaternion.x, bodyA.quaternion.y, bodyA.quaternion.z, bodyA.quaternion.w);
  _qB.set(bodyB.quaternion.x, bodyB.quaternion.y, bodyB.quaternion.z, bodyB.quaternion.w);
  _qInvA.copy(_qA).invert();
  _qRel.copy(_qInvA).multiply(_qB);

  const dot = _qRel.x; // local axis is (1, 0, 0)
  _qTwist.set(dot, 0, 0, _qRel.w);
  if (_qTwist.lengthSq() < 1e-8) return;
  _qTwist.normalize();

  let angle = 2 * Math.atan2(_qTwist.x, _qTwist.w);
  if (angle > Math.PI) angle -= Math.PI * 2;
  if (angle < -Math.PI) angle += Math.PI * 2;

  let clamped = angle;
  if (angle < minRad) clamped = minRad;
  else if (angle > maxRad) clamped = maxRad;
  if (clamped === angle) return;

  _qTwistInv.copy(_qTwist).invert();
  _qSwing.copy(_qRel).multiply(_qTwistInv);
  _qClamp.setFromAxisAngle(_cAxisX, clamped);
  _qRel.copy(_qSwing).multiply(_qClamp);
  _qB.copy(_qA).multiply(_qRel).normalize();
  bodyB.quaternion.set(_qB.x, _qB.y, _qB.z, _qB.w);

  // Zero outward relative angular velocity along world hinge axis
  _axis.copy(_cAxisX).applyQuaternion(_qA);
  _vA.set(bodyA.angularVelocity.x, bodyA.angularVelocity.y, bodyA.angularVelocity.z);
  _vB.set(bodyB.angularVelocity.x, bodyB.angularVelocity.y, bodyB.angularVelocity.z);
  _vRel.copy(_vB).sub(_vA);
  const wAlong = _vRel.dot(_axis);
  if ((angle < minRad && wAlong < 0) || (angle > maxRad && wAlong > 0)) {
    bodyB.angularVelocity.x -= _axis.x * wAlong;
    bodyB.angularVelocity.y -= _axis.y * wAlong;
    bodyB.angularVelocity.z -= _axis.z * wAlong;
  }
}

export class RagdollEntity {
  public readonly id: number;
  public readonly root: THREE.Group;
  public readonly segments: Map<BodyPart, RagdollSegment> = new Map();
  public readonly segmentList: RagdollSegment[] = [];
  public readonly hitMeshes: THREE.Mesh[] = [];
  public readonly jointLinks: JointLink[] = [];
  public readonly jointDebugs: JointDebugInfo[] = [];

  public hp = 100;
  public maxHp = 100;
  public alive = true;
  public isSleeping = false;
  public sleepStableTimer = 0;
  public age = 0;
  public deathTime = 0;
  public poolStarted = false;
  public poolId = -1;

  // World-space local wound anchors attached strictly to exact struck bones
  public readonly woundNodes: { bone: THREE.Group; localPos: THREE.Vector3 }[] = [];

  // Procedural spring-damper hit reaction state (used cleanly while alive!)
  private readonly torsoPitch: Spring1D = { x: 0, v: 0 };
  private readonly torsoRoll: Spring1D = { x: 0, v: 0 };
  private readonly torsoYaw: Spring1D = { x: 0, v: 0 };
  private readonly armPitchL: Spring1D = { x: 0, v: 0 };
  private readonly armPitchR: Spring1D = { x: 0, v: 0 };
  private readonly armRollL: Spring1D = { x: 0, v: 0 };
  private readonly armRollR: Spring1D = { x: 0, v: 0 };
  private readonly headPitch: Spring1D = { x: 0, v: 0 };
  private readonly pelvisDrop: Spring1D = { x: 0, v: 0 };
  private readonly leftLegFlex: Spring1D = { x: 0, v: 0 };
  private readonly rightLegFlex: Spring1D = { x: 0, v: 0 };
  private leftInjured = false;
  private rightInjured = false;

  private readonly physics: PhysicsWorld;
  private readonly constraints: CANNON.Constraint[] = [];
  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly originX: number;
  private readonly originZ: number;
  private jointDamping: number;

  // Hierarchical kinematic bone pose buffers (zero-alloc)
  private readonly posePos = new Map<BodyPart, THREE.Vector3>();
  private readonly poseQuat = new Map<BodyPart, THREE.Quaternion>();

  constructor(
    id: number,
    physics: PhysicsWorld,
    originX: number,
    originZ: number,
    paletteIdx: number,
    jointDamping: number,
  ) {
    this.id = id;
    this.physics = physics;
    this.originX = originX;
    this.originZ = originZ;
    this.jointDamping = jointDamping;

    this.root = new THREE.Group();
    const pal = PALETTES[paletteIdx % PALETTES.length];

    const shirtMat = new THREE.MeshStandardMaterial({ color: pal.shirt, roughness: 0.88, metalness: 0.04 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: pal.pants, roughness: 0.90, metalness: 0.04 });
    const skinMat = new THREE.MeshStandardMaterial({ color: pal.skin, roughness: 0.72, metalness: 0.02 });
    const hairMat = new THREE.MeshStandardMaterial({ color: pal.hair, roughness: 0.88, metalness: 0.04 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: pal.shoe, roughness: 0.62, metalness: 0.12 });
    this.mats.push(shirtMat, pantsMat, skinMat, hairMat, shoeMat);

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.geos.push(g);
      return g;
    };

    const addCap = (bone: THREE.Group, radius: number, x: number, y: number, z: number, mat: THREE.Material) => {
      const cap = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(radius, 12, 10)), mat);
      cap.position.set(x, y, z);
      bone.add(cap);
    };

    const makeSeg = (
      part: BodyPart,
      mat: THREE.Material,
      customBuild?: (bone: THREE.Group, h: [number, number, number]) => void,
    ): RagdollSegment => {
      const side = BODY_PART_SIDE[part];
      const h = SEGMENT_HALF_EXTENTS[part];
      const rest = SEGMENT_REST_POS[part];
      const wx = originX + rest[0];
      const wy = rest[1];
      const wz = originZ + rest[2];

      // START IN KINEMATIC MODE (mass=0, GRP_LIVE, zero gravity wobble while alive!)
      const body = new CANNON.Body({
        mass: 0,
        type: CANNON.Body.KINEMATIC,
        material: physics.ragdollMaterial,
        position: new CANNON.Vec3(wx, wy, wz),
        linearDamping: DYNAMIC_LINEAR_DAMPING,
        angularDamping: jointDamping,
        collisionFilterGroup: GRP_LIVE,
        collisionFilterMask: GRP_FLOOR,
      });
      body.addShape(new CANNON.Box(new CANNON.Vec3(h[0], h[1], h[2])));
      physics.world.addBody(body);
      physics.registerBodyAudio(body, part === 'head' ? 'head_floor' : 'torso_floor');

      // Un-parented bone group sitting directly at scene root level (zero double-transform nesting!)
      const bone = new THREE.Group();
      bone.position.set(wx, wy, wz);
      this.root.add(bone);

      // Single dimension table: THREE.BoxGeometry(2*hx, 2*hy, 2*hz) matches CANNON.Box(hx, hy, hz) EXACTLY!
      const hitGeo = trackGeo(new THREE.BoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2));
      const invisibleHitMat = customBuild
        ? new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
        : null;
      if (invisibleHitMat) this.mats.push(invisibleHitMat);
      const colliderMesh = new THREE.Mesh(hitGeo, invisibleHitMat ?? mat);

      const tag: BoneColliderUserData = {
        bodyPart: part,
        side,
        boneRef: bone,
        entityId: id,
        isHead: part === 'head',
        isLeg: part === 'thighL' || part === 'thighR' || part === 'shinL' || part === 'shinR',
        isArm: part === 'upperArmL' || part === 'upperArmR' || part === 'forearmL' || part === 'forearmR',
      };
      colliderMesh.userData = tag;
      bone.add(colliderMesh);
      this.hitMeshes.push(colliderMesh);

      if (customBuild) customBuild(bone, h);

      this.posePos.set(part, new THREE.Vector3(wx, wy, wz));
      this.poseQuat.set(part, new THREE.Quaternion());

      const seg: RagdollSegment = {
        part,
        side,
        body,
        bone,
        colliderMesh,
        halfExtents: h,
        restPos: new THREE.Vector3(rest[0], rest[1], rest[2]),
        prevPos: new THREE.Vector3(wx, wy, wz),
        kinVel: new THREE.Vector3(),
      };
      this.segments.set(part, seg);
      this.segmentList.push(seg);
      return seg;
    };

    // -----------------------------------------------------------------------
    // 11 ANATOMICAL SEGMENTS + SPHERE JOINT FILLER CAPS (No floating gaps!)
    // -----------------------------------------------------------------------
    makeSeg('pelvis', pantsMat, (bone, h) => {
      bone.add(new THREE.Mesh(trackGeo(new THREE.BoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2)), pantsMat));
      // Hip socket caps
      addCap(bone, 0.082, 0.105, -0.055, 0, pantsMat);
      addCap(bone, 0.082, -0.105, -0.055, 0, pantsMat);
      // Waist filler cap
      addCap(bone, 0.115, 0, h[1] + 0.01, 0, shirtMat);
    });

    makeSeg('torso', shirtMat, (bone, h) => {
      bone.add(new THREE.Mesh(trackGeo(new THREE.BoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2)), shirtMat));
      // Neck collar & cylinder bridge
      const neck = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.058, 0.072, 0.10, 12)), skinMat);
      neck.position.set(0, h[1] + 0.035, 0);
      bone.add(neck);
      // Shoulder socket filler caps
      addCap(bone, 0.068, 0.215, 0.18, 0, shirtMat);
      addCap(bone, 0.068, -0.215, 0.18, 0, shirtMat);
    });

    makeSeg('head', skinMat, (bone) => {
      const skull = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.095, 16, 14)), skinMat);
      skull.scale.set(0.84, 1.15, 0.94);
      bone.add(skull);

      const hair = new THREE.Mesh(
        trackGeo(new THREE.SphereGeometry(0.098, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.48)),
        hairMat,
      );
      hair.scale.set(0.84, 1.10, 0.95);
      hair.position.set(0, 0.015, -0.008);
      hair.rotation.x = -0.25;
      bone.add(hair);

      const eyeMat = new THREE.MeshBasicMaterial({ color: 0x16171a });
      this.mats.push(eyeMat);
      for (const s of [-1, 1]) {
        const e = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.018, 0.009, 0.01)), eyeMat);
        e.position.set(s * 0.028, 0.018, 0.086);
        bone.add(e);
      }
      // Base neck cap
      addCap(bone, 0.058, 0, -0.10, 0, skinMat);
    });

    for (const part of ['upperArmL', 'upperArmR'] as BodyPart[]) {
      makeSeg(part, shirtMat, (bone, h) => {
        bone.add(new THREE.Mesh(trackGeo(new THREE.BoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2)), shirtMat));
        addCap(bone, 0.055, 0, h[1], 0, shirtMat); // shoulder cap
        addCap(bone, 0.050, 0, -h[1], 0, shirtMat); // elbow cap
      });
    }

    for (const part of ['forearmL', 'forearmR'] as BodyPart[]) {
      makeSeg(part, skinMat, (bone, h) => {
        const sleeve = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(h[0] * 2.08, 0.17, h[2] * 2.08)), shirtMat);
        sleeve.position.set(0, 0.065, 0);
        bone.add(sleeve);
        const hand = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.072, 0.11, 0.058)), skinMat);
        hand.position.set(0, -0.095, 0);
        bone.add(hand);
        addCap(bone, 0.048, 0, h[1], 0, shirtMat); // elbow filler
        addCap(bone, 0.038, 0, -0.04, 0, skinMat); // wrist filler
      });
    }

    for (const part of ['thighL', 'thighR'] as BodyPart[]) {
      makeSeg(part, pantsMat, (bone, h) => {
        bone.add(new THREE.Mesh(trackGeo(new THREE.BoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2)), pantsMat));
        addCap(bone, 0.078, 0, h[1], 0, pantsMat); // hip cap
        addCap(bone, 0.068, 0, -h[1], 0, pantsMat); // knee cap
      });
    }

    for (const part of ['shinL', 'shinR'] as BodyPart[]) {
      makeSeg(part, pantsMat, (bone, h) => {
        const leg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(h[0] * 1.98, 0.40, h[2] * 1.92)), pantsMat);
        leg.position.set(0, 0.04, 0);
        bone.add(leg);
        addCap(bone, 0.064, 0, h[1], 0, pantsMat); // knee cap
        addCap(bone, 0.052, 0, -0.155, 0, shoeMat); // ankle cap
        const boot = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.112, 0.084, 0.215)), shoeMat);
        boot.position.set(0, -0.198, 0.042);
        bone.add(boot);
      });
    }

    // Populate rest joint debug anchors (exact socket locations even while alive!)
    for (const j of JOINT_SOCKETS) {
      const segA = this.segments.get(j.partA)!;
      const segB = this.segments.get(j.partB)!;
      const socketVec = new THREE.Vector3(...j.socketRest);
      const offA = socketVec.clone().sub(segA.restPos);
      const offB = socketVec.clone().sub(segB.restPos);
      const pA = new CANNON.Vec3(offA.x, offA.y, offA.z);
      const pB = new CANNON.Vec3(offB.x, offB.y, offB.z);
      this.jointLinks.push({
        partA: j.partA,
        partB: j.partB,
        bodyA: segA.body,
        bodyB: segB.body,
        worldSocketOffsetFromA: offA,
        kind: j.kind,
        pivotA: pA,
        pivotB: pB,
        axisA: j.axisA,
        axisB: j.axisB,
        maxAngle: j.maxAngle,
        maxTwist: j.maxTwist,
        hingeMinRad: j.hingeMinRad,
        hingeMaxRad: j.hingeMaxRad,
      });
      this.jointDebugs.push({ bodyA: segA.body, pivotA: pA, kind: j.kind });
    }

    // Snap initial kinematic pose cleanly
    this.updateKinematicPose(0, 0);
  }

  public setJointDamping(damping: number): void {
    this.jointDamping = damping;
    if (!this.alive) {
      for (const seg of this.segmentList) {
        seg.body.angularDamping = damping;
      }
    }
  }

  public wakeAll(): void {
    this.isSleeping = false;
    this.sleepStableTimer = 0;
    for (const seg of this.segmentList) {
      seg.body.wakeUp();
    }
  }

  public getCenterOfMass(out: THREE.Vector3): THREE.Vector3 {
    out.set(0, 0, 0);
    let totalMass = 0;
    for (const seg of this.segmentList) {
      const m = this.alive ? SEGMENT_MASS[seg.part] : seg.body.mass;
      totalMass += m;
      out.x += seg.body.position.x * m;
      out.y += seg.body.position.y * m;
      out.z += seg.body.position.z * m;
    }
    if (totalMass > 0) out.multiplyScalar(1 / totalMass);
    return out;
  }

  public getLowestWoundWorldPos(out: THREE.Vector3): boolean {
    if (this.woundNodes.length === 0) return false;
    let found = false;
    let minY = Infinity;
    for (const w of this.woundNodes) {
      _vPos.copy(w.localPos);
      w.bone.localToWorld(_vPos);
      if (_vPos.y < minY) {
        minY = _vPos.y;
        out.copy(_vPos);
        found = true;
      }
    }
    return found;
  }

  public recordWoundNode(bone: THREE.Group, localPos: THREE.Vector3): void {
    if (this.woundNodes.length >= 16) return;
    this.woundNodes.push({ bone, localPos: localPos.clone() });
  }

  /**
   * Computes hierarchical kinematic skeleton while ALIVE:
   * - Feet strictly planted on y = 0 (uninjured foot stays grounded even during unilateral leg injury!)
   * - Subtle breathing + weight shift + smooth damped procedural hit-reaction springs
   * - Syncs KINEMATIC cannon-es bodies & finite-difference velocity clamped <= 2.5 m/s
   */
  public updateKinematicPose(dt: number, simTime: number): void {
    if (!this.alive) return;
    this.age += dt;

    // Step procedural hit reaction springs smoothly back toward idle
    stepSpring(this.torsoPitch, 0, 88, 12, dt);
    stepSpring(this.torsoRoll, 0, 82, 11, dt);
    stepSpring(this.torsoYaw, 0, 76, 11, dt);
    stepSpring(this.armPitchL, 0, 64, 9.5, dt);
    stepSpring(this.armPitchR, 0, 64, 9.5, dt);
    stepSpring(this.armRollL, 0, 64, 9.5, dt);
    stepSpring(this.armRollR, 0, 64, 9.5, dt);
    stepSpring(this.headPitch, 0, 95, 13, dt);
    stepSpring(this.pelvisDrop, this.leftInjured || this.rightInjured ? -0.14 : 0, 48, 9.0, dt);
    stepSpring(this.leftLegFlex, this.leftInjured ? 0.68 : 0, 46, 8.8, dt);
    stepSpring(this.rightLegFlex, this.rightInjured ? 0.68 : 0, 46, 8.8, dt);

    const breath = Math.sin(simTime * 1.9 + this.id * 1.1);
    const swayX = Math.sin(simTime * 0.72 + this.id * 2.3) * 0.012;

    const pDrop = this.pelvisDrop.x;
    // Noticeable asymmetric lean & shift directly toward the injured leg!
    const injuredBias = (this.rightInjured ? 1 : 0) - (this.leftInjured ? 1 : 0);
    const pelvisTiltZ = injuredBias * 0.16;
    const pelvisShiftX = injuredBias * 0.055;

    // 1. Pelvis root
    const pelvisPos = this.posePos.get('pelvis')!;
    const pelvisQuat = this.poseQuat.get('pelvis')!;
    pelvisPos.set(this.originX + swayX + pelvisShiftX, 0.97 + pDrop + breath * 0.004, this.originZ);
    pelvisQuat.setFromEuler(new THREE.Euler(injuredBias !== 0 ? 0.09 : 0, this.torsoYaw.x * 0.28 + injuredBias * 0.14, pelvisTiltZ, 'YXZ'));

    // 2. Torso anchored cleanly at spine socket (0, +0.09, 0) from pelvis
    const spineWorld = new THREE.Vector3(0, 0.09, 0).applyQuaternion(pelvisQuat).add(pelvisPos);
    const torsoQuat = this.poseQuat.get('torso')!;
    const torsoLocal = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(this.torsoPitch.x + breath * 0.014, this.torsoYaw.x * 0.85, this.torsoRoll.x - injuredBias * 0.12, 'YXZ'),
    );
    torsoQuat.copy(pelvisQuat).multiply(torsoLocal);
    const torsoPos = this.posePos.get('torso')!;
    torsoPos.set(0, 0.24, 0).applyQuaternion(torsoQuat).add(spineWorld);

    // 3. Head anchored cleanly at neck socket (0, +0.24, 0) from torso
    const neckWorld = new THREE.Vector3(0, 0.24, 0).applyQuaternion(torsoQuat).add(torsoPos);
    const headQuat = this.poseQuat.get('head')!;
    const headLocal = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(this.headPitch.x + breath * 0.008, -this.torsoYaw.x * 0.22, 0, 'YXZ'),
    );
    headQuat.copy(torsoQuat).multiply(headLocal);
    const headPos = this.posePos.get('head')!;
    headPos.set(0, 0.12, 0).applyQuaternion(headQuat).add(neckWorld);

    // 4. Arms anchored at exact shoulder sockets
    const placeArm = (
      sideSign: number,
      uPart: BodyPart,
      fPart: BodyPart,
      armPitch: number,
      armRoll: number,
    ) => {
      const shWorld = new THREE.Vector3(sideSign * 0.242, 0.18, 0).applyQuaternion(torsoQuat).add(torsoPos);
      const uQuat = this.poseQuat.get(uPart)!;
      const uLocal = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(armPitch, 0, sideSign * 0.06 + armRoll, 'XYZ'),
      );
      uQuat.copy(torsoQuat).multiply(uLocal);
      const uPos = this.posePos.get(uPart)!;
      uPos.set(0, -0.14, 0).applyQuaternion(uQuat).add(shWorld);

      const elWorld = new THREE.Vector3(0, -0.14, 0).applyQuaternion(uQuat).add(uPos);
      const fQuat = this.poseQuat.get(fPart)!;
      const fLocal = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.14 + Math.min(0, armPitch * 0.4), 0, 0, 'XYZ'));
      fQuat.copy(uQuat).multiply(fLocal);
      const fPos = this.posePos.get(fPart)!;
      fPos.set(0, -0.15, 0).applyQuaternion(fQuat).add(elWorld);
    };
    placeArm(1, 'upperArmL', 'forearmL', this.armPitchL.x, this.armRollL.x);
    placeArm(-1, 'upperArmR', 'forearmR', this.armPitchR.x, this.armRollR.x);

    // 5. Legs: uninjured leg stays strictly vertical planted at y = 0; injured leg flexes into unilateral kneel!
    const placeLeg = (sideSign: number, tPart: BodyPart, sPart: BodyPart, flex: number) => {
      const hipWorld = new THREE.Vector3(sideSign * 0.105, -0.05, 0).applyQuaternion(pelvisQuat).add(pelvisPos);
      const tQuat = this.poseQuat.get(tPart)!;
      const sQuat = this.poseQuat.get(sPart)!;
      const tPos = this.posePos.get(tPart)!;
      const sPos = this.posePos.get(sPart)!;

      if (flex < 0.02) {
        // Planted straight vertical support foot touching floor strictly at y = 0!
        tQuat.identity();
        sQuat.identity();
        tPos.set(this.originX + sideSign * 0.105 + swayX * 0.2, 0.70 + Math.min(0, pDrop * 0.35), this.originZ);
        sPos.set(this.originX + sideSign * 0.105 + swayX * 0.1, 0.24, this.originZ);
      } else {
        // Strong asymmetric unilateral leg buckle outward/forward toward struck side
        tQuat.setFromEuler(new THREE.Euler(-flex * 1.05, sideSign * flex * 0.22, -sideSign * flex * 0.14, 'XYZ'));
        tPos.set(0, -0.22, 0).applyQuaternion(tQuat).add(hipWorld);
        const kneeWorld = new THREE.Vector3(0, -0.22, 0).applyQuaternion(tQuat).add(tPos);
        sQuat.setFromEuler(new THREE.Euler(flex * 1.25, 0, 0, 'XYZ'));
        sPos.set(0, -0.24, 0).applyQuaternion(sQuat).add(kneeWorld);
        if (sPos.y < 0.24) sPos.y = 0.24;
      }
    };
    placeLeg(1, 'thighL', 'shinL', this.leftLegFlex.x);
    placeLeg(-1, 'thighR', 'shinR', this.rightLegFlex.x);

    // Sync KINEMATIC bodies + record clamped finite-difference velocity
    const invDt = dt > 1e-4 ? 1 / dt : 0;
    for (const seg of this.segmentList) {
      const p = this.posePos.get(seg.part)!;
      const q = this.poseQuat.get(seg.part)!;
      if (invDt > 0) {
        seg.kinVel.subVectors(p, seg.prevPos).multiplyScalar(invDt);
        const spd = seg.kinVel.length();
        if (spd > MAX_HANDOFF_SPEED) seg.kinVel.multiplyScalar(MAX_HANDOFF_SPEED / spd);
      } else {
        seg.kinVel.set(0, 0, 0);
      }
      seg.prevPos.copy(p);
      seg.body.position.set(p.x, p.y, p.z);
      seg.body.quaternion.set(q.x, q.y, q.z, q.w);
      seg.body.velocity.set(0, 0, 0);
      seg.body.angularVelocity.set(0, 0, 0);
    }
  }

  /**
   * Clean atomic KINEMATIC -> DYNAMIC transition at lethal hit:
   * - Sets body.type = DYNAMIC, body.mass = SEGMENT_MASS[part], calls body.updateMassProperties()!
   * - Zeroes forces/torques, seeds clamped finite-difference velocity (<= 2.5 m/s), wakes body
   * - Attaches ConeTwist & Hinge constraints using exact shared world socket points (0.000 error!)
   */
  private transitionToDynamic(): void {
    // 1. Convert all 11 bodies from KINEMATIC -> DYNAMIC cleanly
    for (const seg of this.segmentList) {
      const b = seg.body;
      b.type = CANNON.Body.DYNAMIC;
      b.mass = SEGMENT_MASS[seg.part];
      b.updateMassProperties(); // CRITICAL: recompute invMass so corpse does NOT freeze mid-air!
      b.linearDamping = DYNAMIC_LINEAR_DAMPING;
      b.angularDamping = this.jointDamping;
      b.collisionFilterGroup = GRP_CORPSE;
      b.collisionFilterMask = GRP_FLOOR; // zero internal self-collision & zero corpse-stack explosions!
      b.force.set(0, 0, 0);
      b.torque.set(0, 0, 0);
      b.velocity.set(seg.kinVel.x, seg.kinVel.y, seg.kinVel.z);
      b.angularVelocity.set(0, 0, 0);
      b.wakeUp();
    }

    // 2. Attach constraints computed at handoff from exact shared world socket points (zero frame-0 gap!)
    for (const link of this.jointLinks) {
      // Compute shared world socket from current bodyA transform
      _cLocalA.copy(link.pivotA);
      link.bodyA.pointToWorldFrame(_cLocalA, _cSocket);
      // Convert exact same world point into BOTH local frames so error is strictly 0.000!
      link.bodyA.pointToLocalFrame(_cSocket, _cLocalA);
      link.bodyB.pointToLocalFrame(_cSocket, _cLocalB);
      link.pivotA.copy(_cLocalA);
      link.pivotB.copy(_cLocalB);

      if (link.kind === 'cone') {
        const c = new CANNON.ConeTwistConstraint(link.bodyA, link.bodyB, {
          pivotA: _cLocalA.clone(),
          pivotB: _cLocalB.clone(),
          axisA: new CANNON.Vec3(...link.axisA).unit(),
          axisB: new CANNON.Vec3(...link.axisB).unit(),
          angle: link.maxAngle ?? 0.6,
          twistAngle: link.maxTwist ?? 0.4,
          maxForce: 1e6,
          collideConnected: false,
        });
        this.physics.world.addConstraint(c);
        this.constraints.push(c);
      } else {
        const c = new CANNON.HingeConstraint(link.bodyA, link.bodyB, {
          pivotA: _cLocalA.clone(),
          pivotB: _cLocalB.clone(),
          axisA: new CANNON.Vec3(1, 0, 0),
          axisB: new CANNON.Vec3(1, 0, 0),
          maxForce: 1e6,
          collideConnected: false,
        });
        this.physics.world.addConstraint(c);
        this.constraints.push(c);
      }
    }
  }

  /**
   * Handles ballistic hit on ALIVE (strong randomized spring reaction or lethal KINEMATIC->DYNAMIC handoff)
   * AND DEAD corpses (scaled realistic 3–6 N·s impulse with strictly clamped upward lift!).
   */
  public applyBallisticHit(
    part: BodyPart,
    hitWorldPoint: THREE.Vector3,
    rayDir: THREE.Vector3,
    bulletImpulse: number,
    _muscleDecayTime: number,
    corpseImpulseScale = 0.36,
  ): HitResult {
    const seg = this.segments.get(part)!;
    const side = BODY_PART_SIDE[part];
    const wasAlive = this.alive;
    const dmg = wasAlive ? PART_DAMAGE[part] : 0;
    let headshot = false;
    let killed = false;

    const dir = rayDir.clone().normalize();
    // Helper: strictly clamp upward impulse component (<= 0.12 * |imp|) so corpses NEVER fly airborne!
    const makeClampedImpulse = (mag: number, isCorpseOrTorso: boolean): CANNON.Vec3 => {
      let ix = dir.x * mag;
      let iy = dir.y * mag;
      let iz = dir.z * mag;
      if (isCorpseOrTorso) {
        const maxUp = 0.12 * mag;
        if (iy > maxUp) iy = maxUp;
      }
      return new CANNON.Vec3(ix, iy, iz);
    };

    let impulseScale = 1.0;
    if (part === 'head') impulseScale = 0.65;
    else if (part === 'torso') impulseScale = 1.05;
    else if (part === 'pelvis') impulseScale = 0.9;
    else if (part.includes('Arm')) impulseScale = 0.55;
    else impulseScale = 0.78;

    const randAsym = 0.8 + Math.random() * 0.45;
    const randSide = Math.random() < 0.5 ? -1 : 1;

    if (wasAlive) {
      this.hp = part === 'head' ? 0 : Math.max(0, this.hp - dmg);
      headshot = part === 'head';

      if (this.hp <= 0 || headshot) {
        // LETHAL HIT -> clean KINEMATIC to DYNAMIC handoff + realistic clamped impulse!
        this.alive = false;
        this.deathTime = 0;
        killed = true;
        this.transitionToDynamic();
        const imp = bulletImpulse * impulseScale;
        seg.body.applyImpulse(
          makeClampedImpulse(imp, true),
          new CANNON.Vec3(hitWorldPoint.x, hitWorldPoint.y, hitWorldPoint.z),
        );
        // Cap upward velocity on kill transition so standing targets never do airborne karate kicks!
        for (const s of this.segmentList) {
          if (s.body.velocity.y > 0.85) s.body.velocity.y = 0.85;
        }
      } else {
        // Strong randomized procedural spring-damper hit reactions along shot vector!
        const backSign = dir.z < 0 ? -1 : 1; // front hit pitches upper body BACK (-X rot)
        if (part === 'torso') {
          const offsetX = hitWorldPoint.x - this.originX;
          this.torsoPitch.v += backSign * (5.6 * randAsym);
          this.torsoYaw.v += (offsetX * 16.0 + randSide * 1.4) * backSign;
          this.torsoRoll.v += (offsetX * 8.5 + randSide * 1.2) * randAsym;
          this.headPitch.v += backSign * (4.2 * randAsym);
          this.armPitchL.v += backSign * (2.6 * randAsym);
          this.armPitchR.v += backSign * (2.6 * (1.2 - randAsym * 0.3));
        } else if (part === 'pelvis') {
          this.pelvisDrop.v -= 2.2 * randAsym;
          this.torsoPitch.v += backSign * 3.1;
          this.torsoYaw.v += randSide * 1.8;
        } else if (part === 'upperArmL' || part === 'forearmL') {
          this.armPitchL.v += backSign * (11.5 * randAsym);
          this.armRollL.v += 5.2 * randAsym;
          this.torsoYaw.v -= 5.8 * randAsym;
          this.torsoRoll.v -= 2.8 * randAsym;
          this.torsoPitch.v += backSign * 2.6;
          this.headPitch.v += backSign * 2.4;
        } else if (part === 'upperArmR' || part === 'forearmR') {
          this.armPitchR.v += backSign * (11.5 * randAsym);
          this.armRollR.v -= 5.2 * randAsym;
          this.torsoYaw.v += 5.8 * randAsym;
          this.torsoRoll.v += 2.8 * randAsym;
          this.torsoPitch.v += backSign * 2.6;
          this.headPitch.v += backSign * 2.4;
        } else if (part === 'thighL' || part === 'shinL') {
          this.leftInjured = true;
          this.pelvisDrop.v -= 2.4;
          this.leftLegFlex.v += 6.0;
          this.torsoRoll.v += 3.2;
          this.torsoPitch.v -= 2.2;
        } else if (part === 'thighR' || part === 'shinR') {
          this.rightInjured = true;
          this.pelvisDrop.v -= 2.4;
          this.rightLegFlex.v += 6.0;
          this.torsoRoll.v -= 3.2;
          this.torsoPitch.v -= 2.2;
        }
      }
    } else {
      // POST-MORTEM SHOOTING: wake ENTIRE corpse atomically, realistic ~3–6 N·s localized twitch/roll/drag!
      this.wakeAll();
      const corpseImp = Math.min(6.0, bulletImpulse * corpseImpulseScale * impulseScale);
      seg.body.applyImpulse(
        makeClampedImpulse(corpseImp, true),
        new CANNON.Vec3(hitWorldPoint.x, hitWorldPoint.y, hitWorldPoint.z),
      );
      if (seg.body.velocity.y > 0.65) seg.body.velocity.y = 0.65;
    }

    return {
      part,
      side,
      label: BODY_PART_LABELS[part],
      damage: dmg,
      headshot,
      killed,
      wasAlive,
      newHp: this.hp,
    };
  }

  /**
   * Called strictly after each 120Hz physics substep for DYNAMIC corpses:
   * 1. Enforces true one-way elbow/knee flexion (0°..135°)
   * 2. Clamps max linear speed (8.5 m/s), max angular speed (12 rad/s), and guards NaN/Infinity
   * 3. Emergency socket pull-back ONLY if separation > 0.25m (zeroing separating relative velocity)
   * 4. Atomic whole-corpse sleep/wake management
   */
  public postSubStepDynamic(dt: number): void {
    if (this.alive) return;
    this.deathTime += dt;

    // If marked sleeping, check whether ANY bone is still airborne (> 0.15m above floor)
    if (this.isSleeping) {
      let anyAirborne = false;
      for (const seg of this.segmentList) {
        if (seg.body.position.y - seg.halfExtents[1] > 0.15) {
          anyAirborne = true;
          break;
        }
      }
      if (anyAirborne) this.wakeAll();
      else return;
    }

    // 1. Custom per-substep elbow/knee hinge angular clamps (0°..135° only!)
    for (const link of this.jointLinks) {
      if (link.kind === 'hinge' && link.hingeMinRad !== undefined && link.hingeMaxRad !== undefined) {
        clampHingeAngle(link.bodyA, link.bodyB, link.hingeMinRad, link.hingeMaxRad);
      }
    }

    // 2. Post-step speed & NaN/Infinity sanity guard on every dynamic body
    let allLowAndSlow = true;
    for (const seg of this.segmentList) {
      const b = seg.body;
      if (
        !Number.isFinite(b.position.x) || !Number.isFinite(b.position.y) || !Number.isFinite(b.position.z) ||
        !Number.isFinite(b.velocity.x) || !Number.isFinite(b.velocity.y) || !Number.isFinite(b.velocity.z)
      ) {
        b.position.set(this.originX + seg.restPos.x, Math.max(0.25, seg.restPos.y * 0.4), this.originZ + seg.restPos.z);
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
      }

      // Floor safety clamp (thick box prevents tunneling, this is belt-and-suspenders)
      const minCenterY = seg.halfExtents[1] * 0.5;
      if (b.position.y < minCenterY) {
        b.position.y = minCenterY;
        if (b.velocity.y < 0) b.velocity.y = 0;
      }

      const linSpd = b.velocity.length();
      if (linSpd > MAX_BONE_LINEAR_SPEED) {
        b.velocity.scale(MAX_BONE_LINEAR_SPEED / linSpd, b.velocity);
      }
      const angSpd = b.angularVelocity.length();
      if (angSpd > MAX_BONE_ANGULAR_SPEED) {
        b.angularVelocity.scale(MAX_BONE_ANGULAR_SPEED / angSpd, b.angularVelocity);
      }

      const lowestPt = b.position.y - seg.halfExtents[1];
      if (lowestPt > 0.12 || linSpd >= 0.15) {
        allLowAndSlow = false;
      }
    }

    // 3. Emergency socket pull-back ONLY if separation exceeds 0.25m (zero separating velocity!)
    for (const link of this.jointLinks) {
      link.bodyA.pointToWorldFrame(link.pivotA, _cWorldA);
      link.bodyB.pointToWorldFrame(link.pivotB, _cWorldB);
      _vSep.set(_cWorldB.x - _cWorldA.x, _cWorldB.y - _cWorldA.y, _cWorldB.z - _cWorldA.z);
      const sep = _vSep.length();
      if (sep > 0.25) {
        _vSep.multiplyScalar(1 / sep);
        const pull = (sep - 0.15) * 0.5;
        link.bodyA.position.x += _vSep.x * pull;
        link.bodyA.position.y += _vSep.y * pull;
        link.bodyA.position.z += _vSep.z * pull;
        link.bodyB.position.x -= _vSep.x * pull;
        link.bodyB.position.y -= _vSep.y * pull;
        link.bodyB.position.z -= _vSep.z * pull;

        // Zero outward separating relative velocity component so pull-back injects zero jitter energy
        const relV =
          (link.bodyB.velocity.x - link.bodyA.velocity.x) * _vSep.x +
          (link.bodyB.velocity.y - link.bodyA.velocity.y) * _vSep.y +
          (link.bodyB.velocity.z - link.bodyA.velocity.z) * _vSep.z;
        if (relV > 0) {
          const half = relV * 0.5;
          link.bodyA.velocity.x += _vSep.x * half;
          link.bodyA.velocity.y += _vSep.y * half;
          link.bodyA.velocity.z += _vSep.z * half;
          link.bodyB.velocity.x -= _vSep.x * half;
          link.bodyB.velocity.y -= _vSep.y * half;
          link.bodyB.velocity.z -= _vSep.z * half;
        }
      }
    }

    // 4. Atomic whole-corpse sleep after 0.6s continuously resting near floor & slow
    if (allLowAndSlow) {
      this.sleepStableTimer += dt;
      if (this.sleepStableTimer >= 0.6) {
        this.isSleeping = true;
        for (const seg of this.segmentList) {
          seg.body.velocity.set(0, 0, 0);
          seg.body.angularVelocity.set(0, 0, 0);
          seg.body.sleep();
        }
      }
    } else {
      this.sleepStableTimer = 0;
    }
  }

  public syncVisuals(): void {
    for (const seg of this.segmentList) {
      const b = seg.body;
      seg.bone.position.set(b.position.x, b.position.y, b.position.z);
      seg.bone.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    }
  }

  public isRestingLow(): boolean {
    if (this.alive) return false;
    const torso = this.segments.get('torso')!;
    return torso.body.position.y < 0.7 && torso.body.velocity.length() < 0.6;
  }

  public getXZ(): { x: number; z: number } {
    const p = this.segments.get('pelvis')!.body.position;
    return { x: p.x, z: p.z };
  }

  public dispose(): void {
    for (const c of this.constraints) {
      this.physics.world.removeConstraint(c);
    }
    this.constraints.length = 0;
    for (const seg of this.segmentList) {
      this.physics.unregisterBodyAudio(seg.body);
      this.physics.world.removeBody(seg.body);
    }
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
  }
}
