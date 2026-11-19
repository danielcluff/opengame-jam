// WebSocket hub the running game (dev build) connects to. See packages/engine/src/devbridge.ts.

import { WebSocketServer, type WebSocket } from 'ws';

export interface GameInfo {
  app?: string;
  zone?: string;
  backend?: string;
  methods?: string[];
  connectedAt: string;
}

export class GameBridge {
  private socket?: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  info?: GameInfo;
  /** Set when the port could not be bound (e.g. another MCP server instance owns it). */
  unavailable?: string;

  readonly port: number;

  constructor(port: number) {
    this.port = port;
    const wss = new WebSocketServer({ port, host: '127.0.0.1' });
    wss.on('error', (e: NodeJS.ErrnoException) => {
      this.unavailable =
        e.code === 'EADDRINUSE'
          ? `port ${port} is already in use (another game MCP server is probably running), live tools are disabled in this instance`
          : `bridge error: ${e.message}`;
      log(this.unavailable);
    });
    wss.on('connection', (ws) => {
      // Latest connection wins (page reloads reconnect).
      this.socket?.close();
      this.socket = ws;
      ws.on('message', (raw) => this.onMessage(String(raw)));
      ws.on('close', () => {
        if (this.socket === ws) {
          this.socket = undefined;
          this.info = undefined;
        }
      });
    });
  }

  get connected() {
    return this.socket?.readyState === 1;
  }

  call<T = unknown>(method: string, params: unknown = {}, timeoutMs = 10_000): Promise<T> {
    if (this.unavailable) return Promise.reject(new Error(this.unavailable));
    if (!this.connected) {
      return Promise.reject(
        new Error(`Game not connected. Start it with \`pnpm dev\` and open http://localhost:5173 (the HUD shows "mcp connected").`),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Game did not answer "${method}" within ${timeoutMs} ms (is the tab in the background?)`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.socket!.send(JSON.stringify({ id, method, params }));
    });
  }

  private onMessage(raw: string) {
    let msg: { id?: number; result?: unknown; error?: string; hello?: Omit<GameInfo, 'connectedAt'> };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.hello) {
      this.info = { ...msg.hello, connectedAt: new Date().toISOString() };
      log(`game connected: ${JSON.stringify(this.info)}`);
      return;
    }
    const p = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
    if (!p) return;
    this.pending.delete(msg.id!);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error));
    else p.resolve(msg.result);
  }
}

/** stdout belongs to the MCP protocol; log to stderr. */
export function log(...args: unknown[]) {
  console.error('[game-mcp]', ...args);
}
