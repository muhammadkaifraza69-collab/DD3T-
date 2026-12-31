export type DelayModeId = 'short' | 'medium' | 'long' | 'loop';

export type SubdivisionId = '1/4' | '1/8.' | '1/8' | '1/8T';

export type OperatingMode = 'idle' | 'live' | 'recording' | 'file_preview';

export interface DelayModeConfig {
  id: DelayModeId;
  code: string;
  label: string;
  minMs: number;
  maxMs: number;
  defaultMs: number;
  description: string;
}

export const DELAY_MODES: DelayModeConfig[] = [
  {
    id: 'short',
    code: 'S',
    label: 'Short',
    minMs: 12.5,
    maxMs: 50,
    defaultMs: 32,
    description: '12.5–50 ms · Doubling & slapback',
  },
  {
    id: 'medium',
    code: 'M',
    label: 'Medium',
    minMs: 50,
    maxMs: 200,
    defaultMs: 140,
    description: '50–200 ms · Tight echo',
  },
  {
    id: 'long',
    code: 'L',
    label: 'Long',
    minMs: 200,
    maxMs: 800,
    defaultMs: 380,
    description: '200–800 ms · Classic digital delay',
  },
  {
    id: 'loop',
    code: 'LOOP',
    label: 'Short Loop',
    minMs: 40,
    maxMs: 800,
    defaultMs: 400,
    description: 'Hold & loop incoming phrase',
  },
];

export const DELAY_MODE_MAP: Record<DelayModeId, DelayModeConfig> = {
  short: DELAY_MODES[0],
  medium: DELAY_MODES[1],
  long: DELAY_MODES[2],
  loop: DELAY_MODES[3],
};

export interface SubdivisionConfig {
  id: SubdivisionId;
  label: string;
  multiplier: number;
}

export const SUBDIVISIONS: SubdivisionConfig[] = [
  { id: '1/4', label: '1/4', multiplier: 1.0 },
  { id: '1/8.', label: '1/8.', multiplier: 0.75 },
  { id: '1/8', label: '1/8', multiplier: 0.5 },
  { id: '1/8T', label: '1/8T', multiplier: 1 / 3 },
];

export interface PedalParams {
  /** Whether the delay effect is engaged (or loop hold is active in LOOP mode) */
  enabled: boolean;
  /** Selected delay range mode */
  mode: DelayModeId;
  /** Normalized 0..1 position of the E.LEVEL knob */
  effectLevel: number;
  /** Normalized 0..1 position of the F.BACK knob */
  feedback: number;
  /** Normalized 0..1 position of the D.TIME knob */
  timeNorm: number;
  /** Active subdivision used by tap tempo */
  subdivision: SubdivisionId;
}

export interface SavedRecording {
  id: string;
  filename: string;
  createdAt: number;
  durationSec: number;
  sampleRate: number;
  channels: number;
  sizeBytes: number;
  source: 'recording' | 'export';
  /** True when blob stores the untouched original clean dry microphone audio */
  isCleanSource?: boolean;
  delayTimeMs: number;
  mode: DelayModeId;
  feedbackPct: number;
  effectLevelPct: number;
  blob?: Blob;
}

export interface ActiveCleanAudio {
  id: string;
  name: string;
  sourceType: 'recording' | 'file';
  durationSec: number;
  sampleRate: number;
  channels: number;
  buffer: AudioBuffer;
  savedRecordingId?: string;
}

export interface PlaybackSnapshot {
  isPlaying: boolean;
  isPaused: boolean;
  currentTimeSec: number;
  dryDurationSec: number;
  tailSec: number;
  totalDurationSec: number;
  remainingSec: number;
}

export interface ImportedFileState {
  name: string;
  sizeBytes: number;
  mimeType: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  buffer: AudioBuffer;
}

export interface MeterSnapshot {
  inputPeak: number;
  outputPeak: number;
  wetPeak: number;
  loopCaptured: boolean;
  delayTimeMs: number;
  waveform: number[];
}

export function getModeDelayTimeMs(mode: DelayModeId, timeNorm: number): number {
  const cfg = DELAY_MODE_MAP[mode];
  const clamped = Math.max(0, Math.min(1, timeNorm));
  return cfg.minMs + clamped * (cfg.maxMs - cfg.minMs);
}

export function getNormalizedTimeForMs(
  targetMs: number,
  currentMode: DelayModeId
): { mode: DelayModeId; timeNorm: number; clampedMs: number } {
  let targetMode: DelayModeId = currentMode;

  if (currentMode !== 'loop') {
    if (targetMs <= 50) {
      targetMode = 'short';
    } else if (targetMs <= 200) {
      targetMode = 'medium';
    } else {
      targetMode = 'long';
    }
  }

  const cfg = DELAY_MODE_MAP[targetMode];
  const clampedMs = Math.max(cfg.minMs, Math.min(cfg.maxMs, targetMs));
  const timeNorm = (clampedMs - cfg.minMs) / (cfg.maxMs - cfg.minMs);
  return { mode: targetMode, timeNorm, clampedMs };
}

export function formatDelayMs(ms: number): string {
  if (ms < 100) {
    return `${ms.toFixed(1)} ms`;
  }
  return `${Math.round(ms)} ms`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
