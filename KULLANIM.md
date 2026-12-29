# flowloop Kullanım Kılavuzu

flowloop bir geliştirme görevini beş rollü bir AI ekibine yaptırır ve sonucu push'lanmış bir branch ile PR bağlantısı olarak teslim eder. Görev Jira'dan geldiyse kayda özet bir yorum da yazar. Merge her zaman insandadır.

## Nereden başlamalı

| Durumun | Oku |
|---|---|
| İlk kez kuruyorum | [1. Gereksinimler](#1-gereksinimler) → [2. Kurulum](#2-kurulum) → [3. Hesaplar](#3-hesap-bilgileri-flowloop-setup) → [4. Projeye eklemek](#4-bir-projeye-eklemek-proje-başına-bir-kez) → [5. Baştan sona ilk görev](#5-baştan-sona-ilk-görev) |
| Jira kullanmıyorum | [Jira kullanmıyorsan](#jira-kullanmıyorsan) ve [Görevi dosyadan vermek](#görevi-dosyadan-vermek-jirasız) |
| GitHub ya da GitLab kullanıyorum | [Push erişimi](#push-erişimi-github-gitlab-bitbucket) |
| Projem Python, Go… | [Tanınmayan teknolojiler](#tanınmayan-teknolojiler) |
| Terminal yerine tarayıcı ya da VS Code istiyorum | [10. Sohbet arayüzü](#10-sohbet-arayüzü-flowloop-ui) |
| Açık bir PR'ı inceletmek istiyorum | [Kod review](#kod-review) |
| Rollerin hangi modelle çalışacağını seçmek istiyorum | [Model seçimi](#model-seçimi) (isteğe bağlı) |
| Bir şey çalışmadı | [13. Sorun giderme](#13-sorun-giderme) |
| Kodum nereye gidiyor, güvenli mi | [14. Güvenlik ve veri](#14-güvenlik-ve-veri) |
| Kaldırmak istiyorum | [Kaldırma](#kaldırma) |

## Bölümler

- **Başlangıç:** [1. Gereksinimler](#1-gereksinimler) · [2. Kurulum](#2-kurulum) · [3. Hesap bilgileri](#3-hesap-bilgileri-flowloop-setup) · [4. Bir projeye eklemek](#4-bir-projeye-eklemek-proje-başına-bir-kez) · [5. Baştan sona ilk görev](#5-baştan-sona-ilk-görev)
- **Kullanım:** [6. Günlük kullanım](#6-günlük-kullanım) · [7. Workspace](#7-workspace-proje-seçmeden-çalışmak) · [8. Birbirine bağımlı projeler](#8-birbirine-bağımlı-projeler) · [9. Claude yerine Cursor ya da Codex](#9-claude-yerine-cursor-ya-da-codex-rol-başına-araç) · [10. Sohbet arayüzü](#10-sohbet-arayüzü-flowloop-ui)
- **Başvuru:** [11. Diğer komutlar](#11-diğer-komutlar) · [12. Ayarlar](#12-ayarlar-flowloopflowloopyaml) · [13. Sorun giderme](#13-sorun-giderme) · [14. Güvenlik ve veri](#14-güvenlik-ve-veri) · [15. Dosyalar ve kaldırma](#15-dosyalar-ve-kaldırma) · [16. Sık sorulanlar](#16-sık-sorulanlar) · [17. kgflow'dan geçiş](#17-kgflowdan-geçiş)

## Nasıl çalışır

```
Görev ─► ANALİST ─► plan ─► SENİN ONAYIN ─► DEVELOPER ─► otomatik kontroller ─► REVIEWER ─(PASS)─► SENİN ONAYIN ─► COMMITTER ─► push + PR bağlantısı
            ▲         │                        ▲                                    │
            └ cevabın ┘                        └──────── FAIL (geri bildirim) ◄─────┘
       (açık sorular varsa)
```

Plan onayı terminalde `--approve-plan` ile, tarayıcı arayüzünde varsayılan olarak gelir.

| Rol | Ne yapar | Ne yapamaz |
|---|---|---|
| Analist | Görevi ve kodu okur, kabul kriterleri ve test planıyla plan yazar | Kod değiştiremez |
| Developer | Planı uygular, bu işin testlerini yazar | Commit atamaz, izinli yollar dışına yazamaz |
| Reviewer | Kodu inceler, kodu bilerek bozup testlerin yakalayıp yakalamadığını dener (mutasyon testi), PASS/FAIL verir | Gerçek dosyaları değiştiremez |
| Committer | Onaylanan değişikliği commit'ler, Jira özetini yazar | Kod değiştiremez, push/force push yapamaz |

Bu kurallar prompt'la değil kodla zorlanır: bir rol yetkisi dışında bir şey denerse işlem engellenir ve raporda görünür.

**Kılavuzda geçen terimler**

| Terim | Anlamı |
|---|---|
| Çalıştırma | Bir görevin baştan sona bir kez işlenmesi. Her birinin bir kimliği (`<id>`) vardır; `flowloop runs` listeler |
| Base branch | İşin üzerine kurulduğu ana branch (ör. `main`) |
| Çalışma kopyası (worktree) | Projenin, işin yapıldığı ayrı kopyası: `~/.flowloop/work/` altında. Kendi klasörün değişmez |
| AK (kabul kriteri) | İşin bitmiş sayılması için sağlanması gereken ölçülebilir madde: AK-1, AK-2… |
| Tur | Developer'ın bir kez yazıp kontrollerden ve reviewer'dan geçmesi. Varsayılan en fazla 3 |
| PASS / FAIL | Reviewer'ın kararı: onay / geri gönderme |
| Mutasyon testi | Kodu kopyada bilerek bozup testlerin bunu yakalayıp yakalamadığına bakmak |

## 1. Gereksinimler

| Gereksinim | Zorunlu mu | Not |
|---|---|---|
| macOS, Linux ya da Windows 10/11 | Evet | Windows için bkz. [Windows'ta kurulum](#windowsta-kurulum) |
| git | Evet | macOS: `xcode-select --install` · Linux: `sudo apt install git` · Windows: `winget install Git.Git` |
| Node.js 20 veya üstü | Evet | Yoksa kurulum betiği en güncel LTS sürümünü kurar |
| Claude **ya da** Cursor erişimi | Evet | Claude aboneliği, Anthropic API anahtarı ya da Cursor aboneliği. `flowloop setup` adım adım kurar |
| Projeye push yetkisi | Evet | GitHub, GitLab ya da Bitbucket. Push istemiyorsan `--no-push` |
| Jira Cloud hesabı ve API token | Hayır | Görevleri Jira'dan çekmek için. Jira Server / Data Center desteklenmez |
| Docker | Hayır | Sadece projenin testleri Docker istiyorsa |

## 2. Kurulum

### a) Tek komut (önerilen)

Sadece git yeterli (repo herkese açık, giriş gerekmez). macOS ve Linux:

```bash
git clone https://github.com/yunusemre/flowloop.git ~/.flowloop/src && ~/.flowloop/src/install.sh
```

Bu komut flowloop'u gizli bir klasöre (`~/.flowloop/src`) indirir ve oradan kurar; senin çalışma klasörlerinde hiçbir şey oluşmaz. Node.js yoksa kurulur, sonunda `flowloop setup` başlar. Güncellemeler `flowloop update` ile bu klasöre çekilir.

`~/.flowloop/src` zaten varsa (daha önce kurduysan) tekrar clone'lamaya gerek yok; `flowloop update` yeterli.

Farklı bir dal için: `git clone -b develop https://github.com/yunusemre/flowloop.git ~/.flowloop/src && ~/.flowloop/src/install.sh`

### b) Hazır paketten (.tgz)

Derlenmiş paket (`npm pack` ile üretilir) bir dosya ya da adres olarak paylaşılabilir. Derleme gerekmediği için en hızlısıdır:

```bash
npm install -g ./flowloop-1.18.0.tgz     # Node kurulu olmalı
```

Bu yolda `flowloop setup`'ı kendin çalıştırman gerekir; güncellemek için yeni paketi aynı komutla kurarsın.

### c) Kendi klasörüne (flowloop'u geliştirenler için)

```bash
git clone https://github.com/yunusemre/flowloop.git && cd flowloop && ./install.sh
```

a) yolundan tek farkı klasörün yeri: flowloop doğrudan bu klasörden çalışır (`npm link`), klasördeki değişiklikler derlendiği anda geçerli olur.

### Betik ne yapar

1. git'i kontrol eder.
2. Node.js'i kontrol eder. Yoksa ya da v20'den eskiyse **en güncel LTS** sürümünü [nvm](https://github.com/nvm-sh/nvm) ile kurar. nvm sudo istemez ve kendini `~/.zshrc` dosyasına ekler.
3. flowloop'u kurar ve nereden kurulduğunu `~/.flowloop/install.json` dosyasına yazar. `flowloop update` bu kaydı kullanır.
4. `flowloop setup`'ı başlatır ve hesap bilgilerini sorar (bkz. [Hesap bilgileri](#3-hesap-bilgileri-flowloop-setup)). Atlamak için `FLOWLOOP_SKIP_SETUP=1`.

Seçenekler:

```bash
./install.sh --check                  # hiçbir şey kurmadan ortamı kontrol et
FLOWLOOP_NODE=latest ./install.sh       # LTS yerine en güncel (Current) Node sürümünü kur
FLOWLOOP_FORCE_NVM=1 ./install.sh       # Node kurulu olsa bile nvm ile kur (npm yetki hatası verirse)
```

Kurulumu doğrula:

```bash
flowloop --version     # ör. flowloop 1.18.0  (yerel repo: ...)
```

Komut bulunamazsa önce yeni bir terminal aç; olmazsa bkz. [Sorun giderme](#13-sorun-giderme).

### Windows'ta kurulum

PowerShell'i aç (yönetici olması gerekmez) ve çalıştır:

```powershell
git clone https://github.com/yunusemre/flowloop.git "$HOME\.flowloop\src"; powershell -ExecutionPolicy Bypass -File "$HOME\.flowloop\src\install.ps1"
```

git yoksa önce `winget install Git.Git` ile kur ve yeni bir PowerShell penceresi aç. `install.ps1`, `install.sh` ile aynı işi yapar: Node.js yoksa `winget` ile LTS sürümünü kurar, flowloop'u derleyip `flowloop` komutunu ekler, sonunda `flowloop setup`'ı başlatır. Seçenekler:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1 -Check    # hiçbir şey kurmadan kontrol et
$env:FLOWLOOP_NODE="latest"                                    # LTS yerine Current Node
$env:FLOWLOOP_SKIP_SETUP="1"                                   # hesap sorularını atla
```

Windows'ta bilinmesi gerekenler:

- **Git Bash zorunlu.** Claude Code Windows'ta Git for Windows'un `bash.exe`'sini kullanır; flowloop da `flowloop.yaml`'daki komutları (test, derleme, lint) aynı kabukla çalıştırır. Böylece ayar dosyası her sistemde aynı yazılır. `bash.exe` standart yerde değilse yolunu `FLOWLOOP_BASH` (ya da Claude Code'un `CLAUDE_CODE_GIT_BASH_PATH`) değişkeniyle ver.
- `node_modules` gibi bağlantılı klasörler (`linkDirs`) Windows'ta *junction* olarak oluşturulur; yönetici izni ya da Geliştirici Modu gerekmez.
- Gizli bilgiler `%USERPROFILE%\.flowloop\credentials.dpapi.json` dosyasında Windows DPAPI ile şifreli durur; sadece aynı Windows kullanıcısı çözebilir.
- .NET Framework (4.x) test projeleri Windows'ta MSBuild ile derlenip `vstest.console.exe` ile koşturulur (`dotnet test` bu projelerde hiçbir test koşmadan başarılı döner). Araçlar Visual Studio ya da Build Tools'tan (vswhere ile) bulunur; farklı yerdeyse `FLOWLOOP_MSBUILD` ve `FLOWLOOP_VSTEST` ile ver. Bulunamazsa testler "doğrulanmadı" olarak raporlanır.
- Cursor ile kullanım Windows'ta henüz denenmedi; Claude önerilir.

### Güncelleme

```bash
flowloop update
```

flowloop kurulduğu kaynağa göre güncellenir:

| Nasıl kuruldu | `flowloop update` ne yapar |
|---|---|
| Tek komut (`~/.flowloop/src`) ya da kendi klasörün | Klasörde `git pull` yapar, sonra yeniden derleyip kurar |
| Hazır paket (.tgz) | Kullanılmaz; yeni paketi aynı şekilde `npm install -g` ile kur |

Yeni bir sürüm çıktığında `flowloop run`, `check` ve `init` komutları ekranın başında haber verir. Bu kontrol günde en fazla bir kez yapılır, birkaç saniyeden uzun sürmez ve ağ yoksa sessizce atlanır. Kapatmak için `export FLOWLOOP_NO_UPDATE_CHECK=1`.

Projelerdeki `.flowloop/` ayarları ve dersler güncellemeden etkilenmez. Yeni sürüm yeni ayarlar getirdiyse `flowloop init --force` mevcut değerlerini koruyarak şablonu yeniler.

## 3. Hesap bilgileri (`flowloop setup`)

Kurulumun sonunda `flowloop setup` kendiliğinden başlar ve gereken bilgileri adım adım sorar. Her adımda bilginin nereden alınacağını gösterir, gerekirse ilgili sayfayı tarayıcıda açar ve girdiğin bilgiyi doğrular. Daha sonra istediğin zaman tekrar çalıştırabilirsin:

```bash
flowloop setup            # eksikleri sorar; hazır olanları sadece doğrular
flowloop setup --force    # hepsini baştan sorar (ör. token yenilemek için)
flowloop setup --check    # soru sormadan durumu gösterir (Jira ve Bitbucket'a bağlanıp dener)
```

| Adım | Ne sorulur | Nereden alınır | Nasıl doğrulanır |
|---|---|---|---|
| 1. Kimlik | Ad soyad, iş e-postan | Zaten `git config`'te varsa sorulmaz | Commit'lerde ve Jira yorumunda "Başlatan" olarak görünür |
| 2. AI erişimi | Üç seçenekten biri (aşağıda) | — | Claude Code girişi varsa sorulmaz |
| 3. Jira (kullanıyorsan) | Jira adresi, Atlassian e-postan ve API token | https://id.atlassian.com/manage-profile/security/api-tokens → **Create API token** | Jira'ya bağlanılır, adın gösterilir ("Jira doğrulandı: Ad Soyad") |
| 4. Bitbucket (kullanıyorsan) | SSH erişimi denenir | Yoksa SSH anahtarı oluşturulur, panoya kopyalanır ve https://bitbucket.org/account/settings/ssh-keys/ açılır | `ssh -T git@bitbucket.org` |

**AI erişimi seçenekleri:**

1. **Claude aboneliği (Pro/Max/Team):** Claude Code kurulu değilse kurulur. Ardından `claude setup-token` çalışır: tarayıcıda Claude hesabınla giriş yaparsın, terminalde bir token görünür, onu flowloop'a yapıştırırsın. Bu token bir yıl geçerlidir ve sadece model isteği yapabilir.
2. **Anthropic API anahtarı:** https://console.anthropic.com/settings/keys → **Create Key**. Kullanım başına ücretlendirilir. Anahtar kaydedilmeden önce doğrulanır.
3. **Cursor:** Cursor CLI kurulu değilse kurulur, ardından `cursor-agent login` ile giriş yapılır.

Bilgisayarında Claude Code'a zaten giriş yaptıysan (`claude` → `/login`) bu adım atlanır; flowloop o girişi kullanır.

### Jira kullanmıyorsan

Kurulum Jira adresini zorunlu sorar ve boş geçilemez. Jira'n yoksa o soruda **`Ctrl+C`** ile çık: önceki adımlar (kimlik ve AI erişimi) kaydedilmiştir, flowloop çalışmaya hazırdır. `flowloop check` Jira için `!` uyarısı gösterir; Jira'sız kullanımda bunu yok sayabilirsin.

Görevlerini [dosyadan](#görevi-dosyadan-vermek-jirasız) ya da [tarayıcı arayüzüne](#10-sohbet-arayüzü-flowloop-ui) yazarak verirsin. Akışın geri kalanı aynıdır; sadece Jira'ya yorum yazılmaz.

### Push erişimi (GitHub, GitLab, Bitbucket)

flowloop branch'i senin git erişiminle push'lar; ayrı bir hesap ya da token istemez. Kurulumun 4. adımı sadece Bitbucket içindir. GitHub ya da GitLab kullanıyorsan "SSH anahtarı oluşturulsun mu?" sorusuna `h` de; soru gelmeyip "Ekledikten sonra Enter'a bas" görünürse Enter'la geç. "Bitbucket SSH erişimi yok" uyarısı seni etkilemez.

Projende push erişimini şöyle doğrula (hiçbir şey göndermez):

```bash
git push --dry-run origin HEAD
```

Parola sormadan biterse hazırsın. Hata verirse ya da parola sorarsa:

- **GitHub:** `gh auth login` ([GitHub CLI](https://cli.github.com)) ya da hesabına bir SSH anahtarı ekle.
- **GitLab / Bitbucket:** hesabına bir SSH anahtarı ekle ve projenin `origin` adresinin SSH biçiminde olduğunu kontrol et (`git remote -v`).

Bitiş ekranındaki PR bağlantısı üç serviste de hazır formu açar. PR'ı flowloop açmaz, sen açarsın.

### Bilgiler nerede saklanır

| Sistem | Yer |
|---|---|
| macOS | Anahtar Zinciri (Keychain Access'te "flowloop" adıyla görünür) |
| Linux | Sistem anahtarlığı (`secret-tool`), yoksa `~/.flowloop/credentials.json` (sadece senin okuyabileceğin izinle) |
| Windows | `%USERPROFILE%\.flowloop\credentials.dpapi.json`: değerler DPAPI ile şifreli, sadece senin Windows kullanıcın çözebilir |

- Gizli bilgiler ekrana yazılmaz (yazarken `•` görünür), komut geçmişine ve hiçbir proje dosyasına girmez.
- **Ajanlara asla verilmez.** Ajanlar ve onların çalıştırdığı testler, gizli görünen hiçbir ortam değişkenini (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`, `JIRA_*`, `AWS_*`…) görmez. Sadece Claude'un kendi girişi için gereken bilgi Claude sürecine verilir.
- Ortam değişkeni tanımlıysa (ör. eskiden `~/.zshrc`'ye yazılmış `JIRA_API_TOKEN`) önce o kullanılır. `flowloop setup` ile kaydettikten sonra `~/.zshrc`'deki satırları silebilirsin.
- Bir bilgiyi silmek için: macOS'ta Keychain Access → "flowloop" kayıtlarını sil; Linux'ta `~/.flowloop/credentials.json`; Windows'ta `%USERPROFILE%\.flowloop\credentials.dpapi.json`.

### Jira adresi

`flowloop setup` Jira adımında adresi sorar. Tarayıcıda Jira'yı açtığında adres çubuğundaki adresi yazman yeterli (ör. `https://sirket.atlassian.net`). Kısa yazım (`sirket` ya da `sirket.atlassian.net`) ya da kopyalanmış bir kayıt bağlantısı da olur; tam adrese çevrilir. Adres `~/.flowloop/config.json` dosyasına kaydedilir ve bütün projelerde kullanılır.

Öncelik sırası:

1. Projenin `.flowloop/flowloop.yaml` dosyasındaki `jira.baseUrl` (o projeye özel adres)
2. `JIRA_BASE_URL` ortam değişkeni
3. `flowloop setup`'ta girilen adres

Değiştirmek için `flowloop setup --force`.

Adres bir kez girildikten sonra görevler sadece anahtarla çalıştırılır: `flowloop run PROJ-1234`. Tarayıcıdan kopyaladığın bağlantıyı yapıştırırsan da çalışır; anahtar bağlantıdan alınır.

## 4. Bir projeye eklemek (proje başına bir kez)

```bash
cd ~/projeler/my-app
flowloop init
flowloop check
git add .gitignore && git commit -m "chore: flowloop klasörünü gitignore'a ekle"
```

`flowloop init` şunları yapar:

- **Teknolojiyi algılar:** React Native/Expo, React, Next.js, Node, NestJS ya da .NET. Test, tip kontrolü, lint ve format komutlarını projenin kendi araçlarına göre seçer.
- **Base branch'i bulur:** production → main → master sırasıyla bakar.
- **Branch adı kalıbını belirler:** mevcut branch'ler Jira anahtarıyla başlıyorsa (`PROJ-123-...`) aynı kalıbı kullanır.
- **Kuralları bulur:** projedeki `CLAUDE.md`, `.cursorrules` gibi kural dosyalarını ve kişisel `~/.claude/CLAUDE.md` dosyanı otomatik dahil eder. Kod hafızası MCP'sini (claude-code-memory) de bulur.
- **Ayar dosyasını oluşturur:** `.flowloop/flowloop.yaml`.
- **`.gitignore`'ı günceller:** `.flowloop/` satırını ekler; dosya yoksa oluşturur.

### `flowloop check` çıktısını okumak

`flowloop check` hiçbir şey çalıştırmaz; ayarları, hesapları ve rollerin yetkilerini gösterir. İlk görevden önce şu satırlara bak:

| Satır | Doğru olan | Yanlışsa |
|---|---|---|
| `ajan` | Claude ya da Cursor bulundu | `flowloop setup` |
| `base` | İşlerin üzerine kurulacağı branch | Ana branch'in `develop` gibi başka bir adsa `.flowloop/flowloop.yaml` → `baseBranch` |
| `testler` | Projende elle de çalışan bir test komutu | `commands.testRelated` |
| `tip`, `lint`, `format` | Projenin araçları ya da `—` (kapalı) | `commands` altında düzelt |
| `okunamaz` | Gizli dosyaların listede | `paths.readDeny`'a ekle |

### Bilmen gerekenler

- **Proje bir git deposu olmalı** ve en az bir commit'i bulunmalı.
- **İş, `origin`'deki base branch'ten başlar.** Push'lamadığın commit'ler ve kaydetmediğin değişiklikler işe dahil olmaz.
- **`.flowloop/` git'e girmez.** Ayarlar, görev dosyaları ve dersler senin bilgisayarında kalır; ekipteki herkes projede `flowloop init` çalıştırır. Ortak ayar istiyorsanız `flowloop.yaml`'ı aranızda paylaşın.
- **Projenin kuralları kendiliğinden kullanılır:** `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `.cursor/rules/*.mdc`, `.github/copilot-instructions.md`, `.windsurfrules`. Dosyanın git'te izleniyor olması gerekir.

### Java ve Angular

- **Java (Maven / Gradle, Kotlin dahil):** kökte `pom.xml` ya da `build.gradle(.kts)` varsa tanınır. Wrapper (`./mvnw`, `./gradlew`) varsa o kullanılır.
  - Testler sadece değişen test sınıflarıyla çalışır. Maven: `mvn -B -ntp test -Dtest='{{testClasses}}' …`. Gradle: `./gradlew {{gradleTests}}`; her test sınıfı kendi modülünün görevinde koşar (`':api:test' --tests '*OrderTest'`).
  - Tip kontrolü `test-compile` (Maven) ya da `testClasses` (Gradle); projede önceden var olan derleme hataları sayılmaz.
  - `application-*.yml/.properties` dosyaları okunamaz (ortam ayarları ve parolalar). Spotless/Checkstyle bütün projede çalıştığı için format ve lint kendiliğinden eklenmez; istersen `commands` altına yaz.
  - Maven/Gradle paket deposu `401`/`403` ve `JAVA_HOME` yok hataları ortam hatası sayılır; developer'a gitmez.
- **Angular:** `@angular/core` varsa tanınır. Jest ya da Vitest varsa onlarla, yoksa Karma ile sadece değişen spec'ler koşar: `npx ng test --watch=false --browsers=ChromeHeadless {{testFiles:--include}}` (Chrome gerekir). Tip kontrolü `tsconfig.app.json` ve `tsconfig.spec.json` ile.
- Yeni yer tutucular: `{{testClasses}}` (test sınıfları, virgülle), `{{gradleTests}}` (Gradle modül görevleri), `{{testFiles:--bayrak}}` (her test dosyası bayrakla).
- Mevcut bir projede algılamayı yenilemek için: `flowloop init --force` (ayarlarını korumak istiyorsan önce yedekle).

### Tanınmayan teknolojiler

React Native/Expo, React, Next.js, Angular, Node, NestJS, .NET ve Java (Maven/Gradle) dışındaki projelerde `flowloop init` "Stack algılanamadı" der. O zaman `.flowloop/flowloop.yaml` içinde en az test komutunu yazarsın. Python için bir örnek (projene göre uyarla):

```yaml
commands:
  install: ""
  testRelated: ".venv/bin/python -m pytest {{testFiles}}"
  typecheck: false
  lint: false
  format: false

linkDirs: [".venv"]        # git'te olmayan ama testlerin ihtiyaç duyduğu klasörler

tech: |
  - Python 3.12, FastAPI, pytest
```

- `testRelated` şunlardan birini içermek zorundadır: `{{files}}` (değişen bütün dosyalar) ya da `{{testFiles}}` (değişen test dosyaları).
- Test dosyası sayılanlar: `test/`, `tests/` ya da `__tests__/` klasörü altındakiler, `*.test.ts` / `*.spec.js` gibi JS/TS dosyaları ve `*Tests.cs`. Testlerin başka yerdeyse (ör. Go'da kodun yanındaki `_test.go`) `{{files}}` kullanan bir komut yaz.
- `linkDirs` yetmiyorsa `install`'a bir kurulum komutu yaz; işin kopyasında çalıştırılır.
- `tech` ajanlara verilir; kullandığın sürüm ve kütüphaneleri yazman sonucu iyileştirir.

## 5. Baştan sona ilk görev

Bu bölüm tek bir görevi, ekranda göreceklerinle birlikte baştan sona anlatır. Küçük ve sonucu net bir iş seç: "sipariş listesine durum filtresi ekle" uygundur, "performansı iyileştir" değildir.

**1. Görevi hazırla.** Jira'daysa anahtarı yeterli (`PROJ-1234`). Değilse [dosyaya yaz](#görevi-dosyadan-vermek-jirasız).

**2. İstersen önce ücretsiz bak.** Hiçbir ajan çalışmaz; ne yapılacağını ve yetkileri görürsün:

```bash
flowloop run PROJ-1234 --dry-run
```

**3. Çalıştır.**

```bash
flowloop run PROJ-1234 --approve-plan -v
```

**4. Varsa soruları cevapla.** Görevde ürün kararı gerektiren bir belirsizlik varsa **AÇIK SORULAR** ekranı gelir. `c` ile cevapla, `v` ile önerilen varsayılanları kabul et. [Ayrıntı](#açık-sorular)

**5. Planı oku ve karar ver.** Planda kabul kriterleri, değişecek dosyalar, test planı ve riskler yazar. Şunlara bak: istediğin şey bu mu, eksik kriter var mı, `Varsayım:` satırları doğru mu?

```
Plan uygun mu?
  [e] Onayla, geliştirmeye geç
  [y] Yorum yaz — analist yorumunu değerlendirip planı güncellesin
  [h] İptal (plan saklanır; görevi yeniden çalıştırınca bu plandan devam edilir)
```

Yanlış bir şeyi burada düzeltmek en ucuzudur: henüz kod yazılmamıştır.

**6. Bekle.** Developer yazar, flowloop testleri ve diğer kontrolleri çalıştırır, reviewer inceler. Eksik varsa iş kendiliğinden developer'a döner. Terminali kapatma; kapatman gerekirse sonra [sürdürebilirsin](#yarım-kalan-işi-sürdürmek).

**7. Değişiklikleri incele.** Reviewer onay verince önce [inceleme maddeleri](#inceleme-maddelerini-gözden-geçirme), sonra **İŞ TAMAMLANDI** ekranı gelir. Bu ana kadar hiçbir şey commit'lenmemiştir.

- `d` farkın tamamını gösterir. Ekrandaki klasörü editörde açıp uygulamayı oradan da çalıştırabilirsin.
- `y` ile değişiklik istersin; iş developer'a döner ve sonuç sana tekrar sorulur.
- `e` onaylar: commit atılır, branch push'lanır, görev Jira'dansa kayda yorum yazılır.
- `h` bekletir; sonra `flowloop resume <id>` aynı soruyu tekrar sorar.

**8. PR'ı aç ve merge et.** Bitiş ekranındaki **PR aç** bağlantısı hazır formu açar. Bundan sonrası bildiğin süreç: PR'ı oluştur, incele, merge et.

**9. Temizle.** Merge'den sonra çalışma kopyalarını silmek için:

```bash
flowloop clean
```

## 6. Günlük kullanım

```bash
cd ~/projeler/my-app
flowloop run PROJ-1234 --approve-plan -v
```

| Seçenek | Anlamı |
|---|---|
| `--approve-plan` | Analist planı yazdıktan sonra durur ve onay ister. **Önerilir.** |
| `-v` | Ajanların ne yaptığını canlı gösterir |
| `--refresh` | Görev dosyası daha önce çekildiyse bile Jira'dan yeniden çeker |
| `--no-push` | Bu seferlik push yapmaz |
| `--agent claude\|cursor` | Ajan aracını bu seferlik seç |
| `--dry-run` | Ajan çalıştırmadan prompt'ları ve yetkileri gösterir (ücretsiz) |
| `--skip-review` | İş bitince değişiklikleri sormadan commit/push eder (önerilmez) |
| `--epic`, `--branch`, `--approve-each-plan`, `--restart` | Birden fazla görev için (bkz. [Birbirine bağlı görevler](#birbirine-bağlı-görevler-toplu-çalışma)) |
| `--questions ask\|jira\|assume` | Analistin açık sorularında ne yapılacağı (bkz. [Açık sorular](#açık-sorular)); varsayılan `flowloop.yaml → questions` |

### Görevi dosyadan vermek (Jira'sız)

`flowloop init` bir şablon bırakır: `.flowloop/tasks/_sablon.md`. Kopyala ve doldur:

```markdown
# Görev: Sipariş listesine durum filtresi

## Amaç
Kullanıcı siparişleri duruma göre süzebilsin; uzun listelerde aradığını bulamıyor.

## Kabul kriterleri
1. Listenin üstünde "Tümü, Hazırlanıyor, Kargoda, Teslim edildi" seçenekleri var; açılışta "Tümü" seçili
2. "Kargoda" seçilince sadece durumu kargoda olan siparişler görünür
3. Seçilen durumda sipariş yoksa "Bu durumda sipariş yok" yazar

## Kapsam dışı
- Tarihe göre filtre

## Notlar
Liste ekranı: src/screens/Orders/OrderList.tsx
```

```bash
flowloop run .flowloop/tasks/durum-filtresi.md --approve-plan -v
```

- **`Jira: PROJ-0000` satırını sil.** Kalırsa flowloop bunu gerçek bir kayıt sanır ve iş bitince ona yorum yazmaya çalışır.
- `# Görev:` başlığı branch adını belirler: `flowloop/siparis-listesine-durum-filtresi-<tarih>`.
- En önemli bölüm **Kabul kriterleri**: her madde "şu olunca şu görünür" gibi denenebilir olsun.
- Jira'dan gelen görevler için de aynısı geçerlidir; kaydın açıklaması ne kadar netse sonuç o kadar iyi olur.

### Bir çalıştırmada neler olur

1. **Görev:** Jira kaydı, en yeni 20 yorumuyla (flowloop'un yazdıkları dahil) `.flowloop/tasks/PROJ-1234.md` dosyasına çekilir. Sonradan yazılan yorumlar için `--refresh` gerekir. Bu dosyayı düzenleyip tekrar çalıştırabilirsin; `--refresh` vermedikçe üzerine yazılmaz.
2. **Çalışma alanı:** base branch'ten temiz bir kopya (git worktree) açılır. Senin çalışma klasörüne hiç dokunulmaz.
3. **Plan:** analist planı yazar. Görevde ürün kararı gerektiren belirsizlik varsa planın **Açık sorular** bölümüne yazar; flowloop bunları sana sorar ve cevaplar plana işlenmeden geliştirmeye geçmez (bkz. [Açık sorular](#açık-sorular)). `--approve-plan` verdiysen planı okursun; onaylayabilir, yorum yazıp güncelletebilir ya da iptal edebilirsin (bkz. [Plan onayı](#plan-onayı)).
   Plan işin kod değişikliği gerektirmediğini söylüyorsa (ör. elle çalıştırılacak SQL) developer çalışmaz. Script varsa `db/scripts/` altına eklenmek üzere sana gösterilir; onaylarsan branch'e commit'lenir ve push'lanır, PR'da incelenir. Script yoksa branch kalmaz. Elle yapılacaklar ekranda ve Jira yorumunda listelenir. Katılmıyorsan plan onayında yorum yaz.
4. **Geliştirme döngüsü** (en fazla 3 tur):
   - Developer kodu yazar.
   - flowloop değişen dosyaları formatlar ve otomatik kontrolleri çalıştırır: bu işin testleri, **yeni** tip hataları, **yeni** lint hataları. Projede zaten var olan hatalar sayılmaz.
   - **Hangi testler çalışır:** projenin tamamı değil, bu işte değişen dosyalarla ilgili testler. Biri kırmızıysa aynı testler dokunulmamış base kopyasında da koşar; orada da kırmızı olan eski test bu işin hatası sayılmaz. Önceden yeşil olup bu işle kırılan test sayılır.
   - Sadece testler kırmızıysa developer bir kez düzeltmeyi dener; yine kırmızıysa iş durmaz, uyarıyla senin onayına gelir. Onaylayacak kimse yoksa (`--skip-review`, etkileşimsiz) durur.
   - Kontroller geçerse reviewer inceler. FAIL verirse geri bildirimi developer'a döner ve yeni tur başlar.
5. **Senin onayın:** reviewer PASS verince iş **commit'lenmeden önce** sana gösterilir: değişen dosyalar, planın varsayımları ve **incelenmesi önerilenler** (reviewer'ın notları, developer'ın riskleri ve doğrulayamadıkları). Onaylayabilir, değişiklik isteyebilir ya da bekletebilirsin (bkz. [Değişiklik onayı](#değişiklik-onayı)).
6. **Teslim:** onay verince committer commit'ler. Branch push'lanır, PR bağlantısı verilir ve Jira kaydına özet yorum düşer; varsayımlar ve incelenmesi önerilenler yorumda ayrı başlıklarla yer alır.

Bittiğinde ekranda şunlar görünür:

```
── BİTTİ
  a1b2c3d feat(harita): görevdeki birden fazla gönderiyi ayrı işaretle göster

  Branch  : PROJ-1234-siparis-listesine-filtre-ekle
  Maliyet : $2.84 · 2 tur · 0 reddedilen işlem

  Push    : origin/PROJ-1234-siparis-listesine-filtre-ekle ✓
  PR aç   : https://bitbucket.org/sirket/my-app/pull-requests/new?source=...
  Jira    : https://sirket.atlassian.net/browse/PROJ-1234?focusedCommentId=...
```

Sonra PR'ı açıp normal kod incelemesini yaparsın.

### Yarım kalan işi sürdürmek

İş bir hatayla durduysa, terminal kapandıysa ya da onayı beklettiysen:

```bash
flowloop runs              # kimliği bul
flowloop resume <id> -v    # kaldığı yerden sürdür
```

| Nerede kaldı | Ne yap |
|---|---|
| Analizde ya da plan onayında | Aynı `flowloop run ...` komutunu tekrar çalıştır. `--approve-plan` ile çalıştırırsan saklanan plan yeniden sunulur |
| Geliştirmede, kontrollerde ya da incelemede | `flowloop resume <id> -v` |
| Commit onayında | `flowloop resume <id>`; değişiklikler tekrar sorulur |
| İşi elle bitirmek istiyorsun | [Devir paketi](#devir-paketi-işi-elle-tamamlamak-ya-da-başkasına-vermek) |
| Görev Jira'da değişti | `flowloop run PROJ-1234 --refresh --approve-plan -v`; analiz baştan yapılır |

Arayüzde aynı işi sohbetteki **Kaldığı yerden devam et** yapar.

### Devir paketi: işi elle tamamlamak ya da başkasına vermek

flowloop işi bitiremezse ya da bitirdiğinde elle yapılacak bir adım kaldıysa her şeyi tek klasöre çıkarır:

```
<proje>/.flowloop/teslim/<id>/
  DEVIR.md             buradan başla: neden durdu, elle yapılacaklar, uygulama komutları
  scriptler/           çalıştırılacak SQL ve diğer script'ler
  dosyalar/            değişen dosyaların son hâli
  degisiklikler.patch  bütün değişiklikler (git apply ile uygulanır)
  plan.md, ozet.md     plan ve varsa committer'ın özeti
```

- **Repoya giren** iş çıktısıdır: kod ve onayladığın script'ler branch'te durur. Bu klasör ise sadece devam etmek içindir (neden durdu, yedek patch, plan), o yüzden repoya konmaz.
- Klasörün yolu hata mesajında, bitiş ekranında ve sohbette yazar.
- flowloop script'leri **çalıştırmaz**. Önce test ortamında denemek ve çalıştırmak sana aittir.
- Klasör git'e girmez ve `flowloop clean` silmez. Başkasına vermek için sıkıştırıp gönder; içinde kaynak kod olduğunu unutma.
- İş geliştirme başlamadan durduysa (ör. plan onayında) paket oluşmaz; plan zaten saklıdır.

### Birbirine bağlı görevler (toplu çalışma)

Birden fazla görev verirsen flowloop onları tek tek değil, birlikte ele alır:

```bash
flowloop run PROJ-101 PROJ-102 PROJ-103 --approve-plan -v
flowloop run --epic PROJ-100 --approve-plan -v      # epic'in bitmemiş alt işleri, Jira'daki sırayla
```

1. **Toplu plan:** analist bütün görevleri (epic verdiysen epic'in açıklamasıyla birlikte) ve kodu okur; planına şunları yazar:
   - **Sıra:** hangi görev önce (ör. önce API, sonra onu kullanan ekran).
   - **Bağımlılıklar:** görevler arasındaki bağımlılıklar ve aynı dosyayı değiştirecek görevler.
   - **Görev notları:** her görev için kısa notlar.
   - **Ortak riskler.**
   - **Açık sorular:** bütün görevlerin açık soruları tek listede, her biri ait olduğu görevle (`S-1 (PROJ-102): …`).
2. **Sorular bir kez:** sorular tek seferde sorulur (bkz. [Açık sorular](#açık-sorular)); cevaplanmadan hiçbir görevin geliştirmesine geçilmez. **[j]** seçilirse her soru kendi Jira kaydına yazılır.
3. **Plan onayı:** `--approve-plan` verdiysen toplu planı onaylar ya da yorumla güncelletirsin (sırayı değiştirmek dahil).
4. **Görevler sırayla, tek branch'te:** her görev kendi akışıyla yürür (analist → developer ⇄ reviewer → senin onayın → committer) ve **bir öncekinin commit'lerinin üzerinden** başlar.
   - Her görevin ajanları şunları görür: toplu planı, cevaplarını ve önceki görevlerin commit'leri ile özetlerini.
   - "Sadece yeni hatalar" kuralı her görevde bir önceki görevin bıraktığı noktaya göre uygulanır.
   - Her görevin kendi commit'leri ve kendi Jira yorumu olur; yorumda "Toplu çalışma 2/3" satırı yer alır.
   - Branch her görevden sonra push'lanır; tek PR açarsın.
5. **Durursa kaldığı yerden:** bir görev durursa (reviewer onay vermedi, kapsam talebi reddedildi, bütçe…) toplu çalışma da durur. Aynı komutu tekrar çalıştırınca toplu plan yeniden yapılmaz ve tamamlanan görevler atlanır; duran görev baştan denenir.
   - Duran görevin yarım denemesi branch'e commit eklediyse bu commit'ler `flowloop-arsiv/...` branch'ine alınır ve branch görevin başladığı noktaya döner.
   - Görev commit onayında kaldıysa önce `flowloop resume <id>` ile tamamlarsın, sonra aynı komutla devam edersin.
   - Baştan başlamak için `--restart` verirsin.

| Seçenek | Anlamı |
|---|---|
| `--epic PROJ-100` | Görevleri epic'in bitmemiş alt işlerinden al (Jira sırasıyla); ek anahtarlar da yazılabilir |
| `--branch <ad>` | Toplu çalışmanın branch adı (varsayılan: ilk görevden, `branchName` kalıbıyla) |
| `--approve-plan` | Toplu planı onaya sun (her görevin planı ayrıca sorulmaz) |
| `--approve-each-plan` | Her görevin kendi planını da onaya sun |
| `--restart` | Yarım kalan aynı toplu çalışmayı sürdürme, baştan başla |
| `--skip-review` | Görevlerin commit onayını sorma (başında olmayacaksan; önerilmez) |

Etkileşimli terminalde her görevin sonunda değişiklikler commit'ten önce sana sorulur. **Etkileşimsiz çalıştırmada (CI, zamanlanmış iş) sorulmaz:** reviewer onay verirse commit ve push doğrudan yapılır. Başında olmayacaksan iki ayar yeterli: `--questions jira` sorularda Jira'ya yazıp durur, `--skip-review` commit onayını atlar. Merge yine PR'da insanla yapılır.

Toplu çalışmalar `flowloop runs` listesinin başında görünür (`batch-...`, kaç görevin bittiği ve branch). Kayıt: `~/.flowloop/work/<repo>/batch-.../batch.json`, toplu plan: `run/plan.md`.

### Açık sorular

Analist görevdeki belirsizlikleri ikiye ayırır:

- **Varsayım:** kodu okuyarak ya da projenin mevcut davranışından makul biçimde çözebildiği noktalar. Planda ilgili kabul kriterinin altına `Varsayım: ...` diye yazılır, sana sorulmaz; ama onay ekranında ve Jira yorumunda listelenir.
- **Açık soru:** yanlış varsayılırsa işi boşa çıkaracak ya da ürün kararı gerektiren noktalar (iş kuralı, kullanıcıya görünen metin ya da davranış, veri/sözleşme değişikliği, kapsamın sınırı). Planın `## Açık sorular` bölümüne en fazla 5 soru yazılır; her birinde neden önemli olduğu ve **cevap gelmezse** önerilen varsayılan bulunur.

Açık soru varsa flowloop geliştirmeye geçmeden durur:

```
━━ AÇIK SORULAR — geliştirmeye geçmeden önce cevabın gerekiyor ━━

S-1  Ekspres ücreti KDV dahil mi?
      Neden önemli: sepette fiyat yanlış görünür
      Cevap gelmezse: KDV dahil

Ne yapalım?
  [c] Cevapla — sorular sırayla sorulur; boş bırakırsan analistin önerdiği varsayılan kullanılır
  [v] Varsayılanlarla devam et — Jira yorumunda "Varsayımlar" olarak listelenir
  [j] Soruları Jira'ya yorum olarak yaz ve dur — cevaplar gelince: flowloop run <KEY> --refresh
  [h] Durdur — plan saklanır
```

- **[c] Cevapla:** cevapların analiste gider; analist planı (kabul kriterleri, test planı, riskler) günceller ve cevaplanan soruları bölümden çıkarır. Cevaplar görev metnine de eklenir; developer ve reviewer da görür. Cevaplar yeni soru doğurursa tekrar sorulur (en fazla 3 tur; sonra kalanlar varsayılanla geçilir). Sonra `--approve-plan` verdiysen güncel plan onayına gelir.
- **[j] Jira'ya yaz:** cevabı ürün sahibi verecekse sorular Jira kaydına yorum olarak yazılır ve çalıştırma durur. Cevaplar Jira'ya yazılınca `flowloop run PROJ-1234 --refresh` görevi (son yorumlarla birlikte) yeniden çeker; görev değiştiği için analiz baştan yapılır.
- **[v] Varsayılanla devam:** sorular cevaplanmadan geçilir; önerilen varsayılanlar onay ekranında ve Jira yorumunda "Varsayımlar" başlığıyla görünür.

Etkileşimsiz çalıştırmada (CI, zamanlanmış iş) ne olacağını `flowloop.yaml → questions` belirler; `--questions` ile bu seferlik ezilir:

| Değer | Etkileşimli terminal | Etkileşimsiz çalıştırma |
|---|---|---|
| `ask` (varsayılan) | Sorar | Durur; sorular `run/questions.md` dosyasında |
| `jira` | Sorar (Jira seçeneği de var) | Soruları Jira'ya yazar ve durur |
| `assume` | Sormaz, varsayılanla devam eder | Varsayılanla devam eder |

Sorular ve cevaplar `run.json` (`questions`) ve `run/answers.md` içinde durur; `flowloop stats` kaç soru sorulduğunu ve kaçının cevaplandığını gösterir.

### Plan onayı

`--approve-plan` ile çalıştırdığında analist planı yazınca şu soru gelir:

```
Plan uygun mu?
  [e] Onayla, geliştirmeye geç
  [y] Yorum yaz — analist yorumunu değerlendirip planı güncellesin
  [h] İptal (plan saklanır; görevi yeniden çalıştırınca bu plandan devam edilir)
```

- **[y] Yorum:** istediğin kadar satır yazabilirsin, bitirmek için boş bir satırda Enter'a basarsın. Analist yorumunu ve mevcut planı birlikte değerlendirir, planı günceller ve neyi değiştirdiğini özetler. Katılmadığı ya da uygulanamayan bir nokta varsa (ör. developer'ın değiştiremeyeceği bir dosya) planı değiştirmez, "Geri bildirime yanıt" başlığıyla nedenini yazar. Güncel plan tekrar sana sorulur. Önceki turların yorumları da analiste hatırlatılır; en fazla 5 tur yenilenebilir.
- **[h] İptal:** analiz boşa gitmez. Plan saklanır; aynı görevi tekrar `flowloop run PROJ-1234 --approve-plan` ile çalıştırdığında analist yeniden çalışmaz, aynı plan karşına gelir. O zaman ek olarak **[b] Bu planı kullanma, baştan analiz et** seçeneği de çıkar.
- Verdiğin yorumlar çalıştırma kaydında (`run.json` → `planFeedback`) ve `run/plan-feedback.md` dosyasında durur.

### İş kırılımı ve puan

Analist, birden fazla parçaya ayrılabilen bir işi planda küçük görevlere böler ve her görevi **1-2-3-5-8** ölçeğinde puanlar:

| Görev | Başlık | AK | Dosyalar | Bağımlı | Puan |
|---|---|---|---|---|---|
| T1 | GSM normalize yardımcısı | AK-1 | src/Common/Gsm.cs, test/GsmTests.cs | — | 2 |
| T2 | Kayıtta doğrulama | AK-1, AK-2 | src/Users/** | T1 | 3 |

| Puan | Ne demek |
|---|---|
| 1 | Tek dosya, mevcut test kalıbı yeterli |
| 2 | Tek dosya ama yeni test ya da küçük bir sözleşme değişikliği |
| 3 | Birkaç dosya, tek katman |
| 5 | Birden fazla katman ya da repo, yeni test kurgusu |
| 8 | Belirsizlik, veri göçü ya da geniş etki (daha büyüğü bölünür) |

- **Onay:** kırılım planın içindedir; planı onaylamak kırılımı da onaylar. Yorum yazarsan analist ikisini birlikte günceller.
- **Kurallar:** her AK en az bir görevde, puanlar ölçekte, bağımlılıklarda döngü yok, dosyalar developer'ın yazabileceği yollarda. Uymazsa analist o bölümü kendisi düzeltir (en çok iki kez); yine uymazsa iş kırılımsız, tek parça geliştirilir.
- **Geliştirme:** görevler bağımlılık sırasıyla, **her biri kendi kapısından** geçer: developer sadece o görevi yapar, otomatik kontroller ve reviewer sadece o görevi değerlendirir; kırmızı olan görev developer'a döner. Onaylanan görev bir sonraki görevin başlangıç noktasıdır. Geliştirme bütçesi puana göre ölçeklenir (1 puan yarısı, 8 puan iki katı).
- **Senin onayın:** bütün görevler bitince değişikliklerin tamamı bir kez sorulur (bugünkü gibi).
- **Commit'ler:** her görev **ayrı commit** olur ve sadece o görevin dosyalarını içerir; mesaj görevden yazılır:

  ```
  feat(gsm): numara normalize yardımcısı

  AK-1

  Görev: T1/2 · Puan: 2

  Jira: PROJ-1234
  ```

  İki görev aynı dosyayı değiştirdiyse her commit o dosyanın görevin onaylandığı andaki hâlini taşır. Onay sırasında istediğin değişiklikler son ayrı commit olur. flowloop her commit'in dosyalarını ve içeriğini görevin onaylanan hâliyle karşılaştırır; uymazsa durur.
- **Küçük iş:** tek görev ya da toplam puan 3 veya altındaysa kırılım kullanılmaz, iş bugünkü gibi tek parça yürür.
- **Yarım kalırsa:** `flowloop resume` (ya da arayüzde **Kaldığı yerden devam et**) onaylanan görevleri tekrar çalıştırmaz, kalan görevden sürer.
- **Jira:** görevler Jira'ya ayrıca açılmaz; yorumda kırılımın özet tablosu yer alır.
- **Ölçüm:** `flowloop stats` puan başına onaylanan görevlerin ortalama turunu, maliyetini ve süresini gösterir; ölçeğin tutup tutmadığını buradan görürsün.

### Değişiklik onayı

Reviewer işi onayladıktan sonra hiçbir şey commit'lenmeden, push'lanmadan ve Jira'ya yazılmadan önce şunu görürsün:

```
━━ İŞ TAMAMLANDI — commit'ten önce senin onayın gerekiyor ━━
Reviewer: (değerlendirmenin özeti)

Varsayımlar (doğru değilse değişiklik iste):
  - Liste 20'şerli sayfalanır
  - S-2 cevaplanmadı (hafta sonu ekspres var mı?) → yok

İncelenmesi önerilenler:
  - Sepette ekspres seçilince toplamın güncellendiğini cihazda dene
  - [doğrulanmadı] Android'de klavye açıkken buton görünürlüğü
  - [risk] fiyat API'sini kullanan web ekranı etkilenebilir

Projede önceden var olan sorunlar (bu işte dokunulmadı):
  - src/utils/date.ts: kullanılmayan import

Değişen dosyalar:
 src/screens/Map/MapScreen.tsx      | 42 +++++++++----
 src/screens/Map/MapScreen.test.tsx | 88 ++++++++++++++++++++++++

Kodu editöründe de açabilirsin: ~/.flowloop/work/my-app/<çalıştırma>/wt

Değişiklikler uygun mu?
  [e] Onayla — commit, push ve Jira yorumu
  [d] Farkın tamamını göster
  [y] Değişiklik iste — yorumun developer'a gider, testler ve reviewer tekrar çalışır
  [h] Şimdilik onaylama — commit yapılmaz, sonra: flowloop resume
```

- **Varsayımlar:** planın `Varsayım:` satırları ve cevaplanmadan geçilen sorular. Biri yanlışsa **[y]** ile düzelttir.
- **İncelenmesi önerilenler:** reviewer PASS verse bile bir insanın bakması gereken noktalar (cihazda elle deneme, testle doğrulanamayan davranış, geriye dönük uyumluluk, performans, güvenlik, başka ekipleri etkileyen değişiklik) ve developer'ın Handoff'undaki riskler ile doğrulayamadıkları. Aynı liste bitiş ekranında ve Jira yorumunda da yer alır.
- **Önceden var olan sorunlar:** developer'ın gördüğü ama bu işin kapsamı dışında olduğu için dokunmadığı sorunlar; ayrı bir görev açmak için.
- **[d] Fark:** bütün değişiklikler satır satır gösterilir (yeni dosyalar dahil). Gösterilen yol editörde de açılabilir.
- **[y] Değişiklik iste:** birden fazla satır yazabilirsin, bitirmek için boş satırda Enter. Yorumun developer'a öncelikli istek olarak gider; developer mevcut çalışmanın üzerine uygular, otomatik kontroller çalışır ve reviewer isteğinin karşılanıp karşılanmadığını da kontrol eder. Sonuç sana tekrar sorulur. Önceki isteklerin de hatırlatılır.
- **[h] Şimdilik onaylama:** commit yapılmaz, çalışma alanı olduğu gibi kalır. İncelemeyi bitirince `flowloop resume <id>` aynı soruyu tekrar sorar. Onay verirsen commit, push ve Jira yorumu yapılır; değişiklik de isteyebilirsin.

### İnceleme maddelerini gözden geçirme

Reviewer onay verdikten sonra, commit onayından önce "İncelenmesi önerilenler" gösterilir. Bu bir onay adımı değil, dağıtım adımıdır: her maddenin nereye gideceğine karar verirsin, commit her durumda devam eder.

**Sorulmadan kaydedilenler.** Ajanın yapabileceği bir şey olmayan maddeler tek tek sorulmaz, önerilen yere yazılır ve liste olarak gösterilir:

| Etiket | Nereye gider |
|---|---|
| `[elle]` | Jira'da "Elle yapılacaklar" kontrol listesi |
| `[ayrı iş]`, önceden var olan sorunlar | Jira'da "Önerilen ayrı işler" |
| `[bilgi]` | Hiçbir yere (sadece `run.json`) |

Enter ile onaylarsın; `h` yazarsan bunlar da tek tek sorulur.

**Kararını gerektirenler.** `[risk]`, `[doğrulanmadı]`, `[karar]` ve `[düzelt]` maddeleri tek tek sorulur:

```
(1/3) [risk] FE kayıtlı numarayı yeniden biçimlendirip gönderirse kontrol yine uygulanır…
Seçimin [d/e/a/g/t] (Enter = e: elle yapacağım, ? = açıklama):
```

| Tuş | Ne olur |
|---|---|
| **d** — bu işte düzelt | Notunla birlikte developer'a gider; kontroller ve reviewer tekrar çalışır, commit sonra |
| **e** — elle yapacağım | Kod değişmez; Jira yorumuna "Elle yapılacaklar" kontrol listesi maddesi olarak girer |
| **a** — ayrı iş | Kod değişmez; Jira yorumunda "Önerilen ayrı işler" başlığına gider |
| **g** — geç | Hiçbir yere yazılmaz (sadece `run.json`'da kalır) |
| **t** | Kalan maddelerin hepsine önerileni uygular |
| **Enter** / **?** | Bu madde için öneri / tuşların açıklaması |

- Bir kez bakılan madde tekrar sorulmaz. Reviewer ile developer aynı konudan bahsediyorsa tek madde olarak gösterilir.
- **Etkileşimsiz çalıştırma:** maddeler "İncelenmesi önerilenler" başlığıyla Jira'ya yazılır.

### Karar gerekli

Reviewer görev metni, plan, açık sorulara verdiğin cevaplar ve referanslar (ör. başka bir branch) arasında çelişki görürse taraf seçmez ve developer'a da seçtirmez. flowloop durup sana sorar:

```
━━ KARAR GEREKLİ — reviewer görev, plan ya da referanslar arasında çelişki buldu; seçimi sen yap ━━

K-1  Jira "NewBasarsoftOperation kaldırılsın" diyor, referans branch onu tutuyor; hangisi geçerli?
      Reviewer'ın önerisi: Jira'daki kriter
```

- **Kararın bağlayıcıdır:** developer'a talimat olarak gider ve görev metnine "Kullanıcı kararları" olarak eklenir. Sonraki turlarda reviewer o konuyu yeniden açmaz.
- **Boş bırakırsan** reviewer'ın önerisi kabul edilir.
- **Etkileşimsiz çalıştırmada** flowloop durur; `flowloop resume <id>` önce kararı sorar.
- **Kayıtlar:** kararlar `run.json` (`decisions`) ve `run/decisions.md` içinde durur.
- Değişiklik isteklerin `run.json` (`changeRequests`) ve `run/change-requests.md` içinde durur.

Soru sadece etkileşimli bir terminalde sorulur. Sormadan commit'lemek için `--skip-review` verilir.

### Kod review

Dil bazlı kod incelemesi iki yerde çalışır. İkisinde de ajan sadece okur.

**1. Görev döngüsünün sonunda (kendiliğinden).** Reviewer PASS verdikten sonra, senin onayından önce farkın tamamı incelenir. Bulgular [inceleme maddesi](#inceleme-maddelerini-gözden-geçirme) olarak gelir:

- **Bu işte düzelt** dediklerin developer'a gider; testler, reviewer ve review yeniden çalışır. Review bir çalıştırmada en fazla iki kez çalışır.
- Ayrıntılı rapor (örnek kodla) sohbette ve çalıştırma klasöründeki `run/review.md` dosyasındadır.
- Onaylayacak kimse yoksa (`--skip-review`, etkileşimsiz) bulgular işi durdurmaz, "İncelenmesi önerilenler"e yazılır.
- Review çalışamazsa (bütçe, kullanım limiti) iş uyarıyla devam eder.

**2. Açık bir PR'da.** Bitbucket Cloud ve GitHub desteklenir (Bitbucket Data Center, GitHub Enterprise ve GitLab desteklenmez):

```bash
flowloop setup bitbucket      # ya da: flowloop setup github (bir kez)
flowloop review https://bitbucket.org/ekip/repo/pull-requests/12
flowloop review https://github.com/ekip/repo/pull/12 --effort high
```

Komutu PR'ın yerel reposunda çalıştır; orada `flowloop init` yapılmış olmalı. Arayüzde **Review** modunu seçip bağlantıyı yapıştırman yeterli, repo kayıtlı projelerden bulunur. Bulgular listelenir, seçtiklerin PR'a satır yorumu olur. Sen seçmeden hiçbir şey yazılmaz; flowloop PR'ı onaylamaz, reddetmez, merge etmez. Aynı PR yeniden incelenirse daha önce yazılmış bulgular tekrar yazılmaz.

| Servis | Gereken izin |
|---|---|
| Bitbucket Cloud | "API token with scopes": `read:repository:bitbucket`, `read:pullrequest:bitbucket`, `write:pullrequest:bitbucket`. Jira token'ı burada çalışmaz |
| GitHub | `gh auth login` yeterli; ya da Contents (read) ve Pull requests (read and write) izinli token |

**Kurallar.** Farktaki dosyalara göre seçilir: `csharp`, `sql`, `typescript` (JavaScript ve React dahil); `genel` her zaman eklenir. Diğer dillerde sadece genel kurallar kullanılır. Değiştirmek için projede `.flowloop/review/<dil>.md` oluştur; yerleşik olanın yerine geçer. Projenin `CLAUDE.md` ve benzeri kuralları da ajana verilir.

**Ayarlar** (`flowloop.yaml`):

```yaml
review: { auto: true, effort: "medium", maxComments: 7, budget: 2.0 }
roles: { review: { model: claude-opus-5-6 } }   # sadece bu projede farklı model istersen
```

`effort`: `low`, `medium`, `high`, `xhigh`, `max` (Cursor'da kullanılmaz). Bütün projelerde farklı model için `flowloop models review=<model>`; genel model ayarı review'u değiştirmez.

### Jira'ya düşen yorum

- **Committer'ın yazdığı kısım:** Sorun, Yapılan, Neden bu yaklaşım, Nasıl test edildi.
- **flowloop'un eklediği kısım:** varsayımlar, incelenmesi önerilenler, projede önceden var olan sorunlar (varsa), branch, commit'ler, PR bağlantısı.
- **İmza:** "Claude ile hazırlandı", kullanılan modeller ve işi başlatan kişi. Commit'lerdeki `Co-Authored-By: Claude` satırı da işi kimin yaptığını gösterir.

## 7. Workspace: proje seçmeden çalışmak

Projelerin durduğu üst klasör (ör. `~/projeler`) bir **workspace**'tir. İçindeki flowloop kurulu repolar (iki seviyeye kadar) workspace'in parçasıdır. Görevi workspace'e verirsin; hangi repoların değişeceğine analist karar verir, sen planla birlikte onaylarsın.

- **Başlatmak:**
  - Terminalde: workspace klasöründe `flowloop run PROJ-123 --approve-plan`.
  - Sohbet arayüzünde: **+ Ekle** ile üst klasörü ekle. Repolarla birlikte workspace de listenin başına eklenir; onu seçip görevi yaz.
  - VS Code / Cursor'da: üst klasörü aç; eklenti onu workspace olarak seçer.
  - "Birlikte" seçimi workspace'te yoktur.
- **Akış:**
  1. **Analiz:** analist workspace'teki repoların hepsini sadece okuyarak plan yazar. Plandaki bütün dosya yolları repo adıyla başlar (`backend/src/a.ts`). "## Repo kapsamı"nda her repo için "yazılabilir" ya da "salt okunur" yazar.
  2. **Onay:** açık sorular ve plan onayı workspace'te olur. Plan onayında değişecek repolar ayrıca yazılır.
  3. **Geliştirme:** kapsamın ilk yazılabilir reposu işin **ana reposudur**: branch, çalışma kopyası, kontroller ve çalıştırma kaydı orada açılır. Diğer yazılabilir repolar ilgili repo olarak eklenir; her biri ayrı branch, commit ve PR olur. Salt okunur repolarda branch açılmaz.
  4. **Bitiş:** inceleme, değişiklik onayı, commit ve Jira yorumu bildiğin gibi. Jira'ya tek yorum düşer.
- **Yetki sınırı** her reponun kendi `flowloop.yaml`'ıdır: developer bir repoda en fazla o reponun `paths.edit` yollarına yazar. Repoların `readDeny` kuralları workspace'te de geçerlidir; analist hiçbir reponun gizli dosyasını okuyamaz.
- **Workspace kaydı** `<workspace>/.flowloop/` altında durur:
  - `tasks/`: görev dosyaları
  - `runs/<id>/`: görev, plan, cevaplar, kapsam ve ana repodaki çalıştırmanın kimliği
  - `workspace.yaml`: isteğe bağlı ayarlar
- **İsteğe bağlı ayarlar** (`workspace.yaml`):
  ```yaml
  budgets: { analist: 2 }      # workspace analizinin bütçesi (USD)
  questions: ask               # ask | jira | assume
  jira: { baseUrl: "" }        # boşsa ilk reponun Jira adresi
  model: ""                    # boşsa ilk reponun ayarı
  ```
- **Sürdürme:** yarım kalan iş ana repodaki çalıştırmadan sürer (sohbette **Kaldığı yerden devam et**, ya da ana repoda `flowloop resume <id>`). Analiz aşamasında kalan iş sürdürülemez; görevi yeniden başlatırsın.
- **Aynı anda:** bir repo aynı anda tek bir işte değiştirilir. Workspace işi plan onaylanınca değişecek repoları meşgul sayar; o repolardan biri başka bir işte değişiyorsa iş durur.
- **Şimdilik:** workspace'te toplu çalışma (`PROJ-1 PROJ-2`, `--epic`) yok; onlar bir proje klasöründe çalışır.
- **Soru modu** workspace'te bütün repoları okuyarak cevaplar.

## 8. Birbirine bağımlı projeler

Bir projede çalışırken başka bir repoya da bakmak ya da onu da değiştirmek gerekebilir (ör. bir job üzerinde çalışırken backend'deki API'yi değiştirmek). Bu repoları projenin `.flowloop/flowloop.yaml` dosyasına `related` olarak eklersin:

```yaml
related:
  - name: backend
    path: ../backend          # bilgisayardaki yol; bu projeye göre göreli ya da ~/... olabilir
    edit: ["**"]              # developer'ın değiştirebileceği yollar ("**" = bütün repo; ör. "src/**" ile daralt)
  - name: shared-models
    path: ~/projeler/shared-models
                              # edit yok → sadece okunur
```

İstediğin kadar repo ekleyebilirsin. `path` git reposu olmayan bir klasör de olabilir (ör. ortak modeller, şemalar, dokümanlar). Böyle bir klasör **sadece okunur** eklenebilir: kopyası açılmaz, olduğu yerden okunur, branch ya da commit oluşmaz; `edit` verilirse `flowloop check` hata verir.

Git reposu olan her biri için:

- **Temiz kopya:** kendi base branch'inden (o reponun `flowloop.yaml`'ı ya da production → main → master) ayrı bir çalışma kopyası açılır. Bilgisayarındaki repoya dokunulmaz.
- **Okuma:** analist, developer, reviewer ve committer hepsini okuyabilir. O reponun `.env` gibi gizli dosyaları (kendi `readDeny` listesi) okunamaz. O reponun `CLAUDE.md` gibi kural dosyaları da ajanlara verilir.
- **Yazma:** developer sadece `edit` altındaki yollara yazabilir; dışına yazarsa iş durdurulur. `edit` verilmemiş repo sadece okunur.
- **Kontroller:** değişen dosyalar için o reponun kendi komutlarıyla format, testler, yeni tip ve lint hataları çalıştırılır. Komutlar o reponun `.flowloop/flowloop.yaml`'ından, yoksa otomatik tespitten gelir. Ajanlar ilgili repoda komut çalıştıramaz; bunu flowloop yapar.
- **Onay:** reviewer ve sen ([Değişiklik onayı](#değişiklik-onayı)) bütün repoların farkını birlikte görürsünüz.
- **Teslim:** değişiklik olan her repoda aynı adla branch açılır (`PROJ-1234-...`). Commit mesajını committer yazar, commit'i flowloop atar (commit hook'ları çalışır, içerik onaylananla aynı olmalı). Her repo ayrı push'lanır ve ayrı PR bağlantısı verilir. Jira yorumunda hepsinin branch'i, commit'leri ve PR bağlantısı yazar.
- **Sadece ilgili repo değişirse:** ana projede branch bırakılmaz; sadece değişen repo teslim edilir.

Mutasyon testi sadece ana projede yapılır. `flowloop check` eklenen repoları, yollarını ve hangi test komutunun kullanılacağını gösterir.

### Görev başına kapsam

`flowloop.yaml`'daki `edit` bir **tavandır**: o repoya en fazla bu yollarda yazılabilir. Her görev bu tavanın tamamına ihtiyaç duymaz; mobilde bir metin değişikliği backend'e yazma yetkisi gerektirmez. Bu yüzden analist planına şu bölümü ekler:

```markdown
## Repo kapsamı
- backend: yazılabilir
- shared-models: salt okunur
```

- Plan onayında (`--approve-plan`) kapsam planın altında ayrıca gösterilir; planı onaylarken kapsamı da onaylamış olursun. Daraltmak ya da genişletmek için planı yorumla güncellet.
- Plan tavanı sadece **daraltabilir**. `edit` verilmemiş bir repoyu plan yazılabilir yapamaz; denenirse uyarı verilir ve repo salt okunur kalır.
- Listede olmayan ya da okunamayan satırlar salt okunur sayılır.
- Bölüm hiç yoksa (ör. önceki bir sürümle yazılmış plan) **bütün ilgili repolar salt okunur** sayılır ve uyarı verilir. Yazma gerekiyorsa plan onayında yorum yazarak planı güncelletebilirsin (ör. "backend yazılabilir olsun"); geliştirme sırasında gerekirse developer kapsam talebi yazar.
- Planda ayrıca **Repolar arası sözleşme** bölümü bulunur: API uç noktaları, alanlar ve paylaşılan tiplerde ne değiştiği, hangi tarafın önce değişeceği. Reviewer iki tarafın birbiriyle uyumunu bu bölüme göre kontrol eder.

### Kapsam talebi

Geliştirme sırasında developer kapsam dışında bir değişikliğin gerektiğini fark ederse (salt okunur bir repo ya da izinli olmayan bir yol), o dosyayı değiştirmeye ya da etrafından dolaşan bir çözüm yazmaya çalışmaz; ne değişmesi gerektiğini ve nedenini bir kapsam talebi olarak yazar. flowloop döngüyü durdurur ve sana sorar:

- **[g] Kapsamı genişlet:** `flowloop.yaml`'ın izin verdiği ama bu görevde kapalı olan repolar yazılabilir olur. Tavanın dışına çıkılamaz; onu değiştirmek `flowloop.yaml`'ı düzenlemek demektir.
- **[d] Genişletmeden devam et:** developer mevcut kapsamda kalır ve yapamadığı kısmı özetinde belirtir.
- **[h] Durdur:** bu değişiklik için ayrı bir görev açarsın.

Kapsam kararı bir geliştirme turu sayılmaz; bir çalıştırmada en fazla 3 talep değerlendirilir (daha fazlası görevin bölünmesi gerektiğine işarettir). Etkileşimsiz çalıştırmada talep gelirse çalıştırma durur; yetki hiçbir zaman ajanın isteğiyle kendiliğinden açılmaz. Talepler ve verilen kararlar `run/scope-requests.md` ve `run.json` içinde saklanır.

## 9. Claude yerine Cursor ya da Codex, rol başına araç

Ajanlar üç araçla çalışabilir: **Claude** (Agent SDK), **Cursor CLI** ve **OpenAI Codex CLI** (ChatGPT hesabı ya da OpenAI API anahtarı). Bütün roller aynı araçla çalışabileceği gibi **her rol ayrı bir araçla** da çalışabilir; örneğin kodu Claude yazsın, reviewer Codex olsun. Yazanla inceleyenin farklı modeller olması hataları daha erken yakalar.

| `agent` ayarı | Davranış |
|---|---|
| `auto` (varsayılan) | Claude girişi ya da `ANTHROPIC_API_KEY` varsa Claude, yoksa Cursor, o da yoksa Codex |
| `claude` / `cursor` / `codex` | Her zaman o araç |

**Rol başına araç.** Bütün projeler için en kolayı model ayarıdır: modelin önüne aracı yaz.

```bash
flowloop models reviewer=codex                 # reviewer Codex'in varsayılan modeliyle
flowloop models review=codex:gpt-5.5-codex     # dil bazlı review belirli bir Codex modeliyle
flowloop models genel=codex developer=claude-sonnet-5-6   # her şey Codex, kodu Claude yazsın
```

Arayüzde **Modeller** penceresine de aynı şekilde yazılır (`codex`, `codex:<model>`, `cursor:<model>`); sadece model adı Claude demektir. Tek bir projede: `flowloop.yaml` → `roles: { reviewer: { agent: codex, model: gpt-5.5-codex } }`.

Bir rolün aracı şu sırayla bulunur: `--agent` (bütün rolleri değiştirir) → projede `roles.<rol>.agent` → `flowloop models` ile o role yazılan araç → projenin `agent`'ı (`auto` değilse) → `flowloop models genel=…` → otomatik seçim. Hangi rolün hangi araçla çalışacağını `flowloop check` gösterir; çalıştırma başında da yazılır. Sürdürmede (`flowloop resume`) aynı dağılım kullanılır.

Tek seferlik seçim: `flowloop run PROJ-1234 --agent cursor` (ya da `codex`).

**Kurulum:**

```bash
# Cursor
curl https://cursor.com/install -fsS | bash
cursor-agent login

# Codex
npm install -g @openai/codex
codex login          # ChatGPT hesabıyla; ya da OPENAI_API_KEY
```

`flowloop setup` ikisini de kurup giriş yaptırabilir.

**Yetkiler her araçta kodla zorlanır.** Her komuttan ve dosya işleminden önce flowloop'un politikası karar verir; hook çalışmazsa işlem engellenir, hook'ların hiç çalışmadığı fark edilirse o rolün sonucu kabul edilmez.

- **Cursor:** flowloop çalışma kopyasına geçici bir `.cursor/hooks.json` yazar; çalıştırma bitince silinir, projenin kendi `.cursor/` dosyaları geri konur.
- **Codex:** hook bu çağrıya özel verilir (`PreToolUse`); çalışma kopyasına dosya yazılmaz. Senin `~/.codex/config.toml`'un (MCP sunucuları, onay ayarları) yüklenmez, sadece girişin kullanılır. Web araması ve alt ajanlar kapalıdır. Codex'te ayrı okuma aracı olmadığı için dosyalar kabukla okunur; `cat`, `head`, `tail`, `sed -n 'A,Bp'`, `rg`, `grep`, `ls`, `find` gibi salt okuyan komutlar rolün okuma yetkisiyle (gizli dosyalar dahil) yol yol denetlenir. Dosya değişiklikleri `apply_patch` yamasından okunur; dosya silinemez (Claude'daki gibi içerik boşaltılır). Codex'in kendi kum havuzu da ek koruma olarak açıktır (`codex.sandbox: workspace-write`, ağ açık: `codex.network`).

Claude ile farklar:

| | Claude | Cursor | Codex |
|---|---|---|---|
| Maliyet | Dolar olarak raporlanır, `budgets` ile sınırlanır | Cursor aboneliğinden düşer; rol başına süre sınırı (`cursor.timeoutMin`, 30 dk) | Dolar bildirmez; kullanılan token sayısı yazılır; rol başına süre sınırı (`codex.timeoutMin`, 30 dk) |
| Model | `model` / `roles.<rol>.model` / `flowloop models` | `cursor.model`, `roles.<rol>.model`, `cursor:<model>` | `codex.model`, `roles.<rol>.model`, `codex:<model>` |
| Kontrol araçları (`run_tests`, `typecheck`, `lint`) | Araç olarak | İzinli kabuk komutları | İzinli kabuk komutları |
| Kod hafızası (MCP) | Açılır (salt okuma) | Açılmaz | Açılmaz |
| Mutasyon testi | Araç olarak | Kabuk komutu olarak (reviewer'a otomatik anlatılır) | Kabuk komutu olarak |
| Commit imzası | `Co-Authored-By: Claude` | `Co-Authored-By: Cursor Agent` | yok |
| Jira imzası | "Claude ile hazırlandı" | "Cursor ile hazırlandı" | "Codex ile hazırlandı"; karışıksa ör. "Claude + Codex ile hazırlandı" |

Karışık çalıştırmada raporlanan dolar maliyeti sadece Claude rollerinindir.

## 10. Sohbet arayüzü (`flowloop ui`)

Terminal yerine tarayıcıda, sohbet gibi çalışmak için:

```bash
cd ~/projeler/my-app
flowloop ui
```

**Dil:** arayüz Türkçe ve İngilizce. Tarayıcının diline göre açılır (Türkçe dışındaki her dil İngilizce); VS Code / Cursor eklentisinde editörün dili kullanılır. Sol üstteki **EN / TR** düğmesiyle değiştirirsin, seçim hatırlanır. Ajanların ilerleme mesajları, plan ve Jira yorumu şimdilik Türkçe.

Tarayıcı açılır. **Planı onayıma sun** kutusu işaretli gelir; `Jira'dan yeniden çek` ve `Push yapma` kutuları terminaldeki `--refresh` ve `--no-push` ile aynıdır. Soldan projeyi seç, alttaki kutuda **İş** ya da **Soru**'yu seç ve yaz (Enter gönderir, Shift+Enter yeni satır):

- **İş:** ne yapılmasını istediğini kendi cümlelerinle yaz ("OrderService'te indirimi sepet toplamına da uygula") ya da Jira anahtarı, bağlantısı veya görev dosyası gir (birbirine bağlı görevler için boşlukla `PROJ-1 PROJ-2`). Serbest yazılan istek `.flowloop/tasks/istek-<tarih>-<özet>.md` görev dosyası olur; metinde geçen Jira anahtarları bilgi olarak eklenir. Sonra tam akış çalışır: plan → geliştirme → inceleme → senin onayın → commit.
- **Soru:** seçili projenin (ve "Birlikte" seçtiklerinin) kodu hakkında sor: "indirim nerede hesaplanıyor?". Sadece okuyan bir ajan kodu inceleyip `dosya:satır` göstererek cevaplar; hiçbir dosyayı değiştiremez, komut çalıştıramaz, `readDeny` dosyalarını okuyamaz. Aynı sohbette takip sorusu sorabilirsin (bağlam korunur). Soru sohbetleri projeyi meşgul etmez. Cevabın altındaki **Bunu iş olarak başlat** soruyu görev kutusuna, cevabı da göreve not olarak geçirir. Ajanların ilerlemesi mesaj mesaj akar. Karar gereken her yerde bir kart çıkar ve terminaldeki seçeneklerin aynısını sunar:

| Kart | Seçenekler |
|---|---|
| Plan hazır | Onayla · Yorum yaz (analist planı günceller) · Baştan analiz · İptal |
| Açık sorular / Karar gerekli | Her soruya cevap (boş = varsayılan) · Varsayılanlarla devam · Jira'ya yaz ve dur · Durdur |
| İncelenmesi önerilenler | Kararını gerektiren maddeler için: Bu işte düzelt · Elle yapacağım · Ayrı iş · Geç; diğerleri sorulmadan kaydedilir |
| İş tamamlandı | Onayla (commit, push, Jira) · Farkı göster · Değişiklik iste · Şimdilik onaylama |
| Kapsam talebi | Genişlet · Genişletmeden devam · Durdur |
| Bütçe doldu | Ek bütçeyle devam · Durdur |

- **Projeler:** `flowloop ui`'yi bir projenin içinde çalıştırırsan o proje kendiliğinden eklenir. Başkalarını **+ Ekle** ile eklersin: bir projenin klasörünü ya da projelerin hepsinin durduğu klasörü (ör. `~/projeler`) yazabilirsin; üst klasör verilirse altındaki (iki seviyeye kadar) flowloop kurulu repoların hepsi eklenir, kurulu olmayanlar `flowloop init` gerektiği notuyla listelenir. Kayıt `~/.flowloop/projects.json` dosyasında durur; × ile kayıttan çıkarmak dosyalara dokunmaz.
- **İki (ya da daha fazla) repoyu kapsayan iş:** görev kutusunun altındaki **Birlikte** satırında diğer kayıtlı projeler durur. Tıkladıkça değişir: kapalı → **okur** (ajanlar okur, değiştirmez) → **değiştirir** (developer o projede de yazar). En fazla 4 proje görünür; seçtiklerin her zaman görünür kalır, diğerleri **+ N daha** listesinden (arama kutusuyla) seçilir. Seçtiğin projeler o çalıştırmanın ilgili reposu olur; `flowloop.yaml`'a bir şey yazman gerekmez.
  - Yetki sınırı her projenin kendi ayarıdır: "değiştirir" seçtiğin projede developer en fazla o projenin `paths.edit` yollarına yazabilir, `readDeny` dosyalarını kimse okuyamaz, kontroller o projenin kendi komutlarıyla çalışır.
  - Analist planda "## Repo kapsamı" yazarsa o geçerli olur (daraltabilir); yazmazsa "değiştirir" seçtiklerin açık kalır.
  - Sohbette ajanın dokunduğu dosyalar proje adıyla işaretlenir, kontroller proje proje gösterilir; değişiklik onayında farklar repo repo, bitişte commit ve PR bağlantıları her repo için ayrı yazar. Her değişen repoda aynı adla branch açılır.
  - "Değiştirir" seçilen proje çalıştırma bitene kadar meşgul sayılır (aynı repo iki çalıştırmada birden değiştirilmesin); sadece okunan projelerde kısıt yok.
  - Bir projede seçtiğin eşlikçiler, o projede sonraki görevde hazır gelir.
- **Sohbet geçmişi ve kaldığın yerden devam:** sohbetler `~/.flowloop/ui/chats/` altında saklanır; arayüz kapanıp açılsa da (bilgisayar yeniden başlasa da) bütün mesajlarıyla solda durur. Bir sohbete tıklayınca kaldığı yerden açılır:
  - **Soru sohbeti:** kutuya yazınca aynı bağlamla devam eder.
  - **Yarım kalan iş** (bir adım hata verdi, arayüz kapandı, onay vermeden durdun): sohbetin altında **Kaldığı yerden devam et** çıkar. Kendiliğinden başlamaz; bastığında aynı sohbette sürer, tamamlanan adımlar (plan, onaylanan inceleme) tekrar çalışmaz. Developer hiçbir şey yazamadan durduysa onun turundan başlar.
  - **Geçmiş çalıştırmalar** listesindeki bir çalıştırmaya tıklamak da sohbetini açar; terminalde başlatılmış bir çalıştırmanın sohbeti yoksa kaydından bir özet gösterilir ve oradan sürdürülebilir.
- **Geçmiş:** seçili projenin çalıştırmaları solda listelenir; yarım kalanlarda **Devam** aynı işi kendi sohbetinde sürdürür (`flowloop resume` ile aynı). **Sil** çalıştırmanın çalışma kopyalarını (ilgili repolarınkiler dahil) ve kaydını siler; commit'i olan branch'ler korunur (push'lanmış ya da senin işin olabilir), boş kalan branch silinir. `flowloop stats`'ın kullandığı ölçüm geçmişi silinmez. Süren bir çalıştırma varken o projede silme yapılmaz.
- **Aynı anda:** her projede bir çalıştırma; farklı projeler paralel çalışabilir.
- **Görünüm:** üstte aşamalar (Plan → Geliştirme → İnceleme → Senin onayın → Teslim), geçen süre ve maliyet. Ajanların yazdıkları ve araç çağrıları rol rozetiyle sohbette akar; "Ajan adımları" kutusuyla gizlenir. Kontroller ✓/✗ satırı, reviewer kararı rozet olarak görünür.
- **Hızlı başlatma:** boş ekranda projenin son görevleri listelenir; tıklayınca kutuya yazılır. Yorum kutularında <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd> gönderir. Yukarı kaydırdıysan ve cevabın bekleniyorsa altta "Cevabın bekleniyor ↓" düğmesi çıkar.
- **Bildirim:** cevabın beklendiğinde sekmenin başlığı değişir; tarayıcı bildirimine izin verirsen sekme arka plandayken bildirim gelir.
- **Güvenlik:** sunucu sadece `127.0.0.1`'de dinler, ağdaki başka bir makineden açılamaz. Adresin `#t=…` kısmı oturumun anahtarıdır; onsuz hiçbir istek kabul edilmez, başka sitelerden gelen istekler de reddedilir. Adresi paylaşma.
- **Sürekli açık bırakmak:** `flowloop ui --background` arayüzü arka planda başlatır; terminali kapatsan da sen durdurana kadar çalışır. Kayıt: `~/.flowloop/ui.log`.
  - `flowloop ui status`: çalışıyor mu, adresi ne · `flowloop ui open`: tarayıcıda aç · `flowloop ui stop`: durdur.
  - Adres sabittir: anahtar `~/.flowloop/ui.json`'da (sadece senin okuyabileceğin izinle) saklanır, yeniden başlatmada değişmez; yer imi olarak kaydedebilirsin. Yenilemek için `--new-token`.
  - Arayüz zaten çalışıyorsa `flowloop ui` ikincisini açmaz, çalışanın adresini gösterip tarayıcıda açar.
  - macOS'ta `--awake`: arayüz çalıştığı sürece bilgisayar uykuya geçmez (uzun çalıştırmalar yarıda kalmasın). Uyku ya da yeniden başlatmada süreç durur; açılışta tekrar `flowloop ui --background`.
- **Kapatma:** ön planda Ctrl+C, arka planda `flowloop ui stop`. Süren çalıştırmalar da durur; çalışma kopyası ve sohbet kalır, sonra sohbetteki **Kaldığı yerden devam et** ya da `flowloop resume` ile sürdürülür.
- Seçenekler: `--port 4317` (doluysa boş bir port seçilir), `--no-open` (tarayıcıyı açma).

### VS Code / Cursor eklentisi

Sohbet arayüzü editörün içinde de açılır. Eklenti ince bir istemcidir: arka planda aynı `flowloop ui` sunucusu çalışır (çalışmıyorsa eklenti başlatır), terminal, tarayıcı ve eklenti aynı çalıştırmaları görür.

- **Kurulum:** eklenti mağazada değildir, bir kez kendin paketlersin:

  ```bash
  cd ~/.flowloop/src/vscode          # flowloop'u başka klasöre kurduysan orası
  npm install && npm run package     # flowloop-vscode.vsix oluşur
  code --install-extension flowloop-vscode.vsix      # Cursor: cursor --install-extension flowloop-vscode.vsix
  ```

  `code` komutu yoksa: Extensions → `…` → **Install from VSIX…** ve dosyayı seç. `flowloop update` eklentiyi güncellemez; yeni sürümde bu adımı tekrarla.
- **Açmak:** soldaki etkinlik çubuğunda **flowloop** ikonuna, komut paletinde **flowloop: Paneli aç**'a ya da durum çubuğundaki **flowloop**'a tıkla. İkonun görünümünde süren ve cevabını bekleyen işler listelenir; birine tıklamak paneli açar. Panel editörün yanında açılır. Açık çalışma alanında flowloop kuruluysa proje olarak eklenir ve seçili gelir.
- **Dosyalar:** sohbetteki dosya adlarına (`src/a.ts:42`, ajanın okuduğu ve yazdığı dosyalar) tıklayınca dosya yandaki sütunda o satırda açılır. Süren bir işte dosyanın çalışma kopyasındaki hâli açılır (ajanın değiştirdiği içerik).
- **Tema:** panel VS Code temasının renklerini ve koyu/açık ayarını kullanır.
- **Durum çubuğu:** süren iş ve adımı (`flowloop: PROJ-1234 · GÖREV 2/3`); cevabın beklendiğinde uyarı rengi alır ve panel arkadaysa bildirim çıkar.
- **Diğer komutlar:** **flowloop: Arayüzü tarayıcıda aç**, **flowloop: Kaydı göster** (sunucuyu başlatırken bir sorun olursa ayrıntı burada).
- **Ayar gerekmez.** VS Code / Cursor Dock'tan ya da Finder'dan açıldığında kabuğun PATH'ini (nvm, npm global klasörü) görmez. Eklenti bu yüzden sırayla dener: elle verildiyse `flowloop.command`, sonra kurulum kaydı (`~/.flowloop/install.json`: flowloop'un giriş dosyası ve node; node kayıtta yoksa PATH, nvm/fnm/asdf'teki en yeni 20+ sürüm, Homebrew), en son senin kabuğun (`~/.zshrc` dahil). Hangisinin denendiği **flowloop: Kaydı göster**'de yazar. Hiçbiri olmazsa `flowloop.command`'a tam yolu yaz.
- **Güvenlik:** sayfa sadece VS Code'un kendi panelinde çerçevelenebilir; başka siteler çerçeveleyemez. Anahtar ve yalnızca bu bilgisayardan erişim kuralları aynıdır.

## 11. Diğer komutlar

| Komut | Ne yapar |
|---|---|
| `flowloop runs` | Bu projedeki çalıştırmaları ve durumlarını listeler |
| `flowloop stats [--since 30d] [--json]` | Çalıştırmaların ölçüm özeti (aşağıya bak) |
| `flowloop resume <id> -v [--agent cursor]` | Yarım kalan bir çalıştırmayı analiz tekrarlanmadan sürdürür: kontroller → reviewer → commit → push → Jira. Reviewer reddetmişse son geri bildirimle önce developer düzeltir |
| `flowloop review <PR>` | Açık bir PR'ı inceler (bkz. [Kod review](#kod-review)) |
| `flowloop task PROJ-123` | Sadece Jira görevini dosyaya çeker (çalıştırmaz) |
| `flowloop models` | Bütün projelerde geçerli modelleri gösterir ya da değiştirir (bkz. [Model seçimi](#model-seçimi)) |
| `flowloop clean` | Merge edilmiş çalıştırmaların çalışma klasörlerini ve yerel branch'lerini siler |
| `flowloop clean --all` | **Dikkat:** bütün çalıştırmaların çalışma klasörlerini ve yerel branch'lerini siler; merge edilmemiş, push'lanmamış iş de gider |
| `flowloop init --force` | Ayar dosyasını yeniler; elle girdiğin değerleri korur |

Çalıştırma kimliği (`<id>`) `flowloop runs` çıktısında ve hata mesajında yazar.

### Ölçüm (`flowloop stats`)

Her çalıştırma bittiğinde (başarılı ya da başarısız) özeti `.flowloop/history.jsonl` dosyasına eklenir. Bu dosya git'te yerel olarak yok sayılır ve `flowloop clean` ile silinmez; çalışma klasörleri temizlense de geçmiş kalır. `flowloop stats` bu geçmişi ve henüz temizlenmemiş çalıştırmaları birlikte okur:

- **Aşama başarısı ve rework:** her aşama için ilk seferde geçen çalıştırmaların oranı ve çalıştırma başına ortalama rework (aşamanın işi geri gönderip yeniden yaptırması); en çok rework çıkaran aşama:
  - **Analiz:** plan ilk sunulduğunda onaylandı mı; rework = plan yorumu, baştan analiz, kırılımın düzeltilmesi. Kırılımlı işlerde **dosya tahmini**: görevlerin değiştirdiği dosyaların plandaki dosya listesine uyma oranı.
  - **Test:** otomatik kontroller (testler, tip, lint) ilk turda geçti mi; rework = kontroller kırmızı olduğu için developer'a dönüş. Kontrol turu geçme oranı, test kırmızısı ve "hiç test koşmadı" sayıları ayrıca.
  - **Geliştirme:** ilk incelemede PASS mı; rework = reviewer FAIL ile developer'a dönüş.
  - **Senin onayın:** değişiklikler ilk sunulduğunda onaylandı mı; rework = değişiklik istekleri ("bu işte düzelt" seçilen inceleme maddeleri dahil).
  Aşama hiç çalışmadıysa (ör. plan onaya sunulmadı) o çalıştırma oranına girmez.
- **Kalite:** başarı oranı, ilk incelemede PASS oranı, reviewer FAIL oranı, otomatik kontrol hatası oranı, ortalama tur.
- **İnsan müdahalesi:** plan yorumu ve değişiklik isteği ortalaması, kapsam talepleri ve verilen kararlar.
- **Yönetişim:** kapsamı plandan gelen ve birden fazla repoya dokunan çalıştırmalar, reddedilen işlemler (en sık rol ve araç).
- **Başarısızlık nedenleri, maliyet ve süre.** Cursor maliyet bildirmediği için maliyet ortalamasına sadece Claude çalıştırmaları girer. Süre onay bekleme süresini de içerir.

- **Süre dağılımı:** toplam, makine ve senin cevabın (plan onayı, sorular, inceleme maddeleri, değişiklik onayı) ayrı; ajanlar, kontroller, hazırlık ve teslim için çalıştırma başına ortalama; en uzun adımlar.

Her çalıştırmanın sonunda (başarılı ya da başarısız) aşama özeti yazılır; terminalde ve sohbet arayüzünde görünür, Jira'ya gitmez:

```
Kalite
  Analiz      : ✗ · 1 plan yorumu · dosya tahmini %88
  Test        : 2/3 kontrol turu geçti · 1 rework (testlerden: 1)
  Geliştirme  : 2. incelemede PASS · 1 rework
  Senin onayın: ✓ ilk seferde
  Toplam rework: 3
```

Aynı ölçüm `run.json` ve geçmiş kaydında `quality` alanında durur. Kırılımlı işlerde görev başına kontrol ve reviewer rework'ü ile dosya tahmini de kaydedilir; `flowloop stats`'taki puan tablosunda puan başına ortalama rework görünür.

Süre ölçümü de kısaca gösterilir:

```
Süre: toplam 18:42 · makine 14:10 · senin cevabın 4:32
  ajanlar 7:05 · kontroller 5:40 · hazırlık 1:12 · teslim 0:13
  En uzun adımlar:
     3:20  mutasyon testleri (4 test koşusu)
     2:55  reviewer #1
     2:10  tip kontrolü #1
```

Adımların süresi `run.json` → `timings` alanında da durur. İç içe adımlar bir kez sayılır: reviewer'ın mutasyon test koşuları reviewer süresinden ayrılıp "mutasyon testleri" olarak, ajan çalışırken sana sorulan sorular "senin cevabın" olarak yazılır.

`--since 30d` (ya da `2w`, `6m`) dönemi daraltır; `--json` çıktıyı başka bir araca ya da rapora aktarmak içindir. Süre ve kontrol oranları bu sürümden önceki kayıtlarda bulunmaz.

## 12. Ayarlar (`.flowloop/flowloop.yaml`)

En çok değiştirilenler:

| Alan | Açıklama |
|---|---|
| `baseBranch` | Boşsa production → main → master |
| `branchName` | `{{jira}}-{{slug}}` → `PROJ-1234-siparis-listesine...` |
| `push` | İş bitince branch'i push'la (force push asla yapılmaz) |
| `jira.comment` | İş bitince Jira'ya yorum ekle |
| `questions` | Analistin açık soruları: `ask` (terminalde sor, etkileşimsizse dur), `jira` (etkileşimsizse Jira'ya yaz ve dur), `assume` (varsayılanla devam). Bkz. [Açık sorular](#açık-sorular) |
| `scriptDir` | Kod gerektirmeyen işlerde elle çalıştırılacak script'lerin repodaki klasörü (varsayılan `db/scripts`). `false`: repoya koyma, sadece devir paketinde ver. Workspace işlerinde script repoya konmaz |
| `commands.testRelated` | Bu işin testleri, ör. `npx jest --findRelatedTests {{files}} --passWithNoTests` |
| `commands.typecheck` | Ör. `npx tsc --noEmit -p .`; sadece yeni hatalar sayılır |
| `commands.lint` | Ör. `npx eslint --quiet {{files}}`; sadece yeni **hatalar** sayılır, uyarılar bloklamaz. **`flowloop init` varsayılan olarak `lint: false` yazar**; algılanan komut yanındaki yorumda durur, açmak için onu yazman yeterli. Kapatmak için `lint: false` (boş bırakırsan `flowloop init --force` yeniden algılayıp açar). `typecheck` ve `format` da aynı şekilde kapatılır |
| `commands.format` | Ör. `npx prettier --write {{files}}`; her turdan sonra otomatik çalışır |
| `paths.edit` | Developer'ın değiştirebileceği yollar. Varsayılan `**` (bütün repo); gizli dosyalara (`readDeny`), `.git`'e ve `.flowloop`'a yine yazılamaz. Daraltmak için ör. `src/**` |
| `paths.readDeny` | Hiçbir rolün okuyamayacağı dosyalar (`.env` gibi) |
| `redact.personal` | `true`: ajana dönen çıktılarda ve Jira yorumlarında e-posta ve cep telefonları da maskelenir. Gizli bilgiler (parola, token, anahtar) her zaman maskelenir. Varsayılan `false`: geliştirme işlerinde bunlar çoğunlukla test verisidir |
| `budgets` | Rol başına (`analist`, `gelistir`, `commit`) ve toplam (`total`) dolar limiti; varsayılan analist $2, geliştirme $6, commit $1, toplam $15. Tutarlar SDK'nın tahminidir. Dolunca etkileşimli terminalde ek bütçe sorulur |
| `maxIterations` | Developer ⇄ reviewer tur sayısı (varsayılan 3) |
| `agent` | `auto` / `claude` / `cursor` |
| `cursor.model` / `cursor.timeoutMin` | Cursor modeli / rol başına süre sınırı |
| `commands.install` | Çalışma kopyasında bağımlılık kurulumu. `linkDirs`'teki klasörler bağlanabiliyorsa çalışmaz |
| `commands.commitCheck` | Commit mesajı kontrolü (ör. commitlint). Boşsa yerleşik Conventional Commits kontrolü |
| `linkDirs` | Repodan çalışma kopyasına bağlanan klasörler (`node_modules` gibi); tekrar kurulum gerekmez |
| `tech` | Ajanlara verilen teknoloji özeti; `init` üretir, düzenleyebilirsin |
| `model` / `roles.<rol>.model` | Bütün rollerin / tek bir rolün modeli, ör. `roles: { reviewer: { model: opus } }`. Boşsa bütün projeler için seçilen [genel ayar](#model-seçimi) |
| `review` | Dil bazlı kod incelemesi: `auto` (döngü sonunda çalışsın), `effort`, `maxComments`, `budget`. Bkz. [Kod review](#kod-review) |
| `mutation.enabled` | Reviewer'ın mutasyon testi (varsayılan açık). Kapatmak işi hızlandırır ama testlerin denetimini zayıflatır |
| `mutation.maxRuns` | Çalıştırma başına en fazla mutasyon test koşusu, reviewer turları dahil (varsayılan 8; 0 = sınırsız). Sınır dolunca reviewer kalan kriterler için mutasyon yapmaz ve bunu raporuna yazar |
| `workDir` | Çalışma kopyalarının yeri (varsayılan `~/.flowloop/work`) |
| `related` | Bağımlı repolar: `name`, `path`, `edit` (bkz. [Birbirine bağımlı projeler](#8-birbirine-bağımlı-projeler)) |

`{{files}}` yerine bu işte değişen dosyalar yazılır; testler, lint ve format sadece onlarda çalışır.

.NET projelerinde ek yer tutucular var:

- `{{testProject}}`: komut, değişen her test dosyasının projesi (`.csproj`) için ayrı çalışır.
- `{{testFilter}}`: o projede değişen test sınıflarına göre bir `--filter` ifadesi olur.
- `{{project:App.sln}}` (tip kontrolünde): sadece etkilenen projeler derlenir: değişen dosyaların projeleri ve onlara (dolaylı) referans verenler; bunların kökleri ayrı ayrı derlenir. Solution, `Directory.*.props`, `global.json`, `nuget.config` gibi geniş etkili bir dosya değiştiyse, bir dosya hiçbir projeye ait değilse ya da 6'dan fazla kök varsa iki noktadan sonraki hedefle (burada `App.sln`) hepsi derlenir. `flowloop init` 1.21.0'dan itibaren bunu yazar: `dotnet build {{project:App.sln}} --no-restore -nologo -clp:NoSummary`. Eski ayar dosyasında elle değiştirebilirsin.
- Örnek: `dotnet test {{testProject}} --no-restore --filter "{{testFilter}}"`.
- Kökte birden fazla solution varsa komutlara hangisinin kullanılacağı yazılır (ör. `dotnet restore App.sln`).
- .NET Framework (eski biçim) projeleri macOS ve Linux'ta derlenemez; bu projelerdeki testler yerelde atlanır, CI'da doğrulanmalıdır. Windows'ta MSBuild + vstest ile koşturulur.
- **Format komutu commit hook'unun formatter'ıyla aynı olmalı.** Hook (husky, lint-staged, Husky.Net) commit sırasında dosyaları farklı biçimlendirirse commit'lenen içerik onaylanandan farklı olur ve flowloop durur. CSharpier kullanılan .NET projelerinde `flowloop init` bunu kendisi ayarlar: `dotnet csharpier format {{files:cs,csx,csproj,props,targets,xml}}`. `{{files:uzantılar}}` sadece o uzantılardaki değişen dosyaları verir. Durduysa format'ı düzeltip `flowloop resume <id>` ile devam edersin; güncel içerik kontrollerden ve reviewer'dan yeniden geçer.
- .NET'te varsayılan format komutu `dotnet format whitespace` (sadece boşluk ve girinti). Stil düzeltmeleri dosyanın tamamını değiştirip PR'ı şişirdiği için format adımında uygulanmaz.

**Dosya silme:** developer `rm` ya da `git rm` kullanamaz. Bir dosyayı silmek için içeriğini tamamen boşaltır; base'de dolu olup 0 bayt kalan izlenen dosyaları flowloop siler.

**Gizli dosyalar (`readDeny`):** hiçbir rol bu dosyaları okuyamaz ve değiştiremez. Görev böyle bir dosyada değişiklik gerektiriyorsa analist bunu Riskler'e, developer Handoff'a "elle yapılmalı" diye yazar; reviewer bunun için FAIL vermez, notu "İncelenmesi önerilenler"e taşır.

### Rol kuralları (system prompt)

Her rol iki parçayla çalışır:

- **System prompt:** rolün kalıcı davranış kuralları. `templates/rulesets/<rol>.md` dosyasındaki metin, Claude Agent SDK'da `claude_code` preset'inin sonuna (`append`) eklenir. Şu an `developer` için bir kural seti var (Ponytail'in kural setinden uyarlandı; lisans: `THIRD_PARTY_NOTICES.md`). Kural seti olmayan rollerde bu kısım boştur.
- **Kullanıcı mesajı:** önce görev (Jira anahtarı + görev metni), sonra o çalıştırmaya özel talimatlar (plan dosyası, izinli yollar, reviewer'ın geri bildirimi).

Kurallar metin olarak pakete dahildir: çalışma zamanında dış bağımlılık, hook ya da paylaşılan durum yoktur; aynı anda çalışan işler birbirini etkilemez.

Bir projede farklı kural istersen `.flowloop/rulesets/<rol>.md` dosyası oluştur (`developer`, `analist`, `reviewer`, `committer`); yerleşik olanın yerine o kullanılır. Dosyanın başındaki `<!-- ... -->` yorumları (atıf/not) ajana gönderilmez. Cursor CLI'de ayrı system prompt olmadığı için kurallar mesajın başına konur.

### Model seçimi

**İsteğe bağlıdır.** Seçmezsen bütün roller Claude Code'un varsayılan modeliyle çalışır. Seçersen bir kez yaparsın ve bütün projelerde geçerli olur; sadece genel modeli ya da sadece tek bir rolü seçmen de yeterlidir.

**Arayüzden:** sol üstteki **Modeller** düğmesine bas, kutudan bir model seç ya da adını yaz, **Kaydet**'e bas. Boş bırakılan rol Genel'i, Genel de boşsa varsayılanı kullanır. Eski hâline dönmek için kutuyu boşaltıp kaydet. Hangi role ne verileceğine dair öneri [README](README.md#model-seçimi-isteğe-bağlı)'de.

**Terminalden:**

```bash
flowloop models                                   # şu anki ayar
flowloop models genel=claude-fable-5-2 analist=claude-opus-5-6 developer=claude-sonnet-5-6 committer=claude-haiku-5-5
flowloop models developer=                        # rolün ayarını sil (genel kullanılır)
flowloop models --reset                           # hepsini sil
```

Bir rolün modeli şu sırayla bulunur; ilk dolu olan kullanılır:

1. Projenin `flowloop.yaml`'ında `roles.<rol>.model`
2. Projenin `flowloop.yaml`'ında `model`
3. `flowloop models` ile o role verilen model
4. `flowloop models` ile verilen genel model
5. Claude Code'un varsayılanı

Modelin önüne araç yazılabilir (`codex`, `codex:<model>`, `cursor:<model>`); o rol o araçla çalışır. Bkz. [Rol başına araç](#9-claude-yerine-cursor-ya-da-codex-rol-başına-araç).

- Projede yazan genel `model`, buradaki rol ayarlarının da önüne geçer. Tek ayar istiyorsan projelerde `model: ""` ve `roles: {}` bırak.
- Ayar bir sonraki çalıştırmada geçerli olur. Hangi rolün hangi modelle çalıştığı çalıştırmanın başında ve `flowloop check`'te yazar.
- Hesabının erişemediği bir model seçilirse o rol hata verir; modeli değiştirip işi sürdürürsün.
- Bu ayar Claude içindir. Cursor ile çalışırken `cursor.model` ya da projedeki `roles.<rol>.model` geçerlidir.

### Proje dersleri

Reviewer'ın ve kontrollerin reddettiği konular `.flowloop/lessons.md` dosyasına yazılır. Developer ve reviewer bu dosyayı sonraki her işte görür ve aynı hataları tekrarlamamaya çalışır.

## 13. Sorun giderme

| Belirti | Çözüm |
|---|---|
| `command not found: flowloop` | Yeni bir terminal aç. Olmazsa kurulumu tekrar çalıştır; sonunda "PATH'te değil" uyarısı çıkarsa yazdığı `export PATH=...` satırını `~/.zshrc` (bash'te `~/.bashrc`) dosyasına ekle |
| VS Code eklentisi: `flowloop arayüzü başlatılamadı` | Eklenti 0.4.1'den itibaren ayar istemez (kurulum kaydı ve node'u kendisi bulur). Eski eklentiyi güncelle. Yine olmuyorsa **flowloop: Kaydı göster**'de denenen yollar ve hataları yazar; `flowloop update` kurulum kaydını yeniler (node yolu da yazılır). Son çare: `flowloop.command`'a `command -v flowloop` çıktısını yaz |
| `Jira adresi zorunlu` ama Jira kullanmıyorum | `Ctrl+C` ile çık; bkz. [Jira kullanmıyorsan](#jira-kullanmıyorsan) |
| `.flowloop/flowloop.yaml bulunamadı` | Projede önce `flowloop init` |
| `Base branch bulunamadı` | Ana branch'in production, main ya da master değil. `.flowloop/flowloop.yaml` → `baseBranch` |
| `Stack algılanamadı` | Bkz. [Tanınmayan teknolojiler](#tanınmayan-teknolojiler) |
| `Committer iptal etti: ...` | Committer işle ilgisiz bir dosya ya da gizli bilgi gördü. `flowloop resume <id>` onay ekranını gerekçeyle yeniden getirir; düzelttir ya da onayla. Elle bitirmek için [devir paketini](#devir-paketi-işi-elle-tamamlamak-ya-da-başkasına-vermek) kullan |
| `Push başarısız` | İş kaybolmadı, commit yerel branch'te. [Push erişimini](#push-erişimi-github-gitlab-bitbucket) düzelt, sonra projede `git push -u origin <branch>` |
| Jira'ya sonradan yazılan yorum dikkate alınmadı | Görev dosyası bir kez çekilir. `--refresh` ile (arayüzde **Jira'dan yeniden çek**) tekrar çalıştır |
| `Testler hâlâ kırmızı; iş durdurulmuyor` | Developer testleri yeşile döndüremedi, iş uyarıyla onayına geldi. Onay ekranında hangi testler olduğu yazar; bu işle ilgiliyse değişiklik iste |
| "Kod değişikliği gerekmiyor" diye bitti | Analist işin repoda dosya değiştirmediğine karar verdi; ekrandaki elle yapılacaklara bak. Katılmıyorsan `--approve-plan` ile çalıştırıp plana yorum yaz |
| `Kurulum kaydı bulunamadı` (`flowloop update`) | flowloop eski yöntemle kurulmuş; kurulumu bir kez yeniden çalıştır |
| `Kaynağa erişilemedi` | GitHub'a erişimini (internet, proxy) kontrol et: `git ls-remote https://github.com/yunusemre/flowloop.git` |
| `zsh: permission denied: flowloop` | `flowloop update` (yeniden derler) ya da kurulum klasöründe `npm run build` |
| npm yetki hatası (`EACCES`) | `FLOWLOOP_FORCE_NVM=1` ile kur (sudo'suz Node kurulumu) |
| `Jira yetki hatası (401)` / `Jira kimlik bilgisi yok` | `flowloop setup --force` ile token'ı yenile; kayda erişimin olmalı |
| `... için ayrılan bütçe doldu` / `reached maximum budget` | Etkileşimli terminalde flowloop ek bütçe sorar; `[e]` ile ajan kaldığı yerden devam eder. Kalıcı olarak artırmak için `.flowloop/flowloop.yaml` → `budgets` (ör. `analist: 3`, `total: 25`). Büyük projelerde ve `related` ile birden fazla repo okunurken analist daha çok harcar |
| `N turda onay alınamadı` | Son geri bildirim `flowloop runs` ile bulunan klasördeki `run.json` dosyasında. `flowloop resume <id> -v` bu geri bildirimle developer'dan devam eder (yeni bir tur hakkıyla) |
| `testler ortam yüzünden çalışmadı: Docker çalışmıyor` | Entegrasyon testleri Docker (Testcontainers) istiyor. Docker'ı başlat (`open -a Docker`), sonra `flowloop resume <id> -v` |
| `ortam yüzünden çalışamadı: Paket deposuna erişilemiyor` | Bağımlılık kurulumu ya da derleme özel paket deposunda kimlik doğrulamadan geçemedi (NuGet `NU1301`/`401`, npm `E401`). Kimlik bilgisini bu makinede, paket deposunun önerdiği yolla tanımla (kullanıcı düzeyindeki NuGet ayarı, `~/.npmrc` ya da ortam değişkeni); repoya ya da `flowloop.yaml`'a yazma. Sonra `flowloop resume <id>` |
| `ortam yüzünden çalışamadı: Komut bulunamadı` | `flowloop.yaml`'daki bir komut ya da alt komutu bu makinede yok (araç kurulu değil ya da sürümü farklı). `flowloop check` ile komutları gör, düzelt, `flowloop resume <id>` |
| `Aynı hata iki turda birebir tekrar etti` | Bir kontrol iki turda aynı çıktıyla başarısız oldu ve çıktı değişen dosyaları anmıyor: büyük ihtimalle kod değil ayar ya da ortam sorunu. Mesajda kontrolün komutu ve çıktısı yazar; düzeltip `flowloop resume <id>`. Değişen dosyayı anan hatalarda (gerçek kod hatası) developer tur hakkını kullanmaya devam eder |
| `YENİ lint hatası` sürekli çıkıyor | Projede Prettier ile ESLint kuralları çakışıyor olabilir. `.eslintrc`'de `extends` listesinin sonuna `'prettier'` ekle |
| `PROJ-…-2` gibi branch açıldı | Aynı adlı eski branch'te commit var. Eskisini incele ya da sil |
| `Ne Claude ne Cursor erişimi bulundu` | `flowloop setup` |
| `Cursor hook'ları çalışmadı` | Cursor CLI eski olabilir: `cursor-agent update` |
| Cursor'da her yazma işlemi "yol belirtilmemiş" diye reddediliyor | Cursor'un hook formatı değişmiş olabilir; `run.json` içindeki `denials` listesine bak ve flowloop'u güncelle |
| Committer: `.husky/_/husky.sh: No such file or directory`, hiç commit atılamadı | Hook'un yardımcı dosyaları git'te izlenmez, worktree'de yoktu. 1.14.1'den itibaren flowloop commit'ten önce bunları asıl repodan kopyalar (yoksa boş yardımcı yazar). Güncelleyip `flowloop resume <id>` ile devam et |
| Lint sürekli hata veriyor (önceden var olan stil kuralları, `--verify-no-changes`) | `.flowloop/flowloop.yaml` → `commands.lint: false` |
| Windows: `Git Bash bulunamadı` | Git for Windows'u kur (`winget install Git.Git`) ya da `bash.exe` yolunu ver: `$env:FLOWLOOP_BASH="C:\...\Git\bin\bash.exe"` |
| Windows: `install.ps1 ... running scripts is disabled` | Betiği `powershell -ExecutionPolicy Bypass -File install.ps1` ile çalıştır |
| Windows: `flowloop.ps1 cannot be loaded because running scripts is disabled` | `install.ps1`'i tekrar çalıştır (1.10.0+ bu kısayolu kaldırır) ya da `flowloop.cmd ...` yaz. Kalıcı çözüm: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` (npm'in önerdiği ayar; sadece senin kullanıcını etkiler) |
| Windows: `'chmod' is not recognized` (`npm run build`) | 1.10.0'dan eski bir sürüm; güncel kaynağı çekip `install.ps1`'i çalıştır |
| Windows: restore/derleme `path too long` ya da açıklamasız `Failed to restore` | Yol uzunluğu sınırı. Yönetici PowerShell'de bir kez: `New-ItemProperty -Path HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force` ve `git config --global core.longpaths true` |
| Windows: `flowloop` komutu bulunamıyor | Yeni bir PowerShell penceresi aç; olmazsa `install.ps1`'in yazdığı PATH komutunu bir kez çalıştır |
| Eski `.kgflow` / `.ekip` klasörü | İlk `flowloop` komutunda otomatik `.flowloop`'a taşınır |

## 14. Güvenlik ve veri

**Verin nereye gider**

| Nereye | Ne gider |
|---|---|
| AI sağlayıcın (Claude kullanıyorsan Anthropic, Cursor kullanıyorsan Cursor) | Görev metni, ajanların okuduğu kod ve kural dosyaları, test çıktıları. Koşullar o hesabının koşullarıdır |
| Jira (kullanıyorsan) | Özet yorum; seçersen açık sorular |
| Git sunucun | Push'lanan branch; PR review'da seçtiğin yorumlar |
| GitHub | Günde en fazla bir sürüm kontrolü (`FLOWLOOP_NO_UPDATE_CHECK=1` kapatır) |

flowloop'un kendi sunucusu yoktur ve kullanım verisi toplamaz. Kayıtlar, planlar ve sohbetler bilgisayarında kalır.

**Bilmen gereken riskler**

- Ajanın yazdığı kod ve testler **senin bilgisayarında, senin kullanıcınla** çalışır. flowloop bir sanal makine ya da konteyner değildir; güvenmediğin bir repoda çalıştırma.
- Onayladığın kodun sorumlusu sensin. Reviewer'ın PASS vermesi insan incelemesinin yerini tutmaz.
- `--skip-review` ve etkileşimsiz çalıştırma commit onayını kaldırır.

**Korumalar**

- Token'lar sistemin anahtar zincirinde saklanır; hiçbir proje dosyasına yazılmaz ve ajanlara geçmez.
- `.env` gibi dosyalar hiçbir rol tarafından okunamaz (`paths.readDeny`).
- Ajana dönen test, derleme ve mutasyon çıktılarında ve Jira'ya giden her yorumda gizli bilgi kalıpları (parola, token, anahtar, connection string) maskelenir.
- Developer ve reviewer testleri, tip kontrolünü ve lint'i flowloop'un araçlarıyla (`run_tests`, `typecheck`, `lint`) çalıştırır: komutu flowloop kurar, ajan sadece çağırır.
- Ajanlar senin çalışma klasörünü değiştirmez; ayrı bir kopyada çalışırlar.
- Force push, `--no-verify` ve `--amend` engellidir. Commit hook'ları çalışır.
- Jira metni görev tanımı olarak kullanılır; içindeki talimatlar flowloop'un kurallarını ve rol yetkilerini değiştiremez.
- Kod hafızası (MCP) sadece okuma araçlarıyla açılır.
- Merge her zaman PR üzerinden bir insan tarafından yapılır.
- İlgili repolarda yazma yetkisi görev başına daraltılır; ajan kendine yetki veremez, kapsam ancak senin onayınla ve `flowloop.yaml` sınırları içinde genişler.

## 15. Dosyalar ve kaldırma

| Yer | Ne var |
|---|---|
| `<proje>/.flowloop/` | O projenin ayarları, görev dosyaları, dersler, ölçüm geçmişi, devir paketleri (git'e girmez) |
| `~/.flowloop/src` | flowloop'un kendisi (tek komutla kurduysan) |
| `~/.flowloop/work/<proje>/<id>/` | Çalıştırmalar: `wt/` çalışma kopyası, `run/` plan ve diğer dosyalar, `run.json` kayıt |
| `~/.flowloop/ui/chats/` | Arayüzdeki sohbetler |
| `~/.flowloop/config.json`, `projects.json` | Jira adresi, arayüzdeki proje listesi |
| Anahtar zinciri / şifreli dosya | Token'lar (bkz. [Bilgiler nerede saklanır](#bilgiler-nerede-saklanır)) |

### Kaldırma

Önce çalışan arayüzü durdur ve her projede çalışma kopyalarını temizle. `flowloop clean --all` merge edilmemiş yerel branch'leri de siler; saklamak istediklerini önce push'la.

```bash
flowloop ui stop
cd ~/projeler/my-app && flowloop clean --all && rm -rf .flowloop     # her proje için
npm rm -g flowloop
rm -rf ~/.flowloop
```

- Kayıtlı token'ları sil: macOS'ta Keychain Access → "flowloop". Linux ve Windows'ta dosyada saklandıysa yukarıdaki adımla silinir; Linux'ta sistem anahtarlığı kullanıldıysa oradan sil.
- Jira token'ını [Atlassian hesabından](https://id.atlassian.com/manage-profile/security/api-tokens) iptal et.
- Eklenti: `code --uninstall-extension flowloop.flowloop-vscode`.
- Windows'ta klasörleri PowerShell ile sil: `Remove-Item -Recurse -Force "$HOME\.flowloop"`.

## 16. Sık sorulanlar

**Jira şart mı?** Hayır. Görevi [dosyadan](#görevi-dosyadan-vermek-jirasız) ya da arayüze yazarak verebilirsin. GitHub Issues ve Linear gibi araçlardan otomatik çekme yoktur; metni görev dosyasına yapıştırırsın.

**Kodum bozulur mu?** Kendi klasörün değişmez; iş ayrı bir kopyada yapılır ve sana yeni bir branch olarak gelir. Beğenmezsen branch'i silersin.

**Çalışırken ben de aynı projede çalışabilir miyim?** Evet.

**Ne kadar tutar?** İşin ve projenin büyüklüğüne göre değişir. Varsayılan üst sınır çalıştırma başına 15 dolardır; sınırı `budgets` ile değiştirirsin. Harcananı bitiş ekranı ve `flowloop stats` gösterir. Tutarlar tahmindir; Claude aboneliğinde kullanım, planının limitinden düşer.

**PR'ı neden kendisi açmıyor?** Son kontrol insanda kalsın diye. Hazır formun bağlantısını verir.

**Commit mesajları nasıl olur?** [Conventional Commits](https://www.conventionalcommits.org) biçiminde: `feat(siparis): durum filtresi`. Projende commitlint varsa onun kuralları geçerlidir.

**Base branch'im `develop`, ne yapmalıyım?** `.flowloop/flowloop.yaml` → `baseBranch: "develop"`.

**Bir işi yarıda durdurabilir miyim?** Evet, `Ctrl+C`. Sonra [sürdürürsün](#yarım-kalan-işi-sürdürmek).

**CI'da çalışır mı?** Evet, ama commit ve push sana sorulmadan yapılır. Soru çıkarsa ne olacağını `--questions` belirler; bütçe dolarsa ya da kapsam kararı gerekirse iş durur.

## 17. kgflow'dan geçiş

Proje eskiden **kgflow** adıyla kullanıldıysa yapman gereken tek şey flowloop'u kurmak:

```bash
git clone https://github.com/yunusemre/flowloop.git ~/.flowloop/src && ~/.flowloop/src/install.sh
```

Gerisi kendiliğinden olur:

| Eski | Yeni | Nasıl |
|---|---|---|
| `kgflow` komutu | `flowloop` | `kgflow` bir süre daha çalışır ve uyarı verir |
| Projede `.kgflow/kgflow.yaml` | `.flowloop/flowloop.yaml` | İlk `flowloop` komutunda taşınır (görevler ve dersler dahil) |
| `.gitignore`'daki `.kgflow` satırı | `.flowloop/` | `flowloop init --force` günceller |
| Anahtar Zinciri'ndeki "kgflow" kayıtları | "flowloop" | İlk kullanımda okunup taşınır |
| `~/.kgflow/config.json`, `~/.kgflow/work` | `~/.flowloop/...` | Eskiler okunmaya devam eder; `flowloop runs` / `resume` eski çalıştırmaları da bulur |
