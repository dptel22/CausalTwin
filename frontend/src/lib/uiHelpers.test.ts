import { describe, expect, it } from "vitest";
import {
  humanizeAssetName,
  humanizeEngineeringCopy,
  humanizeFactoryName,
  humanizeFixSummary,
  humanizeIncidentSummary,
  humanizeLotoAssetList,
} from "./humanLabels";
import { disposeThreeScene } from "./threeDispose";

describe("threeDispose & humanLabels unit verification", () => {
  it("disposes Mesh, InstancedMesh, LineSegments/GridHelper, textures, envTarget, controls, and renderer once without double-dispose", () => {
    const counts = {
      sharedGeo: 0,
      lineGeo: 0,
      instGeo: 0,
      sharedMat: 0,
      lineMat: 0,
      instMat: 0,
      mapTex: 0,
      envTex: 0,
      instMesh: 0,
      envTarget: 0,
      controls: 0,
      renderLists: 0,
      renderer: 0,
      sceneClear: 0,
    };

    const sharedGeo = { dispose: () => { counts.sharedGeo += 1; } };
    const lineGeo = { dispose: () => { counts.lineGeo += 1; } };
    const instGeo = { dispose: () => { counts.instGeo += 1; } };
    const mapTex = { isTexture: true, dispose: () => { counts.mapTex += 1; } };
    const envTex = { isTexture: true, dispose: () => { counts.envTex += 1; } };

    const sharedMat = {
      map: mapTex,
      dispose: () => { counts.sharedMat += 1; },
    };
    const lineMat = { dispose: () => { counts.lineMat += 1; } };
    const instMat = { dispose: () => { counts.instMat += 1; } };

    const objects = [
      { geometry: sharedGeo, material: sharedMat },
      { geometry: sharedGeo, material: [sharedMat, lineMat] },
      { geometry: lineGeo, material: lineMat },
      {
        geometry: instGeo,
        material: instMat,
        isInstancedMesh: true,
        dispose: () => { counts.instMesh += 1; },
      },
    ];

    const scene = {
      environment: envTex,
      background: null,
      traverse: (cb: (obj: (typeof objects)[number]) => void) => {
        for (const obj of objects) cb(obj);
      },
      clear: () => { counts.sceneClear += 1; },
    };

    const envTarget = {
      texture: envTex,
      dispose: () => { counts.envTarget += 1; },
    };

    const controls = { dispose: () => { counts.controls += 1; } };
    const renderer = {
      renderLists: { dispose: () => { counts.renderLists += 1; } },
      dispose: () => { counts.renderer += 1; },
    };

    const stats = disposeThreeScene({ scene, renderer, envTarget, controls });

    expect(counts.sharedGeo).toBe(1);
    expect(counts.lineGeo).toBe(1);
    expect(counts.instGeo).toBe(1);
    expect(counts.sharedMat).toBe(1);
    expect(counts.lineMat).toBe(1);
    expect(counts.instMat).toBe(1);
    expect(counts.mapTex).toBe(1);
    expect(counts.envTex).toBe(1);
    expect(counts.instMesh).toBe(1);
    expect(counts.envTarget).toBe(1);
    expect(counts.controls).toBe(1);
    expect(counts.renderLists).toBe(1);
    expect(counts.renderer).toBe(1);
    expect(counts.sceneClear).toBe(1);
    expect(scene.environment).toBeNull();
    expect(stats).toEqual({
      geometries: 3,
      materials: 3,
      textures: 2,
      instancedMeshes: 1,
      renderTargets: 1,
    });
  });

  it("translates raw IDs and academic jargon into plain industrial engineering language", () => {
    expect(humanizeFactoryName("apex_chemical")).toBe("Chemical Processing");
    expect(humanizeFactoryName("skab_water_loop")).toBe("Cooling & Water Loop");
    expect(humanizeAssetName("Reactor_Feed_Temp")).toBe("Reactor Feed Temp");

    const cleaned = humanizeEngineeringCopy(
      "DT-CBF certified SLSQP recourse for apex_chemical using causal_tcn_onnx (SHS shock)"
    );
    expect(cleaned).not.toContain("DT-CBF");
    expect(cleaned).not.toContain("SLSQP");
    expect(cleaned).not.toContain("apex_chemical");
    expect(cleaned).toContain("Chemical Processing");

    const lotoItems = humanizeLotoAssetList({
      apex_robotics_cell: ["Joint3_Motor_Torque"],
    });
    expect(lotoItems).toHaveLength(1);
    expect(lotoItems[0]).toContain("6-Axis Robotics Cell");
    expect(lotoItems[0]).toContain("Joint3 Motor Torque");

    const fixMsg = humanizeFixSummary("Applied DT-CBF SLSQP fix on apex_utilities.");
    expect(fixMsg).toContain("Power & Steam Utilities");
    expect(fixMsg).not.toContain("DT-CBF");

    const incSummary = humanizeIncidentSummary({
      incident_id: "INC-101",
      status: "DIAGNOSED",
      detected_at_tick: 12,
      triggered_by: "causal_tcn_onnx",
      baseline_risk: 0.72,
      overall_risk: 0.72,
      diagnosed_root_factory_id: "apex_chemical",
      diagnosed_root_asset_id: "Reactor_Feed_Temp",
      diagnosed_root_label: "Reactor Feed Temperature",
      foil_asset_label: "Reactor Core Temperature",
      foil_relief_pct: 4,
      causal_relief_pct: 68,
      detection_latency_ticks: 1,
      chaos_ground_truth_hit: true,
      chaos_expected_factory_id: "apex_chemical",
      chaos_expected_asset_ids: ["Reactor_Feed_Temp"],
      summary: "test",
      citations: [],
      timestamp: "2026-12-03T00:00:00Z",
    });
    expect(incSummary.headline).toContain("Reactor Feed Temperature");
    expect(incSummary.headline).toContain("Chemical Processing");
    expect(incSummary.explanation).not.toContain("apex_chemical");
  });
});
