// Retours de mix : la boucle entre l'artiste (le client) et l'ingé son.
//
//   l'artiste écrit un retour, accroché à la seconde près
//   -> l'ingé le corrige dans la vN (avec une note : "voix remontée de 2 dB")
//   -> l'artiste confirme "c'est bon", ou rouvre en disant ce qui cloche
//   -> l'artiste valide le mix
//
// Une seule liste pour tout le morceau (toutes les versions jusqu'à celle
// affichée) : un tap sur un horodatage rejoue LA version affichée à cet
// endroit, pour vérifier la correction.
//
// Rôles (vérifiés aussi par le serveur) : ingé = host de l'espace, ou
// quiconque a déposé une version du morceau ; artiste = les autres.

import {
  listCommentsOf, addComment, deleteComment, setCommentResolved, setCommentVerified,
  setFileApproved, getFileApproval, updateFile, reviewFlush
} from "../api.js?v=143";
import { formatTime } from "../waveform.js?v=143";
import { icon } from "../icons.js?v=143";
import { esc, h, timeAgo, toast, errorText, plural, confirmSheet, openSheet, copyText, triggerDownload, formatBytes } from "../ui.js?v=143";
import { enqueue, onUploads, checkFile } from "../upload.js?v=143";

export const TAGS = [
  ["voix", "Voix"], ["instru", "Instru"], ["basse", "Basse"], ["batterie", "Batterie"],
  ["effets", "Effets"], ["niveau", "Volume"], ["structure", "Structure"], ["autre", "Autre"]
];
const TAG_LABEL = Object.fromEntries(TAGS);

const STATES = {
  open: { label: "À corriger", short: "À corriger", cls: "is-open", color: "#E2B55A" },
  verify: { label: "À vérifier", short: "À vérifier", cls: "is-verify", color: "#A48BFF" },
  done: { label: "Réglé", short: "Réglés", cls: "is-done", color: "#6FCF8E" }
};

export const stateOf = (c) => (!c.resolved_at ? "open" : !c.verified_at ? "verify" : "done");

export function isEngineerOf(space, versions) {
  return !!space.isHost || versions.some((v) => v.uploaded_by === space.participantId);
}

const byTime = (a, b) => {
  if (a.at_ms == null && b.at_ms == null) return a.created_at < b.created_at ? -1 : 1;
  if (a.at_ms == null) return 1;
  if (b.at_ms == null) return -1;
  return a.at_ms - b.at_ms;
};

// Feuille avec une zone de texte. null = annulé, "" = validé sans texte.
function textSheet(title, o) {
  return new Promise((resolve) => {
    let answered = false;
    const body = h(
      "<form>" +
        (o.intro ? '<p class="muted sheet-intro">' + o.intro + "</p>" : "") +
        '<textarea class="input" rows="3" maxlength="' + (o.max || 500) + '" placeholder="' + esc(o.placeholder || "") + '"></textarea>' +
        '<div class="sheet-actions"><button class="btn btn-primary btn-block" type="submit">' + esc(o.ok || "Valider") + "</button></div>" +
      "</form>"
    );
    const sheet = openSheet({ title, body, onClose: () => { if (!answered) resolve(null); } });
    const ta = body.querySelector("textarea");
    setTimeout(() => ta.focus(), 80);
    body.addEventListener("submit", (e) => {
      e.preventDefault();
      answered = true;
      resolve(ta.value.trim());
      sheet.close();
    });
  });
}

// ------------------------------------------------------------ rendu

// Deux colonnes sur grand écran : les retours à gauche, à droite l'état de
// la version et la saisie. Au téléphone, l'état et la saisie passent d'abord.
export function renderReviewShell(engineer) {
  return (
    '<section class="rv rv-page" data-review>' +
      '<div class="rv-side"><div class="rv-side-in">' +
        // où en est cette version : note, validation, prochaine action
        '<div class="rv-status"><div data-rv-news></div><div data-rv-approve></div></div>' +

        '<form class="comment-form rv-compose" data-rv-form>' +
          '<div class="rv-compose-head">' +
            "<strong>" + (engineer ? "Ajouter une note" : "Ton retour") + "</strong>" +
            '<span class="rv-when">' +
              '<button type="button" class="rv-nudge" data-nudge="-1000" aria-label="Une seconde plus tôt" hidden>−</button>' +
              '<button type="button" class="chip chip-time" data-rv-time title="Accrocher à un instant, ou à tout le morceau">' + icon("clock", 14) + " <span>Tout le morceau</span></button>" +
              '<button type="button" class="rv-nudge" data-nudge="1000" aria-label="Une seconde plus tard" hidden>+</button>' +
            "</span>" +
          "</div>" +
          '<textarea class="input" name="body" rows="2" maxlength="1000" aria-label="' + (engineer ? "Ta note" : "Ton retour") + '" placeholder="' +
            (engineer
              ? "Ex : penser à refaire la reverb du refrain"
              : "Dis ce que tu entends, avec tes mots : la voix est trop loin, plus de basse ici...") + '"></textarea>' +
          '<div class="rv-compose-bar">' +
            '<div class="chips rv-tags" data-rv-tags>' +
              TAGS.map(([k, label]) => '<button type="button" class="chip" data-tag="' + k + '">' + label + "</button>").join("") +
            "</div>" +
            '<button class="btn btn-primary btn-sm" type="submit">Publier</button>' +
          "</div>" +
        "</form>" +
        (engineer ? "" : '<button type="button" class="btn btn-block rv-flush" data-rv-flush hidden>' + icon("send", 18) + "<span>J'ai fini mes retours : prévenir l'ingé</span></button>") +
      "</div></div>" +

      '<div class="rv-main">' +
        '<div class="section-head rv-head"><h2>Retours</h2><span class="rv-score" data-rv-score></span>' +
          (engineer
            ? '<div class="rv-tools">' +
                '<button type="button" class="btn btn-ghost btn-sm" data-rv-copy>' + icon("copy", 15) + " Copier la liste</button>" +
                '<button type="button" class="btn btn-ghost btn-sm btn-icon" data-rv-txt aria-label="Télécharger la liste">' + icon("download", 15) + "</button>" +
              "</div>"
            : "") +
        "</div>" +
        '<div class="rv-progress" data-rv-progress></div>' +
        '<div class="chips rv-filters" data-rv-filters>' +
          ["all", "open", "verify", "done"].map((k) =>
            '<button type="button" class="chip" data-filter="' + k + '">' +
              (k === "all" ? "Tous" : '<i style="background:' + STATES[k].color + '"></i>' + STATES[k].short) +
              ' <span class="count" data-n="' + k + '">0</span></button>').join("") +
        "</div>" +
        '<ul class="comment-list rv-list" data-rv-list></ul>' +
      "</div>" +
    "</section>"
  );
}

// Extrait de la forme d'onde autour d'un retour : on voit de quel passage
// il s'agit, un appui le joue. CLIP_BEFORE avant l'instant, le reste après.
const CLIP_BEFORE = 3000;
const CLIP_MS = 12000;
function clip(file, atMs, durMs, color) {
  const peaks = file.peaks;
  if (!peaks || !peaks.length || !durMs) return "";
  const per = durMs / peaks.length;
  const n = Math.min(peaks.length, Math.max(28, Math.round(CLIP_MS / per)));
  const start = Math.max(0, Math.min(peaks.length - n, Math.round((atMs - (CLIP_BEFORE / CLIP_MS) * n * per) / per)));
  const part = peaks.slice(start, start + n);
  const max = Math.max(60, ...part);
  let d = "";
  part.forEach((v, i) => {
    const half = Math.max(1, (v / max) * 17);
    d += "M" + (i * 4 + 2) + " " + (20 - half).toFixed(1) + "V" + (20 + half).toFixed(1);
  });
  const from = start * per;
  const len = n * per;
  return '<button type="button" class="rv-clip" data-at="' + atMs + '" data-from="' + Math.round(from) + '" data-len="' + Math.round(len) + '"' +
    ' style="--c:' + color + ";--at:" + (Math.max(0, Math.min(1, (atMs - from) / len)) * 100).toFixed(1) + '%" tabindex="-1" aria-hidden="true">' +
    '<svg viewBox="0 0 ' + n * 4 + ' 40" preserveAspectRatio="none"><path d="' + d + '"/></svg><i class="rv-clip-at"></i><i class="rv-clip-head"></i></button>';
}

function renderItem(c, replies, ctx, file, versionOf, engineer, num, active, durMs) {
  const me = ctx.space.participantId;
  const st = stateOf(c);
  const mine = c.author_id === me;
  const vcur = "v" + file.version_no;
  const fixedIn = c.resolved_in ? versionOf.get(c.resolved_in) : null;
  const old = c.file_id !== file.id ? versionOf.get(c.file_id) : null;   // demandé sur une version d'avant

  let actions = "";
  if (engineer && st === "open") {
    // demandé sur cette version : la correction viendra dans la suivante, le
    // bouton reste discret
    actions += '<button class="btn btn-sm ' + (old ? "btn-primary" : "btn-ghost") + '" data-resolve>' + icon("check", 15) + " Corrigé dans la " + vcur + "</button>";
  }
  if (engineer && !mine && st === "verify") actions += '<button class="btn btn-sm btn-ghost" data-unresolve>Annuler la correction</button>';
  if ((!engineer || mine) && st === "verify") {
    actions += '<button class="btn btn-sm btn-primary" data-ok>' + icon("check", 15) + " C'est bon</button>" +
      '<button class="btn btn-sm" data-reopen>Pas encore</button>';
  }
  if (!engineer && st === "done") actions += '<button class="btn btn-sm btn-ghost" data-reopen>Rouvrir</button>';
  actions += '<button class="btn btn-sm btn-ghost" data-reply>' + icon("comment", 14) + " Répondre</button>";

  // avant / après : le même passage dans la version critiquée et dans celle-ci
  const ab = old && c.at_ms != null && st !== "open"
    ? '<div class="rv-ab" role="group" aria-label="Comparer le passage">' +
        '<button type="button" data-ab="' + c.file_id + '" data-ab-at="' + c.at_ms + '">' + icon("play", 13) + " Avant · " + esc(old) + "</button>" +
        '<button type="button" data-ab="' + file.id + '" data-ab-at="' + c.at_ms + '">' + icon("play", 13) + " Après · " + vcur + "</button></div>"
    : "";

  return '<li class="comment rv-item ' + STATES[st].cls + (active ? " is-now" : "") + '" data-id="' + c.id + '" style="--c:' + STATES[st].color + '">' +
    '<div class="rv-item-top">' +
      (num ? '<span class="rv-num" aria-hidden="true">' + num + "</span>" : '<span class="rv-num is-none">' + icon("music", 14) + "</span>") +
      (c.at_ms != null
        ? '<button type="button" class="ts rv-play" data-at="' + c.at_ms + '" title="Écouter la ' + vcur + ' à cet endroit" aria-label="Écouter à ' + formatTime(c.at_ms / 1000) + '">' + icon("play", 13) + formatTime(c.at_ms / 1000) + "</button>" +
          clip(file, c.at_ms, durMs, STATES[st].color)
        : '<span class="rv-whole">Tout le morceau</span>') +
      '<span class="rv-item-tags">' +
        '<span class="rv-state">' + STATES[st].label + "</span>" +
        (old ? '<span class="vtag">' + esc(old) + "</span>" : "") +
        (c.tag ? '<span class="rv-tag">' + esc(TAG_LABEL[c.tag] || c.tag) + "</span>" : "") +
      "</span>" +
      (mine || ctx.space.isHost ? '<button class="btn btn-ghost btn-icon btn-sm rv-del" data-del aria-label="Supprimer">' + icon("trash", 16) + "</button>" : "") +
    "</div>" +
    '<div class="c-body">' +
      '<p class="c-text">' + esc(c.body) + "</p>" +
      '<p class="c-by muted">' + esc(c.author ? c.author.pseudo : "?") + " · " + timeAgo(c.created_at) + "</p>" +
      (c.resolved_at
        ? '<div class="rv-fix">' + icon("check", 13) + "<div><strong>Corrigé" + (fixedIn ? " dans la " + esc(fixedIn) : "") + "</strong>" +
            (c.resolved_by ? " par " + esc(c.resolved_by) : "") + " · " + timeAgo(c.resolved_at) +
            (c.resolution_note ? '<p class="rv-note">' + esc(c.resolution_note) + "</p>" : "") +
            (c.verified_at ? '<p class="rv-ok">' + icon("check", 12) + " Validé par " + esc(c.verified_by || "l'artiste") + " · " + timeAgo(c.verified_at) + "</p>" : "") +
          "</div></div>"
        : "") +
      ab +
      (replies.length
        ? '<ul class="rv-replies">' + replies.map((r) =>
            '<li data-id="' + r.id + '"><strong>' + esc(r.author ? r.author.pseudo : "?") + "</strong> " + esc(r.body) +
            ' <span class="muted">' + timeAgo(r.created_at) + "</span>" +
            (r.author_id === me || ctx.space.isHost ? ' <button class="rv-del-reply" data-del aria-label="Supprimer">' + icon("x", 12) + "</button>" : "") +
            "</li>").join("") + "</ul>"
        : "") +
      '<div class="rv-actions">' + actions + "</div>" +
      '<form class="rv-reply" data-reply-form hidden><input class="input" maxlength="1000" placeholder="Ta réponse" aria-label="Ta réponse"><button class="btn btn-sm btn-primary" type="submit">Envoyer</button></form>' +
    "</div>" +
  "</li>";
}

// Le retour en cours de frappe survit à un changement de version, à une
// reconnexion (téléphone sorti de veille) et à un rechargement de l'onglet.
const draftKey = (f) => "seminaire.note." + (f.project_id || f.id);
function readDraft(f) {
  try { return JSON.parse(sessionStorage.getItem(draftKey(f)) || "null"); } catch (err) { return null; }
}
function writeDraft(f, d) {
  try {
    if (d) sessionStorage.setItem(draftKey(f), JSON.stringify(d));
    else sessionStorage.removeItem(draftKey(f));
  } catch (err) { /* navigation privée */ }
}

// N'écrit que si le contenu change : pas de clignotement, pas de menu ou de
// champ recréé sous les doigts. Renvoie vrai si la zone a été refaite.
const htmlOf = new WeakMap();
function setHtml(box, html) {
  if (htmlOf.get(box) === html) return false;
  htmlOf.set(box, html);
  box.innerHTML = html;
  return true;
}

// ------------------------------------------------------------ logique
// o : { el, ctx, currentMs(), onAir(), heard(), playAt(sec, version), setMarkers(list), durationMs() }

export function createReview(o) {
  const { el, ctx } = o;
  let file = null;
  let versions = [];
  let engineer = false;
  let all = [];          // retours et réponses, toutes versions jusqu'à celle affichée
  let filter = null;     // choisi au premier chargement selon le rôle
  let activeId = null;   // retour mis en avant (lecture en cours, pastille touchée)
  let heldId = null;     // choisi à la main : reste allumé tant qu'on est dans son passage
  let counts = { all: 0, open: 0, verify: 0, done: 0 };
  let numbers = new Map();
  let tag = null;
  let useTime = null;    // null = automatique : accroché à l'instant si le morceau tourne
  let seq = 0;           // seule la dernière relecture demandée s'affiche
  let headEl = null;     // extrait en cours de lecture dans la liste
  let railWidth = 0;
  const watch = o.rail && "ResizeObserver" in window
    ? new ResizeObserver(() => { if (o.rail.clientWidth !== railWidth) drawRail(); }) : null;
  if (watch) watch.observe(o.rail);

  const q = (sel) => el.querySelector(sel);

  function setFile(f) {
    file = f;
    readVersions();
    engineer = isEngineerOf(ctx.space, versions.length ? versions : [f]);
    el.innerHTML = renderReviewShell(engineer);
    bind();
    if (engineer && ctx.setDrop) ctx.setDrop((files) => openUpdate(files));
  }

  function readVersions() {
    versions = ((file.project && file.project.files) || [])
      .filter((v) => v.status === "ready")
      .sort((a, b) => a.version_no - b.version_no);
  }

  // Le morceau a changé ailleurs (validation, nouvelle version, note)
  function update(f) {
    file = f;
    readVersions();
    draw();
  }

  async function reload() {
    const mine = ++seq;
    const ids = versions.filter((v) => v.version_no <= file.version_no).map((v) => v.id);
    if (!ids.includes(file.id)) ids.push(file.id);
    // un nouveau retour lève la validation côté base : on relit l'état (en
    // cas d'échec, on garde l'affichage actuel)
    const [list, a] = await Promise.all([listCommentsOf(ids), getFileApproval(file.id).catch(() => null)]);
    if (mine !== seq) return;
    all = list;
    if (a) { file.approved_at = a.approved_at; file.approved_by = a.approved_by; file.approved_on_behalf = a.approved_on_behalf; }
    draw();
  }

  const top = () => all.filter((c) => !c.parent_id);

  function draw() {
    const versionOf = new Map(versions.map((v) => [v.id, "v" + v.version_no]));
    const items = top();
    counts = { all: items.length, open: 0, verify: 0, done: 0 };
    for (const c of items) counts[stateOf(c)]++;
    const fixedHere = items.filter((c) => c.resolved_in === file.id && stateOf(c) === "verify");

    if (!filter) filter = !engineer && counts.verify ? "verify" : engineer && counts.open ? "open" : "all";
    // la rubrique vient de se vider (dernier retour traité) : on montre tout
    if (filter !== "all" && !counts[filter] && counts.all) filter = "all";

    drawNews(fixedHere);
    drawApprove();

    for (const k of Object.keys(counts)) q('[data-n="' + k + '"]').textContent = counts[k];
    for (const b of el.querySelectorAll("[data-filter]")) b.classList.toggle("is-on", b.dataset.filter === filter);

    const replies = new Map();
    for (const r of all.filter((c) => c.parent_id)) {
      if (!replies.has(r.parent_id)) replies.set(r.parent_id, []);
      replies.get(r.parent_id).push(r);
    }
    // numéros dans l'ordre du morceau, les mêmes sur la forme d'onde et
    // dans la liste, quel que soit le filtre
    numbers = new Map(items.filter((c) => c.at_ms != null).sort(byTime).map((c, i) => [c.id, i + 1]));

    const shown = items.filter((c) => filter === "all" || stateOf(c) === filter).sort(byTime);
    const dur = o.durationMs ? o.durationMs() : 0;
    drawList(shown.length
      ? shown.map((c) => renderItem(c, (replies.get(c.id) || []).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)),
          ctx, file, versionOf, engineer, numbers.get(c.id), false, dur)).join("")
      : '<li class="comment-empty">' + emptyText() + "</li>");

    drawProgress();
    const flush = q("[data-rv-flush]");
    if (flush) flush.hidden = !items.some((c) => c.author_id === ctx.space.participantId);
    drawMarkers();
    drawRail();
  }

  // La liste, en gardant les réponses en cours de frappe quand elle change
  // (un retour qui arrive ne doit rien effacer).
  function drawList(html) {
    const list = q("[data-rv-list]");
    list.dataset.f = filter;
    const typing = [...list.querySelectorAll("[data-reply-form]:not([hidden])")].map((f) => {
      const i = f.querySelector("input");
      return { id: f.closest(".rv-item").dataset.id, text: i.value, focus: document.activeElement === i, at: i.selectionStart };
    });
    if (setHtml(list, html)) {
      for (const t of typing) {
        const f = list.querySelector('.rv-item[data-id="' + t.id + '"] [data-reply-form]');
        if (!f) continue;
        const i = f.querySelector("input");
        f.hidden = false;
        i.value = t.text;
        if (t.focus) { i.focus({ preventScroll: true }); i.setSelectionRange(t.at, t.at); }
      }
    }
    lightItem();
    syncHeard();
  }

  function lightItem() {
    headEl = null;
    for (const li of el.querySelectorAll(".rv-item")) {
      const on = li.dataset.id === activeId;
      li.classList.toggle("is-now", on);
      if (on) headEl = li.querySelector(".rv-clip");
    }
  }

  // Avant / après : le bouton de la version qu'on entend s'allume
  function syncHeard() {
    const id = o.heard ? o.heard() : null;
    for (const b of el.querySelectorAll("[data-ab]")) {
      b.classList.toggle("is-on", b.dataset.ab === id && b.closest(".rv-item").dataset.id === activeId);
    }
  }

  // Sur la forme d'onde : le passage visé en fond de couleur et un trait à
  // l'instant exact ; les réglés restent, en retrait.
  function drawMarkers() {
    o.setMarkers(top().filter((c) => c.at_ms != null).map((c) => ({
      id: c.id, atMs: c.at_ms, spanMs: 4000, color: STATES[stateOf(c)].color,
      dim: stateOf(c) === "done", active: c.id === activeId
    })));
  }

  // Le rail sous la forme d'onde : une pastille par retour, avec le même
  // numéro que dans la liste, dans la couleur de son état ; au survol (ou quand la lecture
  // y passe) la bulle du commentaire s'ouvre, comme sur SoundCloud.
  function drawRail() {
    const rail = o.rail;
    if (!rail) return;
    const dur = o.durationMs ? o.durationMs() : 0;
    const items = top().filter((c) => c.at_ms != null).sort(byTime);
    if (!dur || !items.length) { setHtml(rail, ""); rail.classList.toggle("is-empty", true); return; }
    rail.classList.remove("is-empty");
    // deux retours au même endroit : les pastilles s'écartent au lieu de se
    // recouvrir (sinon celle du dessous est impossible à toucher)
    railWidth = rail.clientWidth;
    const width = railWidth || 1;
    const gap = Math.min(26, width / items.length);
    const xs = items.map((c) => Math.min(width, Math.max(0, (c.at_ms / dur) * width)));
    for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i], xs[i - 1] + gap);
    for (let i = xs.length - 1, lim = width; i >= 0; i--, lim -= gap) xs[i] = Math.min(xs[i], lim);
    setHtml(rail, items.map((c, n) => {
      const st = stateOf(c);
      const pos = (xs[n] / width) * 100;
      const who = c.author ? c.author.pseudo : "?";
      const side = pos < 18 ? " is-left" : pos > 82 ? " is-right" : "";
      return '<button type="button" class="rv-dot is-' + st + side + '" data-dot="' + c.id + '" data-at="' + c.at_ms + '"' +
        ' style="left:' + pos.toFixed(2) + "%;--c:" + STATES[st].color + '" aria-label="' + esc(who) + " à " + formatTime(c.at_ms / 1000) + " : " + esc(c.body) + '">' +
        '<span class="rv-dot-av">' + numbers.get(c.id) + "</span>" +
        '<span class="rv-bubble"><span class="rv-bubble-head"><b>' + esc(who) + '</b><span class="mono">' + formatTime(c.at_ms / 1000) + "</span></span>" +
          '<span class="rv-bubble-text">' + esc(c.body) + "</span></span>" +
      "</button>";
    }).join(""));
    for (const d of rail.querySelectorAll("[data-dot]")) d.classList.toggle("is-now", d.dataset.dot === activeId);
  }

  // Barre d'avancement : réglés / à vérifier / à corriger
  function drawProgress() {
    const box = q("[data-rv-progress]");
    const total = counts.all;
    q("[data-rv-filters]").hidden = !total;
    q("[data-rv-score]").innerHTML = total
      ? "<b>" + counts.done + "</b> sur " + total + " " + (counts.done > 1 ? "réglés" : "réglé") : "";
    if (!total) { box.innerHTML = ""; return; }
    const seg = (k) => counts[k] ? '<i style="flex:' + counts[k] + ";background:" + STATES[k].color + '"></i>' : "";
    box.innerHTML =
      '<div class="rv-bar">' + seg("done") + seg("verify") + seg("open") + "</div>";
  }

  // Met un retour en avant : dans la liste (et le filtre qui le contient)
  // et sur la forme d'onde. scroll : l'amener à l'écran.
  // stay : on le tient (choisi à la main) sans faire défiler la page.
  function highlight(id, scroll, stay) {
    if (id === activeId && !scroll) return;
    activeId = id;
    if (scroll) heldId = id;
    const c = id && top().find((x) => x.id === id);
    if (c && scroll && filter !== "all" && stateOf(c) !== filter) { filter = "all"; draw(); }
    lightItem();
    syncHeard();
    if (o.rail) for (const d of o.rail.querySelectorAll("[data-dot]")) d.classList.toggle("is-now", d.dataset.dot === id);
    drawMarkers();
    if (c && scroll && !stay) {
      const li = el.querySelector('.rv-item[data-id="' + id + '"]');
      if (li) li.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // Le retour qu'on vient de publier s'allume un instant
  function flash(id) {
    const li = id && el.querySelector('.rv-item[data-id="' + id + '"]');
    if (!li) return;
    li.classList.add("is-new");
    setTimeout(() => li.classList.remove("is-new"), 1600);
  }

  // Pendant la lecture : le retour qu'on est en train d'entendre s'allume
  // (de 0,3 s avant son horodatage à 4 s après).
  // Celui qu'on a choisi à la main garde la priorité tant qu'on est dans son
  // passage, même réglé (sinon il s'éteignait dès le début de la lecture).
  function onPlayback(ms) {
    let now = null;
    for (const c of all) {
      if (c.parent_id || c.at_ms == null) continue;
      const lead = c.id === heldId ? 2000 : 300;
      if (ms < c.at_ms - lead || ms > c.at_ms + (c.id === heldId ? 9000 : 4000)) continue;
      if (c.id === heldId) { now = c; break; }
      if (c.verified_at) continue;
      if (!now || c.at_ms > now.at_ms) now = c;
    }
    if (heldId && (!now || now.id !== heldId)) heldId = null;
    const id = now ? now.id : null;
    if (id !== activeId) highlight(id, false);
    if (headEl) {
      const p = (ms - Number(headEl.dataset.from)) / Number(headEl.dataset.len);
      headEl.style.setProperty("--p", (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + "%");
    }
  }

  // Retour précédent / suivant dans l'ordre du morceau, joué au passage
  function step(dir) {
    const items = top().filter((c) => c.at_ms != null).sort(byTime);
    if (!items.length) { toast("Aucun retour accroché à un instant."); return; }
    const i = items.findIndex((c) => c.id === (heldId || activeId));
    const ms = o.currentMs();
    let next;
    if (i !== -1) next = items[i + dir];
    else if (dir > 0) next = items.find((c) => c.at_ms > ms + 200) || (o.onAir() ? null : items[0]);
    else next = items.filter((c) => c.at_ms < ms - 200).pop();
    if (!next) return;
    highlight(next.id, true);
    o.playAt(next.at_ms / 1000);
  }

  function emptyText() {
    if (!top().length) {
      return engineer
        ? "Pas encore de retour de l'artiste."
        : "Pas encore de retour.";
    }
    if (filter === "open") return counts.verify ? "Rien à corriger. Des corrections attendent d'être vérifiées." : "Rien à corriger.";
    if (filter === "verify") return engineer ? "Aucune correction en attente de l'artiste." : "Aucune correction à vérifier.";
    return "Rien de réglé pour l'instant.";
  }

  // "Nouveau dans la vN" pour l'artiste ; note de version pour l'ingé
  function drawNews(fixedHere) {
    const box = q("[data-rv-news]");
    const v = "v" + file.version_no;
    // page d'une ancienne version : le dire, et mener à la dernière
    const last = versions[versions.length - 1];
    const older = last && last.version_no > file.version_no
      ? '<a class="rv-older" href="#/f/' + last.id + '" data-older="' + last.id + '">' + icon("alert", 16) +
          "<span>Tu es sur la " + v + ", la <b>v" + last.version_no + "</b> est arrivée depuis.</span><b>Ouvrir</b></a>"
      : "";
    if (engineer) {
      // Un seul bouton : la note de version s'écrit au moment de l'envoi.
      const todo = counts.open;
      if (!setHtml(box, older +
        '<div class="rv-inge">' +
          '<div class="rv-inge-text">' +
            '<p class="rv-step">' + (todo
              ? plural(todo, "retour à corriger", "retours à corriger")
              : counts.verify ? "Corrections envoyées, l'artiste vérifie" : "Rien à corriger pour l'instant") + "</p>" +
            (file.changelog ? '<p class="rv-changelog-text"><span class="mono">' + v + "</span> " + esc(file.changelog) + "</p>" : "") +
          "</div>" +
          '<label class="btn rv-update' + (todo ? " btn-primary" : "") + '">' + icon("upload", 18) +
            "<span>Envoyer la v" + nextVersion() + (todo ? " corrigée" : "") + "</span>" +
            '<input type="file" hidden data-rv-update></label>' +
        "</div>")) return;
      box.querySelector("[data-rv-update]").onchange = (e) => {
        openUpdate(e.target.files);
        e.target.value = "";
      };
      return;
    }
    const latest = versions.length && versions[versions.length - 1].id === file.id;
    if (!file.changelog && !fixedHere.length) {
      setHtml(box, older + (!top().length && latest
        ? '<p class="review-hint">' + icon("comment", 18) + "<span>Là où quelque chose te gêne, écris-le : le retour s'accroche à la seconde près.</span></p>"
        : ""));
      return;
    }
    if (!setHtml(box, older +
      '<div class="rv-card rv-news">' +
        '<div class="rv-card-head"><span class="eyebrow">Nouveau dans la ' + v + "</span>" +
          (file.uploader ? '<span class="muted">par ' + esc(file.uploader.pseudo) + "</span>" : "") + "</div>" +
        (file.changelog ? '<p class="rv-changelog-text">' + esc(file.changelog) + "</p>" : "") +
        (fixedHere.length
          ? '<button type="button" class="btn btn-primary btn-block" data-goto-verify>' + icon("check", 18) +
              "<span>" + plural(fixedHere.length, "correction à vérifier", "corrections à vérifier") + "</span></button>" +
            '<p class="hint">Compare « Avant » et « Après » sur chaque retour, puis dis si c\'est bon.</p>'
          : "") +
      "</div>")) return;
    const go = box.querySelector("[data-goto-verify]");
    if (go) go.onclick = () => { filter = "verify"; draw(); q("[data-rv-filters]").scrollIntoView({ behavior: "smooth", block: "start" }); };
  }

  function drawApprove() {
    const box = q("[data-rv-approve]");
    const mineFile = file.uploaded_by === ctx.space.participantId;
    const v = "v" + file.version_no;
    let html;
    if (file.approved_at) {
      // validée par l'artiste, ou notée par l'ingé (l'artiste l'a dit ailleurs)
      const behalf = !!file.approved_on_behalf;
      html = '<div class="approve is-on"><div class="approve-text">' + icon("check", 18) +
        "<span><strong>" + v + " validée</strong>" +
        (behalf ? " · notée par " + esc(file.approved_by || "l'ingé") : file.approved_by ? " par " + esc(file.approved_by) : "") +
        " · " + timeAgo(file.approved_at) + "</span></div>" +
        (!mineFile || behalf ? '<button class="btn btn-ghost btn-sm" data-approve>Annuler</button>' : "") + "</div>";
    } else if (mineFile) {
      // l'ingé : en attente de l'artiste, ou noter une validation déjà donnée
      html = '<div class="approve"><div class="approve-text muted">' + icon("clock", 18) +
        "<span>En attente de validation par l'artiste" + (counts.open || counts.verify ? " (" + plural(counts.open + counts.verify, "retour en cours", "retours en cours") + ")" : "") + ".</span></div>" +
        '<button class="btn btn-sm" data-approve data-behalf>' + icon("check", 15) + "<span>Déjà validée</span></button></div>";
    } else {
      html = '<div class="approve">' +
        '<button class="btn btn-block' + (counts.verify ? "" : " btn-primary") + '" data-approve>' + icon("check", 18) + "<span>Valider la " + v + " : c'est bon pour moi</span></button></div>";
    }
    if (!setHtml(box, html)) { const same = box.querySelector("[data-approve]"); if (same) same.disabled = false; return; }
    const b = box.querySelector("[data-approve]");
    if (b) {
      b.onclick = async () => {
        const approving = !file.approved_at;
        const pending = counts.open + counts.verify;
        if (approving && b.hasAttribute("data-behalf")) {
          const ok = await confirmSheet("L'artiste t'a déjà dit que la " + v + " était bonne (au téléphone, en studio...) ? Elle passe en validée, avec la mention \"notée par " + ctx.space.pseudo + "\". L'artiste peut toujours revenir dessus." +
            (pending ? " " + plural(pending, "retour n'est pas encore réglé.", "retours ne sont pas encore réglés.") : ""),
            { ok: "Marquer validée", title: "Valider la " + v });
          if (!ok) return;
        } else if (approving && pending) {
          const ok = await confirmSheet(
            plural(pending, "retour n'est pas encore réglé", "retours ne sont pas encore réglés") + ". Valider la " + v + " quand même ?",
            { ok: "Valider quand même", title: "Valider la " + v });
          if (!ok) return;
        }
        b.disabled = true;
        try {
          await setFileApproved(file.id, approving);
          file.approved_at = approving ? new Date().toISOString() : null;
          file.approved_by = approving ? ctx.space.pseudo : null;
          file.approved_on_behalf = approving && mineFile;
          if (approving) toast(mineFile ? "Noté : la " + v + " est validée." : "Mix validé. L'ingé le voit tout de suite.", "ok");
          draw();
        } catch (err) { toast(errorText(err), "err"); b.disabled = false; }
      };
    }
  }

  // ------------------------------------------------------------ actions

  // La musique continue pendant qu'on écrit : la note garde l'instant où
  // l'on a commencé (le repère se fige dès qu'on touche la zone de texte),
  // pas celui où l'on appuie sur Publier. Les boutons − et + l'ajustent.
  // Morceau pas encore lancé : le retour vaut pour tout le morceau, au lieu
  // de s'accrocher à 0:00 sans qu'on l'ait demandé.
  let lockedMs = null;
  let shownTime = "";
  let sending = false;
  const timed = () => (useTime != null ? useTime : lockedMs != null || o.onAir());
  const noteMs = () => (lockedMs != null ? lockedMs : o.currentMs());

  function syncTime(ms) {
    const on = timed();
    const text = on ? "à " + formatTime((lockedMs != null ? lockedMs : ms != null ? ms : o.currentMs()) / 1000) : "Tout le morceau";
    const key = text + (lockedMs != null ? "|" : "");
    if (key === shownTime) return;
    const chip = q("[data-rv-time]");
    if (!chip) return;
    shownTime = key;
    chip.querySelector("span").textContent = text;
    chip.classList.toggle("is-on", on);
    for (const b of el.querySelectorAll("[data-nudge]")) b.hidden = !on || lockedMs == null;
  }

  function saveDraft() {
    const text = q("[data-rv-form] textarea").value;
    writeDraft(file, text.trim() ? { text, tag, ms: timed() ? noteMs() : null } : null);
  }

  function showTag() {
    for (const x of el.querySelectorAll("[data-tag]")) x.classList.toggle("is-on", x.dataset.tag === tag);
  }

  function focusComposer() {
    const ta = q("[data-rv-form] textarea");
    useTime = true;
    lockedMs = o.currentMs();   // l'instant où on a demandé la note
    syncTime();
    // le curseur tout de suite, dans le geste : sinon l'iPhone n'ouvre pas
    // le clavier
    ta.focus({ preventScroll: true });
    ta.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // ---------------------------------------- envoyer la version corrigée
  // Depuis la page où l'on voit les retours : on choisit le fichier, on dit
  // ce qui change, on coche ce qui est corrigé, ça part. À l'arrivée, la
  // note est posée, les retours cochés passent en "corrigé dans la vN", et
  // on bascule sur la nouvelle version.

  function nextVersion() {
    return Math.max(file.version_no, ...versions.map((v) => v.version_no)) + 1;
  }

  function openUpdate(list) {
    const picked = list && list.length !== undefined ? list[0] : list;
    if (!picked) return;
    const bad = checkFile(picked, ctx.space.maxFileBytes);
    if (bad) { toast(picked.name + " : " + bad, "err"); return; }
    const n = nextVersion();
    const open = top().filter((c) => stateOf(c) === "open").sort(byTime);

    const body = h(
      '<form class="rv-upd" novalidate>' +
        '<div class="rv-upd-file">' + icon("music", 20) + '<span class="rv-upd-name">' + esc(picked.name) + "</span>" +
          '<span class="mono">' + formatBytes(picked.size) + "</span></div>" +
        '<label class="field"><span class="label">Ce qui change dans la v' + n + "</span>" +
          '<textarea class="input" name="changelog" rows="2" maxlength="2000" placeholder="Ex : voix remontée, basse plus présente au refrain"></textarea></label>' +
        (open.length
          ? '<div class="field"><div class="rv-upd-head"><span class="label">Corrigé dans la v' + n + "</span>" +
              '<button type="button" class="link-btn" data-all>Tout cocher</button></div>' +
              '<ul class="rv-upd-list">' + open.map((c) =>
                '<li><label><input type="checkbox" value="' + c.id + '">' +
                  (numbers.get(c.id) ? '<span class="rv-num" style="--c:' + STATES.open.color + '">' + numbers.get(c.id) + "</span>" : "") +
                  "<span>" + (c.at_ms != null ? '<b class="mono">' + formatTime(c.at_ms / 1000) + "</b> " : "") + esc(c.body) + "</span></label></li>").join("") +
              "</ul></div>"
          : '<p class="hint">Aucun retour ouvert : la v' + n + " part telle quelle.</p>") +
        '<div class="rv-upd-progress" data-progress hidden><div class="rv-bar"><i data-bar style="flex:0;background:#A48BFF"></i><i data-rest style="flex:1"></i></div>' +
          '<p class="hint" data-status></p></div>' +
        '<button class="btn btn-primary btn-block btn-xl" type="submit" data-send>' + icon("upload", 20) + "<span>Envoyer la v" + n + "</span></button>" +
      "</form>"
    );
    const sheet = openSheet({ title: "Envoyer la v" + n, body });
    const allBtn = body.querySelector("[data-all]");
    if (allBtn) {
      allBtn.onclick = () => {
        const boxes = [...body.querySelectorAll("input[type=checkbox]")];
        const on = boxes.some((b) => !b.checked);
        for (const b of boxes) b.checked = on;
        allBtn.textContent = on ? "Tout décocher" : "Tout cocher";
      };
    }

    body.addEventListener("submit", (e) => {
      e.preventDefault();
      const changelog = body.querySelector("[name=changelog]").value.trim();
      const fixed = [...body.querySelectorAll("input[type=checkbox]:checked")].map((b) => b.value);
      const send = body.querySelector("[data-send]");
      const status = body.querySelector("[data-status]");
      const bar = body.querySelector("[data-bar]");
      const rest = body.querySelector("[data-rest]");
      send.disabled = true;
      send.innerHTML = '<span class="spinner"></span><span>Envoi de la v' + n + "…</span>";
      body.querySelector("[data-progress]").hidden = false;
      for (const b of body.querySelectorAll("input, textarea")) b.disabled = true;

      const [job] = enqueue([picked], {
        spaceId: ctx.space.id, projectId: file.project_id, projectTitle: file.project ? file.project.title : "",
        kind: "mix", label: null, bpm: null, musicalKey: null, tag: "rv-update-" + file.id,
        replaces: true   // la vN remplace la précédente (retours conservés)
      });
      const from = location.hash;
      let finished = false;
      const off = onUploads(async (j) => {
        if (j.id !== job.id || finished) return;
        if (j.state === "uploading" && j.size) {
          const pct = Math.min(100, Math.round((j.loaded / j.size) * 100));
          bar.style.flex = String(pct);
          rest.style.flex = String(100 - pct);
          status.textContent = pct + " % · " + formatBytes(j.loaded) + " sur " + formatBytes(j.size) +
            " · tu peux fermer, l'envoi continue";
        } else if (j.state === "waiting" || j.state === "saving") {
          status.textContent = "Enregistrement de la v" + n + "…";
        } else if (j.state === "done" && j.result) {
          finished = true;
          off();
          const newId = j.result.id;
          try {
            if (changelog) await updateFile(newId, { changelog });
            for (const id of fixed) await setCommentResolved(id, true, newId, null);
          } catch (err) { toast(errorText(err), "err"); }
          sheet.close();
          toast("v" + j.result.version_no + " envoyée" + (fixed.length ? " · " + plural(fixed.length, "retour marqué corrigé", "retours marqués corrigés") : ""), "ok");
          // on bascule sur la nouvelle version, si on est resté sur la page
          if (location.hash === from) ctx.navigate("#/f/" + newId);
        } else if (j.state === "error" || j.state === "canceled") {
          finished = true;
          off();
          status.textContent = j.state === "error" ? (j.error || "L'envoi a échoué.") : "Envoi annulé.";
          send.disabled = false;
          send.textContent = "Fermer";
          send.onclick = (ev) => { ev.preventDefault(); sheet.close(); };
        }
      });
    });
  }

  // Liste texte pour la session de l'ingé : horodatage, étiquette, retour.
  function exportText() {
    const project = file.project ? file.project.title : "";
    const pending = top().filter((c) => stateOf(c) === "open").sort(byTime);
    const versionOf = new Map(versions.map((v) => [v.id, "v" + v.version_no]));
    const date = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date());
    return "WeshTransfer - " + project + " - retours à corriger (" + date + ")\n\n" +
      (pending.length
        ? pending.map((c) =>
            (c.at_ms != null ? formatTime(c.at_ms / 1000).padStart(6) : "  ----") + "  " +
            (c.tag ? "[" + (TAG_LABEL[c.tag] || c.tag) + "] " : "") + c.body.replace(/\s+/g, " ") +
            "  (" + (c.author ? c.author.pseudo : "?") + ", " + (versionOf.get(c.file_id) || "") + ")").join("\n")
        : "Rien à corriger.") + "\n";
  }

  async function withRow(e, fn) {
    const li = e.target.closest(".rv-item");
    const c = li && all.find((x) => x.id === li.dataset.id);
    if (c) await fn(c, li);
  }

  // Une action sur un retour : boutons de la ligne bloqués le temps de la
  // réponse (un double appui l'envoyait deux fois).
  async function act(li, fn) {
    const btns = [...li.querySelectorAll(".rv-actions .btn")];
    for (const b of btns) b.disabled = true;
    try { await fn(); await reload(); }
    catch (err) { toast(errorText(err), "err"); }
    for (const b of btns) b.disabled = false;
  }

  function bind() {
    // rail : toucher une pastille = l'écouter et la retrouver dans la liste
    if (o.rail && !o.rail.dataset.bound) {
      o.rail.dataset.bound = "1";
      o.rail.addEventListener("click", (e) => {
        const d = e.target.closest("[data-dot]");
        if (!d) return;
        highlight(d.dataset.dot, true);
        o.playAt(Number(d.dataset.at) / 1000);
      });
    }
    const form = q("[data-rv-form]");
    const ta = form.querySelector("textarea");

    const draft = readDraft(file);
    if (draft && draft.text) {
      ta.value = draft.text;
      tag = draft.tag || null;
      useTime = draft.ms != null;
      lockedMs = draft.ms != null ? draft.ms : null;
      showTag();
    }
    shownTime = "";
    syncTime();

    q("[data-rv-time]").onclick = () => {
      useTime = !timed();
      lockedMs = useTime ? o.currentMs() : null;
      syncTime();
      saveDraft();
    };
    for (const b of el.querySelectorAll("[data-nudge]")) {
      b.onclick = () => {
        const max = (o.durationMs && o.durationMs()) || Infinity;
        lockedMs = Math.max(0, Math.min(max, noteMs() + Number(b.dataset.nudge)));
        syncTime();
        saveDraft();
      };
    }
    ta.addEventListener("focus", () => { if (timed() && lockedMs == null) { lockedMs = o.currentMs(); syncTime(); } });
    ta.addEventListener("input", saveDraft);
    ta.addEventListener("blur", () => {
      // laissé vide : on repart en automatique (sauf si on règle l'instant)
      setTimeout(() => {
        if (ta.value.trim() || document.activeElement === ta || form.contains(document.activeElement)) return;
        lockedMs = null; useTime = null; syncTime();
      }, 150);
    });
    q("[data-rv-tags]").addEventListener("click", (e) => {
      const b = e.target.closest("[data-tag]");
      if (!b) return;
      tag = tag === b.dataset.tag ? null : b.dataset.tag;
      showTag();
      saveDraft();
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = ta.value.trim();
      if (!body) { ta.focus(); return; }
      if (sending) return;   // Entrée appuyée deux fois : un seul retour
      sending = true;
      const btn = form.querySelector("[type=submit]");
      btn.disabled = true;
      try {
        const row = await addComment(file.id, body, timed() ? Math.round(noteMs()) : null, { tag });
        writeDraft(file, null);
        ta.value = "";
        lockedMs = null;
        useTime = null;
        tag = null;
        showTag();
        syncTime();
        if (filter !== "all") filter = "open";
        await reload();
        flash(row && row.id);
      } catch (err) { toast(errorText(err), "err"); }
      sending = false;
      btn.disabled = false;
    });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.matchMedia("(pointer: fine)").matches) {
        e.preventDefault();
        form.requestSubmit();
      }
    });

    const flushBtn = q("[data-rv-flush]");
    if (flushBtn) {
      flushBtn.onclick = async () => {
        flushBtn.disabled = true;
        try {
          const r = await reviewFlush(ctx.space.id);
          toast(r && r.sent ? "C'est parti : l'ingé reçoit tes retours par email"
            : r && r.subscribed ? "L'ingé a déjà tout reçu. Il verra la suite dans l'espace."
            : "L'ingé n'a pas activé les emails : il verra tes retours en ouvrant l'espace.", "ok");
        } catch (err) { toast(errorText(err), "err"); }
        flushBtn.disabled = false;
      };
    }

    q("[data-rv-filters]").addEventListener("click", (e) => {
      const b = e.target.closest("[data-filter]");
      if (b) { filter = b.dataset.filter; draw(); }
    });

    const copyBtn = q("[data-rv-copy]");
    if (copyBtn) {
      copyBtn.onclick = async () => toast(await copyText(exportText()) ? "Liste copiée : colle-la dans tes notes de session" : "Copie impossible", "ok");
      q("[data-rv-txt]").onclick = () => {
        const url = URL.createObjectURL(new Blob([exportText()], { type: "text/plain;charset=utf-8" }));
        const name = "retours-" + (file.project ? file.project.title : "mix").replace(/[^\wÀ-ſ-]+/g, "-").toLowerCase() + "-v" + file.version_no + ".txt";
        triggerDownload(url, name);
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      };
    }

    q("[data-rv-list]").addEventListener("click", async (e) => {
      const at = e.target.closest("[data-at]");
      if (at) {
        highlight(at.closest(".rv-item").dataset.id, true, true);
        o.playAt(Number(at.dataset.at) / 1000);
        if (e.detail) at.blur();   // à la souris : l'espace reste lecture / pause
        return;
      }
      const ab = e.target.closest("[data-ab]");
      if (ab) {
        // on prend un peu d'élan, pour entendre le passage arriver
        const at = Math.max(0, Number(ab.dataset.abAt) / 1000 - 1.5);
        highlight(ab.closest(".rv-item").dataset.id, true, true);
        o.playAt(at, ab.dataset.ab);
        syncHeard();
        if (e.detail) ab.blur();
        return;
      }

      if (e.target.closest("[data-resolve]")) {
        return withRow(e, async (c, li) => {
          const note = await textSheet("Corrigé dans la v" + file.version_no, {
            intro: esc(c.body),
            placeholder: "Ce que tu as changé (facultatif) : voix remontée de 2 dB, reverb raccourcie...",
            ok: "Marquer corrigé"
          });
          if (note === null) return;
          await act(li, () => setCommentResolved(c.id, true, file.id, note));
        });
      }
      if (e.target.closest("[data-unresolve]")) {
        return withRow(e, (c, li) => act(li, () => setCommentResolved(c.id, false)));
      }
      if (e.target.closest("[data-ok]")) {
        return withRow(e, (c, li) => act(li, async () => {
          await setCommentVerified(c.id, true);
          toast("Noté : c'est réglé", "ok");
        }));
      }
      if (e.target.closest("[data-reopen]")) {
        return withRow(e, async (c, li) => {
          const why = await textSheet("Pas encore réglé", {
            intro: esc(c.body),
            placeholder: "Qu'est-ce qui ne va toujours pas ? (facultatif)",
            ok: "Renvoyer à l'ingé"
          });
          if (why === null) return;
          await act(li, async () => { await setCommentVerified(c.id, false, why); if (filter !== "all") filter = "open"; });
        });
      }
      if (e.target.closest("[data-reply]")) {
        return withRow(e, async (c, li) => {
          const f = li.querySelector("[data-reply-form]");
          f.hidden = !f.hidden;
          if (!f.hidden) f.querySelector("input").focus();
        });
      }
      const del = e.target.closest("[data-del]");
      if (del) {
        const id = (del.closest(".rv-replies li") || del.closest(".rv-item")).dataset.id;
        const ok = await confirmSheet("Supprimer ce message ?", { ok: "Supprimer", danger: true });
        if (!ok) return;
        try { await deleteComment(id); await reload(); }
        catch (err) { toast(errorText(err), "err"); }
      }
    });

    q("[data-rv-list]").addEventListener("submit", async (e) => {
      const f = e.target.closest("[data-reply-form]");
      if (!f) return;
      e.preventDefault();
      const input = f.querySelector("input");
      const body = input.value.trim();
      if (!body) return;
      if (f.dataset.busy) return;
      f.dataset.busy = "1";
      const li = f.closest(".rv-item");
      try {
        await addComment(file.id, body, null, { parentId: li.dataset.id });
        input.value = "";
        f.hidden = true;
        await reload();
      } catch (err) { toast(errorText(err), "err"); }
      delete f.dataset.busy;
    });
  }

  return {
    setFile, update, reload, draw, drawRail, syncTime, syncHeard, focusComposer, onPlayback, step,
    focusMarker: (m) => { if (m && m.id) highlight(m.id, true); },
    destroy: () => { seq++; if (watch) watch.disconnect(); }
  };
}
