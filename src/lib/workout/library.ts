import { get, put } from "@vercel/blob";
import type { MailMessage, MailSource } from "../mail/types";
import { parseTrainingPeaksEmail } from "./index";
import type { Workout } from "./types";

/**
 * Past sessions for "Bail out", one per date. The page load only keeps the
 * five newest emails, so this holds parsed rides from much further back. The
 * first request reads the mailbox and fills it; the cron then adds each new
 * day. Raise VERSION when a parser change should make it start again.
 */
export interface Library {
  version: number;
  updatedAt: string;
  /** Newest first. */
  days: Workout[];
}
const VERSION = 1;

/**
 * Emails read to fill an empty library: about eight months. The coach's
 * comment emails come from the same sender and count towards this too.
 */
export const LIBRARY_EMAILS = 250;

export interface LibraryStore {
  read(): Promise<Library | undefined>;
  write(lib: Library): Promise<void>;
}

/** Rides from these emails (newest first), newest email winning, with the long text left out. */
export function ridesFrom(messages: MailMessage[], opts: { ftp?: number; thr?: number } = {}): Workout[] {
  const byDate = new Map<string, Workout>();
  for (const m of messages) {
    for (const d of parseTrainingPeaksEmail(m.html, { ...opts, subject: m.subject, receivedAt: m.receivedAt }).days) {
      if (byDate.has(d.date) || d.isRestDay || !d.blocks.length) continue;
      const ride = { ...d };
      delete ride.description;
      delete ride.strength;
      byDate.set(d.date, ride);
    }
  }
  return sortNewest([...byDate.values()]);
}

const sortNewest = (days: Workout[]) => days.sort((a, b) => b.date.localeCompare(a.date));

/** Add newer days to the library; the new copy of a date replaces the old. */
export function mergeLibrary(lib: Library, rides: Workout[], now = new Date()): Library {
  const byDate = new Map(lib.days.map((d) => [d.date, d]));
  for (const r of rides) byDate.set(r.date, r);
  return { version: VERSION, updatedAt: now.toISOString(), days: sortNewest([...byDate.values()]) };
}

/** The library, filled from the mailbox the first time. `save` holds a pending write, to finish after responding. */
export async function loadLibrary(args: {
  store?: LibraryStore;
  live: () => MailSource;
  opts?: { ftp?: number; thr?: number };
  now?: Date;
}): Promise<{ days: Workout[]; save?: () => Promise<void> }> {
  const { store } = args;
  const saved = await store?.read().catch(() => undefined);
  if (saved?.version === VERSION) return { days: saved.days };
  const rides = ridesFrom(await args.live().latest(LIBRARY_EMAILS), args.opts);
  const lib: Library = { version: VERSION, updatedAt: (args.now ?? new Date()).toISOString(), days: rides };
  return { days: rides, save: store && rides.length ? () => store.write(lib) : undefined };
}

/** Private Blob, one file per Vercel environment (the store is shared by all of them). */
export function blobLibraryStore(env: Record<string, string | undefined> = process.env): LibraryStore | undefined {
  if (!env.BLOB_READ_WRITE_TOKEN) return undefined;
  const path = `library/${env.VERCEL_ENV || "development"}.json`;
  return {
    async read() {
      const res = await get(path, { access: "private", useCache: false });
      if (!res || res.statusCode !== 200) return undefined;
      const lib = JSON.parse(await new Response(res.stream).text()) as Library;
      return Array.isArray(lib?.days) ? lib : undefined;
    },
    async write(lib) {
      await put(path, JSON.stringify(lib), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 });
    },
  };
}
