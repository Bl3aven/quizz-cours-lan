// index.ts — serveur autonome du quiz (quizz.cours.lan)
// Express + Socket.IO, quiz JSON dans <QUIZ_DIR>, rapports HTML dans <QUIZ_STATS_DIR>.
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { QuizHub } from './quizhub.ts';
import { buildStatsAuthPage } from './quizstats.ts';
import { ldapAuthenticate, signToken, verifyToken } from './auth.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8090);
const QUIZ_DIR = process.env.JEUX_QUIZ_DIR || path.resolve(__dirname, '../quizzes');
const QUIZ_WEB_DIR = process.env.JEUX_QUIZ_WEB_DIR || path.resolve(__dirname, '../../quiz/dist');
const QUIZ_STATS_DIR = process.env.JEUX_QUIZ_STATS_DIR || path.resolve(__dirname, '../quiz-stats');

const app = express();
app.use(express.json({ limit: '256kb' }));

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: [/https?:\/\/localhost:\d+$/, /https?:\/\/[\w.-]+\.cours\.lan(:443)?$/, /https?:\/\/jeux\.cours\.lan$/],
    methods: ['GET', 'POST'],
  },
});

const quiz = new QuizHub(io, QUIZ_DIR, QUIZ_STATS_DIR);
setInterval(() => quiz.sweep(), 5 * 60 * 1000).unref();

function bearer(req: express.Request): string | null {
  const h = req.headers.authorization ?? '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

// ---------------------------------------------------------------------------
// Socket.IO — le quiz
// ---------------------------------------------------------------------------
io.on('connection', (sock) => {
  sock.on('quiz_create', (p: { quizId?: string; auth?: string }) => {
    // seul un organisateur identifié via LDAP peut créer une session
    const uid = verifyToken(String(p?.auth ?? ''));
    const res = quiz.create(sock, String(p?.quizId ?? ''), uid);
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('quiz_resume', (p: { token?: string }) => {
    const res = quiz.resume(sock, String(p?.token ?? ''));
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('quiz_join', (p: { code?: string; name?: string }) => {
    const res = quiz.join(sock, String(p?.code ?? ''), String(p?.name ?? ''));
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('quiz_start', () => {
    const res = quiz.start(sock);
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('quiz_answer', (p: { choice?: number }) => {
    const res = quiz.answer(sock, Number(p?.choice));
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('quiz_close', () => {
    const res = quiz.close(sock);
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('quiz_next', () => {
    const res = quiz.next(sock);
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('quiz_quit', () => {
    const res = quiz.quit(sock);
    if (res.error) sock.emit('quiz_error', { error: res.error });
  });
  sock.on('disconnect', () => quiz.leave(sock));
});

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
app.get('/health', (_req, res) => res.json({ ok: true, name: 'quizz-cours-lan', ts: Date.now() }));

// connexion de l'organisateur (annuaire LDAP du cours)
app.post('/portal-api/auth/ldap', async (req, res) => {
  const uid = String(req.body?.uid ?? '').trim();
  const password = String(req.body?.password ?? '');
  if (!uid || !password) return res.status(400).json({ error: 'missing_fields' });
  const user = await ldapAuthenticate(uid, password);
  if (!user) return res.status(401).json({ error: 'invalid_credentials' });
  res.json({ token: signToken(user.uid), uid: user.uid, cn: user.cn });
});

// catalogue des quiz (la bonne réponse ne sort jamais du serveur)
app.get('/quiz-api/quizzes', (_req, res) => res.json({ quizzes: quiz.listMeta() }));

// statistiques : accès réservé à l'organisateur créateur de la session
app.get('/quiz-api/stats', (req, res) => {
  const t = bearer(req);
  const uid = t ? verifyToken(t) : null;
  if (!uid) return res.status(401).json({ error: 'auth_requis' });
  res.json({ sessions: quiz.listStats(uid) });
});

app.get('/quiz-stats', (req, res) => {
  const uid = verifyToken(String(req.query.t ?? ''));
  if (!uid) return res.status(401).type('html').send(buildStatsAuthPage());
  res.type('html').send(quiz.statsIndexHtml(uid, String(req.query.t ?? '')));
});

app.get('/quiz-stats/:file', (req, res) => {
  const uid = verifyToken(String(req.query.t ?? ''));
  if (!uid) return res.status(401).type('html').send(buildStatsAuthPage());
  const id = String(req.params.file ?? '').replace(/\.html$/i, '');
  if (!/^[A-Z0-9-]+$/i.test(id)) return res.status(404).send('<h1>Rapport introuvable</h1>');
  const html = quiz.reportHtml(id, uid);
  if (!html) return res.status(404).send('<h1>Rapport introuvable</h1>');
  res.type('html').send(html);
});

// ---------------------------------------------------------------------------
// SPA statique du quiz
// ---------------------------------------------------------------------------
function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const rel = decodeURIComponent(req.path);
  const file = path.resolve(QUIZ_WEB_DIR, '.' + (rel === '/' ? '/index.html' : rel));
  if (file.startsWith(path.resolve(QUIZ_WEB_DIR)) && isFile(file)) {
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(file);
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(QUIZ_WEB_DIR, 'index.html'));
});

httpServer.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log(`[quizz] server on http://${process.env.HOST || '127.0.0.1'}:${PORT}`);
});
