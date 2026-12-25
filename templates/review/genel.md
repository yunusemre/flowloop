### Genel
- Dışarıdan gelen veri (istek, kuyruk mesajı, dosya) doğrulanmadan kullanılıyor mu; yetki kontrolü eksik mi?
- Hata yutuluyor mu, yanlış başarı dönülüyor mu? Yarıda kalan işlem tutarsız veri bırakır mı?
- Aynı istek ya da mesaj iki kez gelirse sonuç bozulur mu (idempotency)?
- API sözleşmesi, kuyruk mesajı ya da tablo şeması geriye uyumsuz değişti mi? Tüketenler güncellendi mi?
- Gizli bilgi koda ya da loga giriyor mu? Kişisel veri loglanıyor mu?
- Tarih/saat dilimi, para yuvarlama, boş liste, null ve sınır değerler doğru mu?
