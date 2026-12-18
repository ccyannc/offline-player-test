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

log("page loaded", navigator.userAgent);
