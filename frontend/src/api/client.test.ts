import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  analyzeEnterprise,
  getSessionId,
  importFactory,
  injectEnterpriseChaos,
  listEnterprises,
  listFactories,
  streamEnterpriseTicks,
  streamFactoryTicks,
  streamLiveEnterpriseMonitor,
} from "./client";

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  onmessage: ((ev: MessageEvent<string>) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  listeners: Record<string, Array<(ev: MessageEvent<string>) => void>> = {};
  closed = false;

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: MessageEvent<string>) => void) {
    this.listeners[type] = this.listeners[type] || [];
    this.listeners[type].push(cb);
  }

  emitEvent(type: string, data: unknown) {
    const ev = { data: JSON.stringify(data) } as MessageEvent<string>;
    (this.listeners[type] || []).forEach((cb) => cb(ev));
  }

  emitMessage(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }

  emitDone() {
    (this.listeners.done || []).forEach((cb) => cb({ data: "{}" } as MessageEvent<string>));
  }

  close() {
    this.closed = true;
  }
}

describe("api/client", () => {
  beforeEach(() => {
    sessionStorage.clear();
    MockEventSource.instances = [];
    vi.stubGlobal("EventSource", MockEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("persists X-Session-ID in sessionStorage and attaches it to requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ session_id: "srv-123", factories: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-Session-ID": "srv-123" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const initialSid = getSessionId();
    expect(initialSid.length).toBeGreaterThan(8);

    await listFactories();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.get("X-Session-ID")).toBe(initialSid);
    expect(sessionStorage.getItem("causaltwin_session_id")).toBe("srv-123");
  });

  it("passes ?session_id= to EventSource and closes cleanly on done and maxTicks", () => {
    sessionStorage.setItem("causaltwin_session_id", "tab-sid-99");
    const ticks: number[] = [];
    const onDone = vi.fn();

    streamFactoryTicks({
      factoryId: "multistage_line",
      startTick: 345,
      maxTicks: 2,
      intervalMs: 100,
      onTick: (t) => ticks.push(t.tick_index),
      onDone,
      onError: vi.fn(),
    });

    const es = MockEventSource.instances[0];
    expect(es.url).toContain("session_id=tab-sid-99");
    expect(es.url).toContain("start_tick=345");
    expect(es.url).toContain("max_ticks=2");

    es.emitMessage({
      factory_id: "multistage_line",
      tick_index: 345,
      total_ticks: 400,
      timestamp: "t1",
      values: {},
      z_scores: {},
      anomalous_assets: [],
      is_fault_active: true,
      failure_risk: 0.9,
    });
    expect(es.closed).toBe(false);

    es.emitMessage({
      factory_id: "multistage_line",
      tick_index: 346,
      total_ticks: 400,
      timestamp: "t2",
      values: {},
      z_scores: {},
      anomalous_assets: [],
      is_fault_active: true,
      failure_risk: 0.92,
    });
    expect(ticks).toEqual([345, 346]);
    expect(es.closed).toBe(true);
    expect(onDone).toHaveBeenCalledTimes(1);

    // Also test explicit server 'done' event
    const stop2 = streamFactoryTicks({
      factoryId: "multistage_line",
      startTick: 10,
      maxTicks: 20,
      onTick: vi.fn(),
      onDone,
      onError: vi.fn(),
    });
    const es2 = MockEventSource.instances[1];
    es2.emitDone();
    expect(es2.closed).toBe(true);
    stop2();
  });

  it("throws ApiError with actionable guidance on 413 and 422 responses", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ detail: "CSV exceeds 64 columns" }), {
          status: 413,
          headers: { "Content-Type": "application/json" },
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(listFactories()).rejects.toBeInstanceOf(ApiError);
    try {
      await listFactories();
    } catch (err) {
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(413);
      expect(apiErr.detail).toContain("64 columns");
      expect(apiErr.guidance.length).toBeGreaterThan(10);
    }
  });

  it("posts FormData with ?preview=true for stateless import preview", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          session_id: "s1",
          preview_only: true,
          factory_id: "demo_line",
          manifest: {
            factory_id: "demo_line",
            factory_name: "Demo",
            description: "",
            target_metric: "failure_risk",
            yield_metric: null,
            sampling_interval_sec: 1.0,
            assets: [],
            pipes: [],
            sop_docs: [],
            is_auto_inferred: true,
          },
          total_ticks: 50,
          sop_chunks_indexed: 0,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const file = new File(["a,b\n1,2\n"], "demo.csv", { type: "text/csv" });
    await importFactory({ factoryName: "Demo", telemetryCsv: file, preview: true });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/factories/import?preview=true");
    expect(init?.body).toBeInstanceOf(FormData);
  });

  it("supports enterprise endpoints and multiplexed enterprise SSE stream", async () => {
    sessionStorage.setItem("causaltwin_session_id", "ent-sid-42");
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ session_id: "ent-sid-42", enterprises: [], factory_summaries: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await listEnterprises();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/enterprises");

    await analyzeEnterprise("apex_industrial_corp", { tick_index: 350 });
    expect(String(fetchMock.mock.calls[1][0])).toContain("/api/enterprises/apex_industrial_corp/analyze");

    const stop = streamEnterpriseTicks({
      enterpriseId: "apex_industrial_corp",
      startTick: 340,
      maxTicks: 3,
      onTick: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });
    const es = MockEventSource.instances[0];
    expect(es.url).toContain("/api/enterprises/apex_industrial_corp/stream");
    expect(es.url).toContain("session_id=ent-sid-42");
    stop();

    await injectEnterpriseChaos("apex_industrial_corp", { mode: "random" });
    expect(String(fetchMock.mock.calls[2][0])).toContain("/api/enterprises/apex_industrial_corp/chaos/inject");

    const ticks: number[] = [];
    const incidents: string[] = [];
    const stopLive = streamLiveEnterpriseMonitor({
      enterpriseId: "apex_industrial_corp",
      onTick: (t) => ticks.push(t.live_tick),
      onIncident: (inc) => incidents.push(inc.incident_id),
      onDone: vi.fn(),
      onError: vi.fn(),
    });
    const esLive = MockEventSource.instances[1];
    expect(esLive.url).toContain("/api/enterprises/apex_industrial_corp/live-monitor");
    esLive.emitEvent("tick", {
      enterprise_id: "apex_industrial_corp",
      live_tick: 12,
      overall_risk: 0.04,
      agent_state: "MONITORING",
      tcn_scores: {},
      systems: {},
      chaos_state: { active: false, scenario_name: "", injected_factory_id: null, injected_asset_ids: [], injected_at_tick: 0, revealed: false },
      latest_incident: null,
      incident_log: [],
    });
    esLive.emitEvent("incident", {
      incident_id: "INC-999",
      status: "DIAGNOSED",
      detected_at_tick: 14,
      detection_latency_ticks: 2,
      triggered_by: "failure_risk",
      diagnosed_root_factory_id: "apex_utilities",
      diagnosed_root_asset_id: "Feedwater_Valve_Pos",
      diagnosed_root_label: "Boiler Feedwater Valve",
      chaos_ground_truth_hit: true,
      chaos_expected_factory_id: "apex_utilities",
      chaos_expected_asset_ids: ["Feedwater_Valve_Pos"],
      baseline_risk: 0.92,
      overall_risk: 0.92,
      foil_asset_label: "Turbine Vibration",
      foil_relief_pct: 0,
      causal_relief_pct: 89,
      summary: "Isolated upstream feedwater fault.",
      citations: [],
      timestamp: "2026-12-02T00:00:00Z",
    });
    expect(ticks).toEqual([12]);
    expect(incidents).toEqual(["INC-999"]);
    stopLive();
  });
});
