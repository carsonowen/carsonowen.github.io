import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { CalibrationBucket, WaterfallCase } from '../lib/derive';
import { isoDay, pct, usd } from '../lib/format';
import type { Comparable, Confidence, EvidenceKind } from '../types';
import { PLATFORM_LABEL } from './ui';

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function useWidth<T extends HTMLElement>(fallback = 640) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth || fallback);
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, width] as const;
}

function niceTicks(min: number, max: number, count = 5): number[] {
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

interface Tip {
  x: number;
  y: number;
  content: ReactNode;
}

function Tooltip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-sm border border-line-strong bg-panel-2 px-2 py-1 text-[11px] shadow-lg"
      style={{ left: tip.x, top: tip.y - 8 }}
    >
      {tip.content}
    </div>
  );
}

const KIND_LABEL: Record<EvidenceKind, string> = { sold: 'sold', suggested: 'price suggestion', asking: 'asking price' };

/** Sold = filled dot, suggestion = diamond, asking = hollow ring. Shape carries the kind; colour carries break-even. */
function EvidenceMark({ kind, cx, cy, color }: { kind: EvidenceKind; cx: number; cy: number; color: string }) {
  if (kind === 'suggested') {
    return <rect x={cx - 4} y={cy - 4} width={8} height={8} transform={`rotate(45 ${cx} ${cy})`} fill={color} stroke="var(--panel)" strokeWidth={1.5} />;
  }
  if (kind === 'asking') return <circle cx={cx} cy={cy} r={4} fill="var(--panel)" stroke={color} strokeWidth={2} />;
  return <circle cx={cx} cy={cy} r={4.5} fill={color} stroke="var(--panel)" strokeWidth={2} />;
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ---------------------------------------------------------------------------
// Evidence strip: comparable sales vs. predicted band, break-even, retail
// ---------------------------------------------------------------------------

export function EvidenceChart({ artist, comparables, predictedLow, predictedHigh, confidence, breakEven, retail }: {
  /** The drop's artist: comps by the same artist are labelled by title + variant. */
  artist: string;
  comparables: readonly Comparable[];
  predictedLow: number;
  predictedHigh: number;
  confidence: Confidence;
  breakEven: number;
  retail: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const labelW = Math.min(210, width * 0.36);
  const rowH = 24;
  const top = 18;
  const rows = comparables.length + 1;
  const plotH = rows * rowH;
  const height = top + plotH + 26;
  const all = comparables.flatMap((c) => c.sales.map((s) => s.price));
  if (!all.length) all.push(predictedLow, predictedHigh);
  const lo = Math.min(...all, predictedLow, breakEven, retail) * 0.9;
  const hi = Math.max(...all, predictedHigh, breakEven) * 1.06;
  const x = (v: number) => labelW + ((v - lo) / (hi - lo)) * (width - labelW - 12);
  const rowY = (i: number) => top + i * rowH + rowH / 2;
  const ticks = niceTicks(lo, hi, Math.max(3, Math.floor((width - labelW) / 90)));
  const maxChars = Math.floor(labelW / 5.8);
  const compLabel = (c: Comparable) =>
    c.release.artist === artist ? `${c.release.title} · ${c.release.variant}` : `${c.release.artist} — ${c.release.title}`;

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setTip(null)}>
      <svg width={width} height={height} role="img" aria-label="Comparable sales against the predicted range and break-even price">
        {/* predicted band behind everything */}
        <rect x={x(predictedLow)} y={top} width={x(predictedHigh) - x(predictedLow)} height={plotH} fill="var(--text)" opacity={0.06} />
        {/* gridlines + axis */}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={top} y2={top + plotH} stroke="var(--border)" strokeWidth={1} />
            <text x={x(t)} y={top + plotH + 14} textAnchor="middle" fontSize={10} fill="var(--muted)" className="font-mono">
              {usd(t, { whole: true })}
            </text>
          </g>
        ))}
        {/* row 0: this drop's predicted range */}
        <text x={0} y={rowY(0) + 4} fontSize={11} fill="var(--text)" fontWeight={600}>This drop (80% range)</text>
        <line x1={x(predictedLow)} x2={x(predictedHigh)} y1={rowY(0)} y2={rowY(0)} stroke="var(--text)" strokeWidth={6} strokeLinecap="round" opacity={0.85} />
        <text x={x(predictedLow) - 4} y={rowY(0) + 4} textAnchor="end" fontSize={10} fill="var(--text-2)" className="font-mono">{usd(predictedLow, { whole: true })}</text>
        <text x={x(predictedHigh) + 4} y={rowY(0) + 4} fontSize={10} fill="var(--text-2)" className="font-mono">{usd(predictedHigh, { whole: true })} · {confidence}</text>
        {/* comps */}
        {comparables.map((c, i) => {
          const y = rowY(i + 1);
          return (
            <g key={i}>
              <line x1={labelW} x2={width - 12} y1={y} y2={y} stroke="var(--border)" strokeWidth={1} strokeDasharray="1 3" />
              <text x={0} y={y + 4} fontSize={11} fill="var(--text-2)">
                {truncate(compLabel(c), maxChars - 5)}
                <tspan fill="var(--muted)" className="font-mono"> {c.similarity.toFixed(2)}</tspan>
              </text>
              {c.sales.map((s, j) => {
                const cleared = s.price >= breakEven;
                const cx = x(s.price);
                return (
                  <g key={j}>
                    <EvidenceMark kind={s.kind} cx={cx} cy={y} color={cleared ? 'var(--pos)' : 'var(--neg)'} />
                    <circle
                      cx={cx}
                      cy={y}
                      r={10}
                      fill="transparent"
                      onMouseEnter={() =>
                        setTip({
                          x: cx,
                          y: y - 4,
                          content: (
                            <span>
                              <span className="num">{usd(s.price)}</span> · {KIND_LABEL[s.kind]} · {isoDay(s.date)} · {PLATFORM_LABEL[s.platform]}
                              {s.condition && <span className="text-muted"> · {s.condition}</span>}
                              <br />
                              <span className="text-muted">{truncate(`${c.release.artist} — ${c.release.title} (${c.release.variant})`, 60)}</span>
                            </span>
                          ),
                        })
                      }
                    />
                  </g>
                );
              })}
            </g>
          );
        })}
        {/* reference lines on top */}
        <line x1={x(retail)} x2={x(retail)} y1={top - 4} y2={top + plotH} stroke="var(--muted)" strokeWidth={1} strokeDasharray="2 2" />
        <text x={x(retail)} y={top - 7} textAnchor="middle" fontSize={10} fill="var(--muted)">retail {usd(retail, { whole: true })}</text>
        <line x1={x(breakEven)} x2={x(breakEven)} y1={top - 4} y2={top + plotH} stroke="var(--text)" strokeWidth={1.5} strokeDasharray="4 3" />
        <text x={x(breakEven)} y={top - 7} textAnchor="middle" fontSize={10} fill="var(--text)" fontWeight={600}>break-even {usd(breakEven, { whole: true })}</text>
      </svg>
      <Tooltip tip={tip} />
      <div className="mt-1 flex flex-wrap gap-4 text-[11px] text-ink-2">
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-pos" /> cleared break-even</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-neg" /> below break-even</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="4" fill="var(--text-2)" /></svg> sold</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><rect x="1.5" y="1.5" width="7" height="7" transform="rotate(45 5 5)" fill="var(--text-2)" /></svg> price suggestion</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="3.5" fill="none" stroke="var(--text-2)" strokeWidth="1.5" /></svg> asking price</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-3 bg-ink/15" /> predicted 80% range</span>
        <span className="text-muted">Number after each comp = similarity (0–1). Hover a dot for the sale.</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Fee waterfall: predicted sale → fees → net proceeds → cost → profit
// ---------------------------------------------------------------------------

interface WfRow {
  label: ReactNode;
  kind: 'start' | 'minus' | 'subtotal' | 'total';
  low: { before: number; after: number; amount: number };
  high: { before: number; after: number; amount: number };
  note?: ReactNode;
}

function buildRows(lowCase: WaterfallCase, highCase: WaterfallCase, costNote: ReactNode, startLabel = 'Predicted sale price', hideCost = false): WfRow[] {
  const rows: WfRow[] = [];
  const run = { low: lowCase.breakdown.gross, high: highCase.breakdown.gross };
  rows.push({
    label: startLabel,
    kind: 'start',
    low: { before: 0, after: run.low, amount: run.low },
    high: { before: 0, after: run.high, amount: run.high },
  });
  const minus = (label: ReactNode, lowAmt: number, highAmt: number, note?: ReactNode) => {
    const r: WfRow = {
      label,
      kind: 'minus',
      low: { before: run.low, after: run.low - lowAmt, amount: -lowAmt },
      high: { before: run.high, after: run.high - highAmt, amount: -highAmt },
      note,
    };
    run.low -= lowAmt;
    run.high -= highAmt;
    rows.push(r);
  };
  lowCase.breakdown.fees.forEach((f, i) => {
    const hf = highCase.breakdown.fees[i]!;
    minus(
      f.label,
      f.amount,
      hf.amount,
      <a href={f.source} target="_blank" rel="noreferrer noopener" className="text-muted underline decoration-dotted hover:text-ink-2" title={f.source}>
        {f.verified ? 'source' : 'unverified · source'}
      </a>,
    );
  });
  minus('Postage (you pay)', lowCase.breakdown.shipping, highCase.breakdown.shipping);
  minus('Supplies', lowCase.breakdown.supplies, highCase.breakdown.supplies);
  rows.push({
    label: 'Net proceeds',
    kind: 'subtotal',
    low: { before: 0, after: lowCase.breakdown.net, amount: lowCase.breakdown.net },
    high: { before: 0, after: highCase.breakdown.net, amount: highCase.breakdown.net },
  });
  if (hideCost) return rows;
  run.low = lowCase.breakdown.net;
  run.high = highCase.breakdown.net;
  minus('Your cost', lowCase.costBasis, highCase.costBasis, costNote);
  rows.push({
    label: 'Net profit',
    kind: 'total',
    low: { before: 0, after: lowCase.profit, amount: lowCase.profit },
    high: { before: 0, after: highCase.profit, amount: highCase.profit },
  });
  return rows;
}

function WfBar({ before, after, kind, domain }: { before: number; after: number; kind: WfRow['kind']; domain: [number, number] }) {
  const w = 100;
  const x = (v: number) => ((v - domain[0]) / (domain[1] - domain[0])) * w;
  const a = x(Math.min(before, after));
  const b = x(Math.max(before, after));
  const fill =
    kind === 'minus' ? 'var(--neg)' : kind === 'total' ? (after >= 0 ? 'var(--pos)' : 'var(--neg)') : 'var(--text-2)';
  return (
    <svg width="100%" height={8} viewBox={`0 0 ${w} 8`} preserveAspectRatio="none" aria-hidden className="block">
      <rect x={0} y={3.5} width={w} height={1} fill="var(--border)" />
      {domain[0] < 0 && <rect x={x(0) - 0.25} y={0} width={0.5} height={8} fill="var(--muted)" />}
      <rect x={a} y={1} width={Math.max(0.6, b - a)} height={6} fill={fill} opacity={kind === 'minus' ? 0.75 : 1} />
    </svg>
  );
}

export function FeeWaterfall({ lowCase, highCase, confidence, costNote, columns = ['Low case', 'High case'], startLabel, footnote, hideCost }: {
  lowCase: WaterfallCase;
  highCase: WaterfallCase;
  confidence: Confidence;
  costNote: ReactNode;
  columns?: readonly [string, string];
  startLabel?: string;
  /** Replaces the default note about the 80% range. */
  footnote?: ReactNode;
  /** No cost basis: stop at net proceeds. */
  hideCost?: boolean;
}) {
  const rows = buildRows(lowCase, highCase, costNote, startLabel, hideCost);
  const domain: [number, number] = [Math.min(0, lowCase.profit, highCase.profit), highCase.breakdown.gross];
  const cell = (v: WfRow['low'], kind: WfRow['kind']) => (
    <td className="w-[34%] align-top">
      <div className={`num ${kind === 'total' ? (v.amount >= 0 ? 'text-pos font-semibold' : 'text-neg font-semibold') : kind === 'minus' ? 'text-ink-2' : 'text-ink'}`}>
        {kind === 'minus' ? usd(v.amount) : usd(v.amount, { signed: kind === 'total' })}
      </div>
      <WfBar before={v.before} after={v.after} kind={kind} domain={domain} />
    </td>
  );
  return (
    <table className="grid-table">
      <thead>
        <tr>
          <th className="text-left">Line</th>
          <th className="text-right">{columns[0]}</th>
          <th className="text-right">{columns[1]}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className={r.kind === 'subtotal' || r.kind === 'total' ? 'border-t border-line-strong' : ''}>
            <td className={r.kind === 'minus' ? 'pl-5 text-ink-2' : 'font-semibold'}>
              {r.kind === 'minus' && <span className="text-muted">− </span>}
              {r.kind === 'total' || r.kind === 'subtotal' ? <span className="text-muted">= </span> : null}
              {r.label}
              {r.note && <div className="text-[10px]">{r.note}</div>}
            </td>
            {cell(r.low, r.kind)}
            {cell(r.high, r.kind)}
          </tr>
        ))}
        <tr>
          <td colSpan={3} className="text-[11px] text-muted">
            {footnote ?? (
              <>
                Low/high cases are the two ends of the 80% predicted range ({confidence} confidence). The actual sale may land
                outside it.
              </>
            )}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// Calibration: when the model said X%, how often did it actually profit?
// ---------------------------------------------------------------------------

export function CalibrationChart({ buckets }: { buckets: readonly CalibrationBucket[] }) {
  const [ref, width] = useWidth<HTMLDivElement>(420);
  const [tip, setTip] = useState<Tip | null>(null);
  const size = Math.min(width, 440);
  const m = { l: 40, r: 12, t: 12, b: 34 };
  const plot = size - m.l - m.r;
  const histH = 46;
  const height = m.t + plot + m.b + histH;
  const x = (v: number) => m.l + v * plot;
  const y = (v: number) => m.t + (1 - v) * plot;
  const filled = buckets.filter((b) => b.n > 0);
  const maxN = Math.max(1, ...buckets.map((b) => b.n));
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const histTop = m.t + plot + m.b - 4;

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setTip(null)}>
      <svg width={size} height={height} role="img" aria-label="Calibration chart: stated probability of profit versus observed frequency">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} stroke="var(--border)" />
            <line x1={x(t)} x2={x(t)} y1={y(0)} y2={y(1)} stroke="var(--border)" />
            <text x={m.l - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill="var(--muted)" className="font-mono">{pct(t)}</text>
            <text x={x(t)} y={y(0) + 13} textAnchor="middle" fontSize={10} fill="var(--muted)" className="font-mono">{pct(t)}</text>
          </g>
        ))}
        <text x={x(0.5)} y={y(0) + 27} textAnchor="middle" fontSize={11} fill="var(--text-2)">Model said (probability of profit)</text>
        <text transform={`translate(11 ${y(0.5)}) rotate(-90)`} textAnchor="middle" fontSize={11} fill="var(--text-2)">Actually profited</text>
        {/* perfect calibration */}
        <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="var(--muted)" strokeDasharray="4 4" />
        <text x={x(0.97)} y={y(0.97) + 14} textAnchor="end" fontSize={10} fill="var(--muted)">perfectly calibrated</text>
        {/* overconfidence region label */}
        <text x={x(0.97)} y={y(0.06)} textAnchor="end" fontSize={10} fill="var(--muted)" opacity={0.8}>below line = overconfident</text>
        {/* CI whiskers */}
        {filled.map((b) => (
          <line key={`ci${b.lo}`} x1={x(b.meanPredicted!)} x2={x(b.meanPredicted!)} y1={y(b.ci!.lo)} y2={y(b.ci!.hi)} stroke="var(--pos)" strokeWidth={2} opacity={0.35} strokeLinecap="round" />
        ))}
        {/* connecting line */}
        <polyline
          points={filled.map((b) => `${x(b.meanPredicted!)},${y(b.observed!)}`).join(' ')}
          fill="none"
          stroke="var(--pos)"
          strokeWidth={2}
        />
        {filled.map((b) => {
          const cx = x(b.meanPredicted!);
          const cy = y(b.observed!);
          return (
            <g key={b.lo}>
              <circle cx={cx} cy={cy} r={5} fill="var(--pos)" stroke="var(--panel)" strokeWidth={2} />
              <text x={cx > size - 50 ? cx - 8 : cx + 8} y={cy - 6} textAnchor={cx > size - 50 ? 'end' : 'start'} fontSize={10} fill="var(--text-2)" className="font-mono">n={b.n}</text>
              <circle
                cx={cx}
                cy={cy}
                r={14}
                fill="transparent"
                onMouseEnter={() =>
                  setTip({
                    x: cx,
                    y: cy,
                    content: (
                      <span>
                        Said {pct(b.lo)}–{pct(b.hi)} (avg <span className="num">{pct(b.meanPredicted!)}</span>)
                        <br />
                        <span className="num">{b.profited}</span> of <span className="num">{b.n}</span> profited (<span className="num">{pct(b.observed!)}</span>)
                        <br />
                        <span className="text-muted">95% CI {pct(b.ci!.lo)}–{pct(b.ci!.hi)}</span>
                      </span>
                    ),
                  })
                }
              />
            </g>
          );
        })}
        {/* sharpness histogram: how many predictions per bucket */}
        <text x={m.l - 6} y={histTop + 10} textAnchor="end" fontSize={10} fill="var(--muted)">n</text>
        {buckets.map((b) => {
          const bw = (b.hi - b.lo) * plot - 2;
          const h = (b.n / maxN) * (histH - 14);
          return (
            <g key={`h${b.lo}`}>
              <rect x={x(b.lo) + 1} y={histTop + (histH - 14) - h + 4} width={bw} height={h} rx={2} fill="var(--text-2)" opacity={0.45} />
              <text x={x(b.lo) + bw / 2 + 1} y={histTop + histH} textAnchor="middle" fontSize={10} fill="var(--muted)" className="font-mono">{b.n}</text>
            </g>
          );
        })}
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Listing evidence: every price signal for one listing on one axis
// ---------------------------------------------------------------------------

export interface ListingEvidence {
  price: number;
  grade: string | null;
  recommendedLow: number | null;
  recommendedHigh: number | null;
  recommendedPrice: number | null;
  confidence: Confidence | null;
  /** The platform estimate for this listing's grade. */
  estimate: number | null;
  /** Estimates for other grades, for context. */
  otherEstimates: readonly { label: string; price: number }[];
  lowest: { price: number; conditionKnown: boolean } | null;
  ownSales: readonly { price: number; date: string; label: string }[];
  breakEven: number | null;
}

export function ListingEvidenceChart({ e }: { e: ListingEvidence }) {
  const [ref, width] = useWidth<HTMLDivElement>(560);
  const [tip, setTip] = useState<Tip | null>(null);
  const labelW = Math.min(190, width * 0.38);
  const rowH = 26;
  const top = 20;
  const rows = ['Recommended range', 'Discogs estimate', 'Lowest listed', 'Your past sales'];
  const plotH = rows.length * rowH;
  const height = top + plotH + 40;
  const values = [
    e.price, e.recommendedLow, e.recommendedHigh, e.estimate, e.lowest?.price, e.breakEven,
    ...e.otherEstimates.map((o) => o.price), ...e.ownSales.map((s) => s.price),
  ].filter((v): v is number => typeof v === 'number' && v > 0);
  const lo = Math.min(...values) * 0.88;
  const hi = Math.max(...values) * 1.08;
  const padR = 78; // room for the range's right-hand label
  const x = (v: number) => labelW + ((v - lo) / (hi - lo || 1)) * (width - labelW - padR);
  const rowY = (i: number) => top + i * rowH + rowH / 2;
  const ticks = niceTicks(lo, hi, Math.max(3, Math.floor((width - labelW) / 80)));
  const hover = (cx: number, cy: number, content: ReactNode) => (
    <circle cx={cx} cy={cy} r={10} fill="transparent" onMouseEnter={() => setTip({ x: cx, y: cy - 4, content })} />
  );

  return (
    <div ref={ref} className="relative" onMouseLeave={() => setTip(null)}>
      <svg width={width} height={height} role="img" aria-label="Your price against the recommended range, Discogs' estimate, the lowest listing and your past sales">
        {e.recommendedLow !== null && e.recommendedHigh !== null && (
          <rect x={x(e.recommendedLow)} y={top} width={x(e.recommendedHigh) - x(e.recommendedLow)} height={plotH} fill="var(--text)" opacity={0.06} />
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={top} y2={top + plotH} stroke="var(--border)" strokeWidth={1} />
            <text x={x(t)} y={top + plotH + 14} textAnchor="middle" fontSize={10} fill="var(--muted)" className="font-mono">{usd(t, { whole: true })}</text>
          </g>
        ))}
        {rows.map((r, i) => (
          <g key={r}>
            <line x1={labelW} x2={width - padR} y1={rowY(i)} y2={rowY(i)} stroke="var(--border)" strokeWidth={1} strokeDasharray="1 3" />
            <text x={0} y={rowY(i) + 4} fontSize={11} fill={i === 0 ? 'var(--text)' : 'var(--text-2)'} fontWeight={i === 0 ? 600 : 400}>
              {i === 1 && e.grade ? `Discogs estimate · ${e.grade}` : i === 2 && e.lowest && !e.lowest.conditionKnown ? 'Lowest listed (any grade)' : r}
            </text>
          </g>
        ))}
        {/* row 0: recommended range + the price an approval would set */}
        {e.recommendedLow !== null && e.recommendedHigh !== null ? (
          <g>
            <line x1={x(e.recommendedLow)} x2={x(e.recommendedHigh)} y1={rowY(0)} y2={rowY(0)} stroke="var(--text)" strokeWidth={6} strokeLinecap="round" opacity={0.85} />
            <text x={x(e.recommendedLow) - 4} y={rowY(0) + 4} textAnchor="end" fontSize={10} fill="var(--text-2)" className="font-mono">{usd(e.recommendedLow, { whole: true })}</text>
            <text x={x(e.recommendedHigh) + 4} y={rowY(0) + 4} fontSize={10} fill="var(--text-2)" className="font-mono">{usd(e.recommendedHigh, { whole: true })}{e.confidence ? ` · ${e.confidence}` : ''}</text>
            {e.recommendedPrice !== null && (
              <g>
                <line x1={x(e.recommendedPrice)} x2={x(e.recommendedPrice)} y1={rowY(0) - 8} y2={rowY(0) + 8} stroke="var(--pos)" strokeWidth={2.5} />
                {hover(x(e.recommendedPrice), rowY(0), <span><span className="num">{usd(e.recommendedPrice)}</span> · the price an approved reprice would set</span>)}
              </g>
            )}
          </g>
        ) : (
          <text x={labelW + 4} y={rowY(0) + 4} fontSize={11} fill="var(--muted)">no range: not enough data</text>
        )}
        {/* row 1: estimates */}
        {e.otherEstimates.map((o) => (
          <g key={o.label} opacity={0.45}>
            <EvidenceMark kind="suggested" cx={x(o.price)} cy={rowY(1)} color="var(--text-2)" />
            {hover(x(o.price), rowY(1), <span><span className="num">{usd(o.price)}</span> · Discogs estimate for {o.label} (not a sale price)</span>)}
          </g>
        ))}
        {e.estimate !== null ? (
          <g>
            <EvidenceMark kind="suggested" cx={x(e.estimate)} cy={rowY(1)} color="var(--text)" />
            {hover(x(e.estimate), rowY(1), <span><span className="num">{usd(e.estimate)}</span> · Discogs estimate for your grade. An estimate from its sales history, not a sale price.</span>)}
          </g>
        ) : (
          <text x={labelW + 4} y={rowY(1) + 4} fontSize={11} fill="var(--muted)">none for your grade</text>
        )}
        {/* row 2: lowest listed */}
        {e.lowest ? (
          <g>
            <EvidenceMark kind="asking" cx={x(e.lowest.price)} cy={rowY(2)} color="var(--text-2)" />
            {hover(x(e.lowest.price), rowY(2), <span><span className="num">{usd(e.lowest.price)}</span> · lowest asking price{e.lowest.conditionKnown ? '' : '. Condition unknown: may be a worse copy'}</span>)}
          </g>
        ) : (
          <text x={labelW + 4} y={rowY(2) + 4} fontSize={11} fill="var(--muted)">nobody else has it for sale</text>
        )}
        {/* row 3: own sales */}
        {e.ownSales.length ? e.ownSales.map((s, i) => (
          <g key={i}>
            <EvidenceMark kind="sold" cx={x(s.price)} cy={rowY(3)} color="var(--text)" />
            {hover(x(s.price), rowY(3), <span><span className="num">{usd(s.price)}</span> · you sold it {isoDay(s.date)}{s.label ? ` · ${s.label}` : ''}</span>)}
          </g>
        )) : (
          <text x={labelW + 4} y={rowY(3) + 4} fontSize={11} fill="var(--muted)">none yet</text>
        )}
        {/* reference lines on top: your price, break-even */}
        {e.breakEven !== null && (
          <g>
            <line x1={x(e.breakEven)} x2={x(e.breakEven)} y1={top} y2={top + plotH + 18} stroke="var(--muted)" strokeWidth={1} strokeDasharray="2 2" />
            <text x={x(e.breakEven)} y={top + plotH + 30} textAnchor="middle" fontSize={10} fill="var(--muted)">break-even {usd(e.breakEven, { whole: true })}</text>
          </g>
        )}
        <line x1={x(e.price)} x2={x(e.price)} y1={top - 4} y2={top + plotH} stroke="var(--text)" strokeWidth={1.5} strokeDasharray="4 3" />
        <text x={x(e.price)} y={top - 8} textAnchor="middle" fontSize={10} fill="var(--text)" fontWeight={600}>your price {usd(e.price)}</text>
      </svg>
      <Tooltip tip={tip} />
      <div className="mt-1 flex flex-wrap gap-4 text-[11px] text-ink-2">
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><rect x="1.5" y="1.5" width="7" height="7" transform="rotate(45 5 5)" fill="var(--text-2)" /></svg> Discogs estimate (not a sale)</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="3.5" fill="none" stroke="var(--text-2)" strokeWidth="1.5" /></svg> asking price</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="4" fill="var(--text-2)" /></svg> your sale</span>
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-3 w-[3px] bg-pos" /> recommended price</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-3 bg-ink/15" /> recommended 80% range</span>
      </div>
    </div>
  );
}
