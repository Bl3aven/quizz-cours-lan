# Quizz.cours.lan — réplique de Kahoot

Quiz en temps réel de type Kahoot pour la salle de classe (réseau du cours `cours.lan`).
Un code de session (6 caractères) ou un QR code permet de rejoindre ; chaque question/réponse met à jour le score en direct, et **chaque session est archivée dans un rapport HTML** (graphiques, classement, détail par question).

## Fonctionnalités

- **Rejoindre** par code de session ou QR code (`https://quizz.cours.lan/?join=CODE`).
- **Organisateur identifié via LDAP** (annuaire du cours) : seul lui peut créer une session ; les autres restent de simples joueurs (`pseudo + code`).
- **Scores** calculés côté serveur (1000 points × (1 − temps/temps max)), borne [0, 1000].
- **Questions dans un JSON** (`server/quizzes/*.json`) ; ordre des questions mélangé à chaque session ; 4 couleurs/formes façon Kahoot (▲ ◆ ■ ●).
- **Sur téléphone** : uniquement les 4 cases plein écran (couleur + logo), barre de temps en bas — l'énoncé est sur l'écran du professeur.
- Hôte : bouton **Suivant** permanent + bouton **✕ Quitter** sur tous les écrans.
- **Session persistante** : un rechargement de page ne déconnecte pas (jeton de reprise par onglet, `sessionStorage`).
- **Statistiques** (fin de partie, quit ou abandon) : JSON + **rapport HTML autonome** (KPIs, courbe d'évolution des scores, réussite par question, classement détaillé, distribution des réponses). **Accès réservé au créateur de la session** (`/quiz-stats/?t=<jeton>`) ; les joueurs ne voient rien.

## Architecture

```
quiz/        Client React 18 + Vite (SPA, socket.io-client)
server/      Express + Socket.IO : QuizHub (rooms, timers, scoring, stats) + auth LDAP
shared/      Moteur pur : types/validation du quiz, scoring, mélange (sans dépendance)
server/quizzes/linux.json   Quiz d'exemple (50 questions, cours Linux)
e2e-quiz.mjs Test de bout en bout (50 questions, reprise de session, stats, droits)
```

## Installation

```bash
npm install          # workspaces (shared, server, quiz)
npm run build        # server/dist/server.js + quiz/dist
npm run dev:server   # serveur API/Socket.IO sur :8090
npm run dev:quiz     # dev client sur :5176 (proxy /socket.io, /quiz-api, /portal-api, /quiz-stats)
```

Variables d'environnement du serveur (défauts entre parenthèses) :

| Variable | Rôle |
|---|---|
| `PORT` (8090) | port HTTP/Socket.IO |
| `HOST` (127.0.0.1) | adresse d'écoute |
| `JEUX_QUIZ_DIR` (`server/quizzes`) | dossier des JSON de quiz |
| `JEUX_QUIZ_WEB_DIR` (`quiz/dist`) | bundle de la SPA |
| `JEUX_QUIZ_STATS_DIR` (`server/quiz-stats`) | archivage JSON + rapports HTML |
| `LDAP_URL` / `LDAP_BASE` / `LDAP_PEOPLE` | annuaire LDAP des organisateurs (bind anonyme + bind DN) |
| `TOKEN_SECRET` (`jeux-cours-lan-dev-secret`) | signature des jetons d'organisateur (12 h) |

## Tester

```bash
npm test     # unitaires (validation quiz, scoring, mélange)
npm run e2e  # de bout en bout (serveur attendu sur :8090, quiz linux.json) — ~4 min
```

## Format d'un quiz JSON

```json
{
  "id": "linux",
  "title": "Linux & la ligne de commande",
  "theme": "linux",
  "questions": [
    {
      "question": "Que fait `cd ..` ?",
      "options": ["Remonte d'un dossier", "Affiche le répertoire", "Affiche le manuel", "Change l'utilisateur"],
      "correct": 0,
      "timeMs": 10000,
      "explain": "`cd ..` remonte d'un niveau dans l'arborescence."
    }
  ]
}
```

Contraintes (`shared/src/quiz.ts`) : 1 à 50 questions, 2 à 4 options, `correct` dans `[0, options-1]`, `timeMs` ≤ 120 000.

## Déploiement (conteneur Docker)

```yaml
services:
  quizz:
    image: node:24-alpine
    command: node /srv/quizz/server.mjs
    environment:
      - PORT=8090
      - HOST=0.0.0.0
      - JEUX_QUIZ_DIR=/srv/quizz/quizzes
      - JEUX_QUIZ_WEB_DIR=/srv/quizz/quiz
      - JEUX_QUIZ_STATS_DIR=/srv/quizz/quiz-stats   # volume en ÉCRITURE
      - LDAP_URL=ldap://192.168.123.1:389
      - LDAP_BASE=dc=cours,dc=lan
      - LDAP_PEOPLE=ou=people,dc=cours,dc=lan
      - TOKEN_SECRET=changez-moi
    volumes:
      - /srv/quizz:/srv/quizz:ro
      - /srv/quizz/quiz-stats:/srv/quizz/quiz-stats
    ports:
      - "127.0.0.1:8090:8090"
```
