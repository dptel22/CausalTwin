import type { IsaGlyphKind } from "../lib/dagLayout";

export interface IsaGlyphProps {
  kind: IsaGlyphKind;
  x?: number;
  y?: number;
}

export function IsaGlyph({ kind, x = 14, y = 14 }: IsaGlyphProps) {
  return (
    <g
      transform={`translate(${x}, ${y})`}
      className="pid-node__glyph"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="square"
      strokeLinejoin="miter"
    >
      {kind === "controller" && (
        <>
          <rect x={1} y={1} width={22} height={22} />
          <line x1={1} y1={12} x2={23} y2={12} />
          <circle cx={12} cy={7} r={2.2} />
        </>
      )}
      {kind === "valve" && (
        <>
          <polygon points="2,6 12,12 2,18" />
          <polygon points="22,6 12,12 22,18" />
          <line x1={12} y1={12} x2={12} y2={3} />
          <line x1={8} y1={3} x2={16} y2={3} />
        </>
      )}
      {kind === "pump" && (
        <>
          <circle cx={12} cy={12} r={9} />
          <polygon points="9,7 19,12 9,17" />
        </>
      )}
      {kind === "vessel" && (
        <>
          <rect x={4} y={2} width={16} height={20} />
          <line x1={4} y1={7} x2={20} y2={7} />
          <line x1={4} y1={17} x2={20} y2={17} />
        </>
      )}
      {kind === "kpi" && (
        <>
          <polygon points="12,2 22,12 12,22 2,12" />
          <circle cx={12} cy={12} r={2.5} />
        </>
      )}
      {kind === "gauge" && (
        <>
          <circle cx={12} cy={12} r={9} />
          <line x1={12} y1={12} x2={17} y2={7} />
        </>
      )}
    </g>
  );
}
