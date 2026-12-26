// Decides which links a crawl follows.
const TRACKING = /^(utm_\w+|fbclid|gclid|msclkid|mc_[ce]id|_ga)$/;
const FILES = /\.(pdf|zip|gz|tgz|rar|7z|dmg|exe|msi|apk|iso|jpe?g|png|gif|webp|avif|svg|ico|mp[34]|m4[av]|webm|mov|wav|ogg|css|js|json|xml|rss|atom|txt|csv|docx?|xlsx?|pptx?)$/i;
// Following these on a signed-in site would end the session.
const SIGN_OUT = /(log|sign)[-_]?(out|off)\b/i;
// Links that change something when opened. Crawls use the visitor's session, so these could act on their account.
const VERBS = 'delete|remove|destroy|unsubscribe|deactivate|revoke|add-to-cart';
const ACTION_PATH = new RegExp(`/(?:(?:${VERBS})(?:\\.\\w+)?(?:/|$)|(?:cart|basket)/add(?:/|$))`, 'i');
const ACTION_QUERY = new RegExp(`[?&](?:(?:action|do|op|cmd)=(?:${VERBS})\\b|add-to-cart=|_wpnonce=)`, 'i');

/** The address to open: without its fragment and tracking parameters. */
export function cleanUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    for (const name of [...parsed.searchParams.keys()]) if (TRACKING.test(name)) parsed.searchParams.delete(name);
    return parsed.href;
  } catch {
    return null;
  }
}

/** Identifies a page: like cleanUrl, but /docs and /docs/ are the same page. */
export function normalizeUrl(url) {
  const cleaned = cleanUrl(url);
  if (!cleaned) return null;
  const parsed = new URL(cleaned);
  if (parsed.pathname !== '/') parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  return parsed.href;
}

const siteOf = (url) => new URL(url).host.replace(/^www\./, '');

// "/docs/*" matches from the start of the path; "*" matches anything.
function globs(patterns = []) {
  return patterns.map((pattern) => new RegExp(`^${pattern.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i'));
}

function regexes(patterns = []) {
  return patterns.flatMap((pattern) => {
    try {
      return [new RegExp(pattern, 'i')];
    } catch {
      return [];
    }
  });
}

export function createRules({ startUrl, include, exclude, denylist, robots }) {
  const site = siteOf(startUrl);
  const start = normalizeUrl(startUrl);
  const included = globs(include);
  const excluded = globs(exclude);
  const blocked = regexes(denylist);
  // "/search" covers /search?q=x, and a pattern can also name the query.
  const matches = (patterns, { pathname, search }) => patterns.some((r) => r.test(pathname) || r.test(pathname + search));
  return function allows(url) {
    const parsed = new URL(url);
    const path = parsed.pathname + parsed.search;
    return /^https?:$/.test(parsed.protocol)
      && siteOf(url) === site
      && !FILES.test(parsed.pathname)
      && !SIGN_OUT.test(path)
      && !ACTION_PATH.test(parsed.pathname)
      && !ACTION_QUERY.test(parsed.search)
      && (!included.length || normalizeUrl(url) === start || matches(included, parsed))
      && !matches(excluded, parsed)
      && !blocked.some((r) => r.test(url))
      && (!robots || robots.allows(path));
  };
}

/** Parses robots.txt for SnapSite, falling back to the "*" group. */
export function parseRobots(text) {
  const groups = [];
  let group = null;
  let readingAgents = false;
  for (const line of text.split(/\r?\n/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    const name = field.toLowerCase();
    if (name === 'user-agent') {
      if (!readingAgents) groups.push(group = { agents: [], rules: [], delay: 0 });
      group.agents.push(value.trim().toLowerCase());
      readingAgents = true;
      continue;
    }
    readingAgents = false;
    if (!group) continue;
    if ((name === 'allow' || name === 'disallow') && value.trim()) group.rules.push({ allow: name === 'allow', pattern: value.trim() });
    if (name === 'crawl-delay') group.delay = Number(value) || 0;
  }
  const chosen = groups.filter((g) => g.agents.includes('snapsite'));
  const active = chosen.length ? chosen : groups.filter((g) => g.agents.includes('*'));
  const rules = active.flatMap((g) => g.rules).map(({ allow, pattern }) => ({
    allow,
    length: pattern.length,
    regex: new RegExp(`^${pattern.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$(?!$)/g, '\\$')}`),
  }));
  return {
    delayMs: Math.min(10, Math.max(0, ...active.map((g) => g.delay))) * 1000,
    allows(path) {
      let best = { allow: true, length: -1 };
      for (const rule of rules) {
        if (rule.regex.test(path) && (rule.length > best.length || (rule.length === best.length && rule.allow))) best = rule;
      }
      return best.allow;
    },
  };
}
