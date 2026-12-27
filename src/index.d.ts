import { EventEmitter } from 'node:events';

export interface HopConfig {
  /** Port of the app on this computer. */
  port?: number;
  /** "myapp" or "myapp.example.com". */
  domain?: string;
  /** Who may open it. Default: "code". */
  access?: 'code' | 'ip' | 'ip+code' | 'public';
  /** Extra addresses or ranges, with "ip" or "ip+code". */
  allow?: string[];
  /** The local app itself uses HTTPS. */
  https?: boolean;
  /** Send the public host name to the app instead of localhost. */
  keepHost?: boolean;
  /** Compress text on the way. Default: true. */
  compress?: boolean;
}

export interface TunnelOptions extends HopConfig {
  port: number;
  domain: string;
  /** Code visitors must enter, 6 to 128 characters. Default: a new random one. */
  code?: string;
  /** Default: the server and key saved by `hop connect`. Give both or neither. */
  server?: string;
  key?: string;
  signal?: AbortSignal;
  /** Receives the lines `hop start` would print, including the first ones. */
  log?: (line: string) => void;
}

export interface Tunnel extends EventEmitter {
  readonly url: string;
  readonly subdomain: string;
  /** The local address, like "http://localhost:3000". */
  readonly target: string;
  /** What visitors must enter, or null. */
  readonly code: string | null;
  /** Resolves when the tunnel is over, with the reason unless it was closed on purpose. */
  readonly closed: Promise<Error | undefined>;
  close(): Promise<void>;
  on(event: 'connected', listener: (url: string) => void): this;
  on(event: 'reconnecting', listener: () => void): this;
  on(event: 'log', listener: (line: string) => void): this;
  on(event: 'close', listener: (error?: Error) => void): this;
}

export function startTunnel(options: TunnelOptions): Promise<Tunnel>;
/** Reads hop.config from a folder (default: the current one). {} if there is none. */
export function loadConfig(dir?: string): HopConfig;
