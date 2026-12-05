import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

export interface WorkspacePanelSizes {
  sidebarWidth: number;
  dockWidth: number;
  trayHeight: number;
}

export const WORKSPACE_LIMITS = {
  sidebar: { min: 220, max: 420, default: 268 },
  dock: { min: 280, max: 520, default: 348 },
  tray: { min: 180, max: 460, default: 264 },
  minCenterWidth: 360,
  keyboardStep: 16,
} as const;

const STORAGE_KEY = "rootline.workspace.panelSizes.v61";

export function clampWorkspaceSizes(
  next: WorkspacePanelSizes,
  viewportWidth: number,
  viewportHeight = 900,
  priority?: "sidebar" | "dock" | "tray"
): WorkspacePanelSizes {
  let sidebarWidth = Math.min(
    WORKSPACE_LIMITS.sidebar.max,
    Math.max(WORKSPACE_LIMITS.sidebar.min, Math.round(next.sidebarWidth))
  );
  let dockWidth = Math.min(
    WORKSPACE_LIMITS.dock.max,
    Math.max(WORKSPACE_LIMITS.dock.min, Math.round(next.dockWidth))
  );
  const maxTrayForViewport = Math.min(
    WORKSPACE_LIMITS.tray.max,
    Math.max(WORKSPACE_LIMITS.tray.min, Math.round(viewportHeight * 0.56))
  );
  const trayHeight = Math.min(
    maxTrayForViewport,
    Math.max(WORKSPACE_LIMITS.tray.min, Math.round(next.trayHeight))
  );

  // Protect the center schematic canvas from collapsing on narrower desktop screens
  const maxCombinedSides = Math.max(
    WORKSPACE_LIMITS.sidebar.min + WORKSPACE_LIMITS.dock.min,
    Math.round(viewportWidth) - WORKSPACE_LIMITS.minCenterWidth
  );

  if (viewportWidth >= 960 && sidebarWidth + dockWidth > maxCombinedSides) {
    if (priority === "sidebar") {
      sidebarWidth = Math.max(
        WORKSPACE_LIMITS.sidebar.min,
        Math.min(sidebarWidth, maxCombinedSides - WORKSPACE_LIMITS.dock.min)
      );
      dockWidth = Math.max(
        WORKSPACE_LIMITS.dock.min,
        Math.min(dockWidth, maxCombinedSides - sidebarWidth)
      );
    } else if (priority === "dock") {
      dockWidth = Math.max(
        WORKSPACE_LIMITS.dock.min,
        Math.min(dockWidth, maxCombinedSides - WORKSPACE_LIMITS.sidebar.min)
      );
      sidebarWidth = Math.max(
        WORKSPACE_LIMITS.sidebar.min,
        Math.min(sidebarWidth, maxCombinedSides - dockWidth)
      );
    } else {
      const overflow = sidebarWidth + dockWidth - maxCombinedSides;
      const trimDock = Math.min(overflow, Math.max(0, dockWidth - WORKSPACE_LIMITS.dock.min));
      dockWidth -= trimDock;
      const remaining = overflow - trimDock;
      if (remaining > 0) {
        sidebarWidth = Math.max(WORKSPACE_LIMITS.sidebar.min, sidebarWidth - remaining);
      }
    }
  }

  return { sidebarWidth, dockWidth, trayHeight };
}

function readStoredSizes(): WorkspacePanelSizes {
  const defaults: WorkspacePanelSizes = {
    sidebarWidth: WORKSPACE_LIMITS.sidebar.default,
    dockWidth: WORKSPACE_LIMITS.dock.default,
    trayHeight: WORKSPACE_LIMITS.tray.default,
  };
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return clampWorkspaceSizes(defaults, window.innerWidth, window.innerHeight);
    const parsed = JSON.parse(raw) as Partial<WorkspacePanelSizes>;
    return clampWorkspaceSizes(
      {
        sidebarWidth: Number.isFinite(parsed.sidebarWidth)
          ? Number(parsed.sidebarWidth)
          : defaults.sidebarWidth,
        dockWidth: Number.isFinite(parsed.dockWidth)
          ? Number(parsed.dockWidth)
          : defaults.dockWidth,
        trayHeight: Number.isFinite(parsed.trayHeight)
          ? Number(parsed.trayHeight)
          : defaults.trayHeight,
      },
      window.innerWidth,
      window.innerHeight
    );
  } catch {
    return clampWorkspaceSizes(defaults, window.innerWidth, window.innerHeight);
  }
}

export type ResizePanelTarget = "sidebar" | "dock" | "tray";

export function useWorkspaceResize() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [sizes, setSizes] = useState<WorkspacePanelSizes>(() => readStoredSizes());
  const sizesRef = useRef<WorkspacePanelSizes>(sizes);
  sizesRef.current = sizes;
  const [activeDrag, setActiveDrag] = useState<ResizePanelTarget | null>(null);
  const rafRef = useRef<number | null>(null);

  const applyCssVars = useCallback((next: WorkspacePanelSizes) => {
    const el = containerRef.current;
    if (!el) return;
    el.style.setProperty("--sidebar-w", `${next.sidebarWidth}px`);
    el.style.setProperty("--dock-w", `${next.dockWidth}px`);
    el.style.setProperty("--tray-h", `${next.trayHeight}px`);
  }, []);

  const persistSizes = useCallback((next: WorkspacePanelSizes) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }, []);

  useEffect(() => {
    applyCssVars(sizes);
  }, [sizes, applyCssVars]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      const clamped = clampWorkspaceSizes(sizesRef.current, window.innerWidth, window.innerHeight);
      if (
        clamped.sidebarWidth !== sizesRef.current.sidebarWidth ||
        clamped.dockWidth !== sizesRef.current.dockWidth ||
        clamped.trayHeight !== sizesRef.current.trayHeight
      ) {
        sizesRef.current = clamped;
        applyCssVars(clamped);
        setSizes(clamped);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyCssVars]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const startResize = useCallback(
    (target: ResizePanelTarget) => (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const handleEl = e.currentTarget;
      handleEl.setPointerCapture(e.pointerId);

      const startX = e.clientX;
      const startY = e.clientY;
      const origin = { ...sizesRef.current };
      let latest = origin;
      setActiveDrag(target);

      const scheduleApply = (next: WorkspacePanelSizes) => {
        latest = next;
        sizesRef.current = next;
        if (rafRef.current !== null) return;
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          applyCssVars(latest);
        });
      };

      const onPointerMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const candidate: WorkspacePanelSizes =
          target === "sidebar"
            ? { ...origin, sidebarWidth: origin.sidebarWidth + dx }
            : target === "dock"
              ? { ...origin, dockWidth: origin.dockWidth - dx }
              : { ...origin, trayHeight: origin.trayHeight - dy };
        const clamped = clampWorkspaceSizes(
          candidate,
          window.innerWidth,
          window.innerHeight,
          target
        );
        scheduleApply(clamped);
      };

      const finish = () => {
        handleEl.removeEventListener("pointermove", onPointerMove);
        handleEl.removeEventListener("pointerup", finish);
        handleEl.removeEventListener("pointercancel", finish);
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        applyCssVars(latest);
        setSizes(latest);
        persistSizes(latest);
        setActiveDrag(null);
      };

      handleEl.addEventListener("pointermove", onPointerMove);
      handleEl.addEventListener("pointerup", finish);
      handleEl.addEventListener("pointercancel", finish);
    },
    [applyCssVars, persistSizes]
  );

  const resetPanel = useCallback(
    (target: ResizePanelTarget) => {
      const candidate: WorkspacePanelSizes = {
        ...sizesRef.current,
        ...(target === "sidebar"
          ? { sidebarWidth: WORKSPACE_LIMITS.sidebar.default }
          : target === "dock"
            ? { dockWidth: WORKSPACE_LIMITS.dock.default }
            : { trayHeight: WORKSPACE_LIMITS.tray.default }),
      };
      const clamped = clampWorkspaceSizes(
        candidate,
        typeof window !== "undefined" ? window.innerWidth : 1440,
        typeof window !== "undefined" ? window.innerHeight : 900,
        target
      );
      sizesRef.current = clamped;
      applyCssVars(clamped);
      setSizes(clamped);
      persistSizes(clamped);
    },
    [applyCssVars, persistSizes]
  );

  const onHandleKeyDown = useCallback(
    (target: ResizePanelTarget) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = WORKSPACE_LIMITS.keyboardStep;
      let delta = 0;
      if (target === "tray") {
        if (e.key === "ArrowUp") delta = step;
        else if (e.key === "ArrowDown") delta = -step;
        else if (e.key === "Home") {
          e.preventDefault();
          resetPanel("tray");
          return;
        }
      } else {
        const sign = target === "sidebar" ? 1 : -1;
        if (e.key === "ArrowRight") delta = step * sign;
        else if (e.key === "ArrowLeft") delta = -step * sign;
        else if (e.key === "Home") {
          e.preventDefault();
          resetPanel(target);
          return;
        }
      }
      if (delta === 0) return;
      e.preventDefault();
      const cur = sizesRef.current;
      const candidate: WorkspacePanelSizes =
        target === "sidebar"
          ? { ...cur, sidebarWidth: cur.sidebarWidth + delta }
          : target === "dock"
            ? { ...cur, dockWidth: cur.dockWidth + delta }
            : { ...cur, trayHeight: cur.trayHeight + delta };
      const clamped = clampWorkspaceSizes(
        candidate,
        window.innerWidth,
        window.innerHeight,
        target
      );
      sizesRef.current = clamped;
      applyCssVars(clamped);
      setSizes(clamped);
      persistSizes(clamped);
    },
    [applyCssVars, persistSizes, resetPanel]
  );

  return {
    containerRef,
    sizes,
    activeDrag,
    startResize,
    resetPanel,
    onHandleKeyDown,
  };
}
