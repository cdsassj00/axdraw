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

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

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

/** Per-instance counting, for local runs and as a net if a binding is missing. */
export class MemoryLimit implements RateLimit {
  private readonly max: number;
  private window = 0;
  private counts = new Map<string, number>();

  constructor(max: number) {
    this.max = max;
  }

  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const window = Math.floor(Date.now() / 60_000);
    if (window !== this.window || this.counts.size > 10_000) {
      this.window = window;
      this.counts.clear();
    }
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return { success: count <= this.max };
  }
}
