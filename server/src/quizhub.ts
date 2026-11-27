import { Server, Socket } from 'socket.io';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Quiz, QuizMeta, QBoardEntry, QProjection, scoreAnswer, shuffleQuestions, validateQuiz } from '@jeux/shared';
import { SessionStats, StatsQuestion, StatsMeta, buildSessionReportHtml, buildStatsIndexHtml, buildStatsAuthPage } from './quizstats.ts';

interface QPlayer {
  pid: string;
  name: string;
  score: number;
  answers: ({ choice: number; at: number } | null)[];
  connected: boolean;
  /** statistique cumulative de la question en cours (série de bonnes réponses consécutives). */
  streak: number;
}

type QPhase = 'lobby' | 'question' | 'reveal' | 'scoreboard' | 'podium' | 'ended';

interface QRoom {
  code: string;
  quiz: Quiz;
  hostPid: string;
  players: Map<string, QPlayer>;
  members: Map<string, string>; // socketId -> pid (hôte inclus)
  qIndex: number;
  startAt: number;
  timer: NodeJS.Timeout | null;
  phase: QPhase;
  emptySince: number; // 0 = non vide ; sinon timestamp où la salle s'est vidée (grâce de reprise)
  /** Statistiques de la session (créées au démarrage, écrites en fin de partie). */
  stats: SessionStats | null;
  /** Identifiant de la session (nom de fichier du rapport), null tant que la partie n'a pas démarré. */
  statsId: string | null;
  statsRecorded: boolean;
  /** UID LDAP de l'organisateur (créateur de la session) — seul créateur autorisé sur les stats. */
  creatorUid: string | null;
}

function makeCode(): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 6; i++) c += chars[Math.floor(Math.random() * chars.length)];
  return c;
}

function makeToken(): string {
  return randomUUID().replace(/-/g, '');
}

export class QuizHub {
  private rooms = new Map<string, QRoom>();
  private quizCache = new Map<string, { mtime: number; quiz: Quiz | null }>();
  /** Identité par socket : socketId -> {code, pid}. Source de vérité pour tout `quiz_*`. */
  private members = new Map<string, { code: string; pid: string }>();
  /** Jeton de reprise : token -> {code, pid, name}. Permet de retrouver son identité après un rechargement. */
  private tokens = new Map<string, { code: string; pid: string; name: string }>();
  /** Gains de la dernière question par room (pour la phase reveal). */
  private lastGains = new Map<string, Record<string, number>>();

  constructor(private io: Server, private quizDir: string, private statsDir: string) {}

  // ---- quiz JSON (source : <quizDir>/<id>.json, rechargé si mtime change) ----
  private loadQuiz(id: string): Quiz | null {
    const file = path.join(this.quizDir, `${id}.json`);
    try {
      const st = fs.statSync(file);
      const cached = this.quizCache.get(id);
      if (cached && cached.mtime === st.mtimeMs) return cached.quiz;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const ok = validateQuiz(raw) && raw.id === id;
      this.quizCache.set(id, { mtime: st.mtimeMs, quiz: ok ? raw : null });
      return ok ? raw : null;
    } catch {
      this.quizCache.set(id, { mtime: 0, quiz: null });
      return null;
    }
  }

  listMeta(): QuizMeta[] {
    const out: QuizMeta[] = [];
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.quizDir).filter((f) => f.endsWith('.json'));
    } catch {
      return out;
    }
    for (const f of files.sort()) {
      const q = this.loadQuiz(f.slice(0, -5));
      if (q) out.push({ id: q.id, title: q.title, questionCount: q.questions.length, theme: q.theme ?? 'quiz' });
    }
    return out;
  }

  // ---- sessions ----
  create(sock: Socket, quizId: string, uid: string | null): { code?: string; error?: string } {
    if (this.members.get(sock.id)) return { error: 'deja_en_jeu' };
    // seul un organisateur identifié via LDAP peut créer une session
    if (!uid) return { error: 'auth_requis' };
    const quiz = this.loadQuiz(String(quizId));
    if (!quiz) return { error: 'quiz_inconnu' };
    let code = makeCode();
    while (this.rooms.has(code)) code = makeCode();
    const hostPid = randomUUID();
    const room: QRoom = {
      code,
      // Questions mélangées : ordre différent à chaque session (tous les joueurs voient le même).
      quiz: { ...quiz, questions: shuffleQuestions(quiz.questions) },
      hostPid,
      players: new Map(),
      members: new Map([[sock.id, hostPid]]),
      qIndex: 0,
      startAt: 0,
      timer: null,
      phase: 'lobby',
      emptySince: 0,
      stats: null,
      statsId: null,
      statsRecorded: false,
      creatorUid: uid,
    };
    this.rooms.set(code, room);
    this.members.set(sock.id, { code, pid: hostPid });
    const token = makeToken();
    this.tokens.set(token, { code, pid: hostPid, name: '' });
    sock.emit('quiz_token', { token });
    sock.join(`q:${code}`);
    this.bump(room);
    return { code };
  }

  join(sock: Socket, codeRaw: string, nameRaw: string): { error?: string } {
    const code = String(codeRaw ?? '').trim().toUpperCase();
    const name = String(nameRaw ?? '').trim().slice(0, 24);
    if (!code || !name) return { error: 'champs_manquants' };
    if (this.members.get(sock.id)) return { error: 'deja_en_jeu' };
    const room = this.rooms.get(code);
    if (!room) return { error: 'partie_introuvable' };
    if (room.phase !== 'lobby') return { error: 'partie_commencee' };
    const taken = [...room.players.values()].some((p) => p.name.toLowerCase() === name.toLowerCase());
    if (taken) return { error: 'nom_pris' };
    const pid = randomUUID();
    room.players.set(pid, { pid, name, score: 0, answers: [], connected: true, streak: 0 });
    room.members.set(sock.id, pid);
    this.members.set(sock.id, { code: room.code, pid });
    const token = makeToken();
    this.tokens.set(token, { code: room.code, pid, name });
    sock.emit('quiz_token', { token });
    sock.join(`q:${room.code}`);
    this.bump(room);
    return {};
  }

  /**
   * Reprise de session : rebranche le socket (souvent un NOUVEAU socket après rechargement de la page)
   * sur l'identité associée au jeton. Si l'ancien socket est encore là, il est délogué de la salle.
   */
  resume(sock: Socket, tokenRaw: string): { error?: string } {
    const token = String(tokenRaw ?? '').trim();
    if (!token) return { error: 'token_invalide' };
    const ident = this.tokens.get(token);
    if (!ident) return { error: 'token_invalide' };
    const room = this.rooms.get(ident.code);
    if (!room) {
      this.tokens.delete(token);
      return { error: 'token_invalide' };
    }
    // déjà lié à ce socket sans changement : rien à faire
    const cur = this.members.get(sock.id);
    if (cur && cur.code === room.code && cur.pid === ident.pid) return {};
    // un autre socket portait peut-être encore cette identité (rechargement avant déconnexion) : on le déloge
    for (const [sid, pid] of room.members) {
      if (pid === ident.pid && sid !== sock.id) {
        room.members.delete(sid);
        this.members.delete(sid);
        this.io.sockets.sockets.get(sid)?.leave(`q:${room.code}`);
      }
    }
    room.members.set(sock.id, ident.pid);
    this.members.set(sock.id, ident);
    let p = room.players.get(ident.pid);
    if (!p) {
      // joueur parti au lobby : le compte est recréé à l'identique
      p = { pid: ident.pid, name: ident.name || 'Joueur', score: 0, answers: [], connected: true, streak: 0 };
      room.players.set(ident.pid, p);
    }
    p.connected = true;
    room.emptySince = 0;
    sock.join(`q:${room.code}`);
    this.bump(room);
    return {};
  }

  start(sock: Socket): { error?: string } {
    const room = this.hostRoom(sock);
    if (!room) return { error: 'pas_hote' };
    if (room.phase !== 'lobby') return { error: 'phase_invalide' };
    this.initStats(room);
    this.beginQuestion(room);
    return {};
  }

  answer(sock: Socket, choice: number): { error?: string } {
    const m = this.members.get(sock.id);
    if (!m) return { error: 'pas_connecte' };
    const room = this.rooms.get(m.code);
    const p = room?.players.get(m.pid);
    if (!room || !p) return { error: 'pas_joueur' };
    if (room.phase !== 'question') return { error: 'pas_de_question' };
    const q = room.quiz.questions[room.qIndex];
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return { error: 'reponse_invalide' };
    if (p.answers[room.qIndex] !== null && p.answers[room.qIndex] !== undefined) return { error: 'deja_repondu' };
    p.answers[room.qIndex] = { choice, at: Date.now() };
    const remaining = [...room.players.values()].filter(
      (x) => x.connected && (x.answers[room.qIndex] ?? null) === null
    );
    if (remaining.length === 0) this.lock(room);
    else this.bump(room);
    return {};
  }

  /** Hôte : ferme la question en cours (révélation immédiate). */
  close(sock: Socket): { error?: string } {
    const room = this.hostRoom(sock);
    if (!room) return { error: 'pas_hote' };
    if (room.phase !== 'question') return { error: 'phase_invalide' };
    this.lock(room);
    return {};
  }

  /** Hôte : reveal -> scoreboard ; scoreboard -> question suivante | podium ; podium -> ended. */
  next(sock: Socket): { error?: string } {
    const room = this.hostRoom(sock);
    if (!room) return { error: 'pas_hote' };
    if (room.phase === 'reveal') {
      this.showBoard(room);
      return {};
    }
    if (room.phase === 'scoreboard') {
      room.qIndex++;
      if (room.qIndex >= room.quiz.questions.length) {
        room.phase = 'podium';
        // fin de la session : le rapport est écrit immédiatement
        this.record(room, 'complete');
        this.bump(room);
      } else {
        this.beginQuestion(room);
      }
      return {};
    }
    if (room.phase === 'podium') {
      room.phase = 'ended';
      this.bump(room);
      return {};
    }
    return { error: 'phase_invalide' };
  }

  /** Hôte : quitte la partie (tout le monde reçoit l'écran de fin) et libère la salle. */
  quit(sock: Socket): { error?: string } {
    const room = this.hostRoom(sock);
    if (!room) return { error: 'pas_hote' };
    this.record(room, 'quit');
    const board = this.board(room);
    for (const [sid, pid] of room.members) {
      const s = this.io.sockets.sockets.get(sid);
      // rapport visible uniquement par le créateur (l'hôte)
      const report = pid === room.hostPid && room.statsId ? `/quiz-stats/${room.statsId}.html` : null;
      if (s) s.emit('quiz_state', { t: 'ended', board, host: pid === room.hostPid, pid, quit: true, report });
    }
    for (const sid of room.members.keys()) this.members.delete(sid);
    this.deleteRoom(room);
    return {};
  }

  leave(sock: Socket) {
    const m = this.members.get(sock.id);
    if (!m) return;
    this.members.delete(sock.id);
    const room = this.rooms.get(m.code);
    if (!room) return;
    room.members.delete(sock.id);
    const p = room.players.get(m.pid);
    if (room.phase === 'lobby' && p) room.players.delete(m.pid);
    else if (p) p.connected = false;
    sock.leave(`q:${m.code}`);
    // La salle n'est PAS supprimée immédiatement : on laisse une grâce de reprise (sweep nettoiera).
    if (room.members.size === 0) {
      if (room.emptySince === 0) room.emptySince = Date.now();
    } else {
      room.emptySince = 0;
      this.bump(room);
    }
  }

  sweep() {
    for (const room of [...this.rooms.values()]) {
      if (room.members.size === 0 && room.emptySince > 0 && Date.now() - room.emptySince > 120_000) {
        this.deleteRoom(room);
      }
    }
  }

  // ---- internes ----
  private hostRoom(sock: Socket): QRoom | null {
    const m = this.members.get(sock.id);
    if (!m) return null;
    const room = this.rooms.get(m.code);
    return room && m.pid === room.hostPid ? room : null;
  }
  private deleteRoom(room: QRoom) {
    // partie commencée mais jamais terminée (salle purgée par le sweep) : on archive ce qui existe
    this.record(room, 'abandon');
    if (room.timer) clearTimeout(room.timer);
    this.rooms.delete(room.code);
    this.lastGains.delete(room.code);
    for (const [t, v] of this.tokens) {
      if (v.code === room.code) this.tokens.delete(t);
    }
    for (const sid of room.members.keys()) {
      this.io.sockets.sockets.get(sid)?.leave(`q:${room.code}`);
    }
  }

  private beginQuestion(room: QRoom) {
    const q = room.quiz.questions[room.qIndex];
    room.phase = 'question';
    room.startAt = Date.now();
    for (const p of room.players.values()) {
      while (p.answers.length < room.qIndex) p.answers.push(null);
      if (p.answers.length === room.qIndex) p.answers.push(null);
    }
    this.lastGains.delete(room.code);
    room.timer = setTimeout(() => this.lock(room), q.timeMs);
    this.bump(room);
  }

  /** Verrou : calcule les gains (serveur = source de vérité du temps), phase reveal (6 s),
   *  et enregistre les statistiques de la question dans les stats de session. */
  private lock(room: QRoom) {
    if (room.phase !== 'question') return;
    if (room.timer) clearTimeout(room.timer);
    const q = room.quiz.questions[room.qIndex];
    const counts = new Array(q.options.length).fill(0) as number[];
    const gains: Record<string, number> = {};
    const st = room.stats;
    let sumMs = 0;
    let answered = 0;
    for (const p of room.players.values()) {
      const a = p.answers[room.qIndex];
      const sp = st?.players.find((x) => x.pid === p.pid);
      if (a) {
        counts[a.choice]++;
        const elapsed = Math.min(Math.max(a.at - room.startAt, 0), q.timeMs);
        const g = scoreAnswer(a.choice === q.correct, elapsed, q.timeMs);
        gains[p.pid] = g;
        p.score += g;
        if (sp) {
          sp.answeredCount++;
          sp.totalMs += elapsed;
          sumMs += elapsed;
          answered++;
          if (a.choice === q.correct) {
            sp.correct++;
            p.streak++;
            if (p.streak > sp.bestStreak) sp.bestStreak = p.streak;
          } else {
            sp.wrong++;
            p.streak = 0;
          }
          sp.series.push(p.score);
        }
      } else if (sp) {
        sp.noanswer++;
        p.streak = 0;
        sp.series.push(p.score);
      }
      if (sp) sp.score = p.score;
    }
    if (st) {
      st.questions.push({
        index: room.qIndex,
        question: q.question,
        options: q.options,
        correct: q.correct,
        timeMs: q.timeMs,
        counts,
        answered,
        correctCount: counts[q.correct] ?? 0,
        avgMs: answered ? Math.round(sumMs / answered) : null,
      });
    }
    this.lastGains.set(room.code, gains);
    room.phase = 'reveal';
    room.timer = setTimeout(() => this.showBoard(room), 6000);
    this.bump(room);
  }

  private showBoard(room: QRoom) {
    if (room.phase !== 'reveal') return;
    if (room.timer) clearTimeout(room.timer);
    room.phase = 'scoreboard';
    this.bump(room);
  }

  private board(room: QRoom): QBoardEntry[] {
    return [...room.players.values()]
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'fr'))
      .map((p) => ({ pid: p.pid, name: p.name, score: p.score }));
  }

  private proj(room: QRoom, pid: string): QProjection {
    const host = pid === room.hostPid;
    const base = { host, pid };
    const p = room.players.get(pid);
    if (room.phase === 'lobby') {
      return {
        t: 'lobby',
        code: room.code,
        quizTitle: room.quiz.title,
        qCount: room.quiz.questions.length,
        players: [...room.players.values()].map((x) => ({ name: x.name })),
        ...base,
      };
    }
    if (room.phase === 'question') {
      const q = room.quiz.questions[room.qIndex];
      const answered = [...room.players.values()].filter((x) => (x.answers[room.qIndex] ?? null) !== null).length;
      const players = [...room.players.values()].filter((x) => x.connected).length;
      return {
        t: 'question',
        index: room.qIndex,
        total: room.quiz.questions.length,
        question: q.question,
        options: q.options,
        timeMs: q.timeMs,
        endsAt: room.startAt + q.timeMs,
        answered,
        players,
        yourAnswer: p && p.answers[room.qIndex] ? p.answers[room.qIndex]!.choice : null,
        ...base,
      };
    }
    if (room.phase === 'reveal') {
      const q = room.quiz.questions[room.qIndex];
      const counts = new Array(q.options.length).fill(0) as number[];
      for (const x of room.players.values()) {
        const a = x.answers[room.qIndex];
        if (a) counts[a.choice]++;
      }
      return {
        t: 'reveal',
        index: room.qIndex,
        total: room.quiz.questions.length,
        correct: q.correct,
        counts,
        options: q.options,
        gains: this.lastGains.get(room.code) ?? {},
        yourAnswer: p && p.answers[room.qIndex] ? p.answers[room.qIndex]!.choice : null,
        yourGain: p ? (this.lastGains.get(room.code)?.[p.pid] ?? 0) : 0,
        explain: q.explain,
        ...base,
      };
    }
    const board = this.board(room);
    if (room.phase === 'scoreboard') return { t: 'scoreboard', index: room.qIndex, total: room.quiz.questions.length, board, ...base };
    if (room.phase === 'podium') return { t: 'podium', board, ...base };
    // le rapport de session n'est visible que par le créateur (l'hôte)
    const report = pid === room.hostPid && room.statsId ? `/quiz-stats/${room.statsId}.html` : null;
    return { t: 'ended', board, report, ...base };
  }

  // ---- statistiques de session (JSON + rapport HTML) ----

  private initStats(room: QRoom) {
    const now = Date.now();
    room.stats = {
      // id lisible : code de session + horodatage (une salle ne vit qu'une partie)
      id: `${room.code}-${now}`,
      quizId: room.quiz.id,
      title: room.quiz.title,
      creatorUid: room.creatorUid ?? null,
      startedAt: now,
      endedAt: 0,
      mode: 'quit',
      questions: [],
      players: [...room.players.values()].map((p) => ({
        pid: p.pid,
        name: p.name,
        score: 0,
        correct: 0,
        wrong: 0,
        noanswer: 0,
        totalMs: 0,
        answeredCount: 0,
        bestStreak: 0,
        series: [],
      })),
    };
    room.statsId = room.stats.id;
    room.statsRecorded = false;
  }

  /** Écrit le JSON + le rapport HTML de la session (une seule fois). */
  private record(room: QRoom, mode: SessionStats['mode']) {
    const st = room.stats;
    if (!st || room.statsRecorded) return;
    room.statsRecorded = true;
    st.endedAt = Date.now();
    st.mode = mode;
    try {
      fs.mkdirSync(this.statsDir, { recursive: true });
      fs.writeFileSync(path.join(this.statsDir, `${st.id}.json`), JSON.stringify(st));
      fs.writeFileSync(path.join(this.statsDir, `${st.id}.html`), buildSessionReportHtml(st));
    } catch (e) {
      console.error('[quiz-stats] échec d\'écriture du rapport :', e);
    }
  }

  /** Métadonnées des sessions archivées par un organisateur, les plus récentes d'abord. */
  listStats(uid: string | null): StatsMeta[] {
    const out: StatsMeta[] = [];
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.statsDir).filter((f) => f.endsWith('.json'));
    } catch {
      return out;
    }
    for (const f of files) {
      try {
        const st = JSON.parse(fs.readFileSync(path.join(this.statsDir, f), 'utf8')) as SessionStats;
        // accès réservé au créateur de la session (sessions anciennes sans créateur : invisibles)
        if (!uid || !st.creatorUid || st.creatorUid !== uid) continue;
        const winner = [...st.players].sort((a, b) => b.score - a.score)[0];
        out.push({
          id: st.id,
          title: st.title,
          creatorUid: st.creatorUid,
          startedAt: st.startedAt,
          endedAt: st.endedAt,
          mode: st.mode,
          players: st.players.length,
          winner: winner?.name ?? null,
        });
      } catch {
        // fichier corrompu : ignoré
      }
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }

  /** Page HTML listant les sessions archivées de l'organisateur (liens porteurs du jeton). */
  statsIndexHtml(uid: string, token: string): string {
    return buildStatsIndexHtml(this.listStats(uid), token);
  }

  /** Contenu du rapport HTML d'une session (réservé au créateur), ou null si interdit/absent. */
  reportHtml(id: string, uid: string): string | null {
    try {
      const st = JSON.parse(fs.readFileSync(path.join(this.statsDir, `${id}.json`), 'utf8')) as SessionStats;
      if (!st.creatorUid || st.creatorUid !== uid) return null;
      return fs.readFileSync(path.join(this.statsDir, `${id}.html`), 'utf8');
    } catch {
      return null;
    }
  }

  private bump(room: QRoom) {
    for (const [sid, pid] of room.members) {
      const s = this.io.sockets.sockets.get(sid);
      if (s) s.emit('quiz_state', this.proj(room, pid));
    }
  }
}
