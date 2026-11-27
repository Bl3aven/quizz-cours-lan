import { io, Socket } from 'socket.io-client';
import { useSyncExternalStore } from 'react';
import type { QProjection } from '@jeux/shared';

type Listener = () => void;

class QuizStore {
  private socket: Socket | null = null;
  private state: QProjection | null = null;
  private err: string | null = null;
  private listeners = new Set<Listener>();
  /** Identité LDAP de l'organisateur (jeton + uid + nom complet), par onglet. */
  private auth: { token: string; uid: string; cn: string } | null = null;
  private authListeners = new Set<Listener>();

  constructor() {
    // l'identification LDAP de l'organisateur survit au rechargement (par onglet)
    try {
      const raw = sessionStorage.getItem('quiz.auth');
      if (raw) this.auth = JSON.parse(raw);
    } catch {
      this.auth = null;
    }
  }

  subscribeAuth = (fn: Listener) => {
    this.authListeners.add(fn);
    return () => {
      this.authListeners.delete(fn);
    };
  };
  getAuth = () => this.auth;
  private notifyAuth() {
    for (const fn of this.authListeners) fn();
  }

  /** Connexion LDAP de l'organisateur (compte du cours). */
  async login(uid: string, password: string): Promise<string | null> {
    try {
      const r = await fetch('/portal-api/auth/ldap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid, password }),
      });
      if (!r.ok) return 'identifiants_invalides';
      const j = await r.json();
      if (!j?.token) return 'identifiants_invalides';
      this.auth = { token: j.token, uid: j.uid, cn: j.cn };
      sessionStorage.setItem('quiz.auth', JSON.stringify(this.auth));
      this.notifyAuth();
      return null;
    } catch {
      return 'ldap_indisponible';
    }
  }

  logout() {
    this.auth = null;
    sessionStorage.removeItem('quiz.auth');
    this.notifyAuth();
  }

  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getState = (): QProjection | null => this.state;
  getError = (): string | null => this.err;

  private ensure() {
    if (this.socket) return;
    const s = io({ transports: ['websocket'] });
    s.on('quiz_state', (st: QProjection) => {
      // partie terminée (ou quittée) : le jeton de reprise n'a plus d'utilité
      if (st.t === 'ended') sessionStorage.removeItem('quiz.token');
      this.state = st;
      this.err = null;
      this.notify();
    });
    s.on('quiz_token', (e: { token?: string }) => {
      // jeton de reprise de session (par ONGLET : sessionStorage) : survit à un rechargement de page
      if (e?.token) {
        sessionStorage.setItem('quiz.token', e.token);
        // l'intention « rejoindre » est consommée : on retire ?join de l'URL pour que le refresh reprenne
        if (new URLSearchParams(location.search).has('join')) {
          history.replaceState(null, '', location.pathname + location.hash);
        }
      }
    });
    s.on('quiz_error', (e: { error?: string }) => {
      if (e?.error === 'token_invalide') sessionStorage.removeItem('quiz.token');
      this.err = e?.error ?? 'erreur';
      this.notify();
    });
    s.on('connect', () => {
      // reconnexion (ou rechargement) : on reprend la partie en cours si un jeton existe
      const t = sessionStorage.getItem('quiz.token');
      if (t) s.emit('quiz_resume', { token: t });
    });
    s.on('connect_error', () => {
      this.err = 'connexion';
      this.notify();
    });
    this.socket = s;
  }

  /** Reprend une partie en cours si un jeton de session existe (après rechargement). */
  resume() {
    this.ensure();
    const t = sessionStorage.getItem('quiz.token');
    if (t) this.socket!.emit('quiz_resume', { token: t });
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }

  create(quizId: string) {
    this.ensure();
    // création réservée à un organisateur identifié via LDAP
    this.socket!.emit('quiz_create', { quizId, auth: this.auth?.token ?? '' });
  }
  join(code: string, name: string) {
    this.ensure();
    this.socket!.emit('quiz_join', { code: code.trim().toUpperCase(), name: name.trim() });
  }
  start() {
    this.socket?.emit('quiz_start');
  }
  answer(choice: number) {
    this.socket?.emit('quiz_answer', { choice });
  }
  close() {
    this.socket?.emit('quiz_close');
  }
  next() {
    this.socket?.emit('quiz_next');
  }
  quit() {
    this.socket?.emit('quiz_quit');
  }
}

export const quiz = new QuizStore();

export function useQuiz() {
  const state = useSyncExternalStore(quiz.subscribe, quiz.getState);
  const err = useSyncExternalStore(quiz.subscribe, quiz.getError);
  return { state, err };
}

export function useAuth() {
  const auth = useSyncExternalStore(quiz.subscribeAuth, quiz.getAuth);
  return auth;
}
