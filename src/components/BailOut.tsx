"use client";

import { useEffect, useMemo, useState } from "react";
import type { Workout } from "@/lib/workout/types";
import { bailOutOptions, zone2 } from "@/lib/bail-out";
import { useSettings } from "./SettingsProvider";
import { WorkoutProfile } from "./WorkoutProfile";

const LENGTHS = [0, 45, 60, 90] as const;

function duration(sec: number): string {
  const min = Math.round(sec / 60);
  return min < 120 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60}` : ""}`;
}

/**
 * Swap the day's session for an easy one: the plan brought down to Zone 2,
 * Zone 2 intervals and easy rides from past emails, or a plain steady ride.
 */
export function BailOut({ plan, load, onPick, onClose }: { plan: Workout; load: () => Promise<Workout[]>; onPick: (w: Workout) => void; onClose: () => void }) {
  const { zones } = useSettings();
  const [history, setHistory] = useState<Workout[]>();
  const [error, setError] = useState<string>();
  const [max, setMax] = useState<number>(0);
  useEffect(() => {
    let off = false;
    load().then((h) => { if (!off) setHistory(h); }, (e: unknown) => { if (!off) { setHistory([]); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { off = true; };
  }, [load]);
  useEffect(() => { window.scrollTo(0, 0); }, []);

  const o = useMemo(() => bailOutOptions(plan, history ?? [], zones), [plan, history, zones]);
  const z = zone2(zones);
  const fits = (w: Workout) => !max || w.totalSec <= max * 60;
  const group = (title: string, blurb: string, list: Workout[]) => {
    const shown = list.filter(fits);
    if (!shown.length) return null;
    return (
      <section className="bail__group">
        <h2>{title}</h2>
        <p className="muted small">{blurb}</p>
        {shown.map((w, i) => (
          <button key={`${w.title}-${i}`} className="bail__card" onClick={() => onPick(w)}>
            <span className="bail__head"><b>{w.title}</b><span>{duration(w.totalSec)}</span></span>
            <WorkoutProfile workout={w} className="profile--bail" />
            <span className="muted small">{w.bailOut}</span>
          </button>
        ))}
      </section>
    );
  };
  const nothing = ![...(o.planned ? [o.planned] : []), ...o.eased, ...o.past, ...o.steady].some(fits);

  return (
    <main className="screen cv bail">
      <div className="cv__wrap">
        <header className="bail__top">
          <h1>Bail out</h1>
          <button onClick={onClose}>Cancel</button>
        </header>
        <p>Swap this session for an easy one, at Zone 2 or below ({z.lo}–{z.hi} W in your settings).</p>
        <div className="seg" role="radiogroup" aria-label="Longest ride">
          {LENGTHS.map((n) => (
            <button key={n} role="radio" aria-checked={max === n} onClick={() => setMax(n)}>{n ? `≤ ${n} min` : "Any"}</button>
          ))}
        </div>
        {o.planned && group("The plan, eased", "Same shape and length, with the hard parts at Zone 2.", [o.planned])}
        {!history && <p className="muted" role="status">Reading your past rides… the first time can take up to a minute.</p>}
        {error && <p className="notice">Couldn&apos;t read your past rides: {error}. The rides below still work.</p>}
        {group("Zone 2 intervals", "From your past sessions, with the efforts brought down to Zone 2.", o.eased)}
        {group("Past easy rides", "As your coach wrote them. Long ranges can reach above Zone 2: stay in the lower half.", o.past)}
        {group("Just ride", "One steady block, built from your zones.", o.steady)}
        {nothing && <p className="muted">Nothing that short. Try a longer limit.</p>}
      </div>
    </main>
  );
}
