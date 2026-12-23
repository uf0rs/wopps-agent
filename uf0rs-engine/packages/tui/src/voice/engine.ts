import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export interface Recognizer {
  readonly language: string
  readonly display: string
}

export interface AudioDevice {
  readonly id: string
  readonly name: string
  readonly default: boolean
}

export type EngineEvent =
  | { readonly type: "ready"; readonly language: string; readonly display: string; readonly available: readonly Recognizer[] }
  | { readonly type: "result"; readonly text: string; readonly confidence: number }
  | { readonly type: "rejected"; readonly text: string }
  | { readonly type: "status"; readonly code: "loading" | "download" | "microphone"; readonly percent?: number }
  | { readonly type: "error"; readonly message: string }

export interface VoiceEngineHandlers {
  readonly onEvent: (event: EngineEvent) => void
  readonly onExit: (code: number | null, stderr: string) => void
}

export interface VoiceEngineHandle {
  start(): void
  stop(): void
  /** Opens the microphone; the recording session begins. */
  resume(): void
  /** Cuts the phrase being said right now, decodes it and closes the microphone. */
  flush(): void
}

export interface VoiceEngineOptions {
  /** Recognition language culture ("ru-RU"); empty means auto-detect. */
  readonly lang?: string
  /** Whisper model size: "" (small, fast) or "medium" (accurate, slower). */
  readonly model?: string
  /** Test hook: transcribe this wav file instead of opening the microphone. */
  readonly wavFile?: string
}

export type VoiceEngineFactory = (
  handlers: VoiceEngineHandlers,
  options?: VoiceEngineOptions,
) => VoiceEngineHandle

/**
 * Recognition runs on Whisper (faster-whisper, CPU int8): one multilingual model covers Russian,
 * English, French and more, works fully offline and never depends on Windows language packs.
 * The model is downloaded once into the Hugging Face cache and reused between launches.
 */
export function isVoiceSupported(): boolean {
  return process.platform === "win32"
}

export function parseRecognizers(value: unknown): readonly Recognizer[] {
  if (!Array.isArray(value)) return []
  const items: Recognizer[] = []
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue
    const record = entry as Record<string, unknown>
    if (typeof record.language !== "string") continue
    items.push({
      language: record.language,
      display: typeof record.display === "string" && record.display ? record.display : record.language,
    })
  }
  return items
}

export function parseEngineLine(line: string): EngineEvent | undefined {
  const parsed = parseJsonLine(line)
  if (!parsed) return undefined
  const record = parsed as Record<string, unknown>
  switch (record.type) {
    case "ready":
      if (typeof record.language !== "string") return undefined
      return {
        type: "ready",
        language: record.language,
        display: typeof record.display === "string" && record.display ? record.display : record.language,
        available: parseRecognizers(record.items),
      }
    case "result":
      if (typeof record.text !== "string" || !record.text.trim()) return undefined
      return {
        type: "result",
        text: record.text,
        confidence: typeof record.confidence === "number" ? record.confidence : 0,
      }
    case "rejected":
      if (typeof record.text !== "string") return undefined
      return { type: "rejected", text: record.text }
    case "status": {
      const code = record.code
      if (code !== "loading" && code !== "download" && code !== "microphone") return undefined
      const percent = typeof record.percent === "number" ? record.percent : undefined
      return { type: "status", code, percent }
    }
    case "error":
      return { type: "error", message: typeof record.message === "string" ? record.message : "Speech engine failed" }
    default:
      return undefined
  }
}

/** Parses one JSON line, tolerating the UTF-8 BOM and PowerShell noise. */
export function parseJsonLine(line: string): unknown {
  const trimmed = line.replace(/^\uFEFF/, "").trim()
  if (!trimmed) return undefined
  try {
    const value: unknown = JSON.parse(trimmed)
    return typeof value === "object" && value !== null ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * The voice engine runs as a child of the TUI: a Python script that captures the default
 * microphone on demand, cuts phrases on silence and transcribes them with faster-whisper.
 * One JSON event per line travels over stdout; "resume" on stdin opens the microphone,
 * "flush" cuts the current phrase and closes it again, and "stop" (or a closed stdin, TUI
 * gone) shuts the process down, so a crashed TUI leaves no orphan behind. The microphone
 * is closed from the moment the process starts until an explicit "resume".
 *
 * The script is deliberately ASCII-only: it is written to disk as UTF-8 without a BOM and all
 * user-visible strings live in the TUI where translations already exist.
 */
export const whisperEngineScript = `"""WOPPS voice engine: microphone capture, phrase endpointing and Whisper transcription.

Emits one JSON event per line on stdout:
  {"type":"status","code":"loading|download|microphone","percent":N}
  {"type":"ready","language":...,"display":...,"items":[]}
  {"type":"result","text":...,"confidence":N}
  {"type":"rejected","text":""}
  {"type":"error","message":...}
stdin accepts "resume" (open the microphone and start capturing), "flush"
(cut the phrase being said, decode it and close the microphone) and "stop".
The microphone stays closed until "resume": between recordings nothing is
captured, decoded or sent.
"""
import json
import math
import os
import queue
import re
import sys
import threading
import time
import wave

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SAMPLE_RATE = 16000
FRAME_MS = 30
TRIGGER_FRAMES = 3
# Adaptive speech gate: start from a quiet-room estimate and follow the noise floor so quiet
# speakers still trigger while a loud room does not fire on every sound.
SPEECH_MIN_RMS = 0.004
NOISE_FACTOR = 4.0
NOISE_EMA = 0.95
NOISE_CAP = 0.04
END_SILENCE_MS = 700
RECENT_KEEP_MS = 300
KEEP_TAIL_MS = 250
MIN_UTTERANCE_S = 0.15
MAX_UTTERANCE_S = 20
BEAM_SIZE = 2
DEFAULT_MODEL = "small"


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\\n")
    sys.stdout.flush()


class ProgressTee:
    """Forwards model download progress from stderr to status events on stdout."""

    def __init__(self, original):
        self.original = original
        self.buffer = ""
        self.last_emit = 0.0

    def write(self, text):
        self.original.write(text)
        self.buffer += text
        match = re.search(r"(\\d{1,3})%", self.buffer)
        now = time.time()
        if match and now - self.last_emit > 1.0:
            self.last_emit = now
            self.buffer = ""
            emit({"type": "status", "code": "download", "percent": int(match.group(1))})

    def flush(self):
        self.original.flush()


def whisper_language():
    value = os.environ.get("UF0RS_VOICE_LANG", "")
    if not value:
        return None
    return value.split("-")[0].lower()


def resample(x, src, dst):
    import numpy as np

    if src == dst or len(x) == 0:
        return x
    target = max(1, int(round(len(x) * dst / src)))
    return np.interp(np.linspace(0.0, len(x) - 1, target), np.arange(len(x)), x).astype("float32")


def read_wav(path_name):
    import numpy as np

    with wave.open(path_name, "rb") as handle:
        rate = handle.getframerate()
        width = handle.getsampwidth()
        channels = handle.getnchannels()
        raw = handle.readframes(handle.getnframes())
    if width != 2:
        raise RuntimeError("Test wav must be 16-bit PCM")
    x = np.frombuffer(raw, dtype=np.int16).astype("float32") / 32768.0
    if channels > 1:
        x = x.reshape(-1, channels).mean(axis=1)
    return resample(x, rate, SAMPLE_RATE)


def load_model():
    from faster_whisper import WhisperModel

    preferred = os.environ.get("UF0RS_VOICE_MODEL") or DEFAULT_MODEL
    threads = min(16, os.cpu_count() or 4)
    emit({"type": "status", "code": "loading"})
    try:
        model = WhisperModel(preferred, device="cpu", compute_type="int8", cpu_threads=threads)
    except Exception:
        if preferred == DEFAULT_MODEL:
            raise
        # The preferred model may be unavailable on this machine or network; degrade instead
        # of failing so voice keeps working.
        emit({"type": "status", "code": "loading"})
        model = WhisperModel(DEFAULT_MODEL, device="cpu", compute_type="int8", cpu_threads=threads)
    return preferred, model


def transcribe(model, audio, language, sticky=None):
    effective = sticky or language
    segments, info = model.transcribe(
        audio,
        language=effective,
        beam_size=BEAM_SIZE,
        temperature=0.0,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 300},
        condition_on_previous_text=False,
    )
    parts = []
    for segment in segments:
        piece = segment.text.strip()
        if piece:
            parts.append(piece)
    text = " ".join(parts).strip()
    average = getattr(info, "avg_logprob", -1.0)
    confidence = max(0.2, min(0.95, math.exp(average)))
    return text, confidence, info


def run_wav(model, size, language, path_name):
    # Test harness: the wav plays the role of the microphone. The host opens it with
    # "resume" exactly like a real recording session, so the e2e exercises the real flow.
    emit({"type": "ready", "language": language or "auto", "display": size, "items": []})
    started = False
    try:
        for line in sys.stdin:
            command = line.strip()
            if command == "stop":
                break
            if command == "resume" and not started:
                started = True
                audio = read_wav(path_name)
                text, confidence, _info = transcribe(model, audio, language)
                if text:
                    emit({"type": "result", "text": text, "confidence": round(confidence, 3)})
                else:
                    emit({"type": "rejected", "text": ""})
            # "flush" ends the recording; a wav run buffers no audio to cut.
    except Exception:
        pass


def run_microphone(model, size, language):
    import numpy as np
    import sounddevice as sd

    rate = int(sd.query_devices(kind="input").get("default_samplerate") or 48000)
    blocks = queue.Queue()
    stream = None
    stop = threading.Event()
    flush_requested = threading.Event()
    resume_requested = threading.Event()

    def callback(indata, frames, time_info, status):
        blocks.put(bytes(indata))

    # The microphone opens only on "resume" (the record button pressed) and closes on
    # "flush" (the button pressed again): between recordings the OS sees no capture at
    # all, so nothing can be recorded, recognized or transmitted without a press.
    def open_mic():
        nonlocal stream
        if stream is not None:
            return
        emit({"type": "status", "code": "microphone"})
        stream = sd.InputStream(
            samplerate=rate,
            channels=1,
            dtype="float32",
            blocksize=max(1, int(rate * 0.1)),
            callback=callback,
        )
        stream.start()

    def close_mic():
        nonlocal stream
        if stream is None:
            return
        try:
            stream.stop()
            stream.close()
        except Exception:
            pass
        stream = None
        while not blocks.empty():
            blocks.get()

    def watch_stdin():
        try:
            for line in sys.stdin:
                command = line.strip()
                if command == "stop":
                    break
                if command == "flush":
                    flush_requested.set()
                if command == "resume":
                    resume_requested.set()
        except Exception:
            pass
        stop.set()

    threading.Thread(target=watch_stdin, daemon=True).start()

    frame = int(SAMPLE_RATE * FRAME_MS / 1000)
    recent = []
    recent_len = 0
    clip = []
    clip_len = 0
    in_speech = False
    loud = 0
    quiet = 0
    noise = 0.002
    sticky = None

    def reset_phrases():
        nonlocal in_speech, loud, quiet, recent, recent_len, clip, clip_len
        in_speech = False
        loud = 0
        quiet = 0
        recent = []
        recent_len = 0
        clip = []
        clip_len = 0

    def decode(piece_audio):
        nonlocal sticky
        if piece_audio is None or len(piece_audio) < int(SAMPLE_RATE * MIN_UTTERANCE_S):
            return
        text, confidence, info = transcribe(model, piece_audio, language, sticky)
        # Auto mode locks onto the first confident detection so short phrases stop flip-flopping
        # between languages mid-dictation, and later phrases skip the expensive detection pass.
        if language is None and getattr(info, "language_probability", 0.0) >= 0.5:
            sticky = info.language
        if text:
            emit({"type": "result", "text": text, "confidence": round(confidence, 3)})
        else:
            emit({"type": "rejected", "text": ""})
        # Drop audio recorded while decoding so the next phrase starts fresh.
        while not blocks.empty():
            blocks.get()

    def finish(trimmed_len):
        nonlocal in_speech, loud, quiet, recent, recent_len, clip, clip_len
        produced = []
        used = 0
        for part in clip:
            if used >= trimmed_len:
                break
            produced.append(part)
            used += len(part)
        in_speech = False
        loud = 0
        quiet = 0
        recent = []
        recent_len = 0
        clip = []
        clip_len = 0
        decode(np.concatenate(produced) if produced else None)

    # Ready with the microphone still closed: the host opens it with "resume".
    emit({"type": "ready", "language": language or "auto", "display": size, "items": []})

    while not stop.is_set():
        # The record button stops the session: cut whatever is being said right now,
        # decode the tail, and close the microphone in the same step.
        if flush_requested.is_set():
            flush_requested.clear()
            close_mic()
            if in_speech and clip_len > 0:
                # Drop only the trailing silence; cutting deeper would chew the last word
                # (the bug that turned "browser" into "brauzi").
                finish(max(0, clip_len - quiet * frame))
            elif recent_len > 0:
                # A quick stop right after speaking: the phrase never reached the gate,
                # but the buffered lead-in still holds it.
                tail = np.concatenate(recent)
                reset_phrases()
                decode(tail)
            else:
                reset_phrases()
            continue
        if resume_requested.is_set():
            resume_requested.clear()
            if stream is None:
                reset_phrases()
                open_mic()
            continue
        if stream is None:
            # Microphone closed: wait between recordings without touching any audio.
            time.sleep(0.1)
            continue
        try:
            raw = blocks.get(timeout=0.1)
        except queue.Empty:
            continue
        x = np.frombuffer(raw, dtype="float32").copy()
        if rate != SAMPLE_RATE:
            x = resample(x, rate, SAMPLE_RATE)
        for start in range(0, len(x), frame):
            piece = x[start : start + frame]
            rms = float(np.sqrt(np.mean(np.square(piece)))) if len(piece) else 0.0
            threshold = max(SPEECH_MIN_RMS, min(noise * NOISE_FACTOR, NOISE_CAP))
            if rms >= threshold:
                loud += 1
                quiet = 0
            else:
                quiet += 1
                loud = 0
                # Track the room only while it is quiet, so speech never inflates the floor.
                noise = NOISE_EMA * noise + (1 - NOISE_EMA) * rms
            recent.append(piece)
            recent_len += len(piece)
            keep = int(SAMPLE_RATE * RECENT_KEEP_MS / 1000)
            while recent_len > keep and not in_speech:
                recent_len -= len(recent.pop(0))
            if not in_speech and loud >= TRIGGER_FRAMES:
                in_speech = True
                clip = list(recent)
                clip_len = recent_len
                loud = 0
            if not in_speech:
                continue
            clip.append(piece)
            clip_len += len(piece)
            if quiet * FRAME_MS >= END_SILENCE_MS:
                # Drop only the trailing silence; cutting deeper would chew the last word
                # (the bug that turned "browser" into "brauzi").
                finish(max(0, clip_len - quiet * frame))
            elif clip_len >= int(SAMPLE_RATE * MAX_UTTERANCE_S):
                finish(clip_len)
    close_mic()


def main():
    sys.stderr = ProgressTee(sys.stderr)
    language = whisper_language()
    wav_path = os.environ.get("UF0RS_VOICE_WAV")
    size, model = load_model()
    if wav_path:
        run_wav(model, size, language, wav_path)
        return
    run_microphone(model, size, language)


try:
    main()
except SystemExit:
    raise
except Exception as exc:
    emit({"type": "error", "message": str(exc) or exc.__class__.__name__})
    sys.exit(1)
`

export function whisperEngineScriptPath(): string {
  return path.join(os.tmpdir(), "uf0rs-voice", "engine.py")
}

export function ensureWhisperEngineScript(): string {
  const file = whisperEngineScriptPath()
  try {
    if (fs.readFileSync(file, "utf8") === whisperEngineScript) return file
  } catch {
    // Missing or unreadable: fall through and rewrite.
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, whisperEngineScript, "utf8")
  return file
}

/**
 * Microphone list and default-device switch: MMDevice enumeration plus the (undocumented but
 * long-standing) PolicyConfig COM interface, the same approach Windows sound switchers use.
 * Runs as a one-shot helper so a COM failure cannot take the TUI down with it.
 */
export const audioDevicesScript = `param(
  [string]$Mode = "list",
  [string]$DeviceId = ""
)
$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace VoiceAudio {
  public enum EDataFlow { Render = 0, Capture = 1, All = 2 }
  public enum ERole { Console = 0, Multimedia = 1, Communications = 2 }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  internal class MMDeviceEnumeratorComObject { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(EDataFlow dataFlow, int stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int Item(uint index, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object interfacePointer);
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetState(out uint state);
  }

  [StructLayout(LayoutKind.Sequential)]
  internal struct PropertyKey {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Explicit)]
  internal struct PropVariant {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pwszVal;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IPropertyStore {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out PropertyKey key);
    [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
  }

  // Exact vtable (verified against AudioSes.dll public PDB symbols): SetDefaultEndpoint is the
  // 11th method after IUnknown; unused methods keep their slots with opaque pointer arguments.
  [ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IPolicyConfig {
    [PreserveSig] int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr format);
    [PreserveSig] int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, int isDefault, IntPtr format);
    [PreserveSig] int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id);
    [PreserveSig] int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr endpoint, IntPtr mix);
    [PreserveSig] int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string id, int isDefault, IntPtr defPeriod, IntPtr minPeriod);
    [PreserveSig] int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr period);
    [PreserveSig] int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr mode);
    [PreserveSig] int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr mode);
    [PreserveSig] int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr key, IntPtr value);
    [PreserveSig] int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr key, IntPtr value);
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, ERole role);
    [PreserveSig] int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string id, int visible);
  }

  public static class Helper {
    const int STGM_READ = 0;
    const int DEVICE_STATE_ACTIVE = 1;
    static readonly PropertyKey FriendlyNameKey = new PropertyKey {
      fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14
    };
    static readonly PropertyKey DeviceDescKey = new PropertyKey {
      fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 2
    };

    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);

    static string DeviceName(IMMDevice device) {
      IPropertyStore store;
      int hr = device.OpenPropertyStore(STGM_READ, out store);
      if (hr != 0) return "";
      PropVariant value;
      string name = "";
      PropertyKey key = FriendlyNameKey;
      hr = store.GetValue(ref key, out value);
      if (hr == 0 && value.vt == 31 && value.pwszVal != IntPtr.Zero) name = Marshal.PtrToStringUni(value.pwszVal) ?? "";
      PropVariantClear(ref value);
      if (string.IsNullOrEmpty(name)) {
        key = DeviceDescKey;
        hr = store.GetValue(ref key, out value);
        if (hr == 0 && value.vt == 31 && value.pwszVal != IntPtr.Zero) name = Marshal.PtrToStringUni(value.pwszVal) ?? "";
        PropVariantClear(ref value);
      }
      return name;
    }

    public static string DefaultCaptureId() {
      var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
      IMMDevice device;
      int hr = enumerator.GetDefaultAudioEndpoint(EDataFlow.Capture, ERole.Multimedia, out device);
      if (hr != 0 || device == null) return "";
      string id;
      device.GetId(out id);
      return id ?? "";
    }

    // Lines: "id|name|default" - id may contain no pipe or newline (device ids are GUID paths).
    public static List<string> List() {
      var result = new List<string>();
      var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
      IMMDeviceCollection collection;
      int hr = enumerator.EnumAudioEndpoints(EDataFlow.Capture, DEVICE_STATE_ACTIVE, out collection);
      if (hr != 0 || collection == null) return result;
      string defaultId = DefaultCaptureId();
      uint count;
      collection.GetCount(out count);
      for (uint i = 0; i < count; i++) {
        IMMDevice device;
        if (collection.Item(i, out device) != 0 || device == null) continue;
        string id;
        device.GetId(out id);
        string name = DeviceName(device);
        bool isDefault = string.Equals(id, defaultId, StringComparison.OrdinalIgnoreCase);
        result.Add((id ?? "") + "|" + (name ?? "") + "|" + (isDefault ? "1" : "0"));
      }
      return result;
    }

    public static int SetDefault(string id) {
      var config = (IPolicyConfig)new PolicyConfigClient();
      int hr = 0;
      foreach (ERole role in new[] { ERole.Console, ERole.Multimedia, ERole.Communications }) {
        hr = config.SetDefaultEndpoint(id, role);
        if (hr != 0) return hr;
      }
      return 0;
    }
  }

  [ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")]
  internal class PolicyConfigClient { }
}
"@

function Emit([hashtable]$payload) {
  Write-Output (ConvertTo-Json -InputObject $payload -Compress)
}

try {
  if ($Mode -eq "set") {
    $hr = [VoiceAudio.Helper]::SetDefault($DeviceId)
    if ($hr -ne 0) {
      Emit @{ type = "error"; message = ("SetDefaultEndpoint failed hr=0x" + [Convert]::ToString($hr, 16)) }
      exit 1
    }
    Emit @{ type = "set"; ok = $true }
    exit 0
  }
  $lines = [VoiceAudio.Helper]::List()
  $items = @()
  foreach ($line in $lines) {
    $parts = $line.Split("|")
    if ($parts.Length -lt 3) { continue }
    $items += @{ id = $parts[0]; name = $parts[1]; default = ($parts[2] -eq "1") }
  }
  Emit @{ type = "devices"; items = $items }
  exit 0
} catch {
  Emit @{ type = "error"; message = $_.Exception.Message }
  exit 1
}
`

export function voiceScriptPath(): string {
  return path.join(os.tmpdir(), "uf0rs-voice", "recognizer.ps1")
}

export function audioDevicesScriptPath(): string {
  return path.join(os.tmpdir(), "uf0rs-voice", "audio-devices.ps1")
}

function writeScriptOnce(file: string, content: string, encoding: BufferEncoding): string {
  try {
    if (fs.readFileSync(file, "utf8") === content) return file
  } catch {
    // Missing or unreadable: fall through and rewrite.
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, encoding)
  return file
}

/** Writes the audio device helper once and rewrites it when the template changes. */
export function ensureAudioDevicesScript(): string {
  return writeScriptOnce(audioDevicesScriptPath(), audioDevicesScript, "ascii")
}

/** Runs a PowerShell script once, collecting stdout lines; resolves with what it produced. */
export function runPowerShellOnce(
  file: string,
  args: readonly string[],
  timeoutMs = 20_000,
): Promise<readonly string[]> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
    } catch (cause) {
      reject(cause)
      return
    }
    const lines: string[] = []
    let stderr = ""
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(lines)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Already gone.
      }
      finish(new Error(`PowerShell helper timed out: ${stderr.slice(-500)}`))
    }, timeoutMs)
    child.stdout?.on("data", (chunk: Buffer | string) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) lines.push(line)
    })
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = (stderr + chunk.toString()).slice(-4000)
    })
    child.once("error", (cause) => finish(cause))
    child.once("exit", () => {
      if (settled) return
      if (stderr.trim() && lines.length === 0) finish(new Error(stderr.slice(-500)))
      else finish()
    })
  })
}

export async function probeAudioDevices(): Promise<readonly AudioDevice[]> {
  const lines = await runPowerShellOnce(ensureAudioDevicesScript(), ["-Mode", "list"])
  return parseDevices(lines)
}

export async function setAudioDevice(id: string): Promise<void> {
  const lines = await runPowerShellOnce(ensureAudioDevicesScript(), ["-Mode", "set", "-DeviceId", id])
  for (const line of lines) {
    const parsed = parseJsonLine(line) as Record<string, unknown> | undefined
    if (parsed?.type === "set") return
    if (parsed?.type === "error") throw new Error(typeof parsed.message === "string" ? parsed.message : "set failed")
  }
  throw new Error("The audio helper returned no confirmation")
}

function parseDevices(lines: readonly string[]): readonly AudioDevice[] {
  for (const line of lines) {
    const parsed = parseJsonLine(line) as Record<string, unknown> | undefined
    if (parsed?.type === "error") throw new Error(typeof parsed.message === "string" ? parsed.message : "probe failed")
    if (parsed?.type !== "devices") continue
    if (!Array.isArray(parsed.items)) return []
    const items: AudioDevice[] = []
    for (const entry of parsed.items) {
      if (typeof entry !== "object" || entry === null) continue
      const record = entry as Record<string, unknown>
      if (typeof record.id !== "string" || typeof record.name !== "string") continue
      items.push({ id: record.id, name: record.name, default: record.default === true })
    }
    return items
  }
  return []
}

/** Languages offered in the /voice language menu; all of them ship with the Whisper model. */
export const commonSpeechLanguages: readonly string[] = [
  "ru-RU",
  "en-US",
  "en-GB",
  "fr-FR",
  "de-DE",
  "es-ES",
  "it-IT",
  "pt-BR",
  "ja-JP",
  "zh-CN",
  "uk-UA",
  "kk-KZ",
]

export class VoiceEngine implements VoiceEngineHandle {
  private child: ChildProcess | undefined
  private buffer = ""
  private stderr = ""

  constructor(
    private readonly handlers: VoiceEngineHandlers,
    private readonly options: VoiceEngineOptions = {},
  ) {}

  start(): void {
    if (this.child) return
    const file = ensureWhisperEngineScript()
    const wavFile = this.options.wavFile ?? process.env.UF0RS_VOICE_WAV
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      // Pin the model cache inside the WOPPS home: the TUI may not inherit the cache variables
      // the shell tools get, and a missing pin would trigger a 460 MB re-download.
      HF_HOME: process.env.HF_HOME ?? path.join(os.homedir(), ".uf0rs", "huggingface"),
      UF0RS_VOICE_LANG: this.options.lang ?? "",
      // The engine owns the model default (with its own fallback chain); pass overrides through.
      ...((this.options.model ?? process.env.UF0RS_VOICE_MODEL)
        ? { UF0RS_VOICE_MODEL: this.options.model || process.env.UF0RS_VOICE_MODEL }
        : {}),
    }
    if (wavFile) env.UF0RS_VOICE_WAV = wavFile
    const child = spawn("python", [file], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    })
    this.child = child
    this.buffer = ""
    this.stderr = ""
    child.stdout?.on("data", (chunk: Buffer | string) => this.read(chunk.toString()))
    child.stderr?.on("data", (chunk: Buffer | string) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000)
    })
    child.once("error", (cause) => {
      const missing = (cause as NodeJS.ErrnoException).code === "ENOENT"
      this.stderr = missing
        ? "Python is required for voice input. Install Python 3.10 or newer and keep it on PATH."
        : (this.stderr + "\n" + cause.message).slice(-4000)
      if (this.child !== child) return
      this.child = undefined
      this.handlers.onExit(null, this.stderr)
    })
    child.once("exit", (code) => {
      // A stopped or superseded child reports nothing; the current engine owns the outcome.
      if (this.child !== child) return
      this.child = undefined
      this.handlers.onExit(code, this.stderr)
    })
  }

  stop(): void {
    const child = this.child
    if (!child) return
    this.child = undefined
    try {
      child.stdin?.write("stop\n")
    } catch {
      // The engine may already be gone; the forced kill below covers it.
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Already exited.
      }
    }, 3000)
    child.once("exit", () => clearTimeout(timer))
  }

  flush(): void {
    try {
      this.child?.stdin?.write("flush\n")
    } catch {
      // No engine running; the phrase simply never started.
    }
  }

  resume(): void {
    try {
      this.child?.stdin?.write("resume\n")
    } catch {
      // No engine running; the next start spawns a fresh one.
    }
  }

  private read(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf("\n")
    while (index >= 0) {
      const line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      const event = parseEngineLine(line)
      if (event) this.handlers.onEvent(event)
      index = this.buffer.indexOf("\n")
    }
  }
}

export const defaultVoiceEngineFactory: VoiceEngineFactory = (handlers, options) =>
  new VoiceEngine(handlers, options)
