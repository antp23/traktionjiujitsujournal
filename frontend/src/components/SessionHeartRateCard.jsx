import { Link } from "react-router-dom";
import { Heart } from "lucide-react";
import { ZONES, formatDuration, formatZoneTime } from "../lib/heartRate";

const SOURCE_LABEL = { whoop_ble: "Whoop (Bluetooth)" };

export default function SessionHeartRateCard({ session }) {
  const sessionId = session.session_id;
  if (session.hr_avg == null) {
    return (
      <div className="bg-gray-50/60 border border-gray-100 rounded-xl p-4 flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm text-gray-500">
          <Heart className="w-4 h-4 text-gray-300" /> No heart-rate recording for this session.
        </div>
        <Link to={`/heart-rate?session=${sessionId}`} className="text-sm text-purple-600 hover:text-purple-700 font-medium">
          Record HR
        </Link>
      </div>
    );
  }

  const zones = session.hr_zones_json || {};
  const total = ZONES.reduce((sum, z) => sum + (zones[z.key] || 0), 0);

  return (
    <div className="bg-gray-50/60 border border-gray-100 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-gray-800 font-semibold flex items-center gap-2">
          <Heart className="w-4 h-4 text-red-500" /> Heart Rate
        </h2>
        <Link to={`/heart-rate?session=${sessionId}`} className="text-xs text-purple-600 hover:text-purple-700">
          Replace recording
        </Link>
      </div>

      <div className="grid grid-cols-4 gap-3 text-center">
        {[
          ["Avg bpm", session.hr_avg != null ? Math.round(session.hr_avg) : "--"],
          ["Max bpm", session.hr_max ?? "--"],
          ["Min bpm", session.hr_min ?? "--"],
          ["HRV ms", session.hrv_rmssd_ms != null ? session.hrv_rmssd_ms : "--"],
        ].map(([label, value]) => (
          <div key={label} className="bg-white border border-gray-100 rounded-xl p-2.5">
            <p className="text-gray-900 font-bold text-lg tabular-nums">{value}</p>
            <p className="text-gray-400 text-xs">{label}</p>
          </div>
        ))}
      </div>

      {total > 0 && (
        <div className="space-y-1.5">
          {ZONES.map((z) => {
            const secs = zones[z.key] || 0;
            const pct = Math.round((secs / total) * 100);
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
      )}

      <p className="text-xs text-gray-400">
        {session.hr_duration_seconds != null ? `${formatDuration(session.hr_duration_seconds)} recorded · ` : ""}
        {SOURCE_LABEL[session.hr_source] || session.hr_source || "Bluetooth HR monitor"}
        {session.hr_device_name ? ` · ${session.hr_device_name}` : ""}
        {session.hr_max_hr ? ` · zones based on max HR ${session.hr_max_hr}` : ""}
      </p>
    </div>
  );
}
