### TypeScript / JavaScript
Sunucu (Node, NestJS, Express):
- Beklenmeyen promise; `forEach(async …)`; bağımsız işlerin gereksiz sırayla beklenmesi ya da sınırsız `Promise.all`.
- Express 4'te hatası `next`'e ulaşmayan async handler; yutulan hata.
- İstek gövdesinin tip dönüşümüyle (`as X`) doğrulanmadan kullanılması; çalışma zamanında geçersiz kalan tip varsayımı.
- Event loop'u bloklayan senkron iş; bırakılmayan bağlantı, zamanlayıcı ya da dinleyici.
- Para ve büyük kimliklerde `number` hassasiyeti; `0`, `""` ve `false`'u yok sayan `||` (yerine `??`).

React / React Native:
- `useEffect` temizliğinin eksikliği; eksik bağımlılıkla eskimiş değer; unmount sonrası güncelleme.
- Sıra değişebilen listede `key` olarak index; render sırasında yan etki; state'in yerinde değiştirilmesi.
- Uzun listede her render'da yeniden oluşan ağır hesap ya da öğe.

Angular:
- Bırakılmayan abonelik (`subscribe` var, `takeUntilDestroyed`/`async` pipe/`unsubscribe` yok); iç içe `subscribe` (yerine `switchMap` vb.).
- `OnPush` bileşende girdinin yerinde değiştirilmesi; şablonda her değişiklik denetiminde çalışan ağır metot çağrısı.
- `bypassSecurityTrust*` ya da `innerHTML` ile doğrulanmamış içerik; `*ngFor`/`@for`'da `trackBy`/`track` eksikliği uzun listede.
