# Dziennik 2027 — Instrukcja uruchomienia (5 minut)

## 1. Hosting statyczny (HTTPS wymagany dla iPhone'a i OneDrive)
Wrzuć rozpakowane pliki na darmowy hosting statyczny:
- **Cloudflare Pages** (najprościej: utwórz projekt -> *Direct Upload* -> przeciągnij folder -> dostaniesz adres `https://twoja-nazwa.pages.dev`), **lub**
- **GitHub Pages** (wrzuć pliki do prywatnego/publicznego repo -> Settings -> Pages).

Kod nie zawiera żadnych Twoich danych ani haseł.

## 2. Jednorazowa konfiguracja OneDrive (Azure Portal)
1. Wejdź na https://portal.azure.com -> **App registrations** -> **New registration**.
2. Nazwa: `Dziennik 2027`.
3. Supported account types: **Accounts in any organizational directory and personal Microsoft accounts** (lub samo *Personal Microsoft accounts only*).
4. Redirect URI: wybierz **Single-page application (SPA)** i wklej dokładny adres swojej strony (np. `https://twoja-nazwa.pages.dev/` oraz `https://twoja-nazwa.pages.dev/index.html`).
5. Po utworzeniu skopiuj **Application (client) ID**.
6. W zakładce **API permissions** -> Add a permission -> Microsoft Graph -> Delegated -> dodaj `Files.ReadWrite.AppFolder` oraz `User.Read`.

## 3. Połączenie w aplikacji
1. Otwórz swój adres w Safari na iPhonie -> kliknij ikonę **Udostępnij** -> **Dodaj do ekranu początkowego**.
2. Otwórz ikonę z ekranu głównego, ustaw swoje hasło szyfrowania (zapamięta się lokalnie).
3. Kliknij ⚙️ w prawym górnym rogu, wklej **Client ID** i kliknij **Połącz / Zaloguj**.

## Jak działają dane
- Wszystko zapisuje się natychmiast lokalnie w telefonie/komputerze (działa offline).
- Wpisy i zdjęcia (po kompresji) są szyfrowane **AES-GCM 256** w przeglądarce przed wysłaniem na OneDrive do izolowanego folderu `/Apps/Dziennik 2027`.
- W razie jednoczesnej edycji offline na dwóch urządzeniach notatki są automatycznie doklejane pod sobą (separator `---`), więc żaden tekst nie przepadnie.
