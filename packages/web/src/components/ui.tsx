import { useId, type ReactNode } from 'react';
import type { CheckStatus, IncidentStatus, Incident, Verdict } from '@obsurve/core';

type Tone = 'bad' | 'bad-solid' | 'good' | 'info' | 'warn' | 'muted';

export const Badge = ({ tone, dot, children }: { tone: Tone; dot?: boolean; children: ReactNode }) =>
  <span className={`badge tone-${tone}${dot ? ' dot' : ''}`}>{children}</span>;

/** 12 px stroke icons; decorative, so the text beside one must carry its meaning. */
export const ICON = { check: 'M2.5 6.5 5 9l4.5-5.5', cross: 'M3.5 3.5l5 5m0-5-5 5', dash: 'M3.5 6h5' };
export const Icon = ({ d }: { d: string }) =>
  <svg className="icon" viewBox="0 0 12 12" aria-hidden="true"><path d={d} /></svg>;

// Maps, not object literals: these are indexed by values that arrive over the API.
const VERDICT = new Map<Verdict, Tone>([['regressed', 'bad'], ['healthy', 'good'], ['watching', 'muted']]);
export const VerdictBadge = ({ verdict }: { verdict: Verdict }) =>
  <span className={verdict === 'watching' ? 'watching' : undefined}><Badge tone={VERDICT.get(verdict) ?? 'muted'} dot>{verdict}</Badge></span>;

/**
 * A version with no baseline is never compared, so it gets no verdict rather than an endless "watching"; nor does one
 * whose 24 h watch ended before any endpoint had enough traffic to judge (only a live watch pulses).
 */
export const DeployVerdict = ({ deploy }: { deploy: { verdict: Verdict; baselineVersion: string | null; firstSeenMs: number } }) =>
  !deploy.baselineVersion ? <Badge tone="muted">first version</Badge>
    : deploy.verdict === 'watching' && Date.now() - deploy.firstSeenMs >= 86_400_000
      ? <span title="Watched for 24 hours without enough traffic on any endpoint to judge"><Badge tone="muted">not judged</Badge></span>
      : <VerdictBadge verdict={deploy.verdict} />;

const STATUS = new Map<IncidentStatus, [Tone, string]>([['open', ['bad', 'Open']], ['fixed', ['good', 'Fixed']], ['rolled_back', ['info', 'Rolled back']]]);
export const StatusBadge = ({ status }: { status: IncidentStatus }) => {
  const [tone, text] = STATUS.get(status) ?? ['muted', String(status)];
  return <Badge tone={tone} dot>{text}</Badge>;
};

const SEVERITY = new Map<Incident['severity'], Tone>([['critical', 'bad-solid'], ['high', 'bad'], ['medium', 'muted']]);
export const SeverityBadge = ({ severity }: { severity: Incident['severity'] }) =>
  <Badge tone={SEVERITY.get(severity) ?? 'muted'}>{severity}</Badge>;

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
