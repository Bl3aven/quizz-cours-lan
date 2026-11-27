// e2e-quiz.mjs — valide le flux complet du quiz contre un serveur local (port 8090)
// Usage : node e2e-quiz.mjs    (serveur attendu sur 127.0.0.1:8090, quiz linux.json présent)
import { io } from 'socket.io-client';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';

const data = JSON.parse(fs.readFileSync('./server/quizzes/linux.json', 'utf8'));
const URL = 'http://127.0.0.1:8090';
const STATS_DIR = process.env.QUIZ_STATS_DIR || './server/quiz-stats';
// jeton d'organisateur signé avec le MÊME secret que le serveur local (auth.ts, défaut dev)
const SECRET = process.env.TOKEN_SECRET || 'jeux-cours-lan-dev-secret';
function makeToken(uid) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const payload = `${uid}:${exp}`;
  const sig = createHmac('sha256', SECRET).update(payload).digest('hex').slice(0, 32);
  return `tok-${Buffer.from(payload).toString('base64url')}.${sig}`;
}
const AUTH = makeToken('prof.test');
const AUTH_OTHER = makeToken('prof.autre');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function connect() {
  return io(URL, { transports: ['websocket'] });
}
// File d'attente par socket : aucune course entre réception et enregistrement de l'écouteur.
function queue(s) {
  const q = [];
  const waits = [];
  s.on('quiz_state', (st) => {
    const w = waits.shift();
    if (w) w(st);
    else q.push(st);
  });
  return () =>
    new Promise((res) => {
      const v = q.shift();
      if (v !== undefined) res(v);
      else waits.push(res);
    });
}

const h = connect();
const a = connect();
const b = connect();
const nextH = queue(h);
const nextA = queue(a);
const nextB = queue(b);

// 0) la création de session exige un organisateur identifié (LDAP) : sans jeton -> refus
const hx = connect();
const nextHx = queue(hx);
let errAuth = null;
hx.on('quiz_error', (e) => {
  errAuth = e.error;
});
hx.emit('quiz_create', { quizId: 'linux' });
await wait(500);
if (errAuth !== 'auth_requis') throw new Error(`création sans auth non refusée: ${errAuth}`);
console.log('AUTH_OK (sans jeton LDAP -> auth_requis)');
hx.close();

// 1) création : l'hôte reçoit le lobby avec le code
h.emit('quiz_create', { quizId: 'linux', auth: AUTH });
const lobby = await nextH();
if (lobby.t !== 'lobby') throw new Error('lobby attendu après création');
const code = lobby.code;
if (!/^[A-Z2-9]{6}$/.test(code)) throw new Error(`code invalide: ${code}`);
console.log('code =', code);

// 2) deux joueurs rejoignent
a.emit('quiz_join', { code, name: 'Alice' });
await nextA();
b.emit('quiz_join', { code, name: 'Bob' });
await nextB();

// 3) déroulé des 50 questions (ordre mélangé à chaque session) : Alice répond juste vite, Bob faux tard
const seen = [];
h.emit('quiz_start');
for (let i = 0; i < data.questions.length; i++) {
  // consommer l'état 'question'
  let st;
  do {
    st = await nextA();
  } while (st.t !== 'question');
  seen.push(st.question);
  // l'ordre étant mélangé, on retrouve la question par son texte
  const q = data.questions.find((x) => x.question === st.question);
  if (!q) throw new Error(`Q${i + 1}: question inconnue du quiz: ${st.question}`);
  await wait(1200);
  a.emit('quiz_answer', { choice: q.correct });
  await wait(1500);
  b.emit('quiz_answer', { choice: (q.correct + 2) % q.options.length });
  // révélation (ne peut arriver qu'après les réponses)
  let r;
  do {
    r = await nextA();
  } while (r.t !== 'reveal');
  if (r.correct !== q.correct) throw new Error(`Q${i + 1}: correct attendu ${q.correct}`);
  if (r.counts[q.correct] !== 1) throw new Error(`Q${i + 1}: counts attendus [1 bonne réponse]`);
  if (r.options[q.correct] !== q.options[q.correct]) throw new Error(`Q${i + 1}: options absentes de la révélation`);
  // hôte : reveal -> scoreboard
  h.emit('quiz_next');
  let board;
  do {
    board = (await nextA()).board;
  } while (board === undefined);
  if (board[0]?.name !== 'Alice' || board[1]?.name !== 'Bob') throw new Error(`Q${i + 1}: classement inattendu`);
  if (!(board[0].score > 0)) throw new Error(`Q${i + 1}: Alice devrait marquer`);
  if (board[1].score !== 0) throw new Error(`Q${i + 1}: Bob ne devrait rien marquer`);
  console.log(`Q${i + 1}/${data.questions.length} OK (Alice ${board[0].score}, Bob ${board[1].score})`);
  // hôte : scoreboard -> question suivante (ou podium après la dernière)
  if (i < data.questions.length - 1) h.emit('quiz_next');
}
// 3bis) le serveur a bien mélangé : toutes les questions, dans un ordre non identique à l'ordre du JSON
const served = new Set(seen);
const authored = data.questions.map((q) => q.question);
if (served.size !== 50 || !authored.every((x) => served.has(x))) {
  throw new Error('le mélange doit être une permutation des 50 questions');
}
if (seen.every((x, i) => x === authored[i])) {
  throw new Error('les questions ne sont PAS mélangées : ordre identique au JSON');
}
console.log('mélange OK : 50 questions, ordre différent du JSON');
// 4) scoreboard final -> podium puis ended
h.emit('quiz_next');
let x;
do {
  x = await nextA();
} while (x.t !== 'podium');
h.emit('quiz_next');
do {
  x = await nextA();
} while (x.t !== 'ended');
// 5) l'administrateur peut quitter : tout le monde reçoit ended(quit), identités libérées
const h2 = connect();
const a2 = connect();
const nextH2 = queue(h2);
const nextA2 = queue(a2);
h2.emit('quiz_create', { quizId: 'linux', auth: AUTH });
const lobby2 = await nextH2();
if (lobby2.t !== 'lobby') throw new Error('lobby attendu après création n°2');
a2.emit('quiz_join', { code: lobby2.code, name: 'Chloé' });
await nextA2();
// la partie démarre puis l'administrateur quitte : une session « quit » doit être archivée
h2.emit('quiz_start');
let stQq;
do {
  stQq = await nextA2();
} while (stQq.t !== 'question');
a2.emit('quiz_answer', { choice: 0 });
await wait(400);
h2.emit('quiz_quit');
let e1;
do {
  e1 = await nextH2();
} while (e1.t !== 'ended');
let e2;
do {
  e2 = await nextA2();
} while (e2.t !== 'ended');
if (!e1.quit || !e2.quit) throw new Error('ended sans drapeau quit');
if (!e1.report || e2.report) throw new Error('ended(quit) : lien de rapport réservé au créateur');
console.log('QUIT OK (host + joueur reçoivent ended, avec quit + rapport)');
// l'hôte a été libéré : il peut recréer une partie immédiatement
h2.emit('quiz_create', { quizId: 'linux', auth: AUTH });
const lobby3 = await nextH2();
if (lobby3.t !== 'lobby') throw new Error('l\'hôte devrait pouvoir recréer après quit');
console.log('RECREATE OK');
// 6) la session est persistante : un rechargement (nouveau socket + jeton) reprend la partie à l'identique
const h3 = connect();
const a3 = connect();
const nextH3 = queue(h3);
const nextA3 = queue(a3);
const tokenP = new Promise((res) => a3.on('quiz_token', (e) => res(e.token)));
h3.emit('quiz_create', { quizId: 'linux', auth: AUTH });
const lobbyR = await nextH3();
if (lobbyR.t !== 'lobby') throw new Error('lobby attendu pour le test de reprise');
a3.emit('quiz_join', { code: lobbyR.code, name: 'Émile' });
await nextA3();
const emileToken = await tokenP;
h3.emit('quiz_start');
let stq;
do {
  stq = await nextA3();
} while (stq.t !== 'question');
// « actualisation de la page » : nouveau socket, même jeton
const a4 = connect();
const nextA4 = queue(a4);
a4.emit('quiz_resume', { token: emileToken });
let stq2;
do {
  stq2 = await nextA4();
} while (stq2.t !== 'question');
if (stq2.pid !== stq.pid) throw new Error('reprise : pid différent');
const qR = data.questions.find((x) => x.question === stq2.question);
a4.emit('quiz_answer', { choice: qR.correct });
h3.emit('quiz_close');
let r4;
do {
  r4 = await nextA4();
} while (r4.t !== 'reveal');
if (r4.counts[qR.correct] !== 1) throw new Error('reprise : la réponse du socket reconnecté n\'est pas comptée');
console.log('RESUME OK (pid conservé, réponse comptée)');
// jeton inconnu => refus propre
const a5 = connect();
let errTok = null;
a5.on('quiz_error', (e) => {
  errTok = e.error;
});
a5.emit('quiz_resume', { token: 'JETONINCONNU' });
await wait(600);
if (errTok !== 'token_invalide') throw new Error('jeton inconnu non refusé');
console.log('TOKEN_INVALIDE OK');
// 7) statistiques : sessions archivées en JSON + rapport HTML, accès réservé au créateur
const statFiles = fs.readdirSync(STATS_DIR).filter((f) => f.endsWith('.json'));
let complete = null;
let quit = null;
for (const f of statFiles) {
  const st = JSON.parse(fs.readFileSync(path.join(STATS_DIR, f), 'utf8'));
  if (st.mode === 'complete') complete = st;
  if (st.mode === 'quit') quit = st;
}
if (!complete) throw new Error('session « complete » non archivée');
if (!quit) throw new Error('session « quit » non archivée');
if (complete.creatorUid !== 'prof.test') throw new Error('stats: creatorUid attendu prof.test');
if (complete.questions.length !== 50) throw new Error(`stats: ${complete.questions.length} questions attendues 50`);
if (complete.players.length !== 2) throw new Error('stats: 2 joueurs attendus');
const alice = complete.players.find((p) => p.name === 'Alice');
const bob = complete.players.find((p) => p.name === 'Bob');
if (!alice || alice.correct !== 50 || alice.wrong !== 0) throw new Error('stats Alice incorrectes');
if (!bob || bob.correct !== 0 || bob.wrong !== 50) throw new Error('stats Bob incorrectes');
if (alice.bestStreak !== 50) throw new Error('stats: meilleure série Alice attendue 50');
if (alice.series.length !== 50) throw new Error('stats: série Alice incomplète');
if (alice.score <= 0 || alice.score !== alice.series[49]) throw new Error('stats: score archivé Alice incorrect');
if (quit.players[0]?.name !== 'Chloé') throw new Error('stats quit: Chloé attendue');
if (!fs.existsSync(path.join(STATS_DIR, complete.id + '.html'))) throw new Error('rapport HTML manquant pour la session complète');
// API : sans jeton -> 401 ; avec le jeton du créateur -> liste ; autre organisateur -> session invisible
const noToken = await fetch(URL + '/quiz-api/stats');
if (noToken.status !== 401) throw new Error('/quiz-api/stats sans jeton: attendu 401');
const apiList = await (await fetch(URL + '/quiz-api/stats', { headers: { Authorization: 'Bearer ' + AUTH } })).json();
if (!apiList.sessions.some((s) => s.id === complete.id)) throw new Error('/quiz-api/stats : session du créateur absente');
if (!apiList.sessions.some((s) => s.id === quit.id)) throw new Error('/quiz-api/stats : session quit absente');
const times = apiList.sessions.map((s) => s.startedAt);
if (times.some((t, i) => i > 0 && t > times[i - 1])) throw new Error('/quiz-api/stats non trié par date');
const otherList = await (await fetch(URL + '/quiz-api/stats', { headers: { Authorization: 'Bearer ' + AUTH_OTHER } })).json();
if (otherList.sessions.some((s) => s.id === complete.id)) throw new Error('stats visibles par un autre organisateur');
// pages HTML : ?t= obligatoire et lié au créateur
const idxNo = await fetch(URL + '/quiz-stats');
if (idxNo.status !== 401) throw new Error('/quiz-stats sans jeton: attendu 401');
const idx = await fetch(URL + '/quiz-stats?t=' + AUTH);
if (idx.status !== 200 || !(await idx.text()).includes('Statistiques des quiz')) throw new Error('index stats non servi');
const idxOther = await fetch(URL + '/quiz-stats?t=' + AUTH_OTHER);
if (idxOther.status !== 200 || (await idxOther.text()).includes(complete.id)) throw new Error('index non filtré par organisateur');
const repNo = await fetch(URL + '/quiz-stats/' + complete.id + '.html');
if (repNo.status !== 401) throw new Error('rapport sans jeton: attendu 401');
const rep = await fetch(URL + '/quiz-stats/' + complete.id + '.html?t=' + AUTH);
if (rep.status !== 200 || !(await rep.text()).includes('Rapport de session')) throw new Error('rapport HTML non servi au créateur');
const repOther = await fetch(URL + '/quiz-stats/' + complete.id + '.html?t=' + AUTH_OTHER);
if (repOther.status !== 404) throw new Error('rapport servi à un autre organisateur (attendu 404)');
// écran ended : le lien de rapport n'est envoyé qu'au créateur (hôte)
if (!e1.report && !e2.report) throw new Error('ended(quit): rapport attendu pour le créateur');
console.log('STATS OK (auth créateur, filtres 401, rapport HTML, API)');
console.log('E2E QUIZ OK');
process.exit(0);
