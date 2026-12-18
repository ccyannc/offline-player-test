// phase 0 test page

const logEl = document.getElementById("log");
const t0 = performance.now();

// timestamped line in the on-screen log (no console on iphone)
export function log(...parts) {
  const secs = ((performance.now() - t0) / 1000).toFixed(1).padStart(7);
  const clock = new Date().toLocaleTimeString([], { hour12: false });
  const line = `${clock} +${secs}s  ${parts.join(" ")}`;
  logEl.textContent += line + "\n";
  logEl.scrollTop = logEl.scrollHeight;
  console.log(line);
}

window.addEventListener("error", e => log("ERROR", e.message, `${e.filename}:${e.lineno}`));
window.addEventListener("unhandledrejection", e => log("ERROR (promise)", e.reason?.stack || e.reason));

document.getElementById("copylog").onclick = async () => {
  try {
    await navigator.clipboard.writeText(logEl.textContent);
    log("log copied");
  } catch (err) {
    log("copy failed:", err.message);
  }
};
document.getElementById("clearlog").onclick = () => { logEl.textContent = ""; };

// open the database: songs (details + cover) and audio (the .m4a), both keyed by video id
export function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("phase0", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("songs", { keyPath: "id" });
      db.createObjectStore("audio");
      log("db created");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => log("db open blocked (another tab open?)");
  });
}

// how much space we may use, and whether ios will keep it
async function storageReport() {
  if (!navigator.storage) return log("storage api: missing");
  const { usage, quota } = await navigator.storage.estimate();
  const mb = n => (n / 1e6).toFixed(1) + " MB";
  log("storage used", mb(usage), "of", (quota / 1e9).toFixed(2), "GB");
  log("persisted before asking:", await navigator.storage.persisted());
  log("persist() granted:", await navigator.storage.persist());
}

// resolve with the duration if ios can decode the file, reject otherwise
function checkPlays(file) {
  return new Promise((resolve, reject) => {
    const a = new Audio();
    const url = URL.createObjectURL(file);
    const done = fn => arg => { URL.revokeObjectURL(url); a.removeAttribute("src"); fn(arg); };
    a.onloadedmetadata = done(() => resolve(a.duration));
    a.onerror = done(() => reject(new Error(`won't play (media error ${a.error?.code})`)));
    a.preload = "metadata";
    a.src = url;
  });
}

// read title, artist and cover from the mp4 tags (moov → udta → meta → ilst)
export async function readTags(file) {
  const read = async (pos, len) => new DataView(await file.slice(pos, pos + len).arrayBuffer());
  const fourcc = (v, at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

  // top level: only read box headers until moov
  let pos = 0, moov = null;
  while (pos + 8 <= file.size) {
    const h = await read(pos, 16);
    let size = h.getUint32(0), hdr = 8;
    if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; }
    else if (size === 0) size = file.size - pos;
    if (size < hdr) break;
    if (fourcc(h, 4) === "moov") { moov = await read(pos + hdr, size - hdr); break; }
    pos += size;
  }
  if (!moov) return null;

  // children of a box inside moov: [{ type, start, end }] with start = content start
  const children = (start, end) => {
    const out = [];
    for (let i = start; i + 8 <= end;) {
      const size = moov.getUint32(i);
      if (size < 8 || i + size > end) break;
      out.push({ type: fourcc(moov, i + 4), start: i + 8, end: i + size });
      i += size;
    }
    return out;
  };
  const find = (list, type) => list.find(b => b.type === type);

  const udta = find(children(0, moov.byteLength), "udta");
  const meta = udta && find(children(udta.start, udta.end), "meta");
  if (!meta) return null;
  // iso meta has 4 bytes of version/flags before its children, quicktime meta doesn't
  const metaStart = fourcc(moov, meta.start + 4) === "hdlr" ? meta.start : meta.start + 4;
  const ilst = find(children(metaStart, meta.end), "ilst");
  if (!ilst) return null;

  const tags = {};
  for (const item of children(ilst.start, ilst.end)) {
    const data = find(children(item.start, item.end), "data");
    if (!data) continue;
    const kind = moov.getUint32(data.start);  // 1 = utf-8, 13 = jpeg, 14 = png
    const bytes = new Uint8Array(moov.buffer, moov.byteOffset + data.start + 8, data.end - data.start - 8);
    if (item.type === "©nam") tags.name = new TextDecoder().decode(bytes);
    if (item.type === "©ART") tags.artist = new TextDecoder().decode(bytes);
    if (item.type === "covr") tags.cover = new Blob([bytes.slice()], { type: kind === 14 ? "image/png" : "image/jpeg" });
  }
  return tags;
}

// import picked files: <id>.m4a files, plus songs.json (optional, overrides tags)
export async function importFiles(files) {
  const jsonFile = files.find(f => f.name.endsWith(".json"));
  const list = jsonFile ? JSON.parse(await jsonFile.text()) : { version: 1, songs: [] };
  if (list.version !== 1) return log("import: unknown songs.json version", list.version);

  const audioFiles = files.filter(f => f.name.endsWith(".m4a"));
  log(`import: ${audioFiles.length} songs`, jsonFile ? `+ songs.json (${list.songs.length})` : "(tags only)");
  let ok = 0;
  for (const [i, file] of audioFiles.entries()) {
    const id = file.name.slice(0, -4);
    try {
      const fromJson = list.songs.find(s => s.id === id);
      const entry = fromJson || await readTags(file);
      if (!entry?.name || !entry?.cover) { log(`  ${file.name}: no songs.json entry and no tags, skipped`); continue; }
      const duration = await checkPlays(file);
      // convert before the transaction: awaiting mid-transaction cancels it
      const cover = entry.cover instanceof Blob ? entry.cover : await (await fetch(entry.cover)).blob();
      const tx = db.transaction(["songs", "audio"], "readwrite");
      tx.objectStore("songs").put({ id, name: entry.name, artist: entry.artist, duration, cover });
      tx.objectStore("audio").put(file, id);
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
      ok++;
      log(`  ${i + 1}/${audioFiles.length} ${id} saved from ${fromJson ? "songs.json" : "tags"}: "${entry.name}" / "${entry.artist}", cover ${(cover.size / 1e3).toFixed(1)} KB, ${duration.toFixed(1)} s`);
    } catch (err) {
      log(`  ${file.name}: FAILED, ${err.message}`);
    }
  }
  log(`import done: ${ok}/${audioFiles.length} saved`);
  await renderList();
  await storageReport();
}

// show stored songs with cover, name and length
const songsEl = document.getElementById("songs");
let coverUrls = [];
export async function renderList() {
  const songs = await new Promise((res, rej) => {
    const req = db.transaction("songs").objectStore("songs").getAll();
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  coverUrls.forEach(URL.revokeObjectURL);
  coverUrls = [];
  songsEl.textContent = "";
  for (const song of songs) {
    const url = URL.createObjectURL(song.cover);
    coverUrls.push(url);
    const li = document.createElement("li");
    li.dataset.id = song.id;
    const img = document.createElement("img");
    img.src = url;
    const label = document.createElement("span");
    const secs = Math.round(song.duration);
    label.textContent = `${song.name} · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    li.append(img, label);
    songsEl.append(li);
  }
  log(`list: ${songs.length} songs`);
}

// play a stored song by id
const audio = document.getElementById("audio");
const toggleBtn = document.getElementById("toggle");
const nowEl = document.getElementById("now");
let current = null;  // { id, name, artist, duration, cover }
let audioUrl = null;

function getOne(store, id) {
  return new Promise((res, rej) => {
    const req = db.transaction(store).objectStore(store).get(id);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export async function play(id) {
  const [song, file] = await Promise.all([getOne("songs", id), getOne("audio", id)]);
  if (!song || !file) return log("play: missing", id);
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = URL.createObjectURL(file);
  current = song;
  setNowPlaying(song);
  audio.src = audioUrl;
  audio.loop = fix === "loop";
  for (const li of songsEl.children) li.classList.toggle("playing", li.dataset.id === id);
  nowEl.textContent = `${song.name} — ${song.artist}`;
  log("play:", id);
  try {
    await audio.play();
  } catch (err) {
    log("play() rejected:", err.name, err.message);
  }
}

// lock screen / carplay: title, artist, cover, position, ±10
const ms = navigator.mediaSession;
let artworkUrl = null;
const SKIP = 10;

function setNowPlaying(song) {
  if (!ms) return log("mediaSession: missing");
  if (artworkUrl) URL.revokeObjectURL(artworkUrl);
  artworkUrl = URL.createObjectURL(song.cover);
  ms.metadata = new MediaMetadata({
    title: song.name,
    artist: song.artist,
    album: "Phase 0",
    artwork: [{ src: artworkUrl, sizes: "512x512", type: song.cover.type || "image/jpeg" }],
  });
  log("now playing set:", song.name, "| artwork", song.cover.type, (song.cover.size / 1e3).toFixed(1), "KB");
}

// keeps the lock-screen scrubber and elapsed time right
function updatePosition() {
  if (!ms?.setPositionState || !isFinite(audio.duration)) return;
  try {
    ms.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(seekTarget ?? audio.currentTime, audio.duration) });
  } catch (err) {
    log("setPositionState failed:", err.message);
  }
}

// while a seek is still running, count from where it's heading, not the old position
let seekTarget = null;
audio.addEventListener("seeked", () => { seekTarget = null; });

function seekBy(secs, source) {
  userSeeking = true;
  const before = audio.currentTime;
  const from = audio.seeking && seekTarget !== null ? seekTarget : before;
  seekTarget = Math.max(0, Math.min(from + secs, (audio.duration || 0) - 0.1));
  audio.currentTime = seekTarget;
  log(`${source} ${secs > 0 ? "+" : ""}${secs}: at ${before.toFixed(1)}, from ${from.toFixed(1)}${audio.seeking ? " (seeking)" : ""} → ${seekTarget.toFixed(1)}`);
  updatePosition();
}

function setHandler(action, fn) {
  try {
    ms.setActionHandler(action, fn);
  } catch (err) {
    log(`handler ${action} not supported:`, err.message);
  }
}

if (ms) {
  setHandler("play", () => { log("remote play"); audio.play(); });
  setHandler("pause", () => { log("remote pause"); audio.pause(); });
  // ignore the offset ios sends (likely 15), always jump exactly 10
  setHandler("seekbackward", d => seekBy(-SKIP, `remote −10 (ios offset ${d?.seekOffset})`));
  setHandler("seekforward", d => seekBy(SKIP, `remote +10 (ios offset ${d?.seekOffset})`));
  setHandler("seekto", d => { userSeeking = true; audio.currentTime = d.seekTime; log("remote seekto", d.seekTime.toFixed(1)); updatePosition(); });
  // previoustrack / nexttrack deliberately not set: they would replace the skip buttons
}
for (const ev of ["loadedmetadata", "play", "pause", "seeked", "ratechange"]) audio.addEventListener(ev, updatePosition);
audio.addEventListener("play", () => { if (ms) ms.playbackState = "playing"; });
audio.addEventListener("pause", () => { if (ms) ms.playbackState = "paused"; });

document.getElementById("back").onclick = () => seekBy(-SKIP, "button");
document.getElementById("fwd").onclick = () => seekBy(SKIP, "button");

// auto-next: order = song list order, wraps around
function listIds() { return [...songsEl.children].map(li => li.dataset.id); }

function step(dir, why) {
  const ids = listIds();
  if (!ids.length) return;
  const i = ids.indexOf(current?.id);
  const next = ids[(i + dir + ids.length) % ids.length];
  log(`${why}: ${current?.id ?? "-"} → ${next} (page ${document.visibilityState})`);
  play(next);
}

document.getElementById("next").onclick = () => step(1, "button next");
document.getElementById("prev").onclick = () => step(-1, "button prev");

// which fix is being tested: "session", "loop" or "none"
let fix = document.querySelector("input[name=fix]:checked").value;
function applyFix() {
  fix = document.querySelector("input[name=fix]:checked").value;
  audio.loop = fix === "loop";
  if (navigator.audioSession) {
    navigator.audioSession.type = fix === "session" ? "playback" : "auto";
    log(`fix: ${fix}, audioSession.type = ${navigator.audioSession.type}, loop = ${audio.loop}`);
  } else {
    log(`fix: ${fix}, audioSession api missing, loop = ${audio.loop}`);
  }
}
document.querySelectorAll("input[name=fix]").forEach(r => r.onchange = applyFix);
applyFix();

// normal end (session / none modes)
audio.addEventListener("ended", () => step(1, "ended"));

// loop mode: the song never ends; a jump from near the end back to ~0 means it looped
let lastTime = 0;
let userSeeking = false;
function checkLooped() {
  const t = audio.currentTime;
  if (fix === "loop" && !userSeeking && lastTime > audio.duration - 2 && t < 1) {
    lastTime = 0;
    step(1, `looped (${t.toFixed(2)}s)`);
    return;
  }
  lastTime = t;
}
audio.addEventListener("timeupdate", checkLooped);
audio.addEventListener("seeked", () => { checkLooped(); userSeeking = false; });
audio.addEventListener("emptied", () => { lastTime = 0; });

document.addEventListener("visibilitychange", () => log("page", document.visibilityState));

songsEl.onclick = e => {
  const li = e.target.closest("li");
  if (li) play(li.dataset.id);
};

toggleBtn.onclick = () => {
  if (!current) return log("nothing loaded");
  audio.paused ? audio.play().catch(err => log("play() rejected:", err.message)) : audio.pause();
};

// log every audio event that matters for the lock-screen tests
for (const ev of ["play", "playing", "pause", "ended", "waiting", "stalled", "seeked", "error"]) {
  audio.addEventListener(ev, () => {
    const extra = ev === "error" ? ` code ${audio.error?.code}` : "";
    log(`audio ${ev} @ ${audio.currentTime.toFixed(1)}s${extra}`);
  });
}
audio.addEventListener("play", () => { toggleBtn.textContent = "Pause"; });
audio.addEventListener("pause", () => { toggleBtn.textContent = "Play"; });

const pick = document.getElementById("pick");
pick.onchange = async () => {
  const files = [...pick.files];
  pick.value = "";  // so picking the same files again still fires
  log("picked:", files.map(f => f.name).join(", "));
  await importFiles(files);
};

const browser = window.navigator.standalone ? "home screen app" : "browser tab";
log("page loaded,", browser, "|", navigator.userAgent);

// offline copy of the page
async function registerSw() {
  if (!("serviceWorker" in navigator)) return log("service worker: not supported");
  log("online:", navigator.onLine, "| page controlled by sw:", !!navigator.serviceWorker.controller);
  try {
    const reg = await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    log("service worker ready, scope", new URL(reg.scope).pathname);
  } catch (err) {
    log("service worker failed:", err.message);
  }
}
registerSw();

const db = await openDb();
log("db open, stores:", [...db.objectStoreNames].join(", "));
await renderList();
await storageReport();
