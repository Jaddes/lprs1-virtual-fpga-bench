# Design QA — LPRS1 Virtual FPGA Bench

- Vizuelni izvor: `docs/reference/lprs1-board-photo.jpg` (fotografija fizičke LPRS1 MAX1000 Shield v1.0 ploče)
- Pin izvor: `LPRS1-FPGA_pins.pdf` (zvanična tabela kursa), ručno upoređen sa `server/board.py`
- Implementacija: `http://127.0.0.1:4173/` (Vite + FastAPI + GHDL 6.0.0)
- Snimci (pravljeni automatski iz `tests/e2e.mjs --shots docs/screenshots`, Microsoft Edge):
  - `docs/screenshots/bench-1440x900.png` — demo posle Run/Pause, analyzer u Follow režimu
  - `docs/screenshots/bench-1280x720.png` — minimalna podržana veličina
  - `docs/screenshots/seg7-example-1440x900.png` — multipleks 4 cifre, prikaz 0x2F sa prekidača
  - `docs/screenshots/compile-error-1440x900.png` — GHDL greška, obeležena linija 50
  - `docs/screenshots/legacy-implementation-1280x720.png` — stanje pre reworka, za poređenje

## Poređenje sa fotografijom

Geometrija ploče je izmerena direktno na fotografiji (pikseli fotografije, ishodište pomereno na levu ivicu matrice) i prepisana u konstante na vrhu `src/board/Board.tsx`.

| Element | Fotografija | Implementacija | Rezultat |
|---|---|---|---|
| PCB | horizontalna zelena ploča, odnos ≈ 1,61 : 1 | 728 × 453 jedinica (1,61 : 1), solder-mask gradijent, bakarni vodovi, vias, dve montažne rupe sa šrafom | ✓ |
| 7-segmentni displeji | 4 u redu gore levo, iznad matrice, iznad njih dva 3,5 mm konektora koja prelaze gornju ivicu | isto; cifra 3 levo, cifra 0 desno (Lab 5) | ✓ |
| RGB 8×8 matrica | velika, levo, prelazi levu i donju ivicu PCB-a | 362 × 362, prepust levo i dole, difuzor + blagi bloom koji ne prekriva susedne tačke | ✓ |
| MAX1000 modul | horizontalan gore desno, USB na desnoj ivici, FPGA/flash/FTDI čipovi, red sitnih LED | isto; 8 korisničkih LED (o_led) su na modulu kao na pravoj ploči | ✓ |
| Prekidači | 8 kliznih ispod modula, SW7 levo … SW0 desno | isto, sa animiranim klizačem | ✓ |
| Tasteri | UP gore, LEFT/CENTER/RIGHT u redu, DOWN dole, RESET odvojeno gore desno | isto (koordinate centara sa fotografije) | ✓ |
| Semafor | vertikalno crvena–žuta–zelena desno od matrice, dole | isto | ✓ |
| Oznaka | „LPRS1 MAX1000 Shield v1.0“ desno od tastera | isto, belim silk-screenom | ✓ |

Svesne razlike: ploča nije fotografija (programski SVG, nema nečitljivog generisanog teksta), sitne SMD oznake su stilizovane, a podrazumevani pogled je blago nagnut (10°) — dugme „Pogled odozgo“ i **Reset view** vraćaju ravan prikaz.

## Radni prostor

- Tri nivoa: app bar (projekat, GHDL status, Compile, transport, brojači takta/vremena, fokus modovi), split ploča | Source/Console/Project/Pin Map, logic analyzer preko cele širine.
- 1280×720: e2e test proverava da su svih 8 prekidača, 6 tastera, Compile i Run unutar ekrana i da nema horizontalnog skrola. Labele fokus modova se na užim ekranima svode na ikone (sa `aria-label`).
- 1440×900: ploča zauzima ~60 % širine, editor i analyzer imaju čitljive redove (13 px mono, 30 px red signala).
- Tipografija: IBM Plex Sans 13–15 px za UI, IBM Plex Mono za kod, signale i tabularne brojače; nema funkcionalnog teksta ispod 12 px (osim silk-screen oznaka na samoj ploči, koje su deo prikaza ploče).
- Boje: grafitna neutralna površina, jedan mint/cyan akcenat za aktivno stanje i signale; crvena/žuta/zelena/RGB samo za hardverske izlaze i greške.

## Interakcija i runtime dokaz (`npm run test:e2e`, 14/14)

1. Demo se kompajlira kroz GHDL, simulacija kreće od takta 3 (power-on reset).
2. SW7 pali LED7 i crveno svetlo semafora; promena ulaza = tačno jedan takt.
3. Držanje UP broji (vidi se na LED).
4. Step = +1 takt, „100 taktova“ = +100.
5. Run napreduje, Pause zaustavlja (brojač se više ne menja).
6. Analyzer: Fit, zoom, marker A (klik), marker B (Shift + klik), Δ prikaz.
7. Reset taster briše brojač.
8. Stop vraća simulaciju na t = 0.
9. Waveform focus sakriva bočni panel; Reset layout ga vraća.
10. Primer `seg7_hex` prikazuje 0x2F: cifra 0 = F, cifra 1 = 2 (proveren tačan skup segmenata).
11. Namerna sintaksna greška → `seg7_hex.vhd:50:…` u konzoli, klik otvara fajl i obeležava liniju; ispravan kod se ponovo kompajlira.
12. FSM semafor: stanje se prikazuje imenom; SW0 drži automat u `HAZARD_*`, jedan klik na CENTER = jedan korak (`RED_YELLOW`).
13. 1280×720 bez preklapanja/skrola.
14. Konzola browsera bez grešaka i upozorenja tokom celog toka.

## Nalazi i ispravke tokom QA

- P1 (ispravljeno): kratak klik na taster se gubio jer su se ulazi spajali dok je zahtev bio u toku → uveden red ulaznih snimaka; svaka promena postaje bar jedan takt.
- P1 (ispravljeno): power-on reset posle Compile/Stop ignorisao je položaj prekidača → backend sada prima trenutne ulaze.
- P1 (ispravljeno): VCD je kasnio jedan vremenski korak i bafer → flush mehanizam pre svakog odgovora; test proverava poslednju ivicu takta.
- P2 (ispravljeno): signali su bili duplirani (testbench + DUT nivo) → analyzer prikazuje samo DUT hijerarhiju.
- P2 (ispravljeno): flush preko širokog vektora usporavao je GHDL ~13× → celobrojni signal u 401 koraku.
- P3 (otvoreno): Python čitanje VCD-a je najveći trošak kod dizajna koji menjaju mnogo signala svakog takta (~16 000 taktova/s za demo).

final result: passed
