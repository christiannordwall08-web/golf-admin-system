# Chatt

- **Grupper** (finns från start): *Alla* (all personal + Admin), *Golfshop*, *Bollplockare* (respektive grupp + Admin) och *Admin* (bara administratörer). Vem som ser vad styrs av sessionens inloggningstyp och arbetskategorier (`src/domain/chat.ts`).
- **Direktchattar** mellan två personer där minst en är administratör. Personal skriver inte privat med varandra i appen, och inte heller Admin kan läsa andras direktchattar.
- **Fästa meddelanden:** bara Admin. De visas överst i chatten (högst fem) och skickar en notis till alla som ser chatten.
- **Notiser:** direktmeddelanden och fästa meddelanden ger en notis (och push om det är påslaget). Vanliga gruppmeddelanden syns som olästa i chattlistan, utan notis.
- **Ta bort:** eget meddelande, eller vilket som helst för Admin (det loggas, utan text). Texten töms och raden står kvar som "borttaget".
- Chatten frågar var åttonde sekund (när fliken syns) ett litet svar, `/api/chat/poll`, om något nytt har hänt, och laddar om sidan bara då. Inga bilagor, inga externa tjänster, högst 2000 tecken.
