// Dev-only WebSocket client that lets the MCP server (packages/mcp-server) drive the running game.
// Protocol: server → game {id, method, params}; game → server {id, result} | {id, error}.
// The game also sends {hello: {...}} on connect.

export type BridgeHandler = (params: any) => unknown | Promise<unknown>;

export const DEV_BRIDGE_PORT = 5199;

export class DevBridge {
  private ws?: WebSocket;
  private handlers = new Map<string, BridgeHandler>();
  private retry = 0;
  private stopped = false;
  connected = false;

  constructor(
    private info: Record<string, unknown>,
    private url = `ws://localhost:${DEV_BRIDGE_PORT}`,
  ) {}

  on(method: string, handler: BridgeHandler) {
    this.handlers.set(method, handler);
    return this;
  }

  start() {
    this.stopped = false;
    this.connect();
    return this;
  }

  stop() {
    this.stopped = true;
    this.ws?.close();
  }

  private connect() {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      return this.scheduleReconnect();
    }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.retry = 0;
      ws.send(JSON.stringify({ hello: { ...this.info, methods: [...this.handlers.keys()] } }));
    };
    ws.onclose = () => {
      this.connected = false;
      this.scheduleReconnect();
    };
    ws.onerror = () => {}; // onclose follows; MCP server not running is the normal case
    ws.onmessage = async (ev) => {
      let msg: { id: number; method: string; params?: unknown };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const h = this.handlers.get(msg.method);
      try {
        if (!h) throw new Error(`Unknown method "${msg.method}". Available: ${[...this.handlers.keys()].join(', ')}`);
        const result = await h(msg.params ?? {});
        ws.send(JSON.stringify({ id: msg.id, result: result ?? null }));
      } catch (e) {
        ws.send(JSON.stringify({ id: msg.id, error: e instanceof Error ? e.message : String(e) }));
      }
    };
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    // Browsers log every failed attempt as a console error, so back off to 10 s while the MCP server is down.
    const delay = Math.min(1000 * 2 ** this.retry++, 10_000);
    setTimeout(() => this.connect(), delay);
  }
}
