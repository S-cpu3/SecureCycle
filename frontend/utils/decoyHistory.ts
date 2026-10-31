/** Calendar arithmetic uses UTC day keys so DST cannot duplicate or skip records. */
export function addDateDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function validDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// Stable per-date randomness: extending the timeline never rerolls its past.
function randomFor(seed: number, key: string) {
  let state = seed >>> 0;
  for (const character of key) state = Math.imul(state ^ character.charCodeAt(0), 16777619) >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export type PeriodAnchor = { date: string; intensity: string | null }[];
export type HistoryOptions = {
  seed: number;
  createdDate: string;
  periodAnchor: PeriodAnchor;
  through: string;
  after: string;
};

export function generateHistory(options: HistoryOptions) {
  const { seed, createdDate, periodAnchor, through, after } = options;
  const cycles: { start: string; end: string }[] = [];
  const entries: { date: string; intensity: string | null }[] = [];
  const wellness: { date: string; mood: "okay" | "good" | "great" | "low"; energy: number; sleep: number | null; water: number | null }[] = [];
  let start = periodAnchor[0]?.date ?? addDateDays(createdDate, Math.floor(randomFor(seed, "start")() * 14));
  let first = true;
  while (start <= through) {
    const random = randomFor(seed, `period:${start}`);
    const length = 3 + Math.floor(random() * 4);
    const tracked = (first && periodAnchor.length > 0) || random() < 0.78;
    if (tracked) {
      if (start > after) cycles.push({ start, end: addDateDays(start, 27) });
      const days = first && periodAnchor.length > 0
        ? periodAnchor
        : Array.from({ length }, (_, offset) => ({
          date: addDateDays(start, offset),
          intensity: offset === 0 || offset >= length - 2 ? "light" : "medium",
        }));
      entries.push(...days.filter((day) => day.date > after && day.date <= through));
    }
    start = addDateDays(start, 26 + Math.floor(random() * 7));
    first = false;
  }
  for (let date = createdDate > after ? createdDate : addDateDays(after, 1); date <= through; date = addDateDays(date, 1)) {
    const random = randomFor(seed, `wellness:${date}`);
    // Some weeks are quieter than others, with roughly one day in five logged.
    const week = Math.floor(new Date(`${date}T12:00:00Z`).getTime() / (7 * 86400000));
    const frequency = 0.08 + randomFor(seed, `week:${week}`)() * 0.28;
    if (random() >= frequency) continue;
    const mood = (["okay", "good", "good", "great", "low"] as const)[Math.floor(random() * 5)];
    const energy = mood === "low" ? 2 : mood === "great" ? 4 : 3 + Math.floor(random() * 2);
    const optional = random();
    wellness.push({ date, mood, energy,
      sleep: optional < 0.25 ? 6 + Math.floor(random() * 5) / 2 : null,
      water: optional >= 0.25 && optional < 0.5 ? 3 + Math.floor(random() * 5) : null,
    });
  }
  return { cycles, entries, wellness };
}
