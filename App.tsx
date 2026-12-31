import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  Mic,
  Play,
  Square,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import { DelayAudioEngine } from './audio/audioEngine';
import { computeEchoTailSec } from './audio/dspKernel';
import {
  deleteRecordingLocal,
  loadRecordingsLocal,
  saveRecordingLocal,
  triggerBlobDownload,
} from './audio/storage';
import {
  ActiveCleanAudio,
  formatDelayMs,
  formatDuration,
  getModeDelayTimeMs,
  getNormalizedTimeForMs,
  ImportedFileState,
  MeterSnapshot,
  OperatingMode,
  PedalParams,
  PlaybackSnapshot,
  SavedRecording,
  SUBDIVISIONS,
} from './audio/types';
import { AudioTimeline } from './components/AudioTimeline';
import { Pedal2DView } from './components/Pedal2DView';
import { SidePanelTab, StudioSidePanel } from './components/StudioSidePanel';
import { usePWAInstall } from './hooks/usePWAInstall';

const INITIAL_PARAMS: PedalParams = {
  enabled: true,
  mode: 'long',
  effectLevel: 0.5,
  feedback: 0.5,
  timeNorm: 0.5,
  subdivision: '1/4',
};

const INITIAL_METER: MeterSnapshot = {
  inputPeak: 0,
  outputPeak: 0,
  wetPeak: 0,
  loopCaptured: false,
  delayTimeMs: 500,
  waveform: new Array(32).fill(0),
};

const EMPTY_PLAYBACK: PlaybackSnapshot = {
  isPlaying: false,
  isPaused: false,
  currentTimeSec: 0,
  dryDurationSec: 0,
  tailSec: 0,
  totalDurationSec: 0,
  remainingSec: 0,
};

export default function App() {
  const [params, setParams] = useState<PedalParams>(INITIAL_PARAMS);
  const [operatingMode, setOperatingMode] = useState<OperatingMode>('idle');
  const [meter, setMeter] = useState<MeterSnapshot>(INITIAL_METER);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
  const [recordings, setRecordings] = useState<SavedRecording[]>([]);
  const [lastSavedRecording, setLastSavedRecording] = useState<SavedRecording | null>(null);
  const [activeCleanAudio, setActiveCleanAudio] = useState<ActiveCleanAudio | null>(null);
  const [playback, setPlayback] = useState<PlaybackSnapshot>(EMPTY_PLAYBACK);
  const [importedFile, setImportedFile] = useState<ImportedFileState | null>(null);
  const [isExportingFile, setIsExportingFile] = useState(false);
  const [playingRecordingId, setPlayingRecordingId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sideTab, setSideTab] = useState<SidePanelTab>('recordings');
  const [banner, setBanner] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  const tapHistoryRef = useRef<number[]>([]);
  const engineRef = useRef<DelayAudioEngine | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackUrlRef = useRef<string | null>(null);

  const { isInstallable, isInstalled, isIOS, isOnline, install } = usePWAInstall();

  const showBanner = useCallback((kind: 'error' | 'info', text: string) => {
    setBanner({ kind, text });
  }, []);

  useEffect(() => {
    const engine = new DelayAudioEngine(INITIAL_PARAMS, {
      onModeChange: (nextMode) => {
        setOperatingMode(nextMode);
        if (nextMode !== 'recording') {
          setRecordingElapsedSec(0);
        }
      },
      onMeter: (snapshot) => setMeter(snapshot),
      onError: (message) => showBanner('error', message),
      onNotice: (message) => showBanner('info', message),
      onRecordingTimer: (elapsed) => setRecordingElapsedSec(elapsed),
      onPlaybackUpdate: (snapshot) => setPlayback(snapshot),
      onPlaybackEnded: () => showBanner('info', 'Playback finished. Adjust knobs & press PLAY again anytime.'),
    });
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [showBanner]);

  useEffect(() => {
    let active = true;
    loadRecordingsLocal().then(async (items) => {
      if (!active) return;
      setRecordings(items);
      if (items.length > 0) setLastSavedRecording(items[0]);

      // Restore the most recent clean master recording onto the interactive timeline if available
      const latestClean = items.find((item) => item.isCleanSource && item.blob);
      if (latestClean && latestClean.blob && engineRef.current) {
        try {
          const decoded = await engineRef.current.decodeBlobToBuffer(latestClean.blob);
          if (!active) return;
          const cleanAudio: ActiveCleanAudio = {
            id: latestClean.id,
            name: latestClean.filename,
            sourceType: 'recording',
            durationSec: decoded.duration,
            sampleRate: decoded.sampleRate,
            channels: decoded.numberOfChannels,
            buffer: decoded,
            savedRecordingId: latestClean.id,
          };
          setActiveCleanAudio(cleanAudio);
          engineRef.current.setActiveCleanBuffer(decoded);
        } catch {
          // Graceful skip if browser defers audio decode until first gesture
        }
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.updateParams(params);
  }, [params]);

  const stopSavedPlayback = useCallback(() => {
    if (playbackAudioRef.current) {
      playbackAudioRef.current.pause();
      playbackAudioRef.current.src = '';
      playbackAudioRef.current = null;
    }
    if (playbackUrlRef.current) {
      URL.revokeObjectURL(playbackUrlRef.current);
      playbackUrlRef.current = null;
    }
    setPlayingRecordingId(null);
  }, []);

  useEffect(() => () => stopSavedPlayback(), [stopSavedPlayback]);

  useEffect(() => {
    if (!banner || banner.kind === 'error') return;
    const t = window.setTimeout(() => setBanner(null), 4800);
    return () => window.clearTimeout(t);
  }, [banner]);

  const handleChangeParams = useCallback((patch: Partial<PedalParams>) => {
    setParams((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleBypass = useCallback(() => {
    setParams((prev) => ({ ...prev, enabled: !prev.enabled }));
  }, []);

  const handleToggleLive = useCallback(async () => {
    setBanner(null);
    stopSavedPlayback();
    const engine = engineRef.current;
    if (!engine) return;
    if (operatingMode === 'live') {
      engine.stopAll();
      showBanner('info', 'LIVE monitoring stopped.');
    } else if (operatingMode === 'recording') {
      showBanner('info', 'Stop recording first before starting LIVE monitoring.');
    } else {
      await engine.startLive();
    }
  }, [operatingMode, showBanner, stopSavedPlayback]);

  const handleStartRecording = useCallback(async () => {
    setBanner(null);
    stopSavedPlayback();
    await engineRef.current?.startRecording();
  }, [stopSavedPlayback]);

  const handleStop = useCallback(async () => {
    stopSavedPlayback();
    const engine = engineRef.current;
    if (!engine) return;
    if (operatingMode === 'recording') {
      const finalized = await engine.stopRecordingAndFinalize();
      if (finalized) {
        const { savedRecording, dryBuffer } = finalized;
        await saveRecordingLocal(savedRecording);
        setRecordings((prev) => [savedRecording, ...prev]);
        setLastSavedRecording(savedRecording);
        setActiveCleanAudio({
          id: savedRecording.id,
          name: savedRecording.filename,
          sourceType: 'recording',
          durationSec: dryBuffer.duration,
          sampleRate: dryBuffer.sampleRate,
          channels: dryBuffer.numberOfChannels,
          buffer: dryBuffer,
          savedRecordingId: savedRecording.id,
        });
        setSideTab('recordings');
        showBanner(
          'info',
          'Clean recording saved. Turn the 4 knobs anytime & press PLAY or EXPORT WAV.'
        );
      }
    } else {
      engine.stopAll();
      showBanner('info', 'Stopped. Output is silent.');
    }
  }, [operatingMode, showBanner, stopSavedPlayback]);

  const handleTapTempo = useCallback(() => {
    const now = performance.now();
    const recent = tapHistoryRef.current.filter((t) => now - t < 2200);
    recent.push(now);
    tapHistoryRef.current = recent.slice(-5);
    if (recent.length >= 2) {
      let sum = 0;
      for (let i = 1; i < recent.length; i++) sum += recent[i] - recent[i - 1];
      const avgMs = sum / (recent.length - 1);
      const subCfg = SUBDIVISIONS.find((s) => s.id === params.subdivision) ?? SUBDIVISIONS[0];
      const mapped = getNormalizedTimeForMs(avgMs * subCfg.multiplier, params.mode);
      setParams((prev) => ({ ...prev, mode: mapped.mode, timeNorm: mapped.timeNorm }));
      showBanner('info', `Tap tempo: ${formatDelayMs(mapped.clampedMs)}`);
    }
  }, [params.mode, params.subdivision, showBanner]);

  const handleTriggerImport = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelected = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !engineRef.current) return;
      setBanner(null);
      stopSavedPlayback();
      try {
        const decoded = await engineRef.current.decodeAudioFile(file);
        const imported: ImportedFileState = {
          name: file.name,
          sizeBytes: file.size,
          mimeType: file.type || 'audio/wav',
          durationSec: decoded.duration,
          sampleRate: decoded.sampleRate,
          channels: decoded.numberOfChannels,
          buffer: decoded,
        };
        setImportedFile(imported);
        setActiveCleanAudio({
          id: `file-${Date.now()}`,
          name: file.name,
          sourceType: 'file',
          durationSec: decoded.duration,
          sampleRate: decoded.sampleRate,
          channels: decoded.numberOfChannels,
          buffer: decoded,
        });
        engineRef.current.setActiveCleanBuffer(decoded);
        setSideTab('files');
        setDrawerOpen(true);
        showBanner('info', `Loaded ${file.name}. Adjust echo knobs & press PLAY.`);
      } catch (err) {
        showBanner('error', err instanceof Error ? err.message : 'Could not decode file.');
      }
    },
    [showBanner, stopSavedPlayback]
  );

  // Non-destructive PLAY / PAUSE toggle for the active clean recording or imported file
  const handleToggleCleanPlayback = useCallback(async () => {
    if (!activeCleanAudio || !engineRef.current) return;
    if (operatingMode === 'recording') {
      showBanner('info', 'Stop recording first before playing back audio.');
      return;
    }
    setBanner(null);
    stopSavedPlayback();

    if (operatingMode === 'file_preview') {
      engineRef.current.pauseDryPlayback();
    } else {
      await engineRef.current.startDryPlayback(activeCleanAudio.buffer);
    }
  }, [activeCleanAudio, operatingMode, showBanner, stopSavedPlayback]);

  const handleSeekCleanAudio = useCallback(
    async (targetSec: number) => {
      if (!activeCleanAudio || !engineRef.current) return;
      if (operatingMode === 'recording') return;
      stopSavedPlayback();
      await engineRef.current.seekDryPlayback(targetSec);
    },
    [activeCleanAudio, operatingMode, stopSavedPlayback]
  );

  const handleResetCleanAudio = useCallback(async () => {
    if (!activeCleanAudio || !engineRef.current) return;
    if (operatingMode === 'recording') return;
    await engineRef.current.seekDryPlayback(0);
  }, [activeCleanAudio, operatingMode]);

  // Always export from the untouched original clean audio buffer with the latest echo settings
  const handleExportActiveCleanAudio = useCallback(async () => {
    if (!activeCleanAudio || !engineRef.current) return;
    setBanner(null);
    setIsExportingFile(true);
    try {
      await new Promise((r) => window.setTimeout(r, 20));
      const exported = engineRef.current.exportProcessedFile(
        activeCleanAudio.buffer,
        activeCleanAudio.name
      );
      await saveRecordingLocal(exported);
      setRecordings((prev) => [exported, ...prev]);
      setLastSavedRecording(exported);
      if (exported.blob) triggerBlobDownload(exported.blob, exported.filename);
      showBanner(
        'info',
        `Exported ${exported.filename} (${formatDuration(exported.durationSec)} incl. echo tail).`
      );
    } catch {
      showBanner('error', 'Failed to render processed WAV.');
    } finally {
      setIsExportingFile(false);
    }
  }, [activeCleanAudio, showBanner]);

  const handlePreviewFile = useCallback(async () => {
    if (!importedFile || !engineRef.current) return;
    setBanner(null);
    stopSavedPlayback();
    setActiveCleanAudio({
      id: `file-${importedFile.name}`,
      name: importedFile.name,
      sourceType: 'file',
      durationSec: importedFile.durationSec,
      sampleRate: importedFile.sampleRate,
      channels: importedFile.channels,
      buffer: importedFile.buffer,
    });
    await engineRef.current.startDryPlayback(importedFile.buffer, 0);
  }, [importedFile, stopSavedPlayback]);

  const handleExportProcessedFile = useCallback(async () => {
    if (!importedFile || !engineRef.current) return;
    setBanner(null);
    setIsExportingFile(true);
    try {
      await new Promise((r) => window.setTimeout(r, 20));
      const exported = engineRef.current.exportProcessedFile(
        importedFile.buffer,
        importedFile.name
      );
      await saveRecordingLocal(exported);
      setRecordings((prev) => [exported, ...prev]);
      setLastSavedRecording(exported);
      if (exported.blob) triggerBlobDownload(exported.blob, exported.filename);
      setSideTab('recordings');
      showBanner('info', `Exported ${exported.filename}.`);
    } catch {
      showBanner('error', 'Failed to render processed WAV.');
    } finally {
      setIsExportingFile(false);
    }
  }, [importedFile, showBanner]);

  const handleLoadCleanRecording = useCallback(
    async (rec: SavedRecording, autoPlay: boolean) => {
      if (!rec.blob || !engineRef.current) return;
      if (operatingMode === 'recording') {
        showBanner('info', 'Stop recording first before loading recordings.');
        return;
      }
      setBanner(null);
      stopSavedPlayback();
      try {
        let buffer: AudioBuffer;
        if (activeCleanAudio?.savedRecordingId === rec.id) {
          buffer = activeCleanAudio.buffer;
        } else {
          buffer = await engineRef.current.decodeBlobToBuffer(rec.blob);
          setActiveCleanAudio({
            id: rec.id,
            name: rec.filename,
            sourceType: 'recording',
            durationSec: buffer.duration,
            sampleRate: buffer.sampleRate,
            channels: buffer.numberOfChannels,
            buffer,
            savedRecordingId: rec.id,
          });
          engineRef.current.setActiveCleanBuffer(buffer);
        }
        if (autoPlay) {
          await engineRef.current.startDryPlayback(buffer, 0);
        } else {
          setDrawerOpen(false);
          showBanner('info', `Loaded clean master ${rec.filename}. Adjust knobs & press PLAY.`);
        }
      } catch {
        showBanner('error', 'Could not decode saved clean recording.');
      }
    },
    [activeCleanAudio, operatingMode, showBanner, stopSavedPlayback]
  );

  const handlePlayRecording = useCallback(
    (rec: SavedRecording) => {
      if (!rec.blob) return;
      if (operatingMode === 'recording') {
        showBanner('info', 'Stop recording first before playing back files.');
        return;
      }
      // Clean master recordings ALWAYS play through the live delay DSP so knobs adjust them immediately
      if (rec.isCleanSource) {
        void handleLoadCleanRecording(rec, true);
        return;
      }
      if (operatingMode === 'live' || operatingMode === 'file_preview') {
        engineRef.current?.stopAll();
      }
      stopSavedPlayback();
      const url = URL.createObjectURL(rec.blob);
      const audio = new Audio(url);
      playbackUrlRef.current = url;
      playbackAudioRef.current = audio;
      setPlayingRecordingId(rec.id);
      audio.onended = () => stopSavedPlayback();
      audio.play().catch(() => {
        stopSavedPlayback();
        showBanner('error', 'Could not play saved WAV.');
      });
    },
    [handleLoadCleanRecording, operatingMode, showBanner, stopSavedPlayback]
  );

  const handleDownloadRecording = useCallback((rec: SavedRecording) => {
    if (rec.blob) triggerBlobDownload(rec.blob, rec.filename);
  }, []);

  const handleDeleteRecording = useCallback(
    async (id: string) => {
      if (playingRecordingId === id) stopSavedPlayback();
      if (activeCleanAudio?.savedRecordingId === id) {
        engineRef.current?.setActiveCleanBuffer(null);
        setActiveCleanAudio(null);
      }
      await deleteRecordingLocal(id);
      setRecordings((prev) => {
        const next = prev.filter((item) => item.id !== id);
        if (lastSavedRecording?.id === id) setLastSavedRecording(next[0] ?? null);
        return next;
      });
    },
    [activeCleanAudio, lastSavedRecording, playingRecordingId, stopSavedPlayback]
  );

  const openDrawer = (tab: SidePanelTab) => {
    setSideTab(tab);
    setDrawerOpen(true);
  };

  const delayMs = getModeDelayTimeMs(params.mode, params.timeNorm);
  const tailSec = computeEchoTailSec(params);
  const isLive = operatingMode === 'live';
  const isRecording = operatingMode === 'recording';
  const isPlayingClean = operatingMode === 'file_preview';
  const inputLevelPct = Math.min(100, Math.round(meter.inputPeak * 150));

  const effectivePlayback: PlaybackSnapshot = activeCleanAudio
    ? {
        ...playback,
        dryDurationSec: playback.dryDurationSec || activeCleanAudio.durationSec,
        tailSec,
        totalDurationSec: (playback.dryDurationSec || activeCleanAudio.durationSec) + tailSec,
        remainingSec: Math.max(
          0,
          (playback.dryDurationSec || activeCleanAudio.durationSec) +
            tailSec -
            playback.currentTimeSec
        ),
      }
    : EMPTY_PLAYBACK;

  const statusText = isRecording
    ? `REC ${formatDuration(recordingElapsedSec)} · CLEAN DRY · MUTED`
    : isLive
      ? `LIVE ON · ${formatDelayMs(delayMs)} · IN ${inputLevelPct}%`
      : isPlayingClean
        ? `PLAYING · ${params.enabled ? `${formatDelayMs(delayMs)} ECHO` : 'BYPASS (DRY)'}`
        : activeCleanAudio
          ? `READY · ${formatDuration(activeCleanAudio.durationSec)} CLEAN + ${tailSec.toFixed(1)}s TAIL`
          : lastSavedRecording
            ? `SAVED: ${lastSavedRecording.filename} (${formatDuration(lastSavedRecording.durationSec)})`
            : `${formatDelayMs(delayMs)} · ${params.enabled ? 'EFFECT ON' : 'BYPASS'}`;

  return (
    <div className="pedalboard-stage min-h-[100dvh] w-full flex flex-col items-center justify-center px-3 py-3 sm:py-5 gap-2.5 select-none">
      {/* Hidden native MP3/WAV file picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".mp3,.wav,audio/mpeg,audio/wav,audio/x-wav,audio/*"
        className="hidden"
        onChange={handleFileSelected}
      />

      {/* Quiet contextual inline banner */}
      {(banner || !isOnline) && (
        <div
          role={banner?.kind === 'error' ? 'alert' : 'status'}
          className={`w-full max-w-[372px] rounded-lg px-3 py-1.5 text-[11.5px] flex items-center justify-between gap-2 border ${
            banner?.kind === 'error'
              ? 'bg-[#2a0f12] border-red-700/80 text-red-100'
              : !isOnline && !banner
                ? 'bg-[#2a1f0a] border-amber-700/80 text-amber-100'
                : 'bg-[#141b24] border-sky-700/60 text-slate-100'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {!isOnline && !banner && <WifiOff className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">
              {banner ? banner.text : 'Offline — Local DSP & WAV recording ready.'}
            </span>
          </div>
          {banner && (
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss message"
              className="p-0.5 text-slate-300 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Exact 2D DD-3T Digital Delay Pedal with Ultra-Realistic Pop-Out Knobs (UNCHANGED) */}
      <Pedal2DView
        params={params}
        operatingMode={operatingMode}
        meter={meter}
        recordingElapsedSec={recordingElapsedSec}
        lastSavedRecording={lastSavedRecording}
        importedFileName={importedFile?.name ?? null}
        onChangeParams={handleChangeParams}
        onToggleBypass={handleToggleBypass}
        onTapTempo={handleTapTempo}
      />

      {/* Compact Integrated Mobile App Controls Dock directly beneath the pedal */}
      <div className="w-full max-w-[372px] rounded-[12px] bg-[#14171d] border border-slate-800/90 p-2 flex flex-col gap-1.5 shadow-[0_12px_28px_rgba(0,0,0,0.65)]">
        <div className="grid grid-cols-5 gap-1">
          <button
            type="button"
            onClick={handleToggleLive}
            aria-pressed={isLive}
            className={`min-h-[44px] rounded-lg px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-sans font-bold border transition-colors cursor-pointer whitespace-nowrap ${
              isLive
                ? 'bg-emerald-700 text-white border-emerald-400'
                : 'bg-[#1f242e] text-slate-200 border-slate-700 hover:bg-[#2a313e]'
            }`}
          >
            <Mic className="w-3.5 h-3.5" />
            <span>{isLive ? 'LIVE ON' : 'LIVE'}</span>
          </button>

          <button
            type="button"
            onClick={handleStartRecording}
            disabled={isRecording}
            aria-pressed={isRecording}
            title="Capture original clean voice silently — speaker/headphone output stays muted"
            className={`min-h-[44px] rounded-lg px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-sans font-bold border transition-colors whitespace-nowrap ${
              isRecording
                ? 'bg-red-700 text-white border-red-400 cursor-default'
                : 'bg-[#1f242e] text-red-200 border-slate-700 hover:bg-[#2a313e] cursor-pointer'
            }`}
          >
            <VolumeX className="w-3.5 h-3.5" />
            <span className="tabular-nums">
              {isRecording ? formatDuration(recordingElapsedSec) : 'RECORD'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleStop}
            disabled={operatingMode === 'idle'}
            className={`min-h-[44px] rounded-lg px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-sans font-bold border transition-colors whitespace-nowrap ${
              operatingMode !== 'idle'
                ? 'bg-[#2a303a] text-white border-slate-500 hover:bg-[#38404d] cursor-pointer'
                : 'bg-[#181b22] text-slate-500 border-slate-800 cursor-not-allowed'
            }`}
          >
            <Square className="w-3 h-3 fill-current" />
            <span>STOP</span>
          </button>

          <button
            type="button"
            onClick={handleTriggerImport}
            className="min-h-[44px] rounded-lg px-1 flex flex-col items-center justify-center gap-0.5 text-[9.5px] font-sans font-bold border transition-colors cursor-pointer whitespace-nowrap bg-[#cfd5dd] text-[#0f172a] border-slate-400 hover:bg-white"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>IMPORT</span>
          </button>

          <button
            type="button"
            onClick={handleTapTempo}
            className="min-h-[44px] rounded-lg px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-sans font-bold border transition-colors cursor-pointer whitespace-nowrap bg-[#182632] text-[#7adfff] border-[#1f5678] hover:bg-[#203344]"
          >
            <span className="font-mono text-[8.5px] tabular-nums leading-none">
              {Math.round(delayMs)}ms
            </span>
            <span>TAP</span>
          </button>
        </div>

        {/* Interactive Non-Destructive Audio Timeline (shown whenever a clean recording or file is loaded) */}
        {activeCleanAudio && (
          <AudioTimeline
            activeAudio={activeCleanAudio}
            playback={effectivePlayback}
            params={params}
            isExporting={isExportingFile}
            disabled={isRecording}
            onTogglePlay={handleToggleCleanPlayback}
            onSeek={handleSeekCleanAudio}
            onResetToStart={handleResetCleanAudio}
            onExportWav={handleExportActiveCleanAudio}
          />
        )}

        {/* Status, Level Meter & Drawer Links */}
        <div className="px-2 py-1 rounded-md bg-[#0c0e13] border border-slate-800/90 flex items-center justify-between gap-2 min-h-[28px]">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div className="h-[4px] w-[24px] shrink-0 rounded-full bg-slate-800 overflow-hidden" aria-hidden="true">
              <div
                className="h-full transition-[width] duration-75"
                style={{
                  width: `${operatingMode === 'idle' ? 0 : inputLevelPct}%`,
                  background: isRecording ? '#ef4444' : isLive ? '#10b981' : '#10c5f5',
                }}
              />
            </div>
            <span
              className={`truncate font-mono text-[9.5px] tabular-nums ${
                isRecording ? 'text-red-300 font-semibold' : isLive ? 'text-emerald-300' : isPlayingClean ? 'text-[#7adfff]' : 'text-slate-300'
              }`}
            >
              {statusText}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 text-[10px] font-medium">
            {!isRecording && !activeCleanAudio && lastSavedRecording && (
              <button
                type="button"
                onClick={() => handlePlayRecording(lastSavedRecording)}
                aria-label="Play latest saved WAV"
                className="p-1 rounded bg-slate-800 hover:bg-[#10c5f5] hover:text-black text-slate-200 cursor-pointer"
              >
                <Play className="w-2.5 h-2.5 fill-current" />
              </button>
            )}
            <button
              type="button"
              onClick={() => openDrawer('recordings')}
              className="text-slate-400 hover:text-white cursor-pointer whitespace-nowrap"
            >
              WAVs ({recordings.length})
            </button>
            <button
              type="button"
              onClick={() => openDrawer('android')}
              className="text-[#4dd4f8] hover:text-[#9de8fc] cursor-pointer whitespace-nowrap"
            >
              Android
            </button>
          </div>
        </div>
      </div>

      {/* On-demand modal sheet for Saved WAV Recordings, MP3/WAV File Processor & Android Source Kit */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="relative w-full max-w-[540px] max-h-[85dvh] flex flex-col">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close panel"
              className="absolute -top-10 right-2 sm:right-0 h-8 px-3 rounded-lg bg-[#1c212b] border border-slate-700 text-slate-200 hover:text-white text-[12px] flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Close</span>
            </button>

            <StudioSidePanel
              activeTab={sideTab}
              onChangeTab={setSideTab}
              params={params}
              operatingMode={operatingMode}
              recordings={recordings}
              playingRecordingId={
                isPlayingClean && activeCleanAudio?.savedRecordingId
                  ? activeCleanAudio.savedRecordingId
                  : playingRecordingId
              }
              activeCleanRecordingId={activeCleanAudio?.savedRecordingId ?? null}
              importedFile={importedFile}
              isExportingFile={isExportingFile}
              onTriggerImport={handleTriggerImport}
              onPreviewFile={handlePreviewFile}
              onStopPreview={handleStop}
              onExportProcessedFile={handleExportProcessedFile}
              onPlayRecording={handlePlayRecording}
              onLoadCleanRecording={(rec) => void handleLoadCleanRecording(rec, false)}
              onStopRecordingPlayback={() => {
                stopSavedPlayback();
                if (operatingMode === 'file_preview') {
                  engineRef.current?.pauseDryPlayback();
                }
              }}
              onDownloadRecording={handleDownloadRecording}
              onDeleteRecording={handleDeleteRecording}
              isInstallable={isInstallable}
              isInstalled={isInstalled}
              isIOS={isIOS}
              onInstallPWA={install}
            />
          </div>
        </div>
      )}
    </div>
  );
}
