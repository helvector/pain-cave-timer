import { describe, expect, it } from "vitest";
import { bailOutOptions, cutTo, easeToZone2, isEasy } from "../src/lib/bail-out";
import { POWER_ZONES } from "../src/lib/power-zones";
import { parseSession, resumableWorkout } from "../src/lib/ride-session";
import { demoLibrary, demoWorkouts } from "../src/lib/workout/demo";
import { loadLibrary, mergeLibrary, type Library, type LibraryStore } from "../src/lib/workout/library";
import type { MailMessage } from "../src/lib/mail/types";
import { readFileSync } from "node:fs";

const TODAY = "2026-12-24";
const history = demoLibrary(TODAY);
const plan = demoWorkouts(TODAY, { fixture: "overunder" })[0];
const top = (w: { blocks: { target: { watts?: { lo: number; hi: number } } }[] }) => Math.max(...w.blocks.map((b) => (b.target.watts!.lo + b.target.watts!.hi) / 2));

describe("bail out", () => {
  it("brings an over-under down to steady Zone 2 efforts, same length", () => {
    const w = easeToZone2(plan, POWER_ZONES)!;
    expect(w.title).toBe("Zone 2 3×16 min");
    expect(w.totalSec).toBe(plan.totalSec);
    const efforts = w.blocks.filter((b) => b.title === "Zone 2");
    expect(efforts.map((b) => [b.durationSec, b.target.watts, b.set])).toEqual([1, 2, 3].map((index) => [960, { lo: 146, hi: 197 }, { index, count: 3 }]));
    w.blocks.forEach((b, i) => { expect(b.index).toBe(i); expect(b.startSec).toBe(w.blocks.slice(0, i).reduce((s, x) => s + x.durationSec, 0)); });
  });

  it("doesn't change the planned workout it started from", () => {
    const before = JSON.stringify(plan);
    easeToZone2(plan, POWER_ZONES);
    expect(JSON.stringify(plan)).toBe(before);
  });

  it("offers nothing harder than Zone 2, all dated to the day", () => {
    const o = bailOutOptions(plan, history, POWER_ZONES);
    const all = [o.planned!, ...o.eased, ...o.past, ...o.steady];
    expect(o.eased.length).toBeGreaterThan(3);
    expect(o.past.length).toBeGreaterThan(1);
    for (const w of all) { expect(top(w)).toBeLessThanOrEqual(197); expect(w.date).toBe(TODAY); expect(w.bailOut).toBeTruthy(); }
  });

  const efforts = (w: { blocks: { title: string; durationSec: number }[] }) => w.blocks.filter((b) => b.title === "Zone 2").map((b) => b.durationSec / 60);
  const runsOn = (w: { totalSec: number; blocks: { startSec: number; durationSec: number }[] }) => {
    let t = 0;
    for (const b of w.blocks) { expect(b.startSec).toBe(t); t += b.durationSec; }
    expect(t).toBe(w.totalSec);
  };

  it("cuts to 60 min by shortening the easy ends, keeping every set", () => {
    const cut = cutTo(easeToZone2(history.find((w) => w.title.includes("4x8"))!, POWER_ZONES)!, 60)!;
    expect(cut.title).toBe("Zone 2 4×8 min");
    expect(cut.totalSec).toBe(3600);
    expect(efforts(cut)).toEqual([8, 8, 8, 8]);
    expect(cut.blocks[0].durationSec).toBeGreaterThanOrEqual(300);
    runsOn(cut);
  });

  it("cuts to 45 min by dropping sets when the ends aren't enough", () => {
    const cut = cutTo(easeToZone2(history.find((w) => w.title.includes("4x8"))!, POWER_ZONES)!, 45)!;
    expect(cut.title).toBe("Zone 2 3×8 min");
    expect(efforts(cut)).toEqual([8, 8, 8]);
    expect(cut.blocks.filter((b) => b.title === "Zone 2").map((b) => b.set)).toEqual([1, 2, 3].map((index) => ({ index, count: 3 })));
    expect(cut.blocks.at(-1)!.durationSec).toBeGreaterThanOrEqual(300);
    expect(cut.bailOut).toContain("1 fewer set");
    runsOn(cut);
    // Two 16 min efforts with 8 min between can't fit in 45 with a warm-up and cool-down.
    expect(cutTo(easeToZone2(plan, POWER_ZONES)!, 45)).toBeUndefined();
  });

  it("offers several 45 min interval rides, each once", () => {
    const o = bailOutOptions(plan, history, POWER_ZONES);
    const at45 = o.eased.filter((w) => w.totalSec === 2700).map((w) => w.title);
    expect(at45.length).toBeGreaterThanOrEqual(3);
    expect(new Set(at45).size).toBe(at45.length);
  });

  it("leaves an easy ride alone, and has no eased plan on a rest day", () => {
    const easy = history.find((w) => isEasy(w, POWER_ZONES))!;
    expect(easeToZone2(easy, POWER_ZONES)).toBeUndefined();
    const rest = { ...plan, isRestDay: true, blocks: [], totalSec: 0 };
    const o = bailOutOptions(rest, [], POWER_ZONES);
    expect(o.planned).toBeUndefined();
    expect(o.steady.length).toBe(5);
  });

  it("can be resumed after a restart though it isn't in the plan", () => {
    const w = bailOutOptions(plan, history, POWER_ZONES).planned!;
    const now = Date.parse("2026-12-24T18:00:00Z");
    const s = parseSession(JSON.parse(JSON.stringify({ v: 1, date: w.date, title: w.title, workout: w, startedAt: now - 600_000, pausedAt: null, hr: [], savedAt: now })));
    expect(resumableWorkout(s, [plan], now)?.title).toBe(w.title);
    expect(parseSession({ ...s, workout: { title: "x" } })).toBeUndefined();
  });
});

describe("past-ride library", () => {
  const mail: MailMessage = { id: "1", from: "x", subject: "Schedule for Tuesday 10/06/2026 to Wednesday 10/07/2026", receivedAt: new Date("2026-10-05T21:20:00Z"), html: readFileSync("fixtures/trainingpeaks-overunder-3x16.html", "utf8") };
  it("fills from the mailbox once, then answers from the saved copy", async () => {
    let saved: Library | undefined; let opens = 0;
    const store: LibraryStore = { read: async () => saved, write: async (l) => { saved = l; } };
    const live = () => { opens++; return { latest: async () => [mail] }; };
    const first = await loadLibrary({ store, live });
    await first.save?.();
    const second = await loadLibrary({ store, live });
    expect(opens).toBe(1);
    expect(second.save).toBeUndefined();
    expect(second.days.map((d) => d.date)).toEqual(["2026-10-07", "2026-10-06"]);
    expect(second.days[0].description).toBeUndefined();
  });
  it("adds new days and replaces changed ones, newest first", () => {
    const d = (date: string, title: string) => ({ ...plan, date, title });
    const lib = mergeLibrary({ version: 1, updatedAt: "", days: [d("2026-12-20", "a")] }, [d("2026-12-20", "b"), d("2026-12-22", "c")]);
    expect(lib.days.map((x) => x.title)).toEqual(["c", "b"]);
  });
});
