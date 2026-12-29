/**
 * flowloop VS Code eklentisi (VS Code ve Cursor).
 *
 * İnce bir istemci: arka planda `flowloop ui` sunucusu çalışır (yoksa eklenti başlatır), eklenti aynı sohbet
 * arayüzünü editörün içinde bir panelde gösterir. Orchestrator, roller ve güvenlik modeli değişmez; terminal,
 * tarayıcı ve eklenti aynı motoru kullanır.
 *
 * Eklentinin eklediği: açık çalışma alanının proje olarak kaydı, dosya adlarına tıklayınca editörde açma,
 * VS Code teması, durum çubuğu ve "cevabın bekleniyor" bildirimi.
 */
import * as vscode from "vscode";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launchCandidates, launchEnv, type Launch } from "./launch";
import { wrapperHtml } from "./wrapper";

/** Eklentinin metinleri: VS Code/Cursor Türkçeyse Türkçe, değilse İngilizce. Panel de bu dili `?lang=` ile alır. */
const isTr = (): boolean => /^tr\b/i.test(vscode.env.language);
const t = (tr: string, en: string): string => (isTr() ? tr : en);

interface UiState {
  token: string;
  port?: number;
  pid?: number;
}
interface Status {
  running: number;
  waiting: number;
  sessions: { id: string; kind: string; project: string; title: string; status: string; step?: string }[];
}

const STATE_FILE = path.join(os.homedir(), ".flowloop", "ui.json");
const CONFIG_FILE = path.join(".flowloop", "flowloop.yaml");

let panel: vscode.WebviewPanel | undefined;
let statusItem: vscode.StatusBarItem;
let timer: NodeJS.Timeout | undefined;
let lastWaiting = new Set<string>();
let starting: Promise<UiState> | undefined;
let out: vscode.OutputChannel;

export function activate(ctx: vscode.ExtensionContext): void {
  out = vscode.window.createOutputChannel("flowloop");
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusItem.command = "flowloop.open";
  statusItem.text = "$(hubot) flowloop";
  statusItem.tooltip = t("flowloop panelini aç", "Open the flowloop panel");
  statusItem.show();
  // etkinlik çubuğundaki flowloop ikonu: süren işler; ikona tıklayınca panel açılır
  const tree = vscode.window.createTreeView("flowloop.sessions", { treeDataProvider: sessionsView });
  tree.onDidChangeVisibility((e) => {
    if (e.visible && !panel) void openPanel(ctx);
  }, null, ctx.subscriptions);
  ctx.subscriptions.push(tree);
  ctx.subscriptions.push(
    out,
    statusItem,
    vscode.commands.registerCommand("flowloop.open", () => openPanel(ctx)),
    vscode.commands.registerCommand("flowloop.openInBrowser", async () => {
      const st = await ensureServer();
      await vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${st.port}/#t=${st.token}`));
    }),
    vscode.commands.registerCommand("flowloop.showLog", () => out.show()),
    { dispose: () => timer && clearInterval(timer) },
  );
  // sunucu zaten çalışıyorsa durum çubuğu hemen dolar; çalışmıyorsa panel açılınca başlatılır
  startPolling();
}

export function deactivate(): void {
  if (timer) clearInterval(timer);
}

// ───────────── sunucu ─────────────

function readState(): UiState | undefined {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as UiState;
    return typeof j.token === "string" && j.token.length >= 16 ? j : undefined;
  } catch {
    return undefined;
  }
}

async function api<T>(st: UiState, method: string, p: string, body?: unknown, timeoutMs = 3000): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${st.port}${p}`, {
    method,
    headers: { "x-flowloop-token": st.token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}

async function alive(st: UiState | undefined): Promise<boolean> {
  if (!st?.port) return false;
  try {
    await api(st, "GET", "/api/status", undefined, 1500);
    return true;
  } catch {
    return false;
  }
}

/** Çalışan sunucu; yoksa `flowloop ui --background` ile başlatır (terminal açmadan) */
async function ensureServer(): Promise<UiState> {
  const st = readState();
  if (await alive(st)) return st!;
  starting ??= (async () => {
    // ayar sadece kullanıcı elle verdiyse kullanılır; varsayılan "flowloop" ile PATH'e bağlı kalınmaz
    const s = vscode.workspace.getConfiguration("flowloop").inspect<string>("command");
    const configured = [s?.workspaceFolderValue, s?.workspaceValue, s?.globalValue].find((v) => v && v.trim() && v.trim() !== "flowloop");
    const tries = launchCandidates({ home: os.homedir(), platform: process.platform, env: process.env, configured });
    let last = -1;
    for (const l of tries) {
      out.appendLine(t(`flowloop arayüzü başlatılıyor: ${l.label}`, `starting the flowloop UI: ${l.label}`));
      last = await runLaunch(l);
      const now = readState();
      if (last === 0 && (await alive(now))) return now!;
      out.appendLine(t(`  olmadı (çıkış ${last}); sıradaki yol deneniyor`, `  failed (exit ${last}); trying the next way`));
    }
    throw new Error(
      t(
        `flowloop arayüzü başlatılamadı (çıkış ${last}). flowloop kurulu mu? Kuruluysa komutun tam yolunu flowloop.command ayarına yaz. Ayrıntı: "flowloop: Kaydı göster".`,
        `Couldn't start the flowloop UI (exit ${last}). Is flowloop installed? If it is, put the command's full path in the flowloop.command setting. Details: "flowloop: Show log".`,
      ),
    );
  })().finally(() => (starting = undefined));
  return starting;
}

/** Bir başlatma yolunu dener; çıktı kayda yazılır (adresteki anahtar gizlenir) */
async function runLaunch(l: Launch): Promise<number> {
  const child = spawn(l.file, l.args, { windowsHide: true, env: launchEnv(l, process.env, process.platform) });
  let log = "";
  child.stdout?.on("data", (d) => (log += d));
  child.stderr?.on("data", (d) => (log += d));
  const code = await new Promise<number>((resolve) => {
    child.on("error", (e) => ((log += String(e)), resolve(-1)));
    child.on("close", (c) => resolve(c ?? -1));
  });
  out.append(log.replace(/#t=[\w-]+/g, "#t=…").split("\n").filter(Boolean).map((x) => `  ${x}`).join("\n") + (log ? "\n" : ""));
  return code;
}

/** Açık çalışma alanındaki flowloop kurulu klasörler projeye eklenir; ilki seçili gelir */
/** Altında (iki seviyeye kadar) flowloop kurulu bir repo olan klasör: workspace (sunucu ilk sıraya workspace kaydını koyar) */
function isWorkspaceDir(dir: string): boolean {
  const skip = new Set(["node_modules", ".git", "bin", "obj", "dist", "build"]);
  const look = (d: string, depth: number): boolean => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return false;
    }
    return entries.some((e) => {
      if (!e.isDirectory() || e.name.startsWith(".") || skip.has(e.name)) return false;
      const sub = path.join(d, e.name);
      if (fs.existsSync(path.join(sub, CONFIG_FILE))) return true;
      return depth < 2 && !fs.existsSync(path.join(sub, ".git")) && look(sub, depth + 1);
    });
  };
  return look(dir, 1);
}

async function registerWorkspace(st: UiState): Promise<string | undefined> {
  let first: string | undefined;
  const active = vscode.window.activeTextEditor ? vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri) : undefined;
  const folders = [...(active ? [active] : []), ...(vscode.workspace.workspaceFolders ?? []).filter((f) => f !== active)];
  for (const f of folders) {
    // flowloop kurulu bir repo ya da altında flowloop kurulu repolar olan bir workspace klasörü
    if (f.uri.scheme !== "file" || !(fs.existsSync(path.join(f.uri.fsPath, CONFIG_FILE)) || isWorkspaceDir(f.uri.fsPath))) continue;
    try {
      const r = await api<{ added: { name: string }[] }>(st, "POST", "/api/projects", { path: f.uri.fsPath });
      first ??= r.added[0]?.name;
    } catch (e) {
      out.appendLine(`Proje eklenemedi (${f.uri.fsPath}): ${(e as Error).message}`);
    }
  }
  return first;
}

// ───────────── panel ─────────────

async function openPanel(ctx: vscode.ExtensionContext): Promise<void> {
  if (panel) {
    panel.reveal();
    return;
  }
  let st: UiState;
  try {
    st = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: t("flowloop başlatılıyor", "Starting flowloop") }, () => ensureServer());
  } catch (e) {
    const showLog = t("Kaydı göster", "Show log");
    const openSetting = t("Ayarı aç", "Open setting");
    const pick = await vscode.window.showErrorMessage((e as Error).message, showLog, openSetting);
    if (pick === showLog) out.show();
    if (pick === openSetting) void vscode.commands.executeCommand("workbench.action.openSettings", "flowloop.command");
    return;
  }
  const project = await registerWorkspace(st);
  const local = vscode.Uri.parse(`http://127.0.0.1:${st.port}/?embed=vscode&lang=${encodeURIComponent(vscode.env.language)}${project ? `&project=${encodeURIComponent(project)}` : ""}`);
  const ext = await vscode.env.asExternalUri(local); // uzak bağlantıda port yönlendirilir; yerelde aynı adres
  const origin = `${ext.scheme}://${ext.authority}`;
  const src = `${ext.toString(true)}#t=${st.token}`;

  panel = vscode.window.createWebviewPanel("flowloop", "flowloop", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, {
    enableScripts: true,
    retainContextWhenHidden: true, // canlı akış ve yazılan yorumlar panel gizlenince kaybolmasın
  });
  panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, "media", "icon.svg");
  panel.webview.html = wrapperHtml(origin, src);
  panel.onDidDispose(() => (panel = undefined), null, ctx.subscriptions);
  panel.webview.onDidReceiveMessage((m) => onMessage(m), null, ctx.subscriptions);
  startPolling();
}

async function onMessage(m: { type?: string; path?: string; line?: number; roots?: string[]; text?: string; via?: string }): Promise<void> {
  // pano: panelin iç çerçevesi panoya doğrudan erişemez; VS Code'un panosu kullanılır
  if (m?.type === "flowloop:clipboard-write" && typeof m.text === "string") {
    await vscode.env.clipboard.writeText(m.text.slice(0, 5_000_000));
    out.appendLine(t(`pano: kopyalandı (${m.text.length} karakter, ${m.via ?? "kısayol"})`, `clipboard: copied (${m.text.length} chars, ${m.via ?? "shortcut"})`));
    return;
  }
  if (m?.type === "flowloop:clipboard-read") {
    const text = await vscode.env.clipboard.readText();
    out.appendLine(t(`pano: yapıştırma istendi (${text.length} karakter, ${m.via ?? "kısayol"})`, `clipboard: paste requested (${text.length} chars, ${m.via ?? "shortcut"})`));
    void panel?.webview.postMessage({ type: "flowloop:paste", text });
    return;
  }
  if (m?.type !== "flowloop:open" || typeof m.path !== "string") return;
  const candidates = path.isAbsolute(m.path)
    ? [m.path]
    : (m.roots ?? []).filter((r) => typeof r === "string" && path.isAbsolute(r)).map((r) => path.join(r, m.path!));
  const file = candidates.find((c) => {
    try {
      return fs.statSync(c).isFile();
    } catch {
      return false;
    }
  });
  if (!file) {
    void vscode.window.showWarningMessage(t(`flowloop: ${m.path} bulunamadı.`, `flowloop: ${m.path} not found.`));
    return;
  }
  const line = Math.max(0, (m.line ?? 1) - 1);
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const range = new vscode.Range(line, 0, line, 0);
  // panelin yanındaki sütunda: sohbet açık kalır
  const column = panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
  await vscode.window.showTextDocument(doc, { viewColumn: column, selection: range, preview: true });
}

// ───────────── durum çubuğu ─────────────

function startPolling(): void {
  if (timer) return;
  const tick = async () => {
    const st = readState();
    let s: Status | undefined;
    try {
      s = st?.port ? await api<Status>(st, "GET", "/api/status", undefined, 1500) : undefined;
    } catch {
      s = undefined;
    }
    render(s);
  };
  void tick();
  timer = setInterval(tick, 3000);
}

/** Yan görünüm: süren ve cevap bekleyen işler; tıklayınca panel */
class SessionsView implements vscode.TreeDataProvider<Status["sessions"][number]> {
  private items: Status["sessions"] = [];
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  set(items: Status["sessions"]): void {
    const key = (x: Status["sessions"]) => x.map((i) => `${i.id}:${i.status}:${i.step ?? ""}`).join("|");
    if (key(items) === key(this.items)) return;
    this.items = items;
    this.emitter.fire();
  }
  getChildren(): Status["sessions"] {
    return this.items;
  }
  getTreeItem(x: Status["sessions"][number]): vscode.TreeItem {
    const it = new vscode.TreeItem(x.title);
    const step = x.step ? x.step.replace(/^\d\/\d\s+/, "").split(/\s{2,}/)[0] : "";
    it.description = x.status === "waiting" ? t("cevabın bekleniyor", "waiting for your answer") : step || (x.kind === "ask" ? t("cevaplıyor", "answering") : t("sürüyor", "running"));
    it.tooltip = `${x.project} · ${x.title}`;
    it.iconPath = new vscode.ThemeIcon(x.status === "waiting" ? "bell" : "sync~spin", x.status === "waiting" ? new vscode.ThemeColor("charts.yellow") : undefined);
    it.command = { command: "flowloop.open", title: t("Paneli aç", "Open panel") };
    return it;
  }
}
const sessionsView = new SessionsView();

function render(s: Status | undefined): void {
  sessionsView.set(s?.sessions ?? []);
  if (!s) {
    statusItem.text = "$(hubot) flowloop";
    statusItem.tooltip = t("flowloop panelini aç (arayüz çalışmıyorsa başlatılır)", "Open the flowloop panel (starts the UI if it isn't running)");
    statusItem.backgroundColor = undefined;
    lastWaiting = new Set();
    return;
  }
  const waiting = s.sessions.filter((x) => x.status === "waiting");
  const running = s.sessions.filter((x) => x.status === "running");
  const short = (t: string) => (t.length > 40 ? t.slice(0, 39) + "…" : t);
  const step = (x: Status["sessions"][number]) => (x.step ? x.step.replace(/^\d\/\d\s+/, "").split(/\s{2,}/)[0] : "");
  if (waiting.length) {
    statusItem.text = `$(bell) flowloop: ${t("cevabın bekleniyor", "waiting for your answer")}${waiting.length > 1 ? ` (${waiting.length})` : ` · ${short(waiting[0].title)}`}`;
    statusItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
  } else if (running.length) {
    statusItem.text = `$(sync~spin) flowloop: ${running.length > 1 ? t(`${running.length} iş sürüyor`, `${running.length} tasks running`) : `${short(running[0].title)}${step(running[0]) ? ` · ${step(running[0])}` : ""}`}`;
    statusItem.backgroundColor = undefined;
  } else {
    statusItem.text = "$(hubot) flowloop";
    statusItem.backgroundColor = undefined;
  }
  statusItem.tooltip = [...waiting, ...running].map((x) => `${x.status === "waiting" ? "⏳ " + t("cevabın bekleniyor", "waiting for your answer") : "▶ " + t("sürüyor", "running")} · ${x.project} · ${x.title}`).join("\n") || t("flowloop panelini aç", "Open the flowloop panel");
  // yeni bekleyen soru: bildirim (panel öndeyse gerek yok)
  const now = new Set(waiting.map((x) => x.id));
  const fresh = waiting.filter((x) => !lastWaiting.has(x.id));
  lastWaiting = now;
  if (fresh.length && !panel?.visible) {
    void vscode.window.showInformationMessage(`flowloop: ${t("cevabın bekleniyor", "waiting for your answer")} — ${fresh[0].project} · ${fresh[0].title}`, t("Aç", "Open")).then((a) => {
      if (a) void vscode.commands.executeCommand("flowloop.open");
    });
  }
}
