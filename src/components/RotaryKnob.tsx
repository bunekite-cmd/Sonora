import React, { useRef } from 'react';

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  accentColor?: string;
  formatValue: (val: number) => string;
  onChange: (next: number) => void;
  size?: 'xs' | 'sm' | 'md';
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
): string {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 0 ${end.x} ${end.y}`;
}

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue,
  accentColor = '#00F0FF',
  formatValue,
  onChange,
  size = 'sm',
}) => {
  const dragStartRef = useRef<{
    y: number;
    startValue: number;
  } | null>(null);

  const norm = Math.max(
    0,
    Math.min(1, (value - min) / Math.max(0.0001, max - min))
  );
  const startAngle = -135;
  const endAngle = 135;
  const currentAngle = startAngle + norm * (endAngle - startAngle);

  const dim = size === 'xs' ? 42 : size === 'sm' ? 48 : 58;
  const cx = dim / 2;
  const cy = dim / 2;
  const trackRadius = dim / 2 - 4;
  const dialRadius = dim / 2 - 9;

  const commitValue = (raw: number) => {
    const snapped = Math.round(raw / step) * step;
    const clamped = Math.max(min, Math.min(max, Number(snapped.toFixed(4))));
    onChange(clamped);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { y: e.clientY, startValue: value };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dy = dragStartRef.current.y - e.clientY;
    const range = max - min;
    const sensitivity = 120;
    const delta = (dy / sensitivity) * range;
    commitValue(dragStartRef.current.startValue + delta);
  };

  const handlePointerUp = () => {
    dragStartRef.current = null;
  };

  const handleDoubleClick = () => {
    if (defaultValue !== undefined) {
      commitValue(defaultValue);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      commitValue(value + step);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      commitValue(value - step);
    }
  };

  const notchInner = polarToCartesian(cx, cy, dialRadius * 0.3, currentAngle);
  const notchOuter = polarToCartesian(cx, cy, dialRadius - 2, currentAngle);

  return (
    <div className="flex flex-col items-center gap-0.5 select-none shrink-0">
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        style={{ width: dim, height: dim, touchAction: 'none' }}
        className="relative cursor-ns-resize flex items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e8c27a]"
      >
        <svg width={dim} height={dim} viewBox={`0 0 ${dim} ${dim}`}>
          <path
            d={describeArc(cx, cy, trackRadius, startAngle, endAngle)}
            fill="none"
            stroke="rgba(255,255,255,0.10)"
            strokeWidth={3}
            strokeLinecap="round"
          />

          {norm > 0.01 && (
            <path
              d={describeArc(cx, cy, trackRadius, startAngle, currentAngle)}
              fill="none"
              stroke={accentColor}
              strokeWidth={3}
              strokeLinecap="round"
            />
          )}

          <circle
            cx={cx}
            cy={cy}
            r={dialRadius}
            fill="#14151d"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth={1.2}
          />

          <line
            x1={notchInner.x}
            y1={notchInner.y}
            x2={notchOuter.x}
            y2={notchOuter.y}
            stroke={accentColor}
            strokeWidth={2.2}
            strokeLinecap="round"
          />
        </svg>
      </div>

      <span className="text-[11px] tabular-nums font-medium text-[#f3ead8]/90 leading-none">
        {formatValue(value)}
      </span>
      <span className="text-[11px] text-[#f3ead8]/55 leading-tight">
        {label}
      </span>
    </div>
  );
};
