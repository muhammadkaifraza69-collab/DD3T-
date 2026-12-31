import React, { useState } from 'react';
import {
  formatDelayMs,
  formatDuration,
  getModeDelayTimeMs,
  MeterSnapshot,
  OperatingMode,
  PedalParams,
  SavedRecording,
} from '../audio/types';
import { PopOutKnob } from './PopOutKnob';
import { PopOutModeKnob } from './PopOutModeKnob';

interface Pedal2DViewProps {
  params: PedalParams;
  operatingMode: OperatingMode;
  meter: MeterSnapshot;
  recordingElapsedSec: number;
  lastSavedRecording: SavedRecording | null;
  importedFileName: string | null;
  onChangeParams: (patch: Partial<PedalParams>) => void;
  onToggleBypass: () => void;
  onTapTempo: () => void;
}

const LeftArrow: React.FC = () => (
  <svg
    viewBox="0 0 24 20"
    className="w-[18px] h-[15px] sm:w-[20px] sm:h-[16px] shrink-0"
    aria-hidden="true"
  >
    <path d="M1.5 10L10 2v4.6h12.5v6.8H10V18L1.5 10z" fill="#166cb0" />
  </svg>
);

export const Pedal2DView: React.FC<Pedal2DViewProps> = ({
  params,
  operatingMode,
  recordingElapsedSec,
  onChangeParams,
  onToggleBypass,
  onTapTempo,
}) => {
  const [padPressed, setPadPressed] = useState(false);

  const delayMs = getModeDelayTimeMs(params.mode, params.timeNorm);

  const handleFootPadPress = () => {
    setPadPressed(true);
    onToggleBypass();
    window.setTimeout(() => setPadPressed(false), 130);
  };

  return (
    <div className="relative w-full max-w-[348px] sm:max-w-[372px] mx-auto flex flex-col items-center">
      {/* Stacked side chrome 1/4" jack hardware (LEFT: OUTPUT & DIRECT OUT) */}
      <div
        className="absolute -left-[9px] sm:-left-[10px] top-[38%] flex flex-col gap-[28px] pointer-events-none z-0"
        aria-hidden="true"
      >
        <div className="flex items-center">
          <div className="w-[4px] h-[22px] rounded-l-[1px] bg-gradient-to-b from-slate-200 via-slate-500 to-slate-800" />
          <div className="dd3t-jack-left w-[8px] h-[36px] rounded-l-[2px] border-l border-slate-300/60" />
        </div>
        <div className="flex items-center">
          <div className="w-[4px] h-[22px] rounded-l-[1px] bg-gradient-to-b from-slate-200 via-slate-500 to-slate-800" />
          <div className="dd3t-jack-left w-[8px] h-[36px] rounded-l-[2px] border-l border-slate-300/60" />
        </div>
      </div>

      {/* Stacked side chrome 1/4" jack hardware (RIGHT: INPUT & TEMPO) */}
      <div
        className="absolute -right-[9px] sm:-right-[10px] top-[38%] flex flex-col gap-[28px] pointer-events-none z-0"
        aria-hidden="true"
      >
        <div className="flex items-center">
          <div className="dd3t-jack-right w-[8px] h-[36px] rounded-r-[2px] border-r border-slate-300/60" />
          <div className="w-[4px] h-[22px] rounded-r-[1px] bg-gradient-to-b from-slate-200 via-slate-500 to-slate-800" />
        </div>
        <div className="flex items-center">
          <div className="dd3t-jack-right w-[8px] h-[36px] rounded-r-[2px] border-r border-slate-300/60" />
          <div className="w-[4px] h-[22px] rounded-r-[1px] bg-gradient-to-b from-slate-200 via-slate-500 to-slate-800" />
        </div>
      </div>

      {/* Exact Vertical Rectangular Ivory / Champagne Metallic 2D Pedal */}
      <section
        aria-label="DD-3T Digital Delay Pedal"
        className="relative z-10 w-full flex flex-col items-center"
      >
        {/* UPPER BLACK CONTROL PANEL */}
        <div className="dd3t-upper-shell w-[95%] rounded-t-[13px] pt-[5px] px-[6px] pb-[6px] border-t border-l border-r border-[#f5f1ea]/80">
          <div className="dd3t-black-panel w-full rounded-[7px] px-2 sm:px-2.5 pt-2 pb-2.5 flex flex-col">
            {/* Top-Center CHECK Text + Realistic Red Illuminated LED */}
            <div className="flex flex-col items-center mb-3.5">
              <span className="font-sans text-[11px] font-bold tracking-[0.04em] text-white leading-none">
                CHECK
              </span>
              <div
                className="mt-1 w-[14px] h-[14px] rounded-full transition-all duration-100"
                aria-label={`CHECK LED ${params.enabled ? 'On' : 'Off'}`}
                style={
                  params.enabled
                    ? {
                        background:
                          'radial-gradient(circle at 38% 34%, #ffb4ae 0%, #ff2e22 46%, #d91208 82%, #7a0905 100%)',
                        boxShadow:
                          '0 0 8px 2px rgba(255, 42, 31, 0.85), 0 0 18px 4px rgba(220, 38, 38, 0.45)',
                      }
                    : {
                        background:
                          'radial-gradient(circle at 38% 34%, #4f1414 0%, #260808 78%, #120303 100%)',
                        boxShadow: 'inset 0 1px 2px rgba(0,0,0,0.9)',
                      }
                }
              />
            </div>

            {/* EXACT FOUR ULTRA-REALISTIC POP-OUT CYAN-BLUE KNOBS */}
            <div className="grid grid-cols-4 gap-0.5 items-start">
              <PopOutKnob
                label="E.LEVEL"
                value={params.effectLevel}
                defaultValue={0.5}
                displayValue={`${Math.round(params.effectLevel * 100)}%`}
                onChange={(v) => onChangeParams({ effectLevel: v })}
                ariaValueText={`${Math.round(params.effectLevel * 100)} percent effect level`}
              />
              <PopOutKnob
                label="FEEDBACK"
                value={params.feedback}
                defaultValue={0.5}
                displayValue={`${Math.round(params.feedback * 100)}%`}
                onChange={(v) => onChangeParams({ feedback: v })}
                ariaValueText={`${Math.round(params.feedback * 100)} percent feedback`}
              />
              <PopOutKnob
                label="TIME"
                value={params.timeNorm}
                defaultValue={0.5}
                displayValue={formatDelayMs(delayMs)}
                onChange={(v) => onChangeParams({ timeNorm: v })}
                ariaValueText={formatDelayMs(delayMs)}
              />
              <PopOutModeKnob
                mode={params.mode}
                onChange={(nextMode) => onChangeParams({ mode: nextMode })}
              />
            </div>

            {/* Bottom-left Printed Text: SET TEMPO: HOLD */}
            <div className="mt-2 px-1 flex items-center justify-between">
              <button
                type="button"
                onClick={onTapTempo}
                className="font-sans text-[9px] font-bold tracking-[0.04em] text-white hover:text-[#3be1ff] transition-colors cursor-pointer uppercase text-left"
                title="Tap repeatedly to set tempo"
              >
                SET TEMPO: HOLD
              </button>
              <span className="font-mono text-[8.5px] text-slate-400 tabular-nums">
                {operatingMode === 'recording'
                  ? `REC ${formatDuration(recordingElapsedSec)}`
                  : formatDelayMs(delayMs)}
              </span>
            </div>
          </div>
        </div>

        {/* Horizontal Step Seam Ridge */}
        <div className="dd3t-mid-seam w-[97%] h-[6px] rounded-t-[4px]" aria-hidden="true" />

        {/* LOWER CHAMPAGNE / IVORY METALLIC BODY */}
        <div className="dd3t-body-champagne w-full rounded-t-[7px] rounded-b-[14px] px-[10px] sm:px-[12px] pt-3 pb-3 flex flex-col border border-[#ebe6dc]/75">
          {/* Printed Blue Arrows & Labels */}
          <div className="flex items-start justify-between gap-2 px-0.5 select-none">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5">
                <LeftArrow />
                <span className="font-sans text-[15px] sm:text-[16px] font-bold tracking-[0.01em] dd3t-blue-ink leading-none">
                  OUTPUT
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <LeftArrow />
                <span className="font-sans text-[14.5px] sm:text-[15.5px] font-bold tracking-[0.01em] dd3t-blue-ink leading-none whitespace-nowrap">
                  DIRECT OUT
                </span>
              </div>
            </div>

            <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-1.5">
                <span className="font-sans text-[15px] sm:text-[16px] font-bold tracking-[0.01em] dd3t-blue-ink leading-none">
                  INPUT
                </span>
                <LeftArrow />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-sans text-[15px] sm:text-[16px] font-bold tracking-[0.01em] dd3t-blue-ink leading-none">
                  TEMPO
                </span>
                <LeftArrow />
              </div>
            </div>
          </div>

          {/* Center Lower Branding: Digital Delay + DD-3T */}
          <div className="mt-3.5 mb-2.5 px-2 flex flex-col items-center select-none">
            <h1
              className="font-display text-[32px] sm:text-[35px] font-semibold tracking-[0.01em] leading-none whitespace-nowrap"
              style={{
                color: '#1b73b8',
                WebkitTextStroke: '0.5px #0d4a7d',
                textShadow: '0 1px 0 rgba(255,255,255,0.4)',
              }}
            >
              Digital Delay
            </h1>
            <div className="w-full flex justify-end pr-4 sm:pr-5 mt-1">
              <span
                className="font-display text-[20px] sm:text-[22px] font-semibold tracking-[0.06em] leading-none"
                style={{
                  color: '#1b73b8',
                  WebkitTextStroke: '0.4px #0d4a7d',
                }}
              >
                DD-3T
              </span>
            </div>
          </div>

          {/* Large Black Rectangular Foot Pad */}
          <button
            type="button"
            onClick={handleFootPadPress}
            data-pressed={padPressed}
            aria-pressed={params.enabled}
            aria-label={
              params.mode === 'loop'
                ? params.enabled
                  ? 'Release short loop'
                  : 'Hold short loop'
                : params.enabled
                  ? 'Bypass delay effect'
                  : 'Turn delay effect on'
            }
            className="dd3t-foot-pad relative w-full h-[144px] sm:h-[164px] rounded-[9px] flex flex-col items-center justify-end pb-3 cursor-pointer transition-transform duration-100"
            style={{
              transform: padPressed ? 'translateY(2px) scale(0.992)' : 'translateY(0) scale(1)',
            }}
          >
            <span className="font-mono text-[9px] tracking-[0.14em] text-neutral-500/80 uppercase select-none">
              {params.mode === 'loop'
                ? params.enabled
                  ? 'LOOP ACTIVE · TAP TO CLEAR'
                  : 'TAP TO HOLD LOOP'
                : params.enabled
                  ? 'EFFECT ON · TAP TO BYPASS'
                  : 'BYPASSED · TAP TO ENGAGE'}
            </span>
          </button>
        </div>

        {/* Bottom-Centered Small Protruding Black Footswitch Component */}
        <button
          type="button"
          onClick={handleFootPadPress}
          aria-label="Toggle delay pedal"
          className="dd3t-bottom-switch w-[54px] h-[17px] -mt-[1px] rounded-b-[7px] border-x border-b border-black cursor-pointer active:translate-y-[1px] transition-transform"
        />
      </section>
    </div>
  );
};
