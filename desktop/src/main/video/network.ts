/**
 * Multi-node HTTP client for video components.
 *
 * A component host can resolve to several machines with very different health
 * and bandwidth. This client probes every address per (host, scheme), keeps a
 * healthy pool per port, and hands each new connection a different address so
 * parallel Range requests actually land on different machines. The request URL
 * is never rewritten to an IP, which preserves Host, TLS SNI and certificate
 * validation.
 */

import { resolve4 } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import type { ClientRequestArgs, IncomingHttpHeaders, IncomingMessage } from "node:http";
import { Readable, type Duplex } from "node:stream";
import * as tls from "node:tls";
import { hostPortOf } from "./urls";
import type { VideoLogger } from "./types";

const PROBE_TIMEOUT_MS = 2_500;
const DIAL_TIMEOUT_MS = 4_000;
const RESPONSE_TIMEOUT_MS = 60_000;
export const MAX_REDIRECTS = 5;

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Readable;
  url: string;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** `manual` treats a 3xx as a failed probe instead of following it. */
  redirect?: "follow" | "manual";
  /** Probe requests pin one address; normal downloads use {@link ComponentNetwork}. */
  agentOverride?: http.Agent;
}

export type LookupHost = (hostname: string) => Promise<string[]>;

type ConnectionCallback = (error: Error | null, stream: Duplex) => void;

function onceCallback(callback?: ConnectionCallback): { done: ConnectionCallback; failed: (error: Error) => void } {
  let called = false;
  const done: ConnectionCallback = (error, stream) => {
    if (called) return;
    called = true;
    callback?.(error, stream);
  };
  return { done, failed: (error) => done(error, null as unknown as Duplex) };
}

class PinnedHttpAgent extends http.Agent {
  private readonly ip: string;

  constructor(ip: string) {
    super({ keepAlive: false });
    this.ip = ip;
  }

  override createConnection(options: ClientRequestArgs, callback?: ConnectionCallback): Duplex {
    const { done, failed } = onceCallback(callback);
    const socket = net.createConnection(
      { ...options, host: this.ip, port: Number(options.port ?? 80), timeout: DIAL_TIMEOUT_MS },
      () => done(null, socket),
    );
    socket.once("error", failed);
    return socket;
  }
}

class PinnedHttpsAgent extends https.Agent {
  private readonly ip: string;
  private readonly servername: string;

  constructor(ip: string, servername: string) {
    super({ keepAlive: false });
    this.ip = ip;
    this.servername = servername;
  }

  override createConnection(options: ClientRequestArgs, callback?: ConnectionCallback): Duplex {
    const { done, failed } = onceCallback(callback);
    const socket = tls.connect(
      {
        ...(options as tls.ConnectionOptions),
        host: this.ip,
        port: Number(options.port ?? 443),
        servername: this.servername,
        timeout: DIAL_TIMEOUT_MS,
      },
      () => done(null, socket),
    );
    socket.once("error", failed);
    return socket;
  }
}

function newAgent(url: URL, ip?: string): http.Agent {
  if (!ip) {
    return url.protocol === "https:" ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
  }
  return url.protocol === "https:"
    ? new PinnedHttpsAgent(ip, url.hostname)
    : new PinnedHttpAgent(ip);
}

/** Build an agent pinned to one resolved address while keeping Host/SNI intact. */
export function agentForIP(urlText: string, ip: string): http.Agent {
  return newAgent(new URL(urlText), ip);
}

export function headerValue(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name.toLowerCase()];
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? "";
  return "";
}

export async function drain(response: RawResponse): Promise<void> {
  await new Promise<void>((resolve) => {
    response.body.once("end", resolve);
    response.body.once("error", resolve);
    response.body.resume();
  });
}

async function openOnce(urlText: string, options: RequestOptions, network?: ComponentNetwork): Promise<RawResponse> {
  const url = new URL(urlText);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`unsupported URL scheme: ${url.protocol}`);
  }
  const headers: Record<string, string> = { Host: url.host, ...(options.headers ?? {}) };
  const agent = options.agentOverride ?? network?.agentFor(url) ?? newAgent(url);
  const requestFn = url.protocol === "https:" ? https.request : http.request;
  return new Promise<RawResponse>((resolve, reject) => {
    const req = requestFn(
      url,
      {
        method: options.method ?? "GET",
        headers,
        agent,
        timeout: options.timeoutMs ?? RESPONSE_TIMEOUT_MS,
      },
      (res: IncomingMessage) => {
        res.setTimeout(options.timeoutMs ?? RESPONSE_TIMEOUT_MS, () => {
          res.destroy(new Error(`response timeout: ${urlText}`));
        });
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res as unknown as Readable,
          url: urlText,
        });
      },
    );
    req.once("timeout", () => req.destroy(new Error(`request timeout: ${urlText}`)));
    req.once("error", reject);
    req.end();
  });
}

export async function requestWithRedirects(
  url: string,
  options: RequestOptions = {},
  network?: ComponentNetwork,
  depth = 0,
): Promise<RawResponse> {
  const response = await openOnce(url, options, network);
  const redirect = options.redirect ?? "follow";
  if (redirect === "follow" && response.status >= 300 && response.status < 400) {
    const location = headerValue(response.headers, "location");
    await drain(response);
    if (!location || depth >= MAX_REDIRECTS) {
      throw new Error(`too many or invalid redirects: ${url}`);
    }
    const destination = new URL(location, url);
    if (new URL(url).protocol === "https:" && destination.protocol !== "https:") {
      throw new Error(`HTTPS downgrade redirect rejected: ${url}`);
    }
    return requestWithRedirects(destination.toString(), options, network, depth + 1);
  }
  return response;
}

export interface ProbeResult {
  ip: string;
  latencyMs: number;
  error?: string;
}

/** Healthy addresses first (fastest first), failed ones kept as a fallback tail. */
export function orderedComponentIPs(addresses: string[], results: Map<string, ProbeResult>): string[] {
  const healthy = addresses
    .filter((ip) => !results.get(ip)?.error)
    .sort((a, b) => (results.get(a)?.latencyMs ?? 0) - (results.get(b)?.latencyMs ?? 0));
  const failed = addresses.filter((ip) => results.get(ip)?.error);
  return [...healthy, ...failed];
}

async function probeOne(sample: string, ip: string): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const response = await requestWithRedirects(sample, {
      timeoutMs: PROBE_TIMEOUT_MS,
      redirect: "manual",
      agentOverride: agentForIP(sample, ip),
    });
    await drain(response);
    if (response.status < 200 || response.status >= 300) {
      return { ip, latencyMs: Date.now() - started, error: `HTTP ${response.status}` };
    }
    return { ip, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      ip,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function samplesByHost(urls: string[]): { host: string; samples: Map<string, string> }[] {
  const byHost = new Map<string, Map<string, string>>();
  for (const raw of urls) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    const host = url.hostname.toLowerCase();
    const schemeKey = `${host}|${url.protocol}`;
    const samples = byHost.get(host) ?? new Map<string, string>();
    if (!samples.has(schemeKey)) samples.set(schemeKey, raw);
    byHost.set(host, samples);
  }
  return [...byHost.entries()].map(([host, samples]) => ({ host, samples }));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

export class ComponentNetwork {
  private readonly lookup: LookupHost;
  private readonly logger?: VideoLogger;
  private readonly sampleURLs: string[];
  private readonly pinned = new Map<string, string[]>();
  private readonly healthyByPort = new Map<string, string[]>();
  private readonly counters = new Map<string, number>();
  private initialized = false;

  constructor(urls: string[], logger?: VideoLogger, lookup: LookupHost = resolve4) {
    this.sampleURLs = urls.filter((url) => {
      try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    });
    this.logger = logger;
    this.lookup = lookup;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    if (this.sampleURLs.length === 0) return;

    for (const { host, samples } of samplesByHost(this.sampleURLs)) {
      let addresses: string[];
      try {
        addresses = [...new Set(await withTimeout(this.lookup(host), 4_000, `DNS ${host}`))];
      } catch (error) {
        this.logger?.(`video install: DNS lookup of ${host} failed: ${String(error)}`);
        continue;
      }
      // A single address has no alternative; leave it to the system resolver.
      if (addresses.length < 2) continue;

      const merged = new Map<string, ProbeResult>();
      const healthyByPort = new Map<string, string[]>();
      for (const [schemeKey, sample] of samples) {
        const results = await Promise.all(addresses.map((ip) => probeOne(sample, ip)));
        const details: string[] = [];
        const healthy: string[] = [];
        for (const result of results) {
          const previous = merged.get(result.ip);
          if (!previous || (previous.error && !result.error)) merged.set(result.ip, result);
          if (!result.error) {
            healthy.push(result.ip);
            details.push(`${result.ip} ${result.latencyMs}ms`);
          } else {
            details.push(`${result.ip} failed (${result.error})`);
          }
        }
        this.logger?.(`video install: probed ${schemeKey}: ${details.join(", ")}`);
        if (healthy.length > 0) {
          const port = hostPortOf(new URL(sample)).port;
          healthyByPort.set(`${host}|${port}`, healthy);
        }
      }

      this.pinned.set(host, orderedComponentIPs(addresses, merged));
      for (const [key, healthy] of healthyByPort) this.healthyByPort.set(key, healthy);
    }
  }

  /** Fresh agent per request: a new connection gets the next healthy node. */
  agentFor(url: URL): http.Agent {
    const host = url.hostname.toLowerCase();
    const all = this.pinned.get(host);
    const { port, key } = hostPortOf(url);
    const healthy = this.healthyByPort.get(`${host}|${port}`);
    const pool = healthy && healthy.length > 0 ? healthy : all;
    if (!pool || pool.length === 0) return newAgent(url);
    const index = this.counters.get(key) ?? 0;
    this.counters.set(key, index + 1);
    return newAgent(url, pool[index % pool.length]);
  }
}
