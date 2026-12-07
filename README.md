# LPRS1 Virtual FPGA Bench

Lokalni emulator platforme **LPRS1 MAX1000 Shield v1.0**. Virtuelna ploča prati raspored fizičke ploče (`docs/reference/lprs1-board-photo.jpg`), a svako stanje LED dioda, RGB matrice, sedmosegmentnih displeja i semafora nastaje iz stvarnog VHDL izvršavanja kroz GHDL — frontend ne računa nijedan rezultat.

Projekat je objavljen pod [MIT licencom](LICENSE). Tehnički izvori, konceptualne reference i licence zavisnosti opisani su u dokumentu [Acknowledgements and sources](SOURCES.md).

![Radni prostor 1440×900](docs/screenshots/bench-1440x900.png)

## Mogućnosti

- **Ploča**: 8 prekidača, tasteri UP/LEFT/CENTER/RIGHT/DOWN + RESET, 8 LED na MAX1000 modulu, RGB 8×8 matrica, 4 sedmosegmentna displeja, semafor. Geometrija je izmerena sa fotografije; blagi 3D nagib, zoom (Ctrl + točkić), rotacija (Alt + prevlačenje) i **Reset view**. Opcioni prikaz pinova na ploči.
- **Simulacija**: GHDL 6 (VHDL-2008, `-fsynopsys -frelaxed`), jedan živ GHDL proces po sesiji. Run / Pause / Step (1 i 100 taktova) / Reset (taster 2 takta) / Stop (povratak na t = 0). Bez ograničenja dužine istorije.
- **Projekti**: otvaranje celog Quartus foldera ili pojedinačnih `.vhd/.vhdl/.qsf/.qpf/.sdc` fajlova; top-level iz QSF/QPF, period takta iz SDC-a. Mapiranje po fizičkim pinovima iz QSF-a, a bez QSF-a po imenima portova.
- **Greške kompajlera**: lista `fajl:linija:kolona` iz GHDL-a; klik otvara fajl i obeležava liniju u editoru.
- **Logic analyzer** (preko cele širine): zoom (Ctrl/⌘ + točkić, pinch, `+`/`-`), pan (prevlačenje, Shift + točkić, horizontalni swipe, strelice), **Fit** i **Reset zoom**, automatsko praćenje (Follow) koje se isključuje kad korisnik ode unazad, markeri A (klik) i B (Shift + klik) sa Δ u ns, tooltip vrednosti, podesiva širina kolone signala, filter, izbor vidljivih signala, pinovanje, drag-and-drop redosled, bus format hex/bin/unsigned/signed, **FSM stanja po imenu** (npr. `RED_YELLOW`). Izvoz: CSV (vidljivi signali u vidljivom opsegu), kompletan VCD i VHDL testbench koji ponavlja istoriju ulaza.
- **Radni prostor**: resizable paneli (miš ili strelice na razdelniku, dupli klik vraća podrazumevano), fokus modovi Balanced / Board / Waveform / Code, **Reset layout**; raspored, pogled na ploču i podešavanja analizatora čuvaju se u `localStorage`.

## Arhitektura

```text
React 19 + TypeScript (Vite)
  ├─ useSimulator  — WebSocket /ws, serijalizovani zahtevi, red ulaza (nijedan klik se ne gubi)
  ├─ Board (SVG)   — čisto prikazuje BoardState iz backenda
  └─ LogicAnalyzer — canvas renderer nad WaveStore (delta stream)
        │ WebSocket JSON
        ▼
FastAPI (server/main.py)
  └─ SimulationSession (server/session.py)
       ├─ vhdl.py       entiteti, portovi (i generički opsezi), FSM enum tipovi, GHDL dijagnostike
       ├─ board.py      LPRS1 pin profil, QSF parser, dekoder multipleksa
       ├─ testbench.py  interaktivni testbench (stdin) + replay testbench za izvoz
       ├─ vcd.py        inkrementalno čitanje VCD-a koji GHDL još piše
       └─ ghdl -r … lprs1_generated_tb --vcd=wave.vcd   (živ proces)
```

### Kako radi simulacija

1. `ghdl -i` + `ghdl -m <top>` nad originalnim fajlovima — dijagnostike pokazuju na prave linije.
2. Pravi se kopija za simulaciju: na kraj svake arhitekture dodaje se blok koji izlaže `'pos` signala enumeracionog tipa (GHDL VCD ne beleži enum tipove). Korisnikove linije se ne pomeraju; ako GHDL ne prihvati instrumentaciju, koristi se neizmenjen kod.
3. Generisani testbench čita komande `C <taktova> #<bitovi ulaza>` sa stdin-a, izvršava toliko perioda takta i ispisuje izlaze samo kad se promene (`O <takt> <bitovi>`), pa `D <takt>`. GHDL upisuje vremenski korak u VCD tek kad vreme krene dalje i bafer-uje fajl, pa pre `D` pomoćni celobrojni signal `lprs_vcd_flush` napravi 401 korak od 1 fs (~10 KB teksta) i time isprazni bafer — talasni oblici su uvek potpuni do poslednjeg takta. Tih 401 fs je oduzeto od poslednjeg poluperioda, pa je ukupno vreme tačno. (Širok vektor bi postigao isto, ali GHDL tada skenira hiljade bitova na svakom koraku i simulacija je ~13× sporija.)
4. Backend inkrementalno čita VCD i šalje frontendu samo nove promene.

Jedan Run korak izvršava 1–65 536 taktova (Project → Brzina). Promena prekidača/tastera izvršava tačno jedan takt sa novim ulazom; svaka promena tastera postaje bar jedan takt, pa ni najkraći klik ne nestaje.

### Dekodiranje displeja (LPRS1)

| Linije | Značenje |
|---|---|
| `o_mux_sel_color_or_7segm = "11"` | 7-segmentni displeji; `o_mux_row_or_digit[1:0]` bira cifru (0 = krajnje desna, kao u Lab 5) |
| `o_mux_sel_color_or_7segm = "00"/"01"/"10"` | kanal R / G / B matrice; `o_mux_row_or_digit[2:0]` bira red |
| `o_n_col_or_7segm[7:0]` | kolone 0–7, odnosno segmenti a, b, c, d, e, f, g, dp — aktivni na 0 |

Linije multipleksa koje dizajn ne vodi čitaju se kao `1` (pull-up): tada je aktivan displej 3, što je ponašanje opisano u Lab 5. Svaki red/kanal i svaka cifra pamte poslednju vrednost dok su bili izabrani; element svetli ako je osvežen u poslednjih 40 ms simuliranog vremena (prag treperenja oka). Boje matrice se sabiraju (R+G = žuta, G+B = cijan, sve = bela).

> **Napomena o RGB dokumentaciji:** zvanična dokumentacija koja jednoznačno određuje fizičku orijentaciju redova/kolona i mapiranje selektora na R/G/B kanale nije bila dostupna među dostavljenim i pregledanim materijalima. Trenutno tumačenje `red 0 = gore`, `kolona 0 = levo` i `00/01/10 = R/G/B` predstavlja dokumentovanu pretpostavku izvedenu iz naziva signala i dostupnih laboratorijskih materijala. Detalji i način kasnije korekcije opisani su u [`SOURCES.md`](SOURCES.md#napomena-o-rgb-matrici).

## LPRS1 pin profil

Provereno ručno prema `LPRS1-FPGA_pins.pdf`.

| Funkcija | FPGA pinovi |
|---|---|
| Takt / reset | H6 / F1 |
| Tasteri down, left, right, center, up | C1, D1, E3, C2, E1 |
| Prekidači 7…0 | K1, K2, N2, N3, M1, M2, L3, M3 |
| LED 7…0 | D8, C10, C9, B10, A10, A11, A9, A8 |
| MUX red/cifra 0…2 | J13, K11, K12 |
| Boja / 7-seg izbor 0…1 | J10, H10 |
| Kolone / segmenti a…dp (aktivni na 0) | H8, K10, H5, H4, J1, J2, L12, J12 |
| Semafor crvena, žuta, zelena | H13, E4, B1 |
| MAX1000 USER taster (aktivan na 0, iz QSF-a CPU vežbi) | E6 |

Ako VHDL koristi drugačija imena portova (`iCLK`, `oDIS`, `o7SEGM`…), dovoljan je QSF: emulator ih vezuje po pinovima. QSF sa pin dodelama je autoritativan — portovi bez dodele ostaju nepovezani kao na pravoj ploči.

## Preduslovi

- Python 3.11+
- Node.js 20+ i npm
- GHDL 6 (`ghdl` u `PATH`-u; na Windowsu se pronalazi i u WinGet folderu)
- Za e2e test: Microsoft Edge ili Chrome (koristi se `playwright-core`, bez preuzimanja browsera)

```powershell
winget install ghdl.ghdl.ucrt64.mcode
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
npm install
python dev.py
```

Linux/macOS: `python3 -m venv .venv && .venv/bin/python -m pip install -r requirements-dev.txt && npm install && python3 dev.py`.

Otvori `http://127.0.0.1:4173`. `dev.py` pokreće FastAPI na portu 8000 i Vite na 4173 (Vite prosleđuje `/api` i `/ws`).

## Upotreba

1. **Project → Otvori folder** (Quartus projekat) ili **Otvori fajlove**, ili izaberi primer. `db/`, `output_files/`, `simulation/` i sl. se preskaču.
2. Proveri top-level entitet i period takta (podrazumevano 83,333 ns = 12 MHz), pa **Compile** (`Ctrl+Enter` ili `F5`).
3. Menjaj prekidače (klik ili `0`–`7`), drži tastere mišem ili strelicama/`Enter` dok je ploča u fokusu (`R` = reset).
4. **Run/Pause** (`razmak`), **Step** (`.`), **100 taktova**, **Reset**, **Stop**.
5. U analizatoru klikni za marker A, Shift + klik za B; Ctrl + točkić za zoom.

Primeri su u `examples/`: `led_switches`, `counter`, `seg7_hex` (multipleks 4 cifre), `traffic_fsm` (Murov automat), plus ugrađeni `lprs1_demo`.

## Testovi

```powershell
npm run typecheck        # TypeScript
npm run build            # produkcijski build + Sites paket
npm run test:sites       # Sites worker (4 testa)
npm run test:smoke       # originalni smoke test backenda
npm run test:backend     # 17 testova backenda nad pravim GHDL-om
npm run test:e2e         # 14 provera u browseru; zahteva pokrenut `python dev.py`
```

`test:backend` pokriva: demo tok (prekidači, tasteri, reset, pin mapa), 300 000 taktova bez limita istorije, restart na t = 0, power-on sa trenutnim položajem prekidača, dekodiranje 7-seg cifara i RGB kanala, pull-up podrazumevani displej 3, dijagnostike sa fajlom/linijom/kolonom, više fajlova i lab-imena portova, generičke širine, QSF parser, FSM enum u talasnim oblicima, determinizam (izvezeni replay testbench daje iste izlaze) kompajliranje svih primera, potpun VCD posle jednog koraka i ceo WebSocket/HTTP protokol.

## Ograničenja

- Ovo je RTL simulator: nema kašnjenja stvarnog čipa, timing analize ni `.sof` bitstreama (za to služi Quartus).
- Intel/Altera primitive (`altera_mf`, PLL, IP jezgra) zahtevaju odgovarajuće GHDL biblioteke ili RTL zamenu.
- Simulirano vreme nije zidno vreme: 12 MHz se simulira tačno, ali brzina zavisi od broja promena signala. Izmereno na ovom računaru (GHDL 6 mcode, sa VCD-om): ~170 000 taktova/s kad izlazi miruju, ~29 000/s za 8-bitni brojač koji broji, ~16 000/s za demo koji menja sve izlaze svakog takta. Dizajni koji broje do 12 000 000 za 1 s rade, ali sporo; za simulaciju je praktično smanjiti modul brojača, kao što i lab vežbe preporučuju.
- Pri dugim simulacijama sa brzim signalima VCD raste (desetine bajtova po promeni). Frontend čuva poslednjih 400 000 promena po signalu; kompletan VCD ostaje na disku do zatvaranja sesije i može se preuzeti.
- Raspored kolona matrice (kolona 0 levo, red 0 gore) i redosled boja R/G/B za vrednosti 00/01/10 izvedeni su iz naziva signala i dostupnih laboratorijskih materijala; tražena zvanična dokumentacija za matricu nije bila dostupna. Videti [`SOURCES.md`](SOURCES.md#napomena-o-rgb-matrici).
- Portovi tipa `integer`, zapisa ili nizova vektora nisu vezani za ploču (vide se u analizatoru ako ih GHDL upiše u VCD).
- Fajlovi projekta se šalju backendu po relativnim putanjama; radni GHDL fajlovi se brišu po zatvaranju sesije.

## Licenca i izvori

- Kod i dokumentacija: [MIT License](LICENSE), © 2026 Boris Lahos.
- Zvanični LPRS1 izvori, napomena o nedostajućoj RGB dokumentaciji, konceptualne reference i korišćeni alati: [Acknowledgements and sources](SOURCES.md).
