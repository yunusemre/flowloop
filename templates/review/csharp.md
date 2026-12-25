### C# / .NET
- `async`: `.Result`, `.Wait()`, `GetAwaiter().GetResult()` ile bloklama; `async void`; beklenmeyen (await edilmeyen) `Task`;
  alttaki çağrıya geçirilmeyen `CancellationToken`.
- Entity Framework: döngü içinde sorgu (N+1); sadece okunan sorguda gereksiz izleme; filtrenin `ToList()`'ten sonra
  bellekte yapılması; sınırsız sonuç; birlikte olması gereken yazmaların tek transaction'da olmaması.
- DI ömrü: singleton içine scoped servis (`DbContext` gibi) alınması; `DbContext`'in paralel kullanılması.
- `IDisposable`/`IAsyncDisposable` nesnenin bırakılmaması; istek başına `new HttpClient()`.
- `throw ex;` ile yığın izinin kaybı; her şeyi yakalayan ve devam eden `catch (Exception)`.
- Paylaşılan durumda kilitsiz erişim; `lock` içinde uzun iş; `Dictionary`'nin birden fazla thread'den yazılması.
- `First()`/`Single()`'ın boş sonuçta patlaması; `IEnumerable`'ın birden fazla kez çalıştırılması; `!` ile susturulan null uyarısı.
- Para için `double`/`float`; kültüre bağlı `Parse`/`ToString`/`ToUpper` (Türkçe `i/İ` sorunu dahil); `DateTime.Now` ile UTC'nin karışması.
- `FromSqlRaw`/`ExecuteSqlRaw`'a string birleştirme ile giren değer.
- Projenin hedef .NET sürümünde olmayan bir API ya da dil özelliği önerme; sürümü kurallar dosyasından kontrol et.
