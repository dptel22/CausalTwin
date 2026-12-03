import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type {
  AssetSpec,
  FactoryAnalysisReport,
  FactoryManifest,
  TelemetryTick,
} from "../api/types";
import { computePidLayout } from "../lib/dagLayout";
import { disposeThreeScene } from "../lib/threeDispose";

export interface FactoryTwin3DProps {
  manifest: FactoryManifest;
  tick: TelemetryTick | null;
  report: FactoryAnalysisReport | null;
  predictedState: Record<string, number>;
  interventions: Record<string, number>;
  selectedAssetId: string | null;
  onSelectAsset: (assetId: string) => void;
  onFallbackTo2D: () => void;
  viewMode?: "schematic" | "3d" | "table";
  onChangeViewMode?: (mode: "schematic" | "3d" | "table") => void;
}

type CameraPreset = "isometric" | "top" | "focus";

interface RobotRigHandles {
  baseYaw: THREE.Object3D;
  shoulder: THREE.Object3D;
  elbowJ3: THREE.Object3D;
  wrist: THREE.Object3D;
  jawLeft: THREE.Object3D;
  jawRight: THREE.Object3D;
  j3HousingMat: THREE.MeshStandardMaterial;
}

interface AssetRig {
  asset: AssetSpec;
  group: THREE.Group;
  position: THREE.Vector3;
  beaconMat: THREE.MeshStandardMaterial;
  haloMesh: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  ghostGroup: THREE.Group;
  rotator?: THREE.Object3D;
  robotRig?: RobotRigHandles;
}

interface PipeTrack {
  curve: THREE.CatmullRomCurve3;
  sourceId: string;
  targetId: string;
  lag: number;
  baseMat: THREE.MeshStandardMaterial;
}

interface LiveSceneState {
  predictedState: Record<string, number>;
  factualValues: Record<string, number>;
  interventions: Record<string, number>;
  zScores: Record<string, number>;
  rootCauseIds: Set<string>;
  cbfMarginByAsset: Record<string, number>;
  selectedAssetId: string | null;
  baselineRisk: number;
  showHalos: boolean;
  showGhost: boolean;
}

function canCreateWebGL(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  try {
    const testCanvas = document.createElement("canvas");
    const gl =
      testCanvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      testCanvas.getContext("webgl", { failIfMajorPerformanceCaveat: false });
    if (!gl) return false;
    // Immediately release the probe WebGL context so we never leak a browser GPU context slot
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function normVal(asset: AssetSpec, value: number): number {
  const span = Math.max(1e-6, asset.bounds.max - asset.bounds.min);
  return THREE.MathUtils.clamp((value - asset.bounds.min) / span, 0, 1);
}

function buildIndustrialAssetRig(asset: AssetSpec, position: THREE.Vector3): AssetRig {
  const group = new THREE.Group();
  group.position.copy(position);
  group.userData.assetId = asset.id;

  const metalBodyMat = new THREE.MeshStandardMaterial({
    color: 0x3b4454,
    metalness: 0.72,
    roughness: 0.34,
  });
  const darkFrameMat = new THREE.MeshStandardMaterial({
    color: 0x202631,
    metalness: 0.62,
    roughness: 0.45,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x8e9bb0,
    metalness: 0.85,
    roughness: 0.24,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x5aa9e6,
    emissive: 0x2c6fa8,
    emissiveIntensity: 0.9,
    metalness: 0.2,
    roughness: 0.3,
  });

  // Base plinth shared across all industrial assemblies
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.22, 1.35), darkFrameMat);
  plinth.position.y = 0.11;
  plinth.userData.assetId = asset.id;
  group.add(plinth);

  let rotator: THREE.Object3D | undefined;
  let robotRig: RobotRigHandles | undefined;

  const kind = asset.asset_type;
  if (kind === "robot_arm") {
    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.56, 0.52, 16), darkFrameMat);
    pedestal.position.y = 0.48;
    group.add(pedestal);

    const baseYaw = new THREE.Group();
    baseYaw.name = "CTRL_BASE_YAW";
    baseYaw.position.y = 0.74;
    group.add(baseYaw);

    const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.38, 14), metalBodyMat);
    turret.position.y = 0.19;
    baseYaw.add(turret);

    const shoulder = new THREE.Group();
    shoulder.name = "CTRL_SHOULDER";
    shoulder.position.set(0, 0.36, 0);
    baseYaw.add(shoulder);

    const shoulderDrum = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.42, 14), steelMat);
    shoulderDrum.rotation.x = Math.PI / 2;
    shoulder.add(shoulderDrum);

    const lowerBoom = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.12, 0.22), metalBodyMat);
    lowerBoom.position.y = 0.56;
    shoulder.add(lowerBoom);

    const elbowJ3 = new THREE.Group();
    elbowJ3.name = "CTRL_ELBOW_J3";
    elbowJ3.position.set(0, 1.12, 0);
    shoulder.add(elbowJ3);

    const j3HousingMat = new THREE.MeshStandardMaterial({
      color: 0x4b5568,
      emissive: 0x1b2434,
      emissiveIntensity: 0.4,
      metalness: 0.78,
      roughness: 0.28,
    });
    const j3Motor = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.46, 14), j3HousingMat);
    j3Motor.rotation.x = Math.PI / 2;
    elbowJ3.add(j3Motor);

    const upperArm = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.18, 0.18), metalBodyMat);
    upperArm.position.set(0.46, 0, 0);
    elbowJ3.add(upperArm);

    const wrist = new THREE.Group();
    wrist.name = "CTRL_WRIST";
    wrist.position.set(0.94, 0, 0);
    elbowJ3.add(wrist);

    const wristHub = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.28, 12), steelMat);
    wristHub.rotation.z = Math.PI / 2;
    wrist.add(wristHub);

    const gripperGroup = new THREE.Group();
    gripperGroup.name = "CTRL_GRIPPER";
    gripperGroup.position.set(0.18, 0, 0);
    wrist.add(gripperGroup);

    const jawGeo = new THREE.BoxGeometry(0.26, 0.06, 0.1);
    const jawLeft = new THREE.Mesh(jawGeo, steelMat);
    jawLeft.position.set(0.12, 0.1, 0);
    const jawRight = new THREE.Mesh(jawGeo, steelMat);
    jawRight.position.set(0.12, -0.1, 0);
    gripperGroup.add(jawLeft, jawRight);

    robotRig = {
      baseYaw,
      shoulder,
      elbowJ3,
      wrist,
      jawLeft,
      jawRight,
      j3HousingMat,
    };
  } else if (kind === "reactor" || kind === "tank") {
    const vessel = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.56, 1.35, 18), metalBodyMat);
    vessel.position.y = 1.05;
    const topDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.56, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      steelMat
    );
    topDome.position.y = 1.72;
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.05, 8, 20), steelMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 1.1;
    const agitator = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.34, 12), darkFrameMat);
    agitator.position.y = 2.34;
    group.add(vessel, topDome, collar, agitator);
  } else if (kind === "pump" || kind === "feed_drive") {
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.88, 14), metalBodyMat);
    motor.rotation.z = Math.PI / 2;
    motor.position.set(-0.22, 0.62, 0);
    const volute = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.34, 16), steelMat);
    volute.rotation.x = Math.PI / 2;
    volute.position.set(0.42, 0.68, 0);
    const discharge = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.52, 12), steelMat);
    discharge.position.set(0.42, 1.15, 0);
    const rotorHub = new THREE.Group();
    rotorHub.position.set(0.14, 0.62, 0);
    const vane = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.08), beaconMat);
    rotorHub.add(vane);
    rotator = rotorHub;
    group.add(motor, volute, discharge, rotorHub);
  } else if (kind === "valve") {
    const pipeBody = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 1.15, 14), steelMat);
    pipeBody.rotation.z = Math.PI / 2;
    pipeBody.position.y = 0.58;
    const bonnet = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.55, 12), metalBodyMat);
    bonnet.position.y = 0.96;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.38, 10), steelMat);
    stem.position.y = 1.38;
    const wheelGroup = new THREE.Group();
    wheelGroup.position.y = 1.56;
    const wheelRim = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.045, 8, 18), beaconMat);
    wheelRim.rotation.x = Math.PI / 2;
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.04, 0.05), steelMat);
    wheelGroup.add(wheelRim, spoke);
    rotator = wheelGroup;
    group.add(pipeBody, bonnet, stem, wheelGroup);
  } else if (kind === "plc_controller" || kind === "manifold") {
    const cabinet = new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.48, 0.72), metalBodyMat);
    cabinet.position.y = 0.96;
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.52, 0.06), darkFrameMat);
    bezel.position.set(0, 1.24, 0.37);
    const ledBar = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.1, 0.04), beaconMat);
    ledBar.position.set(0, 1.34, 0.4);
    const manifoldBar = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 1.25, 12), steelMat);
    manifoldBar.rotation.z = Math.PI / 2;
    manifoldBar.position.set(0, 0.52, 0.42);
    group.add(cabinet, bezel, ledBar, manifoldBar);
  } else {
    // gauge, yield_meter, risk_monitor
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 1.12, 12), darkFrameMat);
    stand.position.y = 0.76;
    const dialCase = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.16, 18), steelMat);
    dialCase.rotation.x = Math.PI / 2;
    dialCase.position.set(0, 1.38, 0.06);
    const dialFace = new THREE.Mesh(new THREE.CircleGeometry(0.28, 18), darkFrameMat);
    dialFace.position.set(0, 1.38, 0.15);
    const needle = new THREE.Group();
    needle.position.set(0, 1.38, 0.17);
    const pointer = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.22, 0.02), beaconMat);
    pointer.position.y = 0.08;
    needle.add(pointer);
    rotator = needle;
    group.add(stand, dialCase, dialFace, needle);
  }

  // Top telemetry status beacon
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), beaconMat);
  beacon.position.set(0.65, 0.34, 0.48);
  group.add(beacon);

  // DT-CBF Safety-Margin Ground Halo
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0x5aa9e6,
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const haloMesh = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.22, 32), haloMat);
  haloMesh.rotation.x = -Math.PI / 2;
  haloMesh.position.y = 0.03;
  group.add(haloMesh);

  // Cyan wireframe counterfactual ghost overlay
  const ghostGroup = new THREE.Group();
  const ghostMat = new THREE.MeshBasicMaterial({
    color: 0x5ec8ff,
    wireframe: true,
    transparent: true,
    opacity: 0.55,
  });
  const ghostBox = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.95, 1.5), ghostMat);
  ghostBox.position.y = 1.02;
  ghostGroup.add(ghostBox);
  ghostGroup.visible = false;
  group.add(ghostGroup);

  // Tag all child meshes for raycasting
  group.traverse((obj) => {
    obj.userData.assetId = asset.id;
  });

  return {
    asset,
    group,
    position,
    beaconMat,
    haloMesh,
    haloMat,
    ghostGroup,
    rotator,
    robotRig,
  };
}

export default function FactoryTwin3D({
  manifest,
  tick,
  report,
  predictedState,
  interventions,
  selectedAssetId,
  onSelectAsset,
  onFallbackTo2D,
  viewMode = "3d",
  onChangeViewMode,
}: FactoryTwin3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglError, setWebglError] = useState<string | null>(() =>
    canCreateWebGL() ? null : "WebGL 3D view is unavailable in this browser environment."
  );
  const [showHalos, setShowHalos] = useState<boolean>(true);
  const [showGhost, setShowGhost] = useState<boolean>(true);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>("isometric");

  const cameraPresetRef = useRef<{ preset: CameraPreset; seq: number }>({
    preset: "isometric",
    seq: 0,
  });

  const onSelectAssetRef = useRef(onSelectAsset);
  useEffect(() => {
    onSelectAssetRef.current = onSelectAsset;
  }, [onSelectAsset]);

  const layoutKey = useMemo(() => {
    const assetSig = manifest.assets.map((a) => a.id).join(",");
    const edgeSig = (report?.causal_graph ?? [])
      .map((e) => `${e.source}->${e.target}:${e.lag}`)
      .join(",");
    return `${manifest.factory_id}|${assetSig}|${edgeSig}`;
  }, [manifest.factory_id, manifest.assets, report?.causal_graph]);

  const layoutRef = useRef(computePidLayout(manifest, report?.causal_graph ?? []));
  const layout = useMemo(() => {
    const next = computePidLayout(manifest, report?.causal_graph ?? []);
    layoutRef.current = next;
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  // Mutable telemetry bridge so the 60fps RAF loop triggers zero React re-renders
  const liveStateRef = useRef<LiveSceneState>({
    predictedState,
    factualValues: tick?.values ?? report?.scm_snapshot.factual_values ?? {},
    interventions,
    zScores: tick?.z_scores ?? {},
    rootCauseIds: new Set((report?.root_causes ?? []).map((r) => r.asset_id)),
    cbfMarginByAsset: {},
    selectedAssetId,
    baselineRisk: report?.factual_failure_risk ?? tick?.failure_risk ?? 0,
    showHalos,
    showGhost,
  });

  useEffect(() => {
    const margins: Record<string, number> = {};
    for (const m of Object.values(report?.cbf_margins ?? {})) {
      margins[m.asset_id] = m.certified ? m.headroom_pct / 100 : -Math.abs(m.h_now || 0.05);
    }
    liveStateRef.current = {
      predictedState,
      factualValues: tick?.values ?? report?.scm_snapshot.factual_values ?? {},
      interventions,
      zScores: tick?.z_scores ?? {},
      rootCauseIds: new Set((report?.root_causes ?? []).map((r) => r.asset_id)),
      cbfMarginByAsset: margins,
      selectedAssetId,
      baselineRisk: report?.factual_failure_risk ?? tick?.failure_risk ?? 0,
      showHalos,
      showGhost,
    };
  }, [
    predictedState,
    tick,
    report,
    interventions,
    selectedAssetId,
    showHalos,
    showGhost,
  ]);

  const triggerPreset = (preset: CameraPreset) => {
    setCameraPreset(preset);
    cameraPresetRef.current = { preset, seq: cameraPresetRef.current.seq + 1 };
  };

  useEffect(() => {
    if (webglError) return;
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglError("Unable to initialize 3D WebGL renderer.");
      return;
    }

    const gl = renderer.getContext();
    let isSoftwareGl = false;
    try {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      const rendererStr = dbg
        ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "")
        : String(gl.getParameter(gl.RENDERER) || "");
      isSoftwareGl = /swiftshader|llvmpipe|software|mesa/i.test(rendererStr);
    } catch {
      isSoftwareGl = false;
    }

    const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = "twin3d-canvas";
    container.replaceChildren(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f1218);
    scene.fog = new THREE.FogExp2(0x0f1218, 0.022);

    let envTarget: THREE.WebGLRenderTarget | null = null;
    if (!isSoftwareGl) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      envTarget = pmrem.fromScene(roomEnv, 0.04);
      scene.environment = envTarget.texture;
      roomEnv.dispose();
      pmrem.dispose();
    }

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(240, container.clientHeight);
    renderer.setSize(width, height, false);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.2, 160);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 4;
    controls.maxDistance = 46;

    // Industrial studio lighting
    const hemi = new THREE.HemisphereLight(0xcbe2ff, 0x1a1e26, 0.85);
    const keyLight = new THREE.DirectionalLight(0xfff1e0, 1.35);
    keyLight.position.set(12, 18, 10);
    const rimLight = new THREE.DirectionalLight(0x6fb7ff, 0.7);
    rimLight.position.set(-14, 10, -12);
    scene.add(hemi, keyLight, rimLight);

    // Precision factory floor & grid
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80),
      new THREE.MeshStandardMaterial({
        color: 0x12161d,
        metalness: 0.25,
        roughness: 0.82,
      })
    );
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);

    const grid = new THREE.GridHelper(64, 32, 0x2b3344, 0x1c212c);
    grid.position.y = 0.01;
    scene.add(grid);

    // Map dagre 2D coordinates cleanly onto 3D floor coordinates
    const scaleX = 0.0145;
    const scaleZ = 0.0175;
    const centerX = layout.width / 2;
    const centerY = layout.height / 2;

    const rigs: AssetRig[] = [];
    const rigMap = new Map<string, AssetRig>();
    const boundsBox = new THREE.Box3();

    for (const node of layout.nodes) {
      const wx = (node.x + node.width / 2 - centerX) * scaleX;
      const wz = (node.y + node.height / 2 - centerY) * scaleZ;
      const pos = new THREE.Vector3(wx, 0, wz);
      const rig = buildIndustrialAssetRig(node.asset, pos);
      scene.add(rig.group);
      rigs.push(rig);
      rigMap.set(node.id, rig);
      boundsBox.expandByPoint(pos);
    }

    const sceneCenter = new THREE.Vector3();
    if (!boundsBox.isEmpty()) {
      boundsBox.getCenter(sceneCenter);
    }
    const sizeVec = new THREE.Vector3();
    boundsBox.getSize(sizeVec);
    const spanRadius = Math.max(8, Math.hypot(sizeVec.x, sizeVec.z) * 0.72);

    const applyCameraPreset = (preset: CameraPreset) => {
      if (preset === "top") {
        camera.position.set(sceneCenter.x, spanRadius * 1.45, sceneCenter.z + 0.01);
        controls.target.set(sceneCenter.x, 0.6, sceneCenter.z);
      } else if (preset === "focus") {
        const selId = liveStateRef.current.selectedAssetId;
        const selRig = (selId ? rigMap.get(selId) : undefined) ?? rigs[0];
        if (selRig) {
          camera.position.set(selRig.position.x + 3.4, 3.1, selRig.position.z + 4.0);
          controls.target.set(selRig.position.x, 0.9, selRig.position.z);
        }
      } else {
        camera.position.set(
          sceneCenter.x + spanRadius * 0.75,
          spanRadius * 0.68,
          sceneCenter.z + spanRadius * 0.95
        );
        controls.target.set(sceneCenter.x, 0.7, sceneCenter.z);
      }
      controls.update();
    };
    applyCameraPreset("isometric");

    // Causal process pipes + single-draw-call InstancedMesh flow particles
    const pipeTracks: PipeTrack[] = [];
    for (const edge of layout.edges) {
      const srcRig = rigMap.get(edge.source);
      const tgtRig = rigMap.get(edge.target);
      if (!srcRig || !tgtRig) continue;
      const p0 = new THREE.Vector3(srcRig.position.x, 0.62, srcRig.position.z);
      const p3 = new THREE.Vector3(tgtRig.position.x, 0.62, tgtRig.position.z);
      const mid = p0.clone().lerp(p3, 0.5);
      mid.y = 0.24;
      const curve = new THREE.CatmullRomCurve3([p0, mid, p3]);
      const baseMat = new THREE.MeshStandardMaterial({
        color: 0x3b485c,
        emissive: 0x101826,
        emissiveIntensity: 0.35,
        metalness: 0.7,
        roughness: 0.35,
      });
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 0.055, 8, false), baseMat);
      scene.add(tube);
      pipeTracks.push({
        curve,
        sourceId: edge.source,
        targetId: edge.target,
        lag: edge.causalEdge?.lag ?? 1,
        baseMat,
      });
    }

    const particlesPerPipe = 3;
    const totalParticles = Math.max(1, pipeTracks.length * particlesPerPipe);
    const particleGeo = new THREE.SphereGeometry(0.095, 8, 8);
    const particleMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const particleMesh = new THREE.InstancedMesh(particleGeo, particleMat, totalParticles);
    particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(particleMesh);

    const dummy = new THREE.Object3D();
    const tmpPoint = new THREE.Vector3();
    const tmpColor = new THREE.Color();
    const colorCausal = new THREE.Color(0x5ec8ff);
    const colorFault = new THREE.Color(0xf08c3a);
    const colorOk = new THREE.Color(0x52c490);
    const colorIdle = new THREE.Color(0x64748b);

    // Raycasting for clicking 3D assets
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onPointerDown = (ev: PointerEvent) => {
      downX = ev.clientX;
      downY = ev.clientY;
    };
    const onPointerUp = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(
        rigs.map((r) => r.group),
        true
      );
      const hitAssetId = hits.find((h) => typeof h.object.userData.assetId === "string")?.object
        .userData.assetId as string | undefined;
      if (hitAssetId) {
        onSelectAssetRef.current(hitAssetId);
      }
    };

    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      setWebglError("WebGL graphics context was lost. Switch to 2D P&ID or reload 3D view.");
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);

    const resizeObserver = new ResizeObserver(() => {
      const nextW = Math.max(240, container.clientWidth);
      const nextH = Math.max(220, container.clientHeight);
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setSize(nextW, nextH, false);
    });
    resizeObserver.observe(container);

    let lastPresetSeq = cameraPresetRef.current.seq;
    let rafId = 0;
    let softTimerId = 0;
    let disposed = false;
    let lastTime = performance.now();
    let elapsed = 0;

    const scheduleNextFrame = () => {
      if (disposed) return;
      if (isSoftwareGl) {
        softTimerId = window.setTimeout(() => {
          if (!disposed) {
            rafId = window.requestAnimationFrame(animate);
          }
        }, 160);
      } else {
        rafId = window.requestAnimationFrame(animate);
      }
    };

    const animate = (now: number) => {
      if (disposed) return;
      const dtMs = now - lastTime;
      const dt = Math.min(0.18, Math.max(0.001, dtMs / 1000));
      lastTime = now;
      elapsed += dt;

      if (cameraPresetRef.current.seq !== lastPresetSeq) {
        lastPresetSeq = cameraPresetRef.current.seq;
        applyCameraPreset(cameraPresetRef.current.preset);
      }

      const st = liveStateRef.current;
      const hasAnyInterventions = Object.keys(st.interventions).length > 0;

      for (const rig of rigs) {
        const aid = rig.asset.id;
        const factual = st.factualValues[aid] ?? rig.asset.nominal_value;
        const live = st.interventions[aid] ?? st.predictedState[aid] ?? factual;
        const n = normVal(rig.asset, live);
        const z = Math.abs(st.zScores[aid] ?? 0);
        const isOver =
          (rig.asset.bounds.danger_above !== null && live >= rig.asset.bounds.danger_above) ||
          (rig.asset.bounds.danger_below !== null && live <= rig.asset.bounds.danger_below);
        const isRoot = st.rootCauseIds.has(aid);
        const isSelected = st.selectedAssetId === aid;

        // Beacon & CBF Halo coloring
        const margin = st.cbfMarginByAsset[aid];
        const haloColor =
          isOver || isRoot
            ? colorFault
            : margin !== undefined && margin < 0.08
              ? colorFault
              : isSelected
                ? colorCausal
                : colorOk;

        rig.beaconMat.color.copy(haloColor);
        rig.beaconMat.emissive.copy(haloColor);
        rig.beaconMat.emissiveIntensity = isOver || isRoot ? 1.4 + 0.4 * Math.sin(elapsed * 6) : 0.75;

        rig.haloMesh.visible = st.showHalos;
        rig.haloMat.color.copy(haloColor);
        rig.haloMat.opacity = isSelected ? 0.78 : isOver || isRoot ? 0.65 : 0.32;
        const haloScale = isSelected ? 1.15 : isOver || isRoot ? 1.08 + 0.06 * Math.sin(elapsed * 5) : 1.0;
        rig.haloMesh.scale.set(haloScale, haloScale, 1);

        // Counterfactual wireframe ghost overlay when What-If sliders are active
        const span = Math.max(1e-6, rig.asset.bounds.max - rig.asset.bounds.min);
        const isRippled = hasAnyInterventions && Math.abs(live - factual) / span >= 0.015;
        rig.ghostGroup.visible = st.showGhost && isRippled;
        if (rig.ghostGroup.visible) {
          rig.ghostGroup.position.y = 0.08 * Math.sin(elapsed * 3);
        }

        // Smooth mechanical articulation via THREE.MathUtils.damp
        if (rig.rotator) {
          if (rig.asset.asset_type === "pump" || rig.asset.asset_type === "feed_drive") {
            rig.rotator.rotation.x += dt * (1.5 + n * 5.0);
          } else if (rig.asset.asset_type === "valve") {
            rig.rotator.rotation.y = THREE.MathUtils.damp(
              rig.rotator.rotation.y,
              n * Math.PI * 1.5,
              5,
              dt
            );
          } else {
            rig.rotator.rotation.z = THREE.MathUtils.damp(
              rig.rotator.rotation.z,
              (0.5 - n) * 2.2,
              6,
              dt
            );
          }
        }

        if (rig.robotRig) {
          const speedOverride = st.predictedState["Cycle_Speed_Override"] ?? 75;
          const torque = st.predictedState["Joint3_Motor_Torque"] ?? live;
          const j3Temp = st.predictedState["Joint3_Temp"] ?? 56;
          const airPsi = st.predictedState["Gripper_Air_Pressure"] ?? 6.2;
          const speedFactor = THREE.MathUtils.clamp(speedOverride / 75, 0.35, 1.8);
          const torqueNorm = THREE.MathUtils.clamp((torque - 35) / 145, 0, 1);

          const targetYaw = Math.sin(elapsed * 0.85 * speedFactor) * 0.72;
          const targetShoulder = -0.22 + Math.sin(elapsed * 1.1 * speedFactor) * 0.28;
          const targetElbow = -0.35 - torqueNorm * 0.55 + Math.cos(elapsed * 1.1 * speedFactor) * 0.18;
          const targetWrist = Math.sin(elapsed * 1.5 * speedFactor) * 0.35;
          const jawSpread = THREE.MathUtils.clamp((airPsi - 3.0) / 5.5, 0.04, 0.16);

          rig.robotRig.baseYaw.rotation.y = THREE.MathUtils.damp(
            rig.robotRig.baseYaw.rotation.y,
            targetYaw,
            6,
            dt
          );
          rig.robotRig.shoulder.rotation.z = THREE.MathUtils.damp(
            rig.robotRig.shoulder.rotation.z,
            targetShoulder,
            6,
            dt
          );
          rig.robotRig.elbowJ3.rotation.z = THREE.MathUtils.damp(
            rig.robotRig.elbowJ3.rotation.z,
            targetElbow,
            6,
            dt
          );
          rig.robotRig.wrist.rotation.z = THREE.MathUtils.damp(
            rig.robotRig.wrist.rotation.z,
            targetWrist,
            6,
            dt
          );
          rig.robotRig.jawLeft.position.y = THREE.MathUtils.damp(
            rig.robotRig.jawLeft.position.y,
            jawSpread,
            8,
            dt
          );
          rig.robotRig.jawRight.position.y = THREE.MathUtils.damp(
            rig.robotRig.jawRight.position.y,
            -jawSpread,
            8,
            dt
          );

          const heat = THREE.MathUtils.clamp((j3Temp - 55) / 45, 0, 1);
          rig.robotRig.j3HousingMat.emissive.setRGB(heat * 0.95, heat * 0.32, 0.05);
          rig.robotRig.j3HousingMat.emissiveIntensity = 0.25 + heat * 1.35 + (z >= 2 ? 0.3 : 0);
        }
      }

      // Single-draw-call InstancedMesh lag-paced pipe flow particles
      let pIdx = 0;
      for (const track of pipeTracks) {
        const isFaultPipe =
          st.baselineRisk >= 0.2 &&
          (st.rootCauseIds.has(track.sourceId) || Math.abs(st.zScores[track.sourceId] ?? 0) >= 1.8);
        const speed = track.lag <= 0 ? 0.58 : track.lag === 1 ? 0.34 : 0.2;
        track.baseMat.emissive.copy(isFaultPipe ? colorFault : colorIdle);
        track.baseMat.emissiveIntensity = isFaultPipe ? 0.45 : 0.14;
        tmpColor.copy(isFaultPipe ? colorFault : colorCausal);

        for (let k = 0; k < particlesPerPipe; k++) {
          const t = (elapsed * speed + k / particlesPerPipe) % 1;
          track.curve.getPointAt(t, tmpPoint);
          dummy.position.copy(tmpPoint);
          dummy.scale.setScalar(isFaultPipe ? 1.15 : 0.9);
          dummy.updateMatrix();
          particleMesh.setMatrixAt(pIdx, dummy.matrix);
          particleMesh.setColorAt(pIdx, tmpColor);
          pIdx += 1;
        }
      }
      particleMesh.instanceMatrix.needsUpdate = true;
      if (particleMesh.instanceColor) particleMesh.instanceColor.needsUpdate = true;

      controls.update();
      renderer.render(scene, camera);
      scheduleNextFrame();
    };

    rafId = window.requestAnimationFrame(animate);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      if (softTimerId) window.clearTimeout(softTimerId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      disposeThreeScene({ scene, renderer, envTarget, controls });
      container.replaceChildren();
    };
  }, [layout, webglError]);

  if (webglError) {
    return (
      <section className="twin3d-shell" aria-label="3D Physical Twin fallback">
        <div className="twin3d-fallback">
          <div className="twin3d-fallback__card">
            <h3>3D WebGL View Unavailable</h3>
            <p className="label-muted">{webglError}</p>
            <div className="app-topbar__group">
              <button type="button" className="btn btn--primary btn--sm" onClick={onFallbackTo2D}>
                Switch to 2D P&amp;ID Schematic
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className="twin3d-shell"
      aria-label={`3D physical twin for ${manifest.factory_name}`}
    >
      <div ref={containerRef} className="twin3d-canvas" />

      <div className="canvas-bottom-bar twin3d-dock" role="toolbar" aria-label="3D view and camera controls">
        {onChangeViewMode ? (
          <div className="segmented hud-glass" role="group" aria-label="View mode">
            <button
              type="button"
              className="segmented__btn"
              aria-pressed={viewMode === "schematic"}
              onClick={() => onChangeViewMode("schematic")}
            >
              2D P&amp;ID
            </button>
            <button
              type="button"
              className="segmented__btn"
              aria-pressed={viewMode === "3d"}
              onClick={() => onChangeViewMode("3d")}
            >
              3D Twin
            </button>
            <button
              type="button"
              className="segmented__btn"
              aria-pressed={viewMode === "table"}
              onClick={() => onChangeViewMode("table")}
            >
              Table
            </button>
          </div>
        ) : (
          <span />
        )}

        <div className="hud-zoom-controls hud-glass" role="group" aria-label="3D camera controls">
          {dockCollapsed ? (
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => setDockCollapsed(false)}
            >
              Camera
            </button>
          ) : (
            <>
              <div className="segmented" role="group" aria-label="Camera preset">
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={cameraPreset === "isometric"}
                  onClick={() => triggerPreset("isometric")}
                >
                  Isometric
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={cameraPreset === "top"}
                  onClick={() => triggerPreset("top")}
                >
                  Top
                </button>
                <button
                  type="button"
                  className="segmented__btn"
                  aria-pressed={cameraPreset === "focus"}
                  onClick={() => triggerPreset("focus")}
                >
                  Focus
                </button>
              </div>
              <button
                type="button"
                className={`btn btn--sm ${showHalos ? "btn--secondary" : ""}`}
                aria-pressed={showHalos}
                onClick={() => setShowHalos((p) => !p)}
              >
                Halos
              </button>
              <button
                type="button"
                className={`btn btn--sm ${showGhost ? "btn--secondary" : ""}`}
                aria-pressed={showGhost}
                onClick={() => setShowGhost((p) => !p)}
              >
                Ghost
              </button>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => setDockCollapsed(true)}
              >
                Hide
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
