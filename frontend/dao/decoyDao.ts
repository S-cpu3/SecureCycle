import type { SQLiteDatabase } from "expo-sqlite";
import * as Crypto from "expo-crypto";
import { createAllTables } from "@/contexts/schema";
import { ensureDuressColumns } from "@/dao/duressDao";
import { ensureSecuritySettings } from "@/dao/securityDao";
import { ensureWellnessFeatureTables, localDateKey } from "@/dao/wellnessDao";
import { openDecoyDatabase } from "@/utils/dbEncryption";
import { addDateDays, generateHistory, PeriodAnchor, validDate } from "@/utils/decoyHistory";

type Metadata = { seed: number; created_date: string; period_anchor: string; generated_through: string };
let opened: Promise<SQLiteDatabase> | null = null;
let preparing: Promise<SQLiteDatabase> | null = null;

async function open() {
  if (!opened) opened = openDecoyDatabase().catch((error) => { opened = null; throw error; });
  return opened;
}

/** Only this allowlist is read from the real database, once per decoy database. */
async function seedProfile(real: SQLiteDatabase, decoy: SQLiteDatabase, today: string) {
  const user = await real.getFirstAsync<{
    user_id: number; first_name: string | null; last_name: string | null;
    birth_date: string | null; created_at: string;
  }>("SELECT user_id, first_name, last_name, birth_date, created_at FROM Users ORDER BY user_id LIMIT 1");
  if (!user) throw new Error("Profile is unavailable");
  const created = user.created_at.slice(0, 10);
  const createdDate = validDate(created) && created <= today ? created : today;
  const first = await real.getFirstAsync<{ date: string }>(
    "SELECT date FROM Entries WHERE user_id = ? AND entry_type = 'period' ORDER BY date LIMIT 1", [user.user_id]);
  let anchor: PeriodAnchor = [];
  if (validDate(first?.date) && first.date <= today) {
    const rows = await real.getAllAsync<{ date: string; intensity: string | null }>(
      `SELECT date, intensity FROM Entries WHERE user_id = ? AND entry_type = 'period'
       AND date >= ? AND date <= ? ORDER BY date, entry_id`,
      [user.user_id, first.date, addDateDays(first.date, 9)]);
    // Keep just the first contiguous period, never a second episode or notes.
    for (const row of rows) {
      if (row.date > today) break;
      if (anchor.some((day) => day.date === row.date)) continue;
      if (anchor.length && row.date !== addDateDays(anchor[anchor.length - 1].date, 1)) break;
      anchor.push({ date: row.date, intensity: ["light", "medium", "heavy"].includes(row.intensity ?? "") ? row.intensity : null });
    }
  }
  const bytes = await Crypto.getRandomBytesAsync(4);
  const seed = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  await decoy.runAsync(
    `INSERT INTO Users (user_id, first_name, last_name, birth_date, auth_type, created_at)
     VALUES (1, ?, ?, ?, 'local', ?)`, [user.first_name, user.last_name, user.birth_date, user.created_at]);
  await ensureSecuritySettings(decoy, 1);
  await decoy.runAsync("INSERT INTO DecoyHistory VALUES (1, ?, ?, ?, '')", [seed, createdDate, JSON.stringify(anchor)]);
  const wellness = await real.getFirstAsync<{ date: string; mood: string; energy: number; sleep_hours: number | null; water_glasses: number | null }>(
    `SELECT date, mood, energy, sleep_hours, water_glasses FROM WellnessCheckIns
     WHERE user_id = ? ORDER BY date LIMIT 1`, [user.user_id]);
  if (wellness && validDate(wellness.date) && wellness.date >= createdDate && wellness.date <= today) {
    await decoy.runAsync(
      `INSERT INTO WellnessCheckIns (user_id, date, mood, energy, sleep_hours, water_glasses, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
      [wellness.date, wellness.mood, wellness.energy, wellness.sleep_hours,
        wellness.sleep_hours === null ? wellness.water_glasses : null, `${wellness.date}T18:00:00.000Z`]);
  }
}

/** Separate handle + transaction: never attach the real DB or copy its credentials. */
export async function populateDecoy(real: SQLiteDatabase, decoy: SQLiteDatabase, today = localDateKey()) {
  await decoy.execAsync(createAllTables);
  await ensureDuressColumns(decoy);
  await ensureWellnessFeatureTables(decoy);
  await decoy.execAsync(`CREATE TABLE IF NOT EXISTS DecoyHistory (
    id INTEGER PRIMARY KEY CHECK (id = 1), seed INTEGER NOT NULL,
    created_date TEXT NOT NULL, period_anchor TEXT NOT NULL, generated_through TEXT NOT NULL
  );`);
  await decoy.withTransactionAsync(async () => {
    let metadata = await decoy.getFirstAsync<Metadata>("SELECT * FROM DecoyHistory WHERE id = 1");
    if (!metadata) {
      await seedProfile(real, decoy, today);
      metadata = await decoy.getFirstAsync<Metadata>("SELECT * FROM DecoyHistory WHERE id = 1");
    }
    if (!metadata || metadata.generated_through >= today) return;
    const history = generateHistory({ seed: metadata.seed, createdDate: metadata.created_date,
      periodAnchor: JSON.parse(metadata.period_anchor), after: metadata.generated_through, through: today });
    for (const cycle of history.cycles) await decoy.runAsync(
      "INSERT INTO Cycles (user_id, start_date, end_date, created_at) VALUES (1, ?, ?, ?)",
      [cycle.start, cycle.end, `${cycle.start}T18:00:00.000Z`]);
    for (const entry of history.entries) await decoy.runAsync(
      "INSERT INTO Entries (user_id, date, entry_type, intensity) VALUES (1, ?, 'period', ?)", [entry.date, entry.intensity]);
    for (const checkin of history.wellness) await decoy.runAsync(
      `INSERT OR IGNORE INTO WellnessCheckIns (user_id, date, mood, energy, sleep_hours, water_glasses, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
      [checkin.date, checkin.mood, checkin.energy, checkin.sleep, checkin.water, `${checkin.date}T18:00:00.000Z`]);
    await decoy.runAsync("UPDATE DecoyHistory SET generated_through = ? WHERE id = 1", [today]);
  });
}

export function prepareDecoyDatabase(real: SQLiteDatabase): Promise<SQLiteDatabase> {
  if (!preparing) preparing = (async () => {
    const decoy = await open();
    await populateDecoy(real, decoy);
    return decoy;
  })().finally(() => { preparing = null; });
  return preparing;
}
