import fs from "node:fs";
import path from "node:path";

/**
 * Eklentinin `flowloop ui` sunucusunu nasıl başlatacağı.
 *
 * Dock'tan/Başlat menüsünden açılan VS Code ve Cursor kullanıcının kabuk ayarlarını (~/.zshrc: nvm, npm global
 * klasörü) okumaz; `flowloop` ve hatta `node` PATH'te olmayabilir. Bu yüzden sırayla denenir:
 *   1. Ayarda elle verilen komut (flowloop.command)
 *   2. Kurulum kaydı (~/.flowloop/install.json) → flowloop'un giriş dosyası, doğrudan node ile (PATH gerekmez)
 *   3. Kullanıcının kabuğu, etkileşimli giriş kabuğu olarak (~/.zshrc da okunur) → `flowloop`
 */
export interface Launch {
  /** Kayıtta görünen kısa açıklama */
  label: string;
  file: string;
  args: string[];
  /** node'un klasörü PATH'in başına eklenir: sunucunun başlattığı ajanlar da aynı node'u bulsun */
  pathPrefix?: string;
}

export interface LaunchEnv {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** flowloop.command ayarı; kullanıcı elle verdiyse dolu */
  configured?: string;
  exists?: (p: string) => boolean;
  readDir?: (p: string) => string[];
  readFile?: (p: string) => string;
}

const UI_ARGS = ["ui", "--background", "--no-open"];

/** "v22.11.0" / "22.11.0" → [22, 11, 0] */
const parseVersion = (v: string) => v.replace(/^v/, "").split(".").map((x) => Number.parseInt(x, 10) || 0);
const newer = (a: string, b: string) => {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

/** Bilgisayardaki node: önce kayıt, sonra PATH, sonra sürüm yöneticileri (en yeni ≥ 20) ve bilinen klasörler */
export function findNode(e: LaunchEnv, recorded?: string): string | undefined {
  const exists = e.exists ?? ((p: string) => fs.existsSync(p));
  const readDir = e.readDir ?? ((p: string) => (fs.existsSync(p) ? fs.readdirSync(p) : []));
  const win = e.platform === "win32";
  const p = win ? path.win32 : path.posix;
  const exe = win ? "node.exe" : "node";
  if (recorded && exists(recorded)) return recorded;
  const pathDirs = (e.env.PATH ?? e.env.Path ?? "").split(win ? ";" : ":").filter(Boolean);
  for (const d of pathDirs) if (exists(p.join(d, exe))) return p.join(d, exe);
  // sürüm yöneticisi klasörleri: ad sürümdür; en yeni (ve en az 20) seçilir
  const managed: [string, (v: string) => string][] = win
    ? [[p.join(e.env.APPDATA ?? p.join(e.home, "AppData", "Roaming"), "nvm"), (v) => p.join(e.env.APPDATA ?? p.join(e.home, "AppData", "Roaming"), "nvm", v, exe)]]
    : [
        [p.join(e.env.NVM_DIR ?? p.join(e.home, ".nvm"), "versions", "node"), (v) => p.join(e.env.NVM_DIR ?? p.join(e.home, ".nvm"), "versions", "node", v, "bin", exe)],
        [p.join(e.home, ".local", "share", "fnm", "node-versions"), (v) => p.join(e.home, ".local", "share", "fnm", "node-versions", v, "installation", "bin", exe)],
        [p.join(e.home, ".fnm", "node-versions"), (v) => p.join(e.home, ".fnm", "node-versions", v, "installation", "bin", exe)],
        [p.join(e.home, ".asdf", "installs", "nodejs"), (v) => p.join(e.home, ".asdf", "installs", "nodejs", v, "bin", exe)],
      ];
  for (const [dir, bin] of managed) {
    const versions = readDir(dir).filter((v) => /^v?\d+\.\d+/.test(v) && parseVersion(v)[0] >= 20 && exists(bin(v))).sort((a, b) => newer(b, a));
    if (versions.length) return bin(versions[0]);
  }
  const fixed = win
    ? [p.join(e.env.ProgramFiles ?? "C:\\Program Files", "nodejs", exe), p.join(e.env.LOCALAPPDATA ?? p.join(e.home, "AppData", "Local"), "Volta", "bin", exe)]
    : ["/opt/homebrew/bin/node", "/usr/local/bin/node", p.join(e.home, ".volta", "bin", "node"), "/usr/bin/node"];
  return fixed.find(exists);
}

/** Denenecek başlatma yolları, sırayla */
export function launchCandidates(e: LaunchEnv): Launch[] {
  const exists = e.exists ?? ((p: string) => fs.existsSync(p));
  const readFile = e.readFile ?? ((p: string) => fs.readFileSync(p, "utf8"));
  const win = e.platform === "win32";
  const p = win ? path.win32 : path.posix;
  const out: Launch[] = [];
  const shell = (cmd: string, interactive: boolean): Launch =>
    win
      ? { label: `cmd: ${cmd}`, file: "cmd.exe", args: ["/d", "/s", "/c", `${cmd} ${UI_ARGS.join(" ")}`] }
      : // giriş kabuğu (-l) .zprofile'ı, etkileşimli (-i) .zshrc'yi okur: nvm ve npm global klasörü çoğunlukla orada
        { label: `${e.env.SHELL || "/bin/zsh"} ${interactive ? "-ilc" : "-lc"}: ${cmd}`, file: e.env.SHELL || "/bin/zsh", args: [interactive ? "-ilc" : "-lc", `${cmd} ${UI_ARGS.join(" ")}`] };

  if (e.configured?.trim()) out.push(shell(e.configured.trim(), false));

  // kurulum kaydı: giriş dosyası ve node
  let rec: { node?: string; cli?: string; dir?: string } = {};
  for (const f of [p.join(e.home, ".flowloop", "install.json")]) {
    try {
      rec = JSON.parse(readFile(f));
    } catch {
      /* kayıt yok */
    }
  }
  const cli = [rec.cli, rec.dir ? p.join(rec.dir, "dist", "src", "cli.js") : undefined, p.join(e.home, ".flowloop", "src", "dist", "src", "cli.js")].find((c): c is string => !!c && exists(c));
  const node = cli ? findNode(e, rec.node) : undefined;
  if (cli && node) out.push({ label: `${node} ${cli}`, file: node, args: [cli, ...UI_ARGS], pathPrefix: p.dirname(node) });

  out.push(shell("flowloop", !win));
  return out;
}

/** Başlatılan sürecin ortamı: node'un klasörü PATH'in başında */
export function launchEnv(l: Launch, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  if (!l.pathPrefix) return env;
  const key = platform === "win32" ? Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "Path" : "PATH";
  return { ...env, [key]: [l.pathPrefix, env[key]].filter(Boolean).join(platform === "win32" ? ";" : ":") };
}
