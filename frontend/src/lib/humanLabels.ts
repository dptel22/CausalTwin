import type {
  AssetSpec,
  AutonomousIncidentReport,
  BlackboardMessage,
} from "../api/types";

export const ACTIONABLE_DOMAINS = new Set<AssetSpec["domain_type"]>([
  "SOFTWARE_PLC_CONTROL",
  "PROCESS_OPTIMIZATION",
  "HARDWARE_MAINTENANCE",
]);

export const DEFAULT_FACTORY_LABELS: Record<string, string> = {
  apex_utilities: "Power & Steam Utilities",
  skab_water_loop: "Cooling & Water Loop",
  apex_chemical: "Chemical Processing",
  multistage_line: "Assembly & Packaging",
  apex_robotics_cell: "6-Axis Robotics Cell",
  apex_robotics: "6-Axis Robotics Cell",
};

export function formatDomainLabel(domain: AssetSpec["domain_type"] | string): string {
  switch (domain) {
    case "SOFTWARE_PLC_CONTROL":
      return "PLC Control";
    case "PROCESS_OPTIMIZATION":
      return "Process Tuning";
    case "HARDWARE_MAINTENANCE":
      return "Maintenance";
    case "OBSERVABLE_ONLY":
      return "Sensor Only";
    case "TARGET_METRIC":
      return "Failure Risk";
    default:
      return String(domain).replace(/_/g, " ");
  }
}

export function formatDeviationStatus(zScore: number, isOverLimit: boolean): {
  label: string;
  isAbnormal: boolean;
} {
  if (isOverLimit || Math.abs(zScore) >= 3.5) {
    return { label: zScore < 0 ? "Critical low" : "Critical high", isAbnormal: true };
  }
  if (Math.abs(zScore) >= 2.0) {
    return { label: zScore < 0 ? "Low" : "High", isAbnormal: true };
  }
  return { label: "Normal", isAbnormal: false };
}

export function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/danger_above\s*=?\s*/gi, "high limit ")
    .replace(/danger_below\s*=?\s*/gi, "low limit ")
    .trim();
}

export function humanizeFactoryName(
  factoryId: string | null | undefined,
  factoryNames?: Record<string, string>
): string {
  if (!factoryId) return "Plant System";
  if (factoryNames?.[factoryId]) return factoryNames[factoryId];
  if (DEFAULT_FACTORY_LABELS[factoryId]) return DEFAULT_FACTORY_LABELS[factoryId];
  return factoryId
    .replace(/^apex_/, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function humanizeAssetName(assetId: string | null | undefined): string {
  if (!assetId) return "Process Equipment";
  return assetId
    .replace(/_/g, " ")
    .replace(/\bPid\b/gi, "PID")
    .replace(/\bHp\b/gi, "HP")
    .replace(/\bDc\b/gi, "DC")
    .replace(/\bRpm\b/gi, "RPM")
    .replace(/\bLoto\b/gi, "LOTO")
    .trim();
}

export function humanizeEngineeringCopy(
  raw: string,
  factoryNames?: Record<string, string>,
  assetLabels?: Record<string, string>
): string {
  if (!raw) return "";
  let out = stripMarkdownFormatting(raw)
    .replace(
      /\b(apex_utilities|skab_water_loop|apex_chemical|multistage_line|apex_robotics_cell|apex_robotics)\b/g,
      (id) =>
        humanizeFactoryName(
          id === "apex_robotics" ? "apex_robotics_cell" : id,
          factoryNames
        )
    );

  if (assetLabels) {
    const entries = Object.entries(assetLabels).sort((a, b) => b[0].length - a[0].length);
    for (const [id, label] of entries) {
      if (!id.includes("_") && id === label) continue;
      const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`\\b${escaped}\\b`, "g"), label);
    }
  }

  return out
    .replace(/Blackboard wave coordinated \d+ plants[^.]*\.?\s*/gi, "")
    .replace(/\bPART_REPLACED_VERIFIED\b/g, "repair verified")
    .replace(/\bAWAITING_LOTO\b/g, "awaiting lockout sign-off")
    .replace(/\bROUTED_TO_DEPT\b/g, "routed to maintenance")
    .replace(/\bENGINEER_DISPATCHED\b/g, "engineer dispatched")
    .replace(/\bLOTO_SIGNED\b/g, "lockout signed")
    .replace(/\bIN_REPAIR\b/g, "in repair")
    .replace(/\bNOT_REQUIRED\b/g, "not required")
    .replace(/\bSYMPTOM_TRAP\b/g, "passive downstream alarm")
    .replace(/\bOBSERVABLE_ONLY\b/g, "read-only sensor")
    .replace(/\bHARDWARE_MAINTENANCE\b/g, "mechanical maintenance")
    .replace(/\bSOFTWARE_PLC_CONTROL\b/g, "controller setpoint")
    .replace(/\bPROCESS_OPTIMIZATION\b/g, "process control")
    .replace(/\bCONTAINED\b/g, "contained")
    .replace(/\bPENDING\b/g, "pending")
    .replace(/\bDT-CBF certified\b/gi, "Safety-verified")
    .replace(/\bDT-CBF\b/gi, "safety-margin")
    .replace(/\bbounded SLSQP\b/gi, "safe setpoint")
    .replace(/\bSLSQP\b/gi, "safe-setpoint")
    .replace(/\bCausalTCN ONNX\b/gi, "anomaly monitor")
    .replace(/\bcausal_tcn_onnx\b/gi, "anomaly monitor")
    .replace(/\bcausal_tcn\b/gi, "automated risk monitor")
    .replace(/\b([a-z0-9_]+_sop)\.(md|pdf|txt)\b/gi, (m) => humanizeSopDocName(m))
    .replace(/Math Firewall/gi, "Safety verification")
    .replace(/Correlation Foil/gi, "Downstream alarm trap")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function humanizeVerificationStep(toolName: string): string {
  switch (toolName) {
    case "inspect_causal_cascade":
      return "Traced upstream root causes";
    case "query_plant_sops":
    case "search_sop_manuals":
      return "Checked plant operating manuals";
    case "simulate_counterfactual":
      return "Verified safe operating limits";
    case "inspect_firmware_and_plc_diff":
    case "stage_firmware_patch":
      return "Checked controller update status";
    case "route_department_work_order":
      return "Checked maintenance ticket";
    case "analyze_schematic_for_upgrade":
      return "Reviewed plant schematic";
    default:
      return humanizeAssetName(toolName);
  }
}

export function humanizeSopDocName(docName: string): string {
  const cleaned = docName
    .replace(/\.(md|pdf|txt)$/i, "")
    .replace(/_sop$/i, " SOP")
    .replace(/^apex_/i, "")
    .replace(/_/g, " ")
    .trim();
  return cleaned
    .split(/\s+/)
    .map((w) => (w.toUpperCase() === "SOP" || w.toUpperCase() === "LOTO" ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export function humanizeIncidentSummary(
  incident: AutonomousIncidentReport,
  factoryNames?: Record<string, string>
): {
  headline: string;
  explanation: string;
  actionNote: string;
} {
  const plant = humanizeFactoryName(incident.diagnosed_root_factory_id, factoryNames);
  const asset =
    incident.diagnosed_root_label ||
    humanizeAssetName(incident.diagnosed_root_asset_id);
  const riskPct = Math.round(incident.overall_risk * 100);
  const reliefPct = Math.round(incident.causal_relief_pct);
  const foilAsset = incident.foil_asset_label;

  const headline = `Upstream issue in ${plant}: ${asset}`;
  const symptomClause =
    foilAsset && foilAsset.toLowerCase() !== asset.toLowerCase()
      ? ` Downstream alerts on ${foilAsset} are secondary effects of this drift.`
      : "";
  const explanation = `${asset} in ${plant} moved outside its safe operating band (plant risk ${riskPct}%).${symptomClause}`;
  const actionNote =
    reliefPct > 0
      ? `Restoring ${asset} toward its safe setpoint is projected to cut risk by ${reliefPct}%.`
      : `Inspect ${asset} in ${plant} to confirm safe operating limits before making manual adjustments.`;

  return { headline, explanation, actionNote };
}

export function humanizeBlackboardNote(
  msg: BlackboardMessage,
  factoryNames?: Record<string, string>
): {
  route: string;
  detail: string;
} {
  const from = humanizeFactoryName(msg.sender_factory_id, factoryNames);
  const to = msg.target_factory_id
    ? humanizeFactoryName(msg.target_factory_id, factoryNames)
    : null;
  const route = to ? `${from} -> ${to}` : from;
  const clean = humanizeEngineeringCopy(msg.detail, factoryNames);
  return { route, detail: clean };
}

export function humanizeFixSummary(
  raw: string,
  factoryNames?: Record<string, string>
): string {
  return humanizeEngineeringCopy(raw, factoryNames);
}

export function humanizeLotoAssetList(
  awaitingLoto: Record<string, string[]> | undefined,
  factoryNames?: Record<string, string>
): string[] {
  if (!awaitingLoto) return [];
  const items: string[] = [];
  for (const [fid, assets] of Object.entries(awaitingLoto)) {
    const plant = humanizeFactoryName(fid, factoryNames);
    for (const assetId of assets) {
      items.push(`${humanizeAssetName(assetId)} (${plant})`);
    }
  }
  return items;
}
