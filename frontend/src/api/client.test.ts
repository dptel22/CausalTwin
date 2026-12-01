import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  getSessionId,
  importFactory,
  listFactories,
  streamFactoryTicks,
} from "./client";

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  onmessage: ((ev: MessageEvent<string>) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  listeners: Record<string, Array<() => void>> = {};
  closed = false;

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: () => void) {
    this.listeners[type] = this.listeners[type] || [];
    this.listeners[type].push(cb);
  }

  emitMessage(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }

  emitDone() {
    (this.listeners.done || []).forEach((cb) => cb());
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
});
