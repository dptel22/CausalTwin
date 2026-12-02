import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

interface PhysicalTwin3DCanvasProps {
  telemetry?: Record<string, number>;
  onFallbackTo2D?: () => void;
}

function disposeObject(root: THREE.Object3D) {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

export function WebGLFallback({ onFallbackTo2D }: { onFallbackTo2D?: () => void }) {
  return (
    <div className="physical-twin-3d__fallback" role="status">
      WebGL is unavailable. Showing the 2D P&amp;ID view.
      {onFallbackTo2D && <button type="button" className="btn btn--sm" onClick={onFallbackTo2D}>Return to 2D P&amp;ID</button>}
    </div>
  );
}

export function PhysicalTwin3DCanvas({ telemetry = {}, onFallbackTo2D }: PhysicalTwin3DCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    setWebglUnavailable(false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(host.clientWidth || 800, host.clientHeight || 500);
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#10191b");
    const camera = new THREE.PerspectiveCamera(42, 1.6, 0.1, 100);
    camera.position.set(5, 4, 8);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    scene.add(new THREE.HemisphereLight(0xb9e6eb, 0x182022, 2.2));
    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(4, 8, 5);
    scene.add(key);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 14),
      new THREE.MeshStandardMaterial({ color: 0x172326, roughness: 0.9 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.35;
    scene.add(floor);

    const loadedRoots: THREE.Object3D[] = [];
    let disposed = false;
    const fallbackGroup = new THREE.Group();
    const robotBase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.65, 0.35, 24),
      new THREE.MeshStandardMaterial({ color: 0x4cb9c7, metalness: 0.55, roughness: 0.32 })
    );
    robotBase.position.set(-1.5, -0.15, 0);
    fallbackGroup.add(robotBase);
    const tank = new THREE.Mesh(
      new THREE.CylinderGeometry(0.65, 0.65, 2, 32),
      new THREE.MeshStandardMaterial({ color: 0x8bb6b8, metalness: 0.45, roughness: 0.4 })
    );
    tank.position.set(2, 0.65, 0);
    fallbackGroup.add(tank);
    scene.add(fallbackGroup);

    const loader = new GLTFLoader();
    for (const [path, position, scale] of [
      ["/models/apex6_robot.glb", new THREE.Vector3(-1.5, 0, 0), 1.2],
      ["/models/water-tank.glb", new THREE.Vector3(2, 0, 0), 0.7],
    ] as const) {
      loader.load(path, ({ scene: model }) => {
        if (disposed) {
          disposeObject(model);
          return;
        }
        model.position.copy(position);
        model.scale.setScalar(scale);
        scene.add(model);
        loadedRoots.push(model);
        fallbackGroup.visible = false;
      });
    }

    const particleGeometry = new THREE.SphereGeometry(0.055, 8, 6);
    const particleMaterial = new THREE.MeshBasicMaterial({ color: 0x58d8e8 });
    const particles = new THREE.InstancedMesh(particleGeometry, particleMaterial, 24);
    const transform = new THREE.Object3D();
    for (let i = 0; i < particles.count; i += 1) {
      transform.position.set(-2.8 + i * 0.24, -0.12, 1.25);
      transform.updateMatrix();
      particles.setMatrixAt(i, transform.matrix);
    }
    scene.add(particles);

    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(0.9, 0.035, 8, 48),
      new THREE.MeshBasicMaterial({ color: 0x54d2de, transparent: true, opacity: 0.48 })
    );
    halo.rotation.x = Math.PI / 2;
    halo.position.set(-1.5, -0.1, 0);
    scene.add(halo);

    const ghost = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.65, 0.35, 24),
      new THREE.MeshBasicMaterial({ color: 0x47d8ef, wireframe: true, transparent: true, opacity: 0.72 })
    );
    ghost.position.set(-0.2, -0.15, -1.3);
    scene.add(ghost);

    const resize = () => {
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resize();

    let frame = 0;
    let elapsed = 0;
    let previous = performance.now();
    const animate = (now: number) => {
      frame = 0;
      elapsed += Math.min((now - previous) / 1000, 0.05);
      previous = now;
      const speed = telemetryRef.current.Cycle_Speed_Override ?? 50;
      particles.position.x = Math.sin(elapsed * Math.max(0.1, speed / 50)) * 0.15;
      halo.material.opacity = 0.35 + (Math.sin(elapsed * 2) + 1) * 0.08;
      ghost.position.y = -0.15 + Math.sin(elapsed) * 0.08;
      controls.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(animate);
    };
    const visibilityObserver = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && frame === 0) {
        previous = performance.now();
        frame = requestAnimationFrame(animate);
      } else if (!entry.isIntersecting && frame !== 0) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    });
    visibilityObserver.observe(host);

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      visibilityObserver.disconnect();
      resizeObserver.disconnect();
      controls.dispose();
      for (const root of [scene, ...loadedRoots]) disposeObject(root);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  if (webglUnavailable) {
    return <WebGLFallback onFallbackTo2D={onFallbackTo2D} />;
  }
  return <div ref={hostRef} className="physical-twin-3d" role="img" aria-label="Interactive 3D factory twin" />;
}
