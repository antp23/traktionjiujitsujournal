// Weight helpers for the Insights page: window stats and a client-side
// CSV parser for VeSync / Apple Health exports. Nothing here is estimated.
import { addDays, format, parseISO, subDays } from "date-fns";

export const KG_TO_LBS = 2.20462262185;

const round2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

/** Local wall-clock minute "YYYY-MM-DDTHH:MM" (what the API stores). */
export function localMinute(d = new Date()) {
  return format(d, "yyyy-MM-dd'T'HH:mm");
}

export function dayOf(entry) {
  return (entry.recorded_at || "").slice(0, 10);
}

/** Entries whose date falls inside the last `days` days (inclusive of today). */
export function weightInWindow(entries, days, today = new Date()) {
  const start = format(subDays(today, days - 1), "yyyy-MM-dd");
  const end = format(today, "yyyy-MM-dd");
  return (entries || [])
    .filter((e) => dayOf(e) >= start && dayOf(e) <= end)
    .slice()
    .sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : a.recorded_at > b.recorded_at ? 1 : 0));
}

/** Stats over chronologically ordered entries in a window. */
export function weightStats(entries) {
  const list = entries || [];
  if (!list.length) return { count: 0 };
  const latest = list[list.length - 1];
  const first = list[0];
  const weights = list.map((e) => e.weight_lbs);
  const start7 = format(subDays(parseISO(dayOf(latest)), 6), "yyyy-MM-dd");
  const recent = list.filter((e) => dayOf(e) >= start7).map((e) => e.weight_lbs);
  const withFat = [...list].reverse().find((e) => e.body_fat_pct != null);
  return {
    count: list.length,
    latest,
    latestLbs: latest.weight_lbs,
    changeLbs: list.length >= 2 ? round2(latest.weight_lbs - first.weight_lbs) : null,
    avg7d: recent.length ? round2(recent.reduce((a, b) => a + b, 0) / recent.length) : null,
    minLbs: Math.min(...weights),
    maxLbs: Math.max(...weights),
    bodyFat: withFat ? withFat.body_fat_pct : null,
    bodyFatDate: withFat ? dayOf(withFat) : null,
  };
}

/** Trailing 7-day moving average per entry (by date). */
export function movingAverage7(entries) {
  return entries.map((e, i) => {
    const start = format(subDays(parseISO(dayOf(e)), 6), "yyyy-MM-dd");
    const vals = [];
    for (let j = i; j >= 0; j -= 1) {
      if (dayOf(entries[j]) < start) break;
      vals.push(entries[j].weight_lbs);
    }
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  });
}

export function fmtLbs(x, digits = 1) {
  if (x == null || Number.isNaN(x)) return "--";
  return Number(x).toFixed(digits);
}

export function fmtDelta(x) {
  if (x == null) return "--";
  const v = Math.round(x * 10) / 10;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} lb`;
}

export function addDaysIso(day, n) {
  return format(addDays(parseISO(day), n), "yyyy-MM-dd");
}

// ── CSV import ──────────────────────────────────────────────────────────────

function detectDelimiter(line) {
  const counts = [[",", 0], [";", 0], ["\t", 0]];
  let inQ = false;
  for (const ch of line) {
    if (ch === '"') inQ = !inQ;
    if (inQ) continue;
    const hit = counts.find((c) => c[0] === ch);
    if (hit) hit[1] += 1;
  }
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

/** Split CSV text into rows of cells (handles quotes, CRLF, BOM). */
export function parseCsvRows(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/).find((l) => l.trim()) || "";
  const delim = detectDelimiter(firstLine);
  const rows = [];
  let row = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 1; } else inQ = false;
      } else cell += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === delim) {
      row.push(cell); cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const norm = (h) => String(h || "").toLowerCase().replace(/[_\s]+/g, " ").trim();

function findCol(headers, test) {
  return headers.findIndex((h) => test(norm(h)));
}

function parseNumber(raw) {
  if (raw == null) return null;
  const m = String(raw).replace(",", ".").match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function pad(n) { return String(n).padStart(2, "0"); }

/** Parse a date cell into "YYYY-MM-DD" or null. Ambiguous D/M/Y prefers M/D/Y. */
export function parseDateCell(raw) {
  const s = String(raw || "").trim();
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let a = Number(m[1]);
    let b = Number(m[2]);
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    if (a > 12 && b <= 12) [a, b] = [b, a];
    return `${y}-${pad(a)}-${pad(b)}`;
  }
  m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(m[2])}`;
  m = s.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
  return null;
}

/** Parse a time cell (or a datetime cell) into "HH:MM"; defaults to 00:00. */
export function parseTimeCell(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/(?:^|[T\s])(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp])\.?[Mm]?\.?/);
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[3].toLowerCase() === "p") h += 12;
    return `${pad(h)}:${m[2]}`;
  }
  const m2 = s.match(/(?:^|[T\s])(\d{1,2}):(\d{2})/);
  if (m2 && Number(m2[1]) < 24) return `${pad(m2[1])}:${m2[2]}`;
  return "00:00";
}

function unitFromText(text) {
  const s = String(text || "").toLowerCase();
  if (/\bkg\b|kilogram/.test(s)) return "kg";
  if (/\bst\b|stone/.test(s)) return "st";
  if (/\blbs?\b|pound/.test(s)) return "lb";
  return null;
}

/**
 * Parse a VeSync / Apple Health(-style) CSV export.
 * Returns { entries, skipped, columns } where entries are ready for
 * POST /weight/bulk with source "vesync_csv".
 */
export function parseWeightCsv(text, { source = "vesync_csv" } = {}) {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return { entries: [], skipped: 0, error: "No data rows found in the file." };
  // Find the header row (some exports start with a title line).
  let headerIdx = rows.findIndex((r) => r.some((c) => /weight|date|time/i.test(c)));
  if (headerIdx < 0) headerIdx = 0;
  const headers = rows[headerIdx];

  const dateCol = findCol(headers, (h) => /^(measurement |start |end )?date( ?time)?$/.test(h) || h === "day");
  const dateTimeCol = dateCol >= 0 ? dateCol : findCol(headers, (h) => h.includes("date"));
  const timeCol = findCol(headers, (h) => h === "time" || h === "measurement time");
  const lbCol = findCol(headers, (h) => h.includes("weight") && unitFromText(h) === "lb");
  const kgCol = findCol(headers, (h) => h.includes("weight") && unitFromText(h) === "kg");
  const stCol = findCol(headers, (h) => h.includes("weight") && unitFromText(h) === "st");
  const anyWeightCol = findCol(headers, (h) => h.includes("weight") && !h.includes("goal") && !h.includes("change"));
  const unitCol = findCol(headers, (h) => h === "unit" || h === "units" || h === "weight unit");
  const fatCol = findCol(headers, (h) => h.includes("body fat") || h.includes("bodyfat") || h === "fat" || h === "fat %");
  const bmiCol = findCol(headers, (h) => h === "bmi" || h.startsWith("bmi"));

  if (dateTimeCol < 0) return { entries: [], skipped: 0, error: "Couldn't find a date column." };
  if (anyWeightCol < 0) return { entries: [], skipped: 0, error: "Couldn't find a weight column." };

  const entries = [];
  let skipped = 0;
  for (const r of rows.slice(headerIdx + 1)) {
    const dateRaw = r[dateTimeCol];
    const day = parseDateCell(dateRaw);
    if (!day) { skipped += 1; continue; }
    const timeRaw = timeCol >= 0 && r[timeCol] ? r[timeCol] : dateRaw;
    const time = parseTimeCell(timeRaw);

    let lbs = null;
    const cellUnit = (col) => (col >= 0 ? unitFromText(r[col]) : null);
    if (lbCol >= 0 && parseNumber(r[lbCol]) != null) {
      const n = parseNumber(r[lbCol]);
      const u = cellUnit(lbCol);
      lbs = u === "kg" ? n * KG_TO_LBS : u === "st" ? n * 14 : n;
    } else if (kgCol >= 0 && parseNumber(r[kgCol]) != null) {
      lbs = parseNumber(r[kgCol]) * KG_TO_LBS;
    } else if (stCol >= 0 && parseNumber(r[stCol]) != null) {
      lbs = parseNumber(r[stCol]) * 14;
    } else {
      const raw = r[anyWeightCol];
      const n = parseNumber(raw);
      if (n != null) {
        const unit = unitFromText(raw) || (unitCol >= 0 ? unitFromText(r[unitCol]) : null) || unitFromText(headers[anyWeightCol]);
        lbs = unit === "kg" ? n * KG_TO_LBS : unit === "st" ? n * 14 : n;
      }
    }
    if (lbs == null || !(lbs > 0 && lbs < 1500)) { skipped += 1; continue; }

    const entry = {
      recorded_at: `${day}T${time}`,
      weight_lbs: round2(lbs),
      source,
    };
    const fat = fatCol >= 0 ? parseNumber(r[fatCol]) : null;
    if (fat != null && fat >= 0 && fat <= 80) entry.body_fat_pct = round2(fat);
    const bmi = bmiCol >= 0 ? parseNumber(r[bmiCol]) : null;
    if (bmi != null && bmi > 0 && bmi <= 200) entry.bmi = round2(bmi);
    entries.push(entry);
  }
  return {
    entries,
    skipped,
    columns: {
      date: headers[dateTimeCol],
      time: timeCol >= 0 ? headers[timeCol] : null,
      weight: headers[lbCol >= 0 ? lbCol : kgCol >= 0 ? kgCol : anyWeightCol],
    },
  };
}
