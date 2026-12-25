import { spawnSync } from "node:child_process";
import { git } from "./git.js";
import { parseRemote } from "./remote.js";
import { getCredential } from "./secrets.js";

/**
 * PR okuma ve satır yorumu yazma: Bitbucket Cloud ve GitHub için ortak arayüz.
 * flowloop buradan PR açmaz, onaylamaz, merge etmez; sadece okur ve kullanıcının seçtiği yorumları yazar.
 */
export class ReviewError extends Error {}

export type HostKind = "bitbucket" | "github";
export const HOST_LABEL: Record<HostKind, string> = { bitbucket: "Bitbucket", github: "GitHub" };

export interface PrRef {
  host: HostKind;
  /** workspace/repo ya da owner/repo */
  repo: string;
  id: number;
}

export interface PrInfo {
  title: string;
  description: string;
  author: string;
  url: string;
  open: boolean;
  source: string;
  target: string;
  /** PR'ın son commit'i (Bitbucket kısa hash döner) */
  headSha: string;
  /** Kaynak branch'i yerel repoya çekmek için git ref'i; başka repodan (fork) geliyorsa ve çekilemiyorsa undefined */
  fetchRef?: string;
}

export interface PrComment {
  path: string;
  /** Dosyanın yeni hâlindeki satır */
  line?: number;
  body: string;
}

export interface PrHost {
  readonly ref: PrRef;
  info(): Promise<PrInfo>;
  /** PR'ın git biçimindeki farkı */
  diff(): Promise<string>;
  /** Var olan satır yorumları (tekrar yazmamak için) */
  comments(): Promise<PrComment[]>;
  /** Yeni hâldeki bir satıra yorum yazar */
  comment(c: { path: string; line: number; body: string; headSha: string }): Promise<void>;
}

const HOSTS: Record<string, HostKind> = { "bitbucket.org": "bitbucket", "github.com": "github" };

/** PR bağlantısı: bitbucket.org/ws/repo/pull-requests/12 ya da github.com/owner/repo/pull/12 (sonrası yok sayılır) */
export function parsePrUrl(input: string): PrRef | undefined {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return undefined;
  }
  const host = HOSTS[u.hostname.toLowerCase().replace(/^www\./, "")];
  const m = /^\/([\w.-]+)\/([\w.-]+)\/(pull-requests|pull)\/(\d+)(?:\/|$)/.exec(u.pathname);
  if (!host || !m || (m[3] === "pull") !== (host === "github")) return undefined;
  return { host, repo: `${m[1]}/${m[2]}`, id: Number(m[4]) };
}

/** Reponun origin'i hangi serviste ve hangi repo */
export function repoRemote(root: string): { host?: HostKind; repo: string } | undefined {
  const p = parseRemote(git(["config", "--get", "remote.origin.url"], root).stdout.trim());
  if (!p) return undefined;
  // SSH takma adı (ör. git@bitbucket-is:ws/repo) adından tanınır
  const host = HOSTS[p.host] ?? (/bitbucket/.test(p.host) ? "bitbucket" : /github/.test(p.host) ? "github" : undefined);
  return { host, repo: p.repo };
}

/** Bağlantı ya da sadece numara (12, #12); numarada repo origin'den bulunur */
export function resolvePrRef(input: string, root: string): PrRef {
  const url = parsePrUrl(input);
  if (url) return url;
  const n = /^#?(\d+)$/.exec(input.trim());
  if (!n) throw new ReviewError("PR bağlantısını ya da numarasını ver, ör. https://bitbucket.org/ekip/repo/pull-requests/12 ya da https://github.com/ekip/repo/pull/12");
  const r = repoRemote(root);
  if (!r?.host) throw new ReviewError("Bu reponun origin adresi Bitbucket Cloud ya da GitHub değil; PR'ın tam bağlantısını ver.");
  return { host: r.host, repo: r.repo, id: Number(n[1]) };
}

/** PR bu yerel repoya mı ait */
export function sameRepo(ref: PrRef, root: string): boolean {
  const r = repoRemote(root);
  return !!r && r.repo.toLowerCase() === ref.repo.toLowerCase() && (!r.host || r.host === ref.host);
}

// ───────────── istek ─────────────

export type HttpFn = (url: string, init: { method?: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

const TIMEOUT_MS = 30_000;
/** Sayfalanan listelerde güvenlik sınırı */
const MAX_PAGES = 20;

const SETUP_HINT: Record<HostKind, string> = { bitbucket: "flowloop setup bitbucket", github: "flowloop setup github" };

async function request(kind: HostKind, http: HttpFn, url: string, init: Parameters<HttpFn>[1]) {
  let r: Awaited<ReturnType<HttpFn>>;
  try {
    r = await http(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new ReviewError(`${HOST_LABEL[kind]}'a ulaşılamadı: ${(e as Error).message}`);
  }
  if (r.ok) return r;
  if (r.status === 401) throw new ReviewError(`${HOST_LABEL[kind]} girişi geçersiz (401). Token'ı yenile: ${SETUP_HINT[kind]}`);
  if (r.status === 403) throw new ReviewError(`${HOST_LABEL[kind]} izin vermedi (403): token'ın izinleri eksik ya da istek sınırı doldu. İzinler için: ${SETUP_HINT[kind]}`);
  if (r.status === 404) throw new ReviewError(`${HOST_LABEL[kind]}'ta bulunamadı (404): PR yok ya da token'ın bu repoya erişimi yok.`);
  throw new ReviewError(`${HOST_LABEL[kind]} ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

// ───────────── Bitbucket Cloud ─────────────

export const BITBUCKET_API = "https://api.bitbucket.org/2.0";
export const basicAuth = (email: string, token: string) => "Basic " + Buffer.from(`${email}:${token}`).toString("base64");

class BitbucketPr implements PrHost {
  private base: string;
  constructor(readonly ref: PrRef, private auth: string, private http: HttpFn) {
    this.base = `${BITBUCKET_API}/repositories/${ref.repo}/pullrequests/${ref.id}`;
  }
  private call(url: string, init: { method?: string; body?: string; accept?: string } = {}) {
    return request("bitbucket", this.http, url, {
      method: init.method,
      body: init.body,
      headers: { Authorization: this.auth, Accept: init.accept ?? "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
  }
  async info(): Promise<PrInfo> {
    const j = await (await this.call(this.base)).json();
    const own = String(j.source?.repository?.full_name ?? "").toLowerCase() === this.ref.repo.toLowerCase();
    const source = String(j.source?.branch?.name ?? "");
    return {
      title: j.title ?? "", description: j.description ?? "", author: j.author?.display_name ?? "?",
      url: j.links?.html?.href ?? `https://bitbucket.org/${this.ref.repo}/pull-requests/${this.ref.id}`,
      open: j.state === "OPEN", source, target: j.destination?.branch?.name ?? "", headSha: String(j.source?.commit?.hash ?? ""),
      fetchRef: own && source ? `refs/heads/${source}` : undefined,
    };
  }
  async diff() {
    return (await this.call(`${this.base}/diff`, { accept: "text/plain" })).text();
  }
  async comments() {
    const out: PrComment[] = [];
    let url: string | undefined = `${this.base}/comments?pagelen=100`;
    for (let i = 0; url && i < MAX_PAGES; i++) {
      const j: any = await (await this.call(url)).json();
      for (const c of j.values ?? []) if (!c.deleted && c.inline?.path) out.push({ path: c.inline.path, line: c.inline.to ?? undefined, body: c.content?.raw ?? "" });
      // sonraki sayfa adresi cevaptan gelir: token başka bir adrese gitmesin
      url = typeof j.next === "string" && j.next.startsWith(`${BITBUCKET_API}/`) ? j.next : undefined;
    }
    return out;
  }
  async comment(c: { path: string; line: number; body: string }) {
    // sadece "to": yeni hâldeki satır ("from" da verilirse Bitbucket "to"yu yok sayar)
    await this.call(`${this.base}/comments`, { method: "POST", body: JSON.stringify({ content: { raw: c.body }, inline: { path: c.path, to: c.line } }) });
  }
}

// ───────────── GitHub ─────────────

export const GITHUB_API = "https://api.github.com";

class GithubPr implements PrHost {
  private base: string;
  constructor(readonly ref: PrRef, private token: string, private http: HttpFn) {
    this.base = `${GITHUB_API}/repos/${ref.repo}/pulls/${ref.id}`;
  }
  private call(url: string, init: { method?: string; body?: string; accept?: string } = {}) {
    return request("github", this.http, url, {
      method: init.method,
      body: init.body,
      headers: { Authorization: `Bearer ${this.token}`, Accept: init.accept ?? "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "flowloop", ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
  }
  async info(): Promise<PrInfo> {
    const j = await (await this.call(this.base)).json();
    return {
      title: j.title ?? "", description: j.body ?? "", author: j.user?.login ?? "?", url: j.html_url ?? `https://github.com/${this.ref.repo}/pull/${this.ref.id}`,
      open: j.state === "open", source: j.head?.ref ?? "", target: j.base?.ref ?? "", headSha: String(j.head?.sha ?? ""),
      fetchRef: `refs/pull/${this.ref.id}/head`, // fork'tan gelen PR'da da çalışır
    };
  }
  async diff() {
    return (await this.call(this.base, { accept: "application/vnd.github.diff" })).text();
  }
  async comments() {
    const out: PrComment[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const j = await (await this.call(`${this.base}/comments?per_page=100&page=${page}`)).json();
      for (const c of j) out.push({ path: c.path, line: c.side === "LEFT" ? undefined : c.line ?? undefined, body: c.body ?? "" });
      if (j.length < 100) break;
    }
    return out;
  }
  async comment(c: { path: string; line: number; body: string; headSha: string }) {
    await this.call(`${this.base}/comments`, { method: "POST", body: JSON.stringify({ body: c.body, commit_id: c.headSha, path: c.path, line: c.line, side: "RIGHT" }) });
  }
}

// ───────────── kimlik ─────────────

export function bitbucketAuth(): { email: string; token: string } | undefined {
  const token = getCredential("BITBUCKET_API_TOKEN");
  // Bitbucket ve Jira aynı Atlassian hesabını kullanır; e-posta ayrıca girilmediyse Jira'daki alınır
  const email = getCredential("BITBUCKET_EMAIL") ?? getCredential("JIRA_EMAIL");
  return token && email ? { email, token } : undefined;
}

/** GITHUB_TOKEN / kayıtlı token, yoksa GitHub CLI girişi */
export function githubToken(): string | undefined {
  const own = getCredential("GITHUB_TOKEN");
  if (own) return own;
  const r = spawnSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || undefined : undefined;
}

export type HostFactory = (ref: PrRef) => PrHost;

export const openPr: HostFactory = (ref) => {
  const http: HttpFn = (u, i) => fetch(u, i) as any;
  if (ref.host === "bitbucket") {
    const a = bitbucketAuth();
    if (!a) throw new ReviewError(`Bitbucket PR'larını okumak için token gerekli. Kurmak için: ${SETUP_HINT.bitbucket}`);
    return new BitbucketPr(ref, basicAuth(a.email, a.token), http);
  }
  const t = githubToken();
  if (!t) throw new ReviewError(`GitHub PR'larını okumak için giriş gerekli. "gh auth login" yap ya da: ${SETUP_HINT.github}`);
  return new GithubPr(ref, t, http);
};

/** Testler için: kimlik ve http dışarıdan */
export function makePr(ref: PrRef, auth: { email?: string; token: string }, http: HttpFn): PrHost {
  return ref.host === "bitbucket" ? new BitbucketPr(ref, basicAuth(auth.email ?? "", auth.token), http) : new GithubPr(ref, auth.token, http);
}
