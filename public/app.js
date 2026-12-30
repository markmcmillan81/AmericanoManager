import {
  MIN_PLAYERS, MAX_PLAYERS, validateSetup, recommendedRounds, fairStops, cycleInfo, buildInitialRounds,
  matchDone, roundDone, sittingOut, standings, nextMexicanoRound, meetings, winnersOf, careerStats, shuffle,
  headToHead, partnerships, ratingsBefore, expectedScore, matchPct, ptsPct, outRounds, isOut, fullyOut, partialOut, noShows, matchExcluded, roundsLabel,
} from "./scheduler.js";

const APP_VERSION = "30 Dec 19:58"; // bump on every release so phones can show which version they're running

// ============ state ============
const $app = document.getElementById("app");
const $modal = document.getElementById("modal-root");
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const S = {
  adminKey: LS.get("pm.adminKey", ""),
  tournaments: LS.get("pm.cache", []),
  pending: LS.get("pm.pending", {}), // edits not yet saved to the server, keyed by id
  history: [], // tournaments imported from the old app (public/history.json, read-only)
  loaded: false,
  serverOk: null,
  draft: null,
  swapSel: null,
  statsSort: LS.get("pm.statsSort", { key: "trnWin", dir: -1 }),
  filters: Object.assign({ minTrn: 0, minMat: 0, exclude: [], only: [], period: "all", pairWith: [], minPair: 3, dropOpp: true }, LS.get("pm.filters", {})),
  pairSort: LS.get("pm.pairSort", { key: "ptsPct", dir: -1 }),
  openPick: null,
  h2h: LS.get("pm.h2h", { a: "", b: "" }),
};
const isAdmin = () => !!S.adminKey;

// ============ helpers ============
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const today = () => new Date().toISOString().slice(0, 10);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmtDate = (d) => { try { return new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }); } catch { return d; } };
const names = (t, slots) => slots.map((s) => esc(t.players[s])).join(" &amp; ");
const findT = (id) => S.tournaments.find((t) => t.id === id);
function toast(msg, ms = 2200) {
  const el = document.getElementById("toast");
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), ms);
}
function describe(t) {
  const fmt = t.format === "mexicano" ? "Mexicano" : "Americano";
  const tm = t.teams === "fixed" ? "fixed pairs" : "individual";
  const sc = t.scoring.unit === "games" ? `${t.scoring.target} games` : `${t.scoring.target} points`;
  return `${fmt} · ${tm} · ${sc} · ${t.players.length} players`;
}

// ============ server ============
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json", ...(S.adminKey ? { "x-admin-key": S.adminKey } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

// Merge live/server tournaments with the imported history, newest first.
function withHistory(list) {
  const ids = new Set(list.map((t) => t.id));
  return [...list.filter((t) => !t.imported), ...S.history.filter((t) => !ids.has(t.id))]
    .sort((x, y) => (y.date || "").localeCompare(x.date || "") || (y.createdAt || 0) - (x.createdAt || 0));
}

async function loadAll() {
  try {
    const list = await api("GET", "/api/tournaments");
    S.tournaments = withHistory(list);
    S.serverOk = true;
    LS.set("pm.cache", list);
  } catch {
    S.serverOk = false;
    S.tournaments = withHistory(S.tournaments);
  }
  // local edits that haven't reached the server win over the server copy
  for (const t of Object.values(S.pending)) upsertLocal(t);
  S.loaded = true;
  flushPending();
}

async function loadHistory() {
  try { S.history = ((await (await fetch("history.json", { cache: "no-cache" })).json()).tournaments || []).map((t) => ({ ...t, imported: true })); } catch { S.history = []; }
}

function upsertLocal(t) {
  const i = S.tournaments.findIndex((x) => x.id === t.id);
  if (i >= 0) S.tournaments[i] = t; else S.tournaments.unshift(t);
}

function saveT(t, quiet = false) {
  t.localUpdatedAt = Date.now();
  upsertLocal(t);
  S.pending[t.id] = t;
  LS.set("pm.pending", S.pending);
  LS.set("pm.cache", S.tournaments);
  if (quiet) updateSyncBadge(); else render();
  clearTimeout(saveT.timer);
  saveT.timer = setTimeout(flushPending, 400);
}

let flushing = false;
async function flushPending() {
  if (flushing || !isAdmin()) return;
  flushing = true;
  try {
    for (const [id, t] of Object.entries(S.pending)) {
      try {
        await api("PUT", `/api/tournaments/${id}`, t);
        if (S.pending[id] === t) delete S.pending[id];
        S.serverOk = true;
      } catch (e) {
        S.serverOk = false;
        if (e.status === 401) toast("Admin password rejected — log in again");
        break;
      }
    }
    LS.set("pm.pending", S.pending);
  } finally {
    flushing = false;
    updateSyncBadge();
  }
}
setInterval(() => { if (Object.keys(S.pending).length) flushPending(); }, 15000);
window.addEventListener("online", flushPending);

function syncText(id) {
  if (S.pending[id]) return S.serverOk === false ? `<span class="sync bad">Not saved online yet — will retry</span>` : `<span class="sync muted">Saving…</span>`;
  return `<span class="sync muted">Saved ✓</span>`;
}
function updateSyncBadge() {
  const el = document.querySelector("[data-sync]");
  if (el) el.innerHTML = syncText(el.dataset.sync);
}

// ============ router ============
function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [page, id] = h.split("/");
  return { page: page || "home", id };
}
let refreshTimer = null;
function render() {
  const { page, id } = route();
  document.getElementById("organiser-btn").classList.toggle("on", isAdmin());
  document.getElementById("organiser-btn").innerHTML = isAdmin() ? "Admin<br>logged in ✓" : "Admin<br>login";
  clearInterval(refreshTimer);
  document.body.classList.remove("has-tabbar");
  if (page === "new") return renderSetup();
  if (page === "t") return renderTournament(id);
  if (page === "stats") return id === "h2h" ? renderH2H() : id === "pairs" ? renderPairs() : id === "top" ? renderTop() : renderStats();
  if (page === "about") return renderAbout();
  if (page === "live") return renderList("live");
  if (page === "results") return renderList("results");
  return renderHome();
}
// In-app navigation history, so "Back" returns to wherever you came from.
const norm = (h) => h || "#/";
const navStack = [norm(location.hash)];
let replaceNav = false;
window.addEventListener("hashchange", () => {
  const h = norm(location.hash);
  if (replaceNav) { navStack[navStack.length - 1] = h; replaceNav = false; }
  else if (navStack.length > 1 && navStack[navStack.length - 2] === h) navStack.pop();
  else navStack.push(h);
  S.topF = null; S.openPick = null; // Top & bottom 5 always opens on its standard view
  S.swapSel = null; render(); window.scrollTo(0, 0);
});
const backBar = (parent) => `<button class="backbtn" data-act="back" data-parent="${parent}">← Back</button>`;

// ============ home ============
function renderHome() {
  const live = S.tournaments.filter((t) => t.status === "live");
  const done = S.tournaments.filter((t) => t.status === "finished");
  // one live tournament: the button goes straight to it; several: to the list
  const liveHref = live.length === 1 ? `#/t/${live[0].id}` : "#/live";
  const liveSub = live.length === 0 ? "Nothing on right now"
    : live.length === 1 ? `${esc(live[0].name)} · ${fmtDate(live[0].date)}` : `${live.length} tournaments in progress`;
  const lastDone = done[0];
  $app.innerHTML = `
    ${S.serverOk === false ? `<p class="error">Can't reach the server — showing the last saved copy.</p>` : ""}
    <div class="hub">
      ${isAdmin() ? `<a class="hub-btn new" href="#/new"><span class="hub-title">+ New tournament</span><span class="hub-sub">Pick players, randomise slots, start</span></a>`
        : `<button class="hub-btn new" data-act="need-admin" data-msg="start a tournament"><span class="hub-title">+ New tournament</span><span class="hub-sub">Admin only</span></button>`}
      <a class="hub-btn" href="${liveHref}">
        <span class="hub-title">${live.length ? `<span class="dot"></span>` : ""}Live tournaments${live.length ? ` <span class="count">${live.length}</span>` : ""}</span>
        <span class="hub-sub">${liveSub}</span></a>
      <a class="hub-btn" href="#/results">
        <span class="hub-title">Previous results</span>
        <span class="hub-sub">${lastDone ? `Latest: ${esc(lastDone.name)} · ${fmtDate(lastDone.date)}${winnersOf(lastDone).length ? ` · 🏆 ${winnersOf(lastDone).map(esc).join(" &amp; ")}` : ""}` : "No previous results yet"}</span></a>
      <a class="hub-btn" href="#/stats">
        <span class="hub-title">Stats</span>
        <span class="hub-sub">Players, partnerships and head to head</span></a>
      <a class="hub-btn" href="#/about">
        <span class="hub-title">About the club</span>
        <span class="hub-sub">How it all started</span></a>
    </div>
    <p class="center small muted" style="margin-top:24px">Version ${APP_VERSION}</p>`;
  if (live.length) refreshTimer = setInterval(async () => { if (!Object.keys(S.pending).length) { await loadAll(); if (route().page === "home") renderHome(); } }, 20000);
}

function renderList(kind) {
  const live = kind === "live";
  const list = S.tournaments.filter((t) => t.status === (live ? "live" : "finished"));
  $app.innerHTML = `${backBar("#/")}
    <h1>${live ? "Live tournaments" : "Previous results"}</h1>
    ${list.length ? list.map(cardFor).join("") : `<div class="card"><p class="muted" style="margin:0">${live ? "No live tournaments right now." : "No previous results yet."}</p></div>`}`;
  if (live) refreshTimer = setInterval(async () => { if (!Object.keys(S.pending).length) { await loadAll(); if (route().page === "live") renderList("live"); } }, 20000);
}

function cardFor(t) {
  const table = t.rounds.some((r) => r.matches.some(matchDone)) ? standings(t) : [];
  const played = t.rounds.filter(roundDone).length;
  const lead = table[0];
  const winners = t.status === "finished" ? winnersOf(t) : [];
  return `<a class="card link ${t.status === "live" ? "live" : ""}" href="#/t/${t.id}">
    <div class="spread"><strong>${esc(t.name)}</strong>
      <span class="badge ${t.status === "live" ? "live" : "done"}">${t.status === "live" ? `Round ${Math.min(played + 1, t.totalRounds)}/${t.totalRounds}` : "Final"}</span></div>
    <div class="small muted">${fmtDate(t.date)} · ${describe(t)}</div>
    ${winners.length ? `<div style="margin-top:6px">🏆 <strong>${winners.map(esc).join(" &amp; ")}</strong> <span class="muted small">${lead.pf} pts</span></div>`
      : lead && lead.mat ? `<div style="margin-top:6px" class="small">Leading: <strong>${esc(lead.name)}</strong> (${lead.pf})</div>` : ""}
  </a>`;
}

// ============ about ============
function renderAbout() {
  $app.innerHTML = `${backBar("#/")}
    <h1>About the club</h1>
    <div class="card about">
      <p>It all started at a fireworks night in 2025, when Charlie rounded up eight dads for a game of padel. It didn't take long to realise we'd stumbled onto something worth keeping.</p>
      <p>These days we're a small community of dads from in and around the school, playing every Tuesday at 8:30am for 90 minutes, all year round (although the school holidays can make getting the numbers a bit of a challenge!).</p>
      <p>Mostly Americanos, with the odd shake-up of format, and the occasional social off the court too.</p>
    </div>`;
}

// ============ setup ============
function newDraft() {
  const last = S.tournaments[0];
  return {
    name: last?.name || "Weekly Padel",
    date: today(),
    format: last?.format || "americano",
    teams: last?.teams || "individual",
    unit: last?.scoring?.unit || "points",
    target: last?.scoring?.target || 24,
    fixedTotal: last?.scoring?.fixedTotal ?? true,
    players: [],
    rounds: null, // null = use recommended
  };
}

function knownPlayers() {
  const stats = careerStats(S.tournaments, []);
  return stats.sort((a, b) => b.trn - a.trn || a.name.localeCompare(b.name)).map((r) => r.name);
}

function renderSetup() {
  if (!isAdmin()) { $app.innerHTML = `${backBar("#/")}<div class="card"><p style="margin:0 0 12px">Log in as admin to start a tournament.</p><button class="btn primary" data-act="organiser">Admin login</button></div>`; return; }
  const d = (S.draft ||= newDraft());
  const n = d.players.length;
  const err = validateSetup({ players: d.players, teams: d.teams });
  const rec = n >= MIN_PLAYERS && !err ? recommendedRounds(n, d.teams) : null;
  const rounds = d.rounds ?? rec;
  const chosen = new Set(d.players.map((p) => p.toLowerCase()));
  const pool = knownPlayers().filter((p) => !chosen.has(p.toLowerCase()));
  const seg = (key, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-act="draft" data-k="${key}" data-v="${v}" class="${d[key] === v ? "on" : ""}">${l}</button>`).join("")}</div>`;

  let slotsHtml = "";
  d.players.forEach((p, i) => {
    if (d.teams === "fixed" && i % 2 === 0) slotsHtml += `<div class="team-label">Pair ${i / 2 + 1}</div>`;
    slotsHtml += `<div class="slot ${S.swapSel === i ? "sel" : ""}" data-act="slot" data-i="${i}">
      <span class="num">${i + 1}</span><span class="name">${esc(p)}</span>
      <button class="x" data-act="remove" data-i="${i}" aria-label="Remove">×</button></div>`;
  });

  let preview = "";
  if (!err && rounds) {
    const t = draftToTournament(d, rounds);
    const r1 = t.rounds[0];
    preview = `<div class="card"><h3>Round 1</h3>${r1.matches.map((m) => `<div class="small">Court ${m.court}: <strong>${names(t, m.a)}</strong> v <strong>${names(t, m.b)}</strong></div>`).join("")}
      ${sittingOut(t, r1).length ? `<div class="small muted">Sitting out: ${sittingOut(t, r1).map((s) => esc(t.players[s])).join(", ")}</div>` : ""}
      ${d.format === "mexicano" ? `<div class="small muted" style="margin-top:6px">Later rounds are drawn from the standings: on each court, 1st &amp; 4th play 2nd &amp; 3rd.</div>` : ""}</div>`;
  }

  const stops = !err ? fairStops(n, d.teams, 21).slice(0, 6) : [];
  const cyc = !err ? cycleInfo(n, d.teams).length : null;

  $app.innerHTML = `${backBar("#/")}
    <h1>New tournament</h1>
    <label class="field"><span>Name</span><input type="text" data-bind="name" value="${esc(d.name)}" /></label>
    <label class="field"><span>Date</span><input type="date" data-bind="date" value="${esc(d.date)}" /></label>
    <label class="field"><span>Format</span>${seg("format", [["americano", "Americano"], ["mexicano", "Mexicano"]])}</label>
    <label class="field"><span>Play as</span>${seg("teams", [["individual", "Individual (rotate partners)"], ["fixed", "Fixed pairs"]])}</label>
    <label class="field"><span>Scoring</span>${seg("unit", [["points", "Points"], ["games", "Games"]])}</label>
    <div class="row">
      <label class="field" style="margin:0"><span>${d.unit === "points" ? "Points per match" : "Games per match"}</span>
        <input type="number" min="1" max="99" inputmode="numeric" data-bind="target" value="${d.target}" /></label>
      <label class="row small" style="margin-top:18px"><input type="checkbox" data-bind="fixedTotal" ${d.fixedTotal ? "checked" : ""}/>
        Scores always add up to ${d.target} (enter one, the other fills in)</label>
    </div>

    <h2>Players <span class="muted small">${n}/${MAX_PLAYERS}</span></h2>
    <div class="row" style="flex-wrap:nowrap">
      <input type="text" id="new-player" placeholder="Add a name…" autocomplete="off" enterkeyhint="done" />
      <button class="btn" data-act="add-typed">Add</button>
    </div>
    ${pool.length ? `<div class="chips" style="margin-top:8px">${pool.map((p) => `<button class="chip" data-act="add" data-name="${esc(p)}">+ ${esc(p)}</button>`).join("")}</div>` : ""}

    ${n ? `<div class="spread" style="margin-top:16px"><h3 style="margin:0">Slots</h3>
      <button class="btn sm" data-act="randomise" ${n < 2 ? "disabled" : ""}>🔀 Randomise</button></div>
      <p class="small muted" style="margin:4px 0 8px">Tap one player, then another, to swap their slots.${d.teams === "fixed" ? " Slots 1&amp;2 are Pair 1, 3&amp;4 Pair 2, and so on." : ""}</p>
      <div class="slots">${slotsHtml}</div>` : ""}

    ${n >= MIN_PLAYERS ? `<label class="field"><span>Rounds</span>
      <input type="number" min="1" max="40" inputmode="numeric" data-bind="rounds" value="${rounds ?? ""}" /></label>
      ${!err ? `<p class="small muted">${d.format === "americano" ? `Full rotation: <strong>${cyc}</strong> rounds. ` : ""}${stops.length > 1 ? `Sit-outs are exactly even at ${stops.join(", ")} rounds.` : ""}</p>` : ""}` : ""}

    ${preview}
    ${err ? `<p class="error">${esc(err)}</p>` : ""}
    <button class="btn primary big" data-act="start" ${err || !rounds ? "disabled" : ""}>Start tournament</button>`;

  const inp = document.getElementById("new-player");
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") addPlayer(inp.value); });
}

function addPlayer(name) {
  const d = S.draft;
  name = (name || "").trim().replace(/\s+/g, " ");
  if (!name) return;
  if (d.players.length >= MAX_PLAYERS) return toast(`Maximum ${MAX_PLAYERS} players`);
  if (d.players.some((p) => p.toLowerCase() === name.toLowerCase())) return toast("Already added");
  d.players.push(name);
  renderSetup();
  document.getElementById("new-player")?.focus();
}

function draftToTournament(d, rounds) {
  const t = {
    id: uid(), name: d.name.trim() || "Padel", date: d.date || today(),
    format: d.format, teams: d.teams,
    scoring: { unit: d.unit, target: Math.max(1, +d.target || 24), fixedTotal: !!d.fixedTotal },
    players: [...d.players], totalRounds: rounds, status: "live", createdAt: Date.now(), rounds: [],
  };
  t.rounds = buildInitialRounds(t);
  return t;
}

// ============ tournament ============
function renderTournament(id) {
  const t = findT(id);
  document.body.classList.remove("has-tabbar");
  if (!t) { $app.innerHTML = S.loaded ? `<p>Tournament not found. <a href="#/">Home</a></p>` : `<p class="muted center">Loading…</p>`; return; }
  const canEdit = isAdmin() && t.status === "live";
  if (S.tTabFor !== id) { S.tTab = t.status === "live" ? "matches" : "standings"; S.tTabFor = id; }
  const tab = S.tTab;
  const last = t.rounds[t.rounds.length - 1];
  const needNext = t.format === "mexicano" && t.status === "live" && roundDone(last) && t.rounds.length < t.totalRounds;
  const allDone = t.rounds.length >= t.totalRounds && t.rounds.every(roundDone);
  const firstOpen = t.rounds.findIndex((r) => !roundDone(r));

  const scoreBox = (m, ri, mi, side) => {
    const v = side === "a" ? m.sa : m.sb;
    const has = Number.isFinite(v);
    if (canEdit) return `<input class="score-in ${has ? "set" : ""}" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" autocomplete="off"
      enterkeyhint="next" data-r="${ri}" data-m="${mi}" data-side="${side}" value="${has ? v : ""}" aria-label="Score">`;
    return `<button data-act="need-admin" data-msg="enter results" class="${has ? "set" : ""}" ${t.status === "live" ? "" : "disabled"}>${has ? v : "–"}</button>`;
  };
  const ratings = ratingsBefore(t, S.tournaments);
  const expBox = (e, side) => e ? `<span class="exp" title="Expected points (xP)" aria-label="Expected points ${e[side]}">${e[side]}</span>` : "";
  const anyExp = t.rounds.some((r, ri) => r.matches.some((m) => expectedScore(t, m, ri, ratings)));
  const roundsHtml = t.rounds.map((round, ri) => {
    const sit = sittingOut(t, round);
    return `<div class="round" id="r${ri}">
      <div class="round-head"><h3>Round ${ri + 1}</h3><span class="rstat">${roundStat(round, ri, firstOpen)}</span></div>
      ${round.matches.map((m, mi) => {
        const done = matchDone(m), e = expectedScore(t, m, ri, ratings);
        const aw = done && m.sa > m.sb, bw = done && m.sb > m.sa;
        return `<div class="match" id="m${ri}-${mi}"><div class="court">Court ${m.court}</div>
          <div class="side ${aw ? "win" : ""}">${sideNames(t, m.a, ri)}</div>
          <div class="score">${expBox(e, "a")}${scoreBox(m, ri, mi, "a")}${scoreBox(m, ri, mi, "b")}${expBox(e, "b")}</div>
          <div class="side b ${bw ? "win" : ""}">${sideNames(t, m.b, ri)}</div>
          ${matchExcluded(t, m, ri) ? `<div class="court" style="text-align:center">2 v 1 — not counted in the result</div>` : ""}</div>`;
      }).join("")}
      ${sit.length ? `<div class="sitting">Sitting out: ${sit.map((s) => esc(t.players[s])).join(", ")}</div>` : ""}
    </div>`;
  }).join("");

  const pending = t.format === "mexicano" && t.rounds.length < t.totalRounds
    ? `<p class="small muted">${t.totalRounds - t.rounds.length} more round(s) — drawn from the standings when the current round is finished.</p>` : "";

  $app.innerHTML = `${backBar(t.status === "live" ? "#/live" : "#/results")}
    <div class="spread"><h1>${esc(t.name)}</h1><span class="badge ${t.status === "live" ? "live" : "done"}">${t.status === "live" ? "Live" : "Final"}</span></div>
    <div class="small muted">${fmtDate(t.date)} · ${describe(t)}</div>
    ${isAdmin() ? `<div data-sync="${t.id}" style="margin-top:4px">${syncText(t.id)}</div>` : ""}

    <div id="pane-matches" ${tab === "matches" ? "" : "hidden"}>
      ${canEdit ? `<p class="small muted" style="margin:10px 0 0">Tap a score box and type. ${t.scoring.fixedTotal ? `The other side fills in automatically and` : `Then`} the cursor moves on to the next match. Tap ✓ to close the keypad.</p>` : ""}
      ${anyExp ? `<p class="small muted" style="margin:10px 0 0">Small grey numbers are <strong>xP</strong> (expected points), from everyone's results before this tournament. New players count as 50%.</p>` : ""}
      ${roundsHtml}
      ${needNext && isAdmin() ? `<button class="btn primary big" data-act="next-round" data-id="${t.id}">Draw round ${t.rounds.length + 1}</button>` : ""}
      ${pending}
      ${t.imported ? `<p class="small muted" style="margin-top:20px">Imported from the old app${t.oldTitle && t.oldTitle !== "Tournament" ? ` (originally “${esc(t.oldTitle)}”)` : ""}.</p>` : ""}
      ${isAdmin() && !t.imported ? `<h2>Admin</h2><div class="admin-grid">
        ${t.status === "live" ? `<button class="btn ${allDone ? "primary" : "ghost"}" data-act="finish" data-id="${t.id}">Finish &amp; save</button>
          <button class="btn ghost" data-act="add-round" data-id="${t.id}">+ Add round</button>
          <button class="btn ghost" data-act="swap-open" data-id="${t.id}">Change player</button>
          <button class="btn ghost" data-act="rm-open" data-id="${t.id}">Remove player</button>`
          : `<button class="btn ghost" data-act="reopen" data-id="${t.id}">Reopen scores</button>`}
        <button class="btn danger ${t.status === "live" ? "wide" : ""}" data-act="delete" data-id="${t.id}">Delete tournament</button></div>` : ""}
      <p class="small muted" style="margin-top:20px">Share this page: <a href="${location.href}">${esc(location.href)}</a></p>
    </div>
    <div id="pane-standings" ${tab === "standings" ? "" : "hidden"}>${standingsPane(t)}</div>
    <nav class="tabbar"><button data-act="ttab" data-v="matches" class="${tab === "matches" ? "on" : ""}">Matches</button>
      <button data-act="ttab" data-v="standings" class="${tab === "standings" ? "on" : ""}">Standings</button></nav>`;
  document.body.classList.add("has-tabbar");

  if (t.status === "live" && !isAdmin()) {
    refreshTimer = setInterval(async () => { await loadAll(); if (route().id === id) renderTournament(id); }, 15000);
  }
}

const roundStat = (round, ri, firstOpen) => roundDone(round) ? `<span class="small muted">✓</span>` : ri === firstOpen ? `<span class="badge live">Now</span>` : "";

function standingsPane(t) {
  const winners = t.status === "finished" ? winnersOf(t) : [];
  const { P, O } = meetings(t);
  const short = t.players.map((p) => esc(p.split(" ")[0].slice(0, 6)));
  const matrix = `<div class="table-wrap"><table class="matrix"><tr><th></th>${short.map((s) => `<th>${s}</th>`).join("")}</tr>
    ${t.players.map((p, i) => `<tr><th class="l">${esc(p)}</th>${t.players.map((_, j) => i === j ? `<td class="self"></td>`
      : `<td class="${P[i][j] > 1 || O[i][j] > 3 ? "hot" : ""}">${P[i][j]}/${O[i][j]}</td>`).join("")}</tr>`).join("")}
    </table></div><p class="small muted">Each cell: times as partners / times as opponents (including rounds not yet played).</p>`;
  return `${winners.length ? `<div class="card" style="text-align:center;font-size:18px;margin-top:14px">🏆 <strong>${winners.map(esc).join(" &amp; ")}</strong></div>` : ""}
    <h2>Standings</h2>${standingsTable(standings(t), t)}
    ${outNotes(t)}
    <details style="margin-top:18px"><summary>Who played with / against whom</summary>${matrix}</details>`;
}

// ============ change player ============
// Swap one player for another in a live tournament. The newcomer takes over the
// leaver's slot, so the rotation is unchanged.
function drawSwap() {
  const t = findT(S.swap.id);
  const out = S.swap.out;
  const scored = out == null ? 0 : t.rounds.flatMap((r) => r.matches).filter((m) => matchDone(m) && [...m.a, ...m.b].includes(out)).length;
  const inT = new Set(t.players.map((p) => p.toLowerCase()));
  const pool = knownPlayers().filter((p) => !inT.has(p.toLowerCase()));
  $modal.innerHTML = `<div class="modal-bg" data-act="pad-close-bg"><div class="modal">
    <div class="spread"><h3 style="margin:0">Change player</h3><button class="btn sm ghost" data-act="pad-close">Cancel</button></div>
    <p class="small muted" style="margin:10px 0 6px">1. Who's dropping out?</p>
    <div class="chips">${t.players.map((p, i) => `<button class="chip ${out === i ? "on" : ""}" data-act="swap-out" data-i="${i}">${esc(p)}</button>`).join("")}</div>
    ${out == null ? "" : `
      ${scored ? `<p class="small" style="color:var(--accent);margin:10px 0 0">${esc(t.players[out])} already has ${scored} scored match${scored > 1 ? "es" : ""}. Those will count for the new player.</p>` : ""}
      <p class="small muted" style="margin:12px 0 6px">2. Who's coming in? They take ${esc(t.players[out])}'s place in every match.</p>
      <div class="row" style="flex-wrap:nowrap"><input type="text" id="swap-new" placeholder="New name…" autocomplete="off" />
        <button class="btn" data-act="swap-typed">Swap</button></div>
      ${pool.length ? `<div class="chips" style="margin-top:8px">${pool.map((p) => `<button class="chip" data-act="swap-in" data-name="${esc(p)}">+ ${esc(p)}</button>`).join("")}</div>` : ""}`}
  </div></div>`;
}
function doSwap(name) {
  name = (name || "").trim().replace(/\s+/g, " ");
  const t = findT(S.swap.id);
  if (!name || S.swap.out == null) return;
  if (t.players.some((p) => p.toLowerCase() === name.toLowerCase())) return toast(`${name} is already playing`);
  const old = t.players[S.swap.out];
  t.players[S.swap.out] = name;
  S.swap = null; $modal.innerHTML = "";
  toast(`${name} in for ${old}`);
  saveT(t);
}

// ============ inline score entry ============
// Typing a score fills the other side (when scores add up to the target), saves,
// and moves the cursor to the next match — no pop-up, the list stays in view.
function scoreInputs() { return [...document.querySelectorAll("input.score-in")]; }
function commitScore(input, final) {
  const t = findT(route().id);
  if (!t) return;
  const ri = +input.dataset.r, mi = +input.dataset.m, side = input.dataset.side;
  const m = t.rounds[ri]?.matches[mi];
  if (!m) return;
  const { target, fixedTotal } = t.scoring;
  const raw = input.value.replace(/\D/g, "");
  if (raw !== input.value) input.value = raw;
  const other = input.closest(".score").querySelector(`input[data-side="${side === "a" ? "b" : "a"}"]`);
  if (raw === "") {
    if (!final) return;
    m[side === "a" ? "sa" : "sb"] = null;
    if (fixedTotal) { m[side === "a" ? "sb" : "sa"] = null; if (other) other.value = ""; }
    afterScore(t, ri, input, other, false);
    return;
  }
  const v = parseInt(raw, 10);
  const max = fixedTotal ? target : 99;
  const complete = raw.length >= 2 || v * 10 > max || v === 0;
  if (!complete && !final) return; // e.g. "1" might become 10–19: wait for the next digit
  if (v > max) { toast(`Max ${max}`); input.value = ""; return; }
  m[side === "a" ? "sa" : "sb"] = v;
  if (fixedTotal) { const o = target - v; m[side === "a" ? "sb" : "sa"] = o; if (other) other.value = o; }
  afterScore(t, ri, input, other, !final);
}
function afterScore(t, ri, input, other, advance) {
  input.classList.toggle("set", input.value !== "");
  if (other) other.classList.toggle("set", other.value !== "");
  // Mexicano: finishing the last round draws the next one (needs a full redraw)
  if (t.format === "mexicano" && ri === t.rounds.length - 1 && roundDone(t.rounds[ri]) && t.rounds.length < t.totalRounds) {
    t.rounds.push(nextMexicanoRound(t));
    saveT(t);
    toast(`Round ${t.rounds.length} drawn from the standings`);
    if (advance) document.querySelector(`input.score-in[data-r="${ri + 1}"]`)?.focus();
    return;
  }
  saveT(t, true);
  refreshLiveBits(t);
  if (!advance) return;
  // next box: the other side if it's still empty, otherwise the next unscored match
  const list = scoreInputs();
  let next = other && other.value === "" ? other : null;
  if (!next) {
    const i = list.indexOf(input);
    next = list.slice(i + 1).find((x) => x.dataset.side === "a" && x.value === "") || list.slice(i + 1).find((x) => x.value === "");
  }
  if (next) { next.focus(); next.closest(".match")?.scrollIntoView({ block: "center", behavior: "smooth" }); }
  else input.blur();
}
// Update winner highlights, round ticks and the standings pane without redrawing the inputs
function refreshLiveBits(t) {
  t.rounds.forEach((round, ri) => round.matches.forEach((m, mi) => {
    const el = document.getElementById(`m${ri}-${mi}`);
    if (!el) return;
    const done = matchDone(m);
    const sides = el.querySelectorAll(".side");
    sides[0].classList.toggle("win", done && m.sa > m.sb);
    sides[1].classList.toggle("win", done && m.sb > m.sa);
  }));
  const firstOpen = t.rounds.findIndex((r) => !roundDone(r));
  t.rounds.forEach((round, ri) => {
    const st = document.querySelector(`#r${ri} .rstat`);
    if (st) st.innerHTML = roundStat(round, ri, firstOpen);
  });
  const pane = document.getElementById("pane-standings");
  if (pane) pane.innerHTML = standingsPane(t);
}
document.addEventListener("input", (e) => { if (e.target.classList?.contains("score-in")) commitScore(e.target, false); }, true);
document.addEventListener("focusout", (e) => { if (e.target.classList?.contains("score-in")) commitScore(e.target, true); document.body.classList.remove("typing"); });
document.addEventListener("focusin", (e) => { if (e.target.classList?.contains("score-in")) { document.body.classList.add("typing"); e.target.select?.(); } });
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.classList?.contains("score-in")) { e.preventDefault(); commitScore(e.target, true); const l = scoreInputs(); const i = l.indexOf(e.target); (l[i + 1] || e.target).focus(); if (!l[i + 1]) e.target.blur(); }
});

function sideNames(t, side, ri) {
  const playing = side.filter((x) => !isOut(t, x, ri));
  return side.map((x) => isOut(t, x, ri) ? `<s class="outname">${esc(t.players[x])}</s>`
    : esc(t.players[x])).join("<br>");
}
// Footnotes for removed players, plus the admin switch for counting 2 v 1 matches
function outNotes(t) {
  if (!t.out || !Object.keys(t.out).length) return "";
  const part = partialOut(t), gone = noShows(t);
  const lines = [
    ...part.map((s) => `<div><span class="outrow">${esc(t.players[s])}*</span> missed ${roundsLabel(outRounds(t, s))}${outRounds(t, s).length > 1 ? "" : ""}.</div>`),
    ...gone.map((s) => `<div>${esc(t.players[s])} didn't play (removed from every round); their partners played solo.</div>`),
  ];
  let sw = "";
  if (part.length) {
    const ex = t.solo2v1 === "exclude";
    sw = isAdmin()
      ? `<div class="card" style="margin-top:10px"><div class="small" style="margin-bottom:8px">2 v 1 matches in the rounds ${part.map((s) => esc(t.players[s])).join(" &amp; ")} missed:</div>
          <div class="seg"><button data-act="solo-mode" data-id="${t.id}" data-v="include" class="${ex ? "" : "on"}">Count</button>
          <button data-act="solo-mode" data-id="${t.id}" data-v="exclude" class="${ex ? "on" : ""}">Don't count</button></div></div>`
      : `<div class="small muted" style="margin-top:6px">${ex ? "The 2 v 1 matches in those rounds don't count towards the result." : "The 2 v 1 matches in those rounds count towards the result."}</div>`;
  }
  return `<div class="footnote small muted">${lines.join("")}</div>${sw}`;
}

// ============ remove player (no-show / injury / sitting out) ============
function drawRemove() {
  const t = findT(S.rm.id);
  const n = Math.max(t.totalRounds, t.rounds.length);
  const s = S.rm.slot, sel = S.rm.rounds;
  const summary = s == null ? "" : !sel.size ? `${esc(t.players[s])} plays every round.`
    : sel.size === n ? `${esc(t.players[s])} is out of every round: a no-show. Their partners play solo and they won't appear in the table.`
    : `${esc(t.players[s])} misses ${roundsLabel([...sel])}. Their partner plays solo in those rounds.`;
  $modal.innerHTML = `<div class="modal-bg" data-act="pad-close-bg"><div class="modal">
    <div class="spread"><h3 style="margin:0">Remove player</h3><button class="btn sm ghost" data-act="pad-close">Cancel</button></div>
    <p class="small muted" style="margin:10px 0 6px">1. Who?</p>
    <div class="chips">${t.players.map((p, i) => `<button class="chip ${s === i ? "on" : ""} ${outRounds(t, i).length ? "outchip" : ""}" data-act="rm-who" data-i="${i}">${esc(p)}</button>`).join("")}</div>
    ${s == null ? "" : `
      <p class="small muted" style="margin:14px 0 6px">2. Which rounds do they miss?</p>
      <div class="row" style="margin-bottom:8px"><button class="btn sm" data-act="rm-all">All rounds</button>
        <label class="row small">From round <select data-act="rm-from" style="width:auto;padding:6px 8px"><option value="">–</option>${Array.from({ length: n }, (_, i) => `<option value="${i}">${i + 1}</option>`).join("")}</select> onwards</label>
        <button class="btn sm ghost" data-act="rm-none">None</button></div>
      <div class="chips">${Array.from({ length: n }, (_, i) => `<button class="chip ${sel.has(i) ? "on" : ""}" data-act="rm-round" data-i="${i}">R${i + 1}</button>`).join("")}</div>
      <p class="small" style="margin:12px 0">${summary}</p>
      <button class="btn primary big" data-act="rm-save">Save</button>`}
  </div></div>`;
}

function standingsTable(table, t) {
  const showSat = table.some((r) => r.sat);
  return `<div class="table-wrap"><table>
    <tr><th class="l">#</th><th class="l">${t.teams === "fixed" ? "Pair" : "Player"}</th><th>Pts</th><th>M</th><th>W</th><th>D</th><th>L</th><th>Diff</th>${showSat ? "<th>Sat</th>" : ""}</tr>
    ${table.map((r) => `<tr class="${r.pos === 1 && r.mat ? "top1" : ""}"><td class="l">${r.pos}</td><td class="name l ${r.partial ? "outrow" : ""}">${esc(r.name)}${r.partial ? "*" : ""}</td>
      <td><strong>${r.pf}</strong></td><td>${r.mat}</td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td>${r.pf - r.pa > 0 ? "+" : ""}${r.pf - r.pa}</td>${showSat ? `<td>${r.sat}</td>` : ""}</tr>`).join("")}
  </table></div>`;
}

let pad = null;

// ============ stats ============
const PERIODS = [["all", "All time"], ["year", "This year"], ["3m", "Last 3 months"]];
function periodFrom(p) {
  const d = new Date();
  if (p === "year") return `${d.getFullYear()}-01-01`;
  if (p === "3m") { d.setMonth(d.getMonth() - 3); return d.toISOString().slice(0, 10); }
  return null;
}
const saveFilters = () => LS.set("pm.filters", S.filters);
function statsTabs(which) {
  return `<div class="seg" style="margin:4px 0 14px"><button data-act="go" data-href="#/stats" class="${which === "table" ? "on" : ""}">Players</button>
    <button data-act="go" data-href="#/stats/pairs" class="${which === "pairs" ? "on" : ""}">Partnerships</button>
    <button data-act="go" data-href="#/stats/h2h" class="${which === "h2h" ? "on" : ""}">Head to head</button></div>`;
}
// Names that have played at least one match in the new app (for pickers)
function appPlayers() {
  return careerStats(S.tournaments.filter((t) => t.status === "finished"), []).filter((r) => r.mat)
    .sort((x, y) => y.mat - x.mat || x.name.localeCompare(y.name)).map((r) => r.name);
}

// One compact line per player filter; names only appear when that line is opened
function pickLine({ kind, label, list, none, add, remove, hint, pool, extra = "" }) {
  const open = S.openPick === kind;
  return `<div class="fline ${open ? "open" : ""}">
      <button class="fline-head" data-act="f-open" data-k="${kind}">
        <span class="fline-label">${label}</span>
        <span class="fline-val">${list.length ? list.map(esc).join(", ") : `<span class="muted">${none}</span>`}</span>
        <span class="fline-chev">${open ? "▲" : "▼"}</span></button>
      ${open ? `<div class="fline-body">
        ${list.length ? `<div class="chips" style="margin-bottom:8px">${list.map((n) => `<button class="chip on" data-act="${remove}" data-name="${esc(n)}">✕ ${esc(n)}</button>`).join("")}</div>` : ""}
        <div class="chips">${pool.map((n) => `<button class="chip" data-act="${add}" data-name="${esc(n)}">+ ${esc(n)}</button>`).join("")}</div>
        <p class="small muted" style="margin:8px 0 0">${hint}</p>
        ${extra}
        <button class="btn sm" data-act="f-open" data-k="${kind}" style="margin-top:8px">Done</button></div>` : ""}
    </div>`;
}
const periodLine = () => `<div class="fline"><label class="fline-head static">
        <span class="fline-label">Period</span>
        <select data-act="f-period-sel" class="fline-select">${PERIODS.map(([v, l]) => `<option value="${v}" ${curF().period === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>`;
// Filter taps redraw whichever table is showing
const redrawStats = () => route().id === "pairs" ? renderPairs() : route().id === "top" ? renderTop() : renderStats();
// Top & bottom 5 has its own filters, which aren't remembered between visits
const topDefaults = () => ({ exclude: [], period: "all", pairWith: [], minPair: 4, dropOpp: true, rank: "vsUsual", open: false });
const curF = () => route().id === "top" ? (S.topF ||= topDefaults()) : S.filters;

function renderStats() {
  const F = S.filters;
  const finished = S.tournaments.filter((t) => t.status === "finished");
  F.only ||= [];
  const matchFilters = F.exclude.length > 0 || F.only.length > 0 || F.period !== "all"; // old-app totals have no match detail
  const excludeSet = new Set(F.exclude.map((n) => n.toLowerCase()));
  const onlySet = new Set(F.only.map((n) => n.toLowerCase()));
  let rows = careerStats(finished, [], { exclude: excludeSet, only: onlySet, from: periodFrom(F.period) })
    .filter((r) => !excludeSet.has(r.name.toLowerCase()))
    .map((r) => ({ ...r, diff: r.pf - r.pa, winPct: matchPct(r), ptsPct: ptsPct(r), avg: r.mat ? +(r.pf / r.mat).toFixed(1) : 0 }));
  const total = rows.filter((r) => r.mat).length;
  rows = rows.filter((r) => r.mat && r.trn >= F.minTrn);
  const { key, dir } = S.statsSort;
  rows.sort((a, b) => (typeof a[key] === "string" ? a[key].localeCompare(b[key]) * -dir : (a[key] - b[key]) * dir) || b.trnWin - a.trnWin || b.winPct - a.winPct);
  let cols = [["name", "Name"], ["trn", "Trn"], ["trnWin", "Trn win"], ["mat", "Mat"], ["winPct", "Match %"], ["ptsPct", "Pts %"], ["w", "W"], ["d", "D"], ["l", "L"], ["pf", "Pts+"], ["pa", "Pts−"], ["diff", "Diff"], ["avg", "Avg"]];
  if (excludeSet.size || onlySet.size) cols = cols.filter(([k]) => k !== "trnWin"); // tournament wins don't make sense with matches removed

  const nActive = (F.period !== "all") + (F.exclude.length > 0) + (F.only.length > 0) + (F.minTrn > 0);
  const pool = appPlayers().filter((p) => !excludeSet.has(p.toLowerCase()) && !onlySet.has(p.toLowerCase()));
  $app.innerHTML = `${backBar("#/")}
    <h1>Stats</h1>
    ${statsTabs("table")}
    <div class="filterbox">
      <div class="fline"><div class="fline-head static">
        <span class="fline-label">Min tournaments</span>
        <span class="fline-val stepper-inline">
          <button class="btn sm ghost" data-act="f-step" data-k="minTrn" data-d="-1" ${F.minTrn <= 0 ? "disabled" : ""}>−</button>
          <strong>${F.minTrn ? F.minTrn + "+" : "Any"}</strong>
          <button class="btn sm ghost" data-act="f-step" data-k="minTrn" data-d="1">+</button></span></div></div>
      ${periodLine()}
      ${pickLine({ kind: "only", label: "Matches with", list: F.only, none: "Anyone", add: "f-only", remove: "f-unonly", pool, hint: "Only matches these players were in, as partner or opponent, e.g. pick yourself." })}
      ${pickLine({ kind: "exclude", label: "Matches excluding", list: F.exclude, none: "No one", add: "f-ex", remove: "f-unex", pool, hint: "Every match these players were in is taken out and the table recalculated." })}
      ${nActive ? `<div class="fline"><button class="fline-head clear" data-act="f-clear">Clear all filters</button></div>` : ""}
    </div>
    ${rows.length ? `<div class="table-wrap"><table class="stats">
      <tr>${cols.map(([k, l]) => `<th class="${k === "name" ? "l " : ""}${k === key ? "sorted" : ""}" data-act="sort" data-k="${k}">${l}${k === key ? (dir < 0 ? " ↓" : " ↑") : ""}</th>`).join("")}</tr>
      ${rows.map((r) => `<tr><td class="name l">${esc(r.name)}</td>${cols.slice(1).map(([k]) => `<td>${k === "diff" && r[k] > 0 ? "+" : ""}${k === "ptsPct" ? r[k].toFixed(1) : r[k]}${k === "winPct" || k === "ptsPct" ? "%" : ""}</td>`).join("")}</tr>`).join("")}
    </table></div>
    ${rows.length < total ? `<p class="small muted">${total - rows.length} player(s) hidden by the minimum-tournaments filter.</p>` : ""}`
    : `<div class="card"><p class="muted" style="margin:0">No players match these filters yet.</p></div>`}
    <p class="small muted">Tap a column to sort. Match % = matches won (a draw counts as half). Pts % = share of all points played that you won. Avg = points per match.</p>
    <h2>Backup</h2>
    <div class="row"><button class="btn" data-act="export-json">Download everything (JSON)</button>
      <button class="btn" data-act="export-csv">Download all matches (CSV)</button></div>`;
}

const signed = (x) => (Math.abs(x) < 0.05 ? "0.0" : (x > 0 ? "+" : "−") + Math.abs(x).toFixed(1));
const low = (n) => n.toLowerCase();
function pairRows(F) {
  const excludeSet = new Set(F.exclude.map(low)), withSet = new Set(F.pairWith.map(low));
  return partnerships(S.tournaments, { exclude: excludeSet, dropOpponents: F.dropOpp, from: periodFrom(F.period) })
    .filter((r) => !withSet.size || r.players.some((n) => withSet.has(low(n))))
    .map((r) => {
      // picked players come first, so the list is easy to scan
      const players = [...r.players].sort((x, y) => withSet.has(low(y)) - withSet.has(low(x)) || x.localeCompare(y));
      return { ...r, players, name: players.join(" & "), winPct: matchPct(r), ptsPct: ptsPct(r) };
    });
}
function pairFilterLines(F) {
  const taken = new Set([...F.exclude, ...F.pairWith].map(low));
  const pool = appPlayers().filter((p) => !taken.has(low(p)));
  return `<div class="fline"><div class="fline-head static">
        <span class="fline-label">Min matches</span>
        <span class="fline-val stepper-inline">
          <button class="btn sm ghost" data-act="f-minpair" data-v="${F.minPair - 1}" aria-label="Fewer" ${F.minPair <= 1 ? "disabled" : ""}>−</button>
          <strong>${F.minPair > 1 ? F.minPair + "+" : "All"}</strong>
          <button class="btn sm ghost" data-act="f-minpair" data-v="${F.minPair + 1}" aria-label="More">+</button></span></div></div>
      ${periodLine()}
      ${pickLine({ kind: "pairWith", label: "Pairs including", list: F.pairWith, none: "Anyone", add: "f-pw", remove: "f-unpw", pool, hint: "Only pairs with at least one of these players in them." })}
      ${pickLine({ kind: "exclude", label: "Excluding", list: F.exclude, none: "No one", add: "f-ex", remove: "f-unex", pool,
        hint: F.dropOpp ? "Every match these players were in is taken out, as partner or opponent." : "Only their own pairs are hidden. Matches against them still count.",
        extra: `<label class="check"><input type="checkbox" data-act="f-dropopp" ${F.dropOpp ? "checked" : ""}> Also drop matches against them</label>` })}`;
}
const pairViewTabs = (which) => `<div class="seg seg-sub"><button data-act="go" data-href="#/stats/pairs" class="${which === "pairs" ? "on" : ""}">Full table</button>
    <button data-act="go" data-href="#/stats/top" class="${which === "top" ? "on" : ""}">Top &amp; bottom 5</button></div>`;
const pairCell = (r, k) => k === "ptsPct" ? r[k].toFixed(1) + "%" : k === "winPct" ? r[k] + "%"
  : k === "vsUsual" ? (r[k] == null ? "–" : `<span class="${r[k] >= 0.05 ? "vs-up" : r[k] <= -0.05 ? "vs-down" : ""}">${signed(r[k])}</span>`) : r[k];

function renderPairs() {
  const F = S.filters;
  const all = pairRows(F);
  const rows = all.filter((r) => r.mat >= F.minPair);
  const hidden = all.length - rows.length;
  const { key, dir } = S.pairSort;
  rows.sort((a, b) => {
    if (key === "name") return a.name.localeCompare(b.name) * dir;
    if (a[key] == null || b[key] == null) return (a[key] == null) - (b[key] == null); // no figure: always last
    return (a[key] - b[key]) * dir || b.mat - a.mat || a.name.localeCompare(b.name);
  });
  const cols = [["name", "Pair"], ["mat", "Mat"], ["ptsPct", "Pts %"], ["vsUsual", "vs usual"], ["winPct", "Match %"], ["w", "W"], ["d", "D"], ["l", "L"], ["pf", "Pts+"], ["pa", "Pts−"]];
  const active = F.period !== "all" || F.exclude.length || F.pairWith.length || F.minPair !== 3 || !F.dropOpp;
  $app.innerHTML = `${backBar("#/")}
    <h1>Stats</h1>
    ${statsTabs("pairs")}
    ${pairViewTabs("pairs")}
    <div class="filterbox">
      ${pairFilterLines(F)}
      ${active ? `<div class="fline"><button class="fline-head clear" data-act="f-clear-pairs">Clear all filters</button></div>` : ""}
    </div>
    <p class="small muted">${rows.length} pair${rows.length === 1 ? "" : "s"}${hidden ? ` · ${hidden} hidden with fewer than ${F.minPair} matches <button class="linkbtn" data-act="f-minpair" data-v="1">Show all</button>` : ""}</p>
    ${rows.length ? `<div class="table-wrap"><table class="stats pairs">
      <tr>${cols.map(([k, l]) => `<th class="${k === "name" ? "l " : ""}${k === key ? "sorted" : ""}" data-act="sort-pairs" data-k="${k}">${l}${k === key ? (dir < 0 ? " ↓" : " ↑") : ""}</th>`).join("")}</tr>
      ${rows.map((r) => `<tr><td class="name l">${r.players.map(esc).join(" &amp; ")}</td>${cols.slice(1).map(([k]) => `<td>${pairCell(r, k)}</td>`).join("")}</tr>`).join("")}
    </table></div>` : `<div class="card"><p class="muted" style="margin:0">No pairs match these filters.</p></div>`}
    <p class="small muted">Tap a column to sort. Match % counts a draw as half. <strong>vs usual</strong> = the pair's Pts % compared with what all four players' own Pts % would predict. +3.0 means they win 3 more points in every 100 than expected. With only a few matches together it can swing a lot.</p>`;
}

const RANKS = [["vsUsual", "vs usual"], ["ptsPct", "Pts %"], ["winPct", "Match %"]];
function topData() {
  const F = curF(), k = F.rank;
  const rows = pairRows(F).filter((r) => r.mat >= F.minPair && r[k] != null);
  const best = [...rows].sort((a, b) => b[k] - a[k] || b.mat - a.mat || a.name.localeCompare(b.name));
  const worst = [...rows].sort((a, b) => a[k] - b[k] || b.mat - a.mat || a.name.localeCompare(b.name));
  let top, bottom;
  if (k === "vsUsual") { top = best.filter((r) => r[k] >= 0.05).slice(0, 5); bottom = worst.filter((r) => r[k] <= -0.05).slice(0, 5); }
  else { // no pair in both halves, even on a short list
    top = best.slice(0, Math.min(5, Math.ceil(best.length / 2)));
    const used = new Set(top); bottom = worst.filter((r) => !used.has(r)).slice(0, 5);
  }
  const label = RANKS.find(([v]) => v === k)[1];
  const about = [PERIODS.find(([v]) => v === F.period)[1], F.minPair > 1 ? `pairs with ${F.minPair}+ matches together` : "every pair"];
  if (F.pairWith.length) about.push(`pairs including ${F.pairWith.join(" or ")}`);
  if (F.exclude.length) about.push(`excluding ${F.exclude.join(", ")}`);
  return {
    top, bottom, about: about.join(" · "),
    title: k === "vsUsual" ? "Partnerships vs expectation" : `Partnerships by ${label}`,
    heads: k === "vsUsual" ? ["Furthest above expectation", "Furthest below expectation"] : [`Highest ${label}`, `Lowest ${label}`],
    cols: [["mat", "Mat"], k === "winPct" ? ["winPct", "Match %"] : ["ptsPct", "Pts %"], ["vsUsual", "vs usual"]],
    key: k,
    note: "vs usual = points won per 100, compared with what all four players' own records would predict. Small numbers of matches, so expect plenty of randomness.",
  };
}
function renderTop() {
  const F = curF(), D = topData();
  const table = (rows, head) => `<h3 class="top-head">${head}</h3>${rows.length ? `<div class="table-wrap"><table class="stats pairs top5">
      <tr><th class="l">Pair</th>${D.cols.map(([k, l]) => `<th class="${k === D.key ? "sorted" : ""}">${l}</th>`).join("")}</tr>
      ${rows.map((r) => `<tr><td class="name l">${r.players.map(esc).join(" &amp; ")}</td>${D.cols.map(([k]) => `<td>${pairCell(r, k)}</td>`).join("")}</tr>`).join("")}
    </table></div>` : `<div class="card"><p class="muted" style="margin:0">No pairs here with these filters.</p></div>`}`;
  const changed = F.period !== "all" || F.exclude.length || F.pairWith.length || F.minPair !== 4 || !F.dropOpp || F.rank !== "vsUsual";
  shareIcon(); // load it now so sharing is instant
  $app.innerHTML = `${backBar("#/")}
    <h1>Stats</h1>
    ${statsTabs("pairs")}
    ${pairViewTabs("top")}
    <div class="filterbox">
      <div class="fline"><button class="fline-head" data-act="top-filter" aria-expanded="${F.open}">
        <span class="fline-label">Filter</span><span class="fline-val">${changed ? "On" : `<span class="muted">Standard view</span>`}</span>
        <span class="fline-chev">${F.open ? "▲" : "▼"}</span></button></div>
      ${F.open ? `<div class="fline"><label class="fline-head static"><span class="fline-label">Rank by</span>
        <select data-act="top-rank" class="fline-select">${RANKS.map(([v, l]) => `<option value="${v}" ${F.rank === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
      ${pairFilterLines(F)}` : ""}
      ${changed ? `<div class="fline"><button class="fline-head clear" data-act="top-reset">Back to standard view</button></div>` : ""}
    </div>
    <div class="spread"><h2 style="margin:6px 0 0">${D.title}</h2>${D.top.length + D.bottom.length ? `<button class="btn sm" data-act="top-share">Share</button>` : ""}</div>
    <p class="small muted" style="margin:2px 0 0">${esc(D.about)}</p>
    ${table(D.top, D.heads[0])}${table(D.bottom, D.heads[1])}
    <p class="small muted">${D.note}</p>`;
}
let iconImg = null;
const shareIcon = () => iconImg ||= new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => { iconImg = null; ok(null); }; i.src = "icons/icon-192.png"; });
// Draws the page as a picture, ready to drop into a group chat
async function topImage() {
  const D = topData(), icon = await shareIcon();
  const W = 432, X = 16, R = W - 16, scale = 3, face = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const cv = document.createElement("canvas"), g = cv.getContext("2d");
  const font = (size, weight = 400) => { g.font = `${weight} ${size}px ${face}`; };
  const wrap = (text, size) => { font(size); const out = [""]; for (const w of text.split(" ")) { const next = (out[out.length - 1] + " " + w).trim(); if (g.measureText(next).width > R - X && out[out.length - 1]) out.push(w); else out[out.length - 1] = next; } return out; };
  const about = wrap(D.about, 14), note = wrap(D.note, 12.5);
  const halves = [[D.top, D.heads[0]], [D.bottom, D.heads[1]]].filter(([rows]) => rows.length);
  const H = 86 + 52 + about.length * 20 + halves.reduce((h, [rows]) => h + 34 + 38 + rows.length * 42 + 18, 0) + note.length * 18 + 20;
  cv.width = W * scale; cv.height = H * scale; g.scale(scale, scale); g.textBaseline = "middle";
  const text = (s, x, y, size, weight, color, align = "left") => { font(size, weight); g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y); };
  const box = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  g.fillStyle = "#0a0a0a"; g.fillRect(0, 0, W, H); g.fillStyle = "#000"; g.fillRect(0, 0, W, 84); g.fillStyle = "#fdd418"; g.fillRect(0, 84, W, 2);
  if (icon) { g.save(); box(X, 16, 52, 52, 12); g.clip(); g.drawImage(icon, X, 16, 52, 52); g.restore(); }
  text("Charlie's Club", icon ? 80 : X, 34, 21, 700, "#f4f4f4"); text("Est. 2025", icon ? 80 : X, 56, 13, 600, "#fdd418");
  let y = 86 + 28; text(D.title, X, y, 23, 700, "#f4f4f4"); y += 24;
  for (const l of about) { text(l, X, y + 2, 14, 400, "#9b9b9b"); y += 20; }
  const cx = [246, 326, R - 12];
  for (const [rows, head] of halves) {
    y += 34; text(head, X, y - 14, 16, 700, "#f4f4f4");
    const h = 38 + rows.length * 42; box(X, y, R - X, h, 14); g.fillStyle = "#161616"; g.fill(); g.strokeStyle = "#2c2c2c"; g.lineWidth = 1; g.stroke();
    text("PAIR", X + 12, y + 19, 11.5, 700, "#9b9b9b"); D.cols.forEach(([k, l], i) => text(l.toUpperCase(), cx[i], y + 19, 11.5, 700, k === D.key ? "#fdd418" : "#9b9b9b", "right"));
    rows.forEach((r, i) => {
      const ry = y + 38 + i * 42; g.fillStyle = "#2c2c2c"; g.fillRect(X, ry, R - X, 1);
      let size = 15; do font(size, 600); while (g.measureText(r.name).width > cx[0] - X - 40 && (size -= 0.5) > 9);
      text(r.name, X + 12, ry + 21, size, 600, "#f4f4f4");
      D.cols.forEach(([k], j) => { const v = r[k], vs = k === "vsUsual";
        text(k === "ptsPct" ? v.toFixed(1) + "%" : k === "winPct" ? v + "%" : vs ? (v == null ? "–" : signed(v)) : String(v), cx[j], ry + 21, 15, vs ? 700 : 400, vs && v >= 0.05 ? "#fdd418" : vs && v <= -0.05 ? "#8fb8ff" : "#f4f4f4", "right"); });
    });
    y += h + 18;
  }
  for (const l of note) { text(l, X, y + 9, 12.5, 400, "#9b9b9b"); y += 18; }
  return new Promise((ok) => cv.toBlob(ok, "image/png"));
}
async function shareTop() {
  const name = `charlies-club-partnerships-${today()}.png`;
  const blob = await topImage();
  if (!blob) return toast("Couldn't make the picture. Try a screenshot instead.");
  const file = new File([blob], name, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    try { return await navigator.share({ files: [file] }); } catch (err) { if (err.name === "AbortError") return; }
  }
  download(name, blob, "image/png");
}

function renderH2H() {
  const players = appPlayers();
  const finished = S.tournaments.filter((t) => t.status === "finished");
  let { a, b } = S.h2h;
  if (a && !players.includes(a)) a = "";
  if (b && (!players.includes(b) || b === a)) b = "";
  const opt = (sel, none) => `<option value="">${none}</option>` + players.map((p) => `<option ${p === sel ? "selected" : ""}>${esc(p)}</option>`).join("");
  const line = (r) => `${r.mat} played · ${r.w}W ${r.d}D ${r.l}L · <strong>${matchPct(r)}%</strong> matches · ${ptsPct(r).toFixed(1)}% pts`;
  const recent = (list, me) => list.map((m) => {
    const mine = m.a.includes(me) ? m.sa : m.sb, theirs = m.a.includes(me) ? m.sb : m.sa;
    const res = mine > theirs ? "W" : mine < theirs ? "L" : "D";
    return `<div class="recent"><span class="res res-${res}">${res}</span><span>${esc(m.a.join(" & "))} <strong>${m.sa}–${m.sb}</strong> ${esc(m.b.join(" & "))}</span><span class="muted small">${fmtDate(m.date).replace(/^\w+, /, "")}</span></div>`;
  }).join("");

  let body = "";
  if (!players.length) body = `<div class="card"><p class="muted" style="margin:0">Head to head builds up from results recorded in this app. Finish a tournament and it'll start filling in.</p></div>`;
  else if (!a) body = `<p class="muted">Pick a player to see their best partners and toughest opponents.</p>`;
  else {
    const h = headToHead(finished, a);
    if (b) {
      const o = h.others.find((x) => x.name.toLowerCase() === b.toLowerCase()) || { with: { mat: 0, w: 0, d: 0, l: 0, pf: 0, pa: 0, recent: [] }, against: { mat: 0, w: 0, d: 0, l: 0, pf: 0, pa: 0, recent: [] } };
      body = `
        <div class="card"><h3>${esc(a)} &amp; ${esc(b)} together</h3>
          ${o.with.mat ? `<p class="h2h-line">${line(o.with)}</p>${recent(o.with.recent, a)}` : `<p class="muted small" style="margin:0">Haven't partnered yet.</p>`}</div>
        <div class="card"><h3>${esc(a)} v ${esc(b)}</h3>
          ${o.against.mat ? `<p class="h2h-line">${esc(a)}: ${line(o.against)}</p>${recent(o.against.recent, a)}` : `<p class="muted small" style="margin:0">Haven't played against each other yet.</p>`}</div>`;
    } else {
      const rank = (kind) => h.others.filter((o) => o[kind].mat)
        .sort((x, y) => (y[kind].mat >= 3) - (x[kind].mat >= 3) || matchPct(y[kind]) - matchPct(x[kind]) || ptsPct(y[kind]) - ptsPct(x[kind]));
      const table = (kind, title, hint) => {
        const list = rank(kind);
        if (kind === "against") list.sort((x, y) => (y.against.mat >= 3) - (x.against.mat >= 3) || matchPct(x.against) - matchPct(y.against) || ptsPct(x.against) - ptsPct(y.against));
        return `<h2>${title}</h2><p class="small muted" style="margin-top:-4px">${hint}</p>
          ${list.length ? `<div class="table-wrap"><table class="stats"><tr><th class="l">Player</th><th>Mat</th><th>W-D-L</th><th>Match %</th><th>Pts %</th></tr>
          ${list.map((o) => { const r = o[kind]; return `<tr class="${r.mat < 3 ? "dim" : ""}" data-act="h2h-pick" data-name="${esc(o.name)}"><td class="name l">${esc(o.name)}</td><td>${r.mat}</td><td>${r.w}-${r.d}-${r.l}</td><td>${matchPct(r)}%</td><td>${ptsPct(r).toFixed(1)}%</td></tr>`; }).join("")}
          </table></div>` : `<p class="muted small">Nothing yet.</p>`}`;
      };
      body = `<div class="card"><h3>${esc(a)} overall</h3><p class="h2h-line" style="margin:0">${line(h.overall)}</p></div>
        ${table("with", "Best partners", "Your record when playing together. Fewer than 3 matches are greyed and listed last. Tap a name for the full head to head.")}
        ${table("against", "Toughest opponents", "Your record against them, hardest first.")}`;
    }
  }
  $app.innerHTML = `${backBar("#/")}
    <h1>Stats</h1>
    ${statsTabs("h2h")}
    <div class="h2h-pick">
      <label class="field"><span>Player</span><select data-act="h2h-a">${opt(a, "Choose…")}</select></label>
      <label class="field"><span>With / against</span><select data-act="h2h-b" ${a ? "" : "disabled"}>${opt(b, "Everyone")}</select></label>
    </div>
    ${body}
    <p class="small muted" style="margin-top:16px">Includes the 17 tournaments imported from the old app (Feb–Nov 2026) plus everything played in this app.</p>`;
}

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportCsv() {
  const lines = [["date", "tournament", "format", "round", "court", "team_a", "team_b", "score_a", "score_b"].join(",")];
  const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
  for (const t of S.tournaments) t.rounds.forEach((r, ri) => r.matches.forEach((m) => {
    if (!matchDone(m)) return;
    lines.push([t.date, q(t.name), t.format, ri + 1, m.court, q(m.a.map((s) => t.players[s]).join(" & ")), q(m.b.map((s) => t.players[s]).join(" & ")), m.sa, m.sb].join(","));
  }));
  download(`padel-matches-${today()}.csv`, lines.join("\n"), "text/csv");
}

// ============ organiser login ============
function openLogin() {
  $modal.innerHTML = `<div class="modal-bg" data-act="pad-close-bg"><div class="modal">
    <h3>${isAdmin() ? "Admin" : "Admin login"}</h3>
    ${isAdmin() ? `<p class="small">You're logged in on this device and can create and score tournaments.</p>
      <div class="row"><button class="btn danger" data-act="logout">Log out</button><button class="btn ghost" data-act="pad-close">Close</button></div>`
      : `<p class="small muted">Enter the admin password. Everyone else can view without it.</p>
      <input type="password" id="key-input" autocomplete="current-password" placeholder="Admin password" />
      <p class="error" id="key-err"></p>
      <div class="row"><button class="btn ghost" data-act="pad-close">Cancel</button><button class="btn primary" style="flex:1" data-act="login">Log in</button></div>`}
  </div></div>`;
  document.getElementById("key-input")?.focus();
}
async function login() {
  const key = document.getElementById("key-input").value.trim();
  if (!key) return;
  const prev = S.adminKey;
  S.adminKey = key;
  try {
    await api("GET", "/api/auth");
    LS.set("pm.adminKey", key);
    $modal.innerHTML = "";
    toast("Logged in as admin");
    flushPending();
    render();
  } catch (e) {
    S.adminKey = prev;
    document.getElementById("key-err").textContent = e.status === 401 ? "That key isn't right." : "Couldn't reach the server — check your connection.";
  }
}

// ============ events ============
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  const d = S.draft;
  switch (act) {
    case "organiser": return openLogin();
    case "need-admin":
      $modal.innerHTML = `<div class="modal-bg" data-act="pad-close-bg"><div class="modal">
        <h3>Admin only</h3><p>Log in as admin to ${esc(el.dataset.msg || "do that")}.</p>
        <div class="row"><button class="btn ghost" data-act="pad-close">Cancel</button>
        <button class="btn primary" style="flex:1" data-act="organiser">Admin login</button></div></div></div>`;
      return;
    case "login": return login();
    case "logout": S.adminKey = ""; LS.set("pm.adminKey", ""); $modal.innerHTML = ""; return render();
    case "draft": d[el.dataset.k] = el.dataset.v; if (el.dataset.k === "teams" || el.dataset.k === "format") d.rounds = null; S.swapSel = null; return renderSetup();
    case "add": return addPlayer(el.dataset.name);
    case "add-typed": return addPlayer(document.getElementById("new-player").value);
    case "remove": e.stopPropagation(); d.players.splice(+el.dataset.i, 1); S.swapSel = null; d.rounds = null; return renderSetup();
    case "slot": {
      const i = +el.dataset.i;
      if (S.swapSel == null) S.swapSel = i;
      else { if (S.swapSel !== i) [d.players[S.swapSel], d.players[i]] = [d.players[i], d.players[S.swapSel]]; S.swapSel = null; }
      return renderSetup();
    }
    case "randomise": d.players = shuffle(d.players); S.swapSel = null; return renderSetup();
    case "start": {
      const rounds = d.rounds ?? recommendedRounds(d.players.length, d.teams);
      const t = draftToTournament(d, rounds);
      S.draft = null;
      saveT(t);
      replaceNav = true;
      location.hash = `#/t/${t.id}`;
      return;
    }
    case "pad-close": pad = null; $modal.innerHTML = ""; return;
    case "swap-open": S.swap = { id: el.dataset.id, out: null }; return drawSwap();
    case "rm-open": S.rm = { id: el.dataset.id, slot: null, rounds: new Set() }; return drawRemove();
    case "rm-who": { const t = findT(S.rm.id); const i = +el.dataset.i; const cur = outRounds(t, i);
      S.rm.slot = i; S.rm.rounds = new Set(cur.length ? cur : Array.from({ length: Math.max(t.totalRounds, t.rounds.length) }, (_, k) => k)); return drawRemove(); }
    case "rm-round": { const i = +el.dataset.i; S.rm.rounds.has(i) ? S.rm.rounds.delete(i) : S.rm.rounds.add(i); return drawRemove(); }
    case "rm-all": { const t = findT(S.rm.id); S.rm.rounds = new Set(Array.from({ length: Math.max(t.totalRounds, t.rounds.length) }, (_, k) => k)); return drawRemove(); }
    case "rm-none": S.rm.rounds = new Set(); return drawRemove();
    case "rm-save": {
      const t = findT(S.rm.id); const s = S.rm.slot;
      t.out ||= {};
      if (S.rm.rounds.size) t.out[s] = [...S.rm.rounds].sort((x, y) => x - y); else delete t.out[s];
      if (!Object.keys(t.out).length) delete t.out;
      toast(S.rm.rounds.size ? `${t.players[s]} removed from ${roundsLabel(t.out[s])}` : `${t.players[s]} back in every round`);
      S.rm = null; $modal.innerHTML = ""; return saveT(t);
    }
    case "solo-mode": { const t = findT(el.dataset.id); t.solo2v1 = el.dataset.v; return saveT(t); }
    case "swap-out": S.swap.out = +el.dataset.i; return drawSwap();
    case "swap-in": return doSwap(el.dataset.name);
    case "swap-typed": return doSwap(document.getElementById("swap-new").value);
    case "ttab": S.tTab = el.dataset.v; document.getElementById("pane-matches").hidden = S.tTab !== "matches"; document.getElementById("pane-standings").hidden = S.tTab !== "standings";
      document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("on", b.dataset.v === S.tTab)); window.scrollTo(0, 0); return;
    case "pad-close-bg": if (e.target === el) { pad = null; $modal.innerHTML = ""; } return;
    case "next-round": { const t = findT(el.dataset.id); t.rounds.push(nextMexicanoRound(t)); return saveT(t); }
    case "add-round": {
      const t = findT(el.dataset.id);
      t.totalRounds++;
      // anyone out of the last round stays out of the new one (e.g. injured from R4 onwards)
      if (t.out) for (const s of Object.keys(t.out)) if (t.out[s].includes(t.totalRounds - 2)) t.out[s].push(t.totalRounds - 1);
      if (t.format === "americano") t.rounds = buildInitialRounds(t).map((r, i) => t.rounds[i] || r);
      else if (roundDone(t.rounds[t.rounds.length - 1])) t.rounds.push(nextMexicanoRound(t));
      toast(`Round ${t.totalRounds} added`);
      return saveT(t);
    }
    case "finish": {
      const t = findT(el.dataset.id);
      const open = t.rounds.flatMap((r) => r.matches).filter((m) => !matchDone(m)).length;
      if (open && !confirm(`${open} match(es) have no score. Finish anyway? Unscored matches won't count.`)) return;
      t.status = "finished"; t.finishedAt = Date.now(); S.tTab = "standings";
      if (open) t.rounds = t.rounds.map((r) => ({ matches: r.matches.filter(matchDone) })).filter((r) => r.matches.length);
      t.totalRounds = t.rounds.length;
      toast("Result saved 🏆");
      return saveT(t);
    }
    case "reopen": { const t = findT(el.dataset.id); t.status = "live"; return saveT(t); }
    case "delete": {
      const t = findT(el.dataset.id);
      if (!confirm(`Delete "${t.name}" (${fmtDate(t.date)})? This can't be undone.`)) return;
      try {
        await api("DELETE", `/api/tournaments/${t.id}`);
      } catch (err) { if (err.status !== 404) return toast("Couldn't delete — are you online?"); }
      delete S.pending[t.id]; LS.set("pm.pending", S.pending);
      S.tournaments = S.tournaments.filter((x) => x.id !== t.id); LS.set("pm.cache", S.tournaments);
      location.hash = "#/";
      return;
    }
    case "sort": {
      const k = el.dataset.k;
      S.statsSort = { key: k, dir: S.statsSort.key === k ? -S.statsSort.dir : (k === "name" ? 1 : -1) };
      LS.set("pm.statsSort", S.statsSort);
      return renderStats();
    }
    case "sort-pairs": {
      const k = el.dataset.k;
      S.pairSort = { key: k, dir: S.pairSort.key === k ? -S.pairSort.dir : (k === "name" ? 1 : -1) };
      LS.set("pm.pairSort", S.pairSort);
      return renderPairs();
    }
    case "go": replaceNav = true; location.hash = el.dataset.href; return;
    case "back": {
      const target = navStack.length > 1 ? navStack[navStack.length - 2] : el.dataset.parent;
      if (navStack.length <= 1) { replaceNav = true; navStack[0] = target; }
      location.hash = target; return;
    }
    case "f-open": S.openPick = S.openPick === el.dataset.k ? null : el.dataset.k; return redrawStats();
    case "top-filter": { const F = curF(); F.open = !F.open; S.openPick = null; return renderTop(); }
    case "top-reset": S.topF = null; S.openPick = null; return renderTop();
    case "top-share": return shareTop();
    case "f-pw": curF().pairWith = [...curF().pairWith, el.dataset.name]; saveFilters(); return redrawStats();
    case "f-unpw": curF().pairWith = curF().pairWith.filter((n) => n !== el.dataset.name); saveFilters(); return redrawStats();
    case "f-minpair": curF().minPair = Math.max(1, +el.dataset.v); saveFilters(); return redrawStats();
    case "f-clear-pairs": Object.assign(S.filters, { exclude: [], period: "all", pairWith: [], minPair: 3, dropOpp: true }); S.openPick = null; saveFilters(); return renderPairs();
    case "f-clear": Object.assign(S.filters, { minTrn: 0, minMat: 0, exclude: [], only: [], period: "all" }); S.openPick = null; saveFilters(); return renderStats();
    case "f-only": S.filters.only = [...(S.filters.only || []), el.dataset.name]; saveFilters(); return renderStats();
    case "f-unonly": S.filters.only = S.filters.only.filter((n) => n !== el.dataset.name); saveFilters(); return renderStats();
    case "f-step": { const k = el.dataset.k; S.filters[k] = Math.max(0, S.filters[k] + +el.dataset.d); saveFilters(); return renderStats(); }
    case "f-period": curF().period = el.dataset.v; saveFilters(); return redrawStats();
    case "f-ex": curF().exclude = [...curF().exclude, el.dataset.name]; saveFilters(); return redrawStats();
    case "f-unex": curF().exclude = curF().exclude.filter((n) => n !== el.dataset.name); saveFilters(); return redrawStats();
    case "h2h-pick": S.h2h = { a: S.h2h.a, b: el.dataset.name }; LS.set("pm.h2h", S.h2h); renderH2H(); window.scrollTo(0, 0); return;
    case "export-json": return download(`padel-backup-${today()}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), tournaments: S.tournaments }, null, 1), "application/json");
    case "export-csv": return exportCsv();
  }
});

document.addEventListener("input", (e) => {
  const el = e.target;
  const k = el.dataset.bind;
  if (!k || !S.draft) return;
  if (k === "fixedTotal") S.draft.fixedTotal = el.checked;
  else if (k === "target") S.draft.target = parseInt(el.value, 10) || "";
  else if (k === "rounds") S.draft.rounds = parseInt(el.value, 10) || null;
  else S.draft[k] = el.value;
});
// re-render setup after number/checkbox edits settle (keeps typing smooth)
document.addEventListener("change", (e) => {
  const act = e.target.dataset.act;
  if (act === "rm-from") { const t = findT(S.rm.id); const f = parseInt(e.target.value, 10); if (Number.isFinite(f)) { S.rm.rounds = new Set(Array.from({ length: Math.max(t.totalRounds, t.rounds.length) - f }, (_, k) => f + k)); drawRemove(); } return; }
  if (act === "f-period-sel") { curF().period = e.target.value; saveFilters(); return redrawStats(); }
  if (act === "top-rank") { curF().rank = e.target.value; return renderTop(); }
  if (act === "f-dropopp") { curF().dropOpp = e.target.checked; saveFilters(); return redrawStats(); }
  if (act === "h2h-a") { S.h2h = { a: e.target.value, b: S.h2h.b === e.target.value ? "" : S.h2h.b }; LS.set("pm.h2h", S.h2h); return renderH2H(); }
  if (act === "h2h-b") { S.h2h = { ...S.h2h, b: e.target.value }; LS.set("pm.h2h", S.h2h); return renderH2H(); }
  if (e.target.dataset.bind && route().page === "new") renderSetup(); });

// ============ start ============
(async () => {
  render();
  await loadHistory();
  await loadAll();
  render();
  if ("serviceWorker" in navigator && location.hostname !== "localhost") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
