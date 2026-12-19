import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { Bluetooth, BluetoothOff, Heart, Play, Square, Save, RotateCcw } from "lucide-react";
import { createSession, getSessions, saveSessionHeartRate, apiErrorMessage } from "../lib/api";
import {
  DEFAULT_MAX_HR,
  MAX_HR_STORAGE_KEY,
  ZONES,
  formatDuration,
  formatZoneTime,
  isWebBluetoothAvailable,
  loadStored,
  localToday,
  saveStored,
  summarizeSamples,
  zoneIndexFor,
} from "../lib/heartRate";
import {
  connectMonitor,
  discardRecording,
  disconnectMonitor,
  elapsedSeconds,
  getRecorderState,
  setRecordingMaxHr,
  startRecording,
  stopRecording,
  subscribeRecorder,
} from "../lib/hrRecorder";

const SESSION_TYPES = [
  ["gi", "Gi"], ["no-gi", "No-Gi"], ["open_mat", "Open Mat"],
  ["drilling", "Drilling"], ["competition_prep", "Comp Prep"],
];
const TYPE_LABEL = Object.fromEntries(SESSION_TYPES);

const STATUS_LABEL = {
  idle: "Not connected",
  connecting: "Connecting…",
  connected: "Connected",
  reconnecting: "Disconnected, reconnecting…",
};

function BluetoothHelp({ compact = false }) {
  return (
    <div className={`${compact ? "" : "mt-4"} bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-3 text-sm leading-relaxed`}>
      <p className="font-medium mb-1">Bluetooth isn&apos;t available in this browser.</p>
      <p>
        On iPhone, open this notebook in the <span className="font-medium">Bluefy</span> browser.
        On a computer, use <span className="font-medium">Chrome</span> or <span className="font-medium">Edge</span>.
        Make sure Heart Rate Broadcast is turned on for your Whoop 4.0.
      </p>
    </div>
  );
}

export default function HeartRate() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const presetSessionId = searchParams.get("session") || "";
  const bluetoothOk = isWebBluetoothAvailable();

  const { recording, status, liveBpm, error } = useSyncExternalStore(subscribeRecorder, getRecorderState);
  const [maxHr, setMaxHr] = useState(() => {
    const stored = Number(loadStored(MAX_HR_STORAGE_KEY, DEFAULT_MAX_HR));
    return stored >= 80 && stored <= 240 ? stored : DEFAULT_MAX_HR;
  });
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!recording.active) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [recording.active]);

  const elapsed = useMemo(() => elapsedSeconds(recording, now), [recording, now]);
  const zoneMaxHr = recording.maxHr || Number(maxHr) || DEFAULT_MAX_HR;
  const summary = useMemo(
    () => summarizeSamples(recording.samples, recording.rr, zoneMaxHr, elapsed),
    [recording.samples, recording.rr, zoneMaxHr, elapsed],
  );

  const changeMaxHr = (value) => {
    const n = Number(value);
    setMaxHr(value === "" ? "" : n);
    if (n >= 80 && n <= 240) {
      saveStored(MAX_HR_STORAGE_KEY, n);
      setRecordingMaxHr(n);
    }
  };

  // ── Save to a session ──────────────────────────────────────────────────
  const [sessions, setSessions] = useState([]);
  const [saveMode, setSaveMode] = useState("existing");
  const [targetSessionId, setTargetSessionId] = useState(presetSessionId);
  const [newSession, setNewSession] = useState({ date: localToday(), session_type: "gi", duration_minutes: "" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [savedSessionId, setSavedSessionId] = useState(null);
  const [savedSummary, setSavedSummary] = useState(null);
  // If creating a new session succeeds but saving HR fails, retry against the
  // session already created instead of creating duplicates.
  const createdSessionRef = useRef(null);

  useEffect(() => {
    getSessions({ limit: 30 })
      .then((r) => {
        const list = Array.isArray(r.data) ? r.data : [];
        setSessions(list);
        if (!presetSessionId && list.length) setTargetSessionId(list[0].session_id);
        if (!presetSessionId && !list.length) setSaveMode("new");
      })
      .catch(() => {});
  }, [presetSessionId]);

  const hasData = recording.samples.length > 0;
  const canSave = hasData && !recording.active;

  const buildPayload = () => ({
    hr_avg: summary.avg,
    hr_max: summary.max,
    hr_min: summary.min,
    hr_duration_seconds: summary.durationSeconds,
    hr_zones_json: summary.zones,
    hrv_rmssd_ms: summary.rmssd,
    hr_source: "whoop_ble",
    hr_device_name: recording.deviceName || null,
    hr_max_hr: recording.maxHr || maxHr,
    hr_recorded_at: recording.startedAt ? new Date(recording.startedAt).toISOString() : null,
  });

  const saveToSession = async (e) => {
    e.preventDefault();
    setSaving(true);
    setSaveError("");
    try {
      let sessionId = targetSessionId;
      if (saveMode === "new") {
        const minutes = newSession.duration_minutes
          ? parseInt(newSession.duration_minutes, 10)
          : Math.max(1, Math.min(480, Math.round(summary.durationSeconds / 60) || 60));
        if (!createdSessionRef.current) {
          const created = await createSession({
            date: newSession.date,
            session_type: newSession.session_type,
            duration_minutes: minutes,
          });
          createdSessionRef.current = created.data.session_id;
        }
        sessionId = createdSessionRef.current;
      }
      if (!sessionId) throw new Error("Pick a session first.");
      await saveSessionHeartRate(sessionId, buildPayload());
      setSavedSummary(summary);
      discardRecording();
      setSavedSessionId(sessionId);
    } catch (err) {
      setSaveError(err?.message && !err?.response ? err.message : apiErrorMessage(err, "Could not save heart-rate data."));
    } finally {
      setSaving(false);
    }
  };

  const connected = status === "connected";
  const zoneTotal = Object.values(summary.zones).reduce((a, b) => a + b, 0);
  const liveZone = liveBpm ? zoneIndexFor(liveBpm, Number(maxHr) || DEFAULT_MAX_HR) : -1;
  const inputCls = "w-full bg-white border border-gray-200 text-gray-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-purple-500";

  if (savedSessionId) {
    return (
      <div className="max-w-2xl space-y-4">
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5">
          <h1 className="text-lg font-semibold text-emerald-800 mb-1">Heart rate saved</h1>
          <p className="text-sm text-emerald-700">
            Avg {savedSummary?.avg} bpm · Max {savedSummary?.max} bpm{savedSummary?.rmssd != null ? ` · HRV ${savedSummary.rmssd} ms` : ""}
          </p>
        </div>
        <div className="flex gap-3">
          <button onClick={() => navigate(`/sessions/${savedSessionId}`)}
            className="bg-purple-600 hover:bg-purple-500 text-white px-4 py-2 rounded-lg text-sm font-medium">
            View session
          </button>
          <button onClick={() => { discardRecording(); setSavedSessionId(null); }} className="text-gray-500 hover:text-gray-800 px-4 py-2 text-sm">
            Record another
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Heart Rate</h1>
        <p className="text-sm text-gray-400 mt-0.5">Record your Whoop 4.0 heart rate over Bluetooth during class.</p>
      </div>

      {/* Live panel */}
      <div className="bg-gray-50/60 border border-gray-100 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-medium">
            {connected ? <Bluetooth className="w-4 h-4 text-emerald-600" /> : <BluetoothOff className="w-4 h-4 text-gray-400" />}
            <span className={connected ? "text-emerald-600" : status === "reconnecting" ? "text-amber-600" : "text-gray-500"}>
              {STATUS_LABEL[status]}
            </span>
            {recording.deviceName && <span className="text-gray-400">· {recording.deviceName}</span>}
          </div>
          {recording.active && (
            <span className="flex items-center gap-1.5 text-xs font-medium text-red-500">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" /> REC
            </span>
          )}
        </div>

        <div className="flex items-end justify-between">
          <div className="flex items-end gap-2">
            <Heart className={`w-8 h-8 mb-2 ${liveBpm ? "text-red-500" : "text-gray-300"}`} />
            <span className="text-6xl font-bold text-gray-900 tabular-nums leading-none">{liveBpm ?? "--"}</span>
            <span className="text-gray-400 text-sm mb-1">bpm</span>
          </div>
          <div className="text-right">
            <div className="text-3xl font-semibold text-gray-800 tabular-nums">{formatDuration(elapsed)}</div>
            <div className="text-xs text-gray-400">
              {liveZone >= 0 ? `${ZONES[liveZone].label} · ${ZONES[liveZone].name}` : "elapsed"}
            </div>
          </div>
        </div>

        {!bluetoothOk && <BluetoothHelp compact />}
        {error && <p className="text-sm text-red-500">{error}</p>}
        {recording.restored && hasData && (
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
            Restored an unfinished recording from this device ({recording.samples.length} samples kept).
            Save it below, or press Record to keep recording.
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {bluetoothOk && !connected && status !== "connecting" && (
            <button onClick={() => connectMonitor()}
              className="flex items-center gap-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 px-4 py-2 rounded-lg text-sm font-medium">
              <Bluetooth className="w-4 h-4" /> {status === "reconnecting" ? "Reconnect now" : "Connect"}
            </button>
          )}
          {!recording.active ? (
            <button onClick={() => startRecording(Number(maxHr) || DEFAULT_MAX_HR)} disabled={!bluetoothOk || status === "connecting"}
              className="flex items-center gap-1.5 bg-red-500 hover:bg-red-400 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-medium">
              <Play className="w-4 h-4" /> {hasData ? "Resume recording" : "Record HR"}
            </button>
          ) : (
            <button onClick={stopRecording}
              className="flex items-center gap-1.5 bg-gray-800 hover:bg-gray-700 text-white px-4 py-2 rounded-lg text-sm font-medium">
              <Square className="w-4 h-4" /> Stop
            </button>
          )}
          {(connected || status === "reconnecting") && !recording.active && (
            <button onClick={disconnectMonitor} className="text-gray-500 hover:text-gray-800 px-3 py-2 text-sm">Disconnect</button>
          )}
          {hasData && !recording.active && (
            <button onClick={() => { discardRecording(); setSavedSessionId(null); }} className="flex items-center gap-1.5 text-gray-500 hover:text-red-500 px-3 py-2 text-sm">
              <RotateCcw className="w-4 h-4" /> Discard
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs text-gray-500">
          <label htmlFor="maxhr">Max HR for zones</label>
          <input id="maxhr" type="number" min={80} max={240} value={maxHr} onChange={(e) => changeMaxHr(e.target.value)}
            disabled={recording.active}
            className="w-20 bg-white border border-gray-200 text-gray-800 rounded-lg px-2 py-1 text-sm disabled:opacity-60" />
          <span className="text-gray-400">bpm</span>
        </div>
      </div>

      {/* Summary */}
      {hasData && (
        <div className="bg-gray-50/60 border border-gray-100 rounded-xl p-5 space-y-4">
          <h2 className="text-gray-800 font-semibold">Recording summary</h2>
          <div className="grid grid-cols-4 gap-3 text-center">
            {[
              ["Avg", summary.avg],
              ["Max", summary.max],
              ["Min", summary.min],
              ["HRV", summary.rmssd != null ? summary.rmssd : "--"],
            ].map(([label, value]) => (
              <div key={label} className="bg-white border border-gray-100 rounded-xl p-3">
                <p className="text-gray-900 font-bold text-lg tabular-nums">{value ?? "--"}</p>
                <p className="text-gray-400 text-xs">{label === "HRV" ? "HRV RMSSD ms" : `${label} bpm`}</p>
              </div>
            ))}
          </div>
          <div className="space-y-1.5">
            {ZONES.map((z) => {
              const secs = summary.zones[z.key] || 0;
              const pct = zoneTotal ? Math.round((secs / zoneTotal) * 100) : 0;
              return (
                <div key={z.key} className="flex items-center gap-2 text-xs">
                  <span className="w-28 text-gray-500">{z.label} · {z.name}</span>
                  <div className="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden">
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: z.color }} />
                  </div>
                  <span className="w-12 text-right text-gray-600 tabular-nums">{formatZoneTime(secs)}</span>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-gray-400">
            {recording.samples.length} samples · {formatDuration(summary.durationSeconds)} recorded
            {summary.rmssd == null ? " · No RR intervals received, so HRV is unavailable" : ""}
          </p>
        </div>
      )}

      {/* Save */}
      {hasData && (
        <form onSubmit={saveToSession} className="bg-gray-50/60 border border-gray-100 rounded-xl p-5 space-y-3">
          <h2 className="text-gray-800 font-semibold">Save to a session</h2>
          {recording.active && <p className="text-xs text-gray-500">Stop the recording to save it.</p>}
          <div className="flex gap-2">
            {[["existing", "Existing session"], ["new", "New session"]].map(([mode, label]) => (
              <button key={mode} type="button" onClick={() => setSaveMode(mode)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium ${saveMode === mode ? "bg-purple-600 text-white" : "bg-white border border-gray-200 text-gray-500"}`}>
                {label}
              </button>
            ))}
          </div>

          {saveMode === "existing" ? (
            <select value={targetSessionId} onChange={(e) => setTargetSessionId(e.target.value)} className={inputCls}>
              <option value="">Pick a session…</option>
              {sessions.map((s) => (
                <option key={s.session_id} value={s.session_id}>
                  {format(parseISO(s.date), "EEE, MMM d")} · {TYPE_LABEL[s.session_type] || s.session_type}
                  {s.focus_area ? ` · ${s.focus_area}` : ""}{s.hr_avg != null ? " (has HR)" : ""}
                </option>
              ))}
            </select>
          ) : (
            <div className="grid grid-cols-3 gap-3">
              <input type="date" required value={newSession.date}
                onChange={(e) => setNewSession((n) => ({ ...n, date: e.target.value }))} className={inputCls} />
              <select value={newSession.session_type}
                onChange={(e) => setNewSession((n) => ({ ...n, session_type: e.target.value }))} className={inputCls}>
                {SESSION_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <input type="number" min={1} max={480} placeholder={`${Math.max(1, Math.round(summary.durationSeconds / 60))} min`}
                value={newSession.duration_minutes}
                onChange={(e) => setNewSession((n) => ({ ...n, duration_minutes: e.target.value }))} className={inputCls} />
            </div>
          )}

          {saveError && <p className="text-sm text-red-500">{saveError}</p>}
          <button type="submit" disabled={!canSave || saving || (saveMode === "existing" && !targetSessionId)}
            className="flex items-center gap-1.5 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-medium">
            <Save className="w-4 h-4" /> {saving ? "Saving…" : "Save HR"}
          </button>
        </form>
      )}

      {/* Recent saved HR */}
      {sessions.some((s) => s.hr_avg != null) && (
        <div className="bg-gray-50/60 border border-gray-100 rounded-xl p-5">
          <h2 className="text-gray-800 font-semibold mb-3">Recent sessions with heart rate</h2>
          <div className="space-y-2">
            {sessions.filter((s) => s.hr_avg != null).slice(0, 8).map((s) => (
              <Link key={s.session_id} to={`/sessions/${s.session_id}`}
                className="flex items-center justify-between bg-white border border-gray-100 hover:border-purple-500/40 rounded-lg px-3 py-2 text-sm">
                <span className="text-gray-700">
                  {format(parseISO(s.date), "EEE, MMM d")} · {TYPE_LABEL[s.session_type] || s.session_type}
                </span>
                <span className="text-gray-500 tabular-nums">avg {Math.round(s.hr_avg)} · max {s.hr_max} bpm</span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
