import { randomBytes } from "node:crypto";

/** Panel: sunucunun sayfasını çerçeveler; sayfadan gelen mesajları eklentiye, VS Code renklerini sayfaya iletir */
export function wrapperHtml(origin: string, src: string): string {
  const nonce = randomBytes(16).toString("base64");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin}; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
<style>html,body{margin:0;padding:0;height:100%;overflow:hidden;background:var(--vscode-editor-background)}iframe{border:0;width:100%;height:100vh;display:block}</style>
</head><body>
<iframe id="f" src="${src.replace(/"/g, "&quot;")}" allow="clipboard-read; clipboard-write"></iframe>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const f = document.getElementById("f");
const ORIGIN = ${JSON.stringify(origin)};
// VS Code tema değişkenleri → flowloop sayfasının değişkenleri (ilk bulunan; hiçbiri yoksa sayfanın kendi koyu/açık rengi)
const MAP = {
  "--bg": ["--vscode-editor-background"],
  "--panel": ["--vscode-sideBar-background", "--vscode-editor-background"],
  "--text": ["--vscode-foreground", "--vscode-editor-foreground"],
  "--muted": ["--vscode-descriptionForeground"],
  "--line": ["--vscode-panel-border", "--vscode-editorGroup-border", "--vscode-widget-border"],
  "--accent": ["--vscode-textLink-foreground", "--vscode-button-background"],
  "--accent-soft": ["--vscode-list-hoverBackground"],
  "--code": ["--vscode-textCodeBlock-background", "--vscode-input-background"],
  "--user": ["--vscode-button-background"],
  "--user-text": ["--vscode-button-foreground"],
  "--err": ["--vscode-errorForeground"],
  "--warn": ["--vscode-editorWarning-foreground"],
  "--ok": ["--vscode-testing-iconPassed", "--vscode-gitDecoration-addedResourceForeground"],
  "--font": ["--vscode-font-family"],
};
function theme() {
  const cs = getComputedStyle(document.documentElement);
  const vars = {};
  for (const [k, list] of Object.entries(MAP)) for (const v of list) { const x = cs.getPropertyValue(v).trim(); if (x) { vars[k] = x; break; } }
  const c = document.body.classList;
  const dark = c.contains("vscode-dark") || (c.contains("vscode-high-contrast") && !c.contains("vscode-high-contrast-light"));
  f.contentWindow.postMessage({ type: "flowloop:theme", dark, vars }, ORIGIN);
}
window.addEventListener("message", (e) => {
  const d = e.data || {};
  // eklentiden gelen (iç çerçeveden değil): panodaki metin → sayfaya
  if (e.source !== f.contentWindow) {
    if (d.type === "flowloop:paste" && typeof d.text === "string") f.contentWindow.postMessage({ type: "flowloop:paste", text: d.text }, ORIGIN);
    return;
  }
  if (e.origin !== ORIGIN) return;
  if (d.type === "flowloop:selection") { sel = typeof d.text === "string" ? d.text : ""; return; }
  if (d.type === "flowloop:ready") theme();
  else if (d.type === "flowloop:open" || d.type === "flowloop:clipboard-write" || d.type === "flowloop:clipboard-read") vscode.postMessage(d);
});
new MutationObserver(theme).observe(document.body, { attributes: true, attributeFilter: ["class"] });
// macOS'ta VS Code Cmd+C/V/X'i menüsünde yakalar ve bu çerçevede kopyala/kes/yapıştır komutu çalıştırır
// (sayfa iç çerçevede olduğu için tuşu hiç görmez): olayları burada yakalayıp sayfaya iletiyoruz.
let sel = "";
function onCopy(e, cut) {
  if (!sel) return;
  e.preventDefault();
  if (e.clipboardData) e.clipboardData.setData("text/plain", sel);
  vscode.postMessage({ type: "flowloop:clipboard-write", text: sel, via: cut ? "cut-event" : "copy-event" });
  if (cut) f.contentWindow.postMessage({ type: "flowloop:cut" }, ORIGIN);
}
document.addEventListener("copy", (e) => onCopy(e, false));
document.addEventListener("cut", (e) => onCopy(e, true));
document.addEventListener("paste", (e) => {
  const text = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
  e.preventDefault();
  if (text) f.contentWindow.postMessage({ type: "flowloop:paste", text }, ORIGIN);
  else vscode.postMessage({ type: "flowloop:clipboard-read", via: "paste-event" }); // pano verisi gelmediyse eklentiden
});
</script>
</body></html>`;
}

