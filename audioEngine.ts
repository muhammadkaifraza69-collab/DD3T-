import {
  buildDelayWorkletSource,
  computeEchoTailSec,
  concatFloat32Chunks,
  createCoreDspState,
  CoreDspState,
  encodeWavBlob,
  processAudioBufferOffline,
  processStereoSample,
  updateCoreDspParams,
} from './dspKernel';
import {
  getModeDelayTimeMs,
  MeterSnapshot,
  OperatingMode,
  PedalParams,
  PlaybackSnapshot,
  SavedRecording,
} from './types';

export interface AudioEngineCallbacks {
  onModeChange: (mode: OperatingMode) => void;
  onMeter: (snapshot: MeterSnapshot) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  onRecordingTimer: (elapsedSec: number) => void;
  onPlaybackUpdate: (snapshot: PlaybackSnapshot) => void;
  onPlaybackEnded: () => void;
}

export interface FinalizedRecording {
  savedRecording: SavedRecording;
  dryBuffer: AudioBuffer;
}

const DEFAULT_METER: MeterSnapshot = {
  inputPeak: 0,
  outputPeak: 0,
  wetPeak: 0,
  loopCaptured: false,
  delayTimeMs: 380,
  waveform: new Array(32).fill(0),
};

/**
 * Hardware-isolated audio graph engine managing strictly separate operating modes:
 * - IDLE: No mic open, completely silent.
 * - LIVE: Real-time low-latency mic monitoring through delay DSP to output.
 * - RECORDING: Captures ONLY the untouched CLEAN DRY microphone voice separately
 *              with HARD-MUTED monitoring (zeroed AudioWorklet output + 0-gain sink).
 * - FILE_PREVIEW: Non-destructive playback of the untouched clean recording or
 *                 imported MP3/WAV through the LIVE delay DSP engine with full
 *                 knob control, seeking, pause/resume, and natural echo tail.
 */
export class DelayAudioEngine {
  private ctx: AudioContext | null = null;
  private workletLoaded = false;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackNode: ScriptProcessorNode | null = null;
  private fallbackState: CoreDspState | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private monitorGain: GainNode | null = null;
  private fileSource: AudioBufferSourceNode | null = null;

  private operatingMode: OperatingMode = 'idle';
  private params: PedalParams;
  private callbacks: AudioEngineCallbacks;

  private recordedLeftChunks: Float32Array[] = [];
  private recordedRightChunks: Float32Array[] = [];
  private recordingStartTime = 0;
  private recordingTimerId: number | null = null;
  private usingFallbackMonitorMute = false;

  // Non-destructive clean-audio playback transport state
  private playbackBuffer: AudioBuffer | null = null;
  private playbackStartOffsetSec = 0;
  private playbackStartedAtCtxTime = 0;
  private playbackPausedAtSec = 0;
  private isPlaybackPaused = false;
  private playbackTimerId: number | null = null;
  private playbackSessionId = 0;

  private deviceChangeHandler: () => void;
  private visibilityHandler: () => void;

  constructor(initialParams: PedalParams, callbacks: AudioEngineCallbacks) {
    this.params = { ...initialParams };
    this.callbacks = callbacks;

    this.deviceChangeHandler = () => {
      if (this.operatingMode === 'live') {
        this.callbacks.onNotice('Audio device changed — output routing updated.');
      } else if (this.operatingMode === 'recording') {
        this.callbacks.onNotice('Audio device changed — recording stays silently muted.');
      }
    };

    this.visibilityHandler = () => {
      if (document.hidden && this.operatingMode === 'live' && this.ctx && this.ctx.state === 'suspended') {
        this.callbacks.onNotice('Audio paused while app is in background.');
      }
    };

    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      navigator.mediaDevices.addEventListener?.('devicechange', this.deviceChangeHandler);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }
  }

  public getOperatingMode(): OperatingMode {
    return this.operatingMode;
  }

  public getPlaybackSnapshot(): PlaybackSnapshot {
    const dryDurationSec = this.playbackBuffer?.duration ?? 0;
    const tailSec = dryDurationSec > 0 ? computeEchoTailSec(this.params) : 0;
    const totalDurationSec = dryDurationSec + tailSec;
    const isPlaying = this.operatingMode === 'file_preview';
    let currentTimeSec = this.playbackPausedAtSec;

    if (isPlaying && this.ctx) {
      currentTimeSec = Math.max(
        0,
        this.playbackStartOffsetSec + (this.ctx.currentTime - this.playbackStartedAtCtxTime)
      );
    }

    currentTimeSec = Math.min(totalDurationSec, Math.max(0, currentTimeSec));
    return {
      isPlaying,
      isPaused: !isPlaying && this.isPlaybackPaused && dryDurationSec > 0,
      currentTimeSec,
      dryDurationSec,
      tailSec,
      totalDurationSec,
      remainingSec: Math.max(0, totalDurationSec - currentTimeSec),
    };
  }

  private emitPlaybackSnapshot(): void {
    this.callbacks.onPlaybackUpdate(this.getPlaybackSnapshot());
  }

  public async ensureAudioContext(): Promise<AudioContext> {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.workletLoaded = false;
      this.ctx.onstatechange = () => {
        if (this.ctx?.state === 'interrupted' && this.operatingMode === 'live') {
          this.callbacks.onNotice('Audio stream interrupted. Press LIVE to resume.');
        }
      };
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  private async ensureProcessorNode(ctx: AudioContext): Promise<AudioNode> {
    if (this.workletNode) return this.workletNode;
    if (this.fallbackNode) return this.fallbackNode;

    if (typeof ctx.audioWorklet !== 'undefined') {
      try {
        if (!this.workletLoaded) {
          const source = buildDelayWorkletSource();
          const blob = new Blob([source], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          try {
            await ctx.audioWorklet.addModule(url);
            this.workletLoaded = true;
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        const node = new AudioWorkletNode(ctx, 'td3t-delay-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
        });
        node.port.onmessage = (event) => {
          const msg = event.data;
          if (!msg) return;
          if (msg.type === 'captureChunk' && this.operatingMode === 'recording') {
            this.recordedLeftChunks.push(msg.left);
            this.recordedRightChunks.push(msg.right);
          } else if (msg.type === 'meter') {
            this.callbacks.onMeter(msg as MeterSnapshot);
          }
        };
        this.workletNode = node;
        this.pushParamsToProcessor(true);
        return node;
      } catch {
        // Gracefully fall back to ScriptProcessor running the exact same DSP kernel
      }
    }

    const sp = ctx.createScriptProcessor(1024, 2, 2);
    this.fallbackState = createCoreDspState(ctx.sampleRate, this.params);
    let meterTick = 0;
    let inPeak = 0;
    let outPeak = 0;
    let wetPeak = 0;
    const wave = new Array<number>(32).fill(0);
    let waveIdx = 0;

    sp.onaudioprocess = (ev) => {
      const state = this.fallbackState!;
      const inL = ev.inputBuffer.getChannelData(0);
      const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : inL;
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.numberOfChannels > 1 ? ev.outputBuffer.getChannelData(1) : outL;
      const len = inL.length;

      let capL: Float32Array | null = null;
      let capR: Float32Array | null = null;
      if (this.operatingMode === 'recording') {
        capL = new Float32Array(len);
        capR = new Float32Array(len);
      }

      for (let i = 0; i < len; i++) {
        const sL = inL[i];
        const sR = inR[i];
        const ai = Math.max(Math.abs(sL), Math.abs(sR));
        if (ai > inPeak) inPeak = ai;

        const res = processStereoSample(state, sL, sR);
        if (res.wetPeak > wetPeak) wetPeak = res.wetPeak;
        const ao = Math.max(Math.abs(res.outL), Math.abs(res.outR));
        if (ao > outPeak) outPeak = ao;

        // Capture ONLY the untouched clean dry voice input (sL/sR)
        if (capL && capR) {
          capL[i] = sL;
          capR[i] = sR;
        }

        if (this.usingFallbackMonitorMute) {
          outL[i] = 0;
          outR[i] = 0;
        } else {
          outL[i] = res.outL;
          outR[i] = res.outR;
        }

        if (i % 32 === 0) {
          wave[waveIdx] = res.outL;
          waveIdx = (waveIdx + 1) % wave.length;
        }
      }

      if (capL && capR) {
        this.recordedLeftChunks.push(capL);
        this.recordedRightChunks.push(capR);
      }

      meterTick += len;
      if (meterTick >= 2048) {
        meterTick = 0;
        this.callbacks.onMeter({
          inputPeak: inPeak,
          outputPeak: outPeak,
          wetPeak,
          loopCaptured: state.isLoopMode && state.loopHolding,
          delayTimeMs: (state.smoothedDelaySamples / state.sampleRate) * 1000,
          waveform: [...wave],
        });
        inPeak *= 0.25;
        outPeak *= 0.25;
        wetPeak *= 0.25;
      }
    };

    this.fallbackNode = sp;
    return sp;
  }

  private setModeFlags(monitorMuted: boolean, capturing: boolean): void {
    this.usingFallbackMonitorMute = monitorMuted;
    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'modeFlags',
        monitorMuted,
        capturing,
      });
    }
    if (this.monitorGain && this.ctx) {
      const target = monitorMuted ? 0.0 : 1.0;
      this.monitorGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.monitorGain.gain.setValueAtTime(target, this.ctx.currentTime);
    }
  }

  public updateParams(next: PedalParams): void {
    this.params = { ...next };
    this.pushParamsToProcessor(false);
    // Keep playback timeline total duration & echo tail zone synced immediately
    if (this.playbackBuffer) {
      this.emitPlaybackSnapshot();
    }
  }

  private pushParamsToProcessor(snap = false): void {
    const delayMs = getModeDelayTimeMs(this.params.mode, this.params.timeNorm);
    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'params',
        enabled: this.params.enabled,
        mode: this.params.mode,
        delayMs,
        feedback: this.params.feedback,
        effectLevel: this.params.effectLevel,
        snap,
      });
    }
    if (this.fallbackState) {
      updateCoreDspParams(this.fallbackState, this.params, snap);
    }
  }

  private clearDelayBuffer(): void {
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'clear' });
    }
    if (this.fallbackState) {
      this.fallbackState.bufferL.fill(0);
      this.fallbackState.bufferR.fill(0);
      this.fallbackState.lpL = 0;
      this.fallbackState.lpR = 0;
      this.fallbackState.loopReadIdx = 0;
      this.fallbackState.loopCapturedSamples = 0;
    }
  }

  private async requestMicrophone(): Promise<MediaStream> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone access is not available in this browser.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
      video: false,
    });
    stream.getAudioTracks().forEach((track) => {
      track.onended = () => {
        if (this.operatingMode === 'live') {
          this.stopAll();
          this.callbacks.onNotice('Microphone disconnected — LIVE stopped.');
        } else if (this.operatingMode === 'recording') {
          this.callbacks.onNotice('Microphone disconnected — tap STOP to finalize WAV.');
        }
      };
    });
    return stream;
  }

  private clearPlaybackTimer(): void {
    if (this.playbackTimerId !== null) {
      window.clearInterval(this.playbackTimerId);
      this.playbackTimerId = null;
    }
  }

  private teardownGraphNodes(): void {
    this.playbackSessionId++;
    this.clearPlaybackTimer();

    if (this.fileSource) {
      try {
        this.fileSource.onended = null;
        this.fileSource.stop();
      } catch {
        // already stopped
      }
      try {
        this.fileSource.disconnect();
      } catch {
        // noop
      }
      this.fileSource = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // noop
      }
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      this.micStream = null;
    }
    const proc = this.workletNode || this.fallbackNode;
    if (proc) {
      try {
        proc.disconnect();
      } catch {
        // noop
      }
    }
    if (this.monitorGain) {
      try {
        this.monitorGain.disconnect();
      } catch {
        // noop
      }
      this.monitorGain = null;
    }
    if (this.recordingTimerId !== null) {
      window.clearInterval(this.recordingTimerId);
      this.recordingTimerId = null;
    }
  }

  /**
   * Starts real-time LIVE microphone monitoring through the digital delay DSP.
   */
  public async startLive(): Promise<void> {
    if (this.operatingMode === 'recording') {
      await this.stopRecordingWithoutSave();
    }
    this.isPlaybackPaused = false;
    this.teardownGraphNodes();

    try {
      const ctx = await this.ensureAudioContext();
      const stream = await this.requestMicrophone();
      const proc = await this.ensureProcessorNode(ctx);

      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);
      this.monitorGain = ctx.createGain();
      this.monitorGain.gain.value = 1.0;

      this.clearDelayBuffer();
      this.setModeFlags(false, false);
      this.pushParamsToProcessor(true);

      this.micSource.connect(proc);
      proc.connect(this.monitorGain);
      this.monitorGain.connect(ctx.destination);

      this.operatingMode = 'live';
      this.callbacks.onModeChange('live');
      if (this.playbackBuffer) {
        this.emitPlaybackSnapshot();
      }
    } catch (err) {
      this.teardownGraphNodes();
      this.operatingMode = 'idle';
      this.callbacks.onModeChange('idle');
      const message =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission denied. Allow microphone access to use LIVE monitoring.'
          : err instanceof Error
            ? err.message
            : 'Unable to start live microphone monitoring.';
      this.callbacks.onError(message);
    }
  }

  /**
   * Starts RECORDING mode capturing the ORIGINAL CLEAN DRY voice separately
   * with STRICTLY SILENT MONITORING (worklet output zeroed + 0-gain silent sink).
   */
  public async startRecording(): Promise<void> {
    this.isPlaybackPaused = false;
    this.teardownGraphNodes();
    this.recordedLeftChunks = [];
    this.recordedRightChunks = [];

    try {
      const ctx = await this.ensureAudioContext();
      const stream = await this.requestMicrophone();
      const proc = await this.ensureProcessorNode(ctx);

      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);

      const silentSink = ctx.createGain();
      silentSink.gain.setValueAtTime(0.0, ctx.currentTime);
      this.monitorGain = silentSink;

      this.clearDelayBuffer();
      this.setModeFlags(true, true);
      this.pushParamsToProcessor(true);

      this.micSource.connect(proc);
      proc.connect(silentSink);
      silentSink.connect(ctx.destination);

      this.operatingMode = 'recording';
      this.recordingStartTime = performance.now();
      this.callbacks.onModeChange('recording');
      this.callbacks.onRecordingTimer(0);

      this.recordingTimerId = window.setInterval(() => {
        const elapsed = (performance.now() - this.recordingStartTime) / 1000;
        this.callbacks.onRecordingTimer(elapsed);
      }, 200);
    } catch (err) {
      this.teardownGraphNodes();
      this.operatingMode = 'idle';
      this.callbacks.onModeChange('idle');
      const message =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission denied. Allow microphone access to record.'
          : err instanceof Error
            ? err.message
            : 'Unable to start silent recording.';
      this.callbacks.onError(message);
    }
  }

  private async stopRecordingWithoutSave(): Promise<void> {
    this.setModeFlags(true, false);
    this.teardownGraphNodes();
    this.recordedLeftChunks = [];
    this.recordedRightChunks = [];
  }

  /**
   * Stops active recording, preserves the untouched CLEAN DRY voice as BOTH
   * a reusable AudioBuffer and a valid 16-bit PCM WAV master file, releases mic
   * resources, and keeps the app completely silent.
   */
  public async stopRecordingAndFinalize(): Promise<FinalizedRecording | null> {
    if (this.operatingMode !== 'recording') return null;

    this.setModeFlags(true, false);
    const ctx = await this.ensureAudioContext();
    const sampleRate = ctx.sampleRate;

    // Give AudioWorklet port a brief tick to flush the final captured chunk
    await new Promise((resolve) => window.setTimeout(resolve, 55));

    const left = concatFloat32Chunks(this.recordedLeftChunks);
    const rightMerged = concatFloat32Chunks(this.recordedRightChunks);
    const right = rightMerged.length === left.length ? rightMerged : left;

    this.teardownGraphNodes();
    this.recordedLeftChunks = [];
    this.recordedRightChunks = [];
    this.operatingMode = 'idle';
    this.callbacks.onModeChange('idle');
    this.callbacks.onMeter({
      ...DEFAULT_METER,
      delayTimeMs: getModeDelayTimeMs(this.params.mode, this.params.timeNorm),
    });

    if (left.length === 0) {
      this.callbacks.onError('No audio samples were captured.');
      return null;
    }

    // Build untouched clean stereo AudioBuffer for instant non-destructive playback & re-export
    const dryBuffer = ctx.createBuffer(2, left.length, sampleRate);
    dryBuffer.getChannelData(0).set(left);
    dryBuffer.getChannelData(1).set(right);

    const blob = encodeWavBlob(left, right, sampleRate);
    const durationSec = left.length / sampleRate;
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
      now.getDate()
    ).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(
      now.getMinutes()
    ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const filename = `TD3T-CLEAN-${stamp}.wav`;

    const savedRecording: SavedRecording = {
      id: `rec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      filename,
      createdAt: Date.now(),
      durationSec,
      sampleRate,
      channels: 2,
      sizeBytes: blob.size,
      source: 'recording',
      isCleanSource: true,
      delayTimeMs: getModeDelayTimeMs(this.params.mode, this.params.timeNorm),
      mode: this.params.mode,
      feedbackPct: Math.round(this.params.feedback * 100),
      effectLevelPct: Math.round(this.params.effectLevel * 100),
      blob,
    };

    this.playbackBuffer = dryBuffer;
    this.playbackStartOffsetSec = 0;
    this.playbackPausedAtSec = 0;
    this.isPlaybackPaused = false;
    this.emitPlaybackSnapshot();

    return { savedRecording, dryBuffer };
  }

  /**
   * Registers an untouched clean AudioBuffer (from a recording or imported file)
   * on the interactive timeline without starting playback.
   */
  public setActiveCleanBuffer(buffer: AudioBuffer | null): void {
    if (this.operatingMode === 'file_preview') {
      this.stopAll();
    }
    this.playbackBuffer = buffer;
    this.playbackStartOffsetSec = 0;
    this.playbackPausedAtSec = 0;
    this.isPlaybackPaused = false;
    this.emitPlaybackSnapshot();
  }

  /**
   * Decodes an imported MP3 or WAV file into an AudioBuffer.
   */
  public async decodeAudioFile(file: File): Promise<AudioBuffer> {
    const ctx = await this.ensureAudioContext();
    const arrayBuffer = await file.arrayBuffer();
    try {
      return await ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch {
      throw new Error('Could not decode this audio file. Please select a valid MP3 or WAV file.');
    }
  }

  /**
   * Decodes a saved clean WAV Blob from local IndexedDB into an AudioBuffer.
   */
  public async decodeBlobToBuffer(blob: Blob): Promise<AudioBuffer> {
    const ctx = await this.ensureAudioContext();
    const arrayBuffer = await blob.arrayBuffer();
    return ctx.decodeAudioData(arrayBuffer.slice(0));
  }

  /**
   * Non-destructively plays the untouched clean AudioBuffer through the LIVE delay
   * DSP engine starting at startOffsetSec. Every knob change (E.LEVEL, FEEDBACK,
   * TIME, MODE) and bypass toggle immediately shapes the sound, and the complete
   * echo tail rings out naturally after the source finishes.
   */
  public async startDryPlayback(buffer: AudioBuffer, startOffsetSec?: number): Promise<void> {
    if (this.operatingMode === 'recording') {
      await this.stopRecordingWithoutSave();
    }
    this.teardownGraphNodes();

    const ctx = await this.ensureAudioContext();
    const proc = await this.ensureProcessorNode(ctx);

    this.playbackBuffer = buffer;
    const requestedOffset =
      typeof startOffsetSec === 'number'
        ? startOffsetSec
        : this.isPlaybackPaused
          ? this.playbackPausedAtSec
          : 0;
    const safeOffset = Math.max(0, Math.min(Math.max(0, buffer.duration - 0.02), requestedOffset));

    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = 1.0;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    this.fileSource = src;

    this.clearDelayBuffer();
    this.setModeFlags(false, false);
    // Snap DSP parameters immediately so playback reflects the exact current knob positions from sample 0
    this.pushParamsToProcessor(true);

    src.connect(proc);
    proc.connect(this.monitorGain);
    this.monitorGain.connect(ctx.destination);

    const sessionId = this.playbackSessionId;
    this.playbackStartOffsetSec = safeOffset;
    this.playbackPausedAtSec = safeOffset;
    this.isPlaybackPaused = false;
    this.playbackStartedAtCtxTime = ctx.currentTime;

    this.operatingMode = 'file_preview';
    this.callbacks.onModeChange('file_preview');

    // Note: Do NOT stop on src.onended so the natural echo tail finishes cleanly!
    src.onended = () => {
      if (this.playbackSessionId !== sessionId) return;
      this.fileSource = null;
    };

    src.start(0, safeOffset);
    this.emitPlaybackSnapshot();

    this.playbackTimerId = window.setInterval(() => {
      if (this.playbackSessionId !== sessionId || this.operatingMode !== 'file_preview') {
        this.clearPlaybackTimer();
        return;
      }
      const snap = this.getPlaybackSnapshot();
      this.callbacks.onPlaybackUpdate(snap);

      if (snap.currentTimeSec >= snap.totalDurationSec - 0.015) {
        this.finishPlaybackNaturally();
      }
    }, 50);
  }

  /**
   * Backwards-compatible alias for starting live DSP preview of an AudioBuffer.
   */
  public async startFilePreview(buffer: AudioBuffer): Promise<void> {
    await this.startDryPlayback(buffer, 0);
  }

  private finishPlaybackNaturally(): void {
    this.clearPlaybackTimer();
    this.teardownGraphNodes();
    this.operatingMode = 'idle';
    this.playbackStartOffsetSec = 0;
    this.playbackPausedAtSec = 0;
    this.isPlaybackPaused = false;
    this.callbacks.onModeChange('idle');
    this.callbacks.onMeter({
      ...DEFAULT_METER,
      delayTimeMs: getModeDelayTimeMs(this.params.mode, this.params.timeNorm),
    });
    this.emitPlaybackSnapshot();
    this.callbacks.onPlaybackEnded();
  }

  /**
   * Pauses active dry playback, preserving the current timestamp on the timeline.
   */
  public pauseDryPlayback(): void {
    if (this.operatingMode !== 'file_preview') return;
    const snap = this.getPlaybackSnapshot();
    const clampedPause = Math.min(snap.dryDurationSec, Math.max(0, snap.currentTimeSec));
    this.teardownGraphNodes();
    this.operatingMode = 'idle';
    this.playbackPausedAtSec = clampedPause >= snap.dryDurationSec - 0.04 ? 0 : clampedPause;
    this.playbackStartOffsetSec = this.playbackPausedAtSec;
    this.isPlaybackPaused = this.playbackPausedAtSec > 0;
    this.callbacks.onModeChange('idle');
    this.callbacks.onMeter({
      ...DEFAULT_METER,
      delayTimeMs: getModeDelayTimeMs(this.params.mode, this.params.timeNorm),
    });
    this.emitPlaybackSnapshot();
  }

  /**
   * Seeks to any target second on the timeline. If currently playing, immediately
   * restarts clean playback through the live DSP engine from the new timestamp.
   */
  public async seekDryPlayback(targetSec: number): Promise<void> {
    const buffer = this.playbackBuffer;
    if (!buffer) return;
    const dryDur = buffer.duration;
    // Clamp inside dry voice range (leaving at least 50ms when clicking near tail end)
    // so scrubbing always plays real source audio + live echo rather than dead air.
    const safeSeek = Math.max(0, Math.min(Math.max(0, dryDur - 0.05), targetSec));

    if (this.operatingMode === 'file_preview') {
      await this.startDryPlayback(buffer, safeSeek);
    } else {
      this.playbackStartOffsetSec = safeSeek;
      this.playbackPausedAtSec = safeSeek;
      this.isPlaybackPaused = safeSeek > 0;
      this.emitPlaybackSnapshot();
    }
  }

  /**
   * Renders the untouched clean AudioBuffer offline using the identical DSP algorithm
   * and latest knob settings, appending the complete echo tail, and returns a
   * high-quality 16-bit stereo PCM WAV recording record.
   */
  public exportProcessedFile(buffer: AudioBuffer, originalName: string): SavedRecording {
    const rendered = processAudioBufferOffline(buffer, this.params);
    const blob = encodeWavBlob(rendered.left, rendered.right, rendered.sampleRate);
    const baseName = originalName
      .replace(/\.(mp3|wav|m4a|ogg|flac)$/i, '')
      .replace(/-CLEAN-/i, '-DELAYED-')
      .replace(/[^a-zA-Z0-9_-]+/g, '-');
    const suffix = /DELAYED/i.test(baseName) ? '' : '-TD3T-delayed';
    const filename = `${baseName || 'audio'}${suffix}.wav`;

    return {
      id: `exp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      filename,
      createdAt: Date.now(),
      durationSec: rendered.left.length / rendered.sampleRate,
      sampleRate: rendered.sampleRate,
      channels: 2,
      sizeBytes: blob.size,
      source: 'export',
      isCleanSource: false,
      delayTimeMs: getModeDelayTimeMs(this.params.mode, this.params.timeNorm),
      mode: this.params.mode,
      feedbackPct: Math.round(this.params.feedback * 100),
      effectLevelPct: Math.round(this.params.effectLevel * 100),
      blob,
    };
  }

  /**
   * Stops all active streams/monitoring/playback and resets playhead to start.
   */
  public stopAll(): void {
    this.setModeFlags(true, false);
    this.teardownGraphNodes();
    this.operatingMode = 'idle';
    this.playbackStartOffsetSec = 0;
    this.playbackPausedAtSec = 0;
    this.isPlaybackPaused = false;
    this.callbacks.onModeChange('idle');
    this.callbacks.onMeter({
      ...DEFAULT_METER,
      delayTimeMs: getModeDelayTimeMs(this.params.mode, this.params.timeNorm),
    });
    if (this.playbackBuffer) {
      this.emitPlaybackSnapshot();
    }
  }

  public dispose(): void {
    this.stopAll();
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      navigator.mediaDevices.removeEventListener?.('devicechange', this.deviceChangeHandler);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
