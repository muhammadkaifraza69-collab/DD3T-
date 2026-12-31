import React, { useRef, useState } from 'react';
import { Download, Pause, Play, RotateCcw } from 'lucide-react';
import {
  ActiveCleanAudio,
  formatDelayMs,
  formatTimecode,
  getModeDelayTimeMs,
  PedalParams,
  PlaybackSnapshot,
} from '../audio/types';

interface AudioTimelineProps {
  activeAudio: ActiveCleanAudio;
  playback: PlaybackSnapshot;
  params: PedalParams;
  isExporting: boolean;
  disabled?: boolean;
  onTogglePlay: () => void;
  onSeek: (targetSec: number) => void;
  onResetToStart: () => void;
  onExportWav: () => void;
}

/**
 * Interactive non-destructive playback timeline rendered directly beneath the
 * DD-3T pedal dock. Always drives playback through the LIVE delay DSP engine
 * from the untouched clean original recording/file, allowing click/drag scrubbing,
 * unlimited echo adjustments, and one-tap WAV export with complete echo tail.
 */
export const AudioTimeline: React.FC<AudioTimelineProps> = ({
  activeAudio,
  playback,
  params,
  isExporting,
  disabled = false,
  onTogglePlay,
  onSeek,
  onResetToStart,
  onExportWav,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragTimeSec, setDragTimeSec] = useState<number | null>(null);

  const totalSec = Math.max(0.01, playback.totalDurationSec || activeAudio.durationSec);
  const drySec = Math.max(0, playback.dryDurationSec || activeAudio.durationSec);
  const tailSec = Math.max(0, playback.tailSec);
  const delayMs = getModeDelayTimeMs(params.mode, params.timeNorm);

  const displayedCurrentSec = dragTimeSec !== null ? dragTimeSec : playback.currentTimeSec;
  const clampedCurrentSec = Math.max(0, Math.min(totalSec, displayedCurrentSec));
  const displayedRemainingSec = Math.max(0, totalSec - clampedCurrentSec);

  const progressPct = Math.max(0, Math.min(100, (clampedCurrentSec / totalSec) * 100));
  const dryBoundaryPct = Math.max(0, Math.min(100, (drySec / totalSec) * 100));
  const tailWidthPct = Math.max(0, 100 - dryBoundaryPct);

  const getTimeFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * totalSec;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const t = getTimeFromClientX(e.clientX);
    setDragTimeSec(t);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragTimeSec === null) return;
    const t = getTimeFromClientX(e.clientX);
    setDragTimeSec(t);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragTimeSec === null) return;
    const finalSec = getTimeFromClientX(e.clientX);
    setDragTimeSec(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onSeek(finalSec);
  };

  const handlePointerCancel = () => {
    setDragTimeSec(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSeek(Math.max(0, playback.currentTimeSec - 1));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSeek(Math.min(drySec, playback.currentTimeSec + 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onSeek(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onSeek(Math.max(0, drySec - 0.1));
    } else if (e.key === ' ') {
      e.preventDefault();
      onTogglePlay();
    }
  };

  const inTailZone = clampedCurrentSec > drySec && tailSec > 0;

  return (
    <div className="rounded-lg bg-[#0c0e13] border border-slate-800/90 px-2.5 py-2 flex flex-col gap-2">
      {/* Header row: clean source indicator + current echo readout */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#10c5f5] shrink-0" aria-hidden="true" />
          <span className="truncate font-mono text-[10px] text-slate-200 font-medium">
            {activeAudio.name}
          </span>
        </div>
        <span className="shrink-0 font-mono text-[9px] text-[#56d8fc] tabular-nums whitespace-nowrap">
          {params.enabled
            ? `${formatDelayMs(delayMs)} · FB ${Math.round(params.feedback * 100)}%`
            : 'BYPASS (DRY)'}
        </span>
      </div>

      {/* Interactive Timeline Scrubber Track */}
      <div className="flex flex-col gap-1">
        <div
          ref={trackRef}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label="Audio playback timeline"
          aria-valuemin={0}
          aria-valuemax={Number(totalSec.toFixed(1))}
          aria-valuenow={Number(clampedCurrentSec.toFixed(1))}
          aria-valuetext={`${formatTimecode(clampedCurrentSec)} of ${formatTimecode(totalSec)}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onKeyDown={handleKeyDown}
          className={`relative h-7 flex items-center touch-none select-none ${
            disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          {/* Base rail */}
          <div className="relative w-full h-[7px] rounded-full bg-[#1d232f] overflow-hidden border border-slate-700/70">
            {/* Subtle tinted echo tail zone at the end of the dry voice */}
            {tailWidthPct > 0.5 && (
              <div
                aria-hidden="true"
                className="absolute top-0 bottom-0 right-0 bg-[#10c5f5]/18"
                style={{ width: `${tailWidthPct}%` }}
              />
            )}

            {/* Played progress fill */}
            <div
              aria-hidden="true"
              className="absolute top-0 bottom-0 left-0 rounded-full"
              style={{
                width: `${progressPct}%`,
                background: inTailZone
                  ? 'linear-gradient(90deg, #10c5f5 0%, #38bdf8 70%, #818cf8 100%)'
                  : 'linear-gradient(90deg, #0ea5e9 0%, #22d3ee 100%)',
              }}
            />

            {/* Crisp boundary tick between clean dry recording & echo tail */}
            {tailWidthPct > 0.5 && (
              <div
                aria-hidden="true"
                className="absolute top-0 bottom-0 w-[1.5px] bg-slate-300/75"
                style={{ left: `${dryBoundaryPct}%` }}
                title={`Original dry voice ends at ${formatTimecode(drySec)}; echo tail extends ${tailSec.toFixed(1)}s`}
              />
            )}
          </div>

          {/* Draggable circular thumb handle */}
          <div
            aria-hidden="true"
            className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[15px] h-[15px] rounded-full border-2 border-[#0c0e13] shadow-[0_0_0_1px_rgba(34,211,238,0.65),0_2px_6px_rgba(0,0,0,0.75)] transition-transform ${
              dragTimeSec !== null ? 'scale-125 bg-white' : 'bg-[#22d3ee]'
            }`}
            style={{ left: `${progressPct}%` }}
          />
        </div>

        {/* Exact timecode readouts: Current / Total (+tail) / Remaining */}
        <div className="flex items-center justify-between gap-2 font-mono text-[9.5px] tabular-nums leading-none">
          <div className="flex items-center gap-1 text-[#7adfff]">
            <span className="text-slate-500 text-[8.5px] uppercase tracking-wider">CUR</span>
            <span>{formatTimecode(clampedCurrentSec)}</span>
          </div>

          <div className="flex items-center gap-1 text-slate-300">
            <span className="text-slate-500 text-[8.5px] uppercase tracking-wider">TOT</span>
            <span>{formatTimecode(totalSec)}</span>
            {tailSec > 0.05 && (
              <span className="text-[8.5px] text-sky-400/90">
                (+{tailSec.toFixed(1)}s)
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 text-slate-300">
            <span className="text-slate-500 text-[8.5px] uppercase tracking-wider">REM</span>
            <span>-{formatTimecode(displayedRemainingSec)}</span>
          </div>
        </div>
      </div>

      {/* Transport Row: PLAY/PAUSE, Restart, Export WAV with latest echo settings */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={disabled}
          className={`flex-1 min-h-[38px] rounded-lg px-3 flex items-center justify-center gap-1.5 text-[11px] font-sans font-bold border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${
            playback.isPlaying
              ? 'bg-[#0ea5e9] text-[#05101a] border-[#7dd3fc]'
              : 'bg-[#1a479b] text-white border-[#3b82f6]/60 hover:bg-[#2258bf]'
          }`}
        >
          {playback.isPlaying ? (
            <>
              <Pause className="w-3.5 h-3.5 fill-current" />
              <span>PAUSE</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{playback.isPaused ? 'RESUME PLAY' : 'PLAY WITH ECHO'}</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onResetToStart}
          disabled={disabled || (clampedCurrentSec <= 0.02 && !playback.isPlaying)}
          aria-label="Jump to start"
          title="Jump to start"
          className="min-h-[38px] min-w-[38px] rounded-lg bg-[#1a202c] hover:bg-[#252d3d] border border-slate-700 text-slate-200 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onExportWav}
          disabled={disabled || isExporting}
          title="Export high-quality WAV rendered from original clean recording with latest echo knobs & complete echo tail"
          className="min-h-[38px] px-3 rounded-lg bg-[#182632] hover:bg-[#22384a] border border-[#1f5678] text-[#7adfff] text-[10.5px] font-sans font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{isExporting ? 'EXPORTING...' : 'EXPORT WAV'}</span>
        </button>
      </div>
    </div>
  );
};
