// quizstats.ts — statistiques de session du quiz et génération de rapports HTML.
// À chaque partie terminée (podium), quittée ou abandonnée, un rapport HTML autonome
// (CSS/SVG inline, aucune dépendance) est écrit dans le dossier de stats, consultable
// via /quiz-stats/<id>.html et listé sur /quiz-stats/.

export interface StatsQuestion {
  index: number; // index dans la session (ordre mélangé)
  question: string;
  options: string[];
  correct: number;
  timeMs: number;
  counts: number[]; // réponses par option (joueurs connectés ayant répondu)
  answered: number; // nombre de réponses reçues
  correctCount: number;
  avgMs: number | null; // temps de réponse moyen (sur les réponses reçues)
}

export interface StatsPlayer {
  pid: string;
  name: string;
  score: number;
  correct: number;
  wrong: number;
  noanswer: number;
  totalMs: number;
  answeredCount: number;
  bestStreak: number;
  series: number[]; // score cumulé après chaque question
}

export interface SessionStats {
  id: string;
  quizId: string;
  title: string;
  creatorUid: string | null;
  startedAt: number;
  endedAt: number;
  mode: 'complete' | 'quit' | 'abandon';
  questions: StatsQuestion[];
  players: StatsPlayer[];
}

export interface StatsMeta {
  id: string;
  title: string;
  creatorUid: string | null;
  startedAt: number;
  endedAt: number;
  mode: SessionStats['mode'];
  players: number;
  winner: string | null;
}

const esc = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

const fmtDate = (ts: number) =>
  new Date(ts).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });

const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
};

const fmtSec = (ms: number | null) =>
  ms === null ? '—' : `${(ms / 1000).toFixed(1)} s`;

const MODE_LABEL: Record<SessionStats['mode'], string> = {
  complete: 'Terminée',
  quit: 'Quittée par l\'administrateur',
  abandon: 'Abandonnée',
};

const COLORS = ['#5c5c5c', '#e91e63', '#2196f3', '#ff9800', '#4caf50', '#9c27b0', '#00bcd4', '#f44336'];

export function statsSummary(stats: SessionStats) {
  const n = stats.players.length;
  const q = stats.questions.length;
  const avgScore = n ? Math.round(stats.players.reduce((s, p) => s + p.score, 0) / n) : 0;
  const avgPrec = n ? Math.round((stats.players.reduce((s, p) => s + p.correct, 0) / (n * q)) * 100) : 0;
  const answered = stats.questions.reduce((s, x) => s + x.answered, 0);
  const totalMs = stats.players.reduce((s, p) => s + p.totalMs, 0);
  const participation = q ? Math.round((answered / (n * q)) * 100) : 0;
  const avgMs = stats.players.reduce((s, p) => s + p.totalMs, 0) / Math.max(1, stats.players.reduce((s, p) => s + p.answeredCount, 0));
  const bestStreak = n ? Math.max(...stats.players.map((p) => p.bestStreak)) : 0;
  return { n, q, avgScore, avgPrec, participation, avgMs, bestStreak, duration: stats.endedAt - stats.startedAt };
}

function barChartCorrect(stats: SessionStats): string {
  const rows = stats.questions
    .map((x) => {
      const pct = stats.players.length ? Math.round((x.correctCount / stats.players.length) * 100) : 0;
      const color = pct >= 66 ? '#51cf66' : pct >= 33 ? '#ffb300' : '#ff5c5c';
      return `<div class="bar-row" title="Q${x.index + 1} — ${pct}% de bonnes réponses (${x.correctCount}/${stats.players.length})">
        <div class="bar-num">Q${x.index + 1}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${color}"></div></div>
        <div class="bar-val">${pct}%</div>
      </div>`;
    })
    .join('');
  return `<h3>Réussite par question</h3>
    <p class="sub">Pourcentage de bonnes réponses par question (ordre de la session).</p>
    <div class="bars">${rows}</div>`;
}

function lineChartScores(stats: SessionStats): string {
  const top = [...stats.players].sort((a, b) => b.score - a.score).slice(0, 8);
  const n = stats.questions.length;
  if (!top.length || n === 0) return `<h3>Évolution des scores</h3><p class="sub">Aucun joueur.</p>`;
  const W = 900;
  const H = 320;
  const P = { l: 52, r: 16, t: 24, b: 34 };
  const iw = W - P.l - P.r;
  const ih = H - P.t - P.b;
  const maxY = Math.max(1000, ...top.map((p) => p.score));
  const x = (i: number) => P.l + (iw * i) / n;
  const y = (v: number) => P.t + ih - (ih * v) / maxY;
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const yy = P.t + ih - ih * f;
      return `<line x1="${P.l}" y1="${yy}" x2="${W - P.r}" y2="${yy}" stroke="rgba(255,255,255,.15)"/><text x="${P.l - 8}" y="${yy + 4}" text-anchor="end" class="axis">${Math.round(f * maxY)}</text>`;
    })
    .join('');
  const labels = n <= 12 ? new Array(n).fill(0).map((_, i) => `<text x="${x(i)}" y="${H - 10}" text-anchor="middle" class="axis">${i + 1}</text>`).join('') : '';
  const lines = top
    .map((p, idx) => {
      const pts = p.series.map((s, i) => `${x(i)},${y(s)}`).join(' ');
      return `<polyline points="${pts}" fill="none" stroke="${COLORS[idx % COLORS.length]}" stroke-width="2.5"/>`;
    })
    .join('');
  const legend = top
    .map((p, idx) => `<span class="lg"><i style="background:${COLORS[idx % COLORS.length]}"></i>${esc(p.name)}</span>`)
    .join('');
  return `<h3>Évolution des scores</h3><p class="sub">Score cumulé après chaque question (top ${top.length}).</p>
    <svg viewBox="0 0 ${W} ${H}" class="chart">${grid}${lines}${labels}</svg>
    <div class="legend">${legend}</div>`;
}

function rankingTable(stats: SessionStats): string {
  const rows = [...stats.players]
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'fr'))
    .map((p, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : String(i + 1);
      const prec = stats.questions.length ? Math.round((p.correct / stats.questions.length) * 100) : 0;
      return `<tr>
        <td class="rank">${medal}</td><td>${esc(p.name)}</td><td class="num">${p.score}</td>
        <td class="num ok">${p.correct}</td><td class="num ko">${p.wrong}</td><td class="num">${p.noanswer}</td>
        <td class="num">${prec}%</td><td class="num">${fmtSec(p.answeredCount ? p.totalMs / p.answeredCount : null)}</td>
        <td class="num">${p.bestStreak}</td>
      </tr>`;
    })
    .join('');
  return `<h3>Classement final</h3>
    <table class="tbl"><thead><tr><th>#</th><th>Joueur</th><th>Score</th><th>✓</th><th>✗</th><th>∅</th><th>Précision</th><th>Temps moyen</th><th>Meilleure série</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function questionDetails(stats: SessionStats): string {
  const cards = stats.questions
    .map((x) => {
      const maxCount = Math.max(1, ...x.counts);
      const rows = x.options
        .map((o, i) => {
          const c = x.counts[i] ?? 0;
          const right = i === x.correct;
          return `<div class="dist"><span class="sq" style="background:${['#e53935', '#1e88e5', '#fdd835', '#43a047'][i % 4]}"></span>
            <span class="dt">${esc(o)}${right ? ' ✔' : ''}</span>
            <span class="db"><i style="width:${Math.round((c / maxCount) * 100)}%"></i></span>
            <span class="dc">${c}</span></div>`;
        })
        .join('');
      return `<details class="qcard"><summary>Q${x.index + 1} — ${esc(x.question)} <span class="mini">${x.correctCount}/${stats.players.length} ✓ · ${fmtSec(x.avgMs)}</span></summary>${rows}</details>`;
    })
    .join('');
  return `<h3>Détail des questions</h3>${cards}`;
}

export function buildSessionReportHtml(stats: SessionStats, listUrl = '/quiz-stats/'): string {
  const s = statsSummary(stats);
  const winner = [...stats.players].sort((a, b) => b.score - a.score)[0];
  const kpi = (label: string, value: string) => `<div class="kpi"><div class="kpi-v">${value}</div><div class="kpi-l">${label}</div></div>`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rapport — ${esc(stats.title)}</title>
<style>
:root{--panel:rgba(0,0,0,.34);--ink:#fff;--muted:#d8cbf0;--accent:#ffd23f;--border:rgba(255,255,255,.14)}
*{box-sizing:border-box}
body{margin:0;font-family:'Fredoka','Nunito',system-ui,'Segoe UI',Roboto,sans-serif;color:var(--ink);
background:radial-gradient(1000px 600px at 50% -10%,rgba(124,58,237,.35) 0%,transparent 60%),url('/bg.svg') center/cover no-repeat fixed,linear-gradient(180deg,#2b1160 0%,#1a0a40 100%);background-color:#1a0a40;-webkit-font-smoothing:antialiased}
.wrap{max-width:980px;margin:0 auto;padding:28px 20px 60px}
header{background:var(--panel);border:1px solid var(--border);border-radius:16px;padding:26px 28px;margin-bottom:20px}
header h1{margin:0 0 4px;font-size:24px;font-weight:600}header .meta{color:var(--muted);font-size:14px}
header a{color:#fff;opacity:.85;font-size:14px}
.badge{display:inline-block;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.3);border-radius:999px;padding:2px 10px;font-size:12px;margin-left:8px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:20px}
.kpi{background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:14px 16px}
.kpi-v{font-size:22px;font-weight:700;color:var(--accent)}.kpi-l{font-size:12px;color:var(--muted)}
.card{background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:18px 20px;margin-bottom:16px}
h3{margin:0 0 6px;font-weight:600}.sub{margin:0 0 14px;color:var(--muted);font-size:13px}
.bars{display:flex;flex-direction:column;gap:3px}
.bar-row{display:flex;align-items:center;gap:8px;font-size:12px}
.bar-num{width:34px;color:var(--muted);text-align:right}
.bar-track{flex:1;background:rgba(255,255,255,.14);border-radius:4px;height:12px}
.bar-fill{height:12px;border-radius:4px}
.bar-val{width:44px;text-align:right;color:var(--muted)}
.chart{width:100%;height:auto}
.axis{font-size:11px;fill:var(--muted)}
.legend{display:flex;flex-wrap:wrap;gap:14px;margin-top:10px;font-size:13px}
.lg{display:inline-flex;align-items:center;gap:6px}.lg i{width:12px;height:12px;border-radius:3px;display:inline-block}
.tbl{width:100%;border-collapse:collapse;font-size:14px}
.tbl th{text-align:left;color:var(--muted);font-weight:600;font-size:12px;padding:8px;border-bottom:1px solid var(--border)}
.tbl td{padding:8px;border-bottom:1px solid var(--border)}.tbl .num{text-align:right}
.rank{font-size:16px}.ok{color:#8ce99a;font-weight:600}.ko{color:#ff8a80}
.qcard{border:1px solid var(--border);border-radius:10px;padding:10px 14px;margin-bottom:8px;background:rgba(0,0,0,.18)}
.qcard summary{cursor:pointer;font-weight:600}.qcard .mini{font-weight:400;color:var(--muted);font-size:12px;margin-left:8px}
.dist{display:flex;align-items:center;gap:8px;font-size:13px;margin:6px 0}
.sq{width:12px;height:12px;border-radius:3px;flex:none}.dt{width:30%;flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.db{flex:1;background:rgba(255,255,255,.14);border-radius:4px;height:10px}.db i{display:block;height:10px;border-radius:4px;background:var(--accent)}
.dc{width:30px;text-align:right;color:var(--muted)}
.back{display:inline-block;margin-bottom:14px;color:var(--accent);font-size:14px}
footer{color:var(--muted);font-size:12px;text-align:center;margin-top:26px}
</style></head><body><div class="wrap">
<a class="back" href="${listUrl}">← Toutes les statistiques</a>
<header><h1>Rapport de session — ${esc(stats.title)}</h1>
<div class="meta">${fmtDate(stats.startedAt)} · ${fmtDur(s.duration)}<span class="badge">${MODE_LABEL[stats.mode]}</span></div>
<div class="meta">Quiz « ${esc(stats.title)} » · ${stats.quizId}</div></header>
<div class="kpis">
${kpi('Joueurs', String(s.n))}${kpi('Questions', String(s.q))}${kpi('Durée', fmtDur(s.duration))}
${kpi('Score moyen', String(s.avgScore))}${kpi('Précision moyenne', s.avgPrec + '%')}${kpi('Participation', s.participation + '%')}
${kpi('Temps de réponse moyen', fmtSec(s.avgMs))}${kpi('Meilleure série', String(s.bestStreak))}
</div>
${winner ? `<div class="card"><h3>🏆 Vainqueur</h3><p style="margin:0;font-size:18px;font-weight:700">${esc(winner.name)} — ${winner.score} pts</p></div>` : ''}
<div class="card">${lineChartScores(stats)}</div>
<div class="card">${barChartCorrect(stats)}</div>
<div class="card">${rankingTable(stats)}</div>
<div class="card">${questionDetails(stats)}</div>
<footer>Généré automatiquement par quizz.cours.lan · ${fmtDate(Date.now())}</footer>
</div></body></html>`;
}

export function buildStatsIndexHtml(list: StatsMeta[], token: string): string {
  const rows = list.length
    ? list
        .map(
          (x) => `<tr><td>${fmtDate(x.startedAt)}</td><td>${esc(x.title)}</td><td class="num">${x.players}</td>
        <td>${x.winner ? esc(x.winner) : '—'}</td><td>${MODE_LABEL[x.mode]}</td>
        <td><a href="/quiz-stats/${encodeURIComponent(x.id)}.html?t=${encodeURIComponent(token)}">📄 Rapport</a></td></tr>`
        )
        .join('')
    : `<tr><td colspan="6" style="color:var(--muted)">Aucune session enregistrée pour le moment.</td></tr>`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Statistiques des quiz</title>
<style>
:root{--panel:rgba(0,0,0,.34);--ink:#fff;--muted:#d8cbf0;--accent:#ffd23f;--border:rgba(255,255,255,.14)}
*{box-sizing:border-box}
body{margin:0;font-family:'Fredoka','Nunito',system-ui,'Segoe UI',Roboto,sans-serif;color:var(--ink);
background:radial-gradient(1000px 600px at 50% -10%,rgba(124,58,237,.35) 0%,transparent 60%),url('/bg.svg') center/cover no-repeat fixed,linear-gradient(180deg,#2b1160 0%,#1a0a40 100%);background-color:#1a0a40;-webkit-font-smoothing:antialiased}
.wrap{max-width:920px;margin:0 auto;padding:36px 20px}
h1{font-size:26px;margin:0 0 4px;font-weight:600}.sub{color:var(--muted);margin:0 0 20px}
.tbl{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--border);border-radius:12px;overflow:hidden;font-size:14px}
.tbl th{text-align:left;color:var(--muted);font-weight:600;font-size:12px;padding:10px 14px;border-bottom:1px solid var(--border)}
.tbl td{padding:10px 14px;border-bottom:1px solid var(--border)}.tbl .num{text-align:right}
.tbl a{color:var(--accent);font-weight:600}
footer{color:var(--muted);font-size:12px;text-align:center;margin-top:22px}
</style></head><body><div class="wrap">
<h1>📊 Statistiques des quiz</h1>
<p class="sub">Historique de vos sessions — chaque rapport est généré en fin de partie.</p>
<table class="tbl"><thead><tr><th>Date</th><th>Quiz</th><th class="num">Joueurs</th><th>Vainqueur</th><th>Statut</th><th>Rapport</th></tr></thead>
<tbody>${rows}</tbody></table>
<footer><a href="/" style="color:var(--accent)">← Retour à quizz.cours.lan</a></footer>
</div></body></html>`;
}

/** Page affichée quand l'accès aux stats exige une identification (organisateur LDAP). */
export function buildStatsAuthPage(): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Identification requise</title>
<style>:root{--accent:#ffd23f;--muted:#d8cbf0;--border:rgba(255,255,255,.16)}*{box-sizing:border-box}
body{margin:0;font-family:'Fredoka','Nunito',system-ui,'Segoe UI',Roboto,sans-serif;color:#fff;display:grid;min-height:100vh;place-items:center;
background:radial-gradient(1000px 600px at 50% -10%,rgba(124,58,237,.35) 0%,transparent 60%),url('/bg.svg') center/cover no-repeat fixed,linear-gradient(180deg,#2b1160 0%,#1a0a40 100%);background-color:#1a0a40}
.card{background:rgba(0,0,0,.4);border:1px solid var(--border);border-radius:14px;padding:28px 32px;max-width:420px;text-align:center}
h1{font-size:22px;margin:0 0 8px}p{color:var(--muted);margin:0 0 18px}a{color:var(--accent);font-weight:600}</style>
</head><body><div class="card">
<h1>🔐 Identification requise</h1>
<p>Les statistiques sont réservées à l'organisateur de la session (compte LDAP du cours).<br>
Connectez-vous depuis la page d'accueil du quiz, puis rouvrez l'historique.</p>
<a href="/">← Retour à quizz.cours.lan</a>
</div></body></html>`;
}
