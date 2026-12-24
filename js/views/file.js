// Écoute d'une version : grande waveform, transport, commentaires
// horodatés façon SoundCloud ("à 1:23, la voix sature").

import { getFile, listComments, addComment, deleteComment, signFiles, cachedUrl, cachedDownload, deleteFile, updateFile } from "../api.js?v=144";
import { createReview } from "./review.js?v=144";
import { cover, backdrop, albumArt } from "./review-home.js?v=144";
import { albumOf } from "../cover.js?v=144";
import { Waveform, formatTime } from "../waveform.js?v=144";
import { play, toggle, isCurrent, onPlayer, seekRatio, seekSeconds, skip, state as playerState, trackFromFile } from "../player.js?v=144";
import { icon } from "../icons.js?v=144";
import { isAudio, canPreview, categoryOf } from "../files.js?v=144";
import {
  esc, h, fileBadge, fileTile, timeAgo, formatBytes, avatar, toast, errorText, triggerDownload, plural,
  confirmSheet, actionSheet, openSheet
} from "../ui.js?v=144";

export const title = () => "Écoute";

const byTime = (a, b) => {
  if (a.at_ms == null && b.at_ms == null) return a.created_at < b.created_at ? -1 : 1;
  if (a.at_ms == null) return 1;
  if (b.at_ms == null) return -1;
  return a.at_ms - b.at_ms;
};

// Commentaire d'un salon. Les retours de mix ont leur propre rendu
// (review.js) : états, corrections, réponses.
export function renderComment(c, me, isHost) {
  const mine = c.author_id === me;
  return '<li class="comment" data-id="' + c.id + '">' +
    avatar(c.author ? c.author.pseudo : "?") +
    '<div class="c-body">' +
      '<div class="c-head">' +
        "<strong>" + esc(c.author ? c.author.pseudo : "?") + "</strong>" +
        (c.at_ms != null ? '<button class="ts" data-at="' + c.at_ms + '">' + formatTime(c.at_ms / 1000) + "</button>" : "") +
        '<span class="muted">' + timeAgo(c.created_at) + "</span></div>" +
      '<p class="c-text">' + esc(c.body) + "</p>" +
    "</div>" +
    (mine || isHost ? '<button class="btn btn-ghost btn-icon btn-sm" data-del aria-label="Supprimer">' + icon("trash", 16) + "</button>" : "") +
  "</li>";
}

export function renderComments(comments, me, isHost) {
  const shown = comments.filter((c) => !c.parent_id).sort(byTime);
  if (!shown.length) return '<li class="comment-empty">Pas encore de commentaire. Mets le son en pause au bon endroit et écris.</li>';
  return shown.map((c) => renderComment(c, me, isHost)).join("");
}

export function renderFileShell(file, space) {
  const versions = (file.project && file.project.files ? file.project.files : [])
    .filter((v) => v.status === "ready")
    .sort((a, b) => a.version_no - b.version_no);
  const mine = file.uploaded_by === space.participantId;
  const audio = isAudio(file.original_name, file.mime_type) && canPreview(file.original_name, file.mime_type);
  const cat = categoryOf(file.original_name, file.mime_type);
  const media = !audio && canPreview(file.original_name, file.mime_type) && (cat === "image" || cat === "video");
  const review = space.mode === "revue";

  if (review) return renderReviewShell(file, versions, audio, media, cat, mine, space);

  return (
    '<header class="page-head">' +
      (file.project ? '<a class="eyebrow link" href="#/p/' + file.project.id + '">' + icon("back", 14) + " " + esc(file.project.title) + "</a>" : "") +
      '<h1 class="break">' + esc(file.original_name) + "</h1>" +
      '<div class="meta">' + fileBadge(file.original_name, file.mime_type, file.kind) + " v" + file.version_no +
        (file.label ? " · " + esc(file.label) : "") + " · " + esc(file.uploader ? file.uploader.pseudo : "?") +
        " · " + timeAgo(file.created_at) + " · " + formatBytes(file.size_bytes) +
        (file.bpm ? " · " + file.bpm + " BPM" : "") + (file.musical_key ? " · " + esc(file.musical_key) : "") +
      "</div>" +
    "</header>" +

    (versions.length > 1
      ? '<nav class="version-switch" aria-label="Versions" title="Pendant la lecture, changer de version garde la position (comparaison A/B)">' + versions.map((v) =>
          '<a class="chip' + (v.id === file.id ? " is-on" : "") + '" data-version="' + v.id + '" href="#/f/' + v.id + '">' +
          (v.approved_at ? icon("check", 13) + " " : "") + "v" + v.version_no +
          (v.label ? " " + esc(v.label) : "") + "</a>").join("") + "</nav>"
      : "") +

    (!audio
      ? (media
          ? '<div class="player-card media-card">' +
              (cat === "image" ? '<img alt="" data-media>' : '<video controls playsinline preload="metadata" data-media></video>') + "</div>"
          : '<div class="player-card zip-card">' + fileTile(file.original_name, file.mime_type) +
              "<p>Pas d'aperçu pour ce type de fichier : télécharge-le.</p></div>")
      : '<section class="player-card">' +
          '<div class="wave wave-lg' + (review ? " has-pins" : "") + '"><canvas></canvas></div>' +
          '<div class="transport">' +
            '<span class="mono t-time" data-time>0:00</span>' +
            '<button class="btn btn-ghost btn-icon" data-back aria-label="Reculer de 10 secondes">' + icon("back10", 22) + "</button>" +
            '<button class="big-play" data-toggle aria-label="Lecture">' + icon("play", 30) + "</button>" +
            '<button class="btn btn-ghost btn-icon" data-fwd aria-label="Avancer de 10 secondes">' + icon("fwd10", 22) + "</button>" +
            '<span class="mono t-dur" data-dur>' + formatTime(Number(file.duration_sec) || 0) + "</span>" +
          "</div>" +
        "</section>") +
    '<div class="actions-row">' +
      '<button class="btn" data-dl>' + icon("download", 18) + "<span>Télécharger</span></button>" +
      '<a class="btn" href="#/send?f=' + file.id + '">' + icon("send", 18) + "<span>Envoyer</span></a>" +
      (mine || space.isHost ? '<button class="btn btn-ghost btn-icon" data-more aria-label="Plus">' + icon("more") + "</button>" : "") +
    "</div>" +

    (review
      ? '<div data-review-root></div>'
      : '<section class="comments">' +
          '<div class="section-head"><h2>Commentaires <span class="count" data-ccount>0</span></h2></div>' +
          '<form class="comment-form" data-form>' +
            '<textarea class="input" name="body" rows="2" maxlength="1000" placeholder="Ex : la voix est trop en avant ici"></textarea>' +
            '<div class="row">' +
              (!audio ? "" : '<button type="button" class="chip chip-time is-on" data-timechip>' + icon("clock", 14) + ' <span>à 0:00</span></button>') +
              '<span class="spacer"></span>' +
              '<button class="btn btn-primary btn-sm" type="submit">Publier</button>' +
            "</div>" +
          "</form>" +
          '<ul class="comment-list" data-comments></ul>' +
        "</section>")
  );
}

// Versions d'un morceau : la dernière est nommée, les validées cochées.
function versionTabs(file, versions) {
  if (versions.length < 2) return "";
  const last = versions[versions.length - 1].id;
  return '<nav class="version-switch rv-versions" aria-label="Versions" title="Pendant la lecture, changer de version garde la position">' +
    versions.map((v) =>
      '<a class="chip' + (v.id === file.id ? " is-on" : "") + '" data-version="' + v.id + '" href="#/f/' + v.id + '"' +
        (v.id === file.id ? ' aria-current="page"' : "") + ">" +
        (v.approved_at ? icon("check", 13) + " " : "") + "v" + v.version_no +
        (v.id === last ? " <small>dernière</small>" : "") + "</a>").join("") + "</nav>";
}

const readyVersions = (file) => ((file.project && file.project.files) || [])
  .filter((v) => v.status === "ready")
  .sort((a, b) => a.version_no - b.version_no);

// Verdict : présenté comme une plateforme de streaming. En-tête "en
// lecture" sur la pochette floutée, la forme d'onde avec les retours posés
// dessus (pastilles des auteurs, comme SoundCloud),
// puis la liste des retours.
function renderReviewShell(file, versions, audio, media, cat, mine, space) {
  const title = file.project ? file.project.title : file.original_name;
  return (
    '<header class="rv-hero rv-now">' +
      '<div data-rv-backdrop>' + backdrop(null, title) + "</div>" +
      '<span class="rv-now-cover" data-rv-cover>' + albumArt(title, "cover-lg") + "</span>" +
      '<div class="rv-now-text">' +
        '<p class="eyebrow" data-rv-album>Verdict</p>' +
        "<h1>" + esc(title) + "</h1>" +
        '<p class="rv-now-meta">v' + file.version_no + (file.uploader ? " · " + esc(file.uploader.pseudo) : "") + " · " + timeAgo(file.created_at) + "</p>" +
      "</div>" +
      '<div class="rv-now-tools">' +
        '<button class="btn btn-ghost btn-icon" data-dl aria-label="Télécharger">' + icon("download", 20) + "</button>" +
        (mine || space.isHost ? '<button class="btn btn-ghost btn-icon" data-more aria-label="Plus">' + icon("more") + "</button>" : "") +
      "</div>" +
    "</header>" +
    '<div data-versions>' + versionTabs(file, versions) + "</div>" +
    (!audio
      ? (media
          ? '<div class="player-card media-card">' +
              (cat === "image" ? '<img alt="" data-media>' : '<video controls playsinline preload="metadata" data-media></video>') + "</div>"
          : '<div class="player-card zip-card">' + fileTile(file.original_name, file.mime_type) + "<p>Pas d'aperçu pour ce type de fichier : télécharge-le.</p></div>")
      : '<section class="player-card rv-stage">' +
          '<div class="wave wave-lg rv-wave"><canvas></canvas></div>' +
          // les retours, posés sous la forme d'onde à leur seconde
          '<div class="rv-rail" data-rail></div>' +
          '<div class="transport">' +
            '<span class="mono t-time" data-time>0:00</span>' +
            '<button class="btn btn-ghost btn-icon" data-prev-note aria-label="Retour précédent" title="Retour précédent (Maj + ←)">' + icon("prev", 20) + "</button>" +
            '<button class="btn btn-ghost btn-icon" data-back aria-label="Reculer de 10 secondes">' + icon("back10", 22) + "</button>" +
            '<button class="big-play" data-toggle aria-label="Lecture" title="Lecture (espace)">' + icon("play", 30) + "</button>" +
            '<button class="btn btn-ghost btn-icon" data-fwd aria-label="Avancer de 10 secondes">' + icon("fwd10", 22) + "</button>" +
            '<button class="btn btn-ghost btn-icon" data-next-note aria-label="Retour suivant" title="Retour suivant (Maj + →)">' + icon("next", 20) + "</button>" +
            '<span class="mono t-dur" data-dur>' + formatTime(Number(file.duration_sec) || 0) + "</span>" +
          "</div>" +
          // écoute d'une autre version sans quitter la page (avant / après)
          '<p class="rv-heard" data-heard hidden></p>' +
          '<button type="button" class="btn btn-block rv-note-here" data-note-here title="Noter ici (N)">' + icon("comment", 18) + "<span>Noter à <b data-note-at>0:00</b></span></button>" +
        "</section>") +
    '<div data-review-root></div>'
  );
}

export async function mount(root, ctx, params) {
  const id = params.id;
  let file = null;
  let comments = [];
  let wave = null;
  let useTime = true;
  const review = ctx.space.mode === "revue";
  let rv = null;        // retours de mix (review.js)
  let markers = [];
  let markersDur = 0;   // durée avec laquelle les marqueurs sont placés
  let heardId = null;   // autre version écoutée d'ici (avant / après)
  let shown = {};       // derniers textes du transport : on n'écrit que ce qui change

  // Navigation rapide d'un morceau à l'autre : une réponse qui arrive après
  // coup ne doit pas s'afficher par-dessus la page suivante.
  const hash0 = location.hash;
  let dead = false;
  const here = () => !dead && location.hash === hash0;

  root.innerHTML = '<div class="skeleton tall"></div>';

  // retours : la pochette de l'espace suit le morceau jusqu'à l'écran verrouillé
  let artwork = null;
  const withArt = (tr) => (artwork ? Object.assign(tr, { artwork }) : tr);
  const track = () => withArt(trackFromFile(file, file.project ? file.project.title : ""));
  const durationSec = () => (isCurrent(file.id) && playerState().duration) || Number(file.duration_sec) || 0;

  // ce qui sort des enceintes concerne cette page : la version affichée, ou
  // celle qu'on compare depuis la liste des retours
  const onAir = () => isCurrent(file.id) || (!!heardId && isCurrent(heardId));

  function currentMs() {
    return onAir() ? Math.round(playerState().time * 1000) : 0;
  }

  function drawShell() {
    const audio = isAudio(file.original_name, file.mime_type) && canPreview(file.original_name, file.mime_type);
    root.innerHTML = renderFileShell(file, ctx.space);
    shown = {};
    const coverSlot = root.querySelector("[data-rv-cover]");
    if (coverSlot) {
      albumOf(ctx.space.id).then((a) => {
        artwork = a.image;
        if (!coverSlot.isConnected) return;
        const title = file.project ? file.project.title : file.original_name;
        if (a.image) {
          coverSlot.innerHTML = cover(title, "cover-lg", a.image);
          root.querySelector("[data-rv-backdrop]").innerHTML = backdrop(a.image, title);
        } else if (a.art) {
          coverSlot.innerHTML = albumArt(title, "cover-lg", a.art);
        }
        root.querySelector("[data-rv-album]").textContent = "Verdict · " + (a.title || ctx.space.name);
      });
    }

    // image ou vidéo : l'URL signée arrive juste après le rendu
    const mediaEl = root.querySelector("[data-media]");
    if (mediaEl) {
      signFiles([file.id]).then(() => { mediaEl.src = cachedUrl(file.id) || ""; }).catch(() => {});
    }

    if (audio) {
      const cs = getComputedStyle(document.documentElement);
      wave = new Waveform(root.querySelector(".wave canvas"), {
        idleColor: cs.getPropertyValue("--wave-idle").trim(),
        playedColor: cs.getPropertyValue("--wave-played").trim() || "#a78bfa",
        markerColor: cs.getPropertyValue("--accent-hi").trim() || "#c4b5fd",
        hover: true,
        onMarker: (m) => { if (rv) rv.focusMarker(m); },
        onSeek: (ratio, done) => {
          if (!onAir()) {
            if (done) play(track(), { at: ratio * durationSec() });
          } else if (done) {
            seekRatio(ratio);
          }
          syncTimeChip(Math.round(ratio * durationSec() * 1000));
        }
      });
      wave.setPeaks(file.peaks);
      if (onAir()) wave.setProgress(playerState().ratio);
    }

    if (review) {
      rv = createReview({
        el: root.querySelector("[data-review-root]"),
        ctx,
        currentMs,
        onAir,
        heard: () => (onAir() ? playerState().track.fileId : null),
        playAt,
        rail: root.querySelector("[data-rail]"),
        durationMs: () => durationSec() * 1000,
        setMarkers: (list) => { markers = list; applyMarkers(); }
      });
      rv.setFile(file);
    }

    bind();
    syncTransport(playerState());
  }

  function applyMarkers() {
    markersDur = durationSec();
    if (wave) wave.setMarkers(markers, markersDur * 1000);
    if (rv && rv.drawRail) rv.drawRail();
  }

  // Lire CETTE version à un instant donné (vérifier une correction), ou une
  // autre version du morceau sans quitter la page (entendre l'avant).
  function playAt(sec, versionId) {
    const v = versionId && versionId !== file.id ? readyVersions(file).find((x) => x.id === versionId) : null;
    const target = v ? v.id : file.id;
    heardId = v ? v.id : null;
    if (isCurrent(target)) { seekSeconds(sec); if (!playerState().playing) toggle(); }
    else play(v ? versionTrack(v) : track(), { at: sec });
    drawHeard();
  }

  const versionTrack = (v) =>
    withArt(trackFromFile(Object.assign({}, v, { uploader: file.uploader }), file.project ? file.project.title : ""));

  function drawHeard() {
    const box = root.querySelector("[data-heard]");
    if (!box) return;
    const v = heardId && isCurrent(heardId) ? readyVersions(file).find((x) => x.id === heardId) : null;
    box.hidden = !v;
    box.innerHTML = v
      ? "<span>Tu entends la <b>v" + v.version_no + '</b></span><button type="button" class="link-btn" data-unheard>Revenir à la v' + file.version_no + "</button>"
      : "";
  }

  function drawComments() {
    if (review) return;
    const me = ctx.space.participantId;
    root.querySelector("[data-comments]").innerHTML = renderComments(comments, me, ctx.space.isHost);
    root.querySelector("[data-ccount]").textContent = comments.filter((c) => !c.parent_id).length;
    markers = comments.filter((c) => c.at_ms != null).map((c) => ({ atMs: c.at_ms }));
    applyMarkers();
  }

  function syncTimeChip(ms) {
    if (rv) {
      const label = formatTime((ms != null ? ms : currentMs()) / 1000);
      if (shown.note !== label) {
        shown.note = label;
        const at = root.querySelector("[data-note-at]");
        if (at) at.textContent = label;
      }
      rv.syncTime(ms);
    }
    const chip = root.querySelector("[data-timechip]");
    if (!chip) return;
    chip.querySelector("span").textContent = "à " + formatTime((ms != null ? ms : currentMs()) / 1000);
    chip.classList.toggle("is-on", useTime);
  }

  function syncTransport(s) {
    // Appelé à chaque image pendant la lecture : on ne touche à la page que
    // si quelque chose change. Recréer l'icône du bouton 60 fois par seconde
    // faisait perdre des appuis sur Pause.
    const cur = onAir();
    const icn = cur && s.playing ? "pause" : "play";
    if (shown.icon !== icn) {
      shown.icon = icn;
      const btn = root.querySelector("[data-toggle]");
      if (btn) {
        btn.innerHTML = icon(icn, 30);
        btn.setAttribute("aria-label", icn === "pause" ? "Pause" : "Lecture");
        btn.classList.toggle("is-playing", icn === "pause");
      }
    }
    const time = formatTime(cur ? s.time : 0);
    if (shown.time !== time) {
      shown.time = time;
      const t = root.querySelector("[data-time]");
      if (t) t.textContent = time;
    }
    if (isCurrent(file.id) && s.duration) {
      const dur = formatTime(s.duration);
      if (shown.dur !== dur) {
        shown.dur = dur;
        const d = root.querySelector("[data-dur]");
        if (d) d.textContent = dur;
      }
    }
  }

  function bind() {
    const toggleBtn = root.querySelector("[data-toggle]");
    if (toggleBtn) {
      toggleBtn.onclick = playPause;
      root.querySelector("[data-back]").onclick = () => onAir() && skip(-10);
      root.querySelector("[data-fwd]").onclick = () => onAir() && skip(10);
    }
    const prevNote = root.querySelector("[data-prev-note]");
    if (prevNote) {
      prevNote.onclick = () => rv && rv.step(-1);
      root.querySelector("[data-next-note]").onclick = () => rv && rv.step(1);
    }
    const heard = root.querySelector("[data-heard]");
    if (heard) heard.onclick = (e) => {
      if (e.target.closest("[data-unheard]")) playAt(playerState().time);
    };

    root.querySelector("[data-dl]").onclick = async () => {
      try {
        await signFiles([file.id]);
        triggerDownload(cachedDownload(file.id), file.original_name);
      } catch (err) { toast(errorText(err), "err"); }
    };

    const more = root.querySelector("[data-more]");
    if (more) {
      more.onclick = () => actionSheet("v" + file.version_no, [
        { label: "Changer l'étiquette", icon: "edit", run: editMeta },
        {
          label: "Supprimer cette version", icon: "trash", danger: true,
          run: async () => {
            const ok = await confirmSheet("Supprimer " + file.original_name + " ?", { ok: "Supprimer", danger: true });
            if (!ok) return;
            try {
              await deleteFile(file);
              ctx.navigate(file.project ? "#/p/" + file.project.id : "#/projects");
            } catch (err) { toast(errorText(err), "err"); }
          }
        }
      ]);
    }

    const noteHere = root.querySelector("[data-note-here]");
    if (noteHere) {
      noteHere.onclick = () => {
        // la musique continue : le repère est pris à l'instant du clic
        rv.focusComposer();
      };
    }

    const chip = root.querySelector("[data-timechip]");
    if (chip) chip.onclick = () => { useTime = !useTime; syncTimeChip(); };

    const form = root.querySelector("[data-form]");
    if (form) form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const ta = form.querySelector("textarea");
      const body = ta.value.trim();
      if (!body) return;
      const at = chip && useTime ? currentMs() : null;
      const btn = form.querySelector("[type=submit]");
      btn.disabled = true;
      try {
        await addComment(file.id, body, at);
        ta.value = "";
        comments = await listComments(file.id);
        drawComments();
      } catch (err) { toast(errorText(err), "err"); }
      btn.disabled = false;
    });

    // Entrée = publier (Maj+Entrée = retour à la ligne), pratique au clavier
    if (form) form.querySelector("textarea").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.matchMedia("(pointer: fine)").matches) {
        e.preventDefault();
        form.requestSubmit();
      }
    });

    // Comparaison A/B : changer de version pendant la lecture reprend au
    // même endroit. Les URLs des versions sont signées d'avance, donc le
    // son repart dans le geste (iOS).
    const switcher = root.querySelector("[data-versions]") || root.querySelector(".version-switch");
    if (switcher) {
      switcher.addEventListener("click", (e) => {
        const a = e.target.closest("[data-version]");
        if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.dataset.version === file.id || !onAir()) return;
        const v = (file.project.files || []).find((x) => x.id === a.dataset.version);
        if (!v || !isAudio(v.original_name, v.mime_type)) return;
        e.preventDefault();
        // à l'arrêt, on reste à l'arrêt : la version est chargée au même endroit
        play(versionTrack(v), { at: playerState().time, paused: !playerState().playing });
        ctx.navigate("#/f/" + v.id);
      });
    }

    const commentsEl = root.querySelector(".comments");
    if (commentsEl) commentsEl.addEventListener("click", async (e) => {
      const ts = e.target.closest("[data-at]");
      if (ts) { playAt(Number(ts.dataset.at) / 1000); return; }
      const del = e.target.closest("[data-del]");
      if (del) {
        const li = del.closest(".comment");
        try {
          await deleteComment(li.dataset.id);
          comments = comments.filter((c) => c.id !== li.dataset.id);
          drawComments();
        } catch (err) { toast(errorText(err), "err"); }
      }
    });
  }

  function playPause() {
    if (onAir()) toggle(); else play(track());
  }

  // Raccourcis de la page d'un Verdict. L'espace est géré par le lecteur.
  function onKey(e) {
    if (!rv || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable)) return;
    if (document.querySelector("[role=dialog]")) return;
    if (e.key === "n" || e.key === "N") { e.preventDefault(); rv.focusComposer(); return; }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const dir = e.key === "ArrowLeft" ? -1 : 1;
    if (e.shiftKey) { e.preventDefault(); rv.step(dir); }
    else if (onAir()) { e.preventDefault(); skip(dir * 5); }
  }

  async function reloadComments() {
    if (rv) return rv.reload();
    comments = await listComments(id);
    if (!here()) return;
    drawComments();
  }

  // Le morceau a changé ailleurs (validé, rouvert, nouvelle version, note) :
  // on met à jour ce qui change, sans redessiner la page. Un retour en cours
  // de frappe, une réponse ouverte et la lecture restent en place.
  async function refresh() {
    if (!rv) return load();
    const f = await getFile(id);
    if (!here()) return;
    if (!f) return load();
    const isNew = readyVersions(f).filter((v) => !readyVersions(file).some((x) => x.id === v.id)).map((v) => v.id);
    if (wave && f.peaks && !file.peaks) wave.setPeaks(f.peaks);
    Object.assign(file, f);
    if (isNew.length) signFiles(isNew).catch(() => {});
    root.querySelector("[data-versions]").innerHTML = versionTabs(file, readyVersions(file));
    rv.update(file);
  }

  function editMeta() {
    const body = h(
      '<form>' +
        '<label class="field"><span class="label">Étiquette</span><input class="input" name="label" maxlength="40" value="' + esc(file.label || "") + '"></label>' +
        '<button class="btn btn-primary btn-block" type="submit">Enregistrer</button>' +
      "</form>"
    );
    const sheet = openSheet({ title: "v" + file.version_no, body });
    body.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(body);
      try {
        await updateFile(file.id, { label: String(fd.get("label") || "").trim() || null });
        sheet.close();
        await load();
      } catch (err) { toast(errorText(err), "err"); }
    });
  }

  async function load() {
    try {
      const got = await Promise.all([getFile(id), review ? [] : listComments(id)]);
      if (!here()) return;
      [file, comments] = got;
    } catch (err) {
      if (!here()) return;
      root.innerHTML = '<p class="empty">' + esc(errorText(err)) + "</p>";
      return;
    }
    if (!file) {
      root.innerHTML = '<div class="empty-state">' + icon("alert", 32) + "<p>Ce fichier n'existe plus.</p>" +
        '<a class="btn" href="#/projects">Retour</a></div>';
      return;
    }
    // toutes les versions signées d'avance : la comparaison A/B repart
    // sans attendre le réseau
    signFiles([file.id].concat(((file.project && file.project.files) || []).map((v) => v.id))).catch(() => {});
    if (wave) { wave.destroy(); wave = null; }
    if (rv) { rv.destroy(); rv = null; }
    drawShell();
    drawComments();
    if (rv) await rv.reload().catch((err) => toast(errorText(err), "err"));
    if (!here()) return;
    ctx.setTitle(file.project ? file.project.title : "Écoute");
    // retours : retour à la liste des morceaux (on n'est pas passé par les versions)
    if (review) ctx.setBack("#/projects");
    else if (file.project) ctx.setBack("#/p/" + file.project.id);
  }

  const offPlayer = onPlayer((type, s) => {
    if (!file) return;
    const air = onAir();
    if (type === "track" && heardId && !isCurrent(heardId)) heardId = null;
    if (type === "track") drawHeard();
    if (wave) wave.setProgress(air ? s.ratio : 0);
    syncTransport(s);
    if (type !== "time" && rv) rv.syncHeard();
    if (type !== "time") { if (rv) syncTimeChip(); return; }
    if (rv || useTime) syncTimeChip();
    if (rv && air) rv.onPlayback(currentMs());
    // durée connue (ou corrigée) à la lecture : on replace les marqueurs
    if (wave && isCurrent(file.id) && s.duration && markers.length && Math.abs(s.duration - markersDur) > 0.3) {
      applyMarkers();
    }
  });

  // un minuteur par sujet : un retour qui arrive juste après une validation
  // n'annule plus la mise à jour de la validation
  let timer = 0;
  let fileTimer = 0;
  document.addEventListener("keydown", onKey);
  const offDb = ctx.bus.on("db", (e) => {
    if (e.table === "comments") {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try { await reloadComments(); } catch (err) { /* réseau */ }
      }, 200);
    }
    const about = (r) => !!r && (r.id === id || (review && !!file && ((!!r.project_id && r.project_id === file.project_id) ||
      ((file.project && file.project.files) || []).some((v) => v.id === r.id))));
    if (e.table === "files" && (about(e.row) || about(e.old))) {
      clearTimeout(fileTimer);
      fileTimer = setTimeout(() => refresh().catch(() => { /* réseau */ }), 200);
    }
  });

  await load();

  return () => {
    dead = true;
    clearTimeout(timer);
    clearTimeout(fileTimer);
    document.removeEventListener("keydown", onKey);
    if (rv) rv.destroy();
    if (wave) wave.destroy();
    offPlayer();
    offDb();
  };
}
