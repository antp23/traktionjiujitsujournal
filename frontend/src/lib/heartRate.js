// Bluetooth SIG Heart Rate Profile helpers (service 0x180D, characteristic 0x2A37).
// Pure functions so the packet parsing and stats math stay easy to reason about.

// String UUIDs (short names first, then full 128-bit). Some Web Bluetooth
// implementations, notably Bluefy on iOS, mishandle numeric 16-bit UUIDs.
export const HR_SERVICE = "heart_rate";
export const HR_SERVICE_UUID = "0000180d-0000-1000-8000-00805f9b34fb";
export const HR_MEASUREMENT = "heart_rate_measurement";
export const HR_MEASUREMENT_UUID = "00002a37-0000-1000-8000-00805f9b34fb";

export const DEFAULT_MAX_HR = 190;
export const MAX_HR_STORAGE_KEY = "bjj_hr_max_hr";
export const RECORDING_STORAGE_KEY = "bjj_hr_recording_v1";

// A gap longer than this between samples (e.g. phone out of range) is not
// credited to any zone, so disconnects don't inflate zone time.
export const MAX_SAMPLE_GAP_SECONDS = 5;

export const ZONES = [
  { key: "zone1", label: "Zone 1", name: "Easy", min: 0.5, color: "#94a3b8" },
  { key: "zone2", label: "Zone 2", name: "Light", min: 0.6, color: "#38bdf8" },
  { key: "zone3", label: "Zone 3", name: "Moderate", min: 0.7, color: "#34d399" },
  { key: "zone4", label: "Zone 4", name: "Hard", min: 0.8, color: "#fbbf24" },
  { key: "zone5", label: "Zone 5", name: "Max", min: 0.9, color: "#ef4444" },
];

/**
 * Parse a Heart Rate Measurement (0x2A37) value.
 * Flags byte: bit 0 = HR format (0 uint8, 1 uint16 LE); bit 3 = Energy
 * Expended present (uint16); bit 4 = RR-Intervals present (uint16 LE each,
 * units of 1/1024 s).
 * Returns { bpm, rrMs: number[], energyExpended, contact }.
 */
export function parseHeartRateMeasurement(view) {
  if (!view || view.byteLength < 2) return null;
  const flags = view.getUint8(0);
  let offset = 1;
  let bpm;
  if (flags & 0x01) {
    if (view.byteLength < offset + 2) return null;
    bpm = view.getUint16(offset, true);
    offset += 2;
  } else {
    bpm = view.getUint8(offset);
    offset += 1;
  }

  const contactBits = (flags >> 1) & 0x03;
  const contact = contactBits >= 2 ? contactBits === 3 : null;

  let energyExpended = null;
  if (flags & 0x08) {
    if (view.byteLength >= offset + 2) energyExpended = view.getUint16(offset, true);
    offset += 2;
  }

  const rrMs = [];
  if (flags & 0x10) {
    while (offset + 1 < view.byteLength) {
      const raw = view.getUint16(offset, true);
      offset += 2;
      if (raw > 0) rrMs.push((raw * 1000) / 1024);
    }
  }
  return { bpm, rrMs, energyExpended, contact };
}

/** Zone index 0..4 for a bpm, or -1 when below 50% of max HR. */
export function zoneIndexFor(bpm, maxHr) {
  const pct = bpm / maxHr;
  let idx = -1;
  ZONES.forEach((z, i) => {
    if (pct >= z.min) idx = i;
  });
  return idx;
}

/**
 * RMSSD in ms from successive RR intervals (ms). Differences larger than
 * 250 ms are treated as artefacts/gaps and skipped. Needs >= 2 intervals.
 */
export function computeRmssd(rrMs) {
  if (!rrMs || rrMs.length < 2) return null;
  let sumSq = 0;
  let count = 0;
  for (let i = 1; i < rrMs.length; i += 1) {
    const prev = rrMs[i - 1];
    const cur = rrMs[i];
    if (prev < 250 || prev > 2000 || cur < 250 || cur > 2000) continue;
    const d = cur - prev;
    if (Math.abs(d) > 250) continue;
    sumSq += d * d;
    count += 1;
  }
  if (count === 0) return null;
  return Math.round(Math.sqrt(sumSq / count) * 10) / 10;
}

/**
 * Summarize recorded samples.
 * samples: [{ t: epoch ms, bpm }]
 */
export function summarizeSamples(samples, rrMs, maxHr, elapsedSeconds) {
  const valid = (samples || []).filter((s) => s.bpm >= 20 && s.bpm <= 260);
  const zones = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };
  if (valid.length === 0) {
    return {
      count: 0, avg: null, max: null, min: null, zones,
      rmssd: computeRmssd(rrMs), durationSeconds: Math.round(elapsedSeconds || 0),
    };
  }
  let sum = 0;
  let max = -Infinity;
  let min = Infinity;
  valid.forEach((s, i) => {
    sum += s.bpm;
    if (s.bpm > max) max = s.bpm;
    if (s.bpm < min) min = s.bpm;
    const next = valid[i + 1];
    let dt = next ? (next.t - s.t) / 1000 : 1;
    if (!(dt > 0)) dt = 0;
    if (dt > MAX_SAMPLE_GAP_SECONDS) dt = MAX_SAMPLE_GAP_SECONDS;
    const zi = zoneIndexFor(s.bpm, maxHr);
    if (zi >= 0) zones[ZONES[zi].key] += dt;
  });
  Object.keys(zones).forEach((k) => { zones[k] = Math.round(zones[k]); });
  return {
    count: valid.length,
    avg: Math.round((sum / valid.length) * 10) / 10,
    max,
    min,
    zones,
    rmssd: computeRmssd(rrMs),
    durationSeconds: Math.round(elapsedSeconds || 0),
  };
}

export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  return `${h ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

export function formatZoneTime(seconds) {
  const s = Math.round(seconds || 0);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function localToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isWebBluetoothAvailable() {
  return typeof navigator !== "undefined" && !!navigator.bluetooth
    && typeof navigator.bluetooth.requestDevice === "function";
}

export function loadStored(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function saveStored(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: keep going from memory */
  }
}

export function clearStored(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
