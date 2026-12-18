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

// import picked files: songs.json + <id>.m4a files
export async function importFiles(files) {
  const jsonFile = files.find(f => f.name.endsWith(".json"));
  if (!jsonFile) return log("import: pick songs.json too");
  const list = JSON.parse(await jsonFile.text());
  if (list.version !== 1) return log("import: unknown songs.json version", list.version);

  const audioFiles = files.filter(f => f.name.endsWith(".m4a"));
  log(`import: ${audioFiles.length} songs, songs.json has ${list.songs.length}`);
  let ok = 0;
  for (const [i, file] of audioFiles.entries()) {
    const id = file.name.slice(0, -4);
    const entry = list.songs.find(s => s.id === id);
    if (!entry) { log(`  ${file.name}: not in songs.json, skipped`); continue; }
    try {
      const duration = await checkPlays(file);
      // convert before the transaction: awaiting mid-transaction cancels it
      const cover = await (await fetch(entry.cover)).blob();
      const tx = db.transaction(["songs", "audio"], "readwrite");
      tx.objectStore("songs").put({ id, name: entry.name, artist: entry.artist, duration, cover });
      tx.objectStore("audio").put(file, id);
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
      ok++;
      log(`  ${i + 1}/${audioFiles.length} ${id} saved (${(file.size / 1e3).toFixed(0)} KB, ${duration.toFixed(1)} s, type "${file.type}")`);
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
  audio.src = audioUrl;
  for (const li of songsEl.children) li.classList.toggle("playing", li.dataset.id === id);
  nowEl.textContent = `${song.name} — ${song.artist}`;
  log("play:", id);
  try {
    await audio.play();
  } catch (err) {
    log("play() rejected:", err.name, err.message);
  }
}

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

const db = await openDb();
log("db open, stores:", [...db.objectStoreNames].join(", "));
await renderList();
await storageReport();
