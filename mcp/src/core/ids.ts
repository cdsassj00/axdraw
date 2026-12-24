/**
 * Object IDs.
 *
 * Drawing into a room must survive a retry: the client may time out after the
 * room was already written and call again. So IDs are not random but derived
 * from the request, and a repeated request lands on objects that already
 * exist instead of drawing a second copy.
 */

import type { AxElement } from "../../../src/types";

/** 48 bits: plenty for telling requests apart within one canvas, and short to read back. */
const PREFIX_LENGTH = 12;

export class IdSource {
  private count = 0;
  private readonly prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }

  next(): string {
    return this.prefix + (this.count++).toString(16).padStart(3, "0");
  }
}

/** Stable across key order, so a client that re-serialises still matches. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type Attempt = { source: IdSource; existing: null } | { source: null; existing: AxElement[] };

/**
 * The ID source for a request against a scene — or the objects it already
 * drew. Objects the user has since deleted don't count: asking again then
 * draws afresh, under new IDs so the deletion is not fought over.
 */
export async function idsForRequest(seed: string, elements: readonly AxElement[]): Promise<Attempt> {
  for (let generation = 0; ; generation++) {
    const prefix = (await digest(`${seed}\u0000${generation}`)).slice(0, PREFIX_LENGTH);
    const mine = elements.filter((element) => element.id.startsWith(prefix));
    const live = mine.filter((element) => !element.isDeleted);
    if (live.length) return { source: null, existing: live };
    if (!mine.length) return { source: new IdSource(prefix), existing: null };
  }
}

export function randomIdSource(): IdSource {
  const bytes = crypto.getRandomValues(new Uint8Array(PREFIX_LENGTH / 2));
  return new IdSource(Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
}
