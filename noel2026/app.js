/* L’Affaire des Cadeaux Disparus — enquête statique, données dans enigmes.json. */
'use strict';

const STORAGE_KEY = 'cadeaux-disparus-2026-v4';
const LEGACY_KEYS = ['bobine-noel-2026', 'cadeaux-disparus-2026', 'cadeaux-disparus-2026-v2', 'cadeaux-disparus-2026-v3'];

let GAME = null;
let db = { active: 0, sound: true, teams: {} };
const ui = {
  drafts: {},
  codeError: {},
  qgUnlocked: false,
  qgError: '',
  needTeam: false,
  openPuzzle: null,
  openTouched: false,
  justSolved: null,
  fresh: [],
  confirmHint: null,
  confirmReset: false,
  resetDone: false,
  keywordError: '',
  holeError: '',
  accuseError: '',
  lastRoute: ''
};
let pendingScroll = null;
let audioCtx = null;
let playingClip = null;
let watchId = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function route() {
  const hash = (location.hash || '#accueil').slice(1);
  const known = ['accueil', 'suspects', 'enigmes', 'carnet', 'accusation', 'victoire', 'qg'];
  return known.includes(hash) ? hash : 'accueil';
}

function load() {
  LEGACY_KEYS.forEach((key) => localStorage.removeItem(key));
  sessionStorage.removeItem('bobine-qg');
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (raw && raw.teams) {
      db = raw;
      if (typeof db.sound !== 'boolean') db.sound = true;
      return;
    }
  } catch (error) { /* sauvegarde illisible : on repart d’une partie neuve */ }
  db = { active: 0, sound: true, teams: {} };
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

function blankProgress() {
  return {
    solved: {},
    hints: {},
    notes: '',
    hypotheses: {},
    pick: { suspect: '', moyen: '', cachette: '' },
    won: false,
    attempts: 0,
    audioUnlocked: false,
    holesUnlocked: false,
    pooled: false,
    cle1: false,
    cle2: false,
    updatedAt: Date.now()
  };
}

function heal(progress) {
  progress.solved = progress.solved || {};
  progress.hints = progress.hints || {};
  progress.hypotheses = progress.hypotheses || {};
  progress.notes = progress.notes || '';
  progress.pick = progress.pick || { suspect: '', moyen: '', cachette: '' };
  progress.won = !!progress.won;
  progress.attempts = progress.attempts || 0;
  progress.audioUnlocked = !!progress.audioUnlocked;
  progress.holesUnlocked = !!progress.holesUnlocked;
  progress.pooled = !!progress.pooled;
  progress.cle1 = !!progress.cle1;
  progress.cle2 = !!progress.cle2;
  return progress;
}

function teamMeta() {
  return GAME.teams.find((item) => item.n === Number(db.active)) || null;
}

function progress() {
  if (!db.active || !db.teams[db.active]) return null;
  return heal(db.teams[db.active]);
}

function selectTeam(n) {
  db.active = Number(n);
  if (!db.teams[db.active]) db.teams[db.active] = blankProgress();
  ui.needTeam = false;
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

function routeIds(meta) {
  if (!meta) return GAME.puzzles.map((puzzle) => puzzle.id);
  return [1, ...meta.outdoorOrder, ...meta.then];
}

function eliminatedMap(current) {
  const map = {};
  const meta = teamMeta();
  if (!current || !meta || !GAME.brigadeRewards) return map;
  const add = (brigadeN, fromOthers) => {
    const pack = GAME.brigadeRewards[String(brigadeN)];
    Object.entries(pack.byPuzzle).forEach(([puzzleId, reward]) => {
      if (fromOthers || current.solved[puzzleId]) map[reward.id] = fromOthers ? 'commun' : Number(puzzleId);
    });
  };
  add(meta.n, false);
  if (current.pooled) [1, 2, 3].forEach((n) => { if (n !== meta.n) add(n, true); });
  if (current.cle2) map['colonel-rh'] = 6;
  return map;
}

function rewardFor(elementId) {
  if (!GAME.brigadeRewards) return null;
  for (const pack of Object.values(GAME.brigadeRewards)) {
    for (const reward of Object.values(pack.byPuzzle)) {
      if (reward.id === elementId) return reward;
    }
  }
  if (elementId === 'colonel-rh') {
    return { text: 'L’enveloppe de la minipelle est formelle : le coupable vient tout juste de s’installer dans un nouvel appartement, au milieu de ses cartons de déménagement. Colonel RH est innocent. C’est le dernier nom à quitter le carnet.' };
  }
  return null;
}

function tally(map) {
  const counts = { suspect: 0, moyen: 0, cachette: 0 };
  GAME.elements.forEach((element) => {
    if (!map[element.id]) counts[element.type] += 1;
  });
  return counts;
}

function allSolved(current) {
  return !!current && GAME.puzzles.every((puzzle) => current.solved[puzzle.id]);
}

function solvedCount(current) {
  return current ? GAME.puzzles.filter((puzzle) => current.solved[puzzle.id]).length : 0;
}

function statusOf(element, map, won) {
  if (map[element.id]) return 'eliminated';
  if (won && element.guilty) return 'guilty';
  return 'open';
}

function proofFor(id) {
  const reward = rewardFor(id);
  if (!reward) return null;
  const element = elementById(id);
  return { proof: { title: element ? element.name : id, text: reward.text } };
}

function isUnlocked(id, current, meta) {
  if (!current || !meta) return id === 1;
  const ids = routeIds(meta);
  const index = ids.indexOf(Number(id));
  if (index <= 0) return true;
  return ids.slice(0, index).every((prev) => current.solved[prev]);
}

function nextHintAfter(id, meta) {
  if (!meta || !GAME.nextHints) return '';
  const ids = routeIds(meta);
  const index = ids.indexOf(Number(id));
  const nextId = ids[index + 1];
  return nextId ? (GAME.nextHints[String(nextId)] || '') : '';
}

function accepts(puzzle, input) {
  const needle = normalize(input);
  if (!needle) return false;
  const meta = teamMeta();
  const byTeam = puzzle.codeByTeam && meta ? puzzle.codeByTeam[String(meta.n)] : null;
  const variants = byTeam && byTeam.length ? byTeam : (puzzle.codeAccepted && puzzle.codeAccepted.length ? puzzle.codeAccepted : [puzzle.code]);
  return variants.some((variant) => normalize(variant) === needle);
}

function heat(meters) {
  if (meters <= 25) return { label: 'Brûlant !', level: 5 };
  if (meters <= 80) return { label: 'Chaud', level: 4 };
  if (meters <= 180) return { label: 'Tiède', level: 3 };
  if (meters <= 400) return { label: 'Froid', level: 2 };
  return { label: 'Glacial', level: 1 };
}

function distanceMeters(lat1, lon1, lat2, lon2) {
  const radius = 6371000;
  const rad = (value) => value * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
}

function formatDistance(meters) {
  if (meters >= 1000) return `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
  return `${Math.round(meters)} m`;
}

function mapsUrl(lat, lon) {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
}

function osmEmbed(lat, lon) {
  const padLon = 0.008;
  const padLat = 0.006;
  const bbox = `${lon - padLon},${lat - padLat},${lon + padLon},${lat + padLat}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lon}`;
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

function routeStrip(meta, current) {
  const ids = routeIds(meta);
  const next = ids.find((id) => !current || !current.solved[id]);
  return `<div class="route" aria-label="Parcours de la brigade">${ids.map((id) => {
    const done = current && current.solved[id];
    const cls = done ? 'on' : id === next ? 'next' : '';
    return `<i class="${cls}">${id}</i>`;
  }).join('')}</div>`;
}

function readyBanner(current) {
  if (!current) return '';
  if (current.won) {
    return '<div class="banner ready"><p>Affaire classée. <a href="#victoire">Revoir la confession</a></p></div>';
  }
  if (current.cle2) {
    return '<div class="banner ready"><p>Colonel RH est innocenté. Validez maintenant les trois dernières cartes : La Baronne, un tour de magie et un engin mécanique.</p></div>';
  }
  if (current.pooled) {
    return '<div class="banner ready"><p>Mise en commun faite. Assemblez la phrase des trois fragments pour départager Colonel RH et La Baronne.</p></div>';
  }
  if (current.solved[5]) {
    return '<div class="banner"><p>Votre fragment est là. Les trois brigades doivent mettre leurs pistes en commun.</p></div>';
  }
  return '';
}

function poolCard(current, meta) {
  if (!current || !meta || !current.solved[5]) return '';
  const pack = GAME.brigadeRewards[String(meta.n)];
  const mine = Object.values(pack.byPuzzle).filter((reward) => reward && reward.id).map((reward) => elementById(reward.id).name);
  if (!current.pooled) {
    return `<section class="paper" data-screen="mise-en-commun">
      <h2>Étape 6 · Mise en commun des 3 brigades</h2>
      <p>Cette étape se joue ensemble, uniquement quand <strong>les 3 brigades ont terminé leurs 5 épreuves</strong>.</p>
      <p>Vous avez innocenté : ${mine.map((name) => esc(name)).join(' · ')}.</p>
      <p>Votre fragment : <strong>${esc(pack.fragment)}</strong>. Les autres brigades apportent les deux autres fragments et ${12 - mine.length} autres pistes.</p>
      <button type="button" class="btn btn-gold" data-action="pool">Les 3 brigades sont réunies : mettre en commun</button>
    </section>`;
  }
  return `<section class="paper" data-screen="mise-en-commun">
    <h2>Étape 6 · Mise en commun des 3 brigades</h2>
    <p>Les 12 pistes sont au carnet. Il reste :</p>
    <ul>
      <li>2 suspects : Colonel RH et La Baronne</li>
      <li>1 moyen : Un tour de magie</li>
      <li>1 lieu : Dans un engin mécanique <em>(À roues ou à chenilles ?)</em></li>
    </ul>
    <p>Fragments : <strong>CHERCHEZ</strong> + <strong>SUR LA</strong> + <strong>MINIPELLE</strong>. Le vôtre est <strong>${esc(pack.fragment)}</strong>.</p>
  </section>`;
}

function renderFinal(current, meta) {
  if (!current || !meta) return '<p>Choisissez d’abord votre brigade.</p>';
  if (current.won) return '<p>Affaire classée. <a href="#victoire">Revoir le message vidéo de la Baronne</a>.</p>';
  if (!current.solved[5] || !current.pooled) {
    return '<p><strong>Étape 6 · Mise en commun.</strong> Elle se joue ensemble, une fois que les 3 brigades ont terminé leurs 5 épreuves : ouvrez l’onglet Mise en commun et mettez vos 12 pistes en commun.</p>';
  }
  const step1 = `<div class="password-card"><p>1 · Mise en commun faite</p><p>Il reste Colonel RH, La Baronne, Un tour de magie et Dans un engin mécanique <em>(À roues ou à chenilles ?)</em>.</p></div>`;
  const step2 = current.cle1
    ? `<div class="password-card"><p>2 · La phrase des trois fragments</p><p class="password-phrase">CHERCHEZ SUR LA MINIPELLE</p><p>Allez sur la minipelle du jardin : la Clé 2 vous y attend.</p></div>`
    : `<form data-corse-form>
      <p>2 · Assemblez les fragments des trois brigades.</p>
      <p class="password-phrase">CHERCHEZ + SUR LA + MINIPELLE</p>
      <div class="code-row">
        <input name="reponse" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Ex. CHERCHEZ SUR LA MINIPELLE" aria-label="Phrase assemblée">
        <button class="btn btn-green" type="submit">Valider</button>
      </div>
      ${ui.codeError[6] ? `<p class="msg-error">${esc(ui.codeError[6])}</p>` : ''}
    </form>`;
  const step3 = !current.cle1 ? '' : current.cle2
    ? `<div class="password-card"><p>Clé 2 — Fausse piste de la minipelle</p><p>Bien essayé, ce n’est pas dans la minipelle que sont les cadeaux ! En revanche, voici un dernier témoignage qui innocente Colonel RH : le coupable vient tout juste de s’installer dans un nouvel appartement, au milieu de ses cartons de déménagement…</p><p><strong>Colonel RH est innocenté. Il ne reste que La Baronne.</strong></p></div>`
    : `<button type="button" class="btn btn-gold" data-action="cle2">Nous avons trouvé la Clé 2 sur la minipelle</button>`;
  const step4 = current.cle2 ? renderFinalPick(current) : '';
  return `<p class="where"><strong>Étape 6 · Les trois brigades ensemble.</strong></p>${step1}${step2}${step3}${step4}`;
}

function renderFinalPick(current) {
  const pick = current.pick || {};
  const group = (type, label) => {
    const items = GAME.elements.filter((element) => element.type === type && (element.id !== 'colonel-rh')).filter((element) => !eliminatedMap(current)[element.id]);
    return `<div class="final-group"><p class="label">${label}</p><div class="choices">${items.map((element) => choiceButton(element, type, pick[type])).join('')}</div></div>`;
  };
  return `<div class="final-pick">
    <p>3 · Validez les trois cartes finales.</p>
    ${group('suspect', 'Le coupable')}${group('moyen', 'Le moyen')}${group('cachette', 'Le lieu')}
    <button type="button" class="btn btn-green" data-action="accuse">Valider les 3 cartes</button>
    ${ui.accuseError ? `<p class="msg-error">${esc(ui.accuseError)}</p>` : ''}
  </div>`;
}

function renderHome(current, meta) {
  const game = GAME.game;
  const buttons = GAME.teams.map((item) => {
    const pressed = meta && meta.n === item.n;
    return `<button type="button" class="team-btn" data-action="select-team" data-id="${item.n}" aria-pressed="${pressed ? 'true' : 'false'}">Brigade ${item.n} — ${esc(item.envelopeName)}</button>`;
  }).join('');
  const guide = meta ? `<div class="paper" style="margin-top:1rem">
      <h2>Votre QG</h2>
      <p><strong>${esc(meta.qg)}</strong></p>
      <p class="fine">Balad’Azergues dans cet ordre : ${meta.outdoorOrder.join(' → ')}, puis dans le jardin : ${meta.then.join(' → ')}.</p>
      ${routeStrip(meta, current)}
      <div class="btn-row"><a class="btn btn-gold" href="#enigmes">Ouvrir les dossiers</a></div>
    </div>` : '';
  return `<section class="view">
    ${ui.needTeam ? '<div class="banner"><p>Choisissez d’abord votre brigade : le téléphone garde alors vos codes.</p></div>' : ''}
    ${readyBanner(current)}
    <div class="home-grid">
      <div class="poster">
        <p class="poster-stars">★ Polar familial ★</p>
        <p class="poster-date">Vendredi 25 décembre 2026</p>
        <h2 class="poster-title">L’Affaire<br>des <em>Cadeaux</em><br>Disparus</h2>
        <p class="poster-foot">Chazay-d’Azergues</p>
      </div>
      <div class="paper intro">
        <p class="kicker" style="color:var(--laiton-deep)">${esc(game.subtitle)}</p>
        <p>Pendant que toute la famille était occupée en dehors du salon, tous les cadeaux sous le sapin ont disparu. À la place, un paquet au nom d’Arthur lance l’enquête.</p>
        <p><strong>Qui</strong> a aidé à les prendre, <strong>avec quel moyen</strong>, et <strong>où</strong> ils sont cachés.</p>
        <p class="label">La lettre lue à voix haute</p>
        ${(GAME.story.thiefLetter.paragraphs || []).map((paragraph) => `<p>${esc(paragraph)}</p>`).join('')}
        <p class="fine">QG : ${esc(game.hq.address)}. <a class="map-link" href="${esc(game.hq.mapsUrl)}" target="_blank" rel="noopener">Voir la carte</a></p>
      </div>
    </div>
    <div class="paper team-block" style="margin-top:1rem">
      <h2>Quelle brigade êtes-vous ?</h2>
      <p class="fine">Comme sur l’enveloppe : choisissez Brigade 1, 2 ou 3.</p>
      <div class="team-row">${buttons}</div>
      ${current ? `<p class="fine">${solvedCount(current)} épreuve${solvedCount(current) > 1 ? 's' : ''} validée${solvedCount(current) > 1 ? 's' : ''} sur 6. Progression gardée sur cet appareil.</p>` : ''}
    </div>
    ${guide}
  </section>`;
}

function renderSuspects(current) {
  const map = eliminatedMap(current);
  const won = !!(current && current.won);
  const fresh = new Set(ui.fresh || []);
  const cards = GAME.elements.filter((element) => element.type === 'suspect').map((element) => {
    const status = statusOf(element, map, won);
    const found = proofFor(element.id);
    const stamp = status === 'eliminated'
      ? `<span class="stamp${fresh.has(element.id) ? ' slam' : ''}">INNOCENTÉ</span>`
      : status === 'guilty'
        ? `<span class="stamp coupable">COUPABLE</span>`
        : '';
    const proof = status === 'eliminated' && found
      ? `<details class="proof"><summary>${esc(found.proof.title)}</summary><p>${esc(found.proof.text)}</p></details>`
      : '';
    const ribbon = element.id === 'professeur' ? '<span class="ribbon">Le meilleur analyste de l’enquête</span>' : '';
    return `<article class="suspect paper${fresh.has(element.id) ? ' flip-in' : ''}" data-suspect="${esc(element.id)}" data-cleared="${status}">
      <div class="polaroid">
        <span class="washi" aria-hidden="true"></span>
        <img src="./portraits/${esc(element.publicPortraitName)}" alt="Portrait polar de ${esc(element.name)}" width="720" height="960" data-portrait="${esc(element.publicPortraitName)}">
        ${stamp}
      </div>
      <div class="suspect-body">
        ${ribbon}
        <p class="nick">Carte N° ${esc(element.card || element.dossier)}</p>
        <h3>${esc(element.name)}</h3>
        <p class="bio">${esc(element.bio)}</p>
        <p class="label">Alibi</p>
        <p class="alibi">${esc(element.alibi)}</p>
        ${proof}
      </div>
    </article>`;
  }).join('');
  return `<section class="view">
    <header class="view-head">
      <p class="kicker">Galerie polar</p>
      <h2>Les six suspects</h2>
      <p class="lede">On les reconnaît au portrait. Le tampon n’arrive qu’avec une preuve.</p>
    </header>
    ${readyBanner(current)}
    <div class="gallery">${cards}</div>
  </section>`;
}

function geoBlock(kind, lat, lon) {
  return `<div class="radar" data-geo="${kind}" data-lat="${lat}" data-lon="${lon}">
    <p class="dist">…</p>
    <p class="fine">Activez la localisation du téléphone. Aucune carte n’est affichée ici.</p>
  </div>
  <a class="btn btn-ghost" href="${esc(mapsUrl(lat, lon))}" target="_blank" rel="noopener">Ouvrir sur Maps</a>`;
}

function accessBlock(puzzle, current, meta) {
  if (puzzle.accessMode === 'qg-envelope') {
    const room = meta ? meta.qg : 'l’enveloppe de votre capitaine';
    return `<div class="base-note"><p><strong>Votre QG :</strong> ${esc(room)}</p><p class="fine">${esc(GAME.gpsModes.puzzle1.description)}</p></div>`;
  }
  if (puzzle.accessMode === 'gps-radar') {
    const spot = GAME.gpsModes.puzzle2;
    const shown = spot.playerLabel || spot.label;
    return `<div class="radar-wrap">${geoBlock('radar', spot.lat, spot.lon)}
      <p class="fine">${esc(shown)}</p></div>`;
  }
  if (puzzle.accessMode === 'moving-witness') {
    const password = (puzzle.mechanic && puzzle.mechanic.password) || '';
    return `<div class="base-note witness-card">
      <p>Pas de coordonnées. Marchez le long de la boucle de la Balad’Azergues pour croiser l’informateur, qui avance en sens inverse.</p>
      <p>Il porte <strong>un manteau long marron foncé, un chapeau et une canne</strong>.</p>
      <p>Abordez-le et murmurez-lui le mot de passe donné par l’appli à l’épreuve 1. Il vous remet l’enveloppe de votre brigade.</p>
      <p class="password-phrase">« ${esc(password)} »</p>
    </div>`;
  }
  if (puzzle.accessMode === 'photo-mystery') {
    return `<div class="photo-box">
      <img src="./poste4-photo-mystere.jpg" alt="Photo du lieu où se trouve le prochain indice" width="600" height="450">
    </div>${renderAudio(current)}`;
  }
  const note = puzzle.id === 5 ? GAME.gpsModes.returnToBase.puzzle5 : GAME.gpsModes.returnToBase.puzzle6;
  return `<div class="base-note"><p>${esc(note)}</p></div>`;
}

function renderAudio(current) {
  const unlocked = !!(current && current.audioUnlocked);
  const playingEnvers = playingClip === 'envers';
  const playingEndroit = playingClip === 'endroit';
  const lock = unlocked ? '' : `<form data-keyword-form>
      <p>Le bouton « Remettre à l’endroit » attend le mot-clé du logigramme des trains.</p>
      <div class="code-row">
        <input name="keyword" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Mot-clé" aria-label="Mot-clé du décodeur" value="${esc(ui.drafts.keyword || '')}">
        <button class="btn btn-gold" type="submit">Déverrouiller</button>
      </div>
      ${ui.keywordError ? `<p class="msg-error">${esc(ui.keywordError)}</p>` : ''}
    </form>`;
  return `<div class="audio-box">
    <button type="button" class="btn btn-ghost" data-action="play-audio" data-which="envers" aria-pressed="${playingEnvers ? 'true' : 'false'}">${playingEnvers ? 'Stop · appel à l’envers' : 'Écouter l’annonce à l’envers'}</button>
    <button type="button" class="btn btn-gold" data-action="play-audio" data-which="endroit" aria-pressed="${playingEndroit ? 'true' : 'false'}" ${unlocked ? '' : 'disabled'}>${playingEndroit ? 'Stop · annonce à l’endroit' : 'Remettre à l’endroit'}</button>
    ${lock}
  </div>`;
}

function renderExtraClues(puzzle) {
  if (Array.isArray(puzzle.appSteps)) {
    const steps = puzzle.appSteps.map((step) => `<li>${esc(step)}</li>`).join('');
    const phrase = puzzle.thiefPhrase ? `<aside class="password-card"><p>La phrase du Voleur</p><p class="password-phrase">« ${esc(puzzle.thiefPhrase)} »</p></aside>` : '';
    const safety = Array.isArray(puzzle.safety) ? `<div class="hint-box"><p><strong>Sécurité de tir.</strong> ${puzzle.safety.map((line) => esc(line)).join(' ')}</p></div>` : '';
    return `<ol class="clue-hunt">${steps}</ol>${phrase}${safety}`;
  }
  const mechanic = puzzle.mechanic || {};
  if (Array.isArray(mechanic.clues) && mechanic.displayOrder) {
    const byN = Object.fromEntries(mechanic.clues.map((clue) => [clue.n, clue]));
    const items = mechanic.displayOrder.map((n) => byN[n]).filter(Boolean).map((clue) => (
      `<li><span class="label">Lettre ${esc(clue.letter)}</span> ${esc(clue.text)}</li>`
    )).join('');
    return `<ol class="clue-hunt">${items}</ol><p class="fine">Ces lettres sont volontairement dans le désordre.</p>`;
  }
  if (Array.isArray(mechanic.letterClues)) {
    const items = mechanic.letterClues.map((clue) => (
      `<li><span class="label">${esc(clue.type)}</span> ${esc(clue.text)}</li>`
    )).join('');
    return `<ol class="clue-hunt">${items}</ol>`;
  }
  return '';
}

function renderHint(puzzle, current) {
  const hint = puzzle.whatsappHint;
  if (current && current.hints[puzzle.id]) {
    return `<div class="hint-box"><p><strong>Indice de secours.</strong> ${esc(hint)}</p></div>`;
  }
  if (ui.confirmHint === puzzle.id) {
    return `<div class="confirm-box">
      <p>Cet indice est là si la brigade bloque. On l’affiche ?</p>
      <div class="btn-row">
        <button type="button" class="btn btn-gold" data-action="hint-yes" data-id="${puzzle.id}">Oui, l’indice</button>
        <button type="button" class="btn btn-ghost" data-action="hint-no">Pas encore</button>
      </div>
    </div>`;
  }
  return `<button type="button" class="hint-btn" data-action="hint-ask" data-id="${puzzle.id}">Indice de secours</button>`;
}

function renderPuzzle(puzzle, current, meta) {
  const solved = !!(current && current.solved[puzzle.id]);
  const ids = routeIds(meta);
  const step = ids.indexOf(puzzle.id) + 1;
  if (!solved && !isUnlocked(puzzle.id, current, meta)) {
    return `<article class="puzzle paper" id="dossier-${puzzle.id}" data-puzzle="${puzzle.id}" data-status="verrouille" aria-disabled="true">
    <div class="puzzle-head" style="opacity:.55">
      <span class="dossier-no">?</span>
      <span class="puzzle-titles"><small>Étape ${step}</small><strong>Épreuve verrouillée</strong></span>
      <span class="badges"><span class="badge lock">Verrouillé</span></span>
    </div>
    <p class="fine" style="padding:0 1rem 1rem">Elle s’ouvrira quand l’épreuve précédente sera validée.</p>
  </article>`;
  }
  const open = ui.openPuzzle === puzzle.id;
  let body = '';
  if (open) {
    if (puzzle.id === 6) {
      body = `<div class="puzzle-body">${renderFinal(current, meta)}${current && !current.won ? renderHint(puzzle, current) : ''}</div>`;
    } else if (solved) {
      const reward = meta && GAME.brigadeRewards[String(meta.n)].byPuzzle[String(puzzle.id)];
      let proof = '';
      if (reward && puzzle.id === 1) {
        proof = '<p class="clue"><b>La phrase est au dos des 6 cartes conservées</b>Relisez-la dans l’ordre : elle innocente une carte, un suspect, un moyen ou un lieu. Mettez-la de côté et barrez-la dans votre carnet. L’appli ne répète pas cette phrase.</p>';
      } else if (reward && (puzzle.id === 2 || puzzle.id === 3 || puzzle.id === 4)) {
        const element = elementById(reward.id);
        proof = `<p class="clue"><b>Carte N° ${esc(element.card || '')} · ${esc(element.name)}</b>Hors de cause : mettez la carte de côté et barrez-la dans votre carnet.</p>`;
      } else if (!reward && puzzle.id >= 1 && puzzle.id <= 4) {
        const notes = meta && GAME.brigadeRewards[String(meta.n)].noRewardNote;
        const note = (notes && notes[String(puzzle.id)]) || 'Aucune carte innocentée à cette étape pour votre brigade : passez à la suite, chaque indice comptera pour le final !';
        proof = `<p class="clue"><b>Pas de carte à écarter</b>${esc(note)}</p>`;
      }
      const fragment = puzzle.id === 5
        ? `<aside class="password-card"><p>Votre fragment de la phrase secrète</p><p class="password-phrase">${esc(GAME.brigadeRewards[String(meta.n)].fragment)}</p><p>Ce morceau ne veut rien dire seul. Gardez-le pour le Final commun, et restez au jardin.</p></aside>`
        : '';
      const pass = puzzle.unlocks && puzzle.unlocks.witnessPassword
        ? `<aside class="password-card"><p>Mot de passe de l’informateur (épreuve 3)</p><p class="password-phrase">« ${esc(puzzle.unlocks.witnessPassword)} »</p><p>À lui murmurer quand vous le croiserez sur la boucle.</p></aside>`
        : '';
      const hintText = nextHintAfter(puzzle.id, meta);
      const next = hintText
        ? `<aside class="password-card"><p>Indice pour la suite</p><p>${esc(hintText)}</p></aside>`
        : '';
      body = `<div class="puzzle-body"><p class="seal${ui.justSolved === puzzle.id && !reducedMotion() ? ' slam' : ''}">Épreuve validée</p>${pass}${proof}${fragment}${next}</div>`;
    } else {
      const draft = ui.drafts[puzzle.id] || '';
      const numeric = /^[0-9]+$/.test(String(puzzle.code));
      body = `<div class="puzzle-body${ui.codeError[puzzle.id] ? ' shake' : ''}">
        <p class="where"><strong>Lieu.</strong> ${esc(puzzle.location)} · ${esc(puzzle.durationMinutes)} min</p>
        <pre class="consigne">${esc(puzzle.prompt)}</pre>
        ${renderExtraClues(puzzle)}
        ${accessBlock(puzzle, current, meta)}
        <form data-code-form="${puzzle.id}">
          <label class="sr-only" for="code-${puzzle.id}">Code du dossier ${puzzle.id}</label>
          <div class="code-row">
            <input id="code-${puzzle.id}" name="reponse" data-code-input="${puzzle.id}" value="${esc(draft)}" placeholder="${puzzle.id === 2 || puzzle.id === 3 ? 'Le mot trouvé' : 'Le code'}" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" inputmode="${numeric ? 'numeric' : 'text'}" enterkeyhint="go">
            <button class="btn btn-green" type="submit">Ouvrir</button>
          </div>
        </form>
        ${ui.codeError[puzzle.id] ? `<p class="msg-error">${esc(ui.codeError[puzzle.id])}</p>` : ''}
        ${renderHint(puzzle, current)}
      </div>`;
    }
  }
  return `<article class="puzzle paper${solved ? ' resolu' : ''}${ui.justSolved === puzzle.id ? ' just-solved' : ''}" id="dossier-${puzzle.id}" data-puzzle="${puzzle.id}" data-status="${solved ? 'resolu' : 'verrouille'}">
    <button type="button" class="puzzle-head" data-action="toggle-puzzle" data-id="${puzzle.id}" aria-expanded="${open ? 'true' : 'false'}">
      <span class="dossier-no">${puzzle.id}</span>
      <span class="puzzle-titles">
        <small>Étape ${step} · ${esc(puzzle.durationMinutes)} min</small>
        <strong>${esc(puzzle.title)}</strong>
      </span>
      <span class="badges">${solved ? '<span class="badge ok">Résolu</span>' : '<span class="badge lock">À résoudre</span>'}</span>
    </button>
    ${body}
  </article>`;
}

function renderEnigmes(current, meta) {
  const ids = routeIds(meta);
  if (!ui.openTouched) {
    const first = ids.find((id) => !current || !current.solved[id]);
    ui.openPuzzle = first || null;
    ui.openTouched = true;
  }
  const pass = current && current.solved[1]
    ? `<aside class="password-card"><p>Mot de passe de l’informateur</p><p class="password-phrase">« ${esc(puzzleById(1).unlocks.witnessPassword)} »</p></aside>`
    : '';
  const intro = meta
    ? `<p class="lede">Votre QG : ${esc(meta.qg)}. Sur la Balad’Azergues : ${meta.outdoorOrder.join(' → ')}, puis dans le jardin.</p>${routeStrip(meta, current)}`
    : '<p class="lede">Choisissez une brigade sur l’accueil pour voir votre ordre.</p>';
  return `<section class="view">
    <header class="view-head">
      <p class="kicker">Carnet de terrain</p>
      <h2>Les épreuves</h2>
      ${intro}
    </header>
    ${readyBanner(current)}
    ${pass}
    ${poolCard(current, meta)}
    ${ids.map((id) => renderPuzzle(puzzleById(id), current, meta)).join('')}
  </section>`;
}

function renderCarnet(current) {
  const map = eliminatedMap(current);
  const won = !!(current && current.won);
  const left = tally(map);
  const ready = allSolved(current) && left.suspect === 1 && left.moyen === 1 && left.cachette === 1;
  const heads = [['suspect', 'Les suspects'], ['moyen', 'Les moyens'], ['cachette', 'Les lieux']];
  const sections = heads.map(([type, title]) => {
    const rows = GAME.elements.filter((element) => element.type === type).map((element) => {
      const status = statusOf(element, map, won);
      const found = proofFor(element.id);
      let meta = 'Encore en jeu';
      if (status === 'eliminated') {
        const by = map[element.id];
        meta = by === 'commun' ? 'Innocenté · mise en commun' : `Innocenté · dossier n°${by}`;
      }
      if (status === 'guilty') meta = 'Coupable';
      const proof = status === 'eliminated' && found
        ? `<details class="proof"><summary>Voir la preuve</summary><p>${esc(found.proof.text)}</p></details>`
        : '';
      let actions = '';
      if (status === 'open' && current) {
        const hyp = current.hypotheses[element.id] || '';
        actions = `<div class="row-actions">
          <button type="button" class="mini" data-action="hyp" data-id="${esc(element.id)}" data-mark="piste" aria-pressed="${hyp === 'piste' ? 'true' : 'false'}">Notre piste</button>
          <button type="button" class="mini soft" data-action="hyp" data-id="${esc(element.id)}" data-mark="ecarte" aria-pressed="${hyp === 'ecarte' ? 'true' : 'false'}">On écarte</button>
        </div>`;
      }
      return `<div class="row is-${status === 'eliminated' ? 'out' : status}" data-element="${esc(element.id)}" data-official="${status}" data-by="${map[element.id] || ''}">
        <p class="ename">${element.card ? `N° ${esc(element.card)} · ` : ''}${esc(element.name)}${element.subtitle ? `<br><small class="esub">${esc(element.subtitle)}</small>` : ''}</p>
        <p class="row-meta">${meta}</p>
        ${actions}
        ${proof}
      </div>`;
    }).join('');
    return `<section class="paper"><h3>${title}</h3>${rows}</section>`;
  }).join('');
  const eliminatedCount = GAME.elements.filter((element) => map[element.id]).length;
  const notes = current
    ? `<label class="notes paper"><span>Notes de la brigade</span><textarea data-notes>${esc(current.notes)}</textarea></label>`
    : '';
  const word = (n, one, many) => (n === 1 ? one : many);
  return `<section class="view">
    <header class="view-head">
      <p class="kicker">Fiche de déduction</p>
      <h2>Le carnet</h2>
      <p class="lede">${eliminatedCount} piste${eliminatedCount > 1 ? 's' : ''} innocentée${eliminatedCount > 1 ? 's' : ''}.</p>
    </header>
    ${readyBanner(current)}
    <div class="counters" data-remaining data-suspects="${left.suspect}" data-moyens="${left.moyen}" data-cachettes="${left.cachette}">
      <div class="counter"><b>${left.suspect}</b><span>${word(left.suspect, 'suspect', 'suspects')}</span></div>
      <div class="counter"><b>${left.moyen}</b><span>${word(left.moyen, 'moyen', 'moyens')}</span></div>
      <div class="counter"><b>${left.cachette}</b><span>${word(left.cachette, 'lieu', 'lieux')}</span></div>
    </div>
    <div class="sheet${ready ? ' is-ready' : ''}">${sections}</div>
    ${notes}
  </section>`;
}

function choiceButton(element, type, picked) {
  const portrait = element.type === 'suspect'
    ? `<img src="./portraits/${esc(element.publicPortraitName)}" alt="" width="42" height="56">`
    : '';
  return `<button type="button" class="choice" data-action="pick" data-type="${type}" data-id="${esc(element.id)}" aria-pressed="${picked === element.id ? 'true' : 'false'}">
    ${portrait}<span><b>${esc(element.name)}</b>${element.subtitle ? `<br><small class="esub">${esc(element.subtitle)}</small>` : ''}</span>
  </button>`;
}

function renderAccusation(current, meta) {
  if (current && current.won) return renderVictory();
  return `<section class="view" data-screen="accusation">
    <header class="view-head">
      <p class="kicker">Le réquisitoire</p>
      <h2>La mise en commun</h2>
      <p class="lede">Étape 6 : on la joue ensemble, quand les 3 brigades ont terminé leurs 5 épreuves.</p>
    </header>
    ${readyBanner(current)}
    ${poolCard(current, meta)}
    <div class="btn-row"><a class="btn btn-ghost" href="#enigmes">Revenir aux dossiers</a></div>
  </section>`;
}

function renderVictory() {
  return `<section class="view victory" data-screen="victoire">
    <div class="confetti-layer" id="confetti"></div>
    <div class="victory-card paper">
      <p class="kicker" style="color:var(--laiton-deep)">Affaire classée</p>
      <h2>Le coffre de la voiture de Mina</h2>
      <ol class="trio">
        <li><span>Suspect</span>${esc(GAME.solution.suspectName)}</li>
        <li><span>Moyen</span>${esc(GAME.solution.moyenName)}</li>
        <li><span>Lieu</span>le coffre de la voiture de Mina</li>
      </ol>
      <div class="story"><p>${esc(GAME.accusation.revealText)}</p><p>${esc(GAME.accusation.then)}</p></div>
      <div class="baronne-video"><p class="kicker" style="color:var(--laiton-deep)">Message vidéo de la Baronne</p><video controls playsinline preload="metadata" src="./video-baronne.mp4" style="width:100%;max-width:420px;border-radius:12px;display:block;margin:1rem auto;"></video></div>
      <p class="joy">Joyeux Noël.</p>
    </div>
  </section>`;
}

function renderQG() {
  if (!ui.qgUnlocked) {
    return `<section class="view" data-screen="qg-lock">
      <div class="paper" style="max-width:28rem;margin:1rem auto">
        <p class="kicker" style="color:var(--laiton-deep)">Maître du jeu</p>
        <h2>Accès QG</h2>
        <form class="name-form qg-form" data-qg-form>
          <input name="pass" type="password" autocomplete="off" placeholder="Code du QG" aria-label="Code du QG">
          <button class="btn btn-gold" type="submit">Entrer</button>
        </form>
        ${ui.qgError ? `<p class="msg-error">${esc(ui.qgError)}</p>` : ''}
      </div>
    </section>`;
  }
  const solution = GAME.solution;
  const codes = GAME.puzzles.map((puzzle) => `<tr><td>${puzzle.id}. ${esc(puzzle.title)}</td><td><strong>${esc((GAME.mj.codes && GAME.mj.codes[String(puzzle.id)]) || puzzle.code)}</strong></td><td>${esc(puzzle.fieldNotes || '')}</td></tr>`).join('');
  const split = Object.entries(GAME.brigadeRewards).map(([brigade, pack]) => {
    const names = Object.entries(pack.byPuzzle).filter(([, reward]) => reward && reward.id).map(([puzzleId, reward]) => `${puzzleId}. ${elementById(reward.id).name}`).join(' · ');
    return `<p><strong>Brigade ${brigade}</strong> — ${esc(names)}. Fragment <strong>${esc(pack.fragment)}</strong>.</p>`;
  }).join('');
  const ownerOf = (id) => {
    for (const [brigade, pack] of Object.entries(GAME.brigadeRewards)) {
      if (Object.values(pack.byPuzzle).some((reward) => reward.id === id)) return `Brigade ${brigade}`;
    }
    return id === 'colonel-rh' ? 'Final commun' : '';
  };
  const matrix = GAME.elements.filter((element) => !element.guilty).map((element) => `<tr>
      <td>${esc(element.type)}</td><td>${esc(element.name)}</td><td class="tag-out">Innocenté</td><td>${esc(ownerOf(element.id))}</td>
    </tr>`).join('');
  const witness = puzzleById(3);
  const hints = Object.entries(GAME.whatsapp.hints).map(([id, text]) => `<div class="hint-line">
      <p><strong>${id}.</strong> ${esc(text)}</p>
      <button type="button" class="btn btn-ghost" data-action="copy" data-copy="hint-${id}">Copier pour WhatsApp</button>
    </div>`).join('');
  const gps = ['puzzle2', 'puzzle3', 'puzzle4'].map((key) => {
    const spot = GAME.gpsModes[key];
    const where = spot.lat ? `${esc(spot.label)} — ${spot.lat}, ${spot.lon}` : esc(spot.label);
    return `<p><strong>Poste ${key.slice(-1)}.</strong> ${where}<br><span class="fine">${esc(spot.tag || spot.description || '')}</span></p>`;
  }).join('');
  const routes = GAME.teams.map((item) => `<p>Brigade ${item.n} — ${esc(item.envelopeName)} · ${esc(item.qg)} · ${item.outdoorOrder.join(' → ')} puis ${item.then.join(' → ')}</p>`).join('');
  return `<section class="view" data-screen="qg">
    <p class="warn">Écran du maître du jeu. Ne pas montrer aux brigades avant 16h40.</p>
    ${ui.resetDone ? '<div class="banner"><p>Partie réinitialisée sur cet appareil.</p></div>' : ''}
    <div class="secret">
      <p class="kicker">Solution secrète</p>
      <h2>${esc(solution.suspectName)}</h2>
      <p>avec ${esc(solution.moyenName)}</p>
      <p>${esc(solution.cachetteName)}</p>
      <p class="fine">${esc(solution.cachetteNote)}</p>
    </div>
    <div class="paper">
      <h2>Les codes</h2>
      <p class="audit-ok">Mot-clé audio : ${esc(GAME.mj.audioKeyword)}. Code final : ${esc(GAME.finalCode.word)}.</p>
      ${split}
      <table class="qg-table"><thead><tr><th>Dossier</th><th>Code</th><th>Innocente</th></tr></thead><tbody>${codes}</tbody></table>
    </div>
    <div class="paper"><h2>Les 13 éliminations</h2>
      <table class="qg-table"><thead><tr><th>Type</th><th>Élément</th><th>Sort</th><th>Poste</th></tr></thead><tbody>${matrix}</tbody></table>
    </div>
    <div class="paper"><h2>Parcours</h2>${routes}</div>
    <div class="paper"><h2>Coordonnées GPS</h2>${gps}</div>
    <div class="paper">
      <h2>Témoin</h2>
      <p><strong>Mot de passe :</strong> « ${esc(witness.mechanic.password)} »</p>
      <pre class="script">${esc(witness.mechanic.witnessScriptBeforePassword)}</pre>
      ${(witness.proofs || []).map((proof) => `<p class="clue"><b>${esc(proof.title)}</b>${esc(proof.text)}</p>`).join('')}
    </div>
    <div class="paper"><h2>Indices WhatsApp</h2>${hints}</div>
    <div class="paper"><h2>Annonces du contrôleur</h2>${Object.entries(puzzleById(4).audio.forwardScriptByTeam || { 1: puzzleById(4).audio.forwardScript }).map(([n, text]) => `<p><strong>Brigade ${esc(n)}</strong></p><pre class="script">${esc(text)}</pre>`).join('')}</div>
    <div class="paper">
      <h2>Réinitialiser la partie</h2>
      ${ui.confirmReset
        ? `<div class="confirm-box"><p>Tout effacer sur ce téléphone ?</p><div class="btn-row">
            <button type="button" class="btn btn-danger" data-action="reset-yes">Oui, tout effacer</button>
            <button type="button" class="btn btn-ghost" data-action="reset-no">Annuler</button>
          </div></div>`
        : '<button type="button" class="btn btn-danger" data-action="reset-ask">Réinitialiser la partie</button>'}
    </div>
  </section>`;
}

function flushNotes() {
  const notes = document.querySelector('[data-notes]');
  const current = progress();
  if (notes && current && notes.value !== current.notes) {
    current.notes = notes.value;
    save();
  }
}

function captureDrafts() {
  document.querySelectorAll('[data-code-input]').forEach((input) => {
    ui.drafts[input.getAttribute('data-code-input')] = input.value;
  });
  const keyword = document.querySelector('[data-keyword-form] [name="keyword"]');
  if (keyword) ui.drafts.keyword = keyword.value;
  document.querySelectorAll('[name^="hole-"]').forEach((input) => {
    ui.drafts[input.name] = input.value;
  });
}

function render() {
  try {
    renderView();
  } catch (error) {
    const main = document.getElementById('app');
    if (main) main.innerHTML = `<section class="paper"><h2>Le carnet a eu un hoquet</h2><p>${esc(error.message)}</p></section>`;
  }
}

function renderView() {
  flushNotes();
  captureDrafts();
  const y = window.scrollY;
  const current = progress();
  const meta = teamMeta();
  const now = route();
  const changed = now !== ui.lastRoute;
  const main = document.getElementById('app');
  main.classList.toggle('anim', changed);
  let html = '';
  if (now === 'suspects') html = renderSuspects(current);
  else if (now === 'enigmes') html = renderEnigmes(current, meta);
  else if (now === 'carnet') html = renderCarnet(current);
  else if (now === 'accusation') html = renderAccusation(current, meta);
  else if (now === 'victoire') html = current && current.won ? renderVictory() : renderAccusation(current);
  else if (now === 'qg') html = renderQG();
  else html = renderHome(current, meta);
  main.innerHTML = html;
  paintChrome(current);
  if (typeof pendingScroll === 'string' && pendingScroll.startsWith('puzzle:')) {
    document.getElementById(`dossier-${pendingScroll.slice(7)}`)?.scrollIntoView({ block: 'start' });
  } else if (pendingScroll === 'top' || changed) window.scrollTo(0, 0);
  else window.scrollTo(0, y);
  ui.lastRoute = now;
  pendingScroll = null;
  afterRender(now);
}

function paintChrome(current) {
  const meta = teamMeta();
  const pill = document.querySelector('.team-pill');
  if (pill) pill.textContent = meta ? `Brigade ${meta.n}` : 'Sans brigade';
  const sprockets = document.querySelector('.sprockets');
  if (sprockets && GAME) {
    sprockets.innerHTML = GAME.puzzles.map((puzzle) => `<i class="${current && current.solved[puzzle.id] ? 'on' : ''}"></i>`).join('');
  }
  document.querySelectorAll('.tabbar a').forEach((link) => {
    const active = link.getAttribute('data-tab') === route() || (link.getAttribute('data-tab') === 'accusation' && route() === 'victoire');
    link.classList.toggle('active', active);
  });
  const sound = document.querySelector('[data-action="sound-toggle"]');
  if (sound) sound.setAttribute('aria-pressed', db.sound ? 'true' : 'false');
}

function afterRender(now) {
  if ((now === 'victoire' || (now === 'accusation' && progress() && progress().won)) && document.getElementById('confetti')) burstConfetti();
  if (now === 'enigmes' && ui.justSolved) {
    const id = ui.justSolved;
    setTimeout(() => { if (ui.justSolved === id) ui.justSolved = null; }, 1600);
  }
  if (now === 'suspects' && ui.fresh.length) setTimeout(() => { ui.fresh = []; }, 1200);
  if (now !== 'enigmes' && playingClip) {
    document.getElementById('clip-envers')?.pause();
    document.getElementById('clip-endroit')?.pause();
    playingClip = null;
  }
  bindGeo();
}

function bindGeo() {
  if (watchId != null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  const nodes = [...document.querySelectorAll('[data-geo]')];
  if (!nodes.length || !navigator.geolocation) {
    nodes.forEach((node) => { node.querySelector('.dist').textContent = 'Localisation indisponible'; });
    return;
  }
  const paint = (coords) => {
    nodes.forEach((node) => {
      const meters = distanceMeters(coords.latitude, coords.longitude, Number(node.dataset.lat), Number(node.dataset.lon));
      const dist = node.querySelector('.dist');
      dist.textContent = formatDistance(meters);
      node.querySelector('.temp')?.remove();
      if (node.dataset.geo === 'radar') {
        const band = heat(meters);
        const chip = document.createElement('span');
        chip.className = `temp t${band.level}`;
        chip.textContent = band.label;
        dist.after(chip);
      }
    });
  };
  watchId = navigator.geolocation.watchPosition(
    (pos) => paint(pos.coords),
    () => nodes.forEach((node) => { node.querySelector('.dist').textContent = 'Localisation refusée'; }),
    { enableHighAccuracy: true, maximumAge: 2000 }
  );
}

function burstConfetti() {
  const layer = document.getElementById('confetti');
  if (!layer || reducedMotion()) return;
  const colors = ['#7A1F32', '#E7C97A', '#F6EBD4', '#1E6B45', '#E24B55', '#fff'];
  for (let i = 0; i < 64; i += 1) {
    const bit = document.createElement('i');
    bit.className = 'confetti';
    if (i % 5 === 0) bit.classList.add('dot');
    bit.style.left = `${Math.random() * 100}%`;
    bit.style.background = colors[i % colors.length];
    bit.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
    bit.style.animationDelay = `${Math.random() * 0.3}s`;
    layer.appendChild(bit);
  }
}

function submitCode(form) {
  const id = Number(form.getAttribute('data-code-form'));
  const value = form.elements.reponse.value;
  ui.drafts[id] = value;
  const current = progress();
  if (!current) { requireTeam(); return; }
  const puzzle = puzzleById(id);
  if (!isUnlocked(id, current, teamMeta())) {
    ui.codeError[id] = 'Validez d’abord l’épreuve précédente.';
    render();
    return;
  }
  if (!accepts(puzzle, value)) {
    ui.codeError[id] = id === 3 ? 'Ce n’est pas la carte désignée par votre grille.' : 'Ce n’est pas la bonne réponse pour cette épreuve.';
    render();
    return;
  }
  current.solved[id] = Date.now();
  delete ui.codeError[id];
  delete ui.drafts[id];
  ui.justSolved = id;
  ui.openPuzzle = id;
  ui.openTouched = true;
  const meta = teamMeta();
  const reward = meta && GAME.brigadeRewards[String(meta.n)].byPuzzle[String(id)];
  ui.fresh = reward ? [reward.id] : [];
  save();
  chime('ok');
  pendingScroll = `puzzle:${id}`;
  render();
}

function submitCorse(form) {
  const current = progress();
  if (!current) { requireTeam(); return; }
  const value = normalize(form.elements.reponse.value);
  const ok = (GAME.finalCode.accepted || []).includes(value);
  if (!ok) {
    ui.codeError[6] = 'Ce n’est pas la phrase des trois fragments.';
    render();
    return;
  }
  current.cle1 = true;
  delete ui.codeError[6];
  save();
  chime('ok');
  render();
}

function submitKeyword(form) {
  const value = form.elements.keyword.value;
  ui.drafts.keyword = value;
  const current = progress();
  if (!current) { requireTeam(); return; }
  if (normalize(value) !== normalize(puzzleById(4).audio.unlockKeyword)) {
    ui.keywordError = 'Ce mot-clé ne déverrouille pas l’annonce.';
    render();
    return;
  }
  current.audioUnlocked = true;
  ui.keywordError = '';
  delete ui.drafts.keyword;
  save();
  render();
}

function submitHoles(form) {
  const gap = puzzleById(3).gpsGapPattern && puzzleById(3).gpsGapPattern.unknownDigits;
  if (!gap) return;
  const current = progress();
  if (!current) { requireTeam(); return; }
  const ok = Object.entries(gap).every(([letter, info]) => normalize(form.elements[`hole-${letter}`].value) === String(info.value));
  if (!ok) {
    ui.holeError = 'Ces chiffres ne complètent pas les coordonnées.';
    render();
    return;
  }
  current.holesUnlocked = true;
  ui.holeError = '';
  save();
  render();
}

function playAudio(which) {
  const current = progress();
  if (which === 'endroit' && !(current && current.audioUnlocked)) return;
  const target = document.getElementById(which === 'envers' ? 'clip-envers' : 'clip-endroit');
  const other = document.getElementById(which === 'envers' ? 'clip-endroit' : 'clip-envers');
  if (!target) return;
  if (playingClip === which) {
    target.pause();
    playingClip = null;
    render();
    return;
  }
  other.pause();
  const meta = teamMeta();
  const files = puzzleById(4).audio.files;
  if (meta && files && files[String(meta.n)]) {
    const wanted = files[String(meta.n)][which];
    if (target.getAttribute('src') !== wanted) target.setAttribute('src', wanted);
  }
  playingClip = which;
  target.currentTime = 0;
  const promise = target.play();
  if (promise) promise.catch(() => { playingClip = null; });
  render();
}

function copyText(text, button) {
  const done = () => {
    const previous = button.textContent;
    button.textContent = 'Copié !';
    setTimeout(() => { button.textContent = previous; }, 1400);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(done);
  else done();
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
  if (action === 'select-team') { selectTeam(button.dataset.id); return; }
  if (action === 'toggle-puzzle') {
    const id = Number(button.dataset.id);
    if (!isUnlocked(id, progress(), teamMeta()) && !(progress() && progress().solved[id])) return;
    ui.openTouched = true;
    ui.openPuzzle = ui.openPuzzle === id ? null : id;
    render();
    return;
  }
  if (action === 'hint-ask') { ui.confirmHint = Number(button.dataset.id); render(); return; }
  if (action === 'hint-no') { ui.confirmHint = null; render(); return; }
  if (action === 'hint-yes') {
    const current = progress();
    if (!current) { requireTeam(); return; }
    current.hints[button.dataset.id] = true;
    ui.confirmHint = null;
    save();
    render();
    return;
  }
  if (action === 'play-audio') { playAudio(button.dataset.which); return; }
  if (action === 'hyp') {
    const current = progress();
    if (!current) { requireTeam(); return; }
    const id = button.dataset.id;
    current.hypotheses[id] = current.hypotheses[id] === button.dataset.mark ? '' : button.dataset.mark;
    if (!current.hypotheses[id]) delete current.hypotheses[id];
    save();
    render();
    return;
  }
  if (action === 'pick') {
    const current = progress();
    if (!current) { requireTeam(); return; }
    const type = button.dataset.type;
    current.pick[type] = current.pick[type] === button.dataset.id ? '' : button.dataset.id;
    ui.accuseError = '';
    save();
    render();
    return;
  }
  if (action === 'pool') {
    const current = progress();
    if (!current) { requireTeam(); return; }
    current.pooled = true;
    save();
    render();
    return;
  }
  if (action === 'cle1') {
    const current = progress();
    if (!current) { requireTeam(); return; }
    current.cle1 = true;
    save();
    render();
    return;
  }
  if (action === 'cle2') {
    const current = progress();
    if (!current) { requireTeam(); return; }
    current.cle2 = true;
    ui.fresh = ['colonel-rh'];
    save();
    render();
    return;
  }
  if (action === 'accuse') { accuse(); return; }
  if (action === 'goto-qg') { go('#qg'); return; }
  if (action === 'sound-toggle') { db.sound = !db.sound; save(); paintChrome(progress()); return; }
  if (action === 'copy') {
    const id = button.dataset.copy.replace('hint-', '');
    copyText(GAME.whatsapp.hints[id], button);
    return;
  }
  if (action === 'reset-ask') { ui.confirmReset = true; render(); return; }
  if (action === 'reset-no') { ui.confirmReset = false; render(); return; }
  if (action === 'reset-yes') {
    const sound = db.sound;
    db = { active: 0, sound, teams: {} };
    save();
    ui.confirmReset = false;
    ui.resetDone = true;
    ui.openTouched = false;
    render();
    return;
  }
  if (action === 'quick-reset') {
    if (!window.confirm('Réinitialiser toute la partie sur cet appareil et revenir au début ?')) return;
    db = { active: 0, sound: db.sound, teams: {} };
    save();
    ui.confirmReset = false;
    ui.resetDone = false;
    go('#accueil');
    render();
  }
}

const WRONG = [
  'Le commissaire repose son stylo. Ce trio ne tient pas. Retournez au carnet.',
  'Joli cran, mauvaise combinaison. Revérifiez ce qui est vraiment éliminé.',
  'Pas cette fois. Les cadeaux ne sont pas d’accord. Le carnet n’a pas dit son dernier mot.'
];

function accuse() {
  const current = progress();
  if (!current) { requireTeam(); return; }
  const pick = current.pick;
  if (!pick.suspect || !pick.moyen || !pick.cachette) {
    ui.accuseError = 'Il manque un choix : un coupable, un moyen et un lieu.';
    render();
    return;
  }
  const expected = GAME.accusation.expected;
  current.attempts += 1;
  const ok = pick.suspect === expected.suspect && pick.moyen === expected.moyen && pick.cachette === expected.cachette;
  if (ok) {
    current.won = true;
    current.solved[6] = Date.now();
    ui.accuseError = '';
    save();
    chime('win');
    if (route() !== 'victoire') go('#victoire');
    else render();
    return;
  }
  save();
  ui.accuseError = WRONG[(current.attempts - 1) % WRONG.length];
  render();
}

function onSubmit(event) {
  const form = event.target;
  if (form.matches('[data-corse-form]')) { event.preventDefault(); submitCorse(form); }
  else if (form.matches('[data-code-form]')) { event.preventDefault(); submitCode(form); }
  else if (form.matches('[data-keyword-form]')) { event.preventDefault(); submitKeyword(form); }
  else if (form.matches('[data-holes-form]')) { event.preventDefault(); submitHoles(form); }
  else if (form.matches('[data-qg-form]')) {
    event.preventDefault();
    const accepted = GAME.game.qgAccessCodes.some((code) => normalize(code) === normalize(form.elements.pass.value));
    if (accepted) {
      ui.qgUnlocked = true;
      ui.qgError = '';
      sessionStorage.setItem('cadeaux-qg', '1');
      render();
    } else {
      ui.qgError = 'Ce code n’ouvre pas le QG.';
      render();
    }
  }
}

document.addEventListener('click', onClick);
document.addEventListener('submit', onSubmit);
document.addEventListener('input', (event) => {
  if (event.target.matches('[data-notes]')) {
    const current = progress();
    if (!current) return;
    current.notes = event.target.value;
    save();
  }
});
window.addEventListener('hashchange', () => { pendingScroll = 'top'; render(); });

async function boot() {
  if (new URLSearchParams(window.location.search).get('reset') === '1') {
    localStorage.removeItem(STORAGE_KEY);
    LEGACY_KEYS.forEach((key) => localStorage.removeItem(key));
    history.replaceState(null, '', window.location.pathname + '#accueil');
  }
  load();
  ui.qgUnlocked = sessionStorage.getItem('cadeaux-qg') === '1';
  try {
    const response = await fetch('./enigmes.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('dossier introuvable');
    GAME = await response.json();
  } catch (error) {
    document.getElementById('app').innerHTML = '<section class="paper"><h2>Le dossier ne s’ouvre pas</h2><p>Rechargez la page une fois en Wi-Fi.</p></section>';
    return;
  }
  if (!location.hash) location.replace('#accueil');
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}

boot();
