import type { SpanRow } from '@obsurve/core';
import { ms } from '../format';

const MAX_ROWS = 300;
const MAX_INDENT = 14;

const CATEGORY_TONES = new Map([['redis', 'redis'], ['http', 'http'], ['rpc', 'http'], ['messaging', 'messaging'], ['llm', 'llm'], ['internal', 'internal']]);
/** Database systems vary (postgresql, mysql, mongodb, ...): any category we don't know is drawn as a database. */
export const categoryTone = (category: string): string => CATEGORY_TONES.get(category) ?? 'db';

/** The comparison's op key for a span (see buildProfile in core): finding ops use the same names. */
const opKey = (s: SpanRow, entry: SpanRow) =>
  s === entry ? `self:${entry.endpoint ?? entry.name}` : s.service !== entry.service ? `${s.service} › ${s.name}` : s.name;

/** The request's entry span and its subtree in start order, iteratively (untrusted parent links may cycle). */
function layout(spans: SpanRow[], service: string, endpoint: string) {
  const entry = spans.find((s) => s.isEntry && s.service === service && (s.endpoint ?? s.name) === endpoint)
    ?? spans.find((s) => s.isEntry && s.service === service);
  if (!entry) return { entry, rows: [], total: 0 };
  const kids = new Map<string, SpanRow[]>();
  for (const s of spans) {
    if (!s.parentSpanId || s.parentSpanId === s.spanId) continue;
    (kids.get(s.parentSpanId) ?? kids.set(s.parentSpanId, []).get(s.parentSpanId)!).push(s);
  }
  const rows: Array<{ s: SpanRow; depth: number }> = [];
  const seen = new Set([entry.spanId]);
  const stack = [{ s: entry, depth: 0 }];
  let total = 0;
  while (stack.length) {
    const { s, depth } = stack.pop()!;
    total++;
    if (rows.length < MAX_ROWS) rows.push({ s, depth });
    const ch = [...(kids.get(s.spanId) ?? [])].sort((a, b) => b.startMs - a.startMs); // reversed: the stack pops earliest first
    for (const c of ch) if (!seen.has(c.spanId)) { seen.add(c.spanId); stack.push({ s: c, depth: depth + 1 }); }
  }
  return { entry, rows, total };
}

interface Props {
  spans: SpanRow[]; service: string; endpoint: string;
  /** ms that 100% of the track represents; shared by both sides so lengths compare directly */
  scaleMs: number;
  highlight: Set<string>;
  label: string;
  side?: 'base' | 'cand';
}

export default function Waterfall({ spans, service, endpoint, scaleMs, highlight, label, side = 'cand' }: Props) {
  const { entry, rows, total } = layout(spans, service, endpoint);
  if (!entry) return <div className={`waterfall ${side}`}><p className="muted">No spans were kept for this request.</p></div>;
  const scale = Math.max(scaleMs, entry.durationMs, 1);
  const pctOf = (v: number) => Math.min(100, Math.max(0, (v / scale) * 100));

  return (
    <div className={`waterfall ${side}`}>
      <div className="wf-head">
        <span className={`version-chip ${side}`}>{label}</span>
        <span className="num">{ms(entry.durationMs)}</span>
        <span className="muted">{total} span{total === 1 ? '' : 's'}</span>
      </div>
      <ol className="wf-rows">
        {rows.map(({ s, depth }) => {
          const hit = highlight.has(opKey(s, entry));
          const left = pctOf(s.startMs - entry.startMs);
          return (
            <li key={s.spanId} className={`wf-row${hit ? ' hit' : ''}${s.isError ? ' err' : ''}`}
              title={`${s.name} · ${s.service} · ${s.category} · ${ms(s.durationMs)} at +${ms(s.startMs - entry.startMs)}`}>
              <span className="wf-name" style={{ paddingLeft: `${Math.min(depth, MAX_INDENT) * 12}px` }}>
                {hit && <span className="hit-mark" role="img" aria-label="finding">◆</span>}
                {s.name}
              </span>
              <span className="wf-track" aria-hidden="true">
                <span className={`wf-bar t-${categoryTone(s.category)}`}
                  style={{ left: `${left}%`, width: `${Math.min(100 - left, pctOf(s.durationMs))}%` }} />
              </span>
              <span className="wf-dur num">{ms(s.durationMs)}</span>
            </li>
          );
        })}
      </ol>
      {total > rows.length && <p className="wf-more">+{total - rows.length} more spans</p>}
    </div>
  );
}
