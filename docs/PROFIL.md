# Profil och inställningar

Varje inloggad har en profil under **Mitt konto** (Golfshop och Admin) eller **Min profil** (Bollplockare):

- **Profilbild:** skalas ned i webbläsaren till 512×512 JPEG (det tar också bort bildens metadata, t.ex. var den togs) och sparas **krypterad** (`avatars/{userId}/…`, samma kryptering som dagsavslut). Visas i sidomenyn och kan användas i chatt och schema. Alla inloggade kan se kollegornas bilder via `/api/avatar/{userId}`; utloggade kan inte. Den gamla filen tas bort när bilden byts.
- **Kontaktuppgifter:** mobilnummer och anhörig vid olycka. Sparas på alla personens anställningar. Anhörig syns bara för Admin (personalsidan). Loggen anger vilka fält som ändrats, aldrig värdena.
- **Notiser i telefonen** (pushnotiser per enhet) och **byt lösenord**.
- Namn och inloggnings-e-post ändras bara av Admin, eftersom de styr inloggning och personalregister.
