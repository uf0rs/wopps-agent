import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type EngineEvent =
  | { readonly type: "ready"; readonly language: string; readonly display: string }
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

export type VoiceEngineFactory = (handlers: VoiceEngineHandlers) => VoiceEngineHandle

/**
 * Windows ships SAPI and its recognizers with the OS, so recognition needs no model download,
 * no extra runtime and stays nearly idle between phrases. Other platforms are not wired yet.
 */
export function isVoiceSupported(): boolean {
  return process.platform === "win32"
}

export function parseEngineLine(line: string): EngineEvent | undefined {
  const trimmed = line.replace(/^\uFEFF/, "").trim()
  if (!trimmed) return undefined
  let value: unknown
  try {
    value = JSON.parse(trimmed)
  } catch {
    // PowerShell can interleave non-JSON noise; anything unparseable is dropped.
    return undefined
  }
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  switch (record.type) {
    case "ready":
      if (typeof record.language !== "string") return undefined
      return {
        type: "ready",
        language: record.language,
        display: typeof record.display === "string" ? record.display : record.language,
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

/**
 * The recognizer runs as a child of the TUI: Windows PowerShell with System.Speech dictation on
 * the default microphone. One JSON event per line travels over stdout; "stop" on stdin shuts it
 * down, and a closed stdin (TUI gone) ends the loop, so a crashed TUI leaves no orphan behind.
 *
 * The script is deliberately ASCII-only: Windows PowerShell reads .ps1 files as ANSI without a
 * byte-order mark, and user-visible strings live in the TUI where translations already exist.
 */
export const powershellScript = `$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

function Write-VoiceEvent([hashtable]$payload) {
  $json = ConvertTo-Json -InputObject $payload -Compress
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

try {
  Add-Type -AssemblyName System.Speech
  $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  if ($recognizers.Count -eq 0) {
    Write-VoiceEvent @{ type = "error"; message = "No speech recognizers are installed. Add a speech language pack in Windows Settings." }
    exit 1
  }

  $wanted = @()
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

  $recognizer = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info.Culture)
  $recognizer.SetInputToDefaultAudioDevice()
  $recognizer.InitialSilenceTimeout = [System.TimeSpan]::FromSeconds(3600)
  $recognizer.BabbleTimeout = [System.TimeSpan]::FromSeconds(3600)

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
  Write-VoiceEvent @{ type = "ready"; language = $info.Culture.Name; display = $info.DisplayName }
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

export function voiceScriptPath(): string {
  return path.join(os.tmpdir(), "uf0rs-voice", "recognizer.ps1")
}

/** Writes the recognizer script once and rewrites it when the template changes. */
export function ensureVoiceScript(): string {
  const file = voiceScriptPath()
  try {
    if (fs.readFileSync(file, "utf8") === powershellScript) return file
  } catch {
    // Missing or unreadable: fall through and rewrite.
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, powershellScript, "ascii")
  return file
}

export class VoiceEngine implements VoiceEngineHandle {
  private child: ChildProcess | undefined
  private buffer = ""
  private stderr = ""

  constructor(private readonly handlers: VoiceEngineHandlers) {}

  start(): void {
    if (this.child) return
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ensureVoiceScript()], {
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

export const defaultVoiceEngineFactory: VoiceEngineFactory = (handlers) => new VoiceEngine(handlers)
