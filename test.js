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

const browser = window.navigator.standalone ? "home screen app" : "browser tab";
log("page loaded,", browser, "|", navigator.userAgent);

const db = await openDb();
log("db open, stores:", [...db.objectStoreNames].join(", "));
await storageReport();
