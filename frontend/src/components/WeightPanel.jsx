import { useMemo, useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import { ChevronDown, ChevronUp, Scale, Trash2, Upload } from "lucide-react";
import {
  API_BASE_URL,
  apiErrorMessage,
  createWeight,
  deleteWeight,
  saveWeightBulk,
} from "../lib/api";
import { fmtLbs, localMinute, parseWeightCsv } from "../lib/weight";

const CARD = "bg-white rounded-2xl p-5 border border-gray-100 shadow-sm";
const INPUT = "w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-purple-200 focus:border-purple-400";
const LABEL = "block text-[11px] uppercase tracking-wider text-gray-400 font-semibold mb-1";

export const SHORTCUT_ENDPOINT = `${API_BASE_URL && !API_BASE_URL.includes("localhost") ? API_BASE_URL : "https://bjj-tracker-api-lc3n.onrender.com"}/weight/bulk`;

const SHORTCUT_JSON = `{
  "entries": [
    { "recorded_at": "2026-12-19T07:05:00-05:00", "weight_lbs": 185.2, "source": "apple_health" }
  ]
}`;

function sourceLabel(s) {
  if (s === "apple_health") return "Apple Health";
  if (s === "vesync_csv") return "CSV import";
  if (s === "ios_shortcut") return "Shortcut";
  if (s === "manual" || !s) return "Manual";
  return s;
}

function fmtWhen(recordedAt) {
  try {
    return format(parseISO(recordedAt), "MMM d, yyyy h:mm a");
  } catch {
    return recordedAt;
  }
}

/** Weight trend: daily weigh-ins with a trailing 7-day moving average. */
export function WeightTrendChart({ entries, ma }) {
  const [active, setActive] = useState(null);
  const W = 640;
  const H = 220;
  const pad = { l: 40, r: 10, t: 12, b: 36 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const n = entries.length;
  const times = entries.map((e) => parseISO(e.recorded_at).getTime());
  const t0 = Math.min(...times);
  const t1 = Math.max(...times);
  const x = (i) => (t1 === t0 ? pad.l + iw / 2 : pad.l + ((times[i] - t0) / (t1 - t0)) * iw);
  const vals = entries.map((e) => e.weight_lbs).concat(ma || []);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const span = Math.max(hi - lo, 1);
  lo = Math.floor((lo - span * 0.15) * 2) / 2;
  hi = Math.ceil((hi + span * 0.15) * 2) / 2;
  const y = (v) => pad.t + ih - ((v - lo) / (hi - lo)) * ih;
  const ticks = [lo, (lo + hi) / 2, hi].map((t) => Math.round(t * 10) / 10);
  const line = entries.map((e, i) => `${i ? "L" : "M"}${x(i)},${y(e.weight_lbs)}`).join(" ");
  const maLine = ma ? ma.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ") : "";
  const area = n > 1 ? `${line} L${x(n - 1)},${pad.t + ih} L${x(0)},${pad.t + ih} Z` : "";
  const labelCount = Math.min(n, 6);
  const labelIdx = new Set(
    Array.from({ length: labelCount }, (_, k) => (labelCount === 1 ? 0 : Math.round((k * (n - 1)) / (labelCount - 1)))),
  );
  const pick = (evt) => {
    const svg = evt.currentTarget;
    const rect = svg.getBoundingClientRect();
    const px = ((evt.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < n; i += 1) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    setActive(best);
  };
  const a = active != null ? entries[active] : null;
  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto touch-pan-y"
        role="img"
        aria-label="Weight trend"
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setActive(null)}
        onClick={pick}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#eef0f4" />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#9ca3af">{t}</text>
          </g>
        ))}
        {area && <path d={area} fill="#0ea5e9" opacity="0.08" />}
        {n > 1 && <path d={line} fill="none" stroke="#0ea5e9" strokeWidth="2" />}
        {ma && n > 1 && <path d={maLine} fill="none" stroke="#0369a1" strokeWidth="2.5" strokeDasharray="5 3" />}
        {entries.map((e, i) => (
          <g key={e.id || `${e.recorded_at}-${i}`}>
            <circle cx={x(i)} cy={y(e.weight_lbs)} r={n > 45 ? 2 : 3.5} fill="#0ea5e9" stroke="#fff" strokeWidth="1">
              <title>{`${fmtWhen(e.recorded_at)}: ${fmtLbs(e.weight_lbs)} lb${e.body_fat_pct != null ? `, body fat ${fmtLbs(e.body_fat_pct)}%` : ""}`}</title>
            </circle>
            {labelIdx.has(i) && (
              <text
                x={x(i)}
                y={H - 10}
                textAnchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}
                fontSize="10"
                fill="#9ca3af"
              >
                {format(parseISO(e.recorded_at), "MMM d")}
              </text>
            )}
          </g>
        ))}
        {a && (
          <g pointerEvents="none">
            <line x1={x(active)} x2={x(active)} y1={pad.t} y2={pad.t + ih} stroke="#94a3b8" strokeDasharray="3 3" />
            <circle cx={x(active)} cy={y(a.weight_lbs)} r="5" fill="#fff" stroke="#0ea5e9" strokeWidth="2" />
          </g>
        )}
        <text x={4} y={pad.t + 2} fontSize="9" fill="#9ca3af">lb</text>
      </svg>
      <p className="text-xs text-gray-500 mt-1 min-h-[1rem] tabular-nums" aria-live="polite">
        {a
          ? `${fmtWhen(a.recorded_at)} · ${fmtLbs(a.weight_lbs)} lb${a.body_fat_pct != null ? ` · body fat ${fmtLbs(a.body_fat_pct)}%` : ""}${ma ? ` · 7-day avg ${fmtLbs(ma[active])} lb` : ""}`
          : "Hover or tap the chart to see a weigh-in."}
      </p>
    </div>
  );
}

/** Log / sync weight: manual entry, recent list, CSV import, Shortcut setup. */
export default function WeightPanel({ entries, onChanged, open, onToggle }) {
  const [form, setForm] = useState({ weight: "", unit: "lb", bodyFat: "", when: localMinute(), note: "" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null); // { kind: "ok" | "err", text }
  const [importing, setImporting] = useState(false);
  const [showShortcut, setShowShortcut] = useState(false);
  const [confirmId, setConfirmId] = useState(null);
  const fileRef = useRef(null);

  const recent = useMemo(
    () => (entries || []).slice().sort((a, b) => (a.recorded_at < b.recorded_at ? 1 : -1)).slice(0, 8),
    [entries],
  );

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const w = Number(form.weight);
    if (!form.weight || !Number.isFinite(w) || w <= 0) {
      setMsg({ kind: "err", text: "Enter a weight." });
      return;
    }
    const body = {
      recorded_at: form.when || localMinute(),
      source: "manual",
    };
    if (form.unit === "kg") body.weight_kg = w; else body.weight_lbs = w;
    if (form.bodyFat !== "") body.body_fat_pct = Number(form.bodyFat);
    if (form.note.trim()) body.note = form.note.trim();
    setSaving(true);
    setMsg(null);
    try {
      const res = await createWeight(body);
      setMsg({ kind: "ok", text: res.data?.created === false ? "Updated that weigh-in." : "Weigh-in saved." });
      setForm((f) => ({ ...f, weight: "", bodyFat: "", note: "", when: localMinute() }));
      await onChanged();
    } catch (err) {
      setMsg({ kind: "err", text: apiErrorMessage(err, "Couldn't save the weigh-in.") });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id) => {
    setMsg(null);
    try {
      await deleteWeight(id);
      setConfirmId(null);
      await onChanged();
    } catch (err) {
      setMsg({ kind: "err", text: apiErrorMessage(err, "Couldn't delete that weigh-in.") });
    }
  };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    setMsg(null);
    try {
      const text = await file.text();
      const parsed = parseWeightCsv(text);
      if (parsed.error) {
        setMsg({ kind: "err", text: parsed.error });
        return;
      }
      if (!parsed.entries.length) {
        setMsg({ kind: "err", text: "No weigh-ins found in that file." });
        return;
      }
      let inserted = 0;
      let updated = 0;
      for (let i = 0; i < parsed.entries.length; i += 1000) {
        const res = await saveWeightBulk(parsed.entries.slice(i, i + 1000));
        inserted += res.data?.inserted || 0;
        updated += res.data?.updated || 0;
      }
      const skipped = parsed.skipped ? `${parsed.skipped} row${parsed.skipped === 1 ? "" : "s"} skipped` : "";
      setMsg({ kind: "ok", text: `Imported ${inserted + updated} weigh-in${inserted + updated === 1 ? "" : "s"} (${inserted} new, ${updated} updated)${skipped ? `, ${skipped}` : ""}.` });
      await onChanged();
    } catch (err) {
      setMsg({ kind: "err", text: apiErrorMessage(err, "Couldn't import that file.") });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className={CARD} id="weight-panel">
      <button type="button" onClick={onToggle} className="w-full flex items-center justify-between gap-2 text-left" aria-expanded={open}>
        <h2 className="text-sm font-semibold text-gray-800 flex items-center gap-2"><Scale className="w-4 h-4 text-sky-500" /> Log / sync weight</h2>
        <span className="text-gray-400">{open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}</span>
      </button>
      {open && (
        <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="space-y-5">
            <form onSubmit={submit} className="space-y-3">
              <p className="text-xs font-semibold text-gray-600">Quick weigh-in</p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={LABEL} htmlFor="w-weight">Weight</label>
                  <div className="flex gap-1">
                    <input id="w-weight" type="number" inputMode="decimal" step="0.1" min="0" className={INPUT} value={form.weight} onChange={set("weight")} placeholder="185.2" />
                    <select aria-label="Unit" className="rounded-lg border border-gray-200 px-2 text-sm text-gray-700" value={form.unit} onChange={set("unit")}>
                      <option value="lb">lb</option>
                      <option value="kg">kg</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className={LABEL} htmlFor="w-fat">Body fat % (optional)</label>
                  <input id="w-fat" type="number" inputMode="decimal" step="0.1" min="0" max="80" className={INPUT} value={form.bodyFat} onChange={set("bodyFat")} />
                </div>
              </div>
              <div>
                <label className={LABEL} htmlFor="w-when">Date & time</label>
                <input id="w-when" type="datetime-local" className={INPUT} value={form.when} onChange={set("when")} />
              </div>
              <div>
                <label className={LABEL} htmlFor="w-note">Note (optional)</label>
                <input id="w-note" type="text" maxLength={500} className={INPUT} value={form.note} onChange={set("note")} placeholder="e.g. morning, fasted" />
              </div>
              <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-700 disabled:opacity-60 text-white text-sm font-semibold">
                {saving ? "Saving…" : "Save weigh-in"}
              </button>
            </form>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-gray-600">Import a VeSync / Apple Health CSV</p>
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onFile} />
              <button type="button" disabled={importing} onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                <Upload className="w-4 h-4" /> {importing ? "Importing…" : "Choose CSV file"}
              </button>
              <p className="text-[11px] text-gray-400">Reads Date/Time, Weight (lb or kg), Body Fat % and BMI columns. Re-importing the same file won&apos;t create duplicates.</p>
            </div>

            <div>
              <button type="button" onClick={() => setShowShortcut((v) => !v)} className="text-xs text-purple-600 hover:text-purple-700 font-medium">
                {showShortcut ? "Hide" : "Show"} Apple Health iOS Shortcut setup
              </button>
              {showShortcut && (
                <div className="mt-2 rounded-xl bg-gray-50 border border-gray-100 p-3 text-xs text-gray-600 space-y-2">
                  <p>To sync automatically, a Shortcut can read your Weight samples from Apple Health and send them to:</p>
                  <code className="block break-all bg-white border border-gray-200 rounded-md px-2 py-1 text-[11px] text-gray-800">POST {SHORTCUT_ENDPOINT}</code>
                  <p>with JSON like:</p>
                  <pre className="bg-white border border-gray-200 rounded-md px-2 py-1 text-[11px] text-gray-800 overflow-x-auto">{SHORTCUT_JSON}</pre>
                  <p><code>weight_kg</code> works too. Each request needs your notebook sign-in token or a personal API key (header <code>x-session-token</code>, or <code>Authorization: Bearer …</code> for an API key). Entries with the same time and source update instead of duplicating.</p>
                </div>
              )}
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-gray-600 mb-2">Recent weigh-ins</p>
            {recent.length === 0 ? (
              <p className="text-sm text-gray-400">No weigh-ins logged yet.</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {recent.map((e) => (
                  <li key={e.id} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm text-gray-800 tabular-nums">
                        <span className="font-semibold">{fmtLbs(e.weight_lbs)} lb</span>
                        {e.body_fat_pct != null && <span className="text-gray-500"> · {fmtLbs(e.body_fat_pct)}% fat</span>}
                      </div>
                      <div className="text-[11px] text-gray-400 truncate">
                        {fmtWhen(e.recorded_at)} · {sourceLabel(e.source)}{e.note ? ` · ${e.note}` : ""}
                      </div>
                    </div>
                    {confirmId === e.id ? (
                      <div className="flex items-center gap-2 text-xs">
                        <button type="button" onClick={() => remove(e.id)} className="text-red-600 font-semibold">Delete</button>
                        <button type="button" onClick={() => setConfirmId(null)} className="text-gray-500">Cancel</button>
                      </div>
                    ) : (
                      <button type="button" aria-label={`Delete weigh-in from ${fmtWhen(e.recorded_at)}`} onClick={() => setConfirmId(e.id)} className="p-1.5 text-gray-300 hover:text-red-500">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {msg && (
        <p className={`mt-3 text-sm ${msg.kind === "err" ? "text-red-600" : "text-emerald-600"}`} role="status">{msg.text}</p>
      )}
    </div>
  );
}
