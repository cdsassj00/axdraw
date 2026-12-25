/**
 * Who is calling, and whether they have called too often.
 *
 * Most callers are told apart by address. Everyone in ChatGPT or claude.ai
 * arrives through that company's shared addresses, though, so there a caller
 * is told apart by the anonymous user ID ChatGPT attaches, under a ceiling
 * for the address as a whole. The ID is believed only from those addresses:
 * anywhere else a caller could make up a new one for every request.
 */

import { OPENAI_EGRESS } from "./egress";

/** https://platform.claude.com/docs/en/api/ip-addresses */
const ANTHROPIC_EGRESS = "160.79.104.0/21 153.61.208.0/20";

function ipv4(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    const byte = Number(part);
    if (!/^\d{1,3}$/.test(part) || byte > 255) return null;
    out = out * 256 + byte;
  }
  return out;
}

/** CIDR text → sorted-out [first, last] pairs. */
function parseRanges(text: string): [number, number][] {
  return text
    .split(/[\s,]+/)
    .filter(Boolean)
    .flatMap((range): [number, number][] => {
      const [address, bits] = range.split("/");
      const start = ipv4(address);
      const size = 2 ** (32 - Number(bits ?? 32));
      if (start === null || !Number.isInteger(size)) return [];
      const first = Math.floor(start / size) * size;
      return [[first, first + size - 1]];
    });
}

const within = (ranges: readonly [number, number][], address: number) => ranges.some(([first, last]) => address >= first && address <= last);

let openai: [number, number][] | null = null;
let anthropic: [number, number][] | null = null;

/** IPv6 callers usually hold a whole /64, so that is what counts as one. */
function addressKey(address: string): string {
  if (!address.includes(":")) return address;
  const [head, tail = ""] = address.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = address.includes("::") ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

export interface Caller {
  /** What this caller's own allowance is counted under. */
  key: string;
  /** The shared address they came through, if it is one. */
  shared: string | null;
}

export async function identify(address: string, subject: unknown): Promise<Caller> {
  const number = ipv4(address);
  openai ??= parseRanges(OPENAI_EGRESS);
  anthropic ??= parseRanges(ANTHROPIC_EGRESS);
  if (number !== null && within(openai, number)) {
    if (typeof subject === "string" && subject) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subject)));
      return { key: `s:${[...digest.slice(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`, shared: "openai" };
    }
    return { key: "", shared: "openai" };
  }
  if (number !== null && within(anthropic, number)) return { key: "", shared: "anthropic" };
  return { key: `a:${addressKey(address)}`, shared: null };
}

/** How much one caller may do in a minute. Writes count as calls too. */
export interface Allowance {
  calls: number;
  writes: number;
}

const MINUTE = 60_000;

/** One caller's current minute, which starts with their first call. */
export class Tally {
  private start = 0;
  private calls = 0;
  private writes = 0;

  /** Counts the call and returns true, or returns false if it is one too many. */
  take(writing: boolean, most: Allowance, now = Date.now()): boolean {
    if (now - this.start >= MINUTE) {
      this.start = now;
      this.calls = 0;
      this.writes = 0;
    }
    if (this.calls >= most.calls || (writing && this.writes >= most.writes)) return false;
    this.calls++;
    if (writing) this.writes++;
    return true;
  }
}

/**
 * The one place a caller is counted, wherever in the world their calls land.
 * A Durable Object rather than Cloudflare's rate limiting binding, which each
 * machine counts for itself: set to 30 a minute it let 106 of 125 through
 * when measured, and set to 3,000 it never stopped 7,200.
 *
 * The count lives in memory only; nothing is ever written to storage.
 */
export class Limiter {
  private readonly tally = new Tally();

  async fetch(request: Request): Promise<Response> {
    const { writing, most } = (await request.json()) as { writing: boolean; most: Allowance };
    return new Response(null, { status: this.tally.take(writing, most) ? 204 : 429 });
  }
}

/** The part of a Durable Object namespace used here. */
export interface LimiterNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string, init: RequestInit): Promise<Response> };
}

/** Counts of this instance alone: a net for when the real counter is out of reach. */
const spare = new Map<string, Tally>();

export async function allow(limiter: LimiterNamespace | undefined, key: string, writing: boolean, most: Allowance): Promise<boolean> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  const name = [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (limiter) {
    try {
      const { status } = await limiter.get(limiter.idFromName(name)).fetch("https://limiter/", { method: "POST", body: JSON.stringify({ writing, most }) });
      if (status === 204 || status === 429) return status === 204;
    } catch {
      // Overloaded or restarting.
    }
  }
  if (spare.size > 10_000) spare.clear();
  let tally = spare.get(name);
  if (!tally) spare.set(name, (tally = new Tally()));
  return tally.take(writing, most);
}
