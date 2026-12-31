import React, { useCallback, useId, useRef } from 'react';

interface PopOutKnobProps {
  label: string;
  value: number; // 0..1
  displayValue: string;
  defaultValue?: number;
  onChange: (value: number) => void;
  ariaValueText?: string;
}

const MIN_ANGLE = -135;
const MAX_ANGLE = 135;

/**
 * Ultra-realistic 2D pop-out cyan-blue rotary knob.
 * Pure layered high-resolution SVG/CSS shading — zero 3D geometry or WebGL.
 *
 * Physical depth illusion comes from:
 * - Static anchored cast shadow + ambient occlusion beneath the raised rim
 * - Shaded thin outer rim with subtle side specular catchlight
 * - Slightly recessed darker lower cylindrical skirt crescent (raised height illusion)
 * - Glossy curved cyan-blue domed crown with bright center & darker edge falloff
 * - Crisp curved white overhead specular reflection arc near the upper edge
 * - Recessed sharp black pointer indicator carved with inner bevel catchlight
 */
export const PopOutKnob: React.FC<PopOutKnobProps> = ({
  label,
  value,
  displayValue,
  defaultValue = 0.5,
  onChange,
  ariaValueText,
}) => {
  const uid = useId().replace(/:/g, '');
  const dragRef = useRef<{ startY: number; startValue: number } | null>(null);

  const clamped = Math.max(0, Math.min(1, value));
  const angle = MIN_ANGLE + clamped * (MAX_ANGLE - MIN_ANGLE);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { startY: e.clientY, startValue: clamped };
    },
    [clamped]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      const dy = dragRef.current.startY - e.clientY;
      const sensitivity = e.shiftKey ? 360 : 145;
      onChange(Math.max(0, Math.min(1, dragRef.current.startValue + dy / sensitivity)));
    },
    [onChange]
  );

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // noop
      }
    }
  }, []);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      e.preventDefault();
      const step = e.shiftKey ? 0.01 : 0.035;
      const dir = e.deltaY < 0 ? 1 : -1;
      onChange(Math.max(0, Math.min(1, clamped + dir * step)));
    },
    [clamped, onChange]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 0.01 : 0.04;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        onChange(Math.min(1, clamped + step));
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        onChange(Math.max(0, Math.min(1, clamped - step)));
      } else if (e.key === 'Home') {
        e.preventDefault();
        onChange(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        onChange(1);
      }
    },
    [clamped, onChange]
  );

  const handleDoubleClick = useCallback(() => {
    onChange(defaultValue);
  }, [defaultValue, onChange]);

  return (
    <div className="flex flex-col items-center select-none w-full">
      {/* Crisp white printed label ABOVE knob (matches reference layout) */}
      <span className="font-sans text-[10.5px] sm:text-[11.5px] font-bold tracking-[0.02em] text-white leading-none mb-1.5 whitespace-nowrap">
        {label}
      </span>

      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
        aria-valuetext={ariaValueText ?? displayValue}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onDoubleClick={handleDoubleClick}
        title={`${label}: ${displayValue} (drag vertically, double-click to reset)`}
        className="relative flex items-center justify-center w-[64px] h-[64px] sm:w-[70px] sm:h-[70px] cursor-ns-resize touch-none rounded-full"
      >
        <svg
          viewBox="0 0 120 120"
          className="w-full h-full overflow-visible"
          aria-hidden="true"
        >
          <defs>
            {/* Grounded ambient occlusion shadow around base on black panel */}
            <radialGradient id={`ao-${uid}`} cx="50%" cy="56%" r="50%">
              <stop offset="56%" stopColor="rgba(0,0,0,0.95)" />
              <stop offset="78%" stopColor="rgba(0,0,0,0.68)" />
              <stop offset="100%" stopColor="rgba(0,0,0,0)" />
            </radialGradient>

            {/* Dark thin outer rim metallic/plastic shading */}
            <linearGradient id={`rim-${uid}`} x1="20%" y1="0%" x2="80%" y2="100%">
              <stop offset="0%" stopColor="#35404b" />
              <stop offset="28%" stopColor="#14181e" />
              <stop offset="72%" stopColor="#07080a" />
              <stop offset="100%" stopColor="#1c2128" />
            </linearGradient>

            {/* Raised cylindrical skirt side shading (gives physical protrusion height) */}
            <linearGradient id={`skirt-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#09b7ea" />
              <stop offset="35%" stopColor="#0089ba" />
              <stop offset="75%" stopColor="#005a80" />
              <stop offset="100%" stopColor="#00364f" />
            </linearGradient>

            {/* Glossy curved cyan-blue domed top surface */}
            <radialGradient id={`dome-${uid}`} cx="44%" cy="35%" r="60%" fx="40%" fy="28%">
              <stop offset="0%" stopColor="#5ce6ff" />
              <stop offset="24%" stopColor="#26d6ff" />
              <stop offset="56%" stopColor="#09baf2" />
              <stop offset="82%" stopColor="#008ec2" />
              <stop offset="100%" stopColor="#00668f" />
            </radialGradient>

            {/* Fine bevel edge transition around domed cap */}
            <linearGradient id={`bevel-${uid}`} x1="15%" y1="0%" x2="85%" y2="100%">
              <stop offset="0%" stopColor="rgba(225, 251, 255, 0.85)" />
              <stop offset="32%" stopColor="rgba(120, 232, 255, 0.25)" />
              <stop offset="70%" stopColor="rgba(0, 62, 88, 0.4)" />
              <stop offset="100%" stopColor="rgba(0, 42, 62, 0.72)" />
            </linearGradient>

            {/* Subtle top curved white glossy reflection */}
            <linearGradient id={`gloss-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(255,255,255,0.62)" />
              <stop offset="48%" stopColor="rgba(255,255,255,0.12)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>

            {/* Lower-edge bounce / dark curve shadow */}
            <linearGradient id={`bottomShade-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(0,48,72,0)" />
              <stop offset="68%" stopColor="rgba(0,48,72,0.12)" />
              <stop offset="100%" stopColor="rgba(0,30,48,0.52)" />
            </linearGradient>

            {/* Rotating subtle radial brushed/molded plastic sheen */}
            <linearGradient id={`spinSheen-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(0,55,82,0.12)" />
              <stop offset="32%" stopColor="rgba(255,255,255,0.06)" />
              <stop offset="50%" stopColor="rgba(0,0,0,0)" />
              <stop offset="68%" stopColor="rgba(255,255,255,0.05)" />
              <stop offset="100%" stopColor="rgba(0,55,82,0.14)" />
            </linearGradient>

            {/* Recessed indicator slot black gradient */}
            <linearGradient id={`slot-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#020304" />
              <stop offset="50%" stopColor="#12151b" />
              <stop offset="100%" stopColor="#030406" />
            </linearGradient>
          </defs>

          {/* 1. Deep soft cast shadow downward onto black pedal panel */}
          <ellipse cx="60" cy="70" rx="55" ry="52" fill={`url(#ao-${uid})`} />

          {/* 2. Dark thin outer rim protruding slightly below center */}
          <circle cx="60" cy="61.8" r="51" fill={`url(#rim-${uid})`} />

          {/* 3. Lower visible cyan-blue cylindrical side wall (protruding height illusion) */}
          <circle cx="60" cy="61" r="48.2" fill={`url(#skirt-${uid})`} />

          {/* 4. Raised upper circular face shifted slightly upward to reveal skirt crescent below */}
          <circle cx="60" cy="57.2" r="46.4" fill={`url(#dome-${uid})`} />

          {/* 5. Outer chamfer bevel ring catching top-left studio light */}
          <circle
            cx="60"
            cy="57.2"
            r="45.6"
            fill="none"
            stroke={`url(#bevel-${uid})`}
            strokeWidth="2.1"
          />

          {/* 6. Rotating disc group (sheen + recessed sharp black indicator line) */}
          <g
            transform={`rotate(${angle} 60 57.2)`}
            style={{ transition: dragRef.current ? 'none' : 'transform 45ms linear' }}
          >
            {/* Subtle rotating plastic contour shading */}
            <circle cx="60" cy="57.2" r="44.2" fill={`url(#spinSheen-${uid})`} />

            {/* Subtle machined top flat cap ring */}
            <circle
              cx="60"
              cy="57.2"
              r="38.5"
              fill="none"
              stroke="rgba(0, 74, 108, 0.16)"
              strokeWidth="1"
            />

            {/* Recessed groove cyan outer bevel around pointer */}
            <rect
              x="55.1"
              y="10.8"
              width="9.8"
              height="39.5"
              rx="2.6"
              fill="rgba(0, 58, 86, 0.42)"
            />
            {/* Thin cyan catchlight lip inside right edge of recessed groove */}
            <rect
              x="63.8"
              y="12"
              width="1.3"
              height="37"
              rx="0.6"
              fill="rgba(182, 246, 255, 0.55)"
            />
            {/* Crisp, sharp recessed BLACK rotation indicator line */}
            <rect
              x="56.3"
              y="11.2"
              width="7.4"
              height="37.8"
              rx="1.8"
              fill={`url(#slot-${uid})`}
            />
          </g>

          {/* 7. Fixed overhead studio glossy reflection (stays anchored to upper light!) */}
          <ellipse cx="57" cy="30" rx="28" ry="15" fill={`url(#gloss-${uid})`} />
          <path
            d="M 27 36 A 42 42 0 0 1 93 36"
            fill="none"
            stroke="rgba(255,255,255,0.52)"
            strokeWidth="1.6"
            strokeLinecap="round"
          />

          {/* 8. Lower-edge grounding curve shade */}
          <circle cx="60" cy="57.2" r="46" fill={`url(#bottomShade-${uid})`} />
        </svg>
      </div>

      {/* Exact two printed small grey-white circular indicators beneath knobs 1–3 */}
      <div className="mt-2 flex items-center justify-center gap-[22px] sm:gap-[24px]" aria-hidden="true">
        <span
          className="w-[7px] h-[7px] rounded-full"
          style={{
            background: 'radial-gradient(circle at 35% 35%, #d6d9df 0%, #8a9099 80%)',
            border: '1px solid #2b2f36',
          }}
        />
        <span
          className="w-[7px] h-[7px] rounded-full"
          style={{
            background: 'radial-gradient(circle at 35% 35%, #d6d9df 0%, #8a9099 80%)',
            border: '1px solid #2b2f36',
          }}
        />
      </div>
    </div>
  );
};
