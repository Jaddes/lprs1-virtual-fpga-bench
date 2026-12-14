# LPRS1 Virtual FPGA Bench

Lokalni emulator platforme **LPRS1 MAX1000 Shield v1.0**.

Učitava VHDL ili ceo Quartus projekat i kompajlira ga pomoću GHDL-a. Rezultat se prikazuje na virtuelnoj ploči.

LED diode, RGB matrica, displeji i semafor dobijaju stanje iz simulacije. Frontend ih ne uključuje unapred.

![Radni prostor 1440 × 900](docs/screenshots/bench-1440x900.png)

## Šta projekat omogućava

### Rad sa VHDL projektom

Može da otvori pojedinačne `.vhd`, `.vhdl`, `.qsf`, `.qpf` i `.sdc` fajlove ili ceo Quartus folder.

Ako QSF sadrži pin dodele, one povezuju portove sa pločom. Bez QSF-a prepoznaju se uobičajena imena portova iz laboratorijskih zadataka.

GHDL greške se prikazuju kao `fajl:linija:kolona`. Klik na grešku otvara odgovarajuću liniju u editoru.

### Virtuelna LPRS1 ploča

Ploča sadrži:

- osam prekidača i smerne tastere;
- RESET i MAX1000 USER taster;
- osam LED dioda;
- RGB matricu 8 × 8;
- četiri sedmosegmentna displeja;
- crveno, žuto i zeleno svetlo semafora.

Geometrija je merena prema fotografiji fizičke ploče. Prikaz podržava uvećavanje, pomeranje i blagi nagib. Može da fokusira pojedine delove i prikaže FPGA pin uz svaki element.

### Kontrola simulacije

Posle kompajliranja dostupne su komande Run, Pause, Step, Reset i Stop.

Promena prekidača ili tastera uvek postaje najmanje jedan takt simulacije. Zbog toga se kratak klik ne gubi.

### Logic analyzer

Analizator prikazuje portove, unutrašnje signale i FSM stanja. Podržava uvećavanje, horizontalno pomeranje i markere A i B. Vrednosti magistrala mogu da se prikažu u više brojnih formata.

Rezultat može da se izveze kao CSV, VCD ili VHDL testbench koji ponavlja istoriju ulaza.

### Radni prostor

Veličina ploče, editora i analizatora može da se menja. Postoje posebni režimi za fokus na ploču, kod ili talasne oblike.

Raspored i podešavanja čuvaju se lokalno u browseru.

## Dva načina simulacije

Projekat koristi dva engine-a, odnosno dva izvršna režima. Biraju se u Project panelu.

| Engine | Kada ga koristiti | Kako radi |
| --- | --- | --- |
| Brzi, podrazumevani | Interaktivan rad i pravi delitelji takta na 12 MHz | GHDL sintetiše dizajn. Backend prevodi netlistu u JavaScript, a Web Worker je izvršava u browseru. |
| GHDL | Detaljna analiza VHDL događaja i kompletan VCD | Backend drži živ `ghdl -r` proces za svaku sesiju. |

Ako dizajn ne može da se sintetiše za brzi engine, aplikacija koristi GHDL. Razlog se prikazuje u konzoli.

Brzi engine je proveren poređenjem sa GHDL-om. Isti dizajn i isti ulazi prolaze kroz oba engine-a, pa se zatim porede svi pinovi ploče.

Opis te provere i njenih granica nalazi se u dokumentu [Provera i sledljivost](docs/VERIFICATION_AND_TRACEABILITY.md).

## Brzi početak

Potrebni su:

- Python 3.11 ili noviji;
- Node.js 20 ili noviji;
- GHDL 6;
- Microsoft Edge ili Chrome za E2E test.

Na Windowsu GHDL može da se instalira ovako:

```powershell
winget install ghdl.ghdl.ucrt64.mcode
```

Zatim, iz korena projekta:

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
npm install
python dev.py
```

Aplikacija je dostupna na `http://127.0.0.1:4173`.

Na Linuxu i macOS-u koriste se odgovarajuće `python3` i `.venv/bin` putanje.

## Osnovna upotreba

1. Otvorite Quartus folder ili pojedinačne fajlove u Project panelu. Možete da izaberete i jedan od ugrađenih primera.
2. Proverite top-level entitet, period takta i izabrani engine.
3. Pokrenite Compile.
4. Menjajte prekidače i tastere ili koristite kontrole simulacije.
5. U logic analyzeru izaberite signale, postavite markere ili izvezite rezultat.

Prečice za prekidače su tasteri `0` do `7`. Razmak pokreće ili pauzira simulaciju. Taster `.` izvršava jedan korak kada je odgovarajući deo interfejsa u fokusu.

## Ugrađeni primeri

| Primer | Namena |
| --- | --- |
| `led_switches` | Direktna veza prekidača i LED dioda |
| `counter` | Brojač sa taktom, enable ulazom i resetom |
| `seg7_hex` | Multipleks četiri sedmosegmentna displeja |
| `traffic_fsm` | Murov automat i prikaz imena FSM stanja |
| `blink_divider` | Pravi delitelj 12 MHz na 2 Hz |

## Pin profil ploče

Pinovi su ručno provereni prema zvaničnom dokumentu `LPRS1-FPGA_pins.pdf`.

| Funkcija | FPGA pinovi |
| --- | --- |
| Takt i reset | H6, F1 |
| Tasteri down, left, right, center, up | C1, D1, E3, C2, E1 |
| Prekidači 7 do 0 | K1, K2, N2, N3, M1, M2, L3, M3 |
| LED 7 do 0 | D8, C10, C9, B10, A10, A11, A9, A8 |
| MUX red ili cifra, bitovi 0 do 2 | J13, K11, K12 |
| Izbor boje ili 7-seg režima, bitovi 0 i 1 | J10, H10 |
| Kolone matrice ili segmenti a do dp | H8, K10, H5, H4, J1, J2, L12, J12 |
| Semafor, crvena, žuta i zelena | H13, E4, B1 |
| MAX1000 USER taster | E6 |

QSF sa pin dodelama je autoritativan. Port bez odgovarajuće dodele ostaje nepovezan, kao na fizičkoj ploči.

## Multipleksirani prikaz

RGB matrica i sedmosegmentni displeji dele izlazne linije.

| Vrednost selektora | Tumačenje |
| --- | --- |
| `11` | Sedmosegmentni displeji |
| `00`, `01`, `10` | Crveni, zeleni i plavi kanal matrice |

`o_mux_row_or_digit` bira red matrice ili cifru displeja. `o_n_col_or_7segm` predstavlja kolone matrice ili segmente `a` do `dp`. Taj izlaz je aktivan na nuli.

Redosled cifara prati Lab 5, pa je cifra 0 krajnje desno.

Trenutno tumačenje orijentacije RGB matrice i redosleda kanala označeno je kao pretpostavka.

Objašnjenje se nalazi u dokumentu [Izvori, licence i otvorene pretpostavke](SOURCES.md#otvoreno-pitanje-rgb-matrice).

## Provera projekta

```powershell
npm run typecheck
npm run build
npm run test:smoke
npm run test:backend
```

Za test celog toka u browseru prvo treba pokrenuti `python dev.py`, a zatim:

```powershell
npm run test:e2e
```

Testovi proveravaju kompajliranje, pinove, displeje, matricu i FSM stanja. Pokriveni su i replay testbench, oba engine-a, interakcije u browseru i prikaz od 1280 × 720.

## Ograničenja

- Projekat ne radi Quartus timing analizu i ne pravi `.sof` bitstream.
- Ne modeluje fizička kašnjenja, setup i hold uslove niti analogna svojstva pina.
- Brzi engine podržava sintezni podskup pokriven testovima. Ostali dizajni koriste GHDL engine.
- Intel i Altera primitive zahtevaju odgovarajuće GHDL biblioteke ili RTL zamenu.
- Veoma brzi signali mogu da budu sažeti u browser prikazu. Kompletan događajni zapis dostupan je kroz GHDL VCD.
- Orijentacija RGB matrice i redosled R/G/B kanala izvedeni su iz dostupnih materijala. Zvanična šema nije bila dostupna.

Detaljniji opis granica nalazi se u [Arhitekturi sistema](docs/ARCHITECTURE.md).

## Dokumentacija

Za detaljniji pregled preporučen je sledeći redosled:

1. [Poreklo projekta, razvoj i autorstvo](docs/PROJECT_AND_AUTHORSHIP.md)
2. [Arhitektura sistema](docs/ARCHITECTURE.md)
3. [Vodič kroz kod](docs/CODE_GUIDE.md)
4. [Provera i sledljivost](docs/VERIFICATION_AND_TRACEABILITY.md)
5. [Izvori, poreklo materijala i licence](SOURCES.md)

[CHANGELOG](CHANGELOG.md) objašnjava veće izmene. [Design QA](design-qa.md) sadrži poređenje sa fotografijom i rezultate browser provere.

## Autorstvo, AI podrška i licenca

Autor i održavalac projekta je **Boris Lahos**.

Projekat je razvijan uz pomoć AI coding alata. Korišćeni su za predloge implementacije, refaktorisanje, dijagnostiku, delove testova i nacrte dokumentacije.

AI podrška se ne prikriva. Tehničke tvrdnje proveravaju se kroz kod, stvarno GHDL izvršavanje i testove.

Podela odgovornosti i granice evidencije opisane su u dokumentu [Poreklo projekta, razvoj i autorstvo](docs/PROJECT_AND_AUTHORSHIP.md).

Kod i dokumentacija objavljeni su pod [MIT licencom](LICENSE), © 2026 Boris Lahos.
