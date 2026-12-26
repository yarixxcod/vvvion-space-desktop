import { useEffect, useState } from "react";
import { on } from "./api";

/** A value the program keeps: read once, then followed. An event that came earlier than the answer wins. */
export function useKept<T>(event: string, read: () => Promise<T>, first: T): T {
  const [value, setValue] = useState(first);
  useEffect(() => {
    let gone = false, heard = false;
    const stop = on<T>(event, (next) => { heard = true; if (!gone) setValue(next); });
    void stop.then(read).then((now) => { if (!gone && !heard) setValue(now); }).catch(() => {});
    return () => { gone = true; void stop.then((off) => off()).catch(() => {}); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the reader never changes
  }, [event]);
  return value;
}

export function clock(from: number, now: number): string {
  const all = Math.max(0, Math.floor((now - from) / 1000));
  const hours = Math.floor(all / 3600);
  return `${hours ? `${hours}:` : ""}${String(Math.floor(all / 60) % 60).padStart(hours ? 2 : 1, "0")}:${String(all % 60).padStart(2, "0")}`;
}

/** Ticks once a second while something is being counted. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}
