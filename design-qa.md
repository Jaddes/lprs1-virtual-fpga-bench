# Vizuelna i funkcionalna provera

Ovaj dokument beleži kako je interfejs upoređen sa fizičkom pločom i kako je proveravan glavni tok rada u browseru.

## Referentni materijal

Vizuelni izvor je `docs/reference/lprs1-board-photo.jpg`. Fotografija pripada vlasniku repozitorijuma.

Pin profil je ručno upoređen sa zvaničnim dokumentom `LPRS1-FPGA_pins.pdf`.

Testirano okruženje koristi Vite, FastAPI, GHDL 6 i Microsoft Edge.

## Snimci ekrana

| Fajl | Šta prikazuje |
| --- | --- |
| `docs/screenshots/bench-1440x900.png` | Glavni radni prostor posle pokretanja simulacije |
| `docs/screenshots/bench-1280x720.png` | Minimalnu podržanu veličinu prikaza |
| `docs/screenshots/seg7-example-1440x900.png` | Primer multipleksa sedmosegmentnih displeja |
| `docs/screenshots/compile-error-1440x900.png` | GHDL grešku i označenu liniju u editoru |
| `docs/screenshots/legacy-implementation-1280x720.png` | Izgled prototipa pre vizuelne rekonstrukcije |

Snimci mogu ponovo da se naprave komandom:

```powershell
node tests/e2e.mjs --shots docs/screenshots
```

## Poređenje sa fizičkom pločom

Koordinate glavnih elemenata merene su na fotografiji. Vrednosti se nalaze na početku `src/board/Board.tsx`.

### PCB

Fizička ploča je horizontalna i ima odnos stranica približno 1,61 prema 1. Virtuelni PCB koristi dimenzije 728 × 453 jedinice, što zadržava isti odnos.

Prikaz uključuje zelenu solder-mask površinu, vodove, vias, montažne rupe i šraf. To su stilizovani detalji, ne fotografija.

### Sedmosegmentni displeji

Četiri displeja nalaze se iznad matrice, kao na fotografiji. Cifra 3 je levo, a cifra 0 desno, u skladu sa materijalom Lab 5.

### RGB matrica

Matrica je velika i prelazi levu i donju ivicu PCB-a. Virtuelni prikaz koristi difuzor i blago svetljenje, ali susedne tačke ostaju razdvojene.

### MAX1000 modul

Modul je gore desno. USB priključak je na desnoj ivici. Prikaz uključuje glavne čipove i red korisničkih LED dioda.

### Prekidači i tasteri

Osam prekidača nalazi se ispod modula. Redosled je SW7 sleva do SW0 zdesna.

Tasteri UP, LEFT, CENTER, RIGHT i DOWN čine krst. RESET je odvojen gore desno.

### Semafor i oznaka ploče

Crveno, žuto i zeleno svetlo postavljeni su vertikalno desno od matrice.

Natpis `LPRS1 MAX1000 Shield v1.0` nalazi se desno od tastera.

## Svesne razlike

Ploča je nacrtana kao SVG. Fotografija se ne koristi kao pozadina niti kao interaktivni sloj.

Sitne SMD komponente i oznake su pojednostavljene. Podrazumevani pogled ima blag nagib. Komande Pogled odozgo i Reset view vraćaju ravan prikaz.

Orijentacija RGB matrice i redosled boja nisu potvrđeni zvaničnom šemom. Pretpostavke su navedene u `SOURCES.md`.

## Raspored radnog prostora

Interfejs ima tri nivoa:

1. gornju traku sa projektom i kontrolama simulacije;
2. ploču i bočni panel sa editorom, konzolom, projektom i pin mapom;
3. logic analyzer preko cele širine.

Na 1280 × 720 browser test proverava da su svi prekidači, tasteri i glavne komande dostupni. Ne sme da postoji horizontalni skrol cele stranice.

Na 1440 × 900 ploča zauzima najveći deo gornjeg prostora. Editor i analizator zadržavaju čitljive redove.

Interfejs koristi IBM Plex Sans za kontrole i IBM Plex Mono za kod i signale. Funkcionalni tekst nije manji od 12 px, osim sitnih oznaka na samoj ploči.

## Šta E2E test proverava

`tests/e2e.mjs` upravlja pravim interfejsom u browseru. Test nije samo snimak komponenti.

### Kompajliranje i kontrole

- ugrađeni demo se kompajlira;
- promena prekidača menja odgovarajuće izlaze;
- držanje tastera pokreće očekivano ponašanje;
- Step, Run, Pause, Reset i Stop menjaju stanje i vreme kako je očekivano;
- prebacivanje između brzog i GHDL engine-a ponovo pokreće simulaciju.

### Ploča

- SW7 pali LED7 i crveno svetlo u demo projektu;
- `seg7_hex` prikazuje očekivane segmente za vrednost 0x2F;
- fokus uvećava izabrani deo bez gubitka interakcije;
- dvostruki klik menja zoom;
- uključivanje prikaza pinova pokazuje očekivane oznake uz elemente.

### Logic analyzer

- Fit i zoom menjaju vidljivi opseg;
- markeri A i B prikazuju vremensku razliku;
- FSM stanje semafora prikazuje se imenom;
- VCD i replay testbench mogu da se izvezu.

### Greške i stabilnost

- namerna VHDL greška prikazuje fajl, liniju i kolonu;
- klik na dijagnostiku otvara ispravnu liniju;
- ispravljen kod može ponovo da se kompajlira;
- glavni tok ne ostavlja greške ili upozorenja u browser konzoli;
- prikaz od 1280 × 720 nema preklapanje glavnih kontrola.

## Problemi pronađeni tokom razvoja

### Kratak klik se gubio

Promene ulaza mogle su da se spoje dok je prethodni zahtev bio u toku. Uveden je red snimaka ulaza. Svaka promena sada dobija najmanje jedan takt.

### Početno stanje je ignorisalo prekidače

Power-on reset posle kompajliranja ili Stop komande nije koristio trenutno stanje prekidača. Backend sada dobija ulaze prilikom pokretanja sesije.

### VCD je kasnio

Poslednja ivica takta ponekad nije bila upisana pre odgovora. Testbench sada isprazni GHDL bafer pre nego što backend pročita nove promene.

### Signal se pojavljivao dva puta

Logic analyzer je prikazivao testbench i DUT kopiju istog signala. Prikaz je ograničen na hijerarhiju korisničkog dizajna.

### Brzi engine je previše opterećivao React

Česta ažuriranja vremena izazivala su nepotrebno crtanje ploče. Brojač takta i vizuelno stanje su razdvojeni. Ploča se ponovo crta samo kada se promeni ono što korisnik vidi.

### Dekoder je obrađivao previše promena

Multipleks može da promeni izlaz milione puta u sekundi. Brzi dekoder sada sabira vreme po izlaznoj vrednosti i Reactu šalje samo rezultat za prikazni kadar.

### CPU iz Lab 8 bio je prespor

Veliki broj kombinacionih čvorova računao se u svakom taktu. Događajna evaluacija sada preskače grupe čiji se ulazi nisu promenili.

Detalji i merenja nalaze se u `CHANGELOG.md`.
