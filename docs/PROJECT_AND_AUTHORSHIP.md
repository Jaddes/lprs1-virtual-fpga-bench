# Poreklo projekta, razvoj i autorstvo

## Kako je nastala ideja

LPRS1 Virtual FPGA Bench je samoinicijativni projekat Borisa Lahosa.

Početna potreba bila je jednostavna. VHDL zadatak je lakše razvijati kada se odmah vidi kako bi se ponašao na ploči.

Fizička ploča nije uvek dostupna. Običan waveform takođe ne daje isti pregled prekidača, tastera, displeja i svetala.

Zato cilj nije bio samo da se nacrta ploča. Cilj je bio da se napravi alat koji stvarno izvršava korisnikov VHDL i povezuje izlaze sa elementima LPRS1 Shield ploče.

## Šta je trebalo da radi

Prva verzija zahteva svodila se na nekoliko praktičnih stvari:

1. otvoriti VHDL ili ceo Quartus projekat;
2. dobiti stvarnu GHDL grešku sa tačnom linijom;
3. menjati ulaze kao na fizičkoj ploči;
4. videti rezultate na virtuelnim LED diodama, matrici i displejima;
5. pratiti unutrašnje signale;
6. sačuvati VCD ili testbench za kasniju proveru.

Tokom razvoja pojavio se još jedan problem. Precizna GHDL simulacija nije dovoljno brza za delitelje koji broje milione taktova. Zbog toga je kasnije uveden brzi engine.

## Razvojne faze

Git istorija počinje uvozom postojećeg prototipa 7. decembra 2026. Rad pre tog commita nije sačuvan kao posebna Git istorija.

Posle uvoza, projekat je prošao kroz sledeće faze.

### Živa GHDL sesija

Početni pristup je zamenjen jednim GHDL procesom po browser sesiji. Testbench prima kratke komande i nastavlja tamo gde je stao.

To je uklonilo potrebu da se pri svakom kliku ponavlja cela istorija simulacije.

### Novi prikaz ploče i radnog prostora

Ploča je ponovo nacrtana prema fotografiji. Dodati su editor, konzola, pin mapa i logic analyzer.

Raspored je prilagođen radu na ekranima od 1280 × 720 naviše.

### Automatizovana provera

Dodati su testovi koji stvarno pokreću GHDL. Browser test upravlja aplikacijom kao korisnik, umesto da proverava samo izolovane komponente.

### Brzi engine

GHDL sinteza se koristi za pravljenje netliste. Backend tu netlistu prevodi u JavaScript model, a browser ga izvršava u Web Workeru.

Isti projekti zatim prolaze kroz GHDL i brzi model. Njihovi izlazni pinovi se porede.

### Optimizacija velikih dizajna

Lab 8 CPU je otkrio da računanje cele kombinacione logike u svakom taktu nije dovoljno brzo. Uvedena je događajna evaluacija koja ponovo računa samo delove čiji su se ulazi promenili.

### Dodatni rad na ploči

Na kraju su dodati fokus na pojedine delove, zoom ka pokazivaču i oznake FPGA pinova uz svaki element.

Commitovi i razlozi većih izmena navedeni su u `CHANGELOG.md`.

## Kako je korišćen AI

AI coding alati korišćeni su tokom razvoja. To nije skriven deo procesa.

Korišćeni su za:

- predloge implementacije;
- refaktorisanje postojećeg koda;
- traženje uzroka grešaka;
- pisanje delova testova;
- pripremu nacrta dokumentacije.

AI nije korišćen kao izvor za pinove ili pravila LPRS1 ploče. Ti podaci su proveravani prema dostupnim materijalima i stvarnom ponašanju test projekata.

## Doprinos autora

Boris Lahos je definisao problem i namenu projekta. On je izabrao šta alat treba da podrži, obezbedio materijale o ploči i odlučivao koje rešenje zadovoljava cilj.

Njegov doprinos obuhvata:

- početnu ideju i odluku da projekat bude namenjen LPRS1 ploči;
- izbor funkcija i prioriteta;
- istraživanje postojećih rešenja;
- usmeravanje razvoja i izbor prihvaćenih izmena;
- proveru rada na stvarnim projektima;
- dokumentovanje izvora i ograničenja;
- objavljivanje i održavanje repozitorijuma.

Kod je nastajao uz AI pomoć. Zbog toga ne bi bilo tačno napisati da je svaka linija ručno otkucana bez alata.

Sa druge strane, projekat nije preuzet kao gotov tuđi repozitorijum. Zahtevi, integracija, provera i konačne odluke pripadaju ovom projektu i njegovom autoru.

## Šta Git istorija može da pokaže

Git istorija pokazuje kada su funkcionalne celine uvedene, koje fajlove su menjale i pod kojim identitetom su objavljene.

Može da pokaže:

- razvoj od prototipa do sadašnje arhitekture;
- odvojene commitove za backend, frontend, testove i dokumentaciju;
- razloge većih optimizacija;
- identitet vlasnika repozitorijuma.

Ne može sama da pokaže ko je otkucao svaki karakter. Git commit takođe ne beleži automatski svaku AI sugestiju, IDE dopunu ili privremeni nacrt.

## Šta nije sačuvano

Repozitorijum nema potpun arhiv svih razgovora sa AI alatima. Nema ni pouzdanu oznaku porekla za svaku liniju koda.

Zbog toga dokumentacija ne pokušava da naknadno izmisli precizan procenat doprinosa. Umesto toga pokazuje kako sistem radi, koje odluke su donete i kako rezultat može da se proveri.

## Kako se projekat može proveriti

Najbolja provera nije pitanje ko je otkucao jednu liniju. Korisnije je proveriti da li autor razume sistem i može da ga menja.

Praktična provera može da izgleda ovako:

1. pokrenuti projekat i učitati VHDL primer;
2. objasniti put od Compile komande do stanja ploče;
3. otvoriti jedan test ekvivalencije;
4. namerno napraviti grešku i pronaći njen uzrok;
5. promeniti mali deo mapiranja ili simulacije;
6. objasniti poznato ograničenje i razlog zbog kog postoji.

Takav razgovor pokazuje stvarno razumevanje mnogo bolje od naknadnog porekla svake linije.

## Zašto je projekat objavljen

Projekat je prvo napravljen kao pomoć u sopstvenom radu. Kasnije je objavljen da bi mogao da koristi i drugim studentima.

To nije zvanični alat predmeta. Repozitorijum je nezavisan studentski projekat.

MIT licenca dozvoljava drugima da ga koriste, menjaju i dele uz zadržavanje licencnog obaveštenja.

## Predlog kratke prezentacije

Za osnovno predstavljanje dovoljno je petnaestak minuta.

1. Učitati primer ili Quartus projekat.
2. Pokazati GHDL kompajliranje i jednu grešku.
3. Promeniti prekidač ili taster.
4. Povezati promenu sa pin mapom, pločom i logic analyzerom.
5. Prebaciti se između brzog i GHDL engine-a.
6. Pokazati test koji poredi njihove izlaze.
7. Objasniti jedno ograničenje, na primer RGB mapiranje.

Za dublji razgovor mogu se otvoriti `server/session.py`, `server/fastsim.py`, `src/useSimulator.ts` ili `src/fast/engine.worker.ts`.
