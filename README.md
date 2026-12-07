# LPRS1 Virtual FPGA Bench

Lokalni emulator platforme **LPRS1 MAX1000 Shield v1.0**. Interfejs prati raspored fizičke ploče, a svako stanje LED dioda, RGB matrice, sedmosegmentnih displeja i semafora nastaje iz stvarnog VHDL izvršavanja kroz GHDL.

## Šta MVP podržava

- 8 prekidača, 5 smernih tastera i reset
- 8 LED indikatora, RGB 8×8 matrica, 4 sedmosegmentna displeja i semafor
- učitavanje više `.vhd`, `.vhdl`, `.qsf`, `.qpf` i `.sdc` fajlova
- GHDL analizu, elaboraciju i simulaciju VHDL-2008 koda
- fizičko mapiranje signala iz QSF `set_location_assignment` naredbi
- prikaz grešaka kompajlera, unutrašnjih VCD signala i vremenskih dijagrama
- run, pause, stop, reset i izvršavanje takt po takt
- interaktivnu promenu ulaza za vreme simulacije
- podesiv period takta i režim prikaza matrica/7-segment

## Arhitektura

```text
React + TypeScript UI
        │ WebSocket /ws
        ▼
FastAPI SimulationSession
        ├── čita VHDL entitet i QSF pinove
        ├── generiše testbench iz istorije ulaza
        ├── poziva GHDL analyze/elaborate/run
        └── parsira VCD ──► stanje ploče + waveforms
```

Frontend ne računa rezultate kola. Backend za svaku simulaciju pravi testbench, pokreće GHDL i dekodira stvarne izlazne signale prema LPRS1 pinovima.

## Preduslovi

- Python 3.11 ili noviji
- Node.js 20 ili noviji i npm
- GHDL sa `ghdl` komandom dostupnom kroz `PATH`

Na Windowsu GHDL može da se instalira sa:

```powershell
winget install ghdl.ghdl.ucrt64.mcode
```

## Instalacija i pokretanje

Windows PowerShell:

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install fastapi "uvicorn[standard]" python-multipart
npm install
python dev.py
```

Linux/macOS:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install fastapi 'uvicorn[standard]' python-multipart
npm install
python3 dev.py
```

Otvori `http://127.0.0.1:4173`. `dev.py` pokreće FastAPI na portu 8000 i Vite na portu 4173.

## Upotreba

1. Klikni **UČITAJ PROJEKAT** i zajedno izaberi sve potrebne VHDL/QSF/QPF fajlove, ili koristi ugrađeni demo.
2. Proveri naziv top-level entiteta u zaglavlju i klikni **COMPILE & LOAD**.
3. Menjaj prekidače ili drži tastere; backend ponovo izvršava simulaciju sa novom istorijom ulaza.
4. Koristi **Play**, **Pause**, **Step** i **Reset**.
5. U tabu **WAVEFORM** prati top-level i unutrašnje signale iz VCD-a; u **CONSOLE** su GHDL poruke.

Testni projekti su u `examples/led_switches` i `examples/counter`.

## LPRS1 pin profil

| Funkcija | FPGA pinovi |
|---|---|
| Clock / reset | H6 / F1 |
| Tasteri down, left, right, center, up | C1, D1, E3, C2, E1 |
| Prekidači 7…0 | K1, K2, N2, N3, M1, M2, L3, M3 |
| LED 7…0 | D8, C10, C9, B10, A10, A11, A9, A8 |
| MUX red/digit 0…2 | J13, K11, K12 |
| Boja / 7-seg select 0…1 | J10, H10 |
| Kolone / segmenti a…dp, active-low | H8, K10, H5, H4, J1, J2, L12, J12 |
| Semafor red, yellow, green | H13, E4, B1 |

Ako VHDL koristi drugačija imena portova, dovoljan je ispravan QSF: emulator ih vezuje po fizičkim pinovima, ne samo po nazivima.

## Pretpostavke i ograničenja MVP-a

- Ovo je simulator RTL ponašanja, ne emulator kašnjenja stvarnog FPGA čipa i ne pravi `.sof` bitstream.
- Podržan je VHDL-2008 uz `-fsynopsys`; vendor-specifične Intel/Altera primitive zahtevaju odgovarajuće GHDL biblioteke ili zamenski RTL model.
- Istorija interaktivnih ulaza se ponavlja u generisanom testbenchu i ograničena je na poslednjih 256 koraka. To obezbeđuje determinističku stvarnu simulaciju, ali nije namenjeno višesatnim simulacijama.
- Jedan UI korak predstavlja jedan puni period takta. Realnih 12 MHz se simulira vremenski, ne u realnom zidnom vremenu.
- RGB matrica i 7-segment koriste zajedničke multipleksirane linije. Dekoder akumulira poslednju viđenu vrednost po redu/cifri; polaritet kolona/segmenata je active-low.
- QPF služi za otkrivanje revizije/top-level imena. Fajlovi projekta moraju biti izabrani zajedno jer pregledač ne prenosi proizvoljnu strukturu direktorijuma.
- Radni GHDL fajlovi se čuvaju u privremenom direktorijumu sesije i brišu po zatvaranju.

## Provera

```powershell
npm run typecheck
npm run build
.venv\Scripts\python.exe tests\smoke_backend.py
```

Smoke test kompajlira i izvršava mali sekvencijalni VHDL dizajn, proverava izlaze i potvrđuje da je VCD parsiran.
