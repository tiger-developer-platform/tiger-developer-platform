import { useEffect, useMemo, useRef, useState } from 'react';

import { formatSeconds, formatValue } from '../lib/format';
import './chart.css';

export interface ChartSeries {
  id: string;
  label: string;
  /** A CSS color, e.g. "var(--series-1)". */
  color: string;
  /** One value per x (null: no value at that point). */
  values: Array<number | null>;
}

interface LoadChartProps {
  title: string;
  /** Seconds since the start, ascending. */
  x: number[];
  series: ChartSeries[];
  /** Appended to values: "ms", "/s" or "" (counts). */
  unit: string;
  height?: number;
  /** Shade the area under a single series (users over time). */
  area?: boolean;
  /** Shown when there is nothing to plot yet. */
  empty?: string;
  /** Extra classes of the figure (e.g. its span in a grid). */
  className?: string;
}

const PAD = { top: 10, right: 64, bottom: 22, left: 44 };

/** A round step giving about `count` intervals up to `max`. */
function niceStep(max: number, count: number): number {
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Time-series lines on one shared y-axis, with a crosshair tooltip. */
export default function LoadChart({ title, x, series, unit, height = 180, area = false, empty = 'No data yet.', className = '' }: LoadChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const plotWidth = Math.max(10, width - PAD.left - PAD.right);
  const plotHeight = height - PAD.top - PAD.bottom;

  const scale = useMemo(() => {
    const maxX = Math.max(1, x[x.length - 1] ?? 1);
    const minX = Math.min(0, x[0] ?? 0);
    const maxValue = Math.max(0, ...series.flatMap((item) => item.values.filter((value): value is number => value !== null)));
    const step = niceStep(maxValue || 1, 4);
    const maxY = Math.max(step, Math.ceil((maxValue || 1) / step) * step);
    const xTicks: number[] = [];
    const xStep = niceStep(maxX - minX, Math.max(2, Math.floor(plotWidth / 90)));
    for (let value = minX; value <= maxX + 1e-9; value += xStep) xTicks.push(value);
    const yTicks: number[] = [];
    for (let value = 0; value <= maxY + 1e-9; value += step) yTicks.push(value);
    return {
      px: (value: number) => PAD.left + ((value - minX) / (maxX - minX || 1)) * plotWidth,
      py: (value: number) => PAD.top + plotHeight - (value / maxY) * plotHeight,
      xTicks,
      yTicks,
    };
  }, [x, series, plotWidth, plotHeight]);

  const hasData = x.length > 0 && series.some((item) => item.values.some((value) => value !== null));

  const path = (values: Array<number | null>) => {
    let d = '';
    let pen = false;
    values.forEach((value, index) => {
      if (value === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${scale.px(x[index]).toFixed(1)},${scale.py(value).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  // Direct labels at the line ends, nudged apart so they do not overlap.
  const endLabels = useMemo(() => {
    if (series.length < 2 || series.length > 4) return [];
    const labels = series
      .map((item) => {
        const last = [...item.values.keys()].reverse().find((index) => item.values[index] !== null);
        return last === undefined ? null : { item, y: scale.py(item.values[last]!) };
      })
      .filter((label): label is { item: ChartSeries; y: number } => label !== null)
      .sort((a, b) => a.y - b.y);
    for (let index = 1; index < labels.length; index += 1) labels[index].y = Math.max(labels[index].y, labels[index - 1].y + 12);
    return labels;
  }, [series, scale]);

  const onMove = (clientX: number, element: SVGSVGElement) => {
    if (!x.length) return;
    const left = element.getBoundingClientRect().left;
    const at = clientX - left;
    let nearest = 0;
    for (let index = 1; index < x.length; index += 1) if (Math.abs(scale.px(x[index]) - at) < Math.abs(scale.px(x[nearest]) - at)) nearest = index;
    setHover(nearest);
  };

  const hoverX = hover !== null && hover < x.length ? scale.px(x[hover]) : null;

  return (
    <figure className={`load-viz m-0 min-w-0 ${className}`}>
      <figcaption className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        <span className="font-semibold text-(--c-aab1bd)">{title}</span>
        {series.length >= 2 &&
          series.map((item) => (
            <span key={item.id} className="flex items-center gap-1 text-(--c-858d9b)">
              <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: item.color }} />
              {item.label}
            </span>
          ))}
      </figcaption>
      <div ref={ref} className="relative" style={{ height }}>
        {!hasData ? (
          <div className="flex h-full items-center justify-center rounded border border-dashed border-(--c-252a33) text-[11px] text-(--c-626b7a)">{empty}</div>
        ) : (
          width > 0 && (
            <svg
              width={width}
              height={height}
              role="img"
              aria-label={title}
              onMouseMove={(event) => onMove(event.clientX, event.currentTarget)}
              onMouseLeave={() => setHover(null)}
              className="block"
            >
              {scale.yTicks.map((tick) => (
                <g key={`y${tick}`}>
                  <line x1={PAD.left} x2={PAD.left + plotWidth} y1={scale.py(tick)} y2={scale.py(tick)} stroke="var(--c-252a33)" strokeWidth={1} />
                  <text x={PAD.left - 6} y={scale.py(tick)} dy="0.32em" textAnchor="end" fontSize={10} fill="var(--c-737d8d)" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {formatValue(tick, unit === 'ms' ? '' : unit)}
                  </text>
                </g>
              ))}
              {scale.xTicks.map((tick) => (
                <text
                  key={`x${tick}`}
                  x={scale.px(tick)}
                  y={height - 6}
                  textAnchor="middle"
                  fontSize={10}
                  fill="var(--c-737d8d)"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {formatSeconds(tick)}
                </text>
              ))}
              {area && series.length === 1 && (
                <path
                  d={`${path(series[0].values)}L${scale.px(x[x.length - 1])},${scale.py(0)}L${scale.px(x[0])},${scale.py(0)}Z`}
                  fill={series[0].color}
                  opacity={0.15}
                />
              )}
              {series.map((item) => (
                <path key={item.id} d={path(item.values)} fill="none" stroke={item.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              ))}
              {endLabels.map(({ item, y }) => (
                <text key={`label-${item.id}`} x={PAD.left + plotWidth + 6} y={y} dy="0.32em" fontSize={10} fill="var(--c-aab1bd)">
                  {item.label}
                </text>
              ))}
              {hoverX !== null && (
                <g pointerEvents="none">
                  <line x1={hoverX} x2={hoverX} y1={PAD.top} y2={PAD.top + plotHeight} stroke="var(--c-4b5563)" strokeWidth={1} />
                  {series.map((item) =>
                    item.values[hover!] === null || item.values[hover!] === undefined ? null : (
                      <circle key={item.id} cx={hoverX} cy={scale.py(item.values[hover!]!)} r={4} fill={item.color} stroke="var(--c-111318)" strokeWidth={2} />
                    ),
                  )}
                </g>
              )}
            </svg>
          )
        )}
        {hoverX !== null && hover !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 min-w-[120px] rounded-md border border-(--c-343a46) bg-(--c-1a1e27) px-2 py-1.5 text-[11px] shadow-lg"
            style={hoverX > width / 2 ? { right: width - hoverX + 10 } : { left: hoverX + 10 }}
          >
            <div className="mb-0.5 text-(--c-858d9b)">{formatSeconds(x[hover])}</div>
            {series.map((item) => (
              <div key={item.id} className="flex items-center gap-1.5 text-(--c-d1d5db)">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: item.color }} />
                <span className="flex-1 text-(--c-9ca3af)">{item.label}</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{item.values[hover] === null ? '–' : formatValue(item.values[hover]!, unit)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
