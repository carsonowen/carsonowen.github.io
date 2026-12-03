/**
 * robots.txt, per RFC 9309: groups by user-agent, Allow/Disallow with `*` and
 * `$`, longest match wins, Allow wins a tie. Crawl-delay isn't in the RFC but
 * is honoured when present (as an extra floor between requests). Pure.
 */

export interface RobotsRule {
  readonly allow: boolean;
  readonly pattern: string;
}

interface Group {
  agents: string[];
  rules: RobotsRule[];
  crawlDelaySec: number | null;
}

export interface Robots {
  readonly groups: readonly Group[];
}

export function parseRobots(text: string): Robots {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelaySec: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      // An empty Disallow means "allow everything": no rule.
      if (value) current.rules.push({ allow: key === 'allow', pattern: value });
    } else if (key === 'crawl-delay') {
      const n = Number.parseFloat(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelaySec = n;
    }
  }
  return { groups };
}

/** The groups that apply to `token` (e.g. "FlipScoreBeta"): its own, else `*`. */
function groupsFor(robots: Robots, token: string): Group[] {
  const t = token.toLowerCase();
  const own = robots.groups.filter((g) => g.agents.some((a) => a !== '*' && t.includes(a)));
  return own.length ? own : robots.groups.filter((g) => g.agents.includes('*'));
}

function patternToRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

export interface RobotsVerdict {
  readonly allowed: boolean;
  /** The rule that decided it, e.g. "Disallow: /*.json". Null = no rule matched. */
  readonly rule: string | null;
  readonly crawlDelaySec: number | null;
}

/** May `token` fetch `pathWithQuery` (e.g. "/products.json?limit=250&page=1")? */
export function robotsAllows(robots: Robots, token: string, pathWithQuery: string): RobotsVerdict {
  const groups = groupsFor(robots, token);
  const rules = groups.flatMap((g) => g.rules);
  const crawlDelaySec = groups.map((g) => g.crawlDelaySec).find((d): d is number => d !== null) ?? null;
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (!patternToRegex(r.pattern).test(pathWithQuery)) continue;
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow && !best.allow)) {
      best = r;
    }
  }
  return {
    allowed: best ? best.allow : true,
    rule: best ? `${best.allow ? 'Allow' : 'Disallow'}: ${best.pattern}` : null,
    crawlDelaySec,
  };
}
