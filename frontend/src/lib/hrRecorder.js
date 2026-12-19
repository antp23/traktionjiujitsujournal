// Module-level Bluetooth HR recorder. It lives outside React so a recording
// keeps collecting samples while the user moves between pages of the notebook.
// Every change is mirrored to localStorage so a reload or tab close never
// loses recorded data.
import {
  DEFAULT_MAX_HR,
  HR_MEASUREMENT,
  HR_SERVICE,
  RECORDING_STORAGE_KEY,
  clearStored,
  isWebBluetoothAvailable,
  loadStored,
  parseHeartRateMeasurement,
  saveStored,
} from "./heartRate";

function emptyRecording() {
  return {
    active: false,
    startedAt: null,
    segmentStartedAt: null,
    endedAt: null,
    accumulatedMs: 0,
    samples: [],
    rr: [],
    deviceName: null,
    deviceId: null,
    maxHr: DEFAULT_MAX_HR,
    restored: false,
  };
}

function restoreFromStorage() {
  const stored = loadStored(RECORDING_STORAGE_KEY, null);
  if (!stored) return emptyRecording();
  if (stored.active) {
    // The page was reloaded mid-recording; the Bluetooth link is gone, so keep
    // the data and mark it stopped.
    const now = Date.now();
    return {
      ...emptyRecording(),
      ...stored,
      active: false,
      accumulatedMs: (stored.accumulatedMs || 0) + (stored.segmentStartedAt ? now - stored.segmentStartedAt : 0),
      segmentStartedAt: null,
      endedAt: stored.endedAt || now,
      restored: true,
    };
  }
  return { ...emptyRecording(), ...stored };
}

let state = {
  recording: restoreFromStorage(),
  status: "idle", // idle | connecting | connected | reconnecting
  liveBpm: null,
  error: "",
};

const listeners = new Set();
let device = null;
let wantConnection = false;
let reconnectTimer = null;
let wakeLock = null;

function emit() {
  listeners.forEach((fn) => fn());
}

function setState(patch) {
  state = { ...state, ...patch };
  emit();
}

function setRecording(updater) {
  const next = typeof updater === "function" ? updater(state.recording) : updater;
  state = { ...state, recording: next };
  saveStored(RECORDING_STORAGE_KEY, next);
  emit();
}

export function getRecorderState() {
  return state;
}

export function subscribeRecorder(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function elapsedSeconds(recording, now = Date.now()) {
  const running = recording.active && recording.segmentStartedAt ? now - recording.segmentStartedAt : 0;
  return ((recording.accumulatedMs || 0) + Math.max(0, running)) / 1000;
}

async function requestWakeLock() {
  try {
    if (navigator.wakeLock?.request) wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    /* unsupported or denied */
  }
}

function releaseWakeLock() {
  try { wakeLock?.release?.(); } catch { /* ignore */ }
  wakeLock = null;
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.recording.active) requestWakeLock();
  });
  window.addEventListener("beforeunload", (e) => {
    if (state.recording.active) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

function onMeasurement(event) {
  const parsed = parseHeartRateMeasurement(event.target.value);
  if (!parsed) return;
  setState({ liveBpm: parsed.bpm });
  if (!state.recording.active) return;
  const t = Date.now();
  setRecording((prev) => ({
    ...prev,
    samples: parsed.bpm > 0 ? [...prev.samples, { t, bpm: parsed.bpm }] : prev.samples,
    rr: parsed.rrMs.length ? [...prev.rr, ...parsed.rrMs] : prev.rr,
  }));
}

async function subscribeToDevice(dev) {
  const server = dev.gatt.connected ? dev.gatt : await dev.gatt.connect();
  const service = await server.getPrimaryService(HR_SERVICE);
  const characteristic = await service.getCharacteristic(HR_MEASUREMENT);
  characteristic.removeEventListener("characteristicvaluechanged", onMeasurement);
  characteristic.addEventListener("characteristicvaluechanged", onMeasurement);
  await characteristic.startNotifications();
  setState({ status: "connected", error: "" });
}

function scheduleReconnect() {
  if (!wantConnection || reconnectTimer) return;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (!wantConnection || !device) return;
    try {
      await subscribeToDevice(device);
    } catch {
      scheduleReconnect();
    }
  }, 2000);
}

function onDisconnected() {
  setState({ liveBpm: null });
  if (!wantConnection) {
    setState({ status: "idle" });
    return;
  }
  // Samples already recorded stay put; keep retrying until the band is back in range.
  setState({ status: "reconnecting" });
  scheduleReconnect();
}

function attachDevice(dev) {
  if (device && device !== dev) device.removeEventListener("gattserverdisconnected", onDisconnected);
  device = dev;
  dev.removeEventListener("gattserverdisconnected", onDisconnected);
  dev.addEventListener("gattserverdisconnected", onDisconnected);
}

async function findKnownDevice() {
  const id = state.recording.deviceId;
  if (!id || !navigator.bluetooth?.getDevices) return null;
  try {
    const known = await navigator.bluetooth.getDevices();
    return known.find((d) => d.id === id) || null;
  } catch {
    return null;
  }
}

/** Connect. Pass { pick: true } to always open the device chooser. */
export async function connectMonitor({ pick = false } = {}) {
  if (!isWebBluetoothAvailable()) return null;
  setState({ status: "connecting", error: "" });
  try {
    let dev = pick ? null : device;
    if (!dev && !pick) dev = await findKnownDevice();
    if (!dev) {
      dev = await navigator.bluetooth.requestDevice({
        filters: [{ services: [HR_SERVICE] }],
        optionalServices: [HR_SERVICE],
      });
    }
    attachDevice(dev);
    wantConnection = true;
    await subscribeToDevice(dev);
    setRecording((prev) => ({
      ...prev,
      deviceName: dev.name || prev.deviceName || "Heart rate monitor",
      deviceId: dev.id,
    }));
    return dev;
  } catch (e) {
    wantConnection = false;
    setState({ status: "idle" });
    if (e?.name !== "NotFoundError") {
      setState({ error: e?.message || "Could not connect to the heart rate monitor." });
    }
    return null;
  }
}

export async function startRecording(maxHr) {
  setState({ error: "" });
  if (!device?.gatt?.connected) {
    const dev = await connectMonitor();
    if (!dev) return false;
  }
  const t = Date.now();
  setRecording((prev) => {
    const continuing = prev.samples.length > 0;
    return {
      ...(continuing ? prev : emptyRecording()),
      deviceName: device?.name || prev.deviceName,
      deviceId: device?.id || prev.deviceId,
      active: true,
      restored: false,
      startedAt: continuing ? prev.startedAt || t : t,
      segmentStartedAt: t,
      endedAt: null,
      maxHr: continuing ? prev.maxHr : maxHr,
    };
  });
  requestWakeLock();
  return true;
}

export function stopRecording() {
  const t = Date.now();
  setRecording((prev) => ({
    ...prev,
    active: false,
    accumulatedMs: (prev.accumulatedMs || 0) + (prev.segmentStartedAt ? t - prev.segmentStartedAt : 0),
    segmentStartedAt: null,
    endedAt: t,
  }));
  releaseWakeLock();
}

export function disconnectMonitor() {
  wantConnection = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try { device?.gatt?.disconnect(); } catch { /* ignore */ }
  setState({ status: "idle", liveBpm: null });
}

export function discardRecording() {
  if (state.recording.active) stopRecording();
  clearStored(RECORDING_STORAGE_KEY);
  setRecording(emptyRecording());
}

export function setRecordingMaxHr(maxHr) {
  if (!state.recording.active) setRecording((prev) => ({ ...prev, maxHr }));
}

export function isMonitorConnected() {
  return !!device?.gatt?.connected;
}
