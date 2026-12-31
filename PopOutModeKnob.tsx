import React, { useCallback, useId, useRef } from 'react';
import { DELAY_MODES, DelayModeId } from '../audio/types';

interface PopOutModeKnobProps {
  mode: DelayModeId;
  onChange: (mode: DelayModeId) => void;
}

const MODE_ANGLES: Record<DelayModeId, number> = {
  short: -62,   // S.50ms (left)
  medium: -24,  // M.200ms (upper-left)
  long: 0,      // L.800ms (straight up)
  loop: 46,     // SHORT LOOP (upper-right)
};

/**
 * Matching ultra-realistic 2D pop-out cyan-blue MODE selector knob with
 * exact printed white scale markings (S.50ms, M.200ms, L.800ms, SHORT LOOP)
 * and MODE label positioned beneath right.
 */
export const PopOutModeKnob: React.FC<PopOutModeKnobProps> = ({ mode, onChange }) => {
  const uid = useId().replace(/:/g, '');
  const dragRef = useRef<{ startY: number; startIndex: number; moved: boolean } | null>(null);
  const currentIdx = DELAY_MODES.findIndex((m) => m.id === mode);
  const angle = MODE_ANGLES[mode];

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { startY: e.clientY, startIndex: currentIdx, moved: false };
    },
    [currentIdx]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      const dy = dragRef.current.startY - e.clientY;
      if (Math.abs(dy) > 10) dragRef.current.moved = true;
      const steps = Math.round(dy / 24);
      const nextIdx = Math.max(0, Math.min(DELAY_MODES.length - 1, dragRef.current.startIndex + steps));
      const nextMode = DELAY_MODES[nextIdx].id;
      if (nextMode !== mode) {
        onChange(nextMode);
      }
    },
    [mode, onChange]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      const didMove = dragRef.current.moved;
      dragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // noop
      }
      if (!didMove) {
        const next = DELAY_MODES[(currentIdx + 1) % DELAY_MODES.length].id;
        onChange(next);
      }
    },
    [currentIdx, onChange]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = DELAY_MODES[Math.min(DELAY_MODES.length - 1, currentIdx + 1)].id;
        onChange(next);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        const prev = DELAY_MODES[Math.max(0, currentIdx - 1)].id;
        onChange(prev);
      }
    },
    [currentIdx, onChange]
  );

  return (
    <div className="relative flex flex-col items-center select-none w-full">
      {/* Spacer matching PopOutKnob label height so all 4 cyan knobs share the exact same horizontal axis */}
      <span className="h-[10.5px] sm:h-[11.5px] mb-1.5 invisible select-none" aria-hidden="true">
        MODE
      </span>

      <div
        role="slider"
        tabIndex={0}
        aria-label="MODE"
        aria-valuemin={0}
        aria-valuemax={3}
        aria-valuenow={currentIdx}
        aria-valuetext={DELAY_MODES[currentIdx].label}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
        title="Tap to cycle or drag vertically: S.50ms / M.200ms / L.800ms / SHORT LOOP"
        className="relative flex items-center justify-center w-[64px] h-[64px] sm:w-[70px] sm:h-[70px] cursor-pointer touch-none rounded-full"
      >
        {/* Exact printed white mode scale markings & thin white pointer lines */}
        <svg
          viewBox="0 0 118 68"
          className="absolute -top-[34px] -left-[35px] w-[108px] sm:w-[118px] h-[62px] sm:h-[68px] pointer-events-none overflow-visible z-10"
          aria-hidden="true"
        >
          <text
            x="92"
            y="10"
            textAnchor="end"
            fontSize="7.4"
            fontWeight="700"
            fontFamily="DM Sans, sans-serif"
            fill={mode === 'loop' ? '#3be1ff' : '#ffffff'}
          >
            SHORT LOOP
          </text>
          <polyline
            points="94,8 100,8 100,36 92,43"
            fill="none"
            stroke={mode === 'loop' ? '#3be1ff' : '#f3f4f6'}
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          <text
            x="66"
            y="22"
            textAnchor="middle"
            fontSize="7.4"
            fontWeight="700"
            fontFamily="DM Sans, sans-serif"
            fill={mode === 'long' ? '#3be1ff' : '#ffffff'}
          >
            L.800ms
          </text>
          <rect
            x="68.5"
            y="25"
            width="2.8"
            height="11"
            rx="0.5"
            fill={mode === 'long' ? '#3be1ff' : '#f3f4f6'}
          />

          <text
            x="38"
            y="32"
            textAnchor="middle"
            fontSize="7.2"
            fontWeight="700"
            fontFamily="DM Sans, sans-serif"
            fill={mode === 'medium' ? '#3be1ff' : '#ffffff'}
          >
            M.200ms
          </text>
          <line
            x1="50"
            y1="35"
            x2="55"
            y2="41"
            stroke={mode === 'medium' ? '#3be1ff' : '#f3f4f6'}
            strokeWidth="2.2"
            strokeLinecap="butt"
          />

          <text
            x="23"
            y="43"
            textAnchor="middle"
            fontSize="7.2"
            fontWeight="700"
            fontFamily="DM Sans, sans-serif"
            fill={mode === 'short' ? '#3be1ff' : '#ffffff'}
          >
            S.50ms
          </text>
          <line
            x1="34"
            y1="47"
            x2="41"
            y2="52"
            stroke={mode === 'short' ? '#3be1ff' : '#f3f4f6'}
            strokeWidth="2.2"
            strokeLinecap="butt"
          />
        </svg>

        {/* Identical ultra-realistic 2D pop-out cyan-blue rotary knob */}
        <svg viewBox="0 0 120 120" className="w-full h-full overflow-visible" aria-hidden="true">
          <defs>
            <radialGradient id={`mao-${uid}`} cx="50%" cy="56%" r="50%">
              <stop offset="56%" stopColor="rgba(0,0,0,0.95)" />
              <stop offset="78%" stopColor="rgba(0,0,0,0.68)" />
              <stop offset="100%" stopColor="rgba(0,0,0,0)" />
            </radialGradient>
            <linearGradient id={`mrim-${uid}`} x1="20%" y1="0%" x2="80%" y2="100%">
              <stop offset="0%" stopColor="#35404b" />
              <stop offset="28%" stopColor="#14181e" />
              <stop offset="72%" stopColor="#07080a" />
              <stop offset="100%" stopColor="#1c2128" />
            </linearGradient>
            <linearGradient id={`mskirt-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#09b7ea" />
              <stop offset="35%" stopColor="#0089ba" />
              <stop offset="75%" stopColor="#005a80" />
              <stop offset="100%" stopColor="#00364f" />
            </linearGradient>
            <radialGradient id={`mdome-${uid}`} cx="44%" cy="35%" r="60%" fx="40%" fy="28%">
              <stop offset="0%" stopColor="#5ce6ff" />
              <stop offset="24%" stopColor="#26d6ff" />
              <stop offset="56%" stopColor="#09baf2" />
              <stop offset="82%" stopColor="#008ec2" />
              <stop offset="100%" stopColor="#00668f" />
            </radialGradient>
            <linearGradient id={`mbevel-${uid}`} x1="15%" y1="0%" x2="85%" y2="100%">
              <stop offset="0%" stopColor="rgba(225, 251, 255, 0.85)" />
              <stop offset="32%" stopColor="rgba(120, 232, 255, 0.25)" />
              <stop offset="70%" stopColor="rgba(0, 62, 88, 0.4)" />
              <stop offset="100%" stopColor="rgba(0, 42, 62, 0.72)" />
            </linearGradient>
            <linearGradient id={`mgloss-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(255,255,255,0.62)" />
              <stop offset="48%" stopColor="rgba(255,255,255,0.12)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>
            <linearGradient id={`mbot-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(0,48,72,0)" />
              <stop offset="68%" stopColor="rgba(0,48,72,0.12)" />
              <stop offset="100%" stopColor="rgba(0,30,48,0.52)" />
            </linearGradient>
            <linearGradient id={`mslot-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#020304" />
              <stop offset="50%" stopColor="#12151b" />
              <stop offset="100%" stopColor="#030406" />
            </linearGradient>
          </defs>

          <ellipse cx="60" cy="70" rx="55" ry="52" fill={`url(#mao-${uid})`} />
          <circle cx="60" cy="61.8" r="51" fill={`url(#mrim-${uid})`} />
          <circle cx="60" cy="61" r="48.2" fill={`url(#mskirt-${uid})`} />
          <circle cx="60" cy="57.2" r="46.4" fill={`url(#mdome-${uid})`} />
          <circle cx="60" cy="57.2" r="45.6" fill="none" stroke={`url(#mbevel-${uid})`} strokeWidth="2.1" />

          <g
            transform={`rotate(${angle} 60 57.2)`}
            style={{ transition: 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)' }}
          >
            <circle cx="60" cy="57.2" r="38.5" fill="none" stroke="rgba(0, 74, 108, 0.16)" strokeWidth="1" />
            <rect x="55.1" y="10.8" width="9.8" height="39.5" rx="2.6" fill="rgba(0, 58, 86, 0.42)" />
            <rect x="63.8" y="12" width="1.3" height="37" rx="0.6" fill="rgba(182, 246, 255, 0.55)" />
            <rect x="56.3" y="11.2" width="7.4" height="37.8" rx="1.8" fill={`url(#mslot-${uid})`} />
          </g>

          <ellipse cx="57" cy="30" rx="28" ry="15" fill={`url(#mgloss-${uid})`} />
          <path
            d="M 27 36 A 42 42 0 0 1 93 36"
            fill="none"
            stroke="rgba(255,255,255,0.52)"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle cx="60" cy="57.2" r="46" fill={`url(#mbot-${uid})`} />
        </svg>
      </div>

      {/* White MODE label positioned beneath and slightly right, matching reference */}
      <div className="w-full flex justify-end pr-1.5 mt-1">
        <span className="font-sans text-[11px] sm:text-[12px] font-bold tracking-[0.04em] text-white leading-none">
          MODE
        </span>
      </div>
    </div>
  );
};
