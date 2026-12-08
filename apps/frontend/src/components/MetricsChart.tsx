export function GaugeBar({
  label,
  percent,
  detail,
  color = 'indigo'
}: {
  label: string;
  percent: number;
  detail: string;
  color?: 'indigo' | 'emerald' | 'amber' | 'rose';
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const barColor =
    clamped > 85
      ? 'bg-rose-500'
      : color === 'emerald'
      ? 'bg-emerald-500'
      : color === 'amber'
      ? 'bg-amber-500'
      : color === 'rose'
      ? 'bg-rose-500'
      : 'bg-indigo-500';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-slate-700 dark:text-slate-300">{label}</span>
        <span className="text-slate-500 dark:text-slate-400">{detail}</span>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${clamped}%` }} />
      </div>
    </div>
  );
}

export function Sparkline({ points, label }: { points: number[]; label: string }) {
  if (points.length === 0) return null;
  const max = Math.max(...points, 1);
  const width = 280;
  const height = 56;
  const step = points.length > 1 ? width / (points.length - 1) : width;

  const coords = points
    .map((v, idx) => `${idx * step},${height - (v / max) * (height - 8) - 4}`)
    .join(' ');

  return (
    <div>
      <div className="mb-1 text-xs font-medium text-slate-500 dark:text-slate-400">{label}</div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-14 w-full overflow-visible">
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="text-indigo-500"
          points={coords}
        />
      </svg>
    </div>
  );
}
