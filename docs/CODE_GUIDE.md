# Vodič kroz kod

Ovaj dokument objašnjava gde se nalazi svaki važan deo sistema.

Ne opisuje svaku liniju. Cilj je da čitalac može da prati jedan tok kroz kod i da zna gde treba da traži određeno ponašanje.

## Struktura repozitorijuma

```text
server/     Python backend i priprema simulacije
src/        React interfejs i brzi engine u browseru
examples/   Mali VHDL i QSF primeri
tests/      Backend, ekvivalencija i browser testovi
docs/       Tehnička dokumentacija i referentni materijal
```

Glavni tok prolazi kroz sledeće fajlove:

```text
src/App.tsx
  → src/useSimulator.ts
  → server/main.py
  → server/session.py
  → jedan od dva engine-a
  → dekoder ploče
  → Board i LogicAnalyzer
```

## Backend

### `server/main.py`

Ovo je mrežni ulaz u backend.

Fajl pravi FastAPI aplikaciju, otvara WebSocket vezu i pravi jednu `SimulationSession` instancu za tu vezu. Takođe sadrži HTTP rute za preuzimanje VCD-a i replay testbencha.

Funkcija `handle` povezuje poruke iz browsera sa metodama sesije. Glavne poruke su `compile`, `input`, `step`, `run`, `reset` i `stop`.

Kada se WebSocket zatvori, sesija se gasi i privremeni fajlovi se uklanjaju.

### `server/session.py`

`SimulationSession` vodi jedan učitan projekat od kompajliranja do zatvaranja veze.

Njene glavne obaveze su:

1. pravljenje privremenog radnog foldera;
2. prihvatanje podržanih projektnih fajlova;
3. izbor top-level entiteta;
4. GHDL analiza originalnog koda;
5. priprema brzog engine-a;
6. priprema GHDL testbencha;
7. pokretanje i kontrola `ghdl -r` procesa;
8. čitanje izlaza i novih VCD događaja;
9. dekodiranje stanja ploče.

Korisnički fajlovi se ne menjaju. Instrumentacija se radi samo nad kopijom u privremenom folderu.

Dijagnostika se dobija pre instrumentacije. Zbog toga se broj linije odnosi na kod koji je korisnik otvorio.

### `server/vhdl.py`

Ovaj fajl nije zamena za VHDL kompajler. GHDL i dalje odlučuje da li je dizajn ispravan.

Pomoćni parser iz ovog fajla izdvaja podatke potrebne aplikaciji:

- entitete i portove;
- smer i širinu porta;
- verovatni top-level;
- enumeracione tipove za FSM prikaz;
- strukturu GHDL dijagnostike.

Funkcija `instrument_enums` pravi dodatne signale za prikaz imena FSM stanja. Ta izmena se primenjuje samo na simulacionu kopiju.

### `server/board.py`

Ovaj fajl povezuje VHDL portove sa fizičkom LPRS1 pločom.

Sadrži mapu FPGA pinova, alternativna imena portova i QSF parser. `BoardDecoder` pretvara sirove izlazne nivoe u LED diode, matricu, displeje i semafor.

Ako QSF postoji, fizički pin odlučuje koja funkcija pripada portu. Ako ga nema, koriste se poznata imena iz laboratorijskih zadataka.

### `server/testbench.py`

Fajl generiše dve vrste VHDL testbencha.

Interaktivni testbench prima komande dok aplikacija radi. Replay testbench ponavlja ranije sačuvanu istoriju ulaza bez browsera.

Ovde se određuju takt, ulazni portovi i način pretvaranja izlaza u tekst koji backend može da pročita.

### `server/vcd.py`

`IncrementalVcd` čita VCD fajl koji GHDL još uvek dopisuje.

Pamti poslednju pročitanu poziciju i poslednju vrednost signala. Zbog toga pri svakom koraku vraća samo nove promene, a ne ceo VCD.

Fajl takođe čuva hijerarhiju i metapodatke potrebne logic analyzeru.

### `server/fastsim.py`

Ovo je najveći i tehnički najzahtevniji fajl u projektu.

Njegov ulaz nije proizvoljan Verilog. Ulaz je netlista koju generiše `ghdl --synth` za učitani VHDL dizajn.

Tok unutar fajla izgleda ovako:

1. `tokenize` i `Parser` čitaju netlistu;
2. `flatten` poravnava hijerarhiju modula;
3. aliasi i veze portova se spajaju;
4. registri, memorije i kombinacioni izrazi dobijaju internu predstavu;
5. `order_comb` određuje redosled računanja;
6. `CodeGen` pravi JavaScript;
7. `generate` dodaje stanje, ulaze, izlaze i metapodatke.

Vrednosti šire od 32 bita dele se na više delova. Time se izbegava ograničenje JavaScript bit-operacija.

Kombinaciona petlja računa se iterativno. Ako se ne stabilizuje, engine prijavljuje oscilaciju.

Za velike dizajne koristi se događajna evaluacija. Grupa se ponovo računa samo kada joj se promeni ulaz.

Ako konstrukcija nije podržana, brzi engine treba da odustane i vrati razlog. Ne sme da proizvede model za koji se zna da je pogrešan.

## Frontend

### `src/main.tsx`

Minimalni ulaz u React aplikaciju. Montira komponentu `App`.

### `src/App.tsx`

Ovaj fajl sklapa radni prostor.

Čuva listu projektnih fajlova, aktivni panel, top-level i period takta. Takođe upravlja veličinom panela, fokus režimima i otvaranjem foldera.

Generisani Quartus folderi kao što su `db` i `output_files` preskaču se prilikom otvaranja projekta.

### `src/useSimulator.ts`

Ovo je centralna veza između interfejsa i oba engine-a.

React komponente koriste isti skup komandi bez obzira na to koji engine je aktivan. Hook upravlja WebSocket vezom, Web Workerom, stanjem ploče i podacima za logic analyzer.

Posebno je važan red promena ulaza. Ako korisnik brzo pritisne i pusti taster, oba stanja moraju da stignu do simulatora. Bez reda bi poslednje stanje moglo da pregazi prvo.

Promena engine-a vraća simulaciju na početak. Izbor engine-a i brzine čuva se u `localStorage`.

### `src/types.ts`

Sadrži zajedničke TypeScript tipove.

Ovde su definisani fizički ulazi, stanje ploče, signali, dijagnostike, pin mapa i poruke koje dolaze sa servera.

Promena protokola treba da bude usklađena sa ovim tipovima, backendom i `useSimulator` hookom.

### `src/fast/engine.worker.ts`

Web Worker izvršava generisani model van glavne browser niti.

Prima komande Run, Pause, Step, Reset, Stop i promenu brzine. U kratkim vremenskim isečcima izvršava taktove i šalje novi prikaz ploče.

Worker beleži istoriju ulaza za replay testbench. Takođe ograničava broj događaja veoma brzih signala koji se šalju interfejsu.

### `src/fast/decoder.ts`

Ovo je dekoder ploče za brzi engine.

Pretvara izlaznu reč modela u LED diode, displeje, matricu i semafor. Za multipleksirane elemente meri koliko dugo su bili aktivni u toku jednog prikaznog kadra.

Taj odnos se koristi kao svetlina.

### `src/fast/protocol.ts`

Definiše poruke između React hooka i Web Workera.

Nova komanda brzog engine-a prvo treba da dobije tip u ovom fajlu.

### `src/board/Board.tsx`

Programski SVG prikaz LPRS1 ploče.

Koordinate glavnih elemenata nalaze se na početku fajla. Izvedene su iz referentne fotografije.

Komponenta samo prikazuje `BoardState`. Ne računa rezultat VHDL-a i ne uključuje izlaze unapred.

Takođe upravlja zoomom, pomeranjem, nagibom, fokusom i prikazom pinova.

### `src/panels/SourceEditor.tsx`

Jednostavan editor sa osnovnim isticanjem VHDL sintakse.

Može da otvori liniju koju je GHDL prijavio. Nije zamišljen kao potpuna zamena za IDE.

### `src/panels/Panels.tsx`

Sadrži konzolu, Project panel i pin mapu.

Pin mapa prikazuje vezu između VHDL porta, FPGA pina, elementa ploče i trenutne vrednosti.

### `src/wave/store.ts`

Čuva definicije signala i njihove promene.

Nova vrednost se dodaje samo kada se signal promeni. To je znatno manje podataka nego čuvanje svih signala u svakom taktu.

Fajl sadrži i formatiranje vrednosti, vremena i VCD izvoz za brzi engine.

### `src/wave/LogicAnalyzer.tsx`

Crta talasne oblike na canvas elementu.

Podržava zoom, pomeranje, praćenje kraja simulacije, markere, izbor signala i više formata magistrale.

Canvas izbegava veliki broj DOM elemenata kada ima mnogo signala i događaja.

## Primeri

| Direktorijum | Šta pokazuje |
| --- | --- |
| `examples/led_switches` | Direktnu vezu prekidača i LED dioda |
| `examples/counter` | Registar, takt, enable i reset |
| `examples/seg7_hex` | Multipleks četiri displeja |
| `examples/traffic_fsm` | Murov automat i imena FSM stanja |
| `examples/blink_divider` | Pravi delitelj takta na 2 Hz |

Svaki primer ima VHDL i QSF. Tako se istovremeno proveravaju logika i pin mapiranje.

## Testovi

### `tests/test_backend.py`

Pokreće stvarni GHDL. Proverava kompajliranje, stanje ploče, QSF, VCD, dijagnostike, FSM, replay i mrežni protokol.

### `tests/test_fastsim.py`

Poredi brzi engine sa GHDL-om.

Isti dizajn i isti ulazi prolaze kroz oba puta. Posle relevantnih taktova porede se svi pinovi ploče.

Posebni testovi pokrivaju široku aritmetiku, memoriju, hijerarhiju, izvedene taktove i kombinacione petlje.

### `tests/e2e.mjs`

Pokreće pravi browser nad lokalnom aplikacijom.

Testira korisnički tok od klika do simulatora i nazad do prikaza. Proverava i raspored, greške u konzoli i snimke ekrana.

### `tests/smoke_backend.py`

Kratka provera da mali VHDL dizajn može da se kompajlira i simulira.

## Pomoćni fajlovi

`dev.py` zajedno pokreće FastAPI i Vite.

`vite.config.mjs` prosleđuje `/api` i `/ws` lokalnom backendu.

`package-lock.json` zaključava npm verzije. `requirements.txt` i `requirements-dev.txt` navode Python zavisnosti.

## Predlog za tehnički pregled

Za kratak pregled dovoljno je pratiti tri stvari:

1. Compile poruku od `App` komponente do `SimulationSession` klase.
2. Jedan ulaz od tastera do VHDL porta.
3. Jedan izlaz od simulatora do LED diode i logic analyzera.

Za dublji pregled može da se izabere VCD flush, multipleksiranje, red ulaza ili događajna evaluacija velikih dizajna.
