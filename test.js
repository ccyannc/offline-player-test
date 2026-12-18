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
  const gb = n => (n / 1e9).toFixed(2) + " GB";
  log("storage used", gb(usage), "of", gb(quota));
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
  await storageReport();
}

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
await storageReport();
