import { cn } from "@/lib/utils";

export interface ChartPoint {
  label: string;
  value: number;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** A short number for chart axes and stat cards: 1.2K, 3.4M. */
export function fmtCompact(value: number): string {
  return compact.format(value);
}

const WIDTH = 720;
const PAD = { top: 16, right: 12, bottom: 28, left: 48 };

/** Round the axis top up to 1, 2 or 5 times a power of ten so ticks read cleanly. */
function niceMax(value: number): number {
  if (value <= 1) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const fraction = value / magnitude;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * magnitude;
}

function plot(points: ChartPoint[], height: number) {
  const innerW = WIDTH - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;
  const max = niceMax(Math.max(...points.map((point) => point.value), 0));
  const x = (index: number) =>
    points.length === 1 ? PAD.left + innerW / 2 : PAD.left + (index * innerW) / (points.length - 1);
  const y = (value: number) => PAD.top + innerH - (Math.max(value, 0) / max) * innerH;
  return { innerW, innerH, max, x, y };
}

function Grid({ max, y }: { max: number; y: (value: number) => number }) {
  const ticks = [0, max / 2, max];
  return (
    <>
      {ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={PAD.left}
            x2={WIDTH - PAD.right}
            y1={y(tick)}
            y2={y(tick)}
            strokeDasharray="3 5"
            className="stroke-border"
          />
          <text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end" className="fill-muted-foreground text-[11px]">
            {fmtCompact(tick)}
          </text>
        </g>
      ))}
    </>
  );
}

/** Space out x-axis labels so at most six are drawn. */
function labelEvery(count: number): number {
  return Math.max(1, Math.ceil(count / 6));
}

/**
 * A single-series line chart drawn as inline SVG: no chart dependency, and it
 * renders on the server. `label` is the accessible description of the series.
 */
export function LineChart({
  points,
  label,
  height = 200,
  className,
}: {
  points: ChartPoint[];
  label: string;
  height?: number;
  className?: string;
}) {
  if (points.length === 0) return null;
  const { innerH, max, x, y } = plot(points, height);
  const line = points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${x(index).toFixed(1)} ${y(point.value).toFixed(1)}`)
    .join(" ");
  const area = `${line} L ${x(points.length - 1).toFixed(1)} ${PAD.top + innerH} L ${x(0).toFixed(1)} ${PAD.top + innerH} Z`;
  const every = labelEvery(points.length);

  return (
    <svg viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={label} className={cn("w-full", className)}>
      <title>{label}</title>
      <Grid max={max} y={y} />
      <path d={area} className="fill-mint-200/60" />
      <path d={line} fill="none" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" className="stroke-pine-900" />
      {points.map((point, index) => (
        <g key={`${point.label}-${index}`}>
          <circle cx={x(index)} cy={y(point.value)} r={2.5} className="fill-pine-900" />
          {(index % every === 0 || index === points.length - 1) && (
            <text x={x(index)} y={height - 8} textAnchor="middle" className="fill-muted-foreground text-[11px]">
              {point.label}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

/**
 * A single-series bar chart drawn as inline SVG. Each bar carries its label
 * below and its value above when there are few enough bars to stay readable.
 */
export function BarChart({
  bars,
  label,
  height = 200,
  className,
}: {
  bars: ChartPoint[];
  label: string;
  height?: number;
  className?: string;
}) {
  if (bars.length === 0) return null;
  const { innerW, innerH, max, y } = plot(bars, height);
  const band = innerW / bars.length;
  const barWidth = Math.min(52, band * 0.55);
  const center = (index: number) => PAD.left + band * (index + 0.5);
  const baseline = PAD.top + innerH;

  return (
    <svg viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={label} className={cn("w-full", className)}>
      <title>{label}</title>
      <Grid max={max} y={y} />
      {bars.map((bar, index) => {
        const top = y(bar.value);
        return (
          <g key={`${bar.label}-${index}`}>
            <rect
              x={center(index) - barWidth / 2}
              y={top}
              width={barWidth}
              height={Math.max(baseline - top, 0)}
              rx={4}
              className="fill-pine-800"
            />
            <text x={center(index)} y={height - 8} textAnchor="middle" className="fill-muted-foreground text-[11px]">
              {bar.label}
            </text>
            {bars.length <= 8 && (
              <text x={center(index)} y={top - 5} textAnchor="middle" className="fill-pine-900 text-[11px] font-semibold">
                {fmtCompact(bar.value)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
