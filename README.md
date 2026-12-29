# flowloop

flowloop bir geliştirme görevini alır, beş rollü bir AI ekibine yaptırır ve sana incelenmeye hazır bir branch verir. Bilgisayarında çalışır; terminalden, tarayıcıdan ya da VS Code / Cursor içinden kullanılır.

```
Görev ─► ANALİST ─► plan ─► SENİN ONAYIN ─► DEVELOPER ─► otomatik kontroller ─► REVIEWER ─► REVIEW ─► SENİN ONAYIN ─► COMMITTER ─► branch + PR bağlantısı
                                                ▲                                   │
                                                └────────── eksik varsa geri ◄──────┘
```

- **Görev** bir Jira kaydı, bir metin dosyası ya da arayüze yazdığın bir cümle olabilir. Jira şart değil.
- **Sen iki yerde karar verirsin:** planı onaylarken ve kod commit'lenmeden önce. Arada belirsiz bir nokta çıkarsa flowloop sana sorar.
- **PR'ı sen açar, sen merge edersin.** flowloop hiçbir zaman merge ya da force push yapmaz.
- **Çalışma klasörüne dokunmaz.** İş, projenin ayrı bir kopyasında yapılır; o sırada sen kendi işine devam edebilirsin.

Bütün ayrıntılar: **[Kullanım kılavuzu (KULLANIM.md)](KULLANIM.md)** · Sürüm notları: [CHANGELOG.md](CHANGELOG.md)

## Sana uygun mu?

| | Durum |
|---|---|
| İşletim sistemi | macOS, Linux, Windows 10/11 |
| Hazır tanınan projeler | React Native/Expo, React, Next.js, Angular, Node, NestJS, .NET, Java (Maven/Gradle, Kotlin, Spring Boot) |
| Diğer diller (Python, Go…) | Çalışır, ama test komutunu bir kez [elle yazman](KULLANIM.md#tanınmayan-teknolojiler) gerekir |
| Yapay zekâ erişimi | **Zorunlu.** Claude aboneliği, Anthropic API anahtarı, Cursor aboneliği ya da Codex (ChatGPT hesabı / OpenAI API anahtarı). Roller farklı araçlarla da çalışabilir: ör. kodu Claude yazar, reviewer Codex olur |
| Jira | İsteğe bağlı. Sadece Jira Cloud (`*.atlassian.net`) desteklenir |
| Kod deposu | GitHub, GitLab ya da Bitbucket; push yetkin olmalı |
| Arayüz dili | Türkçe ve İngilizce (sohbet arayüzü ve eklenti; ajan mesajları şimdilik Türkçe) |

## Başlangıç

### 1. Kur

Gereken tek şey git. Node.js 20+ yoksa betik kurar.

**macOS / Linux**

```bash
git clone https://github.com/yunusemre/flowloop.git ~/.flowloop/src && ~/.flowloop/src/install.sh
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/yunusemre/flowloop.git "$HOME\.flowloop\src"; powershell -ExecutionPolicy Bypass -File "$HOME\.flowloop\src\install.ps1"
```

Bitince yeni bir terminal aç ve dene:

```bash
flowloop --version
```

`command not found` görürsen: [Sorun giderme](KULLANIM.md#13-sorun-giderme).

### 2. Hesaplarını bağla

Kurulumun sonunda `flowloop setup` kendiliğinden açılır ve dört şey sorar:

| Adım | Ne yapacaksın |
|---|---|
| Kimlik | Ad ve e-posta (git'te tanımlıysa sorulmaz) |
| AI erişimi | Claude aboneliği, API anahtarı ya da Cursor'dan birini seç |
| Jira | Adres, e-posta ve [API token](https://id.atlassian.com/manage-profile/security/api-tokens). **Jira kullanmıyorsan** adres sorulduğunda `Ctrl+C` ile çık; önceki adımlar kayıtlı kalır |
| Bitbucket | SSH erişimi denenir. **GitHub ya da GitLab kullanıyorsan** bu adım seni ilgilendirmez; [push erişimini kendin doğrula](KULLANIM.md#push-erişimi-github-gitlab-bitbucket) |

Durumu istediğin zaman gör: `flowloop setup --check`

### 3. Projene ekle

Her projede bir kez:

```bash
cd ~/projeler/my-app
flowloop init      # projeyi tanır, .flowloop/flowloop.yaml ayar dosyasını yazar
flowloop check     # ayarları, hesapları ve kullanılacak komutları gösterir
```

`flowloop check` çıktısında **testler** ve **base** satırlarına bak. Yanlışsa `.flowloop/flowloop.yaml` dosyasında düzelt.

### 4. İlk görevini ver

En kolayı tarayıcı arayüzü:

```bash
flowloop ui
```

Projeni seç, **İş** modunda ne istediğini yaz (ya da Jira anahtarını gir) ve gönder.

Terminalden, Jira ile:

```bash
flowloop run PROJ-1234 --approve-plan -v
```

Terminalden, Jira'sız: şablonu kopyala, doldur, **`Jira:` satırını sil** ve çalıştır.

```bash
cp .flowloop/tasks/_sablon.md .flowloop/tasks/durum-filtresi.md
flowloop run .flowloop/tasks/durum-filtresi.md --approve-plan -v
```

> İlk denemen için küçük ve sonucu net bir iş seç. Hiç ücret ödemeden ne olacağını görmek için `--dry-run` ekle.

### 5. Sorulara cevap ver, PR'ı aç

1. **Plan gelir.** Oku; onayla ya da yorum yazıp düzelttir.
2. **Kod yazılır, test edilir, incelenir.** Beklersin.
3. **Değişiklikler sana gösterilir.** Onaylarsan commit'lenir ve branch push'lanır.
4. **PR bağlantısı ekrana yazılır.** Bağlantıyı aç, PR'ı oluştur, normal incelemeni yap ve merge et.

Her adımda ekranda ne göreceğin: [Baştan sona ilk görev](KULLANIM.md#5-baştan-sona-ilk-görev).

## Model seçimi (isteğe bağlı)

Hiçbir şey seçmen gerekmez: seçmezsen bütün roller Claude Code'un varsayılan modeliyle çalışır. İstersen genel bir model, istersen her role ayrı model verirsin. Bir kez seçersin, bütün projelerde geçerli olur.

- **Arayüzden:** `flowloop ui` → sol üstte **Modeller** → listeden seç ya da model adını yaz → **Kaydet**.
- **Terminalden:** sadece değiştirmek istediklerini yaz:

```bash
flowloop models genel=claude-opus-5-6                # bütün roller
flowloop models developer=claude-sonnet-5-6          # sadece developer farklı olsun
flowloop models                                      # şu anki seçimi göster
flowloop models --reset                              # varsayılana dön
```

Nereden başlayacağını bilmiyorsan:

| Rol | Öneri | Neden |
|---|---|---|
| Analist | Güçlü model (Opus, Fable) | Plan yanlışsa sonraki adımlar da yanlış gider |
| Developer | Sonnet; zor projede Opus | Plan netse çoğu işe yeter |
| Reviewer | Güçlü ve developer'dan farklı | Aynı model kendi hatasını daha kolay kaçırabilir |
| Review | Opus 5.6, medium (varsayılan) | Son bakış; hata ve güvenlik sorunlarını arar |
| Committer | Haiku | Sadece commit mesajı ve özet yazar |

Hesabının eriştiği modelleri seç; güçlü modeller bütçeyi daha hızlı doldurabilir. Tek bir projeye özel model ve Cursor için: [Model seçimi](KULLANIM.md#model-seçimi).

## Bilmen gerekenler

- **Maliyet:** varsayılan üst sınır çalıştırma başına 15 dolardır (`budgets.total`). Sınır dolunca durup ek bütçe isteyip istemediğini sorar. Tutarlar tahmindir. Cursor maliyet bildirmez; orada süre sınırı vardır.
- **Kodun nereye gider:** ajanlar kodunu okur ve seçtiğin AI sağlayıcısına (Anthropic ya da Cursor) gönderir. flowloop kullanım verisi toplamaz. Şirket kodunda kullanmadan önce kurumunun kurallarına bak. [Ayrıntı](KULLANIM.md#14-güvenlik-ve-veri)
- **Onaysız çalışma:** `--skip-review` verirsen ya da flowloop'u etkileşimsiz (ör. CI'da) çalıştırırsan commit ve push **sana sorulmadan** yapılır.
- **Gizli dosyalar:** `.env` gibi dosyaları hiçbir rol okuyamaz.
- **Ayarlar kişiseldir:** `.flowloop/` git'e girmez; ekipte herkes projede kendi `flowloop init`'ini çalıştırır.

## Sık kullanılan komutlar

| Komut | Ne yapar |
|---|---|
| `flowloop ui` | Tarayıcıda sohbet arayüzünü açar (`--background`: arka planda) |
| `flowloop run <görev> --approve-plan -v` | Görevi çalıştırır; planı sana sorar, adımları canlı gösterir |
| `flowloop run PROJ-1 PROJ-2` | Birbirine bağlı görevleri sırayla, tek branch'te yapar |
| `flowloop run PROJ-1234 --refresh` | Jira kaydını (yeni yorumlarıyla) yeniden çeker |
| `flowloop review <PR bağlantısı>` | Açık bir PR'ı (Bitbucket Cloud, GitHub) inceler, seçtiğin bulguları yorum olarak yazar |
| `flowloop runs` | Çalıştırmaları ve kimliklerini listeler |
| `flowloop resume <id> -v` | Yarım kalan işi sürdürür |
| `flowloop setup` | Hesapları kurar ya da eksikleri tamamlar |
| `flowloop models` | Modelleri gösterir ya da değiştirir (isteğe bağlı) |
| `flowloop update` | flowloop'u günceller |
| `flowloop --help` | Bütün komutlar ve seçenekler |

VS Code / Cursor eklentisi: [kurulum](KULLANIM.md#vs-code--cursor-eklentisi).

## Roller

| Rol | Ne yapar | Ne yapamaz |
|---|---|---|
| Analist | Görevi ve kodu okur, kabul kriterli plan yazar | Kod değiştirmek, komut çalıştırmak |
| Developer | Planı uygular, bu işin testlerini yazar | Commit atmak, izinli yolların dışına yazmak |
| Reviewer | Kodu inceler, kopyada bilerek bozup testlerin yakaladığını dener, PASS/FAIL verir | Gerçek dosyayı değiştirmek, commit atmak |
| Review | Döngünün sonunda farkı dil kurallarıyla inceler, bulguları sana sunar | Kod değiştirmek, komut çalıştırmak, sormadan yorum yazmak |
| Committer | Onayladığın değişikliği commit'ler, özeti yazar | Kod değiştirmek, push yapmak |

Bu sınırlar ajana verilen bir ricadan ibaret değildir: her araç çağrısı kodla yazılmış bir yetki politikasından (`src/policy.ts`) geçer, izinsiz işlem engellenir ve raporda görünür.

## flowloop'u geliştirmek

```bash
git clone https://github.com/yunusemre/flowloop.git && cd flowloop && ./install.sh
npm test
```

Komut doğrudan bu klasörden çalışır; `npm run build` sonrası değişikliklerin geçerli olur.

**Sürüm çıkarmak:** `CHANGELOG.md`'ye yeni sürümü yaz ve commit'le, sonra:

```bash
npm run release -- minor     # testler + sürüm commit'i + vX.Y.Z etiketi (patch / minor / major)
git push --follow-tags
```

Etiket push'lamak GitHub'daki **Releases** sayfasını güncellemez. Orada görünmesi için [yeni release](https://github.com/yunusemre/flowloop/releases/new) aç, etiketi seç ve `CHANGELOG.md`'deki notu yapıştır. `flowloop update` Releases sayfasını değil, `main` branch'ini kullanır.

## Lisans notları

Developer rolünün kural seti Ponytail'den (MIT) uyarlanmıştır; ayrıntı: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
