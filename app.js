"use strict";
/*
  Data lives in two files in the repo:
    catalog.json     - every Criterion release (title, cover, URL, ...). Updated monthly, never holds ownership.
    collection.json  - what *you* own / wishlisted / noted. Only edited by the app (owner mode) or by hand.
  Everyone (friends, phones, laptop) loads the same two files, so everyone sees the same thing.
  Owner mode (GitHub token stored on the device) writes collection.json back to the repo.
*/

const COLLECTION_FILE = "collection.json";
const CATALOG_FILE = "catalog.json";
const LS_OWNER = "criterion_owner_v2";
const LS_PENDING = "criterion_pending_v2";
const LS_API = "criterion_api_base"; // test hook only

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const clone = o => JSON.parse(JSON.stringify(o));

/* ---------- collection document ---------- */

function emptyColl(){ return {version:3, owned:[], ownedBD:[], owned4K:[], wishlist:[], notes:{}, manual:[]}; }

// Formats are explicit: ownedBD (Blu-ray) and owned4K. `owned` is always their union.
// Files saved by the previous version had no ownedBD: there, an owned title without a 4K tag was a Blu-ray.
function normalize(d){
  const hadBD = !!(d && Array.isArray(d.ownedBD));
  const c = Object.assign(emptyColl(), d || {});
  ["owned","ownedBD","owned4K","wishlist","manual"].forEach(k => { if(!Array.isArray(c[k])) c[k] = []; });
  if(!c.notes || typeof c.notes !== "object") c.notes = {};
  if(!hadBD){ const k4 = new Set(c.owned4K); c.ownedBD = c.owned.filter(id => !k4.has(id)); }
  c.version = 3;
  return reconcile(c);
}
function reconcile(c){
  const bd = new Set(c.ownedBD), k4 = new Set(c.owned4K);
  c.owned.forEach(id => { if(!bd.has(id) && !k4.has(id)) bd.add(id); });   // owned, format unknown -> Blu-ray
  c.ownedBD = [...bd].sort();
  c.owned = [...new Set([...bd, ...k4])].sort();
  return c;
}

// owned is derived: a title is owned exactly when it has a format
function syncOwned(doc){ doc.owned = [...new Set([...doc.ownedBD, ...doc.owned4K])].sort(); return doc; }

// Every edit is a small idempotent operation, so it can be replayed on top of whatever is in the repo
// (this is what makes two devices editing at once, or a failed/offline save, safe).
function applyOp(doc, op){
  const setIn = key => { const a = new Set(doc[key]); op.v ? a.add(op.id) : a.delete(op.id); doc[key] = [...a].sort(); };
  switch(op.t){
    case "owned":
      if(op.v){ if(!doc.owned4K.includes(op.id) && !doc.ownedBD.includes(op.id)){ doc.ownedBD = [...doc.ownedBD, op.id].sort(); } }
      else { doc.ownedBD = doc.ownedBD.filter(x => x !== op.id); doc.owned4K = doc.owned4K.filter(x => x !== op.id); }
      syncOwned(doc); break;
    case "bd": setIn("ownedBD"); syncOwned(doc); break;
    case "k4": setIn("owned4K"); syncOwned(doc); break;
    case "wish": setIn("wishlist"); break;
    case "note": if(op.v) doc.notes[op.id] = op.v; else delete doc.notes[op.id]; break;
    case "manualAdd": if(!doc.manual.some(m => m.uid === op.rec.uid)) doc.manual.push(op.rec); break;
    case "manualSet": doc.manual = doc.manual.map(m => m.uid === op.uid ? {...m, ...op.patch} : m); break;
    case "manualDel": doc.manual = doc.manual.filter(m => m.uid !== op.uid); break;
    case "reset4k": {   // 4K-only titles stay owned, as Blu-ray
      doc.ownedBD = [...new Set([...doc.ownedBD, ...doc.owned4K])].sort(); doc.owned4K = [];
      doc.manual = doc.manual.map(m => { const f = (m.formats || []).filter(x => x !== "4K"); return {...m, formats: m.owned && !f.length ? ["BD"] : f}; });
      syncOwned(doc); break;
    }
  }
  return doc;
}

// one entry per line so git diffs show exactly what changed
function serialize(doc){
  const arr = a => a.length ? "[\n" + a.map(x => JSON.stringify(x)).join(",\n") + "\n]" : "[]";
  const notes = Object.keys(doc.notes).sort();
  const notesTxt = notes.length ? "{\n" + notes.map(k => JSON.stringify(k) + ": " + JSON.stringify(doc.notes[k])).join(",\n") + "\n}" : "{}";
  return "{\n" +
    '"version": 3,\n' +
    '"owned": ' + arr(doc.owned) + ",\n" +
    '"ownedBD": ' + arr(doc.ownedBD) + ",\n" +
    '"owned4K": ' + arr(doc.owned4K) + ",\n" +
    '"wishlist": ' + arr(doc.wishlist) + ",\n" +
    '"notes": ' + notesTxt + ",\n" +
    '"manual": ' + arr(doc.manual) + "\n}\n";
}
const b64enc = s => btoa(unescape(encodeURIComponent(s)));
const b64dec = s => decodeURIComponent(escape(atob(s.replace(/\s/g, ""))));

/* ---------- state ---------- */

let CATALOG = [];
let COLL = emptyColl();
let ROWS = [];
let OWNER = loadOwner();      // {token, repo, branch} or null
let PENDING = loadPending();  // ops not yet saved to the repo
let currentView = "shelf";
let sortDirDesc = false;

function loadOwner(){ try{ const o = JSON.parse(localStorage.getItem(LS_OWNER)); return o && o.token ? o : null; }catch(e){ return null; } }
function loadPending(){ try{ return JSON.parse(localStorage.getItem(LS_PENDING)) || []; }catch(e){ return []; } }
function persistPending(){ try{ localStorage.setItem(LS_PENDING, JSON.stringify(PENDING)); }catch(e){} }
function apiBase(){ return localStorage.getItem(LS_API) || "https://api.github.com"; }
function guessRepo(){
  const owner = location.hostname.split(".")[0];
  const repo = location.pathname.split("/").filter(Boolean)[0] || "";
  return owner && repo ? owner + "/" + repo : "";
}

function rebuild(){
  const owned = new Set(COLL.owned), bd = new Set(COLL.ownedBD), k4 = new Set(COLL.owned4K), wish = new Set(COLL.wishlist);
  const catById = {};
  CATALOG.forEach(c => { catById[c.id] = c; });
  ROWS = CATALOG.map(c => ({
    ...c, uid: c.id, isManual: false, isBox: c.id.startsWith("boxsets/"),
    box: c.box || "", boxTitle: c.box && catById[c.box] ? catById[c.box].title : "",
    boxSpine: c.box && catById[c.box] ? catById[c.box].spine : "",
    owned: owned.has(c.id), hasBD: bd.has(c.id), has4K: k4.has(c.id), wishlist: wish.has(c.id),
    availableIn4K: !!c.available4K || k4.has(c.id),
    notes: COLL.notes[c.id] || ""
  })).concat(COLL.manual.map(m => {
    const f = m.formats || [];
    const has4K = f.includes("4K");
    const hasBD = f.includes("BD") || (!!m.owned && !has4K);   // owned with no 4K tag = Blu-ray
    return {
      ...m, id: m.uid, isManual: true, isBox: false, box: "", boxTitle: "", boxSpine: "",
      spine: (m.spine || "").startsWith("manual-") ? "" : (m.spine || ""),
      owned: !!m.owned || has4K, hasBD, has4K, wishlist: !!m.wishlist,
      availableIn4K: true, notes: m.notes || "", releaseDate: ""
    };
  }));
}

/* ---------- editing ---------- */

function opFor(row, field, v){
  if(row.isManual){
    if(field === "wish") return {t: "manualSet", uid: row.uid, patch: {wishlist: v}};
    if(field === "note") return {t: "manualSet", uid: row.uid, patch: {notes: v}};
    const f = new Set();
    if(row.hasBD) f.add("BD");
    if(row.has4K) f.add("4K");
    if(field === "k4") v ? f.add("4K") : f.delete("4K");
    else if(field === "bd") v ? f.add("BD") : f.delete("BD");
    else if(field === "owned"){ if(!v) f.clear(); else if(!f.size) f.add("BD"); }
    return {t: "manualSet", uid: row.uid, patch: {formats: [...f].sort(), owned: f.size > 0}};
  }
  return {t: field, id: row.id, v};
}

function editMany(ops){
  if(!OWNER || !ops.length) return;
  ops.forEach(op => { PENDING.push(op); applyOp(COLL, op); });
  persistPending();
  rebuild(); render();
  scheduleFlush();
}

/* ---------- GitHub sync ---------- */

function ghFetch(path, opts = {}){
  return fetch(apiBase() + path, {
    ...opts,
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": "Bearer " + OWNER.token,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(opts.body ? {"Content-Type": "application/json"} : {}),
    }
  });
}
class HttpError extends Error { constructor(status, msg){ super(msg); this.status = status; } }
async function failFrom(res){
  let msg = res.status + "";
  try{ msg = (await res.json()).message || msg; }catch(e){}
  return new HttpError(res.status, msg);
}
async function ghGetCollection(){
  const res = await ghFetch(`/repos/${OWNER.repo}/contents/${COLLECTION_FILE}?ref=${encodeURIComponent(OWNER.branch)}&t=${Date.now()}`, {cache: "no-store"});
  if(!res.ok) throw await failFrom(res);
  const j = await res.json();
  return {sha: j.sha, doc: normalize(JSON.parse(b64dec(j.content)))};
}

function commitMessage(ops){
  const name = id => (CATALOG.find(c => c.id === id) || COLL.manual.find(m => m.uid === id) || {}).title || id;
  const bits = ops.slice(0, 3).map(op => {
    const t = op.id ? name(op.id) : (op.rec ? op.rec.title : "purchase");
    return ({owned: op.v ? "own " : "unown ", k4: op.v ? "4K " : "un-4K ", bd: op.v ? "Blu-ray " : "un-Blu-ray ", wish: op.v ? "wishlist " : "unwishlist ", note: "note ", manualAdd: "add ", manualSet: "edit ", manualDel: "remove ", reset4k: "reset 4K tags"}[op.t] || "") + (op.t === "reset4k" ? "" : (op.t === "manualSet" ? name(op.uid) : t));
  });
  return "Collection: " + bits.join("; ") + (ops.length > 3 ? ` (+${ops.length - 3} more)` : "");
}

let flushing = false, flushTimer = null, lastError = null;
function scheduleFlush(){ clearTimeout(flushTimer); flushTimer = setTimeout(flush, 700); setStatus(); }

async function flush(){
  if(!OWNER) return;
  if(flushing){ scheduleFlush(); return; }
  if(!PENDING.length){ lastError = null; setStatus(); return; }
  flushing = true; setStatus();
  try{
    let saved = false;
    for(let attempt = 0; attempt < 4 && !saved; attempt++){
      const batch = PENDING.slice();
      const {sha, doc} = await ghGetCollection();
      const merged = batch.reduce((d, op) => applyOp(d, op), clone(doc));
      if(JSON.stringify(merged) !== JSON.stringify(doc)){
        const res = await ghFetch(`/repos/${OWNER.repo}/contents/${COLLECTION_FILE}`, {
          method: "PUT",
          body: JSON.stringify({message: commitMessage(batch), content: b64enc(serialize(merged)), sha, branch: OWNER.branch})
        });
        if(res.status === 409 || res.status === 422){ continue; } // file changed under us: refetch and replay
        if(!res.ok) throw await failFrom(res);
      }
      PENDING.splice(0, batch.length);
      persistPending();
      COLL = PENDING.reduce((d, op) => applyOp(d, op), clone(merged));
      rebuild(); render();
      lastError = null;
      saved = true;
    }
    if(!saved) throw new HttpError(409, "repo kept changing, will retry");
  }catch(e){
    lastError = e instanceof HttpError && (e.status === 401 || e.status === 403)
      ? {auth: true, msg: "GitHub rejected the token (" + e.message + ")"}
      : {auth: false, msg: e instanceof HttpError ? e.message : "offline"};
  }
  flushing = false;
  setStatus();
  if(PENDING.length && !(lastError && lastError.auth)){ if(!lastError) scheduleFlush(); }
}
setInterval(() => { if(OWNER && PENDING.length && !flushing && !(lastError && lastError.auth)) flush(); }, 30000);
window.addEventListener("online", () => flush());

function setStatus(){
  const el = $("syncStatus");
  if(!OWNER){ el.classList.add("hidden"); return; }
  el.classList.remove("hidden", "ok", "busy", "err");
  const n = PENDING.length;
  if(lastError){
    el.classList.add("err");
    el.textContent = lastError.auth ? "⚠️ Token problem - tap 🔓 Owner" : `⚠️ ${n} unsaved change${n===1?"":"s"} (${lastError.msg})`;
  } else if(n || flushing){
    el.classList.add("busy"); el.textContent = "⏳ Saving…";
  } else {
    el.classList.add("ok"); el.textContent = "✓ Saved";
  }
}
window.addEventListener("beforeunload", e => { if(PENDING.length){ e.preventDefault(); e.returnValue = ""; } });

/* ---------- loading ---------- */

async function fetchJSON(file){
  const res = await fetch(file + "?t=" + Date.now(), {cache: "no-store"});
  if(!res.ok) throw new Error(file + " " + res.status);
  return res.json();
}

async function init(){
  try{
    CATALOG = await fetchJSON(CATALOG_FILE);
  }catch(e){
    $("loading").textContent = "Could not load the catalog. " + e.message; return;
  }
  let doc = null;
  if(OWNER){
    // the repo API is authoritative for the owner (GitHub Pages can lag a minute or two behind a save)
    try{ doc = (await ghGetCollection()).doc; }
    catch(e){ lastError = {auth: e.status === 401 || e.status === 403, msg: e.message || "offline"}; }
  }
  if(!doc){
    try{ doc = normalize(await fetchJSON(COLLECTION_FILE)); }
    catch(e){ $("loading").textContent = "Could not load collection.json. " + e.message; return; }
  }
  COLL = PENDING.reduce((d, op) => applyOp(d, op), normalize(doc));
  $("loading").classList.add("hidden");
  applyMode(); rebuild(); render();
  if(OWNER && PENDING.length) flush();
}

function applyMode(){
  document.querySelectorAll(".owner-only").forEach(el => el.classList.toggle("hidden", !OWNER));
  $("ownerBtn").textContent = OWNER ? "🔓 Owner" : "🔒 Owner";
  setStatus();
}

/* ---------- rendering ---------- */

function formatReleaseDate(iso){
  if(!iso) return "";
  const d = new Date(iso + "T00:00:00");
  if(isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {month: "short", day: "numeric", year: "numeric"});
}

function renderStats(){
  const catRows = ROWS.filter(r => !r.isManual);
  const total = catRows.length;
  const owned = catRows.filter(r => r.owned).length;
  const pct = total ? Math.round(owned / total * 100) : 0;
  $("pctBadge").textContent = pct + "%";
  $("progressBar").style.width = pct + "%";
  const manualCount = ROWS.filter(r => r.isManual).length;
  const wishlistCount = ROWS.filter(r => r.wishlist).length;
  const k4Count = ROWS.filter(r => r.owned && r.has4K).length;
  const bothCount = ROWS.filter(r => r.owned && r.has4K && r.hasBD).length;
  $("statsLine").innerHTML =
    `<span><b>${owned}</b> owned</span>` +
    `<span><b>${total - owned}</b> missing</span>` +
    `<span><b>${total}</b> total spine #s</span>` +
    (k4Count ? `<span>🟣 <b>${k4Count}</b> on 4K</span>` : "") +
    (bothCount ? `<span>💿 <b>${bothCount}</b> on both 4K + Blu-ray</span>` : "") +
    (manualCount ? `<span><b>${manualCount}</b> manually added</span>` : "") +
    (wishlistCount ? `<span>⭐ <b>${wishlistCount}</b> on wishlist</span>` : "");
}

function getFiltered(){
  const q = $("search").value.trim().toLowerCase();
  const ownedF = $("ownedFilter").value;
  const fmtF = $("formatFilter").value;
  const typeF = $("typeFilter").value;
  const sortBy = $("sortBy").value;

  const rows = ROWS.filter(r => {
    if(q){
      const hay = (r.spine + " " + r.title + " " + r.director + " " + (r.year || "") + " " + r.boxTitle).toLowerCase();
      if(!hay.includes(q)) return false;
    }
    if(typeF === "film" && r.isBox) return false;
    if(typeF === "box" && !r.isBox) return false;
    if(ownedF === "owned" && !r.owned) return false;
    if(ownedF === "missing" && r.owned) return false;
    if(ownedF === "wishlist" && !r.wishlist) return false;
    if(fmtF !== "any"){
      if(!r.owned) return false;
      if(fmtF === "4K"){ if(!r.has4K) return false; }
      else if(fmtF === "bd"){ if(!r.hasBD) return false; }
      else if(fmtF === "both"){ if(!(r.has4K && r.hasBD)) return false; }
      else if(fmtF === "none"){ if(r.has4K) return false; }                       // Blu-ray only
      else if(fmtF === "upgrade"){ if(r.has4K || !r.availableIn4K) return false; } // Blu-ray only, but a 4K exists
    }
    return true;
  });

  rows.sort((a, b) => {
    let cmp;
    if(sortBy === "spine"){
      const eff = r => parseInt(r.spine) || parseInt(r.boxSpine) || 99999;   // box contents sort right after their box
      cmp = eff(a) - eff(b);
    } else if(sortBy === "year"){
      cmp = (parseInt(a.year) || 0) - (parseInt(b.year) || 0);
    } else if(sortBy === "releaseDate"){
      const ad = a.releaseDate || "", bd = b.releaseDate || "";
      if(!ad && !bd) cmp = 0;
      else if(!ad) return 1;   // no date sorts last in either direction
      else if(!bd) return -1;
      else cmp = ad.localeCompare(bd);
    } else {
      cmp = (a[sortBy] || "").localeCompare(b[sortBy] || "");
    }
    return sortDirDesc ? -cmp : cmp;
  });
  return rows;
}

function fmtBadges(r){
  if(OWNER){
    const box = (fmt, label, on) => `<label class="k4-toggle ${fmt === "BD" ? "bd " : ""}${on ? "checked" : ""}"><input type="checkbox" data-id="${esc(r.uid)}" data-fmt="${fmt}" ${on ? "checked" : ""}> ${label}</label>`;
    return (r.availableIn4K ? box("4K", "4K", r.has4K) : "") + box("BD", "BD", r.hasBD);
  }
  // friends: Blu-ray is the default, so only show BD when the title is owned on both
  return (r.has4K ? `<span class="k4-toggle checked">4K</span>` : "") +
         (r.has4K && r.hasBD ? `<span class="k4-toggle bd checked">BD</span>` : "");
}
function starBadge(r){
  if(OWNER){
    return `<button class="star-toggle ${r.wishlist ? "starred" : ""}" data-id="${esc(r.uid)}" title="${r.wishlist ? "Remove from wishlist" : "Add to wishlist"}">${r.wishlist ? "⭐" : "☆"}</button>`;
  }
  return r.wishlist ? `<span class="star-toggle starred" title="On wishlist">⭐</span>` : "";
}

const shortBox = t => t.split(":")[0];
function renderShelf(){
  $("shelf").innerHTML = getFiltered().map(r => {
    const coming = (r.releaseDate && !r.owned) ? `<span class="coming-tag">📅 ${formatReleaseDate(r.releaseDate)}</span>` : "";
    return `<div class="card ${r.owned ? "" : "missing"}" data-uid="${esc(r.uid)}">
      <div class="cover-wrap">
        ${r.image ? `<img src="${esc(r.image)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="${esc(r.title)}" onerror="this.onerror=null;this.parentElement.insertAdjacentHTML('afterbegin','<div style=&quot;display:flex;align-items:center;justify-content:center;height:100%;padding:8px;text-align:center;font-size:11px;color:#888&quot;>no cover</div>');this.remove()">` : ""}
        <span class="spine-tag">${r.spine ? "#" + esc(r.spine) : r.boxSpine ? "↳ #" + esc(r.boxSpine) : "#—"}</span>
        ${r.owned ? '<span class="owned-tag">✓</span>' : ""}
        ${r.isBox ? '<span class="box-tag">📦 BOX SET</span>' : ""}
        ${starBadge(r)}
      </div>
      <div class="fmt-row">${fmtBadges(r)}${coming}</div>
      <div class="title">${esc(r.title)}<br><span class="yr">${esc(r.year || "")}</span>${r.boxTitle ? `<div class="box-of">📦 ${esc(shortBox(r.boxTitle))}</div>` : ""}</div>
    </div>`;
  }).join("");
}

function renderTable(){
  $("dataTable").querySelector("tbody").innerHTML = getFiltered().map(r => `
    <tr class="${r.owned ? "row-owned" : "row-missing"}" data-uid="${esc(r.uid)}" style="cursor:pointer">
      <td>${r.image ? `<img class="thumb-sm" src="${esc(r.image)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : ""}</td>
      <td>${esc(r.spine || "—")}</td>
      <td>${r.isBox ? '<span class="box-pill">📦 BOX</span>' : ""}${esc(r.title)}${r.boxTitle ? `<div class="box-of">📦 ${esc(shortBox(r.boxTitle))}</div>` : ""}</td>
      <td>${esc(r.director || "")}</td>
      <td>${esc(r.year || "")}</td>
      <td>${(r.releaseDate && !r.owned) ? formatReleaseDate(r.releaseDate) : ""}</td>
      <td>${fmtBadges(r)}</td>
      <td>${r.owned ? "✅" : "—"}</td>
      <td>${starBadge(r)}</td>
    </tr>`).join("");
}

function render(){
  renderStats();
  if(currentView === "shelf") renderShelf(); else renderTable();
}

// one delegated handler for shelf + table
function onGridClick(e){
  const star = e.target.closest("button.star-toggle");
  if(star && OWNER){
    e.stopPropagation();
    const row = ROWS.find(r => r.uid === star.dataset.id);
    if(row) editMany([opFor(row, "wish", !row.wishlist)]);
    return;
  }
  const k4 = e.target.closest(".k4-toggle");
  if(k4){
    // a click on the label text re-dispatches a click on the input; act only on the input itself
    if(OWNER && e.target.matches("input")){
      const row = ROWS.find(r => r.uid === e.target.dataset.id);
      if(row) editMany([opFor(row, e.target.dataset.fmt === "BD" ? "bd" : "k4", e.target.checked)]);
    }
    return;
  }
  const item = e.target.closest("[data-uid]");
  if(item) openDetail(item.dataset.uid);
}

/* ---------- modals ---------- */

function showModal(html){
  $("modalBody").innerHTML = html;
  $("modalBody").querySelectorAll("[data-open]").forEach(el => el.addEventListener("click", e => { e.preventDefault(); openDetail(el.dataset.open); }));
  $("overlay").classList.add("show");
}
function closeOverlay(){ $("overlay").classList.remove("show"); }

// "I own this" and the Blu-ray / 4K chips stay consistent: owned means at least one format.
function wireFormatChips(ownedId, bdId, k4Id){
  const owned = $(ownedId), bd = $(bdId), k4 = $(k4Id);
  const set = (el, on, cls) => { el.classList.toggle("selected", on); el.classList.toggle(cls, on); };
  const sync = () => { owned.checked = bd.classList.contains("selected") || k4.classList.contains("selected"); };
  bd.addEventListener("click", () => { set(bd, !bd.classList.contains("selected"), "bd"); sync(); });
  k4.addEventListener("click", () => { set(k4, !k4.classList.contains("selected"), "k4"); sync(); });
  owned.addEventListener("change", () => {
    if(!owned.checked){ set(bd, false, "bd"); set(k4, false, "k4"); }
    else if(!bd.classList.contains("selected") && !k4.classList.contains("selected")) set(bd, true, "bd");  // default format
  });
  if(owned.checked && !bd.classList.contains("selected") && !k4.classList.contains("selected")) set(bd, true, "bd");
}

function openDetail(uid){
  const rec = ROWS.find(r => r.uid === uid);
  if(!rec) return;
  const kids = rec.isBox ? ROWS.filter(r => r.box === rec.id) : [];
  const contents = kids.length ? `
    <div class="field"><label>In this box set (${kids.filter(k => k.owned).length} of ${kids.length} owned)</label>
      <div class="contains-list">${kids.map(k => `<a href="#" class="contains-item ${k.owned ? "own" : ""}" data-open="${esc(k.uid)}">${k.owned ? "✓" : "○"} ${esc(k.title)} <span class="yr">${esc(k.year || "")}</span></a>`).join("")}</div>
    </div>` : "";
  const header = `
    <div class="modal-top">
      ${rec.image ? `<img src="${esc(rec.image)}" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : ""}
      <div>
        <h2>${esc(rec.title)}</h2>
        ${rec.isBox ? `<div class="sub"><span class="box-pill">📦 BOX SET</span></div>` : ""}
        ${rec.boxTitle ? `<div class="sub">📦 Part of <a href="#" class="link" data-open="${esc(rec.box)}">${esc(rec.boxTitle)}</a></div>` : ""}
        <div class="sub">${[rec.director, rec.country, rec.year].filter(Boolean).map(esc).join(" · ")}${rec.spine ? " · Spine #" + esc(rec.spine) : ""}</div>
        ${rec.releaseDate && !rec.owned ? `<div class="sub">📅 Releases ${formatReleaseDate(rec.releaseDate)}</div>` : ""}
        ${rec.url ? `<a class="link" href="${esc(rec.url)}" target="_blank" rel="noopener">View on Criterion.com →</a>` : ""}
      </div>
    </div>${contents}`;

  if(!OWNER){
    showModal(header + `
      <div class="field"><label>Status</label>
        <div>${rec.owned ? "✅ Owned" : "— Not owned"}${rec.wishlist ? " &nbsp; ⭐ On wishlist" : ""}</div>
        ${rec.owned ? `<div style="margin-top:6px">${[rec.has4K ? "🟣 4K" : "", rec.hasBD ? "💿 Blu-ray" : ""].filter(Boolean).join(" &nbsp; ")}</div>` : ""}
      </div>
      ${rec.notes ? `<div class="field"><label>Notes</label><div>${esc(rec.notes)}</div></div>` : ""}`);
    return;
  }

  showModal(header + `
    <div class="field"><label>Ownership</label>
      <label><input type="checkbox" id="ownedCheck" ${rec.owned ? "checked" : ""}> I own this</label></div>
    <div class="field"><label>Wishlist</label>
      <label><input type="checkbox" id="wishlistCheck" ${rec.wishlist ? "checked" : ""}> ⭐ Priority to buy next</label></div>
    <div class="field"><label>Format(s) I own</label>
      <div class="chip-row">
        <span class="chip ${rec.hasBD ? "selected bd" : ""}" id="chipBD">💿 Blu-ray</span>
        <span class="chip ${rec.has4K ? "selected k4" : ""}" id="chip4K">🟣 4K</span>
      </div><div class="hint" style="margin-top:6px">Tick both if you own the title on Blu-ray and on 4K.</div></div>
    <div class="field"><label>Notes</label>
      <textarea id="notesArea" placeholder="e.g. OOP, bought at record store, waiting for restock...">${esc(rec.notes)}</textarea></div>
    <div class="modal-actions">
      <button id="deleteManual" style="display:${rec.isManual ? "inline-block" : "none"};color:#e05b5b;border-color:#e05b5b;">🗑 Remove entry</button>
      <button class="primary" id="saveDetail">Save changes</button>
    </div>`);
  wireFormatChips("ownedCheck", "chipBD", "chip4K");
  $("saveDetail").addEventListener("click", () => {
    const next = {
      bd: $("chipBD").classList.contains("selected"), k4: $("chip4K").classList.contains("selected"),
      wish: $("wishlistCheck").checked, note: $("notesArea").value.trim()
    };
    const cur = {bd: rec.hasBD, k4: rec.has4K, wish: rec.wishlist, note: (rec.notes || "").trim()};
    const ops = [];
    if(rec.isManual){
      const f = [next.bd ? "BD" : "", next.k4 ? "4K" : ""].filter(Boolean);
      if(next.bd !== cur.bd || next.k4 !== cur.k4) ops.push({t: "manualSet", uid: rec.uid, patch: {formats: f.sort(), owned: f.length > 0}});
      if(next.wish !== cur.wish) ops.push(opFor(rec, "wish", next.wish));
      if(next.note !== cur.note) ops.push(opFor(rec, "note", next.note));
    } else {
      ["bd", "k4", "wish", "note"].forEach(f => { if(next[f] !== cur[f]) ops.push(opFor(rec, f, next[f])); });
    }
    editMany(ops);
    closeOverlay();
  });
  $("deleteManual").addEventListener("click", () => {
    editMany([{t: "manualDel", uid: rec.uid}]);
    closeOverlay();
  });
}

function openAddManualForm(){
  showModal(`
    <h2>➕ Add a title</h2>
    <div class="sub">For titles not yet in the catalog: a purchase you made, or something you want to wishlist.</div>
    <div class="field add-panel">
      <label>Title *</label>
      <input type="text" id="m_title" placeholder="e.g. The World of Wong Kar Wai">
      <div class="kv">
        <div><label>Spine # (optional)</label><input type="text" id="m_spine" placeholder="e.g. 1200 or 850/851"></div>
        <div><label>Year</label><input type="text" id="m_year" placeholder="e.g. 2021"></div>
      </div>
      <label>Director</label><input type="text" id="m_director" placeholder="e.g. Wong Kar Wai">
      <label>Country</label><input type="text" id="m_country" placeholder="e.g. Hong Kong">
      <label>Criterion page URL (optional)</label><input type="text" id="m_url" placeholder="https://www.criterion.com/films/...">
      <label>Cover image URL (optional)</label><input type="text" id="m_image" placeholder="https://...jpg">
      <div class="hint">Right-click a cover on criterion.com → Copy Image Address</div>
      <label style="margin-top:10px;display:block;"><input type="checkbox" id="m_owned" checked> I own this</label>
      <label style="margin-top:6px;display:block;"><input type="checkbox" id="m_wishlist"> ⭐ Add to wishlist</label>
      <label style="margin-top:10px;display:block;">Format(s) owned</label>
      <div class="chip-row">
        <span class="chip" id="m_chipBD">💿 Blu-ray</span>
        <span class="chip" id="m_chip4K">🟣 4K</span>
      </div>
      <label style="margin-top:10px;display:block;">Notes</label>
      <textarea id="m_notes" placeholder="optional notes"></textarea>
    </div>
    <div class="modal-actions"><span></span><button class="primary" id="saveManualBtn">Add</button></div>`);
  wireFormatChips("m_owned", "m_chipBD", "m_chip4K");
  $("saveManualBtn").addEventListener("click", () => {
    const title = $("m_title").value.trim();
    if(!title){ alert("Title is required"); return; }
    const formats = [$("m_chipBD").classList.contains("selected") ? "BD" : "", $("m_chip4K").classList.contains("selected") ? "4K" : ""].filter(Boolean);
    const rec = {
      uid: "manual-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
      spine: $("m_spine").value.trim(), title,
      director: $("m_director").value.trim(), country: $("m_country").value.trim(), year: $("m_year").value.trim(),
      url: $("m_url").value.trim(), image: $("m_image").value.trim(),
      formats, owned: formats.length > 0, wishlist: $("m_wishlist").checked, notes: $("m_notes").value.trim()
    };
    editMany([{t: "manualAdd", rec}]);
    closeOverlay();
  });
}

function openOwnerPanel(){
  if(OWNER){
    const n = PENDING.length;
    showModal(`
      <h2>🔓 Owner mode</h2>
      <div class="status-line">
        Connected to <b>${esc(OWNER.repo)}</b> (${esc(OWNER.branch)}).<br>
        Every change you make is saved to <code>${COLLECTION_FILE}</code> in the repo, so everyone sees it
        (friends see updates after GitHub Pages rebuilds, usually within a minute or two).<br>
        ${n ? `<b>${n}</b> change${n === 1 ? "" : "s"} waiting to be saved.` : "Everything is saved."}
        ${lastError ? `<br><span style="color:#e05b5b">Last problem: ${esc(lastError.msg)}</span>` : ""}
      </div>
      <div class="modal-actions">
        <button id="ownerOut" style="color:#e05b5b;border-color:#e05b5b;">Sign out on this device</button>
        <button class="primary" id="ownerSync">Sync now</button>
      </div>`);
    $("ownerSync").addEventListener("click", async () => { lastError = null; await flush(); closeOverlay(); });
    $("ownerOut").addEventListener("click", () => {
      if(PENDING.length && !confirm(`${PENDING.length} change(s) have not been saved yet and will be lost. Sign out anyway?`)) return;
      localStorage.removeItem(LS_OWNER); localStorage.removeItem(LS_PENDING);
      location.reload();
    });
    return;
  }
  showModal(`
    <h2>🔒 Owner login</h2>
    <div class="sub">Only you need this. Friends just see the page. One-time setup per device (phone, laptop):</div>
    <div class="status-line">
      1. GitHub → Settings → Developer settings → Personal access tokens → <b>Fine-grained tokens</b> → Generate.<br>
      2. Repository access: <b>Only select repositories</b> → this repo.<br>
      3. Permissions → Repository → <b>Contents: Read and write</b>.<br>
      4. Paste the token below. It is stored only in this browser.
    </div>
    <div class="field add-panel" style="margin-top:12px">
      <label>Repository (owner/name)</label>
      <input type="text" id="o_repo" value="${esc(guessRepo())}" placeholder="your-user/criterion-collection" autocapitalize="off" autocorrect="off">
      <label>Fine-grained access token</label>
      <input type="password" id="o_token" placeholder="github_pat_..." autocomplete="off">
      <div id="o_err" style="color:#e05b5b;font-size:12px;min-height:16px"></div>
    </div>
    <div class="modal-actions"><span></span><button class="primary" id="o_connect">Connect</button></div>`);
  $("o_connect").addEventListener("click", async () => {
    const repo = $("o_repo").value.trim(), token = $("o_token").value.trim();
    const err = msg => { $("o_err").textContent = msg; };
    if(!/^[\w.-]+\/[\w.-]+$/.test(repo)) return err("Enter the repo as owner/name.");
    if(!token) return err("Paste your token.");
    $("o_connect").disabled = true; err("Checking…");
    const candidate = {token, repo, branch: "main"};
    const prev = OWNER; OWNER = candidate;
    try{
      const res = await ghFetch(`/repos/${repo}`);
      if(!res.ok) throw await failFrom(res);
      const info = await res.json();
      if(info.permissions && info.permissions.push === false) throw new Error("This token can read but not write the repo. Give it Contents: Read and write.");
      candidate.branch = info.default_branch || "main";
      await ghGetCollection();
      localStorage.setItem(LS_OWNER, JSON.stringify(candidate));
      location.reload();
    }catch(e){
      OWNER = prev;
      $("o_connect").disabled = false;
      err(e instanceof HttpError ? `GitHub said: ${e.message} (${e.status}). Check the token and repo name.` : e.message);
    }
  });
}

/* ---------- wiring ---------- */

$("closeModal").addEventListener("click", closeOverlay);
$("overlay").addEventListener("click", e => { if(e.target.id === "overlay") closeOverlay(); });
$("ownerBtn").addEventListener("click", openOwnerPanel);
$("openAddManual").addEventListener("click", openAddManualForm);
$("shelf").addEventListener("click", onGridClick);
$("dataTable").querySelector("tbody").addEventListener("click", onGridClick);

$("resetFormats").addEventListener("click", () => {
  if(!confirm("Remove ALL 4K tags from your collection and save that for everyone? Ownership, wishlist and notes are not affected.")) return;
  editMany([{t: "reset4k"}]);
});
$("exportData").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([serialize(COLL)], {type: "application/json"}));
  a.download = `collection_backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(a.href);
});

["search"].forEach(id => $(id).addEventListener("input", render));
["ownedFilter", "typeFilter", "formatFilter", "sortBy"].forEach(id => $(id).addEventListener("change", render));
$("sortDir").addEventListener("click", () => { sortDirDesc = !sortDirDesc; updateSortDirLabel(); render(); });
function updateSortDirLabel(){ $("sortDir").textContent = sortDirDesc ? "⬇️ Newest → Oldest" : "⬆️ Oldest → Newest"; }

document.querySelectorAll("#dataTable thead th[data-k]").forEach(th => th.addEventListener("click", () => {
  const sel = $("sortBy");
  if(sel.value === th.dataset.k) sortDirDesc = !sortDirDesc; else { sel.value = th.dataset.k; sortDirDesc = false; }
  updateSortDirLabel(); render();
}));

function setView(v){
  currentView = v;
  $("viewShelf").classList.toggle("active", v === "shelf");
  $("viewTable").classList.toggle("active", v === "table");
  $("shelf").style.display = v === "shelf" ? "grid" : "none";
  $("tableWrap").style.display = v === "table" ? "block" : "none";
  render();
}
$("viewShelf").addEventListener("click", () => setView("shelf"));
$("viewTable").addEventListener("click", () => setView("table"));

init();
