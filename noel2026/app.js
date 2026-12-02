/* L’Affaire des Cadeaux Disparus — enquête statique, données dans enigmes.json. */
'use strict';

const STORAGE_KEY = 'cadeaux-disparus-2026';
const LEGACY_KEYS = ['bobine-noel-2026'];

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
  if (!current) return map;
  GAME.puzzles.forEach((puzzle) => {
    if (!current.solved[puzzle.id]) return;
    ['suspects', 'moyens', 'cachettes'].forEach((key) => {
      (puzzle.eliminates[key] || []).forEach((id) => { map[id] = puzzle.id; });
    });
  });
  return map;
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
  for (const puzzle of GAME.puzzles) {
    const proof = (puzzle.proofs || []).find((item) => item.targetId === id);
    if (proof) return { puzzle, proof };
  }
  return null;
}

function accepts(puzzle, input) {
  const needle = normalize(input);
  if (!needle) return false;
  const variants = puzzle.codeAccepted && puzzle.codeAccepted.length ? puzzle.codeAccepted : [puzzle.code];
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
  const left = tally(eliminatedMap(current));
  if (current.won) {
    return '<div class="banner ready"><p>Affaire classée. <a href="#victoire">Revoir la révélation</a></p></div>';
  }
  if (allSolved(current) && left.suspect === 1 && left.moyen === 1 && left.cachette === 1) {
    return '<div class="banner ready"><p>Les six dossiers sont ouverts. Il ne reste qu’un suspect, qu’une ruse et qu’une cachette.</p></div>';
  }
  return '';
}

function renderHome(current, meta) {
  const game = GAME.game;
  const buttons = GAME.teams.map((item) => {
    const pressed = meta && meta.n === item.n;
    return `<button type="button" class="team-btn" data-action="select-team" data-id="${item.n}" aria-pressed="${pressed ? 'true' : 'false'}">Équipe ${item.n} — ${esc(item.envelopeName)}</button>`;
  }).join('');
  const guide = meta ? `<div class="paper" style="margin-top:1rem">
      <h2>Votre QG</h2>
      <p><strong>${esc(meta.qg)}</strong></p>
      <p class="fine">Balad’Azergues dans cet ordre : ${meta.outdoorOrder.join(' → ')}. Puis le jardin : ${meta.then.join(' → ')}.</p>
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
        <p>Pendant que toute la famille regardait un vieux film Super 8 dans le garage, tous les cadeaux sous le sapin du salon ont disparu. À la place, une enveloppe scellée lance l’enquête.</p>
        <p><strong>Qui</strong> les a embarqués, <strong>par quelle ruse</strong>, et <strong>dans quelle cachette</strong> ils attendent.</p>
        <p class="fine">QG : ${esc(game.hq.address)}. <a class="map-link" href="${esc(game.hq.mapsUrl)}" target="_blank" rel="noopener">Voir la carte</a></p>
      </div>
    </div>
    <div class="paper team-block" style="margin-top:1rem">
      <h2>Quelle brigade êtes-vous ?</h2>
      <div class="team-row">${buttons}</div>
      ${current ? `<p class="fine">${solvedCount(current)} dossier${solvedCount(current) > 1 ? 's' : ''} ouvert${solvedCount(current) > 1 ? 's' : ''} sur 6. Progression gardée sur cet appareil.</p>` : ''}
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
        <p class="nick">Dossier ${esc(element.dossier)}</p>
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
    return `<div class="radar-wrap">${geoBlock('radar', spot.lat, spot.lon)}
      <p class="fine">${esc(spot.label)}. ${esc(spot.tag)}</p></div>`;
  }
  if (puzzle.accessMode === 'gps-holes') {
    const gap = puzzle.gpsGapPattern;
    const spot = GAME.gpsModes.puzzle3;
    if (current && current.holesUnlocked) {
      return `<div class="holes">
        <p><strong>${esc(gap.resolved)}</strong></p>
        <iframe class="map-frame" title="Carte du poste" src="${esc(osmEmbed(spot.lat, spot.lon))}"></iframe>
        <a class="btn btn-ghost" href="${esc(mapsUrl(spot.lat, spot.lon))}" target="_blank" rel="noopener">Ouvrir sur Maps</a>
      </div>`;
    }
    const fields = Object.entries(gap.unknownDigits).map(([letter, info]) => `<label>${esc(letter)} — ${esc(info.riddle)}
        <input name="hole-${letter}" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="Chiffre ${esc(letter)}" value="${esc(ui.drafts['hole-' + letter] || '')}"></label>`).join('');
    return `<form class="holes" data-holes-form>
      <p>Coordonnées à trous : <strong>${esc(gap.display)}</strong></p>
      ${fields}
      ${ui.holeError ? `<p class="msg-error">${esc(ui.holeError)}</p>` : ''}
      <button class="btn btn-gold" type="submit">Afficher le point</button>
      <p class="fine">${esc(gap.tag)}</p>
    </form>`;
  }
  if (puzzle.accessMode === 'photo-mystery') {
    const spot = GAME.gpsModes.puzzle4;
    return `<div class="photo-box">
      <img src="./poste4-photo-mystere.jpg" alt="Photo mystère très zoomée du poste" width="1200" height="900">
      <p class="fine">${esc(spot.tag)}</p>
      ${geoBlock('distance', spot.lat, spot.lon)}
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
  const open = ui.openPuzzle === puzzle.id;
  const ids = routeIds(meta);
  const step = ids.indexOf(puzzle.id) + 1;
  let body = '';
  if (open) {
    if (solved) {
      const proofs = (puzzle.proofs || []).map((proof) => `<p class="clue"><b>${esc(proof.title)}</b>${esc(proof.text)}</p>`).join('');
      const pass = puzzle.unlocks && puzzle.unlocks.witnessPassword
        ? `<aside class="password-card"><p>Mot de passe du témoin</p><p class="password-phrase">« ${esc(puzzle.unlocks.witnessPassword)} »</p><p>À murmurer sur les berges.</p></aside>`
        : '';
      const next = meta && puzzle.id === 1
        ? `<p class="fine">Prochaine étape sur la Balad’Azergues : le poste ${meta.outdoorOrder[0]}.</p>`
        : '';
      body = `<div class="puzzle-body"><p class="seal${ui.justSolved === puzzle.id && !reducedMotion() ? ' slam' : ''}">Dossier ouvert</p>${pass}${next}${proofs}</div>`;
    } else {
      const draft = ui.drafts[puzzle.id] || '';
      const numeric = /^[0-9]+$/.test(String(puzzle.code));
      body = `<div class="puzzle-body${ui.codeError[puzzle.id] ? ' shake' : ''}">
        <p class="where"><strong>Lieu.</strong> ${esc(puzzle.location)} · ${esc(puzzle.durationMinutes)} min</p>
        <pre class="consigne">${esc(puzzle.prompt)}</pre>
        ${accessBlock(puzzle, current, meta)}
        <form data-code-form="${puzzle.id}">
          <label class="sr-only" for="code-${puzzle.id}">Code du dossier ${puzzle.id}</label>
          <div class="code-row">
            <input id="code-${puzzle.id}" name="reponse" data-code-input="${puzzle.id}" value="${esc(draft)}" placeholder="Le code du dossier" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" inputmode="${numeric ? 'numeric' : 'text'}" enterkeyhint="go">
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
      <span class="badges">${solved ? '<span class="badge ok">Résolu</span>' : '<span class="badge lock">Verrouillé</span>'}</span>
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
    ? `<aside class="password-card"><p>Mot de passe du témoin</p><p class="password-phrase">« ${esc(puzzleById(1).unlocks.witnessPassword)} »</p></aside>`
    : '';
  const intro = meta
    ? `<p class="lede">Votre QG : ${esc(meta.qg)}. Sur la Balad’Azergues : ${meta.outdoorOrder.join(' → ')}. Puis le jardin.</p>${routeStrip(meta, current)}`
    : '<p class="lede">Choisissez une brigade sur l’accueil pour voir votre ordre.</p>';
  return `<section class="view">
    <header class="view-head">
      <p class="kicker">Carnet de terrain</p>
      <h2>Les six dossiers</h2>
      ${intro}
    </header>
    ${readyBanner(current)}
    ${pass}
    ${ids.map((id) => renderPuzzle(puzzleById(id), current, meta)).join('')}
  </section>`;
}

function renderCarnet(current) {
  const map = eliminatedMap(current);
  const won = !!(current && current.won);
  const left = tally(map);
  const ready = allSolved(current) && left.suspect === 1 && left.moyen === 1 && left.cachette === 1;
  const heads = [['suspect', 'Les suspects'], ['moyen', 'Les ruses'], ['cachette', 'Les cachettes']];
  const sections = heads.map(([type, title]) => {
    const rows = GAME.elements.filter((element) => element.type === type).map((element) => {
      const status = statusOf(element, map, won);
      const found = proofFor(element.id);
      let meta = 'Encore en jeu';
      if (status === 'eliminated') meta = `Innocenté · dossier n°${map[element.id]}`;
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
        <p class="ename">${esc(element.name)}</p>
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
      <div class="counter"><b>${left.moyen}</b><span>${word(left.moyen, 'ruse', 'ruses')}</span></div>
      <div class="counter"><b>${left.cachette}</b><span>${word(left.cachette, 'cachette', 'cachettes')}</span></div>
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
    ${portrait}<span><b>${esc(element.name)}</b></span>
  </button>`;
}

function renderAccusation(current) {
  if (current && current.won) return renderVictory();
  const pick = current ? current.pick : { suspect: '', moyen: '', cachette: '' };
  const groups = [
    ['suspect', '1 · Le suspect', 'people'],
    ['moyen', '2 · La ruse', 'wide'],
    ['cachette', '3 · La cachette', 'wide']
  ].map(([type, legend, klass]) => {
    const buttons = GAME.elements.filter((element) => element.type === type)
      .map((element) => choiceButton(element, type, pick[type])).join('');
    return `<fieldset class="paper"><legend>${legend}</legend><div class="choices ${klass}">${buttons}</div></fieldset>`;
  }).join('');
  return `<section class="view" data-screen="accusation">
    <header class="view-head">
      <p class="kicker">Le réquisitoire</p>
      <h2>Porter l’accusation</h2>
      <p class="lede">Un suspect, une ruse, une cachette.</p>
    </header>
    ${readyBanner(current)}
    <div class="accuse-grid">${groups}</div>
    ${ui.accuseError ? `<div class="fail" data-accuse-msg><p>${esc(ui.accuseError)}</p></div>` : ''}
    <div class="btn-row">
      <button type="button" class="btn btn-green" data-action="accuse">Valider ce trio</button>
      <a class="btn btn-ghost" href="#carnet">Revenir au carnet</a>
    </div>
  </section>`;
}

function renderVictory() {
  return `<section class="view victory" data-screen="victoire">
    <div class="confetti-layer" id="confetti"></div>
    <div class="victory-card paper">
      <p class="kicker" style="color:var(--laiton-deep)">Affaire classée</p>
      <h2>Le coffre de La Baronne</h2>
      <ol class="trio">
        <li><span>Suspect</span>${esc(GAME.solution.suspectName)}</li>
        <li><span>Ruse</span>${esc(GAME.solution.moyenName)}</li>
        <li><span>Cachette</span>${esc(GAME.solution.cachetteName)}</li>
      </ol>
      <div class="story"><p>${esc(GAME.accusation.revealText)}</p><p>${esc(GAME.accusation.then)}</p></div>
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
  const codes = GAME.puzzles.map((puzzle) => {
    const names = ['suspects', 'moyens', 'cachettes']
      .flatMap((key) => puzzle.eliminates[key] || [])
      .map((id) => elementById(id).name)
      .join(' · ');
    return `<tr><td>${puzzle.id}. ${esc(puzzle.title)}</td><td><strong>${esc(puzzle.code)}</strong></td><td>${esc(names)}</td></tr>
      <tr><td colspan="3" class="fine">${esc(puzzle.fieldNotes || '')}</td></tr>`;
  }).join('');
  const matrix = GAME.elements.filter((element) => !element.guilty).map((element) => `<tr>
      <td>${esc(element.type)}</td><td>${esc(element.name)}</td><td class="tag-out">Innocenté</td><td>${element.eliminatedByPuzzle}</td>
    </tr>`).join('');
  const witness = puzzleById(3);
  const hints = Object.entries(GAME.whatsapp.hints).map(([id, text]) => `<div class="hint-line">
      <p><strong>${id}.</strong> ${esc(text)}</p>
      <button type="button" class="btn btn-ghost" data-action="copy" data-copy="hint-${id}">Copier pour WhatsApp</button>
    </div>`).join('');
  const gps = ['puzzle2', 'puzzle3', 'puzzle4'].map((key) => {
    const spot = GAME.gpsModes[key];
    return `<p><strong>Poste ${key.slice(-1)}.</strong> ${esc(spot.label)} — ${spot.lat}, ${spot.lon}<br><span class="fine">${esc(spot.tag)}</span></p>`;
  }).join('');
  const routes = GAME.teams.map((item) => `<p>Équipe ${item.n} — ${esc(item.envelopeName)} · ${esc(item.qg)} · ${item.outdoorOrder.join(' → ')} puis ${item.then.join(' → ')}</p>`).join('');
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
      <p class="audit-ok">Contrôle : ${GAME.eliminationMatrix.formula}. Mot-clé audio : ${esc(GAME.mj.audioKeyword)}.</p>
      <table class="qg-table"><thead><tr><th>Dossier</th><th>Code</th><th>Innocente</th></tr></thead><tbody>${codes}</tbody></table>
    </div>
    <div class="paper"><h2>Les 13 éliminations</h2>
      <table class="qg-table"><thead><tr><th>Type</th><th>Élément</th><th>Sort</th><th>Poste</th></tr></thead><tbody>${matrix}</tbody></table>
    </div>
    <div class="paper"><h2>Parcours</h2>${routes}</div>
    <div class="paper"><h2>Coordonnées GPS provisoires</h2>${gps}</div>
    <div class="paper">
      <h2>Témoin</h2>
      <p><strong>Mot de passe :</strong> « ${esc(witness.mechanic.password)} »</p>
      <pre class="script">${esc(witness.mechanic.witnessScriptBeforePassword)}</pre>
      ${(witness.proofs || []).map((proof) => `<p class="clue"><b>${esc(proof.title)}</b>${esc(proof.text)}</p>`).join('')}
    </div>
    <div class="paper"><h2>Indices WhatsApp</h2>${hints}</div>
    <div class="paper"><h2>Script du contrôleur</h2><pre class="script">${esc(puzzleById(4).audio.forwardScript)}</pre></div>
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
  else if (now === 'accusation') html = renderAccusation(current);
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
  if (pill) pill.textContent = meta ? `Équipe ${meta.n}` : 'Sans brigade';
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
  if (!accepts(puzzle, value)) {
    ui.codeError[id] = 'Ce code ne correspond pas à ce dossier.';
    render();
    return;
  }
  current.solved[id] = Date.now();
  delete ui.codeError[id];
  delete ui.drafts[id];
  ui.justSolved = id;
  ui.openPuzzle = id;
  ui.openTouched = true;
  ui.fresh = ['suspects', 'moyens', 'cachettes'].flatMap((key) => puzzle.eliminates[key] || []);
  save();
  chime('ok');
  pendingScroll = `puzzle:${id}`;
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
  const gap = puzzleById(3).gpsGapPattern.unknownDigits;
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
    ui.accuseError = 'Il manque un choix : un suspect, une ruse et une cachette.';
    render();
    return;
  }
  const expected = GAME.accusation.expected;
  current.attempts += 1;
  const ok = pick.suspect === expected.suspect && pick.moyen === expected.moyen && pick.cachette === expected.cachette;
  if (ok) {
    current.won = true;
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
  if (form.matches('[data-code-form]')) { event.preventDefault(); submitCode(form); }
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
