import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isWindows, readText } from "./platform.js";
import { PACKAGE_ROOT } from "./roles.js";

/**
 * Kurulum kaydı (~/.flowloop/install.json, install.sh yazar) ve güncelleme.
 *
 *   mode=local   → repo klasöründen kuruldu (npm link): güncelleme = git pull + install.sh
 *   mode=managed → git kaynağı ~/.flowloop/src'ye çekildi: güncelleme = aynı kaynaktan yeniden çek ve kur
 *   mode=remote  → .tgz paketinden kuruldu: güncelleme = aynı adresten yeniden kur
 */
export interface InstallInfo {
  /** local: repo klasöründen · managed: git kaynağından ~/.flowloop/src'ye çekildi · remote: .tgz */
  mode: "local" | "managed" | "remote";
  source: string;
  dir?: string;
  commit?: string;
  version?: string;
  installedAt?: string;
  /** Kurulumda kullanılan node ve flowloop'un giriş dosyası (editör eklentisi PATH'e bakmadan bunlarla başlatır) */
  node?: string;
  cli?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function installFile(home = os.homedir()): string {
  return path.join(home, ".flowloop", "install.json");
}

export function readInstallInfo(home = os.homedir()): InstallInfo | undefined {
  // eski adla (kgflow) yapılmış kurulumun kaydı da okunur
  for (const f of [installFile(home), path.join(home, ".kgflow", "install.json")]) {
    try {
      const j = JSON.parse(readText(f)) as InstallInfo;
      if (j.source) return j;
    } catch {
      /* sıradaki */
    }
  }
  return undefined;
}

export function currentVersion(): string {
  try {
    return JSON.parse(readText(path.join(PACKAGE_ROOT, "package.json"))).version;
  } catch {
    return "?";
  }
}

/** "git+ssh://host/x.git#dal" → { url: "ssh://host/x.git", ref: "dal" }; .tgz → undefined */
export function gitRemote(source: string): { url: string; ref: string } | undefined {
  if (/\.(tgz|tar\.gz)$/.test(source)) return undefined;
  const rest = source.startsWith("git+") ? source.slice(4) : source;
  const i = rest.indexOf("#");
  return i < 0 ? { url: rest, ref: "HEAD" } : { url: rest.slice(0, i), ref: rest.slice(i + 1) };
}

function git(args: string[], cwd?: string, timeoutMs = 8000) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

/** Kaynaktaki en son commit (bulunamazsa undefined). Ağ yoksa sessizce vazgeçer. */
export function latestCommit(info: InstallInfo): string | undefined {
  if (info.mode === "local") {
    const up = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], info.source);
    if (!up.ok || !up.out.includes("/")) return undefined;
    const [remote, ...branch] = up.out.split("/");
    const r = git(["ls-remote", remote, `refs/heads/${branch.join("/")}`], info.source);
    return r.ok ? r.out.split(/\s/)[0] || undefined : undefined;
  }
  const g = gitRemote(info.source);
  if (!g) return undefined;
  const ref = g.ref === "HEAD" ? "HEAD" : `refs/heads/${g.ref}`;
  const r = git(["ls-remote", g.url, ref]);
  return r.ok ? r.out.split(/\s/)[0] || undefined : undefined;
}

/** Kurulu commit: local'de çalışma kopyasının HEAD'i, remote'ta kurulum anındaki commit. */
export function installedCommit(info: InstallInfo): string | undefined {
  const dir = info.mode === "local" ? info.source : info.mode === "managed" ? info.dir : undefined;
  if (dir) {
    const r = git(["rev-parse", "HEAD"], dir);
    if (r.ok) return r.out;
  }
  return info.commit || undefined;
}

/**
 * Günde en fazla bir kez yeni sürüm olup olmadığına bakar; varsa kullanıcıya gösterilecek mesajı döner.
 * FLOWLOOP_NO_UPDATE_CHECK=1 ile kapatılır. Hata/ağ yokluğu sessizce yok sayılır.
 */
export function updateNotice(home = os.homedir(), now = Date.now(), check: (i: InstallInfo) => string | undefined = latestCommit): string | undefined {
  if (process.env.FLOWLOOP_NO_UPDATE_CHECK) return undefined;
  const info = readInstallInfo(home);
  if (!info) return undefined;
  const cacheFile = path.join(home, ".flowloop", "update-check.json");
  let cache: { checkedAt?: number; latest?: string } = {};
  try {
    cache = JSON.parse(readText(cacheFile));
  } catch {
    /* ilk kontrol */
  }
  let latest = cache.latest;
  if (!cache.checkedAt || now - cache.checkedAt > DAY_MS) {
    latest = check(info);
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify({ checkedAt: now, latest }));
    } catch {
      /* önemsiz */
    }
  }
  const mine = installedCommit(info);
  if (!latest || !mine || latest === mine) return undefined;
  if (info.mode === "local" && git(["merge-base", "--is-ancestor", latest, mine], info.source).ok) return undefined; // yerelde daha yeni
  return `flowloop'un yeni bir sürümü var (${latest.slice(0, 7)}). Güncellemek için: flowloop update`;
}

function runPs1(file: string, env: NodeJS.ProcessEnv) {
  return spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { stdio: "inherit", env });
}

/** Güncellemeyi yapar; kullanıcıya akışı doğrudan gösterir. Dönüş: çıkış kodu. */
export function runUpdate(home = os.homedir(), log: (s: string) => void = console.log): number {
  const info = readInstallInfo(home);
  const before = currentVersion();
  if (!info) {
    log("Kurulum kaydı bulunamadı (~/.flowloop/install.json). flowloop'u install.sh ile bir kez yeniden kur:");
    if (isWindows()) log('  git clone https://github.com/yunusemre/flowloop.git "$HOME\\.flowloop\\src"; powershell -ExecutionPolicy Bypass -File "$HOME\\.flowloop\\src\\install.ps1"');
    else log("  git clone https://github.com/yunusemre/flowloop.git ~/.flowloop/src && ~/.flowloop/src/install.sh");
    log("  (flowloop'u kendi klasörüne clone'ladıysan, o klasörde: ./install.sh)");
    return 1;
  }
  const c0 = installedCommit(info)?.slice(0, 7);
  const env = { ...process.env, FLOWLOOP_UPDATING: "1" };
  let r;
  if (info.mode === "local") {
    log(`Kaynak: ${info.source} (yerel repo) → git pull`);
    const pull = spawnSync("git", ["pull", "--ff-only"], { cwd: info.source, stdio: "inherit" });
    if (pull.status !== 0) {
      log("git pull başarısız (yerelde commit'lenmemiş değişiklik ya da ayrışmış branch olabilir).");
      return 1;
    }
    r = isWindows() ? runPs1(path.join(info.source, "install.ps1"), env) : spawnSync("bash", [path.join(info.source, "install.sh")], { stdio: "inherit", env });
  } else if (isWindows()) {
    log(`Kaynak: ${info.source}`);
    // kurulum sırasında paket klasörü değişebilir: betik geçici bir kopyadan çalıştırılır
    const tmp = path.join(os.tmpdir(), `flowloop-install-${process.pid}.ps1`);
    fs.copyFileSync(path.join(PACKAGE_ROOT, "install.ps1"), tmp);
    try {
      r = runPs1(tmp, { ...env, FLOWLOOP_SOURCE: info.source });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  } else {
    log(`Kaynak: ${info.source}`);
    // install.sh'ı "curl | bash" gibi stdin'den çalıştır: kurulum sırasında dosyanın kendisi değişse de etkilenmez
    const script = readText(path.join(PACKAGE_ROOT, "install.sh"));
    r = spawnSync("bash", ["-s"], { input: script, stdio: ["pipe", "inherit", "inherit"], env: { ...env, FLOWLOOP_SOURCE: info.source } });
  }
  if (r.status !== 0) return r.status ?? 1;
  fs.rmSync(path.join(home, ".flowloop", "update-check.json"), { force: true });
  const now = readInstallInfo(home);
  const after = now?.version ?? "?";
  const c1 = now ? installedCommit(now)?.slice(0, 7) : undefined;
  const changed = after !== before || (c0 && c1 && c0 !== c1);
  log(changed ? `Güncellendi: flowloop ${before}${c0 ? ` (${c0})` : ""} → ${after}${c1 ? ` (${c1})` : ""}` : `Zaten güncel: flowloop ${after}${c1 ? ` (${c1})` : ""}`);
  return 0;
}
