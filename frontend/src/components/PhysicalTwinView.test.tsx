import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { PhysicalTwinView, PhysicalTwinViewSwitcher, type PhysicalTwinViewMode } from "./PhysicalTwinView";

vi.mock("./PhysicalTwin3DCanvas", async (importOriginal) => ({
  ...await importOriginal<typeof import("./PhysicalTwin3DCanvas")>(),
  PhysicalTwin3DCanvas: () => <div>3D canvas</div>,
}));

describe("PhysicalTwinView", () => {
  it("defaults to the 2D P&ID and switches between 3D and table", async () => {
    function Harness() {
      const [mode, setMode] = React.useState<PhysicalTwinViewMode>("pid");
      return <>
        <PhysicalTwinViewSwitcher mode={mode} onModeChange={setMode} />
        <PhysicalTwinView mode={mode} schematic={<div>2D schematic</div>} table={<div>Asset table</div>} />
      </>;
    }
    render(<Harness />);

    expect(screen.getByRole("button", { name: "2D P&ID" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("2D schematic")).toBeInTheDocument();
    expect(screen.queryByText("3D canvas")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "3D Twin" }));
    expect(await screen.findByText("3D canvas")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.getByText("Asset table")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Table" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the WebGL fallback state when the 3D canvas cannot initialize", async () => {
    const { WebGLFallback } = await import("./PhysicalTwin3DCanvas");
    const onFallbackTo2D = vi.fn();
    render(<WebGLFallback onFallbackTo2D={onFallbackTo2D} />);
    expect(await screen.findByRole("status")).toHaveTextContent(/WebGL is unavailable/i);
    fireEvent.click(screen.getByRole("button", { name: "Return to 2D P&ID" }));
    expect(onFallbackTo2D).toHaveBeenCalledOnce();
  });
});
