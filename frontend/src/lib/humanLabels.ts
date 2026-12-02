import type { AssetSpec } from "../api/types";

export const ACTIONABLE_DOMAINS = new Set<AssetSpec["domain_type"]>([
  "SOFTWARE_PLC_CONTROL",
  "PROCESS_OPTIMIZATION",
  "HARDWARE_MAINTENANCE",
]);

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
