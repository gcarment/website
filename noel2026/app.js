/* L’Affaire de la Bobine de Noël — enquête statique. La progression vit dans localStorage. */
'use strict';

const STORAGE_KEY = 'bobine-noel-2026';
const QG_CODES = new Set(['CHAZAY', 'NOEL26']);

const BIOS = {
  mina: 'Florence, que la famille appelle Mina, règne sur les cartons avec un trench impeccable et un sourire en coin. Elle range, étiquette, et semble toujours savoir où va chaque chose. La Baronne est de celles qu’on aime avoir dans une maison un jour de Noël : rien ne traîne, sauf peut-être une énigme.',
  maxime: 'Le Colonel RH conduit les discussions comme d’autres tiennent un interrogatoire : ordre du jour, trois stylos, et une boîte de pilules Anti-Stress de Noël à portée de main. Il négocierait avec des lutins s’il le fallait. Le 25 décembre, c’est un peu son sport.',
  jean: 'Jean glisse à travers les journées, raquette ou planche selon la marée. Boris, roi d’la gliss a toujours l’air de sortir d’un match, chaussettes encore chaudes, sourire de tie-break. On l’imagine mal en train de comploter : il est trop occupé à lifter.',
  edouard: 'Édouard, Le Professeur, est le plus jeune limier de la maison, et de très loin le plus précis. Il observe, il note, il relit. Il ne parle qu’en présence de son parrain, sauf quand il a déjà tout écrit, ce qui est presque toujours le cas. Son œil de lynx vaut tous les dossiers. Sans lui, la moitié des indices dormirait encore dans l’herbe : toute la brigade est fière de son analyste.',
  audrey: 'Audrey enchaîne les kickflips et les quais de gare avec la même élégance. Planche sous le bras, un papier dans la poche, elle a le sens du timing et celui, très français, des retards. La Contrôleuse traverse Noël comme une ligne à grande vitesse.',
  margaux: 'Margaux smatche avant la bûche et veille avant que quiconque ait pensé à s’inquiéter. Casque de jeune sapeur-pompier d’un côté, ballon de volley de l’autre, Commandant Libéro inspecte les rambardes avec un sérieux que les adultes lui envient. Si quelque chose est aux normes aujourd’hui, il y a de fortes chances que ce soit grâce à elle.'
};

const RIBBON = {
  edouard: 'Le meilleur œil de l’enquête'
};

const ACTS = [
  {
    title: 'Acte I — Au salon',
    note: 'À ouvrir en premier. Il donne le mot de passe du témoin, sur les berges.',
    ids: [1]
  },
  {
    title: 'Acte II — La Balad’Azergues',
    note: 'Les postes 2, 3 et 4 se font dans n’importe quel ordre. Sens conseillé : passerelle, puis berges, puis sentier du retour.',
    ids: [2, 3, 4]
  },
  {
    title: 'Acte III — Le jardin',
    note: 'De retour au 3 chemin de Gage : le pas de tir, puis la slackline et la table de ping-pong.',
    ids: [5, 6]
  }
];

const WRONG = [
  'Le commissaire repose son stylo. Ce trio ne tient pas. Retournez au carnet : quelqu’un, quelque chose ou quelque part est encore mal choisi.',
  'Joli cran, mauvaise combinaison. Les canards eux-mêmes secouent la tête. Revérifiez ce qui est vraiment éliminé, et ce qui reste en jeu.',
  'Pas cette fois. La Bobine n’est pas d’accord, et elle a le sens du spectacle. Le carnet n’a pas dit son dernier mot.'
];

const PRESETS = ['Équipe 1', 'Équipe 2', 'Équipe 3'];

let GAME = null;
let db = { activeTeam: '', sound: true, teams: {} };
const ui = {
  drafts: {},
  codeError: {},
  qgUnlocked: false,
  qgError: '',
  needTeam: false,
  teamError: '',
  accuseError: '',
  openPuzzle: null,
  openTouched: false,
  justSolved: null,
  freshEliminations: [],
  confirmHint: null,
  confirmReset: false,
  resetDone: false,
  lastRoute: ''
};
let pendingScroll = null;
let audioCtx = null;
let playingClip = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function cleanName(value) {
  return String(value || '').replace(/[\u0000-\u001F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function route() {
  const hash = (location.hash || '#accueil').slice(1);
  const known = ['accueil', 'suspects', 'enigmes', 'carnet', 'accusation', 'victoire', 'qg'];
  return known.includes(hash) ? hash : 'accueil';
}

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object' && raw.teams) {
      db = raw;
      if (typeof db.sound !== 'boolean') db.sound = true;
      if (!db.teams) db.teams = {};
      return;
    }
  } catch (error) {
    /* une sauvegarde illisible ne doit pas bloquer la partie */
  }
  db = { activeTeam: '', sound: true, teams: {} };
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

function heal(team) {
  team.solved = team.solved || {};
  team.hints = team.hints || {};
  team.hypotheses = team.hypotheses || {};
  team.notes = team.notes || '';
  team.pick = team.pick || { suspect: '', object: '', place: '' };
  team.attempts = team.attempts || 0;
  team.won = !!team.won;
  return team;
}

function team() {
  if (!db.activeTeam || !db.teams[db.activeTeam]) return null;
  return heal(db.teams[db.activeTeam]);
}

function emptyProgress(name) {
  return {
    name,
    solved: {},
    hints: {},
    hypotheses: {},
    notes: '',
    pick: { suspect: '', object: '', place: '' },
    attempts: 0,
    won: false,
    updatedAt: Date.now()
  };
}

function selectTeam(name) {
  const clean = cleanName(name);
  if (!clean) {
    ui.teamError = 'Il faut un nom, même tout simple.';
    render();
    return;
  }
  if (!db.teams[clean]) db.teams[clean] = emptyProgress(clean);
  db.activeTeam = clean;
  ui.needTeam = false;
  ui.teamError = '';
  ui.openTouched = false;
  ui.openPuzzle = null;
  save();
  render();
}

function elementById(id) {
  return GAME.elements.find((element) => element.id === id);
}

function puzzleById(id) {
  return GAME.puzzles.find((puzzle) => puzzle.id === Number(id));
}

function nickname(element) {
  const parts = element.name.split('—');
  return parts.length > 1 ? parts[1].trim() : element.shortName;
}

function eliminatedMap(current) {
  const map = {};
  if (!current) return map;
  GAME.puzzles.forEach((puzzle) => {
    if (!current.solved[puzzle.id]) return;
    puzzle.eliminates.forEach((item) => {
      map[item.id] = puzzle.id;
    });
  });
  return map;
}

function tally(map) {
  const counts = { suspect: 0, object: 0, place: 0 };
  GAME.elements.forEach((element) => {
    if (!map[element.id]) counts[element.type] += 1;
  });
  return counts;
}

function allSolved(current) {
  return !!current && GAME.puzzles.every((puzzle) => current.solved[puzzle.id]);
}

function solvedCount(current) {
  if (!current) return 0;
  return GAME.puzzles.filter((puzzle) => current.solved[puzzle.id]).length;
}

function officialStatus(element, map, won) {
  if (map[element.id]) return 'eliminated';
  if (won && element.guilty) return 'guilty';
  return 'open';
}

function clueFor(id) {
  for (const puzzle of GAME.puzzles) {
    const clue = (puzzle.clues || []).find((item) => item.elementId === id);
    if (clue) return { puzzle, text: clue.text };
  }
  return null;
}

function accepts(puzzle, input) {
  const needle = normalize(input);
  if (!needle) return false;
  const variants = puzzle.codeAccepted && puzzle.codeAccepted.length ? puzzle.codeAccepted : [puzzle.code];
  return variants.some((variant) => normalize(variant) === needle);
}

function audit() {
  const ids = [];
  GAME.puzzles.forEach((puzzle) => {
    puzzle.eliminates.forEach((item) => ids.push(item.id));
  });
  const unique = new Set(ids);
  const guiltyHit = GAME.elements.filter((element) => element.guilty && unique.has(element.id));
  const missed = GAME.elements.filter((element) => !element.guilty && !unique.has(element.id));
  return {
    count: ids.length,
    unique: unique.size,
    ok: ids.length === 13 && unique.size === 13 && guiltyHit.length === 0 && missed.length === 0
  };
}

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function announce(message) {
  const node = document.getElementById('live');
  if (!node) return;
  node.textContent = '';
  setTimeout(() => { node.textContent = message; }, 30);
}

function chime(kind) {
  if (!db.sound) return;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  if (!audioCtx) audioCtx = new Context();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  const notes = kind === 'win' ? [523, 659, 784, 1046] : [523, 659, 784];
  notes.forEach((freq, index) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    const start = audioCtx.currentTime + index * 0.12;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.07, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
    osc.start(start);
    osc.stop(start + 0.34);
  });
}

function reelSvg() {
  return `<svg class="reel" viewBox="0 0 80 80" aria-hidden="true">
    <circle cx="40" cy="40" r="34" fill="none" stroke="#E7C97A" stroke-width="5"/>
    <circle cx="40" cy="40" r="8" fill="#E7C97A"/>
    <circle cx="40" cy="18" r="7" fill="none" stroke="#FBF6EA" stroke-width="3"/>
    <circle cx="59" cy="51" r="7" fill="none" stroke="#FBF6EA" stroke-width="3"/>
    <circle cx="21" cy="51" r="7" fill="none" stroke="#FBF6EA" stroke-width="3"/>
  </svg>`;
}

function passwordCard() {
  const puzzle = puzzleById(1);
  if (!puzzle || !puzzle.passwordUnlocked) return '';
  return `<aside class="password-card">
    <p>Mot de passe du témoin</p>
    <p class="password-phrase">« ${esc(puzzle.passwordUnlocked)} »</p>
    <p>À murmurer sur les berges, calmement. Sans lui, il répond que les carpes n’ont rien vu.</p>
  </aside>`;
}

function readyBanner(current) {
  if (!current) return '';
  const map = eliminatedMap(current);
  const left = tally(map);
  const ready = allSolved(current) && left.suspect === 1 && left.object === 1 && left.place === 1;
  if (current.won) {
    return `<div class="banner ready"><p>Affaire classée par ${esc(current.name)}. <a href="#victoire">Revoir la révélation</a></p></div>`;
  }
  if (ready) {
    return `<div class="banner ready"><p>Les six dossiers sont ouverts. Il ne reste qu’un suspect, qu’un objet et qu’un lieu. Le carnet les montre : à vous de les nommer.</p></div>`;
  }
  return '';
}

function captureDrafts() {
  document.querySelectorAll('[data-code-input]').forEach((input) => {
    ui.drafts[input.getAttribute('data-code-input')] = input.value;
  });
}

function flushNotes() {
  const notes = document.querySelector('[data-notes]');
  const current = team();
  if (notes && current && notes.value !== current.notes) {
    current.notes = notes.value;
    current.updatedAt = Date.now();
    save();
  }
}

function renderHome(current) {
  const game = GAME.game;
  const hours = `${String(game.startTime).replace(':', 'h')} – ${String(game.endTime).replace(':', 'h')}`;
  const saved = Object.keys(db.teams);
  const savedButtons = saved.map((name) => {
    const item = heal(db.teams[name]);
    const n = solvedCount(item);
    const pressed = current && current.name === name;
    return `<button type="button" class="team-btn" data-action="select-team" data-name="${esc(name)}" aria-pressed="${pressed ? 'true' : 'false'}">${esc(name)} · ${n}/6</button>`;
  }).join('');
  const presets = PRESETS.map((name) => {
    const pressed = current && current.name === name;
    return `<button type="button" class="team-btn" data-action="select-team" data-name="${esc(name)}" aria-pressed="${pressed ? 'true' : 'false'}">${esc(name)}</button>`;
  }).join('');
  const progress = current
    ? `<p class="fine">Brigade <strong>${esc(current.name)}</strong> · ${solvedCount(current)} dossier${solvedCount(current) > 1 ? 's' : ''} ouvert${solvedCount(current) > 1 ? 's' : ''} sur 6. Tout est gardé sur cet appareil, même si la page se recharge.</p>
       <div class="btn-row"><a class="btn btn-gold" href="#enigmes">Continuer l’enquête</a><a class="btn btn-ghost" href="#suspects">Voir les suspects</a></div>`
    : '';
  return `<section class="view">
    ${ui.needTeam ? '<div class="banner"><p>Donnez d’abord un nom à la brigade : c’est comme ça que le téléphone garde vos codes.</p></div>' : ''}
    ${readyBanner(current)}
    <div class="home-grid">
      <div class="poster">
        <p class="poster-stars">★ Polar familial ★</p>
        <p class="poster-date">Vendredi 25 décembre 2026</p>
        <h2 class="poster-title">L’Affaire<br>de la <em>Bobine</em><br>de Noël</h2>
        <div class="reel-row">${reelSvg()}<span class="film-bridge"></span>${reelSvg()}</div>
        <p class="poster-foot">Chazay-d’Azergues</p>
      </div>
      <div class="paper intro">
        <p class="kicker" style="color:var(--laiton-deep)">Cluedo géant en famille</p>
        <p>Entre 10h00 et 10h30, ce matin, la Bobine de Noël a disparu. C’est le film Super 8 de la famille, la seule copie, celle qu’on devait projeter au salon.</p>
        <p><strong>Six suspects. Cinq objets. Cinq cachettes.</strong> Votre brigade a l’après-midi pour ouvrir six dossiers, rayer ce qui est innocent, et accuser le bon trio : qui, avec quoi, et où.</p>
        <div class="hours">
          <span class="chip">${esc(hours)}</span>
          <span class="chip">6 dossiers</span>
          <span class="chip">Sur le terrain</span>
        </div>
        <p class="fine">QG : ${esc(game.hq.address)}. <a class="map-link" href="${esc(game.hq.mapsUrl)}" target="_blank" rel="noopener">Voir la carte</a></p>
      </div>
    </div>
    <div class="paper team-block" style="margin-top:1rem">
      <h2>Quelle brigade êtes-vous ?</h2>
      <p class="fine" style="margin-top:0">Un téléphone par brigade, c’est l’idéal. Plusieurs brigades peuvent aussi se partager cet appareil : chacune garde sa partie.</p>
      ${saved.length ? `<p class="label">Reprendre</p><div class="saved-row">${savedButtons}</div>` : ''}
      <div class="team-row">${presets}</div>
      <form class="name-form" data-team-form>
        <input name="team" maxlength="40" placeholder="Ou un nom à vous" autocomplete="off" aria-label="Nom de la brigade">
        <button class="btn btn-gold" type="submit">C’est nous</button>
      </form>
      ${ui.teamError ? `<p class="msg-error">${esc(ui.teamError)}</p>` : ''}
      ${progress}
    </div>
    <div class="paper steps-wrap" style="margin-top:1rem">
      <div class="steps">
        <div class="step"><span class="num">1</span><p><strong>Choisissez la brigade.</strong> La progression s’enregistre toute seule sur ce téléphone.</p></div>
        <div class="step"><span class="num">2</span><p><strong>Saisissez les codes</strong> trouvés sur place. Un bon code ouvre la pièce à conviction et barre le carnet.</p></div>
        <div class="step"><span class="num">3</span><p><strong>Accusez</strong> quand il ne reste plus qu’un trio. Les postes 2, 3 et 4 se font dans l’ordre que vous voulez.</p></div>
      </div>
      <p class="fine">Astuce hors réseau : ouvrez cette page une fois en Wi-Fi à la maison. Ensuite elle reste là, même sur les berges.</p>
    </div>
  </section>`;
}

function renderSuspects(current) {
  const map = eliminatedMap(current);
  const won = !!(current && current.won);
  const fresh = new Set(ui.freshEliminations || []);
  const cards = GAME.elements.filter((element) => element.type === 'suspect').map((element) => {
    const status = officialStatus(element, map, won);
    const nick = nickname(element);
    const clue = clueFor(element.id);
    let stamp = '';
    if (status === 'eliminated') {
      stamp = `<span class="stamp${fresh.has(element.id) ? ' slam' : ''}">INNOCENTÉ</span>`;
    } else if (status === 'guilty') {
      stamp = `<span class="stamp coupable${fresh.has(element.id) ? ' slam' : ''}">COUPABLE</span>`;
    }
    const proof = status === 'eliminated' && clue
      ? `<details class="proof"><summary>Alibi confirmé · dossier n°${clue.puzzle.id}</summary><p>${esc(clue.text)}</p></details>`
      : '';
    const guiltyNote = status === 'guilty'
      ? '<p class="proof gold">La signature du forfait. Mina a joué le jeu jusqu’au bout, pour que tout le monde enquête ensemble.</p>'
      : '';
    const ribbon = RIBBON[element.id] ? `<span class="ribbon">${esc(RIBBON[element.id])}</span>` : '';
    return `<article class="suspect paper${fresh.has(element.id) ? ' flip-in' : ''}" data-suspect="${esc(element.id)}" data-cleared="${status}">
      <div class="polaroid">
        <span class="washi" aria-hidden="true"></span>
        <img src="./portraits/${esc(element.id)}.jpg" alt="Portrait polar de ${esc(element.shortName)}, ${esc(nick)}" width="720" height="960" data-portrait="${esc(element.id)}">
        ${stamp}
      </div>
      <div class="suspect-body">
        ${ribbon}
        <p class="nick">${esc(nick)}</p>
        <h3>${esc(element.shortName)}</h3>
        <p class="aka">${esc(element.name)}</p>
        <p class="label">Ce qu’on raconte</p>
        <p class="bio">${esc(BIOS[element.id] || '')}</p>
        ${proof}
        ${guiltyNote}
      </div>
    </article>`;
  }).join('');
  return `<section class="view">
    <header class="view-head">
      <p class="kicker">Galerie polar</p>
      <h2>Les six suspects</h2>
      <p class="lede">Tout le monde a une tête d’innocent, et c’est très bien comme ça. Le tampon n’arrive qu’avec une preuve.</p>
    </header>
    ${readyBanner(current)}
    <div class="gallery">${cards}</div>
  </section>`;
}

function renderPuzzle(puzzle, current) {
  const solved = !!(current && current.solved[puzzle.id]);
  const open = ui.openPuzzle === puzzle.id;
  const place = puzzle.location && puzzle.location.placeName ? puzzle.location.placeName : '';
  const free = puzzle.orderFlexible ? '<span class="badge free">Ordre libre</span>' : '';
  const status = solved
    ? '<span class="badge ok">Résolu</span>'
    : '<span class="badge lock">Verrouillé</span>';
  let body = '';
  if (open) {
    const where = puzzle.location ? `<p class="where"><strong>Lieu.</strong> ${esc(puzzle.location.label)}${puzzle.durationMinutes ? ` · environ ${puzzle.durationMinutes.min} à ${puzzle.durationMinutes.max} min` : ''}</p>` : '';
    if (solved) {
      const clues = (puzzle.clues || []).map((clue) => {
        const element = elementById(clue.elementId);
        const label = element ? element.name : clue.elementId;
        return `<p class="clue"><b>Innocenté · ${esc(label)}</b>${esc(clue.text)}</p>`;
      }).join('');
      const pass = puzzle.passwordUnlocked
        ? `<aside class="password-card"><p>Mot de passe du témoin</p><p class="password-phrase">« ${esc(puzzle.passwordUnlocked)} »</p><p>Gardez-le pour les berges. Le témoin n’écoute que cette phrase.</p></aside>`
        : '';
      const ps = puzzle.postscript ? `<p class="postscript">${esc(puzzle.postscript)}</p>` : '';
      const slam = ui.justSolved === puzzle.id && !reducedMotion() ? ' slam' : '';
      body = `<div class="puzzle-body">
        ${where}
        <p class="seal${slam}">Dossier ouvert</p>
        ${pass}
        ${clues}
        ${ps}
      </div>`;
    } else {
      const draft = ui.drafts[puzzle.id] || '';
      const error = ui.codeError[puzzle.id]
        ? `<p class="msg-error">${esc(ui.codeError[puzzle.id])}</p>`
        : '';
      const numeric = /^[0-9]+$/.test(String(puzzle.code));
      let extra = '';
      if (puzzle.id === 3) {
        const unlocked = current && current.solved[1] && puzzleById(1).passwordUnlocked;
        extra = unlocked
          ? passwordCard()
          : '<p class="callout fine">Le témoin attend le mot de passe du dossier n°1. Sans cette phrase, il ne dira que : « Les carpes n’ont rien vu. »</p>';
      }
      if (puzzle.id === 4) extra = renderAudio();
      const hint = renderHint(puzzle, current);
      body = `<div class="puzzle-body${ui.codeError[puzzle.id] ? ' shake' : ''}">
        ${where}
        <pre class="consigne">${esc(puzzle.prompt)}</pre>
        ${extra}
        <form data-code-form="${puzzle.id}">
          <label class="sr-only" for="code-${puzzle.id}">Code du dossier ${puzzle.id}</label>
          <div class="code-row">
            <input id="code-${puzzle.id}" name="reponse" data-code-input="${puzzle.id}" value="${esc(draft)}" placeholder="Le code du dossier" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" inputmode="${numeric ? 'numeric' : 'text'}" enterkeyhint="go">
            <button class="btn btn-green" type="submit">Ouvrir</button>
          </div>
        </form>
        ${error}
        ${hint}
      </div>`;
    }
  }
  return `<article class="puzzle paper${solved ? ' resolu' : ''}${ui.justSolved === puzzle.id ? ' just-solved' : ''}" id="dossier-${puzzle.id}" data-puzzle="${puzzle.id}" data-status="${solved ? 'resolu' : 'verrouille'}">
    <button type="button" class="puzzle-head" data-action="toggle-puzzle" data-id="${puzzle.id}" aria-expanded="${open ? 'true' : 'false'}">
      <span class="dossier-no">${puzzle.id}</span>
      <span class="puzzle-titles">
        <small>Dossier n°${puzzle.id} · ${esc(puzzle.title)}${place ? ` · ${esc(place)}` : ''}</small>
        <strong>${esc(puzzle.polarTitle)}</strong>
      </span>
      <span class="badges">${status}${free}</span>
    </button>
    ${body}
  </article>`;
}

function renderAudio() {
  const playingEnvers = playingClip === 'envers';
  const playingEndroit = playingClip === 'endroit';
  return `<div class="audio-box">
    <button type="button" class="btn btn-ghost" data-action="play-audio" data-which="envers" aria-pressed="${playingEnvers ? 'true' : 'false'}">${playingEnvers ? 'Stop · appel intercepté' : '1. Écouter l’appel tel qu’il a été intercepté'}</button>
    <button type="button" class="btn btn-gold" data-action="play-audio" data-which="endroit" aria-pressed="${playingEndroit ? 'true' : 'false'}">${playingEndroit ? 'Stop · message à l’endroit' : '2. Le jouer à l’envers'}</button>
    <p class="fine">Le premier bouton est volontairement bizarre. Le second remet le message à l’endroit. Les plus jeunes guettent un numéro de train à 4 chiffres.</p>
  </div>`;
}

function renderHint(puzzle, current) {
  if (current && current.hints[puzzle.id]) {
    return `<div class="hint-box"><p><strong>Indice de secours.</strong> ${esc(puzzle.whatsappHint)}</p></div>`;
  }
  if (ui.confirmHint === puzzle.id) {
    return `<div class="confirm-box">
      <p>Cet indice est là si la brigade bloque depuis un moment. On l’affiche ?</p>
      <div class="btn-row">
        <button type="button" class="btn btn-gold" data-action="hint-yes" data-id="${puzzle.id}">Oui, l’indice</button>
        <button type="button" class="btn btn-ghost" data-action="hint-no">Pas encore</button>
      </div>
    </div>`;
  }
  return `<button type="button" class="hint-btn" data-action="hint-ask" data-id="${puzzle.id}">Indice de secours</button>`;
}

function renderEnigmes(current) {
  if (!ui.openTouched) {
    const first = GAME.puzzles.find((puzzle) => !current || !current.solved[puzzle.id]);
    ui.openPuzzle = first ? first.id : null;
    ui.openTouched = true;
  }
  const pass = current && current.solved[1] ? passwordCard() : '';
  const acts = ACTS.map((act) => {
    const cards = act.ids.map((id) => renderPuzzle(puzzleById(id), current)).join('');
    return `<header class="act"><h3>${esc(act.title)}</h3><p>${esc(act.note)}</p></header>${cards}`;
  }).join('');
  return `<section class="view">
    <header class="view-head">
      <p class="kicker">Carnet de terrain</p>
      <h2>Les six dossiers</h2>
      <p class="lede">Un dossier verrouillé attend son code. Les postes 2, 3 et 4 peuvent se faire dans n’importe quel ordre : aucun ne bloque les autres.</p>
    </header>
    ${readyBanner(current)}
    ${!current ? '<div class="banner"><p>Choisissez une brigade sur l’accueil pour que les codes restent enregistrés.</p></div>' : ''}
    ${pass}
    ${acts}
  </section>`;
}

function renderCarnet(current) {
  const map = eliminatedMap(current);
  const won = !!(current && current.won);
  const left = tally(map);
  const ready = allSolved(current) && left.suspect === 1 && left.object === 1 && left.place === 1;
  const eliminatedCount = GAME.elements.filter((element) => map[element.id]).length;
  const sections = [
    ['suspect', 'Les suspects'],
    ['object', 'Les objets'],
    ['place', 'Les lieux']
  ].map(([type, title]) => {
    const rows = GAME.elements.filter((element) => element.type === type).map((element) => {
      const status = officialStatus(element, map, won);
      const clue = clueFor(element.id);
      let meta = 'Encore en jeu';
      if (status === 'eliminated') meta = `Innocenté · dossier n°${map[element.id]}`;
      if (status === 'guilty') meta = 'Coupable · la piste qui restait';
      const proof = status === 'eliminated' && clue
        ? `<details class="proof"><summary>Voir la preuve</summary><p>${esc(clue.text)}</p></details>`
        : '';
      let actions = '';
      if (status === 'open' && current) {
        const hyp = current.hypotheses[element.id] || '';
        actions = `<div class="row-actions">
          <button type="button" class="mini" data-action="hyp" data-id="${esc(element.id)}" data-mark="piste" aria-pressed="${hyp === 'piste' ? 'true' : 'false'}">Notre piste</button>
          <button type="button" class="mini soft" data-action="hyp" data-id="${esc(element.id)}" data-mark="ecarte" aria-pressed="${hyp === 'ecarte' ? 'true' : 'false'}">On écarte</button>
        </div>`;
      } else if (status === 'open' && current && current.hypotheses[element.id]) {
        actions = '';
      }
      const note = status === 'open' && current && current.hypotheses[element.id] === 'ecarte'
        ? '<p class="row-meta">Écarté dans nos notes seulement. Pas encore une preuve.</p>'
        : '';
      const piste = status === 'open' && current && current.hypotheses[element.id] === 'piste'
        ? '<p class="row-meta">Notre piste du moment.</p>'
        : '';
      return `<div class="row is-${status === 'eliminated' ? 'out' : status}" data-element="${esc(element.id)}" data-official="${status}" data-by="${map[element.id] || ''}">
        <p class="ename">${esc(element.name)}</p>
        <p class="row-meta">${meta}</p>
        ${piste}
        ${note}
        ${actions}
        ${proof}
      </div>`;
    }).join('');
    return `<section class="paper"><h3>${title}</h3>${rows}</section>`;
  }).join('');
  const notes = current
    ? `<label class="notes paper"><span>Notes de la brigade</span><textarea data-notes placeholder="Une idée, un doute, une blague de canard…">${esc(current.notes)}</textarea><p class="fine">Enregistrées toutes seules sur cet appareil.</p></label>`
    : '<div class="paper"><p>Choisissez une brigade sur l’accueil pour prendre des notes.</p></div>';
  return `<section class="view">
    <header class="view-head">
      <p class="kicker">Fiche de déduction</p>
      <h2>Le carnet</h2>
      <p class="lede">${eliminatedCount} piste${eliminatedCount > 1 ? 's' : ''} innocentée${eliminatedCount > 1 ? 's' : ''} par les dossiers. Ce qui reste en jeu est encore à départager.</p>
    </header>
    ${readyBanner(current)}
      <div class="counters" data-remaining data-suspects="${left.suspect}" data-objects="${left.object}" data-places="${left.place}">
      <div class="counter"><b>${left.suspect}</b><span>${left.suspect === 1 ? 'suspect' : 'suspects'}</span></div>
      <div class="counter"><b>${left.object}</b><span>${left.object === 1 ? 'objet' : 'objets'}</span></div>
      <div class="counter"><b>${left.place}</b><span>${left.place === 1 ? 'lieu' : 'lieux'}</span></div>
    </div>
    <div class="sheet${ready ? ' is-ready' : ''}">${sections}</div>
    <p class="fine legend">Le tampon INNOCENTÉ arrive tout seul, avec le numéro du dossier qui l’a prouvé. « Notre piste » et « On écarte » sont vos notes : elles ne remplacent pas une preuve.</p>
    ${notes}
  </section>`;
}

function choiceButton(element, type, picked) {
  const pressed = picked === element.id;
  const portrait = element.type === 'suspect'
    ? `<img src="./portraits/${esc(element.id)}.jpg" alt="" width="42" height="56">`
    : '';
  return `<button type="button" class="choice" data-action="pick" data-type="${type}" data-id="${esc(element.id)}" aria-pressed="${pressed ? 'true' : 'false'}">
    ${portrait}
    <span><b>${esc(element.shortName)}</b><small>${esc(element.name)}</small></span>
  </button>`;
}

function renderAccusation(current) {
  if (current && current.won) return renderVictory(current);
  const pick = current ? current.pick : { suspect: '', object: '', place: '' };
  const groups = [
    ['suspect', '1 · Le suspect', 'people'],
    ['object', '2 · L’objet', 'wide'],
    ['place', '3 · Le lieu', 'wide']
  ].map(([type, legend, klass]) => {
    const buttons = GAME.elements
      .filter((element) => element.type === type)
      .map((element) => choiceButton(element, type, pick[type]))
      .join('');
    return `<fieldset class="paper"><legend>${legend}</legend><div class="choices ${klass}">${buttons}</div></fieldset>`;
  }).join('');
  const opened = solvedCount(current);
  const fail = ui.accuseError ? `<div class="fail" data-accuse-msg><p>${esc(ui.accuseError)}</p></div>` : '';
  return `<section class="view" data-screen="accusation">
    <header class="view-head">
      <p class="kicker">Le réquisitoire</p>
      <h2>Porter l’accusation</h2>
      <p class="lede">Un suspect, un objet, un lieu. ${current ? `${opened} dossier${opened > 1 ? 's' : ''} ouvert${opened > 1 ? 's' : ''} sur 6.` : 'Choisissez d’abord une brigade.'} Vous pouvez accuser quand vous voulez : le carnet, lui, ne se trompe pas.</p>
    </header>
    ${readyBanner(current)}
    ${!current ? '<div class="banner"><p><a href="#accueil">Nommez la brigade</a> avant d’accuser, pour garder la tentative.</p></div>' : ''}
    <div class="accuse-grid">${groups}</div>
    ${fail}
    <div class="btn-row">
      <button type="button" class="btn btn-green" data-action="accuse">Valider ce trio</button>
      <a class="btn btn-ghost" href="#carnet">Revenir au carnet</a>
    </div>
  </section>`;
}

function renderVictory() {
  const solution = GAME.solution;
  return `<section class="view victory" data-screen="victoire">
    <div class="confetti-layer" id="confetti"></div>
    <div class="victory-card paper">
      <div class="reel-row">${reelSvg()}<span class="film-bridge"></span>${reelSvg()}</div>
      <p class="kicker" style="color:var(--laiton-deep)">Affaire classée</p>
      <h2>La Bobine était sous la table</h2>
      <ol class="trio">
        <li><span>Suspect</span>${esc(solution.suspect)}</li>
        <li><span>Objet</span>${esc(solution.object)}</li>
        <li><span>Lieu</span>${esc(solution.place)}</li>
      </ol>
      <div class="story">
        <p>Le 25 décembre 2026, entre dix heures et dix heures trente, la Bobine de Noël a quitté le projecteur. Pas pour s’enfuir bien loin.</p>
        <p>Florence, dite Mina, la Baronne, l’a glissée ${esc(solution.place)}. Pour signer son forfait sans écrire son nom, elle a laissé traîner ${esc(solution.object)} : un papier qui semble accuser La Contrôleuse, alors qu’Audrey roulait encore vers Lozanne.</p>
        <p>Autour d’elle, chacun avait un vrai alibi. Jean, Boris, roi d’la gliss, liftait encore sur le court. Margaux, Commandant Libéro, veillait sur la passerelle, casque vissé, rambardes aux normes. Maxime, le Colonel RH, négociait avec des lutins, visio interminable, sur un banc des berges. Audrey était dans le train. Et Édouard, Le Professeur, n’avait pas quitté le canapé : il a tout vu, ou presque. Sans ses notes, une bonne moitié des indices dormirait encore dans l’herbe. C’est le meilleur analyste de cette enquête, son parrain peut le confirmer, et toute la brigade est fière de lui.</p>
        <p>Le carton Corse ne gardait que des flèches et une carte postale. La planche de skimboard dormait dans les roseaux. Le casque était sur une tête honnête. Les pilules Anti-Stress n’ont stressé personne. Ni le projecteur, ni la passerelle, ni les berges, ni le pas de tir : la seule cachette encore possible était au jardin, sous un meuble que l’œil de lynx d’Édouard, depuis le salon, ne pouvait pas voir.</p>
        <p>Mina n’a pas emporté le film pour le garder. Elle l’a mis à l’abri pour que toute la famille passe l’après-midi à chercher ensemble. Le vrai cadeau, c’était l’enquête.</p>
      </div>
      <p class="joy">La Bobine vous attend ${esc(solution.place)}. Allez-y ensemble. Joyeux Noël.</p>
      <div class="btn-row" style="justify-content:center">
        <a class="btn btn-gold" href="#suspects">Revoir la galerie</a>
        <a class="btn btn-ghost" href="#carnet">Le carnet tamponné</a>
      </div>
    </div>
  </section>`;
}

function renderQG() {
  if (!ui.qgUnlocked) {
    return `<section class="view" data-screen="qg-lock">
      <div class="paper" style="max-width:28rem;margin:1rem auto">
        <p class="kicker" style="color:var(--laiton-deep)">Maître du jeu</p>
        <h2>Accès QG</h2>
        <p>Réservé à Guillaume. Les brigades n’ont pas besoin de cet écran.</p>
        <form class="name-form qg-form" data-qg-form>
          <input name="pass" type="password" autocomplete="off" placeholder="Code du QG" aria-label="Code du QG" autocapitalize="characters">
          <button class="btn btn-gold" type="submit">Entrer</button>
        </form>
        ${ui.qgError ? `<p class="msg-error">${esc(ui.qgError)}</p>` : ''}
      </div>
    </section>`;
  }
  const solution = GAME.solution;
  const check = audit();
  const codes = GAME.puzzles.map((puzzle) => {
    const variants = (puzzle.codeAccepted || []).filter((item) => normalize(item) !== normalize(puzzle.code));
    const names = puzzle.eliminates.map((item) => elementById(item.id).shortName).join(', ');
    return `<tr>
      <td>${puzzle.id}. ${esc(puzzle.polarTitle)}<br><span class="fine">${esc(puzzle.title)}</span></td>
      <td><strong>${esc(puzzle.code)}</strong>${variants.length ? `<br><span class="fine">${esc(variants.join(' · '))}</span>` : ''}</td>
      <td>${esc(names)}</td>
    </tr>
    ${puzzle.fieldNotes ? `<tr><td colspan="3" class="fine">${esc(puzzle.fieldNotes)}</td></tr>` : ''}`;
  }).join('');
  const matrix = GAME.elements.filter((element) => !element.guilty).map((element) => {
    const puzzle = puzzleById(element.eliminatedBy);
    return `<tr>
      <td>${esc(element.type === 'suspect' ? 'Suspect' : element.type === 'object' ? 'Objet' : 'Lieu')}</td>
      <td>${esc(element.name)}</td>
      <td class="tag-out">Innocenté</td>
      <td>${element.eliminatedBy} · ${puzzle ? esc(puzzle.title) : ''}</td>
    </tr>`;
  }).join('');
  const witness = puzzleById(3);
  const hints = GAME.puzzles.map((puzzle) => `<div class="hint-line">
      <p><strong>${puzzle.id}. ${esc(puzzle.title)}</strong><br>${esc(puzzle.whatsappHint)}</p>
      <button type="button" class="btn btn-ghost" data-action="copy" data-copy="hint-${puzzle.id}">Copier pour WhatsApp</button>
    </div>`).join('');
  const audioScript = puzzleById(4).audioScriptForward || '';
  return `<section class="view" data-screen="qg">
    <p class="warn">Écran du maître du jeu. Ne pas montrer aux brigades avant 16h30.</p>
    ${ui.resetDone ? '<div class="banner"><p>Partie réinitialisée sur cet appareil.</p></div>' : ''}
    <div class="secret">
      <p class="kicker">Solution secrète</p>
      <h2>${esc(solution.suspect)}</h2>
      <p>avec ${esc(solution.object)}</p>
      <p>${esc(solution.place)}</p>
    </div>
    <div class="paper">
      <h2>Les six codes</h2>
      <p class="${check.ok ? 'audit-ok' : 'audit-bad'}">${check.ok ? 'Contrôle : 13 éliminations, 13 éléments distincts, aucun coupable barré.' : 'Contrôle en échec : vérifier le fichier des énigmes.'}</p>
      <table class="qg-table">
        <thead><tr><th>Dossier</th><th>Code</th><th>Innocente</th></tr></thead>
        <tbody>${codes}</tbody>
      </table>
    </div>
    <div class="paper">
      <h2>Les 13 éliminations</h2>
      <table class="qg-table">
        <thead><tr><th>Type</th><th>Élément</th><th>Sort</th><th>Poste</th></tr></thead>
        <tbody>${matrix}</tbody>
      </table>
      <p class="fine">Restent en jeu, et coupables : ${esc(GAME.elements.filter((element) => element.guilty).map((element) => element.shortName).join(' · '))}</p>
    </div>
    <div class="paper">
      <h2>Témoin complice</h2>
      <p><strong>Mot de passe :</strong> « ${esc(witness.passwordRequired)} »</p>
      <p class="label">Avant le mot de passe</p>
      <pre class="script">${esc(witness.accompliceScript.beforePassword)}</pre>
      <p class="label">Après le mot de passe</p>
      <pre class="script">${esc(witness.accompliceScript.afterPassword)}</pre>
      <button type="button" class="btn btn-ghost" data-action="copy" data-copy="script">Copier le script</button>
    </div>
    <div class="paper">
      <h2>Indices WhatsApp</h2>
      <p class="fine">Un seul indice, à la brigade bloquée depuis plus de huit minutes.</p>
      ${hints}
    </div>
    <div class="paper">
      <h2>Script du contrôleur</h2>
      <p class="fine">Déjà enregistré dans l’enquête, à l’endroit et à l’envers. À relire si le son manque.</p>
      <pre class="script">${esc(audioScript)}</pre>
    </div>
    <div class="paper">
      <h2>Réinitialiser la partie</h2>
      <p>Efface toutes les brigades enregistrées sur cet appareil. Les codes du jeu, eux, ne bougent pas.</p>
      ${ui.confirmReset
        ? `<div class="confirm-box"><p>Tout effacer sur ce téléphone ?</p><div class="btn-row">
            <button type="button" class="btn btn-danger" data-action="reset-yes">Oui, tout effacer</button>
            <button type="button" class="btn btn-ghost" data-action="reset-no">Annuler</button>
          </div></div>`
        : '<button type="button" class="btn btn-danger" data-action="reset-ask">Réinitialiser la partie</button>'}
    </div>
  </section>`;
}

function render() {
  try {
    renderView();
  } catch (error) {
    console.error(error);
    const main = document.getElementById('app');
    if (main) {
      main.innerHTML = `<section class="paper"><h2>Le carnet a eu un hoquet</h2><p>${esc(error && error.message ? error.message : error)}</p></section>`;
    }
  }
}

function renderView() {
  flushNotes();
  captureDrafts();
  const y = window.scrollY;
  const current = team();
  const now = route();
  const changed = now !== ui.lastRoute;
  const main = document.getElementById('app');
  main.classList.toggle('anim', changed);
  let html = '';
  if (now === 'suspects') html = renderSuspects(current);
  else if (now === 'enigmes') html = renderEnigmes(current);
  else if (now === 'carnet') html = renderCarnet(current);
  else if (now === 'accusation') html = renderAccusation(current);
  else if (now === 'victoire') html = current && current.won ? renderVictory(current) : renderAccusation(current);
  else if (now === 'qg') html = renderQG();
  else html = renderHome(current);
  main.innerHTML = html;
  paintChrome(current);
  if (typeof pendingScroll === 'string' && pendingScroll.startsWith('puzzle:')) {
    const node = document.getElementById(`dossier-${pendingScroll.slice(7)}`);
    if (node) node.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  } else if (pendingScroll === 'top' || changed) {
    window.scrollTo(0, 0);
  } else {
    window.scrollTo(0, y);
  }
  ui.lastRoute = now;
  pendingScroll = null;
  afterRender(now);
}

function paintChrome(current) {
  const pill = document.querySelector('.team-pill');
  if (pill) pill.textContent = current ? current.name : 'Sans brigade';
  const solved = current ? current.solved : {};
  const sprockets = document.querySelector('.sprockets');
  if (sprockets && GAME) {
    sprockets.innerHTML = GAME.puzzles.map((puzzle) => `<i class="${solved[puzzle.id] ? 'on' : ''}"></i>`).join('');
    const n = solvedCount(current);
    sprockets.setAttribute('aria-label', `${n} dossier${n > 1 ? 's' : ''} ouvert${n > 1 ? 's' : ''} sur 6`);
  }
  document.querySelectorAll('.tabbar a').forEach((link) => {
    const tab = link.getAttribute('data-tab');
    const active = tab === route() || (tab === 'accusation' && route() === 'victoire');
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const sound = document.querySelector('[data-action="sound-toggle"]');
  if (sound) {
    sound.setAttribute('aria-pressed', db.sound ? 'true' : 'false');
    sound.setAttribute('aria-label', db.sound ? 'Couper le son des trouvailles' : 'Remettre le son des trouvailles');
    sound.textContent = db.sound ? '♪' : '♪̸';
  }
}

function afterRender(now) {
  if (now === 'victoire' || (now === 'accusation' && team() && team().won)) burstConfetti();
  if (now === 'enigmes' && ui.justSolved) {
    const id = ui.justSolved;
    setTimeout(() => { if (ui.justSolved === id) ui.justSolved = null; }, 1700);
  }
  if (now === 'suspects' && ui.freshEliminations.length) {
    setTimeout(() => { ui.freshEliminations = []; }, 1200);
  }
  if (now !== 'enigmes' && playingClip) {
    document.getElementById('clip-envers')?.pause();
    document.getElementById('clip-endroit')?.pause();
    playingClip = null;
  }
}

function burstConfetti() {
  const layer = document.getElementById('confetti');
  if (!layer || reducedMotion()) return;
  const colors = ['#7A1F32', '#E7C97A', '#F6EBD4', '#1E6B45', '#E24B55', '#fff', '#2F9A62'];
  for (let i = 0; i < 64; i += 1) {
    const bit = document.createElement('i');
    bit.className = 'confetti';
    if (i % 5 === 0) bit.classList.add('dot');
    if (i % 9 === 0) bit.classList.add('reel-bit');
    bit.style.left = `${Math.random() * 100}%`;
    bit.style.background = colors[i % colors.length];
    bit.style.animationDuration = `${2.2 + Math.random() * 1.8}s`;
    bit.style.animationDelay = `${Math.random() * 0.35}s`;
    layer.appendChild(bit);
  }
}

function go(hash) {
  pendingScroll = 'top';
  if (location.hash !== hash) location.hash = hash;
  if (ui.lastRoute !== route()) render();
}

function requireTeam() {
  ui.needTeam = true;
  if (route() !== 'accueil') go('#accueil');
  else render();
}

function submitCode(form) {
  const id = Number(form.getAttribute('data-code-form'));
  const value = form.elements.reponse.value;
  ui.drafts[id] = value;
  const current = team();
  if (!current) {
    requireTeam();
    return;
  }
  if (current.solved[id]) return;
  const puzzle = puzzleById(id);
  if (!accepts(puzzle, value)) {
    ui.codeError[id] = 'Ce code ne correspond pas à ce dossier. Réessayez, sans vous presser.';
    render();
    document.querySelector(`[data-code-form="${id}"] input`)?.focus();
    return;
  }
  current.solved[id] = Date.now();
  current.updatedAt = Date.now();
  delete ui.codeError[id];
  delete ui.drafts[id];
  ui.justSolved = id;
  ui.openPuzzle = id;
  ui.openTouched = true;
  ui.freshEliminations = puzzle.eliminates.map((item) => item.id);
  save();
  chime('ok');
  if (navigator.vibrate) navigator.vibrate(18);
  const names = puzzle.eliminates.map((item) => elementById(item.id).shortName).join(', ');
  announce(`Dossier ${id} ouvert. Innocentés : ${names}.`);
  pendingScroll = `puzzle:${id}`;
  render();
}

function unlockQG(value) {
  if (QG_CODES.has(normalize(value))) {
    ui.qgUnlocked = true;
    ui.qgError = '';
    sessionStorage.setItem('bobine-qg', '1');
    render();
    return;
  }
  ui.qgError = 'Ce code n’ouvre pas le QG.';
  render();
}

function copyText(text, button) {
  const done = () => {
    const previous = button.textContent;
    button.textContent = 'Copié !';
    setTimeout(() => { button.textContent = previous; }, 1400);
  };
  const fallback = () => {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    done();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(fallback);
  } else fallback();
}

function copyPayload(key) {
  if (key.startsWith('hint-')) {
    const puzzle = puzzleById(key.slice(5));
    return puzzle ? puzzle.whatsappHint : '';
  }
  if (key === 'script') {
    const witness = puzzleById(3);
    return `AVANT LE MOT DE PASSE\n${witness.accompliceScript.beforePassword}\n\nMOT DE PASSE\n${witness.passwordRequired}\n\nAPRÈS LE MOT DE PASSE\n${witness.accompliceScript.afterPassword}`;
  }
  return '';
}

function playAudio(which) {
  const envers = document.getElementById('clip-envers');
  const endroit = document.getElementById('clip-endroit');
  const target = which === 'envers' ? envers : endroit;
  const other = which === 'envers' ? endroit : envers;
  if (!target) return;
  if (playingClip === which) {
    target.pause();
    playingClip = null;
    render();
    return;
  }
  other.pause();
  playingClip = which;
  target.currentTime = 0;
  const promise = target.play();
  if (promise) {
    promise.catch(() => {
      playingClip = null;
      announce('Le son n’a pas pu démarrer. Réessayez le bouton.');
      render();
    });
  }
  render();
}

function onClick(event) {
  const link = event.target.closest('a[href^="#"]');
  if (link) {
    const next = link.getAttribute('href');
    if (next && next.length > 1) {
      event.preventDefault();
      if (location.hash !== next) location.hash = next;
      if (ui.lastRoute !== route()) {
        pendingScroll = 'top';
        render();
      }
      return;
    }
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'select-team') {
    selectTeam(button.dataset.name);
    return;
  }
  if (action === 'toggle-puzzle') {
    const id = Number(button.dataset.id);
    ui.openTouched = true;
    ui.openPuzzle = ui.openPuzzle === id ? null : id;
    render();
    return;
  }
  if (action === 'hint-ask') {
    ui.confirmHint = Number(button.dataset.id);
    render();
    return;
  }
  if (action === 'hint-no') {
    ui.confirmHint = null;
    render();
    return;
  }
  if (action === 'hint-yes') {
    const current = team();
    if (!current) {
      requireTeam();
      return;
    }
    current.hints[button.dataset.id] = true;
    current.updatedAt = Date.now();
    ui.confirmHint = null;
    save();
    render();
    return;
  }
  if (action === 'play-audio') {
    playAudio(button.dataset.which);
    return;
  }
  if (action === 'hyp') {
    const current = team();
    if (!current) {
      requireTeam();
      return;
    }
    const id = button.dataset.id;
    const mark = button.dataset.mark;
    if (current.hypotheses[id] === mark) delete current.hypotheses[id];
    else current.hypotheses[id] = mark;
    current.updatedAt = Date.now();
    save();
    render();
    return;
  }
  if (action === 'pick') {
    const current = team();
    if (!current) {
      requireTeam();
      return;
    }
    const type = button.dataset.type;
    const id = button.dataset.id;
    current.pick[type] = current.pick[type] === id ? '' : id;
    current.updatedAt = Date.now();
    ui.accuseError = '';
    save();
    render();
    return;
  }
  if (action === 'accuse') {
    accuse();
    return;
  }
  if (action === 'goto-qg') {
    go('#qg');
    return;
  }
  if (action === 'sound-toggle') {
    db.sound = !db.sound;
    save();
    if (db.sound) chime('ok');
    paintChrome(team());
    return;
  }
  if (action === 'copy') {
    copyText(copyPayload(button.dataset.copy), button);
    return;
  }
  if (action === 'reset-ask') {
    ui.confirmReset = true;
    render();
    return;
  }
  if (action === 'reset-no') {
    ui.confirmReset = false;
    render();
    return;
  }
  if (action === 'reset-yes') {
    const sound = db.sound;
    db = { activeTeam: '', sound, teams: {} };
    save();
    ui.confirmReset = false;
    ui.resetDone = true;
    ui.drafts = {};
    ui.codeError = {};
    ui.accuseError = '';
    ui.openTouched = false;
    ui.freshEliminations = [];
    render();
  }
}

function accuse() {
  const current = team();
  if (!current) {
    requireTeam();
    return;
  }
  const pick = current.pick;
  if (!pick.suspect || !pick.object || !pick.place) {
    ui.accuseError = 'Il manque un choix : un suspect, un objet et un lieu.';
    render();
    return;
  }
  const solution = GAME.solution;
  current.attempts += 1;
  current.updatedAt = Date.now();
  const ok = pick.suspect === solution.suspectId && pick.object === solution.objectId && pick.place === solution.placeId;
  if (ok) {
    current.won = true;
    ui.accuseError = '';
    save();
    chime('win');
    announce('Affaire classée. La Bobine est retrouvée.');
    if (route() !== 'victoire') go('#victoire');
    else render();
    return;
  }
  save();
  let message = WRONG[(current.attempts - 1) % WRONG.length];
  if (!allSolved(current)) {
    message += ' Il reste des dossiers verrouillés : ils ont souvent le dernier mot.';
  }
  ui.accuseError = message;
  render();
}

function onSubmit(event) {
  const form = event.target;
  if (form.matches('[data-code-form]')) {
    event.preventDefault();
    submitCode(form);
  } else if (form.matches('[data-team-form]')) {
    event.preventDefault();
    selectTeam(form.elements.team.value);
  } else if (form.matches('[data-qg-form]')) {
    event.preventDefault();
    unlockQG(form.elements.pass.value);
  }
}

function onInput(event) {
  if (event.target.matches('[data-notes]')) {
    const current = team();
    if (!current) return;
    current.notes = event.target.value;
    current.updatedAt = Date.now();
    save();
  }
  if (event.target.matches('[data-code-input]')) {
    const id = event.target.getAttribute('data-code-input');
    if (ui.codeError[id]) {
      delete ui.codeError[id];
      const message = event.target.closest('.puzzle-body')?.querySelector('.msg-error');
      if (message) message.remove();
      event.target.closest('.puzzle-body')?.classList.remove('shake');
    }
  }
}

function bindAudio() {
  ['clip-envers', 'clip-endroit'].forEach((id) => {
    const audio = document.getElementById(id);
    if (!audio) return;
    audio.addEventListener('ended', () => {
      playingClip = null;
      if (route() === 'enigmes') render();
    });
  });
}

async function boot() {
  load();
  ui.qgUnlocked = sessionStorage.getItem('bobine-qg') === '1';
  try {
    const response = await fetch('./enigmes.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('dossier introuvable');
    GAME = await response.json();
  } catch (error) {
    document.getElementById('app').innerHTML = `<section class="paper"><h2>Le dossier ne s’ouvre pas</h2><p>Rechargez la page. Si vous êtes hors réseau, ouvrez l’enquête une fois à la maison pour qu’elle reste disponible ensuite.</p></section>`;
    return;
  }
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('input', onInput);
  window.addEventListener('hashchange', () => {
    pendingScroll = 'top';
    render();
  });
  bindAudio();
  if (!location.hash) location.replace('#accueil');
  render();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

document.addEventListener('focusin', (event) => {
  if (!event.target.matches('input, textarea')) return;
  const rect = event.target.getBoundingClientRect();
  const tab = document.querySelector('.tabbar');
  const tabTop = tab ? tab.getBoundingClientRect().top : window.innerHeight;
  const headerBottom = document.querySelector('.sticky-top')?.getBoundingClientRect().bottom || 0;
  const covered = rect.bottom > tabTop - 12 || rect.top < headerBottom + 8;
  if (covered) event.target.scrollIntoView({ block: 'center', behavior: 'auto' });
});

boot();
