import { DelayModeId, getModeDelayTimeMs, PedalParams } from './types';

/**
 * Single Source of Truth DSP Kernel for TD-3T Digital Delay.
 *
 * Implements:
 * - True circular delay buffer (stereo, max 1200 ms headroom)
 * - Fractional delay reading with linear interpolation
 * - Parameter smoothing to prevent zipper noise & clicks
 * - Subtle 1-pole high-frequency damping in the feedback path for warm repeats
 * - Soft-knee tanh saturation limiter to prevent digital clipping & oscillation blow-up
 * - DD-3T Short Loop (Hold) phrase capture mode
 * - Identical dry/wet mixing curve across LIVE, RECORDING, FILE PREVIEW, and WAV EXPORT
 */

export const MAX_DELAY_MS = 1200;

/**
 * Shared echo tail length calculator for both live playback timeline and offline WAV export.
 * Estimates how long repeats take to decay naturally to ~-48 dB (0.004 amplitude),
 * capped safely at 10 seconds so exports stay fast and responsive.
 */
export function computeEchoTailSec(params: PedalParams): number {
  if (!params.enabled || params.effectLevel <= 0.001 || params.mode === 'loop') {
    return 0;
  }
  const delayMs = getModeDelayTimeMs(params.mode, params.timeNorm);
  const delaySec = Math.max(0.0125, delayMs / 1000);
  const fb = Math.min(0.94, Math.max(0, params.feedback * 0.94));
  // Effective feedback per repeat accounts subtly for soft damping & wet level
  if (fb < 0.05) {
    return Math.min(2.0, delaySec * 1.35);
  }
  const decayTarget = 0.004 / Math.max(0.08, params.effectLevel);
  const repeatsNeeded = decayTarget >= 1 ? 1 : Math.ceil(Math.log(decayTarget) / Math.log(fb));
  const clampedRepeats = Math.max(2, Math.min(24, repeatsNeeded));
  return Math.min(10.0, delaySec * clampedRepeats);
}

export function softLimit(sample: number): number {
  if (sample > 1.25 || sample < -1.25) {
    return Math.tanh(sample * 0.8) / 0.8;
  }
  return Math.tanh(sample);
}

export interface CoreDspState {
  sampleRate: number;
  maxDelaySamples: number;
  bufferL: Float32Array;
  bufferR: Float32Array;
  writeIdx: number;
  smoothedDelaySamples: number;
  smoothedFeedback: number;
  smoothedWet: number;
  smoothedBypassGain: number;
  lpL: number;
  lpR: number;
  loopHolding: boolean;
  loopLengthSamples: number;
  loopCapturedSamples: number;
  loopReadIdx: number;
  isLoopMode: boolean;
  enabled: boolean;
  targetDelaySamples: number;
  targetFeedback: number;
  targetWet: number;
}

export function createCoreDspState(sampleRate: number, params: PedalParams): CoreDspState {
  const maxDelaySamples = Math.ceil((MAX_DELAY_MS / 1000) * sampleRate) + 4;
  const delayMs = getModeDelayTimeMs(params.mode, params.timeNorm);
  const initialDelaySamples = Math.max(1, (delayMs / 1000) * sampleRate);
  const isLoop = params.mode === 'loop';
  const clampedFb = Math.min(0.94, Math.max(0, params.feedback * 0.94));
  const wetGain = Math.min(1.0, Math.max(0, params.effectLevel));

  return {
    sampleRate,
    maxDelaySamples,
    bufferL: new Float32Array(maxDelaySamples),
    bufferR: new Float32Array(maxDelaySamples),
    writeIdx: 0,
    smoothedDelaySamples: initialDelaySamples,
    smoothedFeedback: clampedFb,
    smoothedWet: wetGain,
    smoothedBypassGain: params.enabled ? 1 : 0,
    lpL: 0,
    lpR: 0,
    loopHolding: isLoop && params.enabled,
    loopLengthSamples: Math.max(256, Math.round(initialDelaySamples)),
    loopCapturedSamples: 0,
    loopReadIdx: 0,
    isLoopMode: isLoop,
    enabled: params.enabled,
    targetDelaySamples: initialDelaySamples,
    targetFeedback: clampedFb,
    targetWet: wetGain,
  };
}

export function updateCoreDspParams(state: CoreDspState, params: PedalParams, snap = false): void {
  const delayMs = getModeDelayTimeMs(params.mode, params.timeNorm);
  const clampedMs = Math.max(12.5, Math.min(MAX_DELAY_MS - 10, delayMs));
  state.targetDelaySamples = Math.max(1, (clampedMs / 1000) * state.sampleRate);
  state.targetFeedback = Math.min(0.94, Math.max(0, params.feedback * 0.94));
  state.targetWet = Math.min(1.0, Math.max(0, params.effectLevel));

  if (snap) {
    state.smoothedDelaySamples = state.targetDelaySamples;
    state.smoothedFeedback = state.targetFeedback;
    state.smoothedWet = state.targetWet;
    state.smoothedBypassGain = params.enabled ? 1.0 : 0.0;
  }

  const wasLoop = state.isLoopMode;
  const nowLoop = params.mode === 'loop';
  state.isLoopMode = nowLoop;
  state.enabled = params.enabled;

  if (nowLoop) {
    if (!wasLoop) {
      state.loopHolding = false;
      state.loopCapturedSamples = 0;
    }
    if (params.enabled && !state.loopHolding) {
      state.loopHolding = true;
      state.loopLengthSamples = Math.max(256, Math.min(state.maxDelaySamples - 4, Math.round(state.targetDelaySamples)));
      state.loopCapturedSamples = 0;
      state.loopReadIdx = 0;
    } else if (!params.enabled) {
      state.loopHolding = false;
      state.loopCapturedSamples = 0;
    }
  } else {
    state.loopHolding = false;
    state.loopCapturedSamples = 0;
  }
}

export function processStereoSample(
  state: CoreDspState,
  inL: number,
  inR: number
): { outL: number; outR: number; wetPeak: number } {
  const delaySmoothCoeff = 0.0018;
  const gainSmoothCoeff = 0.006;

  state.smoothedDelaySamples += (state.targetDelaySamples - state.smoothedDelaySamples) * delaySmoothCoeff;
  state.smoothedFeedback += (state.targetFeedback - state.smoothedFeedback) * gainSmoothCoeff;
  state.smoothedWet += (state.targetWet - state.smoothedWet) * gainSmoothCoeff;

  const targetActive = state.enabled ? 1.0 : 0.0;
  state.smoothedBypassGain += (targetActive - state.smoothedBypassGain) * 0.01;

  let delayedL = 0;
  let delayedR = 0;
  const len = state.maxDelaySamples;

  if (state.isLoopMode && state.loopHolding) {
    const loopLen = Math.max(256, Math.min(len - 4, Math.round(state.targetDelaySamples)));
    if (loopLen !== state.loopLengthSamples) {
      state.loopLengthSamples = loopLen;
      state.loopReadIdx = state.loopReadIdx % loopLen;
    }
    if (state.loopCapturedSamples < state.loopLengthSamples) {
      // Fill the loop phrase with incoming audio before locking into repeat
      state.bufferL[state.writeIdx] = Math.tanh(inL * 0.95);
      state.bufferR[state.writeIdx] = Math.tanh(inR * 0.95);
      state.writeIdx = (state.writeIdx + 1) % len;
      state.loopCapturedSamples++;
      delayedL = 0;
      delayedR = 0;
    } else {
      const readPos = (state.writeIdx - state.loopLengthSamples + state.loopReadIdx + len * 2) % len;
      delayedL = state.bufferL[readPos];
      delayedR = state.bufferR[readPos];
      state.loopReadIdx = (state.loopReadIdx + 1) % state.loopLengthSamples;
    }
  } else {
    let readPos = state.writeIdx - state.smoothedDelaySamples;
    while (readPos < 0) readPos += len;
    const idx0 = Math.floor(readPos) % len;
    const idx1 = (idx0 + 1) % len;
    const frac = readPos - Math.floor(readPos);

    delayedL = state.bufferL[idx0] * (1 - frac) + state.bufferL[idx1] * frac;
    delayedR = state.bufferR[idx0] * (1 - frac) + state.bufferR[idx1] * frac;

    // Gentle high-frequency damping in feedback loop (keeps digital clarity while avoiding harsh metallic fizz)
    const damp = 0.72;
    state.lpL = state.lpL + damp * (delayedL - state.lpL);
    state.lpR = state.lpR + damp * (delayedR - state.lpR);

    const fb = state.smoothedFeedback;
    const feedL = Math.tanh((inL + state.lpL * fb) * 0.95);
    const feedR = Math.tanh((inR + state.lpR * fb) * 0.95);

    state.bufferL[state.writeIdx] = feedL;
    state.bufferR[state.writeIdx] = feedR;
    state.writeIdx = (state.writeIdx + 1) % len;
  }

  const wetL = delayedL * state.smoothedWet * state.smoothedBypassGain;
  const wetR = delayedR * state.smoothedWet * state.smoothedBypassGain;

  const outL = Math.tanh((inL + wetL) * 0.98);
  const outR = Math.tanh((inR + wetR) * 0.98);

  return {
    outL,
    outR,
    wetPeak: Math.max(Math.abs(wetL), Math.abs(wetR)),
  };
}

/**
 * Offline render pass using the EXACT same circular-buffer DSP algorithm.
 * Always runs non-destructively against the untouched original clean buffer and
 * appends the complete natural echo tail so repeats decay cleanly in exported WAVs.
 */
export function processAudioBufferOffline(
  input: AudioBuffer,
  params: PedalParams
): { left: Float32Array; right: Float32Array; sampleRate: number } {
  const sampleRate = input.sampleRate;
  const srcL = input.getChannelData(0);
  const srcR = input.numberOfChannels > 1 ? input.getChannelData(1) : srcL;

  const tailSec = computeEchoTailSec(params);
  const tailFrames = Math.ceil(tailSec * sampleRate);
  const totalFrames = srcL.length + tailFrames;

  const outL = new Float32Array(totalFrames);
  const outR = new Float32Array(totalFrames);

  const state = createCoreDspState(sampleRate, params);
  let maxAbs = 0;

  for (let i = 0; i < totalFrames; i++) {
    const inL = i < srcL.length ? srcL[i] : 0;
    const inR = i < srcR.length ? srcR[i] : 0;
    const res = processStereoSample(state, inL, inR);
    outL[i] = res.outL;
    outR[i] = res.outR;
    const peak = Math.max(Math.abs(res.outL), Math.abs(res.outR));
    if (peak > maxAbs) maxAbs = peak;
  }

  // Prevent clipping while preserving natural dynamics
  if (maxAbs > 0.98) {
    const norm = 0.98 / maxAbs;
    for (let i = 0; i < totalFrames; i++) {
      outL[i] *= norm;
      outR[i] *= norm;
    }
  }

  return { left: outL, right: outR, sampleRate };
}

/**
 * Encodes stereo Float32 PCM arrays into a valid standard 16-bit signed PCM RIFF/WAVE Blob.
 */
export function encodeWavBlob(left: Float32Array, right: Float32Array, sampleRate: number): Blob {
  const numChannels = 2;
  const numFrames = left.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat 1 = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i] ?? l));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 4;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export function concatFloat32Chunks(chunks: Float32Array[]): Float32Array {
  let totalLen = 0;
  for (let i = 0; i < chunks.length; i++) {
    totalLen += chunks[i].length;
  }
  const merged = new Float32Array(totalLen);
  let cursor = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], cursor);
    cursor += chunks[i].length;
  }
  return merged;
}

/**
 * Generates the standalone AudioWorkletProcessor script running on the dedicated
 * real-time audio rendering thread. Uses the exact same circular delay buffer,
 * fractional linear interpolation, damping filter, tanh soft limiter, Short Loop
 * hold buffer, and silent-monitoring enforcement.
 */
export function buildDelayWorkletSource(): string {
  return `
class TD3TDelayProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sampleRateHz = sampleRate;
    this.maxDelaySamples = Math.ceil(1.2 * this.sampleRateHz) + 8;
    this.bufferL = new Float32Array(this.maxDelaySamples);
    this.bufferR = new Float32Array(this.maxDelaySamples);
    this.writeIdx = 0;

    this.enabled = true;
    this.isLoopMode = false;
    this.loopHolding = false;
    this.loopLengthSamples = Math.max(256, Math.round(0.38 * this.sampleRateHz));
    this.loopCapturedSamples = 0;
    this.loopReadIdx = 0;

    this.targetDelaySamples = Math.max(1, 0.38 * this.sampleRateHz);
    this.smoothedDelaySamples = this.targetDelaySamples;
    this.targetFeedback = 0.45;
    this.smoothedFeedback = 0.45;
    this.targetWet = 0.65;
    this.smoothedWet = 0.65;
    this.smoothedBypassGain = 1.0;

    this.lpL = 0;
    this.lpR = 0;

    // HARD hardware-style silent monitor enforcement for RECORDING mode
    this.monitorMuted = false;
    this.capturing = false;

    this.meterCounter = 0;
    this.inPeak = 0;
    this.outPeak = 0;
    this.wetPeak = 0;
    this.waveBuf = new Float32Array(32);
    this.waveIdx = 0;
    this.waveDecim = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'params') {
        const delayMs = Math.max(12.5, Math.min(1190, msg.delayMs));
        this.targetDelaySamples = Math.max(1, (delayMs / 1000) * this.sampleRateHz);
        this.targetFeedback = Math.min(0.94, Math.max(0, msg.feedback * 0.94));
        this.targetWet = Math.min(1.0, Math.max(0, msg.effectLevel));

        if (msg.snap) {
          this.smoothedDelaySamples = this.targetDelaySamples;
          this.smoothedFeedback = this.targetFeedback;
          this.smoothedWet = this.targetWet;
          this.smoothedBypassGain = msg.enabled ? 1.0 : 0.0;
        }

        const wasLoop = this.isLoopMode;
        this.isLoopMode = msg.mode === 'loop';
        this.enabled = Boolean(msg.enabled);

        if (this.isLoopMode) {
          if (!wasLoop) {
            this.loopHolding = false;
            this.loopCapturedSamples = 0;
          }
          if (this.enabled && !this.loopHolding) {
            this.loopHolding = true;
            this.loopLengthSamples = Math.max(256, Math.min(this.maxDelaySamples - 4, Math.round(this.targetDelaySamples)));
            this.loopCapturedSamples = 0;
            this.loopReadIdx = 0;
          } else if (!this.enabled) {
            this.loopHolding = false;
            this.loopCapturedSamples = 0;
          }
        } else {
          this.loopHolding = false;
          this.loopCapturedSamples = 0;
        }
      } else if (msg.type === 'modeFlags') {
        this.monitorMuted = Boolean(msg.monitorMuted);
        this.capturing = Boolean(msg.capturing);
      } else if (msg.type === 'clear') {
        this.bufferL.fill(0);
        this.bufferR.fill(0);
        this.lpL = 0;
        this.lpR = 0;
        this.loopReadIdx = 0;
        this.loopCapturedSamples = 0;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : output[0];
    const frames = outL.length;

    const hasInput = input && input.length > 0 && input[0] && input[0].length >= frames;
    const inL = hasInput ? input[0] : null;
    const inR = hasInput ? (input.length > 1 ? input[1] : input[0]) : null;

    let capL = null;
    let capR = null;
    if (this.capturing) {
      capL = new Float32Array(frames);
      capR = new Float32Array(frames);
    }

    const len = this.maxDelaySamples;
    const damp = 0.72;
    const delayCoeff = 0.0018;
    const gainCoeff = 0.006;

    for (let i = 0; i < frames; i++) {
      const sL = inL ? inL[i] : 0;
      const sR = inR ? inR[i] : 0;

      const absIn = Math.max(Math.abs(sL), Math.abs(sR));
      if (absIn > this.inPeak) this.inPeak = absIn;

      this.smoothedDelaySamples += (this.targetDelaySamples - this.smoothedDelaySamples) * delayCoeff;
      this.smoothedFeedback += (this.targetFeedback - this.smoothedFeedback) * gainCoeff;
      this.smoothedWet += (this.targetWet - this.smoothedWet) * gainCoeff;

      const targetActive = this.enabled ? 1.0 : 0.0;
      this.smoothedBypassGain += (targetActive - this.smoothedBypassGain) * 0.01;

      let delayedL = 0;
      let delayedR = 0;

      if (this.isLoopMode && this.loopHolding) {
        const loopLen = Math.max(256, Math.min(len - 4, Math.round(this.targetDelaySamples)));
        if (loopLen !== this.loopLengthSamples) {
          this.loopLengthSamples = loopLen;
          this.loopReadIdx = this.loopReadIdx % loopLen;
        }
        if (this.loopCapturedSamples < this.loopLengthSamples) {
          this.bufferL[this.writeIdx] = Math.tanh(sL * 0.95);
          this.bufferR[this.writeIdx] = Math.tanh(sR * 0.95);
          this.writeIdx = (this.writeIdx + 1) % len;
          this.loopCapturedSamples++;
          delayedL = 0;
          delayedR = 0;
        } else {
          const readPos = (this.writeIdx - this.loopLengthSamples + this.loopReadIdx + len * 2) % len;
          delayedL = this.bufferL[readPos];
          delayedR = this.bufferR[readPos];
          this.loopReadIdx = (this.loopReadIdx + 1) % this.loopLengthSamples;
        }
      } else {
        let readPos = this.writeIdx - this.smoothedDelaySamples;
        while (readPos < 0) readPos += len;
        const idx0 = Math.floor(readPos) % len;
        const idx1 = (idx0 + 1) % len;
        const frac = readPos - Math.floor(readPos);

        delayedL = this.bufferL[idx0] * (1 - frac) + this.bufferL[idx1] * frac;
        delayedR = this.bufferR[idx0] * (1 - frac) + this.bufferR[idx1] * frac;

        this.lpL = this.lpL + damp * (delayedL - this.lpL);
        this.lpR = this.lpR + damp * (delayedR - this.lpR);

        const fb = this.smoothedFeedback;
        this.bufferL[this.writeIdx] = Math.tanh((sL + this.lpL * fb) * 0.95);
        this.bufferR[this.writeIdx] = Math.tanh((sR + this.lpR * fb) * 0.95);
        this.writeIdx = (this.writeIdx + 1) % len;
      }

      const wetL = delayedL * this.smoothedWet * this.smoothedBypassGain;
      const wetR = delayedR * this.smoothedWet * this.smoothedBypassGain;

      const absWet = Math.max(Math.abs(wetL), Math.abs(wetR));
      if (absWet > this.wetPeak) this.wetPeak = absWet;

      const procL = Math.tanh((sL + wetL) * 0.98);
      const procR = Math.tanh((sR + wetR) * 0.98);

      const absOut = Math.max(Math.abs(procL), Math.abs(procR));
      if (absOut > this.outPeak) this.outPeak = absOut;

      // CRITICAL: Capture the ORIGINAL CLEAN DRY voice input (sL/sR) separately,
      // NEVER the baked wet signal, so all four echo knobs can be adjusted freely
      // after recording without ever stacking effects on processed audio.
      if (capL && capR) {
        capL[i] = sL;
        capR[i] = sR;
      }

      // CRITICAL: When monitorMuted is true (RECORDING mode), ALWAYS write zeros
      // to speaker/headphone output buffers regardless of downstream nodes.
      if (this.monitorMuted) {
        outL[i] = 0;
        if (outR !== outL) outR[i] = 0;
      } else {
        outL[i] = procL;
        if (outR !== outL) outR[i] = procR;
      }

      this.waveDecim++;
      if (this.waveDecim >= 24) {
        this.waveDecim = 0;
        this.waveBuf[this.waveIdx] = procL;
        this.waveIdx = (this.waveIdx + 1) % this.waveBuf.length;
      }
    }

    if (capL && capR) {
      this.port.postMessage(
        { type: 'captureChunk', left: capL, right: capR },
        [capL.buffer, capR.buffer]
      );
    }

    this.meterCounter += frames;
    if (this.meterCounter >= 2048) {
      this.meterCounter = 0;
      this.port.postMessage({
        type: 'meter',
        inputPeak: this.inPeak,
        outputPeak: this.outPeak,
        wetPeak: this.wetPeak,
        loopCaptured: this.isLoopMode && this.loopHolding,
        delayTimeMs: (this.smoothedDelaySamples / this.sampleRateHz) * 1000,
        waveform: Array.from(this.waveBuf),
      });
      this.inPeak *= 0.25;
      this.outPeak *= 0.25;
      this.wetPeak *= 0.25;
    }

    return true;
  }
}

registerProcessor('td3t-delay-processor', TD3TDelayProcessor);
`;
}

export function getModeCodeLabel(mode: DelayModeId): string {
  switch (mode) {
    case 'short':
      return 'SHORT';
    case 'medium':
      return 'MEDIUM';
    case 'long':
      return 'LONG';
    case 'loop':
      return 'SHORT LOOP';
  }
}
