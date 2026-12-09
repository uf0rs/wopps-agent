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
  | { readonly type: "error"; readonly message: string }

export interface VoiceEngineHandlers {
  readonly onEvent: (event: EngineEvent) => void
  readonly onExit: (code: number | null, stderr: string) => void
}

export interface VoiceEngineHandle {
  start(): void
  stop(): void
}

export interface VoiceEngineOptions {
  /** Recognition language culture ("ru-RU"); empty means auto-detect. */
  readonly lang?: string
}

export type VoiceEngineFactory = (
  handlers: VoiceEngineHandlers,
  options?: VoiceEngineOptions,
) => VoiceEngineHandle

/**
 * Windows ships SAPI and its recognizers with the OS, so recognition needs no model download,
 * no extra runtime and stays nearly idle between phrases. Other platforms are not wired yet.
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
 * The recognizer runs as a child of the TUI: Windows PowerShell with System.Speech dictation on
 * the default microphone. One JSON event per line travels over stdout; "stop" on stdin shuts it
 * down, and a closed stdin (TUI gone) ends the loop, so a crashed TUI leaves no orphan behind.
 *
 * The script is deliberately ASCII-only: Windows PowerShell reads .ps1 files as ANSI without a
 * byte-order mark, and user-visible strings live in the TUI where translations already exist.
 */
export const powershellScript = `param(
  [string]$Lang = "",
  [switch]$ListOnly
)
$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

function Write-VoiceEvent([hashtable]$payload) {
  $json = ConvertTo-Json -InputObject $payload -Compress
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

$recognizers = @()
try {
  Add-Type -AssemblyName System.Speech
  $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
} catch {
  Write-VoiceEvent @{ type = "error"; message = $_.Exception.Message }
  exit 1
}

$items = @()
foreach ($item in $recognizers) {
  $items += @{ language = $item.Culture.Name; display = $item.DisplayName }
}

if ($ListOnly) {
  Write-VoiceEvent @{ type = "recognizers"; items = $items }
  exit 0
}

if ($recognizers.Count -eq 0) {
  Write-VoiceEvent @{ type = "error"; message = "No speech recognizers are installed. Add a speech language pack in Windows Settings." }
  exit 1
}

$wanted = @()
if ($Lang) { $wanted += $Lang }
if ($env:UF0RS_VOICE_LANG) { $wanted += $env:UF0RS_VOICE_LANG }
$wanted += @("ru-RU", "en-US", "en-GB")
$wanted += [System.Globalization.CultureInfo]::InstalledUICulture.Name
$info = $null
foreach ($name in $wanted) {
  foreach ($candidate in $recognizers) {
    if ($candidate.Culture.Name -eq $name) { $info = $candidate; break }
  }
  if ($info) { break }
}
if (-not $info) { $info = $recognizers[0] }

try {
  $recognizer = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info.Culture)
  $recognizer.SetInputToDefaultAudioDevice()
  $recognizer.InitialSilenceTimeout = [System.TimeSpan]::FromSeconds(3600)
  $recognizer.BabbleTimeout = [System.TimeSpan]::FromSeconds(3600)
  # Short tail silence: phrases finalize quickly, so commands feel immediate.
  $recognizer.EndSilenceTimeout = [System.TimeSpan]::FromMilliseconds(250)

  $grammar = New-Object System.Speech.Recognition.DictationGrammar
  $grammar.Name = "dictation"
  $recognizer.LoadGrammar($grammar)

  $recognizer.add_SpeechRecognized({
    param($sender, $e)
    if ($e.Result.Confidence -ge 0.55) {
      Write-VoiceEvent @{ type = "result"; text = $e.Result.Text; confidence = [Math]::Round($e.Result.Confidence, 3) }
    }
  })
  $recognizer.add_SpeechRecognitionRejected({
    param($sender, $e)
    Write-VoiceEvent @{ type = "rejected"; text = $e.Result.Text }
  })

  $recognizer.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
  Write-VoiceEvent @{ type = "ready"; language = $info.Culture.Name; display = $info.DisplayName; items = $items }
} catch {
  Write-VoiceEvent @{ type = "error"; message = $_.Exception.Message }
  exit 1
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq "stop") { break }
}
try { $recognizer.RecognizeAsyncStop() } catch { }
try { $recognizer.Dispose() } catch { }
`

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

function writeScriptOnce(file: string, content: string): string {
  try {
    if (fs.readFileSync(file, "utf8") === content) return file
  } catch {
    // Missing or unreadable: fall through and rewrite.
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, "ascii")
  return file
}

/** Writes the recognizer script once and rewrites it when the template changes. */
export function ensureVoiceScript(): string {
  return writeScriptOnce(voiceScriptPath(), powershellScript)
}

export function ensureAudioDevicesScript(): string {
  return writeScriptOnce(audioDevicesScriptPath(), audioDevicesScript)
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

/** Installed speech recognizers, without touching the microphone. */
export async function probeRecognizers(): Promise<readonly Recognizer[]> {
  const lines = await runPowerShellOnce(ensureVoiceScript(), ["-ListOnly"])
  for (const line of lines) {
    const parsed = parseJsonLine(line) as Record<string, unknown> | undefined
    if (parsed?.type === "recognizers") return parseRecognizers(parsed.items)
    if (parsed?.type === "error") throw new Error(typeof parsed.message === "string" ? parsed.message : "probe failed")
  }
  return []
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

/** Languages offered in the /voice language menu; Windows reports the installed ones separately. */
export const commonSpeechLanguages: readonly string[] = [
  "ru-RU",
  "en-US",
  "en-GB",
  "fr-FR",
  "de-DE",
  "es-ES",
  "it-IT",
  "pt-BR",
  "uk-UA",
  "kk-KZ",
  "zh-CN",
  "ja-JP",
]

export interface LanguageMenuItem {
  readonly language: string
  readonly installed: boolean
}

/** The common language list merged with whatever else Windows has installed (installed wins). */
export function languageMenuItems(installed: readonly Recognizer[]): readonly LanguageMenuItem[] {
  const have = new Set(installed.map((recognizer) => recognizer.language))
  const items: LanguageMenuItem[] = commonSpeechLanguages.map((language) => ({
    language,
    installed: have.has(language),
  }))
  for (const recognizer of installed) {
    if (!commonSpeechLanguages.includes(recognizer.language)) {
      items.push({ language: recognizer.language, installed: true })
    }
  }
  return items
}

/**
 * Installs a Windows speech pack for a language. Runs elevated: the helper re-launches itself
 * with RunAs, so Windows shows one UAC prompt; capability queries also require admin, and the
 * well-known name is only a first guess — a fallback searches the real capability list.
 */
export const speechPackScript = `param([string]$Lang = "")
$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8

function Emit([hashtable]$payload) {
  Write-Output (ConvertTo-Json -InputObject $payload -Compress)
}

if (-not $Lang) {
  Emit @{ type = "install"; ok = $false; message = "Language code is required" }
  exit 1
}

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  try {
    $arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \`"" + $PSCommandPath + "\`" -Lang " + $Lang
    $process = Start-Process -FilePath "powershell.exe" -ArgumentList $arguments -Verb RunAs -Wait -PassThru
    Emit @{ type = "install"; ok = ($process.ExitCode -eq 0); message = ("elevated exit " + $process.ExitCode) }
  } catch {
    Emit @{ type = "install"; ok = $false; message = $_.Exception.Message }
  }
  exit 0
}

try {
  # Ask Windows for the exact capability name: suffixes differ between builds (0.0.1 vs 0.0.1.0).
  $all = Get-WindowsCapability -Online
  $speech = $all | Where-Object { $_.Name -like ("Language.Speech~~~" + $Lang + "~*") } | Select-Object -First 1
  if (-not $speech) {
    Emit @{ type = "install"; ok = $false; message = ("This Windows does not offer a speech pack for " + $Lang) }
    exit 1
  }
  if ($speech.State -ne "Installed") {
    Add-WindowsCapability -Online -Name $speech.Name -ErrorAction Stop | Out-Null
    $check = Get-WindowsCapability -Online -Name $speech.Name
    if ($check.State -ne "Installed") {
      Emit @{ type = "install"; ok = $false; message = ("Install finished with state: " + $check.State) }
      exit 1
    }
  }
  # The recognizer registers once the base language basics are present too (best effort).
  try {
    $basic = $all | Where-Object { $_.Name -like ("Language.Basic~~~" + $Lang + "~*") } | Select-Object -First 1
    if ($basic -and $basic.State -ne "Installed") {
      Add-WindowsCapability -Online -Name $basic.Name -ErrorAction Stop | Out-Null
    }
  } catch { }
  Emit @{ type = "install"; ok = $true; message = $speech.Name }
  exit 0
} catch {
  Emit @{ type = "install"; ok = $false; message = $_.Exception.Message }
  exit 1
}
`

export function speechPackScriptPath(): string {
  return path.join(os.tmpdir(), "uf0rs-voice", "speech-pack.ps1")
}

export function ensureSpeechPackScript(): string {
  return writeScriptOnce(speechPackScriptPath(), speechPackScript)
}

/** Installs the speech pack for a language; resolves after the (possibly UAC-elevated) install. */
export async function installSpeechLanguage(language: string): Promise<void> {
  const lines = await runPowerShellOnce(ensureSpeechPackScript(), ["-Lang", language], 30 * 60_000)
  for (const line of lines) {
    const parsed = parseJsonLine(line) as Record<string, unknown> | undefined
    if (parsed?.type === "install") {
      if (parsed.ok === true) return
      throw new Error(typeof parsed.message === "string" ? parsed.message : "install failed")
    }
  }
  throw new Error("The installer returned no result")
}

/** Opens the Windows language settings as the manual fallback when a pack is not offered. */
export function openWindowsLanguageSettings(): void {
  try {
    spawn("explorer.exe", ["ms-settings:regionlanguage"], { windowsHide: true, stdio: "ignore" }).unref()
  } catch {
    // The settings URI is unavailable on some builds; the menu stays usable without it.
  }
}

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
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ensureVoiceScript()]
    if (this.options.lang) args.push("-Lang", this.options.lang)
    const child = spawn("powershell.exe", args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.child = child
    this.buffer = ""
    this.stderr = ""
    child.stdout?.on("data", (chunk: Buffer | string) => this.read(chunk.toString()))
    child.stderr?.on("data", (chunk: Buffer | string) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000)
    })
    child.once("error", (cause) => {
      this.stderr = (this.stderr + "\n" + cause.message).slice(-4000)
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
    }, 1500)
    child.once("exit", () => clearTimeout(timer))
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
