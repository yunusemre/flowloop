// Eklentinin flowloop'u PATH'e bakmadan başlatabilmesi (Dock'tan açılan VS Code/Cursor ~/.zshrc'yi okumaz)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launchCandidates, findNode, launchEnv } = require("../dist/launch.js");

const fsOf = (files, dirs = {}) => ({
  exists: (p) => files.includes(p) || p in dirs,
  readDir: (p) => dirs[p] ?? [],
  readFile: (p) => {
    const f = files.find((x) => x === p && typeof x === "string");
    if (p.endsWith("install.json") && files.includes(p)) return files.json;
    if (!f) throw new Error("yok");
    return "";
  },
});

test("kurulum kaydı varsa node ile doğrudan başlatılır; PATH'e node'un klasörü eklenir", () => {
  const files = ["/Users/u/.flowloop/install.json", "/Users/u/.flowloop/src/dist/src/cli.js", "/Users/u/.nvm/versions/node/v22.11.0/bin/node"];
  files.json = JSON.stringify({ dir: "/Users/u/.flowloop/src", node: "/Users/u/.nvm/versions/node/v22.11.0/bin/node" });
  const c = launchCandidates({ home: "/Users/u", platform: "darwin", env: { PATH: "/usr/bin:/bin", SHELL: "/bin/zsh" }, ...fsOf(files) });
  assert.equal(c[0].file, "/Users/u/.nvm/versions/node/v22.11.0/bin/node");
  assert.deepEqual(c[0].args, ["/Users/u/.flowloop/src/dist/src/cli.js", "ui", "--background", "--no-open"]);
  assert.equal(launchEnv(c[0], { PATH: "/usr/bin" }, "darwin").PATH, "/Users/u/.nvm/versions/node/v22.11.0/bin:/usr/bin");
  // yedek: etkileşimli giriş kabuğu (~/.zshrc okunur)
  assert.deepEqual([c[1].file, ...c[1].args], ["/bin/zsh", "-ilc", "flowloop ui --background --no-open"]);
});

test("kayıtta node yoksa (eski kurulum) nvm'deki en yeni ≥20 sürüm bulunur", () => {
  const files = ["/Users/u/.nvm/versions/node/v18.20.0/bin/node", "/Users/u/.nvm/versions/node/v20.1.0/bin/node", "/Users/u/.nvm/versions/node/v22.3.0/bin/node"];
  const dirs = { "/Users/u/.nvm/versions/node": ["v18.20.0", "v20.1.0", "v22.3.0"] };
  assert.equal(findNode({ home: "/Users/u", platform: "darwin", env: { PATH: "/usr/bin" }, ...fsOf(files, dirs) }), "/Users/u/.nvm/versions/node/v22.3.0/bin/node");
  // PATH'teki node önce gelir; hiçbiri yoksa Homebrew
  assert.equal(findNode({ home: "/Users/u", platform: "darwin", env: { PATH: "/opt/x/bin" }, ...fsOf(["/opt/x/bin/node", ...files], dirs) }), "/opt/x/bin/node");
  assert.equal(findNode({ home: "/Users/u", platform: "darwin", env: { PATH: "" }, ...fsOf(["/opt/homebrew/bin/node"]) }), "/opt/homebrew/bin/node");
});

test("elle verilen komut önce denenir; kayıt ve kabuk yedek olarak kalır", () => {
  const files = ["/Users/u/.flowloop/install.json", "/x/cli.js", "/opt/homebrew/bin/node"];
  files.json = JSON.stringify({ cli: "/x/cli.js" });
  const c = launchCandidates({ home: "/Users/u", platform: "darwin", env: { PATH: "", SHELL: "/bin/bash" }, configured: "~/bin/flowloop", ...fsOf(files) });
  assert.deepEqual(c.map((x) => x.file), ["/bin/bash", "/opt/homebrew/bin/node", "/bin/bash"]);
  assert.deepEqual(c[0].args, ["-lc", "~/bin/flowloop ui --background --no-open"]);
});

test("Windows: Program Files'taki node ve cmd yedeği", () => {
  const files = ["C:\\Users\\u\\.flowloop\\install.json", "C:\\Users\\u\\.flowloop\\src\\dist\\src\\cli.js", "C:\\Program Files\\nodejs\\node.exe"];
  files.json = JSON.stringify({ dir: "C:\\Users\\u\\.flowloop\\src" });
  const c = launchCandidates({ home: "C:\\Users\\u", platform: "win32", env: { Path: "C:\\Windows", ProgramFiles: "C:\\Program Files" }, ...fsOf(files) });
  assert.equal(c[0].file, "C:\\Program Files\\nodejs\\node.exe");
  assert.equal(launchEnv(c[0], { Path: "C:\\Windows" }, "win32").Path, "C:\\Program Files\\nodejs;C:\\Windows");
  assert.deepEqual([c[1].file, ...c[1].args], ["cmd.exe", "/d", "/s", "/c", "flowloop ui --background --no-open"]);
});

test("hiçbir kayıt yoksa sadece kabuk denenir", () => {
  const c = launchCandidates({ home: "/h", platform: "linux", env: { PATH: "" }, ...fsOf([]) });
  assert.equal(c.length, 1);
  assert.deepEqual(c[0].args, ["-ilc", "flowloop ui --background --no-open"]);
});
