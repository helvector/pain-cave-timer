import type { PowerZone } from "./settings";
import { annotateSets } from "./workout/expand";
import type { Block, Range, Workout } from "./workout/types";

/**
 * "Bail out": swap the planned session for an easy one. Everything here is
 * capped at the rider's Endurance zone (Zone 2) from their own zone table.
 *   easy     past rides that already sit in Zone 2 or below, as the coach sent them
 *   eased    harder sessions with the same shape, the hard parts brought down to Zone 2
 *   steady   plain rides built from the current zones
 */

/** A lowered step keeps at least this wide a target. */
const MIN_STEP_WATTS = 10;
/** Rebuilt intervals shorter than this aren't worth riding at Zone 2. */
const MIN_INTERVAL_SEC = 180;

const mid = (r: Range) => (r.lo + r.hi) / 2;
export const zone2 = (zones: PowerZone[]): Range => {
  const z = zones.find((x) => x.id === "endurance") ?? zones[1];
  return { lo: z.lo, hi: z.hi };
};

const rideable = (w: Workout) => !w.isRestDay && w.blocks.length > 0 && !w.unparsed.length && w.blocks.every((b) => b.target.watts);

/** Every block is aimed at Zone 2 or below (by the middle of its range, as the chart colours it). */
export function isEasy(w: Workout, zones: PowerZone[]): boolean {
  return rideable(w) && w.blocks.every((b) => mid(b.target.watts!) <= zone2(zones).hi);
}

function retarget(b: Block, watts: Range): Block {
  const { cadenceRpm } = b.target;
  // Drop the coach's effort and heart-rate cues with the watts: they described the harder block.
  return {
    index: b.index, kind: b.kind, title: "Zone 2", durationSec: b.durationSec, startSec: b.startSec, cue: b.cue,
    target: { raw: `${watts.lo}-${watts.hi} W`, watts, zone: { label: "Endurance", codes: ["Z2"] }, ...(cadenceRpm && { cadenceRpm }) },
  };
}

/** Merge neighbours that ended up identical (an over-under becomes one steady block) and renumber. */
function rebuild(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const last = out.at(-1);
    if (last && last.kind === b.kind && last.target.raw === b.target.raw && last.title === b.title) last.durationSec += b.durationSec;
    else out.push({ ...b, target: { ...b.target } });
  }
  let t = 0;
  out.forEach((b, i) => {
    b.index = i; b.startSec = t; t += b.durationSec;
    delete b.set; delete b.part; delete b.groupId;
  });
  annotateSets(out);
  return out;
}

const minutes = (sec: number) => String(Math.round((sec / 60) * 10) / 10);

/**
 * The same session with nothing above Zone 2, or undefined when there is
 * nothing to ease (already easy) or nothing left worth riding. Interval
 * sessions get the whole Zone 2 range for each effort; step sessions
 * (ladders, mile steps) keep their steps with the tops lowered to the cap.
 */
export function easeToZone2(w: Workout, zones: PowerZone[]): Workout | undefined {
  if (!rideable(w) || isEasy(w, zones)) return undefined;
  const z2 = zone2(zones);
  const hard = (b: Block) => mid(b.target.watts!) > z2.hi;
  const steps = w.blocks.filter((b, i) => i > 0 && !hard(b) && mid(b.target.watts!) >= z2.lo).length >= 2;
  const blocks = rebuild(w.blocks.map((b) => {
    if (!hard(b)) return b;
    const { lo, hi } = b.target.watts!;
    return retarget(b, steps ? { lo: Math.max(z2.lo, Math.min(z2.hi - MIN_STEP_WATTS, lo - (hi - z2.hi))), hi: z2.hi } : z2);
  }));
  const efforts = blocks.filter((b) => b.title === "Zone 2");
  if (!steps && efforts.some((b) => b.durationSec < MIN_INTERVAL_SEC)) return undefined;

  const lengths = new Set(efforts.map((b) => b.durationSec));
  const plain = w.title.replace(/\s*\(demo\)$/i, "").replace(/\.$/, "");
  const title = steps ? `${plain}, Zone 2 cap`
    : lengths.size === 1 ? `Zone 2 ${efforts.length > 1 ? `${efforts.length}×` : ""}${minutes(efforts[0].durationSec)} min`
    : "Zone 2 intervals";
  return {
    date: w.date, title, isRestDay: false, blocks,
    ...(w.cadenceRpm && { cadenceRpm: w.cadenceRpm }),
    totalSec: blocks.reduce((s, b) => s + b.durationSec, 0),
    warnings: [], unparsed: [], bailOut: `From ${plain}`,
  };
}

/** Lengths every rebuilt interval ride is also offered at, where it fits. */
const CUTS_MIN = [60, 45];
/** A trimmed warm-up or cool-down keeps at least this much. */
const MIN_EASE_IN_SEC = 300;

/**
 * An eased interval ride cut to exactly `min` minutes: shorter cool-down, then
 * shorter warm-up, and only if that isn't enough, fewer sets (never under two).
 * Efforts and the recoveries between them keep their length. Undefined when it
 * can't land on the time, or the ride is already that short.
 */
export function cutTo(w: Workout, min: number): Workout | undefined {
  const target = min * 60;
  const isEffort = (b: Block) => b.title === "Zone 2";
  const efforts = w.blocks.flatMap((b, i) => (isEffort(b) ? [i] : []));
  if (w.totalSec <= target || efforts.length < 2) return undefined;
  const [first, last] = [efforts[0], efforts[efforts.length - 1]];
  const tail = w.blocks.slice(last + 1);

  for (let sets = efforts.length; sets >= 2; sets--) {
    const lead = w.blocks.slice(0, first).map((b) => ({ ...b }));
    const middle = w.blocks.slice(first, efforts[sets - 1] + 1);
    // Everything after the last effort is easy riding: one cool-down.
    const end = tail.length ? [{ ...tail[tail.length - 1], durationSec: tail.reduce((s, b) => s + b.durationSec, 0) }] : [];
    let over = [...lead, ...middle, ...end].reduce((s, b) => s + b.durationSec, 0) - target;
    if (over < 0) return undefined;
    for (const b of [...end, ...lead.slice(0, 1)]) {
      const cut = Math.min(over, Math.max(0, b.durationSec - MIN_EASE_IN_SEC));
      b.durationSec -= cut;
      over -= cut;
    }
    if (over > 0) continue;
    const blocks = rebuild([...lead, ...middle, ...end]);
    const dropped = efforts.length - sets;
    return {
      ...w, blocks, totalSec: target,
      title: w.title.replace(/^Zone 2 \d+×/, `Zone 2 ${sets}×`),
      bailOut: `${w.bailOut}, cut to ${min} min${dropped ? ` (${dropped} fewer ${dropped > 1 ? "sets" : "set"})` : ""}`,
    };
  }
  return undefined;
}

/** One steady block at Zone 2 (or a recovery spin), from the current zones. */
export function steadyRide(min: number, kind: "zone2" | "recovery", zones: PowerZone[]): Workout {
  const z = zone2(zones);
  const watts = kind === "zone2" ? z : { lo: Math.round(zones[0].hi * 0.5), hi: Math.round(zones[0].hi * 0.85) };
  const block: Block = {
    index: 0, kind: "work", title: kind === "zone2" ? "Zone 2" : "Recovery", durationSec: min * 60, startSec: 0, cue: "start",
    target: { raw: `${watts.lo}-${watts.hi} W`, watts, zone: kind === "zone2" ? { label: "Endurance", codes: ["Z2"] } : { label: "Recovery", codes: ["Z1"] } },
  };
  return {
    date: "", title: kind === "zone2" ? `Zone 2 steady ${min} min` : `Recovery spin ${min} min`, isRestDay: false,
    blocks: [block], totalSec: min * 60, warnings: [], unparsed: [], bailOut: "Built from your zones",
  };
}

/** Same blocks, same ride: used to list each shape once. */
const shape = (w: Workout) => w.blocks.map((b) => `${b.durationSec}@${b.target.watts?.lo}-${b.target.watts?.hi}`).join(",");
/** Rebuilt rides count as the same when efforts match, whatever small change the coach made to the warm-up. */
const effortShape = (w: Workout) => `${w.title}|${w.totalSec}`;

function unique(list: Workout[], key: (w: Workout) => string): Workout[] {
  const seen = new Set<string>();
  return list.filter((w) => { const k = key(w); return seen.has(k) ? false : (seen.add(k), true); });
}

export interface BailOutOptions {
  /** The planned ride at Zone 2, when it's harder than that. */
  planned?: Workout;
  eased: Workout[];
  past: Workout[];
  steady: Workout[];
}

const niceDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Everything on offer for a day, shortest first. `history` is past sessions, newest first. */
export function bailOutOptions(plan: Workout, history: Workout[], zones: PowerZone[]): BailOutOptions {
  const onDay = (w: Workout): Workout => ({ ...w, date: plan.date });
  const byLength = (a: Workout, b: Workout) => a.totalSec - b.totalSec;
  const planned = easeToZone2(plan, zones);
  const past = unique(history.filter((w) => isEasy(w, zones)), shape)
    .map((w) => ({ ...w, warnings: [], strength: undefined, bailOut: `As planned ${niceDate(w.date)}` }));
  const rebuilt = history.map((w) => easeToZone2(w, zones)).filter((w): w is Workout => !!w);
  // Full sessions come first, so a cut copy never stands in for a real one of that length.
  const intervals = [...(planned ? [planned] : []), ...rebuilt].filter((w) => w.title.startsWith("Zone 2 "));
  const cuts = CUTS_MIN.flatMap((min) => intervals.map((w) => cutTo(w, min))).filter((w): w is Workout => !!w);
  const eased = unique([...rebuilt, ...cuts], effortShape)
    .filter((w) => !planned || effortShape(w) !== effortShape(planned));
  const steady = [steadyRide(30, "recovery", zones), steadyRide(45, "recovery", zones), steadyRide(30, "zone2", zones), steadyRide(45, "zone2", zones), steadyRide(60, "zone2", zones)];
  return {
    planned: planned && onDay({ ...planned, bailOut: "The plan, with the hard parts at Zone 2" }),
    eased: eased.map(onDay).sort(byLength),
    past: past.map(onDay).sort(byLength),
    steady: steady.map(onDay),
  };
}
