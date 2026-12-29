# Değişiklik günlüğü

Sürümler [Semantic Versioning](https://semver.org/lang/tr/) kuralına göre numaralanır: `MAJOR.MINOR.PATCH`.

- **PATCH** (1.0.x): hata düzeltmesi; ayar dosyasında değişiklik gerekmez.
- **MINOR** (1.x.0): yeni özellik; mevcut ayarlar ve komutlar aynen çalışır.
- **MAJOR** (x.0.0): uyumsuz değişiklik; gerekenler burada yazılır (çoğunlukla `kgflow init --force` yeterlidir).

## 1.22.0 — yayınlanmadı

### Yeni
- **Codex desteği ve rol başına araç.** Ajanlar artık OpenAI Codex CLI ile de çalışır (ChatGPT hesabı ya da OpenAI API anahtarı) ve her rol ayrı bir araçla çalışabilir: ör. kodu Claude yazar, reviewer Codex olur. Seçim: `flowloop models reviewer=codex` (ya da `codex:<model>`, `cursor:<model>`), arayüzde **Modeller** penceresi ya da projede `roles.<rol>.agent`. `--agent codex` bütün rolleri Codex yapar.
- Codex'te de yetkiler kodla zorlanır: her kabuk komutu ve dosya değişikliğinden önce flowloop'un politikası karar verir (`PreToolUse` hook'u, bu çağrıya özel; çalışma kopyasına dosya yazılmaz). Salt okuyan komutlar (`cat`, `rg`, `sed -n` …) gizli dosyalar dahil yol yol denetlenir; klasörde `rg` araması git'teki gizli dosyaları okuyacaksa `-g '!desen'` istenir. `apply_patch` yamasındaki her dosya yazma yetkisiyle karşılaştırılır. Kullanıcının `~/.codex/config.toml`'u yüklenmez; web araması ve alt ajanlar kapalı. Codex dolar bildirmediği için token sayısı yazılır, rol başına süre sınırı uygulanır (`codex.timeoutMin`).
- `flowloop setup` Codex'i kurup giriş yaptırabilir; `flowloop check` rol başına aracı ve Codex girişini gösterir. Jira imzası ve rapor karışık çalıştırmada araçları birlikte yazar ("Claude + Codex ile hazırlandı"); dolar maliyeti sadece Claude rollerinindir.

## 1.21.1 — 2026-12-29

### Düzeltildi
- **VS Code / Cursor eklentisi kurulunca ayarsız çalışır (eklenti 0.4.1).** Dock'tan açılan editör kabuğun PATH'ini görmediği için `flowloop` (ve `node`) bulunamıyor, `flowloop.command`'a yol yazmak gerekiyordu. Eklenti artık flowloop'u kurulum kaydından (`~/.flowloop/install.json`) bulup doğrudan node ile başlatıyor; node kayıtta yoksa PATH'te, nvm/fnm/asdf'te (en yeni 20+) ve Homebrew'da aranır. Olmazsa kabuk `~/.zshrc`'yi de okuyarak denenir. `flowloop.command` artık isteğe bağlı (varsayılanı boş). Kurulum kaydına node ve giriş dosyasının yolu yazılır (`flowloop update` ile yenilenir).

## 1.21.0 — 2026-12-29

### Yeni
- **Döngünün sonunda dil bazlı review.** Reviewer PASS verdikten sonra, senin onayından önce ayrı bir rol (`review`) farkı dil kurallarıyla inceler: C#/.NET, SQL, TypeScript/JavaScript ve genel. Bulgular inceleme maddesi olarak gelir; "bu işte düzelt" dediklerin developer'a gider. Varsayılan model `claude-opus-5-6`, seviye `medium`; diğer rollerin modeli değişmez. Kapatmak için `review: { auto: false }`. Çalıştırma başına ek maliyet getirir (sınır: `review.budget`, varsayılan 2 dolar).
- **PR review.** `flowloop review <PR bağlantısı>` ya da arayüzde **Review** modu açık bir PR'ı inceler; seçtiğin bulguları PR'a satır yorumu olarak yazar. Bitbucket Cloud ve GitHub desteklenir. Erişim: `flowloop setup bitbucket` ya da `flowloop setup github`.
- Proje kendi inceleme kurallarını `.flowloop/review/<dil>.md` ile yazabilir.
- **Arayüz İngilizce de olabilir.** Sohbet arayüzü ve VS Code / Cursor eklentisi Türkçe ve İngilizce. Dil kendiliğinden seçilir: eklentide VS Code / Cursor'un dili, tarayıcıda tarayıcının dili; Türkçe dışındaki her dil İngilizce açılır. Sol üstteki **EN / TR** düğmesiyle elle değiştirilir ve bu tarayıcıda (ya da eklenti panelinde) hatırlanır. Şimdilik sadece arayüzün kendi metinleri: ajanların ilerleme mesajları, kontrol satırları, plan ve Jira yorumu Türkçe kalır.
- Eklenti 0.4.0: komut adları, durum çubuğu ve bildirimler VS Code / Cursor'un dilinde.

- **Developer'ın düzeltemeyeceği hatada tur harcanmaz.** Bir kontrol iki turda birebir aynı çıktıyla başarısız olursa ve çıktı bu işte değişen dosyaları anmıyorsa flowloop üçüncü turu beklemeden durur; hangi kontrol, çalıştırılan komut ve çıktının sonu yazılır. Değişen dosyayı anan hatalarda (kod hatası) developer tur hakkını kullanmaya devam eder.
- **Daha çok ortam hatası tanınır.** Docker'a ek olarak: özel paket deposuna erişilemiyor (NuGet `NU1301`/`401`, npm `E401`/`E403`) ve komut bulunamadı / aracın sürümünde yok (`command not found`, `Unrecognized command or argument`). Bunlar developer'a gönderilmez, ilk seferde durulur ve ne yapılacağı yazılır. Formatter hataları da artık bu kontrolden geçer.

- **.NET'te sadece etkilenen projeler derlenir.** Tip kontrolünde `{{project:App.sln}}` yer tutucusu: değişen dosyaların projeleri ve onlara referans veren projeler bulunur, sadece bunların kökleri derlenir (base'de de aynıları). Geniş etkili bir dosya (solution, `Directory.*.props`, `global.json`, `nuget.config`) değiştiyse ya da kapsam hesaplanamazsa eskisi gibi solution derlenir. `flowloop init` yeni projelerde bunu yazar; mevcut `flowloop.yaml`'da `typecheck: "dotnet build {{project:App.sln}} --no-restore -nologo -clp:NoSummary"` olarak değiştirebilirsin.
- **Mutasyon testlerine üst sınır.** `mutation.maxRuns` (varsayılan 8, reviewer turları dahil çalıştırma başına). Sınır dolunca test çalışmaz; reviewer kalan kriterler için mutasyon yapmaz, FAIL vermez ve bunu raporuna yazar. `0` = sınırsız.

- **Java ve Angular tanınır.** Java (Maven / Gradle, Kotlin dahil): teknoloji özeti (Java sürümü, Spring Boot, JUnit, Mockito…), sadece değişen test sınıflarını koşturan komutlar (Maven `-Dtest`, Gradle'da modül başına `--tests`), `test-compile` / `testClasses` ile tip kontrolü, Maven ve Kotlin derleme hatalarının base ile karşılaştırılması, `application-*.yml` okuma yasağı, paket deposu ve `JAVA_HOME` ortam hataları. Angular: Karma ile sadece değişen spec'ler (Jest/Vitest varsa onlar), `tsconfig.app.json` / `tsconfig.spec.json` ile tip kontrolü. Review'a Java/Kotlin ve Angular kuralları eklendi. Yeni yer tutucular: `{{testClasses}}`, `{{gradleTests}}`, `{{testFiles:--bayrak}}`.

### Değişti
- Arayüzde, belgelerde ve testlerde örnekler genelleştirildi (ör. `PROJ-123`, `~/projeler`); bir test bunu korur.

## 1.20.0 — 2026-12-24

### Yeni
- **Modeller tek yerden seçilir.** Genel ve rol başına model bütün projelerde geçerlidir: arayüzde **Modeller** düğmesi, terminalde `flowloop models genel=claude-fable-5-2 developer=claude-sonnet-5-6`. Kayıt `~/.flowloop/config.json`. Projenin `flowloop.yaml`'ında model varsa o önceliklidir. Çalıştırma başında hangi rolün hangi modelle çalıştığı yazılır. Cursor ile çalışırken kullanılmaz (`cursor.model`).

## 1.19.0 — 2026-12-23

### Yeni
- **Devir paketi.** İş durursa ya da bittiğinde elle yapılacak adım kaldıysa her şey tek klasöre çıkarılır: `<proje>/.flowloop/teslim/<çalıştırma>/`. İçinde `DEVIR.md` (neden durdu, elle yapılacaklar, uygulama komutları, kontrollerin durumu), çalıştırılacak script'ler, değişen dosyaların son hâli, patch ve plan var. flowloop olmadan da devam edilebilir. Yolu hata mesajında, bitiş ekranında ve sohbette yazar; `flowloop clean` silmez.
- **Kod gerektirmeyen işin script'i repoya girer.** Analist elle çalıştırılacak SQL ya da kabuk script'ini plana tam olarak yazar; flowloop onu `scriptDir` klasörüne (varsayılan `db/scripts/`) koyar, sana gösterir ve onaylarsan branch'e commit'leyip push'lar. Görevdeki script'ten farklıysa uyarır. Onaylamazsan ya da onaylayacak kimse yoksa repo değişmez, script devir paketinde kalır. Kapatmak için `scriptDir: false`. flowloop script'i hiçbir durumda çalıştırmaz.

### Düzeltme
- **Derlemenin ürettiği dosyalar commit'i durduruyordu.** Repoda izlenen ve build'in yeniden yazdığı dosyalar (ör. XML dokümantasyonu) base kopyada da birebir aynı değiştiyse geri alınır. Bu yüzden yarıda kalmış çalıştırmalar da sürdürülebilir.
- **Committer iptal edince sürdürmek aynı yerde takılıyordu.** Artık onay ekranı committer'ın gerekçesiyle yeniden gelir: düzelttirebilir, değişiklik isteyebilir ya da onaylayabilirsin.

## 1.18.1 — 2026-12-23

### Düzeltme
- **Eski testler bu işi bloklamaz (.NET, kalan iki durum).** Yeni bir test sınıfının adı eski bir sınıfın adında geçiyorsa (`OrderTests` / `LegacyOrderTests`) eski kırık test yeni sayılıyordu; artık base'de de aynı filtre koşar. Test projesi bu işten önce de derlenmiyorsa iş durmaz, testler "doğrulanmadı" olarak raporlanır; bu işle gelen derleme hatası yine bloklar.

### Dokümantasyon
- README ve KULLANIM ilk kez kullanacak biri için yeniden düzenlendi: baştan sona ilk görev, Jira'sız kullanım, GitHub/GitLab push erişimi, tanınmayan teknolojiler, verinin nereye gittiği, kaldırma ve sık sorulanlar.

## 1.18.0 — 2026-12-23

### Yeni
- **Workspace: proje seçmeden görev.** Projelerin durduğu üst klasör workspace olur; görev ona verilir. Analist workspace'teki bütün repoları sadece okuyarak plan yazar ve "Repo kapsamı"nda hangi repoların değişeceğini seçer. Plan onaylanınca kapsamın ilk reposu ana repo olur, diğer yazılabilir repolar ilgili repo olarak eklenir; geliştirme, kontroller, inceleme ve commit her reponun kendi `flowloop.yaml`'ıyla yürür. Salt okunur repolarda branch açılmaz.
  - Terminal: workspace klasöründe `flowloop run PROJ-123`. Arayüz: üst klasör eklenince workspace olarak da eklenir ("Birlikte" seçimi gerekmez). Eklenti (0.2.0): açık klasör workspace ise onu seçer.
  - Workspace kaydı `<workspace>/.flowloop/` altında (görevler, planlar, kapsam); isteğe bağlı `workspace.yaml` (analiz bütçesi, sorular, Jira, model). Repoların gizli dosya kuralları workspace analizinde de geçerli.
  - Plan onaylanınca değişecek repolar meşgul sayılır; sohbet ve "Kaldığı yerden devam et" ana repodaki çalıştırmayı kullanır; Soru modu bütün repoları okur.
  - Eklenti 0.3.0: soldaki etkinlik çubuğunda **flowloop** ikonu; tıklayınca panel açılır, yan görünümde süren ve cevabını bekleyen işler.
  - VS Code panelinde proje listesi tek satıra iner: seçili workspace ve repoları (bir işte değiştirilen repo vurgulu); **Değiştir** ile liste açılır. Tarayıcıda liste olduğu gibi.
  - İş kırılımında dosya yolları repo adıyla yazılabilir (`backend/src/a.ts`); ilgili repoların yolları da doğrulanır.

- **Kod değişikliği gerektirmeyen işler.** Analist işin hiçbir dosya değişikliği istemediğini görürse (ör. elle çalıştırılacak SQL) plana "## Kod değişikliği / Gerekmiyor" ve elle yapılacak adımları yazar. Developer çalışmaz; iş başarılı biter, branch kalmaz, adımlar ekranda ve Jira yorumunda kontrol listesi olarak yer alır. `--approve-plan` varsa onaydan önce ayrıca belirtilir. Tek görev, toplu çalışma ve workspace'te aynı. Önceden developer "Hiçbir dosya değişmedi" diye üç tur reddedilip çalıştırma başarısız oluyordu.

### Değişiklik
- **Kırmızı testler işi durdurmaz.** Tip, lint ve format temizken sadece testler kırmızıysa developer bir kez düzeltmeyi dener; hâlâ kırmızıysa (ya da son turdaysa) iş reviewer'a ve senin onayına uyarıyla gelir. Kırmızı testler onay ekranında ve Jira yorumunda açıkça yazılır. Commit onayını verecek kimse yoksa (`--skip-review`, etkileşimsiz çalıştırma) önceki gibi durur.
- **Jira yorumları:** görev dosyasına en yeni 20 yorum alınır (önceden 5), flowloop'un yazdıkları dahil. Daha eskisi varsa görev dosyasında ve ekranda belirtilir; Jira kaydı yorumların hepsini vermezse en yeniler ayrıca çekilir.
- **Analist yorumları açıkça değerlendirir:** çelişkide en yeni yorum geçerlidir; plandaki "Dikkate alınan yorumlar" bölümü her yorumun plana etkisini yazar.

### Düzeltme
- **Önceden kırık .NET testleri "bu işle geldi" sayılıyordu.** `dotnet test` çıktısındaki `[7 ms]` süreleri, xUnit zaman damgaları ve toplam satırı her koşuda değiştiği için base ile karşılaştırma hiç tutmuyordu.
- **Test projesinin `.csproj`'u değişince bütün testler koşuyordu.** Filtre `.csproj` adından da üretiliyordu; artık değişen test kaynak dosyalarından üretilir.

## 1.17.0 — 2026-11-19

### Yeni
- **Aşama başarısı ve rework.** Her çalıştırmanın sonunda analiz, test (otomatik kontroller), geliştirme (reviewer) ve senin onayın için ilk seferde geçti mi ve kaç rework çıktı yazılır (terminal ve sohbet arayüzü; Jira'ya gitmez). Kayıtta `quality` alanı olarak durur.
  - `flowloop stats`: aşama başına ilk seferde başarı oranı, çalıştırma başına ortalama rework ve en çok rework çıkaran aşama; kontrol turu geçme oranı, test kırmızıları, "hiç test koşmadı" sayısı. Eski kayıtlar mevcut alanlardan hesaplanır.
  - İş kırılımında görev başına kontrol ve reviewer rework'ü ile analistin **dosya tahmini isabeti** (görevin değiştirdiği dosyaların plandaki listeye uyma oranı); puan tablosunda puan başına rework.
- **VS Code / Cursor eklentisi** (`vscode/`). Sohbet arayüzü editörün yanında bir panelde; arka planda aynı `flowloop ui` sunucusu (çalışmıyorsa eklenti başlatır). Açık çalışma alanı proje olarak eklenir; sohbetteki dosya adlarına tıklayınca dosya editörde o satırda açılır (süren işte çalışma kopyasından); panel VS Code temasını kullanır; durum çubuğunda süren iş ve adımı, cevabın beklendiğinde bildirim. `.vsix` olarak kurulur.
  - Sunucu: `?embed=vscode` ile açılan sayfa sadece VS Code panelinde çerçevelenebilir; durum çubuğu için hafif `/api/status` ucu.

### Düzeltme
- **VS Code panelinde kopyala/yapıştır çalışmıyordu.** VS Code `Cmd+C`, `Cmd+V`, `Cmd+X` ve `Cmd+A`'yı panelin dış çerçevesine uyguluyordu; flowloop sayfası iç çerçevede olduğu için hiçbiri çalışmıyordu (cevaptaki "Kopyala" düğmesi de). Artık hem tuşlar hem de VS Code'un menüden çalıştırdığı kopyala/kes/yapıştır komutları sayfaya iletiliyor (macOS'ta VS Code bu kısayolları menüsünde yakalıyor); pano VS Code'un panosu üzerinden geçiyor, aynı yapıştırma iki kez uygulanmıyor. Pano işlemleri "flowloop: Kaydı göster"e yazılır. Eklenti 0.1.2.
- **VS Code panelinde geçmiş çalıştırma silinmiyordu, proje kayıttan çıkarılamıyordu.** Onay için tarayıcının `confirm()` penceresi kullanılıyordu; VS Code panelleri açılır pencereye izin vermediği için hiç sormadan "hayır" dönüyordu. Artık onay sayfanın içinde soruluyor (Enter onaylar, Esc vazgeçer).
- Arayüzde **Sohbetler** ve **Geçmiş çalıştırmalar** en çok 200px yükseklikte; fazlası kendi içinde kayar.
- **Görev başlatınca panel bekliyormuş gibi görünüyordu.** Ajanlar çalışmadan önceki hazırlıkta (Jira'dan çekme, git fetch, bağımlılık kurulumu) artık dönen bir gösterge ve canlı süre görünür; sohbet sunucuyu beklemeden hemen açılır, düğme "Başlatılıyor…" olur.
- **Bütçe dolunca "ek bütçe" sorulmadan duruyordu** (`Reached maximum budget`). Claude SDK'nın yeni sürümü bütçe dolunca sonuç yerine hata döndürüyor; flowloop bunu artık bütçe dolması olarak tanıyor, ek bütçe soruyor ve ajan aynı oturumdan devam ediyor.
- **Plan yorumunda ya da açık sorulardan sonra analist birkaç sentlik bütçeyle başlıyordu.** Analistin bütçesi aynı işteki bütün analist çağrılarınca paylaşılıyordu; ilk plan çoğunu harcayınca sonraki çağrı yarıda kalıyordu. Artık her analist çağrısı en az bütçenin yarısını alır (toplam bütçe yine sınırdır).

### Değişiklik
- **Varsayılan bütçeler arttı:** analist $1 → $2, geliştirme $4 → $6, commit $0.5 → $1, toplam $6 → $15. Sadece `budgets` yazmayan projelerde ve yeni `flowloop init`'te geçerli; `flowloop.yaml`'ında `budgets` satırı olan projeler kendi değerini kullanır.

## 1.16.0 — 2026-11-17

### Yeni
- **İş kırılımı ve puan.** Analist işi planda küçük görevlere böler (`## İş kırılımı` tablosu: AK, dosyalar, bağımlılık) ve her görevi 1-2-3-5-8 ölçeğinde puanlar. Kırılım plan onayıyla birlikte onaylanır; kurallara uymazsa analist düzeltir.
  - Görevler bağımlılık sırasıyla geliştirilir; **her görev kendi kontrol ve reviewer kapısından** geçer, kırmızı olan developer'a döner. Geliştirme bütçesi puana göre ölçeklenir.
  - **Her görev ayrı commit:** sadece o görevin dosyaları, görevin onaylandığı andaki içerikle; mesaj görevden (`Görev: T1/3 · Puan: 2`, AK'ler, Jira anahtarı). Onayda istenen değişiklikler ayrı commit olur. flowloop her commit'i görevin onaylanan hâliyle karşılaştırır.
  - Küçük işte (tek görev ya da toplam ≤ 3 puan) kırılım kullanılmaz. Yarım kalan iş onaylanan görevleri tekrar çalıştırmadan kalan görevden sürer.
  - Jira yorumunda kırılım tablosu; `flowloop stats`'ta puan başına tur, maliyet ve süre.
- Jira yorumlarında markdown tablolar Jira tablosu olarak görünür.

### Düzeltme
- **Branch ve PR bağlantıları `ssh.bitbucket.org`'a gidiyordu.** Global git ayarında SSH'ı 443 portundan geçiren bir `url.<x>.insteadOf` yönlendirmesi varsa, Jira yorumundaki ve terminaldeki bağlantılar SSH ana makinesini gösteriyordu. Artık remote'un ham adresi okunuyor; SSH için kullanılan adresler (`ssh.bitbucket.org`, `ssh.github.com`) ve portlar web adresine çevriliyor.

## 1.15.0 — 2026-10-17

### Yeni
- **Arayüzde sohbet geçmişi kalıcı; tıklayıp kaldığın yerden devam.** Sohbetler `~/.flowloop/ui/chats/` altında saklanır, arayüz yeniden başlayınca bütün mesajlarıyla geri gelir. Yarım kalan bir işin sohbetinde **Kaldığı yerden devam et** çıkar; kendiliğinden başlamaz, bastığında aynı sohbette sürer (yeni sohbet açılmaz). Geçmiş çalıştırmalar listesinden tıklamak da sohbeti açar; terminalde başlatılanlar için kaydından özet gösterilir. Soru sohbetleri yeniden başlatmadan sonra da aynı bağlamla sürer.
- **"Birlikte" seçimi sadeleşti:** en fazla 4 proje görünür, seçtiklerin hep görünür; diğerleri **+ N daha** listesinden (aramalı) seçilir.

### Düzeltme
- **Developer hiçbir şey yazamadan durduysa (ör. Claude oturumu düştü) sürdürme "değişiklik yok" diye kalıyordu.** Artık developer'ın turundan başlıyor.

## 1.14.1 — 2026-10-16

### Düzeltme
- **Arayüz, tarayıcı kapanınca durabiliyordu.** Kapanan sekmenin kopan canlı akış bağlantısına yazmak sunucuyu düşürebiliyordu. Artık kopan bağlantılar sessizce bırakılıyor; beklenmedik bir hata `~/.flowloop/ui.log`'a yazılıp arayüz çalışmaya devam ediyor; terminal kapanınca gelen SIGHUP yok sayılıyor.
- **Commit hook'u worktree'de düşüyordu (`.husky/_/husky.sh: No such file or directory`).** husky ve Husky.Net'in yardımcı dosyaları git'te izlenmez, sadece asıl repo klasöründe kurulur; worktree'de olmadıkları için hiç commit atılamıyordu. flowloop artık commit'ten önce bunları asıl repodan kopyalıyor (yoksa boş bir yardımcı yazıyor); hook'un kendi komutları yine çalışır. Ana repo ve ilgili repolar için geçerli; yarım kalan çalıştırma `flowloop resume` ile tamamlanır.
- **Lint (ve tip kontrolü, format) kapatılabilir:** `commands.lint: false`. Boş bırakmak `flowloop init --force` ile yeniden algılanıp açılıyordu.
- **Arayüz arka planda, sen durdurana kadar:** `flowloop ui --background` (terminal kapansa da çalışır), `flowloop ui status | open | stop`. Anahtar saklanır, adres yeniden başlatmada değişmez (`--new-token` ile yenilenir). Zaten çalışıyorsa ikincisi açılmaz. macOS'ta `--awake` ile bilgisayar uykuya geçmez.
- **Arayüz sohbet gibi: İş ve Soru.**
  - **İş:** Jira anahtarı şart değil; ne yapılacağını kendi cümlelerinle yazarsın, görev dosyası (`.flowloop/tasks/istek-…md`) oluşur ve tam akış çalışır.
  - **Soru:** sadece okuyan bir ajan seçili projelerin kodunu inceleyip cevaplar (dosya:satır); hiçbir şey değiştiremez. Takip soruları aynı bağlamda sürer; cevap tek tıkla işe çevrilir (cevap göreve not olur). Cevaplarda gizli bilgiler maskelenir.
  - Kutu çok satırlı; Enter gönderir, Shift+Enter yeni satır.
- **Arayüzde seçimler sayfa yenilenince korunur:** seçili proje, açık sohbet, "Birlikte" seçimleri ve seçenek kutuları bu tarayıcıda saklanır.
- **Arayüzde çalıştırma silme.** Geçmiş çalıştırmalarda **Sil**: çalışma kopyaları ve kayıt gider, commit'li branch'ler korunur, boş branch silinir; ölçüm geçmişi kalır.
- **Lint varsayılan olarak kapalı.** `flowloop init` artık `lint: false` yazıyor; algılanan lint komutu yanındaki yorumda, açmak için onu yazmak yeterli. Mevcut projelerde `flowloop init --force` senin ayarını korur: lint açık olan projede kapatmak için `lint: false` yaz.

## 1.14.0 — 2026-10-16

### Yeni
- **Sohbet arayüzü: `flowloop ui`.** Tarayıcıda açılan küçük, yerel bir arayüz: birden fazla proje, görev başlatma, canlı ilerleme ve terminaldeki bütün soruların (plan onayı, açık sorular, karar gerekli, inceleme maddeleri, değişiklik onayı ve fark, kapsam talebi, ek bütçe) kart olarak sunulması. Geçmiş çalıştırmalar listelenir, yarım kalanlar oradan sürdürülür. Sadece `127.0.0.1`'de dinler; her istek oturum anahtarı ister. Bağımlılık eklenmedi (Node'un http sunucusu, tek dosyalık sayfa).
  - **Birden fazla repoyu kapsayan iş:** görev başlatırken diğer kayıtlı projeler "okur" ya da "değiştirir" seçilir; seçilenler o çalıştırmanın ilgili reposu olur (yaml gerekmez). Yetki sınırı her projenin kendi `flowloop.yaml`'ıdır; plan kapsamı daraltabilir. Değişiklikler, kontroller, commit ve PR'lar sohbette repo repo görünür. Değiştirilen proje çalıştırma süresince meşgul sayılır; seçim hatırlanır.
  - Projelerin olduğu üst klasör verilince altındaki flowloop kurulu repoların hepsi eklenir.
  - Aşama göstergesi, süre ve maliyet; rol rozetli ajan mesajları; ✓/✗ kontrol satırları; son görevlerden hızlı başlatma; Ctrl/⌘+Enter; "Cevabın bekleniyor" düğmesi.

## 1.13.0 — 2026-10-16

### Yeni
- **Kontrol araçları: `run_tests`, `typecheck`, `lint`.** Developer ve reviewer testleri, tip kontrolünü ve lint'i flowloop'un tur sonundaki kontrolüyle AYNI komutla çalıştırır; komutu flowloop kurar (platform, .NET Framework için MSBuild + vstest, yer tutucular). `typecheck` sadece bu işle gelen yeni hataları döner. Önceden ajan sadece `testRelated` önekini Bash'te çalıştırabiliyordu ve bazı projelerde flowloop'un gördüğünden farklı sonuç alıyordu. Cursor'da araçlar yok; eski davranış sürer.
- **Gizli bilgi maskelemesi.** Ajana dönen kontrol, araç ve mutasyon çıktılarında ve Jira'ya yazılan her yorumda parola, token, anahtar, connection string ve özel anahtar blokları `[gizli]` olarak maskelenir. E-posta ve cep telefonu maskelemesi isteğe bağlı: `redact.personal: true` (varsayılan kapalı; geliştirme işlerinde bunlar çoğunlukla test verisidir).
- **Ajana sınırları söylenir.** Her rolün prompt'unda kalan bütçe ve tur yazar (son turda uyarı). Ajan keşfini buna göre ayarlar.
- Reddedilen kabuk komutunda ajana ne yapması gerektiği de söylenir (kontroller için araçları kullan, aynı komutu başka biçimde deneme).

## 1.10.0 — 2026-10-15

### Yeni
- **Windows desteği.** flowloop Windows 10/11'de doğrudan (WSL'siz) çalışır.
  - Kurulum: `install.ps1` (PowerShell). Git ve Node.js yoksa `winget` ile kurar. `flowloop update` Windows'ta bu betiği kullanır.
  - `flowloop.yaml`'daki komutlar Windows'ta Git Bash ile çalışır (Claude Code da onu kullanır); ayar dosyası her sistemde aynıdır. Yeri farklıysa: `FLOWLOOP_BASH`.
  - Gizli bilgiler Windows'ta DPAPI ile şifreli dosyada saklanır.
  - `linkDirs` Windows'ta junction ile bağlanır (yönetici izni gerekmez).
  - Ajanların Git Bash biçimindeki yolları (`/c/Users/...`) yetki kontrolünde doğru tanınır.
  - Tarayıcı açma ve panoya kopyalama (`flowloop setup`) Windows komutlarıyla yapılır.
  - Windows'ta çalışma klasörü adı kısa tutulur (`proj-1234-20261015-104427`, başlık özeti yok): .NET restore/derleme 260 karakterlik yol sınırına takılmasın.
  - PowerShell'de betik çalıştırma kapalıysa (`running scripts is disabled`) kurulum npm'in `flowloop.ps1` kısayolunu kaldırır; `flowloop` komutu `.cmd` kısayoluyla çalışır.
- **Süre ölçümü.** Her adımın süresi (ajanlar, kontroller, mutasyon testleri, hazırlık, teslim, senin cevabın) `run.json`'a ve geçmişe yazılır; çalıştırma sonunda özet ve en uzun adımlar gösterilir. `flowloop stats` süre dağılımını ve ortalamada en uzun adımları gösterir.
- **İnceleme maddeleri: sadece karar gerektirenler sorulur.** `[elle]`, `[ayrı iş]`, `[bilgi]` ve önceden var olan sorunlar sorulmadan önerilen yere yazılır ve liste olarak gösterilir (`h` ile hepsi tek tek sorulur). Her soruda seçeneklerin ne yaptığı yazıyor; `?` tuşların açıklamasını gösterir.
- **Windows: .NET Framework testleri koşuyor.** `{{testProject}}` eski biçim projeler için MSBuild + `vstest.console.exe` komutuna dönüşür (araçlar vswhere ile bulunur; `FLOWLOOP_MSBUILD`, `FLOWLOOP_VSTEST`). packages.config restore'u için projeyi içeren solution'ın klasörü `SolutionDir` olarak verilir (mutasyon kopyasında o kopyanın yolu).

### Düzeltme
- **Hiç test koşmayan test adımı geçmiş sayılıyordu.** `dotnet test` eski biçim projelerde ya da filtre hiçbir sınıfla eşleşmediğinde 0 test koşup başarılı dönüyordu. Artık bu durum "hiç test koşmadı" diye kırmızı raporlanır.
- Kurulum ya da komut başarısız olunca son 12 satır gösteriliyordu; yüzlerce uyarı basan araçlarda (dotnet restore) asıl hata görünmüyordu. Artık önce hata satırları, sonra son satırlar gösteriliyor; uyarılar sayıyla özetleniyor.
- `npm run build` Windows'ta `chmod` yüzünden başarısız oluyordu; kurulum bu yüzden yarıda kalıyordu.
- Windows'ta git şablonları CRLF satır sonuyla çıkarınca rol dosyaları okunamıyordu (`'---' ile başlayan frontmatter bekleniyor`). flowloop artık bütün metin dosyalarını (şablon, plan, görev, ayar) ve ajan çıktılarını satır sonundan bağımsız okuyor; repoya `.gitattributes` eklendi.

## 1.9.1 — 2026-10-15

### Düzeltme
- **İnceleme maddelerinin etiketleri okunmuyordu.** Reviewer etiketi kod biçiminde (`` `[elle]` ``) ya da kalın yazınca etiket tanınmıyordu. Bu yüzden bütün maddeler "elle" önerisiyle soruluyordu: `[düzelt]` maddesi kayboluyor, `[bilgi]` maddeleri de soruluyordu.
- **CSharpier hook'un dokunmadığı dosyaları da biçimlendiriyordu.** Format adımı artık sadece commit hook'unun (Husky.Net `task-runner.json`) CSharpier'a verdiği uzantıları biçimlendiriyor. Önceden eski biçim `.csproj` dosyaları baştan biçimlendirilip farkı şişiriyordu. Mevcut projelerde `commands.format` elle güncellenmeli.
- **Committer onaylanan işi iptal ediyordu.** Committer kullanıcının onayladığı içeriği biçim ya da kapsam tercihi yüzünden iptal ediyordu. Artık sadece açıkça commit'lenmemesi gereken dosyalarda (gizli bilgi, derleme çıktısı, debug dosyası) iptal ediyor; diğer notlarını özete yazıyor.

## 1.9.0 — 2026-10-14

### Yeni
- **İnceleme maddeleri commit'ten önce birlikte gözden geçiriliyor.** Reviewer "İncelenmesi önerilenler"deki her maddeyi etiketliyor: `[düzelt]`, `[elle]`, `[ayrı iş]`, `[bilgi]`. Commit onayından önce flowloop maddeleri tek tek soruyor: bu işte düzelt / elle yapacağım / ayrı iş / geç (Enter = reviewer'ın önerisi, `t` = kalanlara önerileni uygula).
  - "Düzelt" seçtiklerin notunla birlikte developer'a gidiyor; kontroller ve reviewer tekrar çalışıyor.
  - "Elle" seçtiklerin Jira yorumuna "Elle yapılacaklar" kontrol listesi olarak giriyor.
  - "Ayrı iş" seçtiklerin "Önerilen ayrı işler" başlığına gidiyor.
  - Bir kez bakılan madde tekrar sorulmuyor. Reviewer'ın ve developer'ın aynı konudaki maddeleri tek madde olarak gösteriliyor.
- Görevin bir kabul kriteriyle uyuşmayan durumlar inceleme listesine değil "Karar gerekli"ye yazılıyor.

### Düzeltme
- **Kullanım limiti dolunca hata yığını basılıyordu.** Claude'un oturum ya da kullanım limiti dolarsa flowloop artık şunları söylüyor: iş kaybolmadı, limit sıfırlanınca `flowloop resume <id>` ile devam edilir, beklemeden devam etmek için `--agent cursor` kullanılabilir.

## 1.8.0 — 2026-10-13

### Yeni
- **Karar gerekli:** reviewer görev metni, plan, kullanıcının cevapları ve referanslar (ör. başka bir branch) arasında çelişki bulursa taraf seçmiyor, developer'a da seçtirmiyor. `## Karar gerekli` bölümü yazıyor; flowloop durup sana soruyor. Kararın developer'a bağlayıcı talimat olarak gidiyor ve görev metnine "Kullanıcı kararları" olarak ekleniyor, böylece sonraki turlarda yeniden açılmıyor. Etkileşimsiz çalıştırmada flowloop duruyor; `flowloop resume` önce kararı soruyor.
- **`resume`'da değişiklik isteği:** onay ekranında **[y] Değişiklik iste** artık sürdürmede de var. İsteğin developer'a gidiyor; kontroller ve reviewer (isteğin karşılandığını da kontrol ederek) tekrar çalışıyor.

### Değişen
- **Reviewer hedefi her turda değiştirmiyor.** Her inceleme turunda reviewer'a önceki raporu veriliyor. Önceki turda onayladığı ve bu turdaki değişikliğin etkilemediği maddeleri yeniden açmıyor; yeni FAIL nedeni sadece bu turdaki değişiklikten gelebiliyor (güvenlik açığı ya da veri kaybı gibi engelleyici sorunlar hariç).
- **Onaydan sonra değişen içerik sadece farkıyla inceleniyor.** Örneğin commit hook'u biçimlendirdiğinde `resume`, reviewer'a önceki onay raporunu ve sadece farkı veriyor. Fark yalnızca biçimse reviewer tekrar inceleme ve mutasyon yapmıyor.
- **Mutasyon kapsamı daraldı.** Mutasyon sadece davranış mantığı olan AK'lere uygulanıyor. Silme, ayar, yeniden adlandırma ve kod temizliği derleme ve arama ile doğrulanıyor. Bir şeyin yokluğunu test eden testler (reflection ile "sınıf yok", ayar dosyasında "anahtar yok") artık planlanmıyor, yazılmıyor ve reviewer tarafından istenmiyor.

## 1.7.1 — 2026-10-13

### Düzeltme
- **Commit hook'u biçimlendirince iş kayboluyordu.** Commit hook'u (ör. Husky.Net ile CSharpier) dosyaları yeniden biçimlendirince commit "onaylananla AYNI DEĞİL" hatasıyla duruyordu ve `resume` de devam edemiyordu. Artık:
  - hata mesajı farklı dosyaları ve çözümü gösteriyor;
  - `resume` güncel içeriği kontrollerden ve reviewer'dan yeniden geçirip onayı tekrar soruyor.
- **.NET'te CSharpier algılanıyor.** `dotnet-tools.json` ya da Husky.Net görevlerinde CSharpier varsa:
  - format adımı hook ile aynı formatter'ı kullanıyor: `dotnet csharpier format`;
  - lint sadece stil kurallarına bakıyor: `dotnet format style`.
- **Kopyalarda git hook'u kurulmuyor.** Kontrol ve kurulum komutları `HUSKY=0` ile çalışıyor. Önceden mutasyon kopyası git reposu olmadığı için `dotnet husky install` derlemeyi kırıyordu.

### Yeni
- **Uzantıya göre dosya listesi:** `{{files:cs,csproj}}` yer tutucusu sadece bu uzantılardaki değişen dosyaları verir. Eşleşen dosya yoksa format adımı atlanır.

## 1.7.0 — 2026-10-13

### Yeni
- **`resume` reviewer FAIL'inden sonra developer'la devam ediyor.** Önceden reviewer reddedince sürdürme duruyordu ve görevi baştan çalıştırmak (analizi tekrar ödemek) gerekiyordu. Artık son reviewer geri bildirimi developer'a gidiyor; kontroller ve reviewer tur sınırı içinde yeniden çalışıyor. Geri bildirim `run.json`'da (`lastReviewFeedback`) saklanıyor.
- **Dosya silme:** developer bir dosyayı silmek için içeriğini tamamen boşaltıyor. Base'de dolu olup 0 bayt kalan izlenen dosyaları flowloop siliyor. Önceden silinmesi gereken dosyalar boş olarak kalıyordu.

### Düzeltme
- **Mutasyon kopyası derlenmiyordu.** Bağımlılık klasörü bağlanamayan projelerde (ör. .NET) kopyada kurulum komutu bir kez çalışıyor. Sonraki sıfırlamalarda sadece kaynak dosyalar yenileniyor; kurulum çıktıları (`obj/`) korunuyor.
- **Ajanlar farklı araç sürümü görüyordu.** Ajanların Bash aracı artık flowloop'un kontrolleriyle aynı PATH'i (giriş kabuğu) kullanıyor. Önceden ajan .NET 8'i, kontroller .NET 10'u bulabiliyordu.
- **Claude Code'un uzun araç çıktıları okunamıyordu.** Claude Code bu çıktıları `~/.claude/projects/<çalışma kopyası>/<oturum>/tool-results/` altına yazıp ajana oradan okutuyor. Bu klasörü okumak gereksiz yere reddediliyordu; artık sadece o çalışma kopyasının oturumları için izin veriliyor.
- **.NET format adımı fazla geniş.** Varsayılan `dotnet format whitespace` oldu; stil düzeltmeleri (ör. file-scoped namespace) dosyanın tamamını değiştirip PR'ı şişiriyordu. Mevcut projelerde `commands.format` elle güncellenmeli.
- **Gizli dosyalar (readDeny):** analist bu dosyaları developer'ın işine koymuyor, developer denemiyor, reviewer bunlar için FAIL vermiyor. Gereken değişiklik "elle yapılmalı" notuyla "İncelenmesi önerilenler"e yazılıyor.

## 1.6.2 — 2026-10-13

### Düzeltme
- **Tip kontrolü uyarıları hata sayıyordu.** Artık sadece hata satırları sayılıyor (`error CS0103:`, `error TS2322:` gibi). NuGet güvenlik uyarıları ve ağa göre değişen `NU1900` uyarısı gibi uyarılar bloklamıyor.
- **Base kopya kurulmuyordu.** `linkDirs` boşken (ör. .NET) kurulum komutu sadece çalışma kopyasında çalışıyordu. Base kopya derlenemediği için oradaki her uyarı ve test hatası "yeni" görünüyordu; artık base kopyada da kurulum yapılıyor.
- **Ortam hatası developer'a gidiyordu.** Testler ortam yüzünden çalışmazsa (ör. Docker kapalı, Testcontainers) bu artık developer'a gönderilip tur harcanmıyor. Çalıştırma nedenini söyleyerek duruyor; ortam düzeltilince `flowloop resume <id>` ile kaldığı yerden devam ediliyor.

## 1.6.1 — 2026-10-13

### Düzeltme
- **.NET: birden fazla solution.** Kökte birden fazla `.sln` varsa `dotnet restore` hangisini kullanacağını bilemeyip hata veriyordu. `flowloop init` artık solution'ı kendisi seçiyor: .NET Framework projesi içermeyen, CI dosyalarında adı geçen ve en çok projeli olanı. Seçilen solution komutlara yazılıyor.
- **Kurulum hatası mesajı boştu.** dotnet ve npm gibi araçlar hatayı stdout'a yazdığı için mesaj boş çıkıyordu; artık çıktının sonu ve çıkış kodu gösteriliyor.

### Yeni
- **.NET testleri:** `{{testProject}}` ve `{{testFilter}}` yer tutucuları eklendi. Komut, değişen her test dosyasının projesinde ayrı çalışıyor ve sadece o test sınıflarını çalıştırıyor. Yeni .NET projelerinde varsayılan komut: `dotnet test {{testProject}} --no-restore --filter "{{testFilter}}"`. `{{testProjects}}` bütün test projelerini tek seferde verir.
- **.NET Framework projeleri** (eski biçim, `TargetFrameworkVersion`) algılanıyor. Bunlar Windows dışında derlenemediği için testleri "çalıştırılamadı (CI'da doğrulanmalı)" olarak atlanıyor ve bu durum reviewer'a bildiriliyor.

## 1.6.0 — 2026-10-09

### Yeni
- **Açık sorular:** analist belirsizlikleri "Varsayım" (koddan ya da makul biçimde çözülebilen) ve "Açık soru" (ürün kararı gerektiren) olarak ayırır. Planda `## Açık sorular` varsa flowloop geliştirmeye geçmeden durur: cevapla (analist planı günceller, cevaplar developer ve reviewer'a da gider), varsayılanlarla devam et, soruları Jira'ya yorum olarak yaz ve dur ya da durdur. Etkileşimsiz çalıştırmalar için `questions: ask | jira | assume` ayarı ve `--questions` bayrağı. Sorular ve cevaplar `run.json` ve `run/answers.md`'de; `flowloop stats` da gösterir.
- **Birbirine bağlı görevler (toplu çalışma):** `flowloop run PROJ-1 PROJ-2 …` ya da `flowloop run --epic PROJ-100`. Analist önce bütün görevleri birlikte okuyup toplu plan yazar: sıra, bağımlılıklar, görev notları, ortak riskler ve bütün açık sorular tek listede (sorular bir kez sorulur; Jira'ya yazılırsa her soru kendi kaydına gider). Sonra görevler planlanan sırayla, aynı branch'te yürütülür: her görev öncekinin commit'lerinin üzerinden başlar, toplu planı, cevapları ve tamamlanan görevlerin özetlerini görür; her birinin kendi commit'leri ve Jira yorumu olur, tek PR açılır. Bir görev durursa aynı komut toplu planı tekrarlamadan ve tamamlananları atlayarak devam eder; yarım denemenin commit'leri `flowloop-arsiv/...` branch'ine alınır. Seçenekler: `--branch`, `--approve-each-plan`, `--restart`. Epic'in alt işleri Jira'daki sırasıyla, bitmemişler alınır.
- **İncelenmesi önerilenler:** reviewer PASS verse bile insanın bakması gereken noktaları ayrı bir bölüme yazar. Bunlar, developer'ın Handoff'undaki riskler ve doğrulayamadıkları, plandaki varsayımlar ve projede önceden var olan sorunlarla birlikte commit onay ekranında, bitiş özetinde ve Jira yorumunda listelenir.

### Değişen
- Görev metni değiştiyse (ör. Jira'dan `--refresh` ile cevaplarla yeniden çekildi) önceki çalıştırmanın planı devralınmaz; analiz baştan yapılır.
- Bilinmeyen bir komut satırı seçeneği artık hata yığını yerine kısa bir mesajla bildirilir.
- `flowloop init` şablonuna `questions: ask` satırı eklendi; mevcut projelerde ayar yoksa varsayılan `ask` kullanılır (değişiklik gerekmez).

## 1.5.0 — 2026-10-08

### Yeni
- **Rol kural setleri:** rolün kalıcı kuralları system prompt'a (Agent SDK: `claude_code` preset + `append`), görev (Jira anahtarı + metin) kullanıcı mesajına gider. Developer için Ponytail'den (MIT, v5.1.0) uyarlanan kural seti eklendi: en küçük tam değişiklik, kapsam ve kırılma kontrolü, sabit biçimli `## Handoff` son mesajı. Projeye özel kurallar `.flowloop/rulesets/<rol>.md` ile verilir. Lisans: `THIRD_PARTY_NOTICES.md`.

### Düzeltme
- İlgili repolarda (ve ana repoda) aynı saniyede, aynı boyutta değişen bir dosya (ör. `10` → `20`) bazen değişmemiş sayılıyordu; bu yüzden commit "onaylananla AYNI DEĞİL" hatasıyla duruyordu. Geçici index kopyası artık git'in zaman bilgisini koruyor.

## 1.4.0 — 2026-10-07

### Yeni
- **Görev başına repo kapsamı:** `related[].edit` artık bir tavan. Analist planına `## Repo kapsamı` bölümü yazar ve bu görev için hangi ilgili repoların yazılabilir olacağını seçer; kapsam plan onayında ayrıca gösterilir. Plan tavanı sadece daraltabilir; listede olmayan repo salt okunur kalır. Kayıtlı kapsam `resume`'da da korunur.
- **Kapsam talebi:** developer kapsam dışı bir değişiklik gerektiğinde workaround yazmak yerine `run/scope-request.md` yazar; döngü durur ve kullanıcı karar verir: tavan içinde genişlet, genişletmeden devam et ya da durdur. Etkileşimsiz çalıştırmada durur. Talepler ve kararlar `run/scope-requests.md` ve `run.json`'da saklanır.
- **Repolar arası sözleşme:** birden fazla repo değiştiğinde analist sözleşme değişikliğini ve sırasını (önce sağlayan, sonra tüketen) planlar; reviewer iki tarafın uyumunu kontrol eder.
- **`flowloop stats`:** çalıştırmaların ölçüm özeti (başarı, ilk incelemede PASS, reviewer ve kontrol hata oranları, tur, insan müdahalesi, kapsam talepleri, reddedilen işlemler, başarısızlık nedenleri, maliyet, süre). `--since 30d`, `--json`.
- **Kalıcı geçmiş:** her çalıştırma bitince özeti `.flowloop/history.jsonl`'a eklenir (git'te yerel olarak yok sayılır, `flowloop clean` silmez). Çalıştırma özetine başlangıç ve bitiş zamanı eklendi.

### Değişen
- **Planda kapsam bölümü yoksa ilgili repolar salt okunur.** Önceden `edit` verilen ilgili repolar her görevde yazılabilirdi; artık yazma için planın `## Repo kapsamı` bölümünde o reponun "yazılabilir" olarak seçilmesi gerekir. Bölümsüz planlarda (ör. önceki bir çalıştırmadan devralınan plan) uyarı verilir; gerekirse plan onayında yorumla güncellenir ya da geliştirme sırasında kapsam talebiyle genişletilir.

## 1.3.0 — 2026-10-07

### Değişen
- **Bütçe dolunca durmak yerine sorulur:** bir rolün bütçesi dolarsa ("reached maximum budget") etkileşimli terminalde ek bütçe istenir; onaylanırsa ajan aynı oturumdan, kaldığı yerden devam eder (maliyet çift sayılmaz). Onaylanmazsa hangi ayarın artırılacağı yazılır.

## 1.2.0 — 2026-10-06

### Yeni
- **Birbirine bağımlı projeler (`related`):** bir görevde birden fazla repo. Her ilgili repo için temiz çalışma kopyası; ajanlar hepsini okuyabilir, `edit` verilen yollarda değişiklik yapılabilir. Kontroller her repoda o reponun komutlarıyla çalışır; onayda bütün farklar birlikte görünür; değişen her repo ayrı branch, commit, push ve PR ile teslim edilir; Jira yorumunda hepsi listelenir. Yetkiler Claude'da da Cursor'da da aynı kurallarla zorlanır. Git reposu olmayan ortak klasörler de sadece okunur olarak eklenebilir.

### Değişen
- `paths.edit` varsayılanı artık `**` (bütün repo). Gizli dosyalara (`readDeny`), `.git`'e, `.flowloop`'a ve bağlanan klasörlere (`node_modules`) yine yazılamaz. İstenirse `src/**` gibi daraltılabilir.

### Düzeltme
- `src` klasörü olmayan projelerde (ör. .NET) `flowloop init` düzenlenebilir yolları boş bırakıyordu.

## 1.1.2 — 2026-10-05

### Düzeltme
- `src` klasörü olmayan projelerde (ör. proje adlı klasörleri olan .NET çözümleri) `flowloop init` düzenlenebilir yolları boş bırakıyordu ve `flowloop check` "paths.edit: expected array, received null" hatası veriyordu. Artık .csproj klasörleri ya da repodaki üst klasörler önerilir; boş bırakılırsa ne yazılacağı söylenir.
- Bilgisayarda nvm kuruluysa kurulum betiği "✓ git" satırından sonra sessizce duruyordu (nvm betiği `set -u` ile uyumsuz). nvm artık sadece Node bulunamazsa ve güvenli şekilde yükleniyor.
- Kurulum beklenmedik bir yerde durursa hangi satırda durduğu yazılıyor.

### Değişen
- Komut bayrakları İngilizce: `--plan-onayi` → `--approve-plan`, `--onaysiz` → `--skip-review`. Eski bayraklar bir süre daha uyarıyla çalışır.
- Kodda, testlerde ve dokümanlarda şirkete özel ad ve adres geçmez; örnekler genel (`sirket.atlassian.net`, `PROJ-1234`).
- `flowloop setup`'ta Jira adresi zorunlu: hazır bir adres önerilmez, adres girilmeden sonraki adıma geçilmez. Örnek olarak `https://sirket.atlassian.net` gösterilir.

## 1.1.1 — 2026-10-05

### Düzeltme
- Klasörü taşınmış eski `kgflow` kurulumu `flowloop` komutunun kurulmasını engelliyordu (`flowloop: command not found`). Kurulum betiği artık kırık eski bağlantıları kendisi kaldırıyor.
- Kurulum hatası artık gizlenmiyor: sebep (yetki / çakışan dosya) ve çözüm gösteriliyor; komut PATH'te değilse `~/.zshrc`'ye eklenecek satır yazılıyor.

## 1.1.0 — 2026-10-05

### Değişen
- **Projenin adı flowloop oldu** (repo adıyla aynı): komut `flowloop`, proje ayarı `.flowloop/flowloop.yaml`, kullanıcı klasörü `~/.flowloop`, ortam değişkenleri `FLOWLOOP_*`, branch öneki `flowloop/`.

### Uyumluluk
- `kgflow` komutu bir süre daha çalışır (uyarı verir).
- Projedeki `.kgflow/` (ve daha eski `.ekip/`) klasörü ilk komutta `.flowloop/`'a taşınır.
- Anahtar Zinciri'ndeki "kgflow" kayıtları, `~/.kgflow/config.json`, kurulum kaydı ve eski çalıştırmalar okunmaya devam eder; gizliler ilk kullanımda yeni yere taşınır.

## 1.0.0 — 2026-10-05

İlk sürüm.

### Akış
- Rol bazlı AI geliştirme ekibi: **analist → developer ⇄ reviewer → committer**. Rol yetkileri kodla zorlanır (dosya okuma/yazma, kabuk komutları, git); ihlal anında durdurulur.
- `kgflow run PROJ-1234`: görev doğrudan Jira'dan çekilir; temiz base branch'ten (`production → main → master`) ayrı bir worktree'de çalışılır.
- **Plan onayı:** onayla, yorum yazıp analiste güncellet (en fazla 5 tur) ya da iptal et. İptal edilen plan saklanır; görev yeniden çalışınca analiz tekrarlanmadan sunulur.
- **Commit'ten önce kullanıcı onayı:** değişen dosyalar ve tam fark gösterilir; onayla, değişiklik iste (developer uygular, reviewer isteği de denetler) ya da beklet (`kgflow resume`). `--onaysiz` ile atlanır.
- İş bitince branch push'lanır, PR bağlantısı verilir, Jira kaydına özet yorum düşer (Claude/Cursor, model ve başlatan bilgisiyle). Merge her zaman insandadır.
- `kgflow resume`: yarım kalan işi baştan başlatmadan sürdürür.

### Kalite kontrolleri
- Sadece bu işin testleri (`--findRelatedTests`), sadece bu işle gelen **yeni** tip ve lint hataları; lint uyarıları bloklamaz.
- Reviewer mutasyon testi yapar: kodu bir kopyada bozup testlerin yakaladığını doğrular.
- Projenin kuralları (`CLAUDE.md`, `.cursorrules`, `.cursor/rules`…), kişisel `~/.claude/CLAUDE.md` ve kod hafızası (MCP, salt okuma) bütün rollere verilir.
- Proje dersleri (`.kgflow/lessons.md`): reddedilen konular sonraki işlerde hatırlatılır.

### Ajanlar
- Claude Agent SDK; Claude erişimi yoksa Cursor CLI (`agent: auto | claude | cursor`, `--agent`). Cursor'da yetkiler hook'larla aynı politikadan zorlanır.

### Kurulum ve hesaplar
- Tek komutla kurulum (`git clone … ~/.kgflow/src && ~/.kgflow/src/install.sh`); Node yoksa kurulur.
- `kgflow setup`: git kimliği, Claude/Cursor, Jira adresi ve token'ı, Bitbucket SSH adım adım kurulur ve doğrulanır.
- `kgflow update`, günlük yeni sürüm uyarısı, `kgflow --version`.
- `kgflow init`: teknoloji tespiti (React Native/Expo, React, Next.js, Node, NestJS, .NET), `.kgflow/` klasörünü `.gitignore`'a ekler.

### Güvenlik
- Token'lar macOS Anahtar Zinciri'nde (Linux'ta sistem anahtarlığında) saklanır; hiçbir proje dosyasına yazılmaz.
- Ajanlar ve çalıştırdıkları testler gizli ortam değişkenlerini (`*_TOKEN`, `*_SECRET`, `JIRA_*`…) görmez.
- `.env` gibi dosyalar hiçbir rol tarafından okunamaz; force push, `--no-verify`, `--amend` engellidir.
