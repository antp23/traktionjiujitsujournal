import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { Activity, Clock, Heart, HeartPulse, Lightbulb, Moon, Scale } from "lucide-react";
import { getOuraData, getOuraStatus, getSessions, getWeight } from "../lib/api";
import { useAsyncData } from "../hooks/useAsyncData";
import LoadingSpinner from "../components/LoadingSpinner";
import WeightPanel, { WeightTrendChart } from "../components/WeightPanel";
import { ZONES, formatZoneTime } from "../lib/heartRate";
import {
  TYPE_GROUPS,
  WINDOWS,
  exertionStats,
  fmtHours,
  fmtMinutes,
  fmtSecondsAsMinutes,
  ouraInWindow,
  recoveryStats,
  sessionsInWindow,
  trainingVsRecovery,
  volumeStats,
  weeklyVolume,
} from "../lib/insights";
import {
  fmtDelta,
  fmtLbs,
  movingAverage7,
  weightInWindow,
  weightStats,
} from "../lib/weight";

const CARD = "bg-white rounded-2xl p-5 border border-gray-100 shadow-sm";

function KpiCard({ icon: Icon, title, iconColor = "text-purple-600", children }) {
  return (
    <div className={`${CARD} flex flex-col gap-2`}>
      <div className="flex items-center gap-2">
        <Icon className={`w-4 h-4 ${iconColor}`} />
        <h2 className="text-xs uppercase tracking-wider text-gray-400 font-semibold">{title}</h2>
      </div>
      {children}
    </div>
  );
}

function Big({ value, unit }) {
  return (
    <div className="flex items-baseline gap-1">
      <span className="text-3xl font-bold text-gray-900 tabular-nums">{value}</span>
      {unit && <span className="text-xs text-gray-400">{unit}</span>}
    </div>
  );
}

function Mini({ label, value }) {
  return (
    <div>
      <div className="text-sm font-semibold text-gray-800 tabular-nums">{value}</div>
      <div className="text-[11px] text-gray-400">{label}</div>
    </div>
  );
}

function Legend({ items }) {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-gray-500">
      {items.map((it) => (
        <span key={it.label} className="flex items-center gap-1.5">
          {it.line ? (
            <span className="inline-block w-4 h-0.5" style={{ background: it.color }} />
          ) : (
            <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: it.color }} />
          )}
          {it.label}
        </span>
      ))}
    </div>
  );
}

function EmptyNote({ children }) {
  return <p className="text-sm text-gray-400 py-6 text-center">{children}</p>;
}

/** Stacked weekly hours bar chart. */
function WeeklyVolumeChart({ weeks }) {
  const W = 640;
  const H = 220;
  const pad = { l: 34, r: 8, t: 10, b: 34 };
  const max = Math.max(1, ...weeks.map((w) => w.total));
  const niceMax = Math.ceil(max);
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const bw = Math.min(48, (iw / weeks.length) * 0.65);
  const labelEvery = Math.ceil(weeks.length / 8);
  const ticks = [0, 0.5, 1].map((f) => Math.round(niceMax * f * 10) / 10);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Weekly mat hours by type">
      {ticks.map((t) => {
        const y = pad.t + ih - (t / niceMax) * ih;
        return (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y} y2={y} stroke="#eef0f4" />
            <text x={pad.l - 6} y={y + 3} textAnchor="end" fontSize="10" fill="#9ca3af">{t}</text>
          </g>
        );
      })}
      {weeks.map((w, i) => {
        const cx = pad.l + (iw / weeks.length) * (i + 0.5);
        let yCursor = pad.t + ih;
        return (
          <g key={w.weekStart}>
            {TYPE_GROUPS.map((g) => {
              const h = (w[g.key] / niceMax) * ih;
              yCursor -= h;
              return h > 0 ? (
                <rect key={g.key} x={cx - bw / 2} y={yCursor} width={bw} height={h} fill={g.color}>
                  <title>{`${w.label}: ${g.label} ${w[g.key]}h`}</title>
                </rect>
              ) : null;
            })}
            {w.total > 0 && (
              <text x={cx} y={yCursor - 4} textAnchor="middle" fontSize="10" fill="#4b5563">{w.total}</text>
            )}
            {i % labelEvery === 0 && (
              <text x={cx} y={H - pad.b + 16} textAnchor="middle" fontSize="10" fill="#9ca3af">{w.label}</text>
            )}
          </g>
        );
      })}
      <text x={4} y={pad.t + 4} fontSize="9" fill="#9ca3af">h</text>
    </svg>
  );
}

/** Per-session avg/max BPM lines. */
function HrTrendChart({ sessions }) {
  const W = 640;
  const H = 200;
  const pad = { l: 34, r: 10, t: 10, b: 40 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const values = sessions.flatMap((s) => [s.hr_avg, s.hr_max]).filter((v) => v != null);
  const lo = Math.max(40, Math.floor((Math.min(...values) - 10) / 10) * 10);
  const hi = Math.ceil((Math.max(...values) + 10) / 10) * 10;
  const x = (i) => pad.l + (sessions.length === 1 ? iw / 2 : (iw * i) / (sessions.length - 1));
  const y = (v) => pad.t + ih - ((v - lo) / (hi - lo)) * ih;
  const path = (key) => sessions
    .map((s, i) => (s[key] == null ? null : `${x(i)},${y(s[key])}`))
    .filter(Boolean)
    .map((p, i) => `${i ? "L" : "M"}${p}`)
    .join(" ");
  const labelEvery = Math.ceil(sessions.length / 6);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Session heart rate trend">
      {[lo, Math.round((lo + hi) / 2), hi].map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#eef0f4" />
          <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#9ca3af">{t}</text>
        </g>
      ))}
      <path d={path("hr_max")} fill="none" stroke="#ef4444" strokeWidth="2" strokeDasharray="4 3" />
      <path d={path("hr_avg")} fill="none" stroke="#7c3aed" strokeWidth="2.5" />
      {sessions.map((s, i) => (
        <g key={s.session_id}>
          {s.hr_max != null && <circle cx={x(i)} cy={y(s.hr_max)} r="3" fill="#ef4444"><title>{`${s.date}: max ${s.hr_max} bpm`}</title></circle>}
          {s.hr_avg != null && <circle cx={x(i)} cy={y(s.hr_avg)} r="3.5" fill="#7c3aed"><title>{`${s.date}: avg ${Math.round(s.hr_avg)} bpm`}</title></circle>}
          {i % labelEvery === 0 && (
            <text x={x(i)} y={H - pad.b + 16} textAnchor="middle" fontSize="10" fill="#9ca3af">
              {format(parseISO(s.date), "MMM d")}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

/** Daily Oura readiness/sleep lines with training days shaded. */
function RecoveryTrendChart({ rows, trainedDates, days }) {
  const W = 640;
  const H = 220;
  const pad = { l: 30, r: 8, t: 10, b: 40 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const n = rows.length;
  const x = (i) => pad.l + (n === 1 ? iw / 2 : (iw * i) / (n - 1));
  const y = (v) => pad.t + ih - (Math.max(0, Math.min(100, v)) / 100) * ih;
  const line = (key) => {
    let d = "";
    let pen = false;
    rows.forEach((r, i) => {
      if (r[key] == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i)},${y(r[key])} `;
      pen = true;
    });
    return d.trim();
  };
  const bandW = n > 1 ? iw / (n - 1) : iw;
  const labelEvery = Math.ceil(n / (days > 30 ? 8 : 7));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Oura readiness and sleep trend">
      {rows.map((r, i) => trainedDates.has(r.date) ? (
        <rect key={`t-${r.date}`} x={Math.max(pad.l, x(i) - bandW / 2)} y={pad.t}
          width={Math.min(bandW, W - pad.r - Math.max(pad.l, x(i) - bandW / 2))} height={ih} fill="#7c3aed" opacity="0.08">
          <title>{`${r.date}: trained`}</title>
        </rect>
      ) : null)}
      {[0, 50, 70, 100].map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={t === 70 ? "#d1fae5" : "#eef0f4"} />
          <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#9ca3af">{t}</text>
        </g>
      ))}
      <path d={line("sleep_score")} fill="none" stroke="#6366f1" strokeWidth="2" strokeDasharray="4 3" />
      <path d={line("readiness_score")} fill="none" stroke="#10b981" strokeWidth="2.5" />
      {rows.map((r, i) => (
        <g key={r.date}>
          {r.readiness_score != null && (
            <circle cx={x(i)} cy={y(r.readiness_score)} r={n > 45 ? 1.8 : 3} fill="#10b981">
              <title>{`${r.date}: readiness ${r.readiness_score}${trainedDates.has(r.date) ? " (trained)" : ""}`}</title>
            </circle>
          )}
          {trainedDates.has(r.date) && (
            <circle cx={x(i)} cy={pad.t + ih + 8} r="3" fill="#7c3aed" />
          )}
          {i % labelEvery === 0 && (
            <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="#9ca3af">{r.date.slice(5)}</text>
          )}
        </g>
      ))}
    </svg>
  );
}

function buildTakeaways({ days, volume, exertion, recovery, compare, ouraConnected, hrSessions }) {
  const out = [];
  if (volume.sessions > 0) {
    const parts = [];
    if (volume.hoursByGroup.gi) parts.push(`${fmtHours(volume.hoursByGroup.gi)} gi`);
    if (volume.hoursByGroup.nogi) parts.push(`${fmtHours(volume.hoursByGroup.nogi)} no-gi`);
    if (volume.hoursByGroup.other) parts.push(`${fmtHours(volume.hoursByGroup.other)} other`);
    out.push(
      `${fmtHours(volume.hours)} on the mat across ${volume.sessions} session${volume.sessions === 1 ? "" : "s"} in the last ${days} days`
      + (parts.length ? ` (${parts.join(", ")})` : "")
      + (volume.avgMinutes ? `, averaging ${volume.avgMinutes} min per session.` : "."),
    );
  } else {
    out.push(`No attended sessions logged in the last ${days} days.`);
  }

  if (exertion.count > 0) {
    let t = `${exertion.count} session${exertion.count === 1 ? "" : "s"} with heart-rate data: average ${Math.round(exertion.avgBpm)} bpm`;
    if (exertion.peakBpm != null) t += `, peak ${exertion.peakBpm} bpm${exertion.peakDate ? ` on ${format(parseISO(exertion.peakDate), "MMM d")}` : ""}`;
    if (exertion.highIntensitySeconds != null) t += `, with ${fmtSecondsAsMinutes(exertion.highIntensitySeconds)} in zones 4–5`;
    out.push(`${t}.`);
  } else if (volume.sessions > 0) {
    out.push("No Whoop heart-rate recordings saved to sessions in this window yet.");
  }

  if (ouraConnected && recovery.days > 0) {
    const bits = [];
    if (recovery.avgReadiness != null) bits.push(`readiness ${Math.round(recovery.avgReadiness)}`);
    if (recovery.avgSleepScore != null) bits.push(`sleep score ${Math.round(recovery.avgSleepScore)}`);
    if (recovery.avgSleepMinutes != null) bits.push(`${fmtMinutes(recovery.avgSleepMinutes)} of sleep`);
    if (recovery.avgHrv != null) bits.push(`HRV ${Math.round(recovery.avgHrv)} ms`);
    if (bits.length) out.push(`Oura average over ${recovery.days} day${recovery.days === 1 ? "" : "s"}: ${bits.join(", ")}.`);
  }

  if (ouraConnected && compare.enough) {
    const diff = Math.round((compare.afterTraining.avg - compare.afterRest.avg) * 10) / 10;
    const dir = diff === 0 ? "the same as" : `${Math.abs(diff)} point${Math.abs(diff) === 1 ? "" : "s"} ${diff < 0 ? "lower" : "higher"} than`;
    out.push(
      `Readiness the morning after training averaged ${Math.round(compare.afterTraining.avg)} (${compare.afterTraining.n} mornings), ${dir} mornings after rest days (${Math.round(compare.afterRest.avg)}, ${compare.afterRest.n}).`,
    );
  }

  if (hrSessions.length >= 2) {
    const first = hrSessions[0];
    const last = hrSessions[hrSessions.length - 1];
    const d = Math.round(last.hr_avg - first.hr_avg);
    if (d !== 0) {
      out.push(`Average heart rate went from ${Math.round(first.hr_avg)} bpm on ${format(parseISO(first.date), "MMM d")} to ${Math.round(last.hr_avg)} bpm on ${format(parseISO(last.date), "MMM d")} (${d > 0 ? "+" : ""}${d}).`);
    }
  }
  return out.slice(0, 4);
}

export default function Insights() {
  const [days, setDays] = useState(30);
  const [weightPanelOpen, setWeightPanelOpen] = useState(false);

  const loader = useCallback(async () => {
    const [sessionsRes, statusRes] = await Promise.all([
      getSessions({ limit: 500 }),
      getOuraStatus().catch(() => ({ data: { connected: false, unavailable: true } })),
    ]);
    const connected = !!statusRes.data?.connected;
    let oura = [];
    if (connected) {
      try {
        const d = await getOuraData(95);
        oura = Array.isArray(d.data) ? d.data : [];
      } catch {
        oura = [];
      }
    }
    let weight = [];
    let weightUnavailable = false;
    try {
      const w = await getWeight({ days: "all" });
      weight = Array.isArray(w.data?.entries) ? w.data.entries : [];
    } catch {
      weightUnavailable = true;
    }
    return {
      sessions: Array.isArray(sessionsRes.data) ? sessionsRes.data : [],
      ouraConnected: connected,
      oura,
      weight,
      weightUnavailable,
    };
  }, []);
  const { data, loading, error, setData } = useAsyncData(loader, { fallbackError: "Failed to load insights" });

  const computed = useMemo(() => {
    if (!data) return null;
    const inWindow = sessionsInWindow(data.sessions, days);
    const ouraRows = ouraInWindow(data.oura, days);
    const volume = volumeStats(inWindow);
    const exertion = exertionStats(inWindow);
    const recovery = recoveryStats(ouraRows);
    // Include the day before the window so the first morning can be classified.
    const compare = trainingVsRecovery(data.sessions, ouraRows);
    const weeks = weeklyVolume(inWindow, days);
    const trainedDates = new Set(inWindow.map((s) => s.date));
    const takeaways = buildTakeaways({
      days, volume, exertion, recovery, compare,
      ouraConnected: data.ouraConnected, hrSessions: exertion.sessions,
    });
    const weightWindow = weightInWindow(data.weight, days);
    const weight = weightStats(weightWindow);
    const weightMa = weightWindow.length >= 3 ? movingAverage7(weightWindow) : null;
    const allWeight = (data.weight || []).slice().sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : 1));
    const latestOverall = allWeight.length ? allWeight[allWeight.length - 1] : null;
    return {
      inWindow, ouraRows, volume, exertion, recovery, compare, weeks, trainedDates, takeaways,
      weightWindow, weight, weightMa, allWeight, latestOverall,
    };
  }, [data, days]);

  if (loading) return <LoadingSpinner />;
  if (error) return <div className="bg-red-50 border border-red-200 text-red-600 p-4 rounded-xl text-center">{error}</div>;

  const { ouraRows, volume, exertion, recovery, compare, weeks, trainedDates, takeaways } = computed;
  const { weightWindow, weight, weightMa, allWeight, latestOverall } = computed;
  const weightUnavailable = !!data.weightUnavailable;
  const refreshWeight = async () => {
    try {
      const w = await getWeight({ days: "all" });
      setData((prev) => ({
        ...prev,
        weight: Array.isArray(w.data?.entries) ? w.data.entries : [],
        weightUnavailable: false,
      }));
    } catch {
      /* keep the current view; the panel shows its own error */
    }
  };
  const openWeightPanel = () => {
    setWeightPanelOpen(true);
    setTimeout(() => document.getElementById("weight-panel")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  };
  const ouraConnected = data.ouraConnected;

  return (
    <div className="space-y-5 max-w-5xl">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Insights</h1>
          <p className="text-sm text-gray-400 mt-0.5">Training volume, Whoop heart rate, Oura recovery, and weight at a glance.</p>
        </div>
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1" role="tablist" aria-label="Timeframe">
          {WINDOWS.map((w) => (
            <button key={w.key} type="button" onClick={() => setDays(w.key)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${days === w.key ? "bg-white text-purple-700 shadow-sm" : "text-gray-500 hover:text-gray-800"}`}>
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <KpiCard icon={Clock} title="Mat Volume">
          <Big value={fmtHours(volume.hours)} unit={`last ${days} days`} />
          <div className="grid grid-cols-3 gap-2 mt-1">
            <Mini label="Gi" value={fmtHours(volume.hoursByGroup.gi)} />
            <Mini label="No-Gi" value={fmtHours(volume.hoursByGroup.nogi)} />
            <Mini label="Other" value={fmtHours(volume.hoursByGroup.other)} />
          </div>
          <p className="text-xs text-gray-400">
            {volume.sessions} session{volume.sessions === 1 ? "" : "s"}
            {volume.avgMinutes ? ` · avg ${volume.avgMinutes} min` : ""}
          </p>
        </KpiCard>

        <KpiCard icon={Heart} title="Exertion (HR)" iconColor="text-red-500">
          {exertion.count > 0 ? (
            <>
              <Big value={Math.round(exertion.avgBpm)} unit="avg bpm" />
              <div className="grid grid-cols-3 gap-2 mt-1">
                <Mini label="Peak bpm" value={exertion.peakBpm ?? "--"} />
                <Mini label="Zones 4–5" value={fmtSecondsAsMinutes(exertion.highIntensitySeconds)} />
                <Mini label="HR sessions" value={exertion.count} />
              </div>
            </>
          ) : (
            <div className="text-sm text-gray-500">
              <p className="font-medium text-gray-700">No HR sessions yet</p>
              <p className="text-xs text-gray-400 mt-1">Save a Whoop recording to a session to see exertion here.</p>
              <Link to="/heart-rate" className="inline-block mt-2 text-sm text-purple-600 hover:text-purple-700 font-medium">Record HR →</Link>
            </div>
          )}
        </KpiCard>

        <KpiCard icon={Moon} title="Recovery (Oura)" iconColor="text-indigo-500">
          {!ouraConnected ? (
            <div className="text-sm text-gray-500">
              <p className="font-medium text-gray-700">Oura not connected</p>
              <Link to="/recovery" className="inline-block mt-2 text-sm text-purple-600 hover:text-purple-700 font-medium">Open Recovery →</Link>
            </div>
          ) : recovery.days === 0 ? (
            <div className="text-sm text-gray-500">
              <p className="font-medium text-gray-700">No Oura data in this window</p>
              <Link to="/recovery" className="inline-block mt-2 text-sm text-purple-600 hover:text-purple-700 font-medium">Sync on Recovery →</Link>
            </div>
          ) : (
            <>
              <Big value={recovery.avgReadiness != null ? Math.round(recovery.avgReadiness) : "--"} unit="avg readiness" />
              <div className="grid grid-cols-3 gap-2 mt-1">
                <Mini label="Sleep score" value={recovery.avgSleepScore != null ? Math.round(recovery.avgSleepScore) : "--"} />
                <Mini label="HRV ms" value={recovery.avgHrv != null ? Math.round(recovery.avgHrv) : "--"} />
                <Mini label="RHR bpm" value={recovery.avgRhr != null ? Math.round(recovery.avgRhr) : "--"} />
              </div>
              {recovery.avgSleepMinutes != null && (
                <p className="text-xs text-gray-400">Avg sleep {fmtMinutes(recovery.avgSleepMinutes)} · {recovery.days} days</p>
              )}
            </>
          )}
        </KpiCard>

        <KpiCard icon={HeartPulse} title="Training vs Recovery" iconColor="text-emerald-600">
          {!ouraConnected ? (
            <div className="text-sm text-gray-500">
              <p>Needs Oura readiness data.</p>
              <Link to="/recovery" className="inline-block mt-2 text-sm text-purple-600 hover:text-purple-700 font-medium">Open Recovery →</Link>
            </div>
          ) : compare.enough ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-purple-50 rounded-xl p-2.5 text-center">
                  <div className="text-2xl font-bold text-purple-800 tabular-nums">{Math.round(compare.afterTraining.avg)}</div>
                  <div className="text-[11px] text-purple-600">after training · {compare.afterTraining.n}</div>
                </div>
                <div className="bg-gray-50 rounded-xl p-2.5 text-center">
                  <div className="text-2xl font-bold text-gray-800 tabular-nums">{Math.round(compare.afterRest.avg)}</div>
                  <div className="text-[11px] text-gray-500">after rest · {compare.afterRest.n}</div>
                </div>
              </div>
              <p className="text-xs text-gray-400">Average readiness the morning after.</p>
            </>
          ) : (
            <p className="text-sm text-gray-500">
              More data needed: {compare.afterTraining.n} morning{compare.afterTraining.n === 1 ? "" : "s"} after training and {compare.afterRest.n} after rest days in this window (need at least 2 of each).
            </p>
          )}
        </KpiCard>

        <KpiCard icon={Scale} title="Weight" iconColor="text-sky-500">
          {weightUnavailable ? (
            <p className="text-sm text-gray-500">Weight data isn&apos;t available right now.</p>
          ) : weight.count > 0 ? (
            <>
              <Big value={fmtLbs(weight.latestLbs)} unit="lb latest" />
              <div className="grid grid-cols-3 gap-2 mt-1">
                <Mini label={`change · ${days}D`} value={fmtDelta(weight.changeLbs)} />
                <Mini label="7-day avg" value={weight.avg7d != null ? `${fmtLbs(weight.avg7d)} lb` : "--"} />
                <Mini label="Body fat" value={weight.bodyFat != null ? `${fmtLbs(weight.bodyFat)}%` : "--"} />
              </div>
              <p className="text-xs text-gray-400">
                {weight.count} weigh-in{weight.count === 1 ? "" : "s"} in the last {days} days
              </p>
            </>
          ) : (
            <div className="text-sm text-gray-500">
              <p className="font-medium text-gray-700">No weigh-ins yet</p>
              <p className="text-xs text-gray-400 mt-1">
                {latestOverall
                  ? `Last weigh-in was ${fmtLbs(latestOverall.weight_lbs)} lb on ${format(parseISO(latestOverall.recorded_at), "MMM d")}, outside this window.`
                  : "Log a weigh-in or import your VeSync / Apple Health data."}
              </p>
              <button type="button" onClick={openWeightPanel} className="inline-block mt-2 text-sm text-purple-600 hover:text-purple-700 font-medium">Log weight →</button>
            </div>
          )}
        </KpiCard>
      </div>

      {/* Volume trend */}
      <div className={CARD}>
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <h2 className="text-sm font-semibold text-gray-800 flex items-center gap-2"><Activity className="w-4 h-4 text-purple-600" /> Weekly mat hours</h2>
          <Legend items={TYPE_GROUPS.map((g) => ({ label: g.label, color: g.color }))} />
        </div>
        {volume.sessions > 0 ? <WeeklyVolumeChart weeks={weeks} /> : <EmptyNote>No sessions in this window.</EmptyNote>}
      </div>

      {/* HR trend */}
      <div className={CARD}>
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <h2 className="text-sm font-semibold text-gray-800 flex items-center gap-2"><Heart className="w-4 h-4 text-red-500" /> Session heart rate</h2>
          {exertion.count > 0 && (
            <Legend items={[{ label: "Avg BPM", color: "#7c3aed", line: true }, { label: "Max BPM", color: "#ef4444", line: true }]} />
          )}
        </div>
        {exertion.count > 0 ? (
          <div className="space-y-4">
            <HrTrendChart sessions={exertion.sessions} />
            {exertion.zones && (() => {
              const total = Object.values(exertion.zones).reduce((a, b) => a + b, 0);
              return (
                <div>
                  <p className="text-xs text-gray-400 mb-2">Time in zones across {exertion.zoneSessions} HR session{exertion.zoneSessions === 1 ? "" : "s"}</p>
                  {total > 0 && (
                    <div className="flex h-3 rounded-full overflow-hidden bg-gray-100">
                      {ZONES.map((z) => (
                        <div key={z.key} style={{ width: `${(exertion.zones[z.key] / total) * 100}%`, background: z.color }} title={`${z.label}: ${formatZoneTime(exertion.zones[z.key])}`} />
                      ))}
                    </div>
                  )}
                  <div className="grid grid-cols-5 gap-2 mt-2 text-center">
                    {ZONES.map((z) => (
                      <div key={z.key}>
                        <div className="text-xs font-semibold text-gray-700 tabular-nums">{formatZoneTime(exertion.zones[z.key])}</div>
                        <div className="text-[11px] text-gray-400">{z.label}</div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        ) : (
          <EmptyNote>
            No HR sessions yet. <Link to="/heart-rate" className="text-purple-600 hover:text-purple-700 font-medium">Record HR</Link> and save it to a session.
          </EmptyNote>
        )}
      </div>

      {/* Recovery trend */}
      <div className={CARD}>
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <h2 className="text-sm font-semibold text-gray-800 flex items-center gap-2"><Moon className="w-4 h-4 text-indigo-500" /> Oura readiness & sleep</h2>
          {ouraConnected && ouraRows.length > 0 && (
            <Legend items={[
              { label: "Readiness", color: "#10b981", line: true },
              { label: "Sleep score", color: "#6366f1", line: true },
              { label: "Training day", color: "#7c3aed" },
            ]} />
          )}
        </div>
        {!ouraConnected ? (
          <EmptyNote>Oura isn&apos;t connected. <Link to="/recovery" className="text-purple-600 hover:text-purple-700 font-medium">Open Recovery</Link> to connect it.</EmptyNote>
        ) : ouraRows.length === 0 ? (
          <EmptyNote>No Oura data in this window. <Link to="/recovery" className="text-purple-600 hover:text-purple-700 font-medium">Sync on Recovery</Link>.</EmptyNote>
        ) : (
          <>
            <RecoveryTrendChart rows={ouraRows} trainedDates={trainedDates} days={days} />
            <p className="text-xs text-gray-400 mt-1">Shaded bands and purple dots mark days you trained. Readiness is dated to the morning you woke up.</p>
          </>
        )}
      </div>

      {/* Weight trend */}
      <div className={CARD}>
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <h2 className="text-sm font-semibold text-gray-800 flex items-center gap-2"><Scale className="w-4 h-4 text-sky-500" /> Weight trend</h2>
          {weight.count > 0 && (
            <Legend items={[
              { label: "Weight", color: "#0ea5e9", line: true },
              ...(weightMa ? [{ label: "7-day avg", color: "#0369a1", line: true }] : []),
            ]} />
          )}
        </div>
        {weightUnavailable ? (
          <EmptyNote>Weight data isn&apos;t available right now.</EmptyNote>
        ) : weight.count > 0 ? (
          <>
            <WeightTrendChart entries={weightWindow} ma={weightMa} />
            <p className="text-xs text-gray-400 mt-1">
              Low {fmtLbs(weight.minLbs)} lb · high {fmtLbs(weight.maxLbs)} lb in the last {days} days.
            </p>
          </>
        ) : (
          <EmptyNote>
            No weigh-ins in this window.{" "}
            <button type="button" onClick={openWeightPanel} className="text-purple-600 hover:text-purple-700 font-medium">Log or import weight</button>
          </EmptyNote>
        )}
      </div>

      {/* Takeaways */}
      <div className={CARD}>
        <h2 className="text-sm font-semibold text-gray-800 flex items-center gap-2 mb-3"><Lightbulb className="w-4 h-4 text-amber-500" /> Quick takeaways</h2>
        <ul className="space-y-2">
          {takeaways.map((t, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-gray-600">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-500 mt-2 flex-shrink-0" />
              <span>{t}</span>
            </li>
          ))}
        </ul>
      </div>
      <WeightPanel
        entries={allWeight}
        onChanged={refreshWeight}
        open={weightPanelOpen}
        onToggle={() => setWeightPanelOpen((v) => !v)}
      />
    </div>
  );
}
