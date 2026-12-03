import type * as THREE from "three";

export interface DisposalStats {
  geometries: number;
  materials: number;
  textures: number;
  instancedMeshes: number;
  renderTargets: number;
}

const MATERIAL_TEXTURE_KEYS = [
  "map",
  "alphaMap",
  "aoMap",
  "bumpMap",
  "displacementMap",
  "emissiveMap",
  "envMap",
  "lightMap",
  "metalnessMap",
  "normalMap",
  "roughnessMap",
  "specularMap",
  "clearcoatMap",
  "clearcoatNormalMap",
  "clearcoatRoughnessMap",
  "sheenColorMap",
  "sheenRoughnessMap",
  "transmissionMap",
  "thicknessMap",
] as const;

interface DisposableResource {
  dispose?: () => void;
}

interface TraversableObject {
  geometry?: DisposableResource | null;
  material?: DisposableResource | DisposableResource[] | null;
  isInstancedMesh?: boolean;
  dispose?: () => void;
  traverse?: (cb: (obj: TraversableObject) => void) => void;
}

interface DisposableScene extends TraversableObject {
  environment?: DisposableResource | null;
  background?: unknown;
  clear?: () => void;
}

interface DisposableRenderTarget {
  texture?: DisposableResource | null;
  dispose?: () => void;
}

interface DisposableRenderer {
  renderLists?: { dispose?: () => void };
  dispose?: () => void;
}

interface DisposableControls {
  dispose?: () => void;
}

function collectMaterialTextures(
  mat: Record<string, unknown>,
  disposedTextures: Set<DisposableResource>
): void {
  for (const key of MATERIAL_TEXTURE_KEYS) {
    const candidate = mat[key] as (DisposableResource & { isTexture?: boolean }) | null | undefined;
    if (candidate && typeof candidate.dispose === "function" && !disposedTextures.has(candidate)) {
      disposedTextures.add(candidate);
      candidate.dispose();
    }
  }
}

/**
 * Exhaustively disposes all WebGL geometries, materials, textures, InstancedMesh
 * GPU buffers, LineSegments/GridHelper buffers, PMREM render targets, OrbitControls,
 * and renderer lists on unmount to prevent GPU memory leaks.
 */
export function disposeThreeScene(options: {
  scene: DisposableScene | THREE.Scene;
  renderer: DisposableRenderer | THREE.WebGLRenderer;
  envTarget?: DisposableRenderTarget | THREE.WebGLRenderTarget | null;
  controls?: DisposableControls | null;
}): DisposalStats {
  const { scene, renderer, envTarget, controls } = options;
  const disposedGeometries = new Set<DisposableResource>();
  const disposedMaterials = new Set<DisposableResource>();
  const disposedTextures = new Set<DisposableResource>();
  let instancedMeshes = 0;
  let renderTargets = 0;

  controls?.dispose?.();

  const handleMaterial = (mat: DisposableResource | null | undefined) => {
    if (!mat || disposedMaterials.has(mat)) return;
    disposedMaterials.add(mat);
    collectMaterialTextures(mat as unknown as Record<string, unknown>, disposedTextures);
    mat.dispose?.();
  };

  scene.traverse?.((obj: TraversableObject) => {
    if (obj.geometry && typeof obj.geometry.dispose === "function" && !disposedGeometries.has(obj.geometry)) {
      disposedGeometries.add(obj.geometry);
      obj.geometry.dispose();
    }

    if (obj.material) {
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) {
          handleMaterial(m);
        }
      } else {
        handleMaterial(obj.material);
      }
    }

    // Three.js InstancedMesh holds GPU instanceMatrix & instanceColor attributes
    if (obj.isInstancedMesh && typeof obj.dispose === "function") {
      obj.dispose();
      instancedMeshes += 1;
    }
  });

  if (envTarget) {
    if (envTarget.texture && typeof envTarget.texture.dispose === "function" && !disposedTextures.has(envTarget.texture)) {
      disposedTextures.add(envTarget.texture);
      envTarget.texture.dispose();
    }
    envTarget.dispose?.();
    renderTargets += 1;
  }

  const sceneObj = scene as DisposableScene;
  const envTex = sceneObj.environment as (DisposableResource & { isTexture?: boolean }) | null | undefined;
  if (envTex && typeof envTex.dispose === "function" && !disposedTextures.has(envTex)) {
    disposedTextures.add(envTex);
    envTex.dispose();
  }
  sceneObj.environment = null;

  const bg = sceneObj.background as (DisposableResource & { isTexture?: boolean }) | null | undefined;
  if (bg && bg.isTexture && typeof bg.dispose === "function" && !disposedTextures.has(bg)) {
    disposedTextures.add(bg);
    bg.dispose();
  }
  sceneObj.background = null;

  sceneObj.clear?.();
  renderer.renderLists?.dispose?.();
  renderer.dispose?.();

  return {
    geometries: disposedGeometries.size,
    materials: disposedMaterials.size,
    textures: disposedTextures.size,
    instancedMeshes,
    renderTargets,
  };
}
