### SQL
- `WHERE`'i eksik ya da fazla geniş `UPDATE`/`DELETE`; yeniden çalıştırılınca veriyi bozan script.
- `JOIN`'in satır çoğaltması; `NOT IN` ile `NULL`; `NULL` karşılaştırması; toplamda çift sayma.
- İndeks kullanımını bozan koşul: kolona fonksiyon uygulamak, tip dönüşümü, baştan `%` ile `LIKE`.
- Büyük tabloda uzun kilit: tek seferde toplu güncelleme, tabloyu yeniden yazan `ALTER`, çevrimdışı indeks oluşturma.
- Dolu tabloya varsayılansız `NOT NULL` kolon; kod yayınından önce silinen ya da adı değişen kolon.
- Birlikte olması gereken değişikliklerin transaction dışında kalması; hatada geri alınmaması.
- Dinamik SQL'e birleştirilen parametre.
- Hangi veritabanı olduğunu (SQL Server, PostgreSQL, MySQL…) projeden anla; başka veritabanının sözdizimini önerme.
  Şemada görmediğin tablo, kolon ya da indeks hakkında kesin konuşma.
