import { lazy, Suspense, type ReactNode } from "react";

const PhysicalTwin3DCanvas = lazy(() => import("./PhysicalTwin3DCanvas").then((module) => ({
  default: module.PhysicalTwin3DCanvas,
})));

export type PhysicalTwinViewMode = "pid" | "3d" | "table";
type ViewMode = PhysicalTwinViewMode;

interface PhysicalTwinViewProps {
  schematic: ReactNode;
  table: ReactNode;
  telemetry?: Record<string, number>;
  mode?: ViewMode;
  onModeChange?: (mode: ViewMode) => void;
}

export function PhysicalTwinView({ schematic, table, telemetry, mode = "pid", onModeChange }: PhysicalTwinViewProps) {
  return (
    <div className="physical-twin-view" data-view={mode}>
      <div className="physical-twin-view__content">
        {mode === "pid" ? schematic : mode === "table" ? table : (
          <Suspense fallback={<div className="physical-twin-view__loading" role="status">Loading 3D twin…</div>}>
            <PhysicalTwin3DCanvas telemetry={telemetry} onFallbackTo2D={() => onModeChange?.("pid")} />
          </Suspense>
        )}
      </div>
    </div>
  );
}

export function PhysicalTwinViewSwitcher({ mode, onModeChange }: { mode: ViewMode; onModeChange: (mode: ViewMode) => void }) {
  const choices: Array<{ value: ViewMode; label: string }> = [
    { value: "pid", label: "2D P&ID" },
    { value: "3d", label: "3D Twin" },
    { value: "table", label: "Table" },
  ];

  return (
    <div className="segmented physical-twin-view__switcher" role="group" aria-label="View mode">
      {choices.map((choice) => (
        <button key={choice.value} type="button" className="segmented__btn" aria-pressed={mode === choice.value} onClick={() => onModeChange(choice.value)}>
          {choice.label}
        </button>
      ))}
    </div>
  );
}
