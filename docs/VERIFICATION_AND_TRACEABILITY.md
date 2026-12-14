# Provera i sledljivost

Ovaj dokument povezuje glavne funkcije sa kodom i testovima.

Cilj nije da broj testova zameni razumevanje projekta. Cilj je da čitalac može sam da pronađe dokaz za konkretnu tvrdnju.

## Vrste provere

Projekat koristi četiri nivoa provere.

### Statička provera

TypeScript proverava tipove. Produkcioni build proverava da frontend može da se sastavi.

### Backend testovi

Ovi testovi pokreću stvarni GHDL. Proveravaju kompajliranje, simulaciju, VCD, pin mapu i mrežni protokol.

### Poređenje engine-a

Isti dizajn i isti ulazi prolaze kroz GHDL i brzi engine. Posle relevantnih taktova porede se svi pinovi ploče.

### Browser test

E2E test upravlja pravim interfejsom. Tako proverava ceo put od klika do simulatora i nazad do ekrana.

Nijedan nivo nije dovoljan sam za sebe. Backend test ne može da vidi preklapanje dugmadi. Browser test nije najbolji način da proveri široku aritmetiku u netlisti.

## Komande

Iz korena repozitorijuma:

```powershell
npm run typecheck
npm run build
npm run test:smoke
npm run test:backend
```

Za browser test prvo treba pokrenuti aplikaciju:

```powershell
python dev.py
```

Zatim, u drugom terminalu:

```powershell
npm run test:e2e
```

Snimci ekrana mogu ponovo da se naprave komandom:

```powershell
node tests/e2e.mjs --shots docs/screenshots
```

## Poslednja lokalna provera

Dokumentacija je proverena 14. decembra 2026.

Prošli su:

- `npm run typecheck`;
- `npm run build`;
- `npm run test:smoke`;
- `npm run test:backend`;
- `npm run test:e2e`.

Backend skup je završio sa 37 prolaznih testova. Browser test je završio sa 18 prolaznih provera.

## Kompajliranje i dijagnostika

### Tvrdnja

Korisnički VHDL proverava stvarni GHDL. Greška može da sadrži fajl, liniju i kolonu.

### Kod

- `server/session.py` pokreće `ghdl -i` i `ghdl -m`.
- `server/vhdl.py` pretvara izlaz u strukturisanu dijagnostiku.
- `src/panels` prikazuje grešku i otvara liniju.

### Testovi

- `test_compile_error_reports_file_line_and_column`
- `test_parse_diagnostics_format`
- browser test sa namernom sintaksnom greškom

### Granica

Ako GHDL ne vrati kolonu, frontend ne može pouzdano da je izmisli.

## QSF i pin mapa

### Tvrdnja

QSF pin dodela povezuje VHDL port sa fizičkim elementom ploče.

### Kod

- `server/board.py`
- pin oznake u `src/board/Board.tsx`
- pin panel u `src/panels/Panels.tsx`

### Testovi

- `test_qsf_parsing`
- `test_multi_file_project_with_lab_style_names`
- E2E provera oznaka uz elemente ploče

### Izvor

Pin profil je prepisan iz `LPRS1-FPGA_pins.pdf` i ručno proveren.

## Ulazi ploče

### Tvrdnja

Kratak pritisak tastera ne sme da nestane dok je prethodni zahtev u toku.

### Kod

- red promena u `src/useSimulator.ts`
- ulazna reč brzog engine-a u istom fajlu
- prijem ulaza u `src/fast/engine.worker.ts`

### Testovi

Backend testovi menjaju prekidače i tastere. E2E test proverava klik, držanje i puštanje tastera.

### Granica

GHDL red ima zaštitno ograničenje. Pri ekstremnom naletu čuva prvo i najnovije stanje umesto neograničenog rasta memorije.

## LED diode i semafor

### Tvrdnja

Stanje dolazi iz simuliranih pinova. Frontend nema hardkodovan rezultat projekta.

### Kod

- `server/board.py` za GHDL engine
- `src/fast/decoder.ts` za brzi engine
- `src/board/Board.tsx` za prikaz

### Testovi

- `test_demo_switches_buttons_and_traffic`
- testovi ekvivalencije engine-a
- E2E demo tok

## Sedmosegmentni displeji

### Tvrdnja

Dekoder pamti vrednost svake izabrane cifre. Cifra 0 je krajnje desno.

### Testovi

- `test_seven_segment_digits_are_latched_by_select_lines`
- `test_unassigned_select_lines_default_to_display_3`
- E2E primer `seg7_hex`

### Izvor i granica

Redosled cifara i režim `11` potiču iz Lab 5 materijala. Nepovezane select linije modeluju se kao pull-up.

## RGB matrica

### Tvrdnja

Dekoder pamti redove i kombinuje crveni, zeleni i plavi kanal.

### Test

`test_matrix_channels_mix_per_row`

### Granica

Orijentacija redova i kolona i redosled boja nisu potvrđeni zvaničnom šemom. Pretpostavke su otvoreno navedene u `SOURCES.md`.

## VCD i poslednja ivica

### Tvrdnja

Posle jednog koraka VCD sadrži poslednju očekivanu ivicu takta.

### Kod

- flush logika u `server/testbench.py`
- inkrementalno čitanje u `server/vcd.py`

### Test

`test_single_step_waveform_reaches_the_last_clock_edge`

## FSM stanja

### Tvrdnja

Enumeraciono stanje može da se prikaže imenom u logic analyzeru.

### Kod

- `server/vhdl.py`
- `server/vcd.py`
- metapodaci brzog engine-a u `server/fastsim.py`

### Testovi

- `test_fsm_enum_states_are_visible_in_waveforms`
- `test_fsm_enum_and_integer_wave_metadata`
- E2E primer semafora

### Granica

Ako instrumentovana kopija ne može da se kompajlira, GHDL engine koristi običnu kopiju bez dodatnog imena stanja.

## Replay testbench

### Tvrdnja

Izvezeni testbench može da ponovi istoriju ulaza i završi sa istim izlazom.

### Kod

- `server/testbench.py`
- HTTP rute u `server/main.py`
- dnevnik ulaza u `src/fast/engine.worker.ts`

### Testovi

- `test_replay_testbench_reproduces_interactive_outputs`
- `test_websocket_flow_and_downloads`
- E2E provera izvoza

## Brzi engine

### Osnovna ekvivalencija

`tests/test_fastsim.py` koristi GHDL kao referencu.

Postupak je sledeći:

1. VHDL se pokrene kroz GHDL testbench.
2. Isti dizajn se sintetiše pomoću `ghdl --synth`.
3. Netlista se prevodi u JavaScript model.
4. Oba engine-a dobijaju iste ulaze.
5. Porede se mapirani izlazni pinovi.

Ovo je jače od provere jednog unapred očekivanog LED rezultata. Ipak, nije matematički dokaz za svaki mogući VHDL program.

### Pokrivene konstrukcije

Posebni testovi proveravaju:

- široku i signed aritmetiku;
- promenljivo pomeranje i množenje;
- izvedeni takt i `falling_edge`;
- RAM sa promenljivom adresom;
- hijerarhiju sa generic parametrima;
- QSF counter sa enable i reset logikom;
- kombinacionu petlju koja se stabilizuje;
- petlju koja osciluje;
- fallback na GHDL za nepodržan dizajn.

Novi operator ili nova konstrukcija treba da dobije ciljani test pre nego što se smatra podržanom.

## Performanse

Test `test_one_second_divider_runs_faster_than_real_time` proverava da brzi model može dovoljno brzo da obradi pravi delitelj takta u testnom okruženju.

Browser E2E dodatno proverava `blink_divider` u režimu realnog vremena.

Ovo nije hard real-time garancija. Rezultat zavisi od procesora, browsera, snimanja talasa i trenutnog opterećenja računara.

Merenja u `CHANGELOG.md` treba čitati kao razvojnu evidenciju za konkretan računar.

## Logic analyzer i interfejs

E2E test proverava:

- Run, Pause, Step, Reset i Stop;
- Fit i zoom analizatora;
- markere A i B;
- fokus režime;
- pin oznake;
- grešku kompajlera;
- izvoz VCD-a i testbencha;
- oba engine-a;
- prikaz od 1280 × 720;
- browser konzolu bez grešaka u glavnom toku.

Vizuelno poređenje sa fotografijom nalazi se u `design-qa.md`.

## Šta testovi ne dokazuju

Testovi pokazuju ponašanje pokrivenih slučajeva. Ne mogu da dokažu odsustvo svake moguće greške.

Git identitet ne dokazuje način nastanka svake linije. AI detektor se zato ne koristi kao dokaz autorstva.

Trinaest privatnih laboratorijskih projekata korišćeno je tokom razvoja, ali nisu objavljeni. Treća strana ne može potpuno da ponovi taj deo bez istih fajlova.

Fotografija potvrđuje raspored komponenti. Ne zamenjuje električnu šemu RGB matrice.

## Predlog kratkog pregleda

Ako nema vremena za ceo audit, dovoljan je sledeći redosled:

1. pokrenuti `npm run test:backend`;
2. otvoriti jedan test iz `tests/test_fastsim.py`;
3. učitati `blink_divider` u aplikaciji;
4. namerno uvesti VHDL grešku;
5. pitati autora da objasni tok kroz oba engine-a;
6. proveriti da usmeno objašnjenje odgovara kodu i dokumentaciji.
