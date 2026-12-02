import { useEffect, useId, useState, type ReactNode } from 'react';
import type { CheckStatus, IncidentStatus, Incident, Verdict } from '@obsurve/core';

type Tone = 'bad' | 'good' | 'info' | 'warn' | 'muted';

/** A label chip. With a glyph it stays neutral and only the glyph takes the tone, the way an issue tracker draws status. */
export const Badge = ({ tone, dot, glyph, children }: { tone: Tone; dot?: boolean; glyph?: ReactNode; children: ReactNode }) =>
  <span className={`badge tone-${tone}${dot ? ' dot' : ''}${glyph ? ' glyphed' : ''}`}>{glyph}{children}</span>;

/** 12 px stroke icons; decorative, so the text beside one must carry its meaning. */
export const ICON = { check: 'M2.5 6.5 5 9l4.5-5.5', cross: 'M3.5 3.5l5 5m0-5-5 5', dash: 'M3.5 6h5' };
export const Icon = ({ d }: { d: string }) =>
  <svg className="icon" viewBox="0 0 12 12" aria-hidden="true"><path d={d} /></svg>;

/** 16 px navigation and control glyphs, same stroke family as Icon. */
export const GLYPH = {
  overview: 'M2.75 2.75h4v4h-4zM9.25 2.75h4v4h-4zM2.75 9.25h4v4h-4zM9.25 9.25h4v4h-4z',
  incidents: 'M8 2.25 14 13H2zM8 6.5v3M8 11.25v.25',
  deploys: 'M8 13V3.5M4.25 7.25 8 3.5l3.75 3.75M3 13.25h10',
  traces: 'M1.75 8h2.75l2-4.75 3 9.5 2-4.75h2.75',
  firewall: 'M8 1.75 13 3.6v3.9c0 3-2.1 5.3-5 6.6-2.9-1.3-5-3.6-5-6.6V3.6z',
  help: 'M8 14.25a6.25 6.25 0 1 0 0-12.5 6.25 6.25 0 0 0 0 12.5zM6.25 6.4a1.85 1.85 0 0 1 3.55.7c0 1.25-1.8 1.55-1.8 2.65M8 11.4v.1',
  menu: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11',
  close: 'M4 4l8 8M12 4l-8 8',
  moon: 'M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z',
  sun: 'M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1',
};
export const Glyph = ({ d }: { d: string }) =>
  <svg className="glyph" viewBox="0 0 16 16" aria-hidden="true"><path d={d} /></svg>;

/** 14 px state marks: a ring for open, a filled check for done, signal bars for severity. Always next to their word. */
const Mark = ({ children }: { children: ReactNode }) =>
  <svg className="mark" viewBox="0 0 14 14" aria-hidden="true">{children}</svg>;
const RING = <><circle className="m-ring" cx="7" cy="7" r="5.25" /><path className="m-fill" d="M7 3.5a3.5 3.5 0 0 1 0 7z" /></>;
const CHECKED = <><circle className="m-fill" cx="7" cy="7" r="6" /><path className="m-knock" d="M4.4 7.2 6.1 8.9 9.6 5.2" /></>;
const RETURNED = <><circle className="m-fill" cx="7" cy="7" r="6" /><path className="m-knock" d="M9.4 9.4V7.6c0-.9-.7-1.6-1.6-1.6H4.6M6.3 4.3 4.5 6l1.8 1.7" /></>;
const RISING = <path className="m-line" d="M1.75 10.5 5.5 6.75l2 2 4.75-4.75M9.25 4h3v3" />;
const WATCH = <circle className="m-ring m-dash" cx="7" cy="7" r="5.25" />;
const bars = (n: number) => [[1.5, 8, 4.5], [5.7, 5, 7.5], [9.9, 2, 10.5]].map(([x, y, h], i) =>
  <rect key={i} className={i < n ? 'm-fill' : 'm-dim'} x={x} y={y} width="2.6" height={h} rx="0.6" />);
const URGENT = <><rect className="m-fill" x="1" y="1" width="12" height="12" rx="3" /><path className="m-knock" d="M7 4v3.5M7 9.9v.1" /></>;
const LOOP = <path className="m-line" d="M11.6 7.4A4.6 4.6 0 1 1 10.2 3.7M11.4 1.9v2.5H8.9" />;

/** Severity for warnings outside incidents (Agent traces, Firewall), drawn with the same marks as incident severity. */
const LEVEL = new Map<string, [Tone, ReactNode]>([
  ['critical', ['bad', URGENT]], ['unbounded', ['bad', URGENT]], ['warning', ['warn', bars(3)]], ['high', ['warn', bars(3)]],
  ['medium', ['muted', bars(2)]], ['low', ['good', bars(1)]], ['loop', ['bad', LOOP]],
]);
export const LevelBadge = ({ level, children }: { level: string; children: ReactNode }) => {
  const [tone, mark] = LEVEL.get(level) ?? ['muted', bars(1)];
  return <Badge tone={tone} glyph={<Mark>{mark}</Mark>}>{children}</Badge>;
};

// Maps, not object literals: these are indexed by values that arrive over the API.
const VERDICT = new Map<Verdict, [Tone, ReactNode]>([['regressed', ['bad', RISING]], ['healthy', ['good', CHECKED]], ['watching', ['muted', WATCH]]]);
export const VerdictBadge = ({ verdict }: { verdict: Verdict }) => {
  const [tone, mark] = VERDICT.get(verdict) ?? ['muted', WATCH];
  return <span className={verdict === 'watching' ? 'watching' : undefined}><Badge tone={tone} glyph={<Mark>{mark}</Mark>}>{verdict}</Badge></span>;
};

/**
 * A version with no baseline is never compared, so it gets no verdict rather than an endless "watching"; nor does one
 * whose 24 h watch ended before any endpoint had enough traffic to judge (only a live watch pulses).
 */
export const DeployVerdict = ({ deploy }: { deploy: { verdict: Verdict; baselineVersion: string | null; firstSeenMs: number } }) =>
  !deploy.baselineVersion ? <Badge tone="muted">first version</Badge>
    : deploy.verdict === 'watching' && Date.now() - deploy.firstSeenMs >= 86_400_000
      ? <span title="Watched for 24 hours without enough traffic on any endpoint to judge"><Badge tone="muted">not judged</Badge></span>
      : <VerdictBadge verdict={deploy.verdict} />;

const STATUS = new Map<IncidentStatus, [Tone, string, ReactNode]>([
  ['open', ['bad', 'Open', RING]], ['fixed', ['good', 'Fixed', CHECKED]], ['rolled_back', ['info', 'Rolled back', RETURNED]],
]);
export const StatusBadge = ({ status }: { status: IncidentStatus }) => {
  const [tone, text, mark] = STATUS.get(status) ?? ['muted', String(status), RING];
  return <Badge tone={tone} glyph={<Mark>{mark}</Mark>}>{text}</Badge>;
};

const SEVERITY = new Map<Incident['severity'], [Tone, ReactNode]>([['critical', ['bad', URGENT]], ['high', ['warn', bars(3)]], ['medium', ['muted', bars(2)]]]);
export const SeverityBadge = ({ severity }: { severity: Incident['severity'] }) => {
  const [tone, mark] = SEVERITY.get(severity) ?? ['muted', bars(1)];
  return <Badge tone={tone} glyph={<Mark>{mark}</Mark>}>{severity}</Badge>;
};

const CHECK = new Map<CheckStatus, [Tone, string]>([['regressed', ['bad', 'regressed']], ['healthy', ['good', 'healthy']], ['insufficient_data', ['muted', 'collecting']]]);
export const checkTone = (s: CheckStatus): [Tone, string] => CHECK.get(s) ?? ['muted', String(s)];

/** A titled card that screen readers list as a landmark region. */
export function Panel({ title, sub, children, className = '' }: { title: string; sub?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section className={`panel ${className}`} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {sub && <p className="sub">{sub}</p>}
      {children}
    </section>
  );
}

/** Shown beside data that is still on screen after a refresh failed. */
export const Stale = ({ error }: { error?: string }) =>
  error ? <span className="stale" role="status">Refresh failed ({error}), showing the last data.</span> : null;

/** Loading / error placeholder for a page whose data hasn't arrived. */
export const PageState = ({ error, what }: { error?: string; what: string }) =>
  error
    ? <div className="state state-error" role="alert"><b>Couldn't load {what}.</b> <span>{error}</span></div>
    : <div className="state" role="status"><span className="spinner" aria-hidden="true" />Loading {what}…</div>;

type Theme = 'light' | 'dark';
export const THEME_KEY = 'obsurve-theme';
const systemTheme = (): Theme => (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const storedTheme = (): Theme | null => {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'light' || t === 'dark' ? t : null;
  } catch {
    return null; // storage can be blocked; the system setting still applies
  }
};

/**
 * Light/dark switch. index.html sets data-theme before first paint (stored choice, else the system setting); this
 * keeps following the system until the user picks, then remembers the pick.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'));
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const follow = () => { if (!storedTheme()) setTheme(systemTheme()); };
    mq?.addEventListener?.('change', follow);
    return () => mq?.removeEventListener?.('change', follow);
  }, []);
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  const pick = () => {
    try { localStorage.setItem(THEME_KEY, next); } catch { /* not persisted; still switch */ }
    setTheme(next);
  };
  return (
    <button type="button" className="theme-toggle" onClick={pick} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      <Glyph d={theme === 'dark' ? GLYPH.sun : GLYPH.moon} />
    </button>
  );
}
