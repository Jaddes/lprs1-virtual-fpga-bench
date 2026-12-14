# Izvori, licence i otvorene pretpostavke

Ovaj dokument navodi odakle potiču tehnički podaci korišćeni u projektu. Takođe razdvaja izvore, razvojne alate i projekte koji su služili samo kao inspiracija.

## Zvanični i primarni izvori

### Fotografija ploče

`docs/reference/lprs1-board-photo.jpg` je fotografija fizičke LPRS1 MAX1000 Shield v1.0 ploče. Napravio ju je vlasnik repozitorijuma.

Fotografija je korišćena za položaj i proporcije komponenti. Aplikacija je ne prikazuje kao teksturu. Virtuelna ploča je nacrtana kao programski SVG u `src/board/Board.tsx`.

### Tabela FPGA pinova

`LPRS1-FPGA_pins.pdf` je zvanični izvor za pin profil. PDF nije uključen u repozitorijum.

Prepisana mapa nalazi se u:

- `server/board.py`;
- glavnom `README.md` fajlu;
- oznakama pinova u `src/board/Board.tsx`.

Mapa je ručno upoređena sa PDF dokumentom.

### Materijali laboratorijskih vežbi

Materijali za LPRS1, posebno Lab 5, korišćeni su za tumačenje multipleksa sedmosegmentnih displeja. Iz njih potiču redosled cifara i izbor režima `11`.

VHDL, QSF, QPF i SDC fajlovi laboratorijskih projekata korišćeni su kao testni slučajevi. Oni nisu uključeni u javni repozitorijum osim malih primera u folderu `examples`.

## Otvoreno pitanje RGB matrice

Među dostupnim materijalima nije pronađena šema koja nedvosmisleno određuje fizičku orijentaciju matrice i redosled R/G/B kanala.

Trenutna implementacija koristi sledeće pretpostavke:

- red 0 je gore;
- kolona 0 je levo;
- `00`, `01` i `10` predstavljaju crveni, zeleni i plavi kanal;
- `11` bira sedmosegmentne displeje;
- `o_n_col_or_7segm` je active-low izlaz.

Ove pretpostavke utiču samo na vizuelno tumačenje izlaza. Ne menjaju izvršavanje VHDL dizajna.

Logika je izdvojena u `server/board.py` i `src/fast/decoder.ts`. Može da se ispravi kada bude dostupna zvanična šema.

## Projekti korišćeni za poređenje

Sledeći projekti su pregledani zbog ideja o organizaciji interfejsa i toku simulacije. Kod iz njih nije kopiran niti uključen kao submodule.

### fpga-sim

[fpga-sim](https://github.com/adamatieh007/fpga-sim), autora Adama Atieha, povezuje editor, virtuelnu DE2-115 ploču, simulator i waveform prikaz.

Bio je koristan kao primer toka između browsera i lokalnog simulatora.

### HDLBoard

[HDLBoard](https://github.com/rlangoy/HDLBoard), autora Richarda Langøya, koristi GHDL ili Icarus i interaktivne virtuelne ploče. Projekat je objavljen pod GPL-2.0 licencom.

Služio je za poređenje obrazovnog pristupa, ne kao izvor koda.

### fpga-board-sim

[fpga-board-sim](https://github.com/Machai-Kydoimos/fpga-board-sim) je pregledan zbog podrške za više ploča i lokalnu HDL simulaciju.

### Kmila

[Kmila](https://kmila.com.mx/en/demo) je pregledana zbog načina na koji objedinjuje editor, talasne oblike i vizuelni prikaz hardvera.

## Alati i biblioteke

### GHDL

[GHDL](https://github.com/ghdl/ghdl) analizira, elaborira, sintetiše i izvršava VHDL. Pokreće se kao lokalni program i nije uključen u repozitorijum.

### Frontend

[React](https://react.dev/) prikazuje interfejs. [TypeScript](https://www.typescriptlang.org/) proverava tipove, a [Vite](https://vite.dev/) služi za razvoj i produkcioni build.

[Phosphor Icons](https://phosphoricons.com/) obezbeđuje ikone u interfejsu.

### Backend

[FastAPI](https://fastapi.tiangolo.com/) i Uvicorn obezbeđuju lokalni HTTP i WebSocket server.

### Browser testovi

[Playwright](https://playwright.dev/) core upravlja lokalno instaliranim Edge ili Chrome browserom tokom E2E testa.

Tačne verzije npm paketa nalaze se u `package-lock.json`. Python zavisnosti su navedene u `requirements.txt` i `requirements-dev.txt`.

## Upotreba AI alata

AI coding alati korišćeni su tokom implementacije i dokumentovanja projekta.

Pomagali su pri:

- predlozima implementacije;
- refaktorisanju;
- traženju uzroka grešaka;
- pisanju delova testova;
- pripremi nacrta dokumentacije.

AI izlaz nije korišćen kao tehnički dokaz. Podaci o pinovima i ponašanju ploče proveravani su prema dostupnim materijalima. Tvrdnje o izvršavanju proveravane su kodom i testovima.

Repozitorijum nema potpunu arhivu svih razgovora sa AI alatima. Zbog toga ne navodi izmišljeni procenat ljudskog i AI doprinosa po linijama koda.

Detaljnije objašnjenje procesa nalazi se u dokumentu [Poreklo projekta, razvoj i autorstvo](docs/PROJECT_AND_AUTHORSHIP.md).

## Licenca

Kod i dokumentacija ovog repozitorijuma objavljeni su pod [MIT licencom](LICENSE), © 2026 Boris Lahos.

Zavisnosti zadržavaju sopstvene licence. Isto važi za projekte navedene kao konceptualne reference.

MIT licenca opisuje uslove korišćenja ovog repozitorijuma. Ne znači da biblioteke, dokumentacija ili razvojni alati postaju deo iste licence.
