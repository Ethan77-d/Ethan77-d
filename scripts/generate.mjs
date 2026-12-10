#!/usr/bin/env node
/**
 * Profile README generator — zero dependencies, Node >= 20.
 *
 * Reads profile.config.json + live public GitHub data, then writes
 *   assets/header-{dark,light}.svg        terminal hero ("npx vitest run")
 *   assets/stats-{dark,light}.svg         neofetch-style stats card
 *   assets/activity-{dark,light}.svg      contribution heatmap
 *   assets/repo-<name>-{dark,light}.svg   featured project cards
 *   assets/footer-{dark,light}.svg
 * and refreshes the <!-- FEATURED --> / <!-- STARRED --> blocks in README.md.
 *
 * Usage:  GITHUB_TOKEN=$(gh auth token) node scripts/generate.mjs
 * Only public data is queried, so a personal token and the Actions
 * GITHUB_TOKEN produce the same result.
 */
import { readFile, writeFile, readdir, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'assets');
const README = path.join(ROOT, 'README.md');
const config = JSON.parse(await readFile(path.join(ROOT, 'profile.config.json'), 'utf8'));
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!TOKEN) {
  console.error('GITHUB_TOKEN is required, e.g.  GITHUB_TOKEN=$(gh auth token) node scripts/generate.mjs');
  process.exit(1);
}

/* ───────────────────────────── themes ───────────────────────────── */

const THEMES = {
  dark: {
    bg: '#0d1117', bar: '#161b22', line: '#30363d',
    strong: '#f0f6fc', text: '#e6edf3', muted: '#8b949e', dim: '#6e7681', faint: '#21262d',
    green: '#3fb950', greenHi: '#7ee787', cyan: '#79c0ff', blue: '#58a6ff',
    purple: '#d2a8ff', yellow: '#e3b341', orange: '#ffa657', red: '#ff7b72',
    pillText: '#0d1117', dot: '#f0f6fc', dotOpacity: 0.07,
    liquidTop: '#56d364', liquidBottom: '#1f6feb', glow: '#3fb950', highlight: '#ffffff',
    heat: ['#161b22', '#0e4429', '#006d32', '#26a641', '#39d353'], heatStroke: '#f0f6fc', heatStrokeOpacity: 0.05,
  },
  light: {
    bg: '#ffffff', bar: '#f6f8fa', line: '#d0d7de',
    strong: '#1f2328', text: '#1f2328', muted: '#59636e', dim: '#8c959f', faint: '#eaeef2',
    green: '#1a7f37', greenHi: '#2da44e', cyan: '#0969da', blue: '#0969da',
    purple: '#8250df', yellow: '#9a6700', orange: '#bc4c00', red: '#cf222e',
    pillText: '#ffffff', dot: '#1f2328', dotOpacity: 0.08,
    liquidTop: '#4ac26b', liquidBottom: '#218bff', glow: '#2da44e', highlight: '#ffffff',
    heat: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'], heatStroke: '#1f2328', heatStrokeOpacity: 0.06,
  },
};

const FONT = `ui-monospace, "JetBrains Mono", "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", monospace`;
const LIGHTS = ['#ff5f57', '#febc2e', '#28c840'];

/* ───────────────────────────── helpers ───────────────────────────── */

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const isWide = (cp) =>
  (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) || cp >= 0x20000;
const EMOJI = /\p{Extended_Pictographic}/u;

/** Approximate rendered width (in px) for a monospace stack with CJK fallback. */
function textWidth(str, size) {
  let em = 0;
  for (const ch of String(str)) {
    const cp = ch.codePointAt(0);
    if (cp === 0xfe0f || cp === 0x200d) continue;
    em += EMOJI.test(ch) ? 1.15 : isWide(cp) ? 1 : 0.6;
  }
  return em * size;
}

function ellipsize(str, size, maxWidth) {
  if (textWidth(str, size) <= maxWidth) return str;
  const chars = [...str];
  while (chars.length && textWidth(chars.join('') + '…', size) > maxWidth) chars.pop();
  return chars.join('').trimEnd() + '…';
}

/** Greedy word wrap: Latin words stay whole, CJK breaks per character. */
function wrap(str, size, maxWidth, maxLines) {
  const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
  const raw = String(str).match(new RegExp(`[${CJK}]|[^\\s${CJK}]+|\\s+`, 'gu')) || [];
  const tokens = raw.flatMap((t) => (textWidth(t, size) > maxWidth ? [...t] : [t]));
  const lines = [];
  let line = '';
  for (const tok of tokens) {
    // CJK closing punctuation may hang past the edge rather than start a new line
    if (!line.trim() || textWidth((line + tok).trimEnd(), size) <= maxWidth || /^[，。、：；！？）》」』】〉]$/u.test(tok)) line += tok;
    else { lines.push(line.trimEnd()); line = tok.trimStart(); }
  }
  if (line.trim()) lines.push(line.trimEnd());
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = ellipsize(lines[maxLines - 1] + '……', size, maxWidth);
  }
  return lines;
}

const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}m` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n)).replace('.0', '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const slug = (s) => s.replace(/[^A-Za-z0-9._-]/g, '-');

const now = new Date();
const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: config.timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(now);

/** Shared <style> block; `extra` adds per-card keyframes. */
const style = (t, extra = '') => `<style>
    text { font-family: ${FONT}; }
    .fade { animation: fadeUp .6s cubic-bezier(.2,.7,.2,1) both; }
    @keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    .cursor { animation: blink 1.1s steps(1) infinite; }
    @keyframes blink { 50% { fill-opacity: 0; } }
    ${extra}
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; } .motion { display: none; } }
  </style>`;

/** macOS-style terminal window. Returns pieces to wrap card content with. */
function frame(t, { W, H, title, right = '', barH = 44, rx = 14, r = 6.5, underlay = '' }) {
  const iw = W - 16, ih = H - 16, cy = 8 + barH / 2;
  return {
    defs: `<clipPath id="win"><rect x="8" y="8" width="${iw}" height="${ih}" rx="${rx}"/></clipPath>`,
    back: `<rect x="8" y="8" width="${iw}" height="${ih}" rx="${rx}" fill="${t.bg}"/>
  <g clip-path="url(#win)">${underlay}
    <rect x="8" y="8" width="${iw}" height="${barH}" fill="${t.bar}"/>
    <line x1="8" y1="${8 + barH}" x2="${8 + iw}" y2="${8 + barH}" stroke="${t.line}"/>
  </g>
  ${LIGHTS.map((c, i) => `<circle cx="${8 + 20 + r + i * (r * 2 + 9)}" cy="${cy}" r="${r}" fill="${c}"/>`).join('')}
  <text x="${W / 2}" y="${cy + 4.5}" text-anchor="middle" font-size="${barH > 40 ? 13 : 12}" fill="${t.dim}">${esc(title)}</text>
  ${right ? `<text x="${W - 30}" y="${cy + 4.5}" text-anchor="end" font-size="12" fill="${t.dim}">${esc(right)}</text>` : ''}`,
    front: `<rect x="8.5" y="8.5" width="${iw - 1}" height="${ih - 1}" rx="${rx}" fill="none" stroke="${t.line}"/>`,
  };
}

const svg = (W, H, label, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">\n${body}\n</svg>\n`;

/** Terminal prompt: green arrow + cyan ~ */
const prompt = (t, x, y, size = 17) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${t.green}">➜</text><text x="${x + size * 1.45}" y="${y}" font-size="${size}" fill="${t.cyan}">~</text>`;

/* ───────────────────────────── GitHub data ───────────────────────────── */

async function gql(query, variables) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: { Authorization: `bearer ${TOKEN}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-readme-generator' },
        body: JSON.stringify({ query, variables }),
      });
      const json = await res.json();
      if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors || json));
      return json.data;
    } catch (err) {
      if (attempt >= 3) throw err;
      console.warn(`GraphQL attempt ${attempt} failed, retrying…`, err.message);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

const PROFILE_Q = `query($login: String!, $starN: Int!) { user(login: $login) {
  login name createdAt
  followers { totalCount } following { totalCount }
  pullRequests { totalCount } issues { totalCount }
  starredRepositories(first: $starN, orderBy: { field: STARRED_AT, direction: DESC }) {
    totalCount
    nodes { nameWithOwner url description stargazerCount isPrivate owner { login } primaryLanguage { name color } }
  }
  contributionsCollection { contributionCalendar { totalContributions
    weeks { contributionDays { date weekday contributionCount contributionLevel } } } }
} }`;

const REPOS_Q = `query($login: String!, $after: String) { user(login: $login) {
  repositories(first: 100, after: $after, privacy: PUBLIC, ownerAffiliations: OWNER, orderBy: { field: PUSHED_AT, direction: DESC }) {
    totalCount pageInfo { hasNextPage endCursor }
    nodes { name nameWithOwner url description isFork isArchived stargazerCount forkCount pushedAt
      primaryLanguage { name color }
      languages(first: 10, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } } }
  } } }`;

async function fetchData() {
  const login = config.username;
  const starN = Math.min(100, (config.starred?.count ?? 6) + 20);
  const { user } = await gql(PROFILE_Q, { login, starN });
  if (!user) throw new Error(`GitHub user "${login}" not found`);

  const repos = [];
  for (let after = null; ;) {
    const page = (await gql(REPOS_Q, { login, after })).user.repositories;
    repos.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }

  const originals = repos.filter((r) => !r.isFork);

  // Language mix across original public repos (by bytes)
  const exclude = new Set(config.excludeLanguages || []);
  const langs = new Map();
  for (const r of originals) {
    for (const { size, node } of r.languages.edges) {
      if (exclude.has(node.name)) continue;
      const cur = langs.get(node.name) || { name: node.name, color: node.color || '#8b949e', size: 0 };
      cur.size += size;
      langs.set(node.name, cur);
    }
  }
  const sorted = [...langs.values()].sort((a, b) => b.size - a.size);
  const totalBytes = sorted.reduce((a, l) => a + l.size, 0) || 1;
  const top = sorted.slice(0, 5);
  const rest = sorted.slice(5).reduce((a, l) => a + l.size, 0);
  if (rest > 0) top.push({ name: 'Other', color: '#8b949e', size: rest });
  const languages = top.map((l) => ({ ...l, pct: (l.size / totalBytes) * 100 }));

  // Contribution calendar + streaks
  const cal = user.contributionsCollection.contributionCalendar;
  const days = cal.weeks.flatMap((w) => w.contributionDays);
  let longest = 0, run = 0;
  for (const d of days) { run = d.contributionCount > 0 ? run + 1 : 0; longest = Math.max(longest, run); }
  let current = 0, i = days.length - 1;
  if (i >= 0 && days[i].contributionCount === 0) i--; // today may simply not have started yet
  for (; i >= 0 && days[i].contributionCount > 0; i--) current++;
  const best = days.reduce((a, b) => (b.contributionCount > a.contributionCount ? b : a), days[0] || { contributionCount: 0 });

  // Membership age
  const created = new Date(user.createdAt);
  let months = (now.getUTCFullYear() - created.getUTCFullYear()) * 12 + now.getUTCMonth() - created.getUTCMonth();
  if (now.getUTCDate() < created.getUTCDate()) months--;
  const uptime = `${plural(Math.floor(months / 12), 'year')}, ${plural(months % 12, 'month')}`;

  const starred = user.starredRepositories.nodes
    .filter((r) => !r.isPrivate && r.owner.login.toLowerCase() !== login.toLowerCase())
    .slice(0, config.starred?.count ?? 6);

  return {
    user, repos, originals, languages, starred,
    weeks: cal.weeks, total: cal.totalContributions, longest, current, best,
    uptime,
    sinceYear: created.getUTCFullYear(),
    sinceLabel: created.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
    starsEarned: originals.reduce((a, r) => a + r.stargazerCount, 0),
  };
}

/* ───────────────────────────── header ───────────────────────────── */

function wave(x0, x1, y, amp, period, bottom) {
  let d = `M${x0},${y} q${period / 4},${-amp} ${period / 2},0`;
  for (let x = x0 + period / 2; x < x1; x += period / 2) d += ` t${period / 2},0`;
  return `${d} V${bottom} H${x0} Z`;
}

function renderHeader(t, d) {
  const W = 1200;
  const user = config.username.toLowerCase();
  const specs = config.specs || [];
  const specY0 = 298, specStep = 31;
  const sumY = specY0 + specs.length * specStep + 13;
  const H = Math.max(452, sumY + 48);

  // Typing effect for the command: discrete SMIL steps on a clip rect.
  const cmd = `npx vitest run ${user}.spec.ts`;
  const fs = 17, slot = 0.035, lead = 8;
  const widths = [...Array(lead).fill(0), ...[...cmd].map((_, i) => ((i + 1) * fs * 0.6 + 1).toFixed(1)), 1200];
  const typed = widths.length * slot;
  const at = (s) => `animation-delay:${(typed + s).toFixed(2)}s`;

  const [h1, h2, h3] = config.headline || [config.role];
  const nameW = [...config.displayName].length * (76 * 0.6 - 2);
  const totalMs = specs.reduce((a, s) => a + (s.ms || 0), 0);

  // Flask geometry (centred on cx = 975)
  const flask = 'M945,142 V222 L862,364 Q852,392 884,392 H1066 Q1098,392 1088,364 L1005,222 V142';
  const edgeX = (y) => 945 - (y - 222) * (83 / 142);
  const bubbles = [
    [905, 384, 3.5, 3.4, 0], [942, 380, 2.5, 2.8, 1.1], [980, 386, 4.5, 3.8, 0.5],
    [1018, 382, 3, 3.1, 1.8], [1050, 385, 2.5, 2.6, 0.9], [962, 375, 2, 3, 2.3],
  ];
  const glyphs = [
    ['✓', 962, t.green, 0], ['{ }', 990, t.cyan, 0.8], ['λ', 972, t.purple, 1.6],
    ['</>', 1000, t.yellow, 2.4], ['01', 952, t.cyan, 3.2], ['✓', 986, t.green, 4],
  ];

  const f = frame(t, {
    W, H, title: `${user}@github: ~/profile — vitest`,
    underlay: `<rect x="8" y="52" width="${W - 16}" height="${H - 60}" fill="url(#dots)" mask="url(#dotMask)"/>`,
  });

  const body = `  <defs>
    ${f.defs}
    <linearGradient id="name" gradientUnits="userSpaceOnUse" x1="52" y1="0" x2="${52 + nameW}" y2="0">
      <stop offset="0" stop-color="${t.strong}"/><stop offset=".5" stop-color="${t.strong}"/>
      <stop offset=".68" stop-color="${t.greenHi}"/><stop offset="1" stop-color="${t.cyan}"/>
    </linearGradient>
    <linearGradient id="liquid" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${t.liquidTop}"/><stop offset="1" stop-color="${t.liquidBottom}"/>
    </linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="${t.glow}" stop-opacity=".22"/><stop offset="1" stop-color="${t.glow}" stop-opacity="0"/></radialGradient>
    <linearGradient id="fadeR" x1="0" y1="0" x2="1" y2="0"><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient>
    <mask id="dotMask"><rect width="${W}" height="${H}" fill="url(#fadeR)"/></mask>
    <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" fill="${t.dot}" fill-opacity="${t.dotOpacity}"/></pattern>
    <clipPath id="flask"><path d="${flask} Z"/></clipPath>
    <clipPath id="typing"><rect x="100" y="80" height="32" width="1200"><animate attributeName="width" values="${widths.join(';')}" calcMode="discrete" dur="${typed.toFixed(2)}s" fill="freeze"/></rect></clipPath>
  </defs>
  ${style(t, `
    .bubble { animation: rise 3s ease-in infinite both; }
    @keyframes rise { 0% { transform: translateY(0); opacity: 0; } 15% { opacity: .85; } 80% { opacity: .6; } 100% { transform: translateY(-74px); opacity: 0; } }
    .w1 { animation: w1 3.2s linear infinite; } @keyframes w1 { to { transform: translateX(-60px); } }
    .w2 { animation: w2 5s linear infinite; } @keyframes w2 { to { transform: translateX(80px); } }
    .glyph { animation: float 4.8s ease-out infinite both; }
    @keyframes float { 0% { opacity: 0; transform: translateY(0); } 20% { opacity: .95; } 100% { opacity: 0; transform: translateY(-54px); } }
    .glow { animation: breathe 6s ease-in-out infinite; } @keyframes breathe { 50% { opacity: .55; } }`)}
  ${f.back}

  <!-- left: test run -->
  ${prompt(t, 56, 104)}
  <text x="104" y="104" font-size="${fs}" fill="${t.text}" clip-path="url(#typing)">${esc(cmd)}</text>

  <g class="fade" style="${at(0.05)}">
    <rect x="56" y="118" width="46" height="21" rx="4" fill="${t.cyan}" fill-opacity=".16"/>
    <text x="79" y="133" text-anchor="middle" font-size="12.5" font-weight="700" fill="${t.cyan}">RUN</text>
    <text x="114" y="133" font-size="14" fill="${t.dim}">~/github/${esc(config.username)}</text>
  </g>
  <text class="fade" style="${at(0.25)}" x="52" y="212" font-size="76" font-weight="800" letter-spacing="-2" fill="url(#name)">${esc(config.displayName)}</text>
  <text class="fade" style="${at(0.45)}" x="56" y="254" font-size="19" fill="${t.text}"><tspan fill="${t.strong}" font-weight="700">${esc(h1)}</tspan>${h2 ? `<tspan fill="${t.dim}"> / </tspan>${esc(h2)}` : ''}${h3 ? `<tspan fill="${t.dim}"> · </tspan><tspan fill="${t.green}">${esc(h3)}</tspan>` : ''}</text>
${specs.map((s, i) => `  <text class="fade" style="${at(0.75 + i * 0.25)}" x="56" y="${specY0 + i * specStep}" font-size="16" fill="${t.text}"><tspan fill="${t.green}">✓</tspan>  ${esc(s.it)} <tspan fill="${t.dim}" font-size="14">${s.ms}ms</tspan></text>`).join('\n')}
  <g class="fade" style="${at(0.85 + specs.length * 0.25)}">
    <rect x="56" y="${sumY - 16}" width="54" height="22" rx="5" fill="${t.green}"/>
    <text x="83" y="${sumY}" text-anchor="middle" font-size="13" font-weight="700" fill="${t.pillText}">PASS</text>
    <text x="124" y="${sumY}" font-size="15" fill="${t.muted}">Tests <tspan fill="${t.green}" font-weight="700">${specs.length} passed</tspan> (${specs.length}) <tspan fill="${t.dim}">·</tspan> Duration ${totalMs}ms <tspan class="cursor" fill="${t.cyan}">█</tspan></text>
  </g>

  <!-- right: the flask -->
  <g clip-path="url(#win)"><circle class="glow" cx="975" cy="318" r="200" fill="url(#glow)"/></g>
  <path d="${flask} Z" fill="${t.text}" fill-opacity=".03"/>
  <g clip-path="url(#flask)">
    <path class="w2" d="${wave(760, 1180, 304, 7, 80, 400)}" fill="url(#liquid)" fill-opacity=".35"/>
    <path class="w1" d="${wave(840, 1200, 300, 6, 60, 400)}" fill="url(#liquid)" fill-opacity=".85"/>
${bubbles.map(([x, y, r, dur, delay]) => `    <circle class="bubble" cx="${x}" cy="${y}" r="${r}" fill="#fff" style="animation-duration:${dur}s;animation-delay:${delay}s"/>`).join('\n')}
  </g>
  <path d="M995,152 V220 L1068,344" fill="none" stroke="${t.highlight}" stroke-opacity=".22" stroke-width="3" stroke-linecap="round"/>
${[262, 300, 338].map((y) => `  <line x1="${(edgeX(y) + 9).toFixed(1)}" y1="${y}" x2="${(edgeX(y) + 25).toFixed(1)}" y2="${y}" stroke="${t.text}" stroke-opacity=".3" stroke-width="2" stroke-linecap="round"/>`).join('\n')}
  <path d="${flask}" fill="none" stroke="${t.text}" stroke-opacity=".6" stroke-width="2.5" stroke-linejoin="round"/>
  <rect x="935" y="128" width="80" height="14" rx="6" fill="${t.bg}" stroke="${t.text}" stroke-opacity=".6" stroke-width="2.5"/>
${glyphs.map(([g, x, c, delay]) => `  <text class="glyph motion" x="${x}" y="118" text-anchor="middle" font-size="14" font-weight="700" fill="${c}" style="animation-delay:${delay}s">${esc(g)}</text>`).join('\n')}
  <text x="975" y="${H - 30}" text-anchor="middle" font-size="13" fill="${t.dim}">// brewing ideas since ${d.sinceYear}</text>
  ${f.front}`;
  return svg(W, H, `${config.displayName} — ${config.role}`, body);
}

/* ───────────────────────────── neofetch stats ───────────────────────────── */

const FLASK_ASCII = [
  String.raw`       _______`,
  String.raw`      |_______|`,
  String.raw`       |     |`,
  String.raw`       |     |`,
  String.raw`      /       \ `,
  String.raw`     /         \ `,
  String.raw`    / ~~~~~~~~~ \ `,
  String.raw`   /  o   .   o  \ `,
  String.raw`  /  .  o   .  .  \ `,
  String.raw`  \_______________/`,
];

function renderStats(t, d) {
  const W = 1200, user = config.username.toLowerCase();
  const u = d.user;
  const rows = [
    ['Role', `${config.role} · ${config.roleZh}`],
    ['Uptime', `${d.uptime} · since ${d.sinceLabel}`],
    ['Repos', `${d.repos.length} public · ${d.originals.length} original · ${d.repos.length - d.originals.length} forks`],
    ['Stars', `${d.starsEarned} earned · ${compact(u.starredRepositories.totalCount)} given`],
    ['Network', `${plural(u.followers.totalCount, 'follower')} · ${u.following.totalCount} following`],
    ['Activity', `${d.total} contributions in the last 12 months`],
    ['Collab', [
      u.pullRequests.totalCount && plural(u.pullRequests.totalCount, 'pull request'),
      u.issues.totalCount && plural(u.issues.totalCount, 'issue'),
    ].filter(Boolean).join(' · ') || 'open to collaborate'],
    ['Focus', (config.focus || []).join(' · ')],
  ];
  const kx = 400, vx = 530, y0 = 148, step = 28;
  const rowsEnd = y0 + 54 + (rows.length - 1) * step;
  const barY = rowsEnd + 32, barX = vx, barW = 1140 - vx;

  // language bar segments
  let x = barX;
  const segs = d.languages.map((l, i) => {
    const w = (l.pct / 100) * barW;
    const s = `<rect x="${x.toFixed(1)}" y="${barY - 9}" width="${Math.max(0, w - (i < d.languages.length - 1 ? 2 : 0)).toFixed(1)}" height="10" fill="${l.color}"/>`;
    x += w;
    return s;
  });
  // legend with wrapping
  const legend = [];
  let lx = vx, ly = barY + 26;
  for (const l of d.languages) {
    const label = `${l.name} ${l.pct.toFixed(1)}%`;
    const w = 14 + textWidth(label, 14) + 18;
    if (lx + w > 1185 && lx > vx) { lx = vx; ly += 24; }
    legend.push(`<circle cx="${lx + 5}" cy="${ly - 4.5}" r="5" fill="${l.color}"/><text x="${lx + 15}" y="${ly}" font-size="14" fill="${t.text}">${esc(l.name)} <tspan fill="${t.dim}">${l.pct.toFixed(1)}%</tspan></text>`);
    lx += w;
  }
  const H = Math.max(ly + 34, 470);
  const f = frame(t, { W, H, title: `${user}@github: ~ — neofetch`, right: `updated ${today}` });
  const liquid = [t.greenHi, t.green, t.cyan, t.blue];
  const blocks = [t.red, t.orange, t.yellow, t.green, t.cyan, t.blue, t.purple, t.muted];

  const body = `  <defs>${f.defs}</defs>
  ${style(t)}
  ${f.back}
  ${prompt(t, 56, 100)}<text x="104" y="100" font-size="17" fill="${t.text}">neofetch</text>

  <g class="fade" style="animation-delay:.15s">
${FLASK_ASCII.map((line, i) => `    <text x="64" y="${160 + i * 23}" font-size="17" font-weight="700" xml:space="preserve" style="white-space:pre" fill="${i >= 6 ? liquid[i - 6] : t.muted}">${esc(line)}</text>`).join('\n')}
    ${blocks.map((c, i) => `<rect x="${64 + i * 30}" y="${160 + FLASK_ASCII.length * 23 + 12}" width="30" height="18" fill="${c}"/>`).join('')}
  </g>

  <g class="fade" style="animation-delay:.3s">
    <text x="${kx}" y="${y0}" font-size="18" font-weight="700"><tspan fill="${t.green}">${esc(user)}</tspan><tspan fill="${t.text}">@</tspan><tspan fill="${t.cyan}">github</tspan></text>
    <text x="${kx}" y="${y0 + 24}" font-size="16" fill="${t.dim}">${'-'.repeat(user.length + 7)}</text>
${rows.map(([k, v], i) => `    <text x="${kx}" y="${y0 + 54 + i * step}" font-size="16" font-weight="700" fill="${t.cyan}">${k}</text><text x="${vx}" y="${y0 + 54 + i * step}" font-size="16" fill="${t.text}">${esc(ellipsize(v, 16, 1150 - vx))}</text>`).join('\n')}
    <text x="${kx}" y="${barY}" font-size="16" font-weight="700" fill="${t.cyan}">Langs</text>
    <clipPath id="bar"><rect x="${barX}" y="${barY - 9}" width="${barW}" height="10" rx="5"/></clipPath>
    <rect x="${barX}" y="${barY - 9}" width="${barW}" height="10" rx="5" fill="${t.faint}"/>
    <g clip-path="url(#bar)">${segs.join('')}</g>
    ${legend.join('\n    ')}
  </g>
  ${f.front}`;
  return svg(W, H, `${config.username} GitHub stats`, body);
}

/* ───────────────────────────── activity heatmap ───────────────────────────── */

const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function renderActivity(t, d) {
  const W = 1200, H = 348, user = config.username.toLowerCase();
  const cell = 15, gap = 4, stepX = cell + gap;
  const cols = d.weeks.length;
  const gridW = cols * stepX - gap;
  const x0 = Math.round((W - gridW) / 2) + 18, y0 = 150;
  const scanDur = 2.4;
  const f = frame(t, { W, H, title: `${user}@github: ~ — git log --since="1 year ago"`, right: `updated ${today}` });

  // month labels at the first week of each month
  const labels = [];
  let prev = -1;
  d.weeks.forEach((w, i) => {
    const m = new Date(w.contributionDays[0].date + 'T00:00:00Z').getUTCMonth();
    if (m !== prev) { labels.push({ i, m }); prev = m; }
  });
  if (labels.length > 1 && labels[1].i - labels[0].i < 3) labels.shift();

  const lastDay = d.weeks.at(-1)?.contributionDays.at(-1);
  const columns = d.weeks.map((w, i) => {
    const delay = (0.2 + (scanDur * i) / cols).toFixed(2);
    const cells = w.contributionDays.map((day) => {
      const lvl = LEVEL[day.contributionLevel] ?? 0;
      return `<rect x="${x0 + i * stepX}" y="${y0 + day.weekday * stepX}" width="${cell}" height="${cell}" rx="3" fill="${t.heat[lvl]}" stroke="${t.heatStroke}" stroke-opacity="${t.heatStrokeOpacity}"/>`;
    }).join('');
    return `<g class="col" style="animation-delay:${delay}s">${cells}</g>`;
  });
  const todayRing = lastDay
    ? `<rect class="pulse motion" x="${x0 + (cols - 1) * stepX - 3}" y="${y0 + lastDay.weekday * stepX - 3}" width="${cell + 6}" height="${cell + 6}" rx="5" fill="none" stroke="${t.cyan}" stroke-width="1.5"/>`
    : '';

  const weekdayCounts = Array(7).fill(0);
  d.weeks.forEach((w) => w.contributionDays.forEach((day) => { weekdayCounts[day.weekday] += day.contributionCount; }));
  const busiest = WEEKDAYS[weekdayCounts.indexOf(Math.max(...weekdayCounts))];
  const sumY = y0 + 7 * stepX + 30;
  const legendX = x0 + gridW - (5 * (cell + 3)) - 36;

  const body = `  <defs>${f.defs}
    <linearGradient id="scan" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${t.cyan}" stop-opacity="0"/><stop offset="1" stop-color="${t.cyan}" stop-opacity=".9"/></linearGradient>
  </defs>
  ${style(t, `
    .col { animation: pop .5s ease-out both; }
    @keyframes pop { from { opacity: 0; } to { opacity: 1; } }
    .scan { animation: scan ${scanDur}s cubic-bezier(.4,0,.6,1) .2s both; }
    @keyframes scan { 0% { transform: translateX(0); opacity: 0; } 8% { opacity: 1; } 90% { opacity: 1; } 100% { transform: translateX(${gridW + 6}px); opacity: 0; } }
    .pulse { animation: pulse 2s ease-in-out ${scanDur}s infinite both; }
    @keyframes pulse { 0%, 100% { stroke-opacity: .15; } 50% { stroke-opacity: 1; } }`)}
  ${f.back}
  ${prompt(t, 56, 100, 16)}<text x="102" y="100" font-size="16" fill="${t.text}">git log --author=${esc(config.username)} --since="1 year ago" <tspan fill="${t.dim}">|</tspan> heatmap</text>

${labels.map(({ i, m }) => `  <text x="${x0 + i * stepX}" y="${y0 - 10}" font-size="13" fill="${t.muted}">${MONTHS[m]}</text>`).join('\n')}
${[1, 3, 5].map((r) => `  <text x="${x0 - 10}" y="${y0 + r * stepX + 11.5}" text-anchor="end" font-size="12.5" fill="${t.muted}">${WEEKDAYS[r]}</text>`).join('\n')}
  ${columns.join('\n  ')}
  ${todayRing}
  <rect class="scan motion" x="${x0 - 30}" y="${y0 - 4}" width="30" height="${7 * stepX + 4}" fill="url(#scan)" rx="2"/>

  <text class="fade" style="animation-delay:${scanDur}s" x="${x0}" y="${sumY}" font-size="15" fill="${t.muted}"><tspan fill="${t.green}" font-weight="700">${d.total}</tspan> contributions <tspan fill="${t.dim}">·</tspan> longest streak <tspan fill="${t.text}">${plural(d.longest, 'day')}</tspan> <tspan fill="${t.dim}">·</tspan> ${d.current > 0 ? `current <tspan fill="${t.text}">${plural(d.current, 'day')}</tspan>` : `best day <tspan fill="${t.text}">${d.best.contributionCount}</tspan>`} <tspan fill="${t.dim}">·</tspan> busiest <tspan fill="${t.text}">${busiest}</tspan></text>
  <g class="fade" style="animation-delay:${scanDur}s">
    <text x="${legendX - 8}" y="${sumY}" text-anchor="end" font-size="12" fill="${t.muted}">Less</text>
    ${t.heat.map((c, i) => `<rect x="${legendX + i * (cell + 3)}" y="${sumY - 12}" width="${cell}" height="${cell}" rx="3" fill="${c}" stroke="${t.heatStroke}" stroke-opacity="${t.heatStrokeOpacity}"/>`).join('')}
    <text x="${legendX + 5 * (cell + 3) + 5}" y="${sumY}" font-size="12" fill="${t.muted}">More</text>
  </g>
  ${f.front}`;
  return svg(W, H, `${config.username} contribution heatmap`, body);
}

/* ───────────────────────────── repo cards ───────────────────────────── */

const ICON = {
  repo: 'M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.087a.25.25 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z',
  star: 'M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Zm0 2.445L6.615 5.5a.75.75 0 0 1-.564.41l-3.097.45 2.24 2.184a.75.75 0 0 1 .216.664l-.528 3.084 2.769-1.456a.75.75 0 0 1 .698 0l2.77 1.456-.53-3.084a.75.75 0 0 1 .216-.664l2.24-2.183-3.096-.45a.75.75 0 0 1-.564-.41L8 2.694Z',
  fork: 'M5 5.372v.878c0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75v-.878a2.25 2.25 0 1 1 1.5 0v.878a2.25 2.25 0 0 1-2.25 2.25h-1.5v2.128a2.251 2.251 0 1 1-1.5 0V8.5h-1.5A2.25 2.25 0 0 1 3.5 6.25v-.878a2.25 2.25 0 1 1 1.5 0ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Zm6.75.75a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm-3 8.75a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z',
};

function renderRepo(t, r, description) {
  const W = 600, H = 184;
  const f = frame(t, { W, H, title: `~/${r.nameWithOwner}`, barH: 34, rx: 12, r: 5 });
  const lang = r.primaryLanguage || { name: 'Markdown', color: t.muted };
  const lines = wrap(description || r.description || 'No description yet.', 15.5, W - 60, 2);
  let mx = 46 + textWidth(lang.name, 14) + 24;
  const meta = [];
  for (const [icon, n] of [['star', r.stargazerCount], ['fork', r.forkCount]]) {
    meta.push(`<path transform="translate(${mx} ${151}) scale(.95)" d="${ICON[icon]}" fill="${t.muted}"/><text x="${mx + 21}" y="${164}" font-size="14" fill="${t.muted}">${compact(n)}</text>`);
    mx += 21 + textWidth(compact(n), 14) + 22;
  }
  const body = `  <defs>${f.defs}</defs>
  ${style(t)}
  ${f.back}
  <rect x="8" y="43" width="3" height="${H - 51}" fill="${lang.color}" clip-path="url(#win)"/>
  <path transform="translate(28 64) scale(1.1)" d="${ICON.repo}" fill="${t.muted}"/>
  <text x="54" y="80" font-size="22" font-weight="700" fill="${t.strong}">${esc(ellipsize(r.name, 22, W - 150))}</text>
  ${r.isArchived ? `<text x="${W - 30}" y="80" text-anchor="end" font-size="12" fill="${t.yellow}">archived</text>` : ''}
${lines.map((l, i) => `  <text x="28" y="${113 + i * 24}" font-size="15.5" fill="${t.muted}">${esc(l)}</text>`).join('\n')}
  <circle cx="34" cy="159.5" r="6" fill="${lang.color}"/>
  <text x="46" y="164" font-size="14" fill="${t.text}">${esc(lang.name)}</text>
  ${meta.join('\n  ')}
  <text x="${W - 28}" y="164" text-anchor="end" font-size="12.5" fill="${t.dim}">updated ${r.pushedAt.slice(0, 10)}</text>
  ${f.front}`;
  return svg(W, H, `${r.name} — ${description || r.description || ''}`, body);
}

/* ───────────────────────────── footer ───────────────────────────── */

function renderFooter(t) {
  const W = 1200, H = 104;
  const msg = config.footer?.message || 'thanks for stopping by';
  const [a = 'made with', b = 'coffee', c = '&', e = 'test cases'] = config.footer?.note || [];
  const body = `  <defs><clipPath id="win"><rect x="8" y="8" width="${W - 16}" height="${H - 16}" rx="14"/></clipPath></defs>
  ${style(t)}
  <rect x="8" y="8" width="${W - 16}" height="${H - 16}" rx="14" fill="${t.bg}"/>
  ${prompt(t, 40, 61, 16)}
  <text x="86" y="61" font-size="16" fill="${t.text}">echo <tspan fill="${t.yellow}">"${esc(msg)}"</tspan> <tspan fill="${t.dim}">&amp;&amp;</tspan> exit <tspan fill="${t.green}">0</tspan> <tspan class="cursor" fill="${t.cyan}">█</tspan></text>
  <text x="${W - 40}" y="61" text-anchor="end" font-size="14" fill="${t.dim}">${esc(a)} <tspan fill="${t.orange}">${esc(b)}</tspan> ${esc(c)} <tspan fill="${t.green}">${esc(e)}</tspan></text>
  <rect x="8.5" y="8.5" width="${W - 17}" height="${H - 17}" rx="14" fill="none" stroke="${t.line}"/>`;
  return svg(W, H, msg, body);
}

/* ───────────────────────────── README blocks ───────────────────────────── */

const picture = (dark, light, alt, attrs = '') =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="${dark}" /><img ${attrs} src="${light}" alt="${esc(alt)}" /></picture>`;

function featuredBlock(cards) {
  if (!cards.length) return '<p align="center"><sub>在 <code>profile.config.json</code> 的 <code>featured</code> 里添加仓库名即可展示。</sub></p>';
  const rows = [];
  for (let i = 0; i < cards.length; i += 2) {
    rows.push(cards.slice(i, i + 2).map(({ repo }) => {
      const s = slug(repo.name);
      return `<a href="${repo.url}">${picture(`./assets/repo-${s}-dark.svg`, `./assets/repo-${s}-light.svg`, repo.name, 'width="49%"')}</a>`;
    }).join(''));
  }
  return `<p align="center">\n${rows.join('<br/>\n')}\n</p>`;
}

function starredBlock(list) {
  if (!list.length) return '_Nothing starred yet._';
  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\s+/g, ' ').trim();
  const rows = list.map((r) => {
    const desc = r.description ? ellipsize(cell(r.description), 10, 520) : '';
    return `| [${cell(r.nameWithOwner)}](${r.url}) | ${cell(r.primaryLanguage?.name || '—')} | ⭐ ${compact(r.stargazerCount)} | ${desc} |`;
  });
  return ['| Repository | Lang | Stars | About |', '| :-- | :-- | --: | :-- |', ...rows].join('\n');
}

function replaceBlock(md, name, content) {
  const re = new RegExp(`(<!-- ${name}:START -->)[\\s\\S]*?(<!-- ${name}:END -->)`);
  if (!re.test(md)) { console.warn(`! marker ${name} not found in README.md`); return md; }
  return md.replace(re, (_, start, end) => `${start}\n${content}\n${end}`);
}

/* ───────────────────────────── main ───────────────────────────── */

const written = [];
async function put(file, content) {
  const full = path.join(ASSETS, file);
  const old = await readFile(full, 'utf8').catch(() => null);
  if (old !== content) { await writeFile(full, content); written.push(file); }
}

const data = await fetchData();
const byName = new Map(data.repos.map((r) => [r.name.toLowerCase(), r]));
const cards = [];
for (const item of config.featured || []) {
  const { repo: name, description } = typeof item === 'string' ? { repo: item } : item;
  const repo = byName.get(String(name).toLowerCase());
  if (!repo) { console.warn(`! featured repo "${name}" not found among public repos — skipped`); continue; }
  cards.push({ repo, description });
}

for (const [mode, t] of Object.entries(THEMES)) {
  await put(`header-${mode}.svg`, renderHeader(t, data));
  await put(`stats-${mode}.svg`, renderStats(t, data));
  await put(`activity-${mode}.svg`, renderActivity(t, data));
  await put(`footer-${mode}.svg`, renderFooter(t));
  for (const { repo, description } of cards) await put(`repo-${slug(repo.name)}-${mode}.svg`, renderRepo(t, repo, description));
}

// drop cards for repos no longer featured
const keep = new Set(cards.map(({ repo }) => slug(repo.name)));
for (const file of await readdir(ASSETS)) {
  const m = file.match(/^repo-(.+)-(dark|light)\.svg$/);
  if (m && !keep.has(m[1])) { await unlink(path.join(ASSETS, file)); written.push(`(removed) ${file}`); }
}

const md = await readFile(README, 'utf8');
let next = replaceBlock(md, 'FEATURED', featuredBlock(cards));
next = replaceBlock(next, 'STARRED', starredBlock(data.starred));
if (next !== md) { await writeFile(README, next); written.push('README.md'); }

console.log(written.length ? `Updated:\n  ${written.join('\n  ')}` : 'Everything up to date.');
