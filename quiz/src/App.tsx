import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import QRCode from 'qrcode';
import type { QBoardEntry, QProjection } from '@jeux/shared';
import { quiz, useQuiz, useAuth } from './store';

const ERR_FR: Record<string, string> = {
  quiz_inconnu: 'Quiz introuvable',
  partie_introuvable: 'Partie introuvable : vérifiez le code',
  partie_commencee: 'Cette partie a déjà commencé',
  nom_pris: 'Ce pseudo est déjà pris, choisissez-en un autre',
  champs_manquants: 'Entrez un pseudo et un code',
  deja_en_jeu: 'Vous êtes déjà dans une partie',
  deja_repondu: 'Réponse déjà envoyée',
  pas_de_question: 'Aucune question en cours',
  pas_hote: 'Seul le professeur peut faire ça',
  phase_invalide: 'Action impossible pour le moment',
  connexion: 'Connexion au serveur…',
  erreur: 'Oups, un problème est survenu',
  token_invalide: 'Session expirée : cette partie n\'existe plus',
  auth_requis: 'Identifiez-vous (compte LDAP) pour créer un quiz',
  identifiants_invalides: 'Identifiants incorrects',
  ldap_indisponible: 'Annuaire LDAP injoignable',
};

const OPT_LABEL = ['▲', '◆', '■', '●'];
const OPT_COLOR = ['#e21b3c', '#1368ce', '#d89e00', '#26890c'];

export function App() {
  const { state, err } = useQuiz();
  // Reprise de session : si un jeton existe (rechargement de page), on se rebranche à la partie.
  // Sauf si l'URL contient ?join= : on exprime l'intention de REJOINDRE (formulaire, pas de reprise).
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('join')) quiz.resume();
  }, []);
  if (!state) return <Landing err={err} />;
  let screen: JSX.Element;
  switch (state.t) {
    case 'lobby':
      screen = <Lobby err={err} state={state} />;
      break;
    case 'question':
      screen = <Question err={err} state={state} />;
      break;
    case 'reveal':
      screen = <Reveal err={err} state={state} />;
      break;
    case 'scoreboard':
      screen = <Scoreboard err={err} state={state} />;
      break;
    case 'podium':
      screen = <Podium err={err} state={state} />;
      break;
    case 'ended':
      screen = <Ended err={err} state={state} />;
      break;
  }
  return (
    <>
      {/* L'administrateur peut quitter à tout moment, depuis n'importe quel écran. */}
      {state.host && state.t !== 'ended' && (
        <button
          className="quit-fab"
          onClick={() => {
            if (window.confirm('Quitter la partie ?')) quiz.quit();
          }}
        >
          ✕ Quitter
        </button>
      )}
      {screen}
    </>
  );
}

function useNow(interval = 250) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(id);
  }, [interval]);
  return now;
}

function Landing({ err }: { err: string | null }) {
  const auth = useAuth();
  const [mode, setMode] = useState<'home' | 'host' | 'player'>('home');
  const [quizzes, setQuizzes] = useState<{ id: string; title: string; questionCount: number }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(() => sessionStorage.getItem('quiz.name') ?? '');
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get('join') ?? '');
  const [localErr, setLocalErr] = useState<string | null>(null);
  const [uid, setUid] = useState('');
  const [pwd, setPwd] = useState('');

  useEffect(() => {
    if (mode !== 'host' || !auth || quizzes) return;
    fetch('/quiz-api/quizzes')
      .then((r) => r.json())
      .then((j) => setQuizzes(j.quizzes ?? []))
      .catch(() => setQuizzes([]));
  }, [mode, auth, quizzes]);

  const msg = err ? (ERR_FR[err] ?? err) : localErr;
  const joinParam = useMemo(() => new URLSearchParams(location.search).get('join') ?? '', []);

  useEffect(() => {
    if (joinParam) setMode('player');
  }, [joinParam]);

  function create(id: string) {
    setLocalErr(null);
    setBusy(true);
    quiz.create(id);
  }
  function joinNow() {
    setLocalErr(null);
    if (!name.trim() || !code.trim()) {
      setLocalErr('Entrez un pseudo et un code');
      return;
    }
    sessionStorage.setItem('quiz.name', name.trim());
    setBusy(true);
    quiz.join(code, name);
  }
  async function doLogin() {
    setLocalErr(null);
    if (!uid.trim() || !pwd) {
      setLocalErr('Entrez votre identifiant et votre mot de passe');
      return;
    }
    const e = await quiz.login(uid.trim(), pwd);
    if (e) setLocalErr(ERR_FR[e] ?? e);
  }

  return (
    <div className="land">
      <h1>Quiz · cours.lan</h1>
      {msg && <div className="err">{msg}</div>}
      {mode === 'home' && (
        <div className="cards">
          <div className="card">
            <h2>👨‍🏫 Créer un quiz</h2>
            <p>Réservé à l'organisateur (connexion LDAP). Les autres joueurs ne peuvent que rejoindre.</p>
            <button className="btn primary" onClick={() => setMode('host')}>
              Créer
            </button>
          </div>
          <div className="card">
            <h2>📱 Rejoindre</h2>
            <p>Entrez le code affiché par le professeur.</p>
            <button className="btn primary" onClick={() => setMode('player')}>
              Rejoindre
            </button>
          </div>
        </div>
      )}
      {mode === 'host' && !auth && (
        <div className="card">
          <h2>Connexion organisateur</h2>
          <p className="wait">Identifiez-vous avec votre compte du cours (LDAP) pour créer une session.</p>
          <input
            className="field"
            placeholder="Identifiant (ex. mtournayre)"
            value={uid}
            autoComplete="username"
            onChange={(e) => setUid(e.target.value)}
          />
          <input
            className="field"
            placeholder="Mot de passe"
            type="password"
            value={pwd}
            autoComplete="current-password"
            onChange={(e) => setPwd(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && doLogin()}
          />
          <button className="btn primary" onClick={doLogin}>
            Se connecter
          </button>
          <button className="btn ghost" onClick={() => setMode('home')}>
            Retour
          </button>
        </div>
      )}
      {mode === 'host' && auth && (
        <div className="card">
          <h2>Choisissez un quiz</h2>
          <p className="wait">
            Connecté en tant que <strong>{auth.cn}</strong> ({auth.uid})
          </p>
          {!quizzes && <p className="wait">Chargement…</p>}
          {quizzes && quizzes.length === 0 && <p className="wait">Aucun quiz disponible.</p>}
          {quizzes?.map((q) => (
            <button key={q.id} className="btn ghost quiz-item" disabled={busy} onClick={() => create(q.id)}>
              {q.title} <span className="muted">({q.questionCount} questions)</span>
            </button>
          ))}
          <div className="btn-row">
            <button
              className="btn primary"
              onClick={() => location.assign('/quiz-stats?t=' + encodeURIComponent(auth.token))}
            >
              📊 Historique des sessions
            </button>
            <button className="btn ghost" onClick={() => quiz.logout()}>
              Déconnexion
            </button>
            <button className="btn ghost" onClick={() => setMode('home')}>
              Retour
            </button>
          </div>
        </div>
      )}
      {mode === 'player' && (
        <div className="card">
          <h2>Rejoindre la partie</h2>
          <input
            className="field"
            placeholder="Votre pseudo"
            value={name}
            maxLength={24}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="field"
            placeholder="Code de session"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
          />
          <button className="btn primary" disabled={busy} onClick={joinNow}>
            Rejoindre
          </button>
          <button className="btn ghost" onClick={() => setMode('home')}>
            Retour
          </button>
        </div>
      )}
    </div>
  );
}

function Lobby({ state, err }: { state: Extract<QProjection, { t: 'lobby' }>; err: string | null }) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!state.host) return;
    QRCode.toDataURL(`https://quizz.cours.lan/?join=${state.code}`, { width: 260, margin: 1 })
      .then(setQr)
      .catch(() => setQr(null));
  }, [state.code, state.host]);
  return (
    <div className="q-screen">
      <div className="topline">
        <span>{state.quizTitle}</span>
        <span>{state.players.length} joueur(s)</span>
      </div>
      {err && <div className="err">{ERR_FR[err] ?? err}</div>}
      {state.host ? (
        <div className="code-box">
          <span className="code">{state.code}</span>
          <p className="wait">Scannez le QR ou entrez le code sur quizz.cours.lan</p>
          {qr ? <img className="qr" src={qr} alt="QR de connexion" /> : <p className="wait">QR…</p>}
          <button className="btn primary" onClick={() => quiz.start()}>
            Démarrer
          </button>
        </div>
      ) : (
        <p className="wait">Vous êtes dans la partie ! En attente du professeur…</p>
      )}
      <ul className="players">
        {state.players.map((p, i) => (
          <li key={i}>{p.name}</li>
        ))}
      </ul>
    </div>
  );
}

function Question({ state, err }: { state: Extract<QProjection, { t: 'question' }>; err: string | null }) {
  const now = useNow(200);
  const remain = Math.max(0, state.endsAt - now);
  const pct = Math.max(0, Math.min(100, (100 * remain) / state.timeMs));
  const secs = Math.ceil(remain / 1000);
  const late = pct < 25;
  const options = state.options.map((o, i) => (
    <button
      key={i}
      className={`opt opt-${i}`}
      disabled={state.yourAnswer !== null}
      onClick={() => quiz.answer(i)}
    >
      <span className="shape">{OPT_LABEL[i]}</span>
      <span className="opt-text">{o}</span>
      {state.yourAnswer === i && <span className="chosen">✓</span>}
    </button>
  ));
  // Téléphone : uniquement les cases (couleur + logo), la question vit sur l'écran du professeur.
  // La barre de temps s'affiche aussi en bas, comme sur le grand écran.
  if (!state.host) {
    return (
      <div className="q-screen player q-with-bottom">
        <div className="opts">{options}</div>
        {err && <div className="err">{ERR_FR[err] ?? err}</div>}
        {state.yourAnswer !== null && <p className="wait">Réponse envoyée !</p>}
        <div className="q-bottom">
          <div className="timerbar">
            <div className={late ? 'late' : ''} style={{ width: `${pct}%` }} />
          </div>
          <span className={`timer-num ${late ? 'late' : ''}`}>{secs}s</span>
        </div>
      </div>
    );
  }
  return (
    <div className="q-screen q-with-bottom">
      <div className="topline">
        <span>
          Question {state.index + 1}/{state.total}
        </span>
        <span>
          {state.answered}/{state.players} réponses
        </span>
        <button className="btn ghost" onClick={() => quiz.close()}>
          Suivant
        </button>
      </div>
      {err && <div className="err">{ERR_FR[err] ?? err}</div>}
      <h1 className="q-text">{state.question}</h1>
      <div className="opts">{options}</div>
      {/* Barre de temps en bas de l'écran (question uniquement) */}
      <div className="q-bottom">
        <div className="timerbar">
          <div className={late ? 'late' : ''} style={{ width: `${pct}%` }} />
        </div>
        <span className={`timer-num ${late ? 'late' : ''}`}>{secs}s</span>
      </div>
    </div>
  );
}

function Reveal({ state, err }: { state: Extract<QProjection, { t: 'reveal' }>; err: string | null }) {
  const total = state.counts.reduce((s, n) => s + (n ?? 0), 0) || 1;
  return (
    <div className="q-screen">
      <div className="topline">
        <span>Réponse !</span>
        <span>
          Question {state.index + 1}/{state.total}
        </span>
      </div>
      {err && <div className="err">{ERR_FR[err] ?? err}</div>}
      <h1 className="q-text">
        {OPT_LABEL[state.correct]} {state.options[state.correct]}
      </h1>
      {/* Graph de répartition (barres par option, comme Kahoot) */}
      <div className="dist">
        {state.options.map((o, i) => {
          const n = state.counts[i] ?? 0;
          const pct = Math.round((100 * n) / total);
          return (
            <div key={i} className={`dist-row ${i === state.correct ? 'good' : ''}`}>
              <div className="dist-fill" style={{ width: `${pct}%`, background: OPT_COLOR[i] }} />
              <span className="shape">{OPT_LABEL[i]}</span>
              <span className="dist-text">{o}</span>
              <span className="dist-count">
                {n} · {pct}%
              </span>
              {i === state.correct && <span className="chosen">✓</span>}
            </div>
          );
        })}
      </div>
      {state.yourAnswer !== null && (
        <p className={`gain ${state.yourGain > 0 ? 'good' : 'bad'}`}>
          {state.yourGain > 0 ? `+${state.yourGain} points !` : 'Pas de points cette fois…'}
        </p>
      )}
      {state.explain && <p className="explain">💡 {state.explain}</p>}
      {state.host && (
        <button className="btn primary" onClick={() => quiz.next()}>
          Suivant
        </button>
      )}
    </div>
  );
}

function Scoreboard({ state, err }: { state: Extract<QProjection, { t: 'scoreboard' }>; err: string | null }) {
  const last = state.index + 1 >= state.total;
  return (
    <div className="q-screen">
      <div className="topline">
        <span>Classement</span>
        <span>
          Question {state.index + 1}/{state.total}
        </span>
      </div>
      {err && <div className="err">{ERR_FR[err] ?? err}</div>}
      <ol className="board">
        {state.board.slice(0, 10).map((b, i) => (
          <li
            key={b.pid}
            className={`${b.pid === state.pid ? 'me' : ''} ${i === 0 ? 'leader' : ''}`}
            style={{ '--i': i } as CSSProperties}
          >
            <span className="rank">
              {i === 0 ? '🥇' : i + 1}
            </span>
            <span className="who">{b.name}</span>
            <b className="pts">{b.score}</b>
          </li>
        ))}
      </ol>
      {state.host ? (
        <button className="btn primary" onClick={() => quiz.next()}>
          {last ? 'Voir le podium' : 'Question suivante'}
        </button>
      ) : (
        <p className="wait">En attente de la question suivante…</p>
      )}
    </div>
  );
}

function Podium({ state, err }: { state: Extract<QProjection, { t: 'podium' }>; err: string | null }) {
  const top = state.board.slice(0, 3);
  // Ordre d'apparition (type Kahoot) : 2e, 1er, 3e ; médaille = VRAI rang, pas la position d'affichage.
  const order = top.length === 3 ? [top[1], top[0], top[2]] : top;
  const rankOf = (x: QBoardEntry) => top.indexOf(x);
  // Confettis décoratifs (positions pseudo-aléatoires stables, aucun overlay).
  const confetti = useMemo(
    () =>
      Array.from({ length: 30 }, (_, i) => ({
        left: (i * 37 + 11) % 100,
        delay: ((i * 13) % 22) / 10,
        dur: 2.8 + ((i * 7) % 18) / 10,
        color: ['#e21b3c', '#1368ce', '#d89e00', '#26890c', '#8e44ad', '#ffd23f'][i % 6],
        rot: (i * 47) % 360,
      })),
    []
  );
  return (
    <div className="q-screen podium">
      <div className="confetti" aria-hidden>
        {confetti.map((c, i) => (
          <span
            key={i}
            style={{
              left: `${c.left}%`,
              background: c.color,
              animationDelay: `${c.delay}s`,
              animationDuration: `${c.dur}s`,
              transform: `rotate(${c.rot}deg)`,
            }}
          />
        ))}
      </div>
      {err && <div className="err">{ERR_FR[err] ?? err}</div>}
      <h1 className="pod-title">🏆 Podium final</h1>
      <div className="pod-top3">
        {order.map((x, i) => {
          const r = rankOf(x);
          return (
            <div
              key={x.pid}
              className={`pod ${r === 0 ? 'winner' : r === 1 ? 'second' : 'third'}`}
              style={{ animationDelay: `${0.3 + i * 0.8}s` }}
            >
              <span className="medal">{['🥇', '🥈', '🥉'][r]}</span>
              {r === 0 && <span className="crown">👑</span>}
              <div className="pod-name">{x.name}</div>
              <b>{x.score} pts</b>
            </div>
          );
        })}
      </div>
      {state.host && (
        <button className="btn primary" onClick={() => quiz.next()}>
          Terminer
        </button>
      )}
    </div>
  );
}

function Ended({ state, err }: { state: Extract<QProjection, { t: 'ended' }>; err: string | null }) {
  const auth = useAuth();
  const me = state.board.find((b) => b.pid === state.pid);
  return (
    <div className="q-screen">
      {err && <div className="err">{ERR_FR[err] ?? err}</div>}
      <h1>{state.quit ? 'La partie est terminée' : 'Merci d\'avoir joué ! 🎉'}</h1>
      {state.quit && <p className="wait">Le professeur a quitté la partie.</p>}
      <p className="final-score">Votre score : {me?.score ?? 0} points</p>
      <div className="btn-row">
        <button className="btn primary" onClick={() => location.assign('/')}>
          Accueil
        </button>
        {/* rapport réservé au créateur (hôte identifié via LDAP) */}
        {state.host && state.report && auth?.token && (
          <a
            className="btn ghost"
            href={state.report + '?t=' + encodeURIComponent(auth.token)}
            target="_blank"
            rel="noreferrer"
          >
            📊 Rapport de la session
          </a>
        )}
      </div>
    </div>
  );
}
