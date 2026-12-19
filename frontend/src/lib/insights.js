// Pure calculations for the Insights page. Everything here is derived from
// real session rows and stored Oura daily rows; nothing is estimated.
import { addDays, format, parseISO, startOfWeek, subDays } from "date-fns";

export const WINDOWS = [
  { key: 14, label: "14D" },
  { key: 30, label: "30D" },
  { key: 90, label: "90D" },
];

export const TYPE_GROUPS = [
  { key: "gi", label: "Gi", color: "#4b348d" },
  { key: "nogi", label: "No-Gi", color: "#1f4f8f" },
  { key: "other", label: "Other", color: "#9ca3af" },
];

export function isoDate(d) {
  return format(d, "yyyy-MM-dd");
}

export function windowStart(days, today = new Date()) {
  return isoDate(subDays(today, days - 1));
}

export function nextDay(dateStr) {
  return isoDate(addDays(parseISO(dateStr), 1));
}

function typeGroup(t) {
  if (t === "gi") return "gi";
  if (t === "no-gi" || t === "no_gi") return "nogi";
  return "other";
}

export function mean(values) {
  const v = values.filter((x) => x != null && !Number.isNaN(x));
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

export function round1(x) {
  return x == null ? null : Math.round(x * 10) / 10;
}

/** Sessions inside the window that were attended. */
export function sessionsInWindow(sessions, days, today = new Date()) {
  const start = windowStart(days, today);
  const end = isoDate(today);
  return (sessions || []).filter(
    (s) => s.attended !== false && s.date && s.date >= start && s.date <= end,
  );
}

export function ouraInWindow(rows, days, today = new Date()) {
  const start = windowStart(days, today);
  const end = isoDate(today);
  return (rows || [])
    .filter((r) => r.date >= start && r.date <= end)
    .slice()
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function volumeStats(sessions) {
  const minutes = { gi: 0, nogi: 0, other: 0 };
  const counts = { gi: 0, nogi: 0, other: 0 };
  let total = 0;
  sessions.forEach((s) => {
    const g = typeGroup(s.session_type);
    const m = s.duration_minutes || 0;
    minutes[g] += m;
    counts[g] += 1;
    total += m;
  });
  return {
    sessions: sessions.length,
    hours: round1(total / 60),
    hoursByGroup: { gi: round1(minutes.gi / 60), nogi: round1(minutes.nogi / 60), other: round1(minutes.other / 60) },
    countsByGroup: counts,
    avgMinutes: sessions.length ? Math.round(total / sessions.length) : null,
    daysTrained: new Set(sessions.map((s) => s.date)).size,
  };
}

export function exertionStats(sessions) {
  const hr = sessions.filter((s) => s.hr_avg != null).sort((a, b) => (a.date < b.date ? -1 : 1));
  const zones = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };
  let zoneSessions = 0;
  hr.forEach((s) => {
    if (s.hr_zones_json && typeof s.hr_zones_json === "object") {
      zoneSessions += 1;
      Object.keys(zones).forEach((k) => { zones[k] += Number(s.hr_zones_json[k]) || 0; });
    }
  });
  const maxes = hr.map((s) => s.hr_max).filter((x) => x != null);
  const hrv = hr.map((s) => s.hrv_rmssd_ms).filter((x) => x != null);
  const peakSession = maxes.length ? hr.find((s) => s.hr_max === Math.max(...maxes)) : null;
  return {
    sessions: hr,
    count: hr.length,
    avgBpm: round1(mean(hr.map((s) => s.hr_avg))),
    peakBpm: maxes.length ? Math.max(...maxes) : null,
    peakDate: peakSession?.date || null,
    highIntensitySeconds: zoneSessions ? zones.zone4 + zones.zone5 : null,
    zones: zoneSessions ? zones : null,
    zoneSessions,
    avgHrv: round1(mean(hrv)),
  };
}

export function recoveryStats(rows) {
  return {
    days: rows.length,
    avgReadiness: round1(mean(rows.map((r) => r.readiness_score))),
    avgSleepScore: round1(mean(rows.map((r) => r.sleep_score))),
    avgHrv: round1(mean(rows.map((r) => r.hrv_avg))),
    avgRhr: round1(mean(rows.map((r) => r.resting_hr))),
    avgSleepMinutes: (() => {
      const m = mean(rows.map((r) => r.total_sleep_minutes));
      return m == null ? null : Math.round(m);
    })(),
    lowReadinessDays: rows.filter((r) => r.readiness_score != null && r.readiness_score < 70).length,
  };
}

/**
 * Readiness on mornings after a training day vs mornings after a rest day.
 * Oura dates a night's readiness to the day you wake up, so the morning
 * after training on day D is the Oura row for D+1.
 */
export function trainingVsRecovery(allSessions, ouraRows) {
  const trained = new Set(
    (allSessions || []).filter((s) => s.attended !== false && s.date).map((s) => s.date),
  );
  const afterTraining = [];
  const afterRest = [];
  ouraRows.forEach((r) => {
    if (r.readiness_score == null) return;
    const prev = isoDate(subDays(parseISO(r.date), 1));
    (trained.has(prev) ? afterTraining : afterRest).push(r.readiness_score);
  });
  return {
    afterTraining: { n: afterTraining.length, avg: round1(mean(afterTraining)) },
    afterRest: { n: afterRest.length, avg: round1(mean(afterRest)) },
    enough: afterTraining.length >= 2 && afterRest.length >= 2,
  };
}

/** Weekly buckets (Mon-Sun) covering the window, split by type group. */
export function weeklyVolume(sessions, days, today = new Date()) {
  const start = parseISO(windowStart(days, today));
  const firstWeek = startOfWeek(start, { weekStartsOn: 1 });
  const weeks = [];
  for (let w = firstWeek; w <= today; w = addDays(w, 7)) {
    weeks.push({ weekStart: isoDate(w), label: format(w, "MMM d"), gi: 0, nogi: 0, other: 0, total: 0 });
  }
  sessions.forEach((s) => {
    const key = isoDate(startOfWeek(parseISO(s.date), { weekStartsOn: 1 }));
    const bucket = weeks.find((w) => w.weekStart === key);
    if (!bucket) return;
    const h = (s.duration_minutes || 0) / 60;
    bucket[typeGroup(s.session_type)] += h;
    bucket.total += h;
  });
  weeks.forEach((w) => {
    w.gi = round1(w.gi); w.nogi = round1(w.nogi); w.other = round1(w.other); w.total = round1(w.total);
  });
  return weeks;
}

export function fmtHours(h) {
  if (h == null) return "--";
  return `${(Math.round(h * 10) / 10).toFixed(1)}h`;
}

export function fmtMinutes(mins) {
  if (mins == null) return "--";
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

export function fmtSecondsAsMinutes(secs) {
  if (secs == null) return "--";
  return fmtMinutes(Math.round(secs / 60));
}
