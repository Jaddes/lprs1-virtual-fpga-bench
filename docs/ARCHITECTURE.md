# Arhitektura sistema

## Osnovna ideja

Korisnik učita VHDL projekat. Lokalni backend proveri projekat pomoću GHDL-a i pripremi simulaciju.

Rezultati se zatim prevode u stanje LPRS1 ploče i vremenske oblike. Browser prikazuje ploču, editor, konzolu, pin mapu i logic analyzer.

```text
VHDL, QSF, QPF i SDC
          │
          ▼
     FastAPI backend
          │
          ▼
      GHDL analiza
          │
      ┌───┴───────────────┐
      │                   │
      ▼                   ▼
 GHDL engine         GHDL sinteza
      │                   │
      │              JavaScript model
      │                   │
      │               Web Worker
      └─────────┬─────────┘
                ▼
         dekoder ploče
                │
        ┌───────┴────────┐
        ▼                ▼
  virtuelna ploča   logic analyzer
```

## Zašto postoje dva engine-a

GHDL engine i brzi engine rešavaju različite probleme.

### GHDL engine

GHDL engine koristi pravi `ghdl -r` proces. Čuva događajnu VHDL semantiku i pravi kompletan VCD.

Koristan je kada su važni detaljni vremenski događaji, unutrašnji signali i konstrukcije koje ne mogu da se sintetišu.

Njegov nedostatak je brzina. Dizajn koji broji milione taktova ne može uvek da radi interaktivno.

### Brzi engine

Brzi engine počinje GHDL sintezom. Dobijena netlista prevodi se u JavaScript model i izvršava u Web Workeru.

Koristan je za delitelje takta i ponašanje slično fizičkoj ploči na 12 MHz.

Ne predstavlja svaki detalj događajne VHDL simulacije. Zbog toga GHDL engine ostaje dostupan kao precizniji put.

## Učitavanje projekta

Frontend prihvata pojedinačne fajlove ili ceo Quartus folder.

Podržani nastavci su:

- `.vhd` i `.vhdl`;
- `.qsf` i `.qpf`;
- `.sdc`.

Generisani Quartus folderi se preskaču. Tu spadaju `db`, `output_files`, `simulation` i slični direktorijumi.

Frontend pokušava da pronađe top-level entitet i period takta. Korisnik može da ih promeni pre kompajliranja.

Fajlovi, top-level, period i trenutno stanje ulaza šalju se backendu kroz WebSocket.

## Kompajliranje

Svaka WebSocket veza dobija sopstvenu `SimulationSession` instancu i privremeni radni folder.

### Provera putanja

Backend odbacuje putanje koje sadrže `..`, oznaku drugog diska ili nepodržan nastavak.

Učitani projekat se kopira u privremeni folder. Originalni fajlovi se ne menjaju.

### Razumevanje projekta

Pomoćni VHDL parser pronalazi entitete i portove. QSF parser čita top-level i pin dodele.

Ako je top-level naveden i postoji, koristi se ta vrednost. U suprotnom backend bira najverovatniji entitet sa portovima.

### GHDL analiza originalnog koda

Backend prvo pokreće `ghdl -i` i `ghdl -m` nad originalnim fajlovima.

Ovaj korak se radi pre bilo kakve instrumentacije. Zato se greška odnosi na tačan fajl i liniju koju korisnik vidi.

GHDL izlaz se pretvara u strukturisanu dijagnostiku sa nazivom fajla, linijom, kolonom i porukom.

### Priprema oba engine-a

Posle uspešne analize backend pokušava da pripremi brzi model. Neuspeh tog koraka ne mora da zaustavi projekat.

Istovremeno se pravi simulaciona kopija za GHDL engine i generiše interaktivni testbench.

Ako brzi model nije moguć, korisnik dobija objašnjenje i nastavlja kroz GHDL.

## GHDL engine

### Živ proces

Backend pokreće jedan `ghdl -r` proces za sesiju i ostavlja ga aktivnim.

Testbench čita komande sa standardnog ulaza. Komanda sadrži broj taktova i stanje ulaza.

Približan oblik je:

```text
C <broj_taktova> #<bitovi_ulaza>
```

Simulator izvrši tražene taktove i vrati izlaze koji su se promenili.

### Zašto se simulacija ne pokreće svaki put

Ponovno pokretanje bi zahtevalo reprodukciju cele istorije ulaza posle svakog klika.

Živ proces nastavlja od trenutnog stanja. Zbog toga duge simulacije nemaju ograničenje na mali broj prethodnih koraka.

### Inkrementalni VCD

GHDL upisuje vremenske oblike u VCD fajl.

Backend pamti poslednju pročitanu poziciju i poslednju vrednost svakog signala. Pri sledećem koraku šalje samo nove promene.

To smanjuje količinu podataka između backenda i browsera.

### Pražnjenje VCD bafera

Poslednji deo VCD-a može kratko da ostane u baferu. Tada bi odgovor stigao pre poslednje ivice takta.

Generisani testbench zato menja pomoćni signal kroz niz veoma malih vremenskih koraka. Time primorava GHDL da upiše podatke.

Ti koraci se oduzimaju od poslednjeg poluperioda. Ukupno simulirano vreme ostaje tačno.

Poseban backend test proverava da poslednja ivica postoji posle jednog koraka.

### Prikaz FSM stanja

VCD ne daje uvek ime enumeracionog VHDL stanja u obliku pogodnom za prikaz.

Backend zato može da doda pomoćni celobrojni signal u simulacionu kopiju. Broj predstavlja poziciju vrednosti u enumeracionom tipu.

Logic analyzer zatim taj broj ponovo prikazuje kao ime stanja.

Ako instrumentovana kopija ne može da se kompajlira, koristi se obična kopija bez tog dodatka.

## Brzi engine

### GHDL sinteza

Backend pokreće:

```text
ghdl --synth --out=verilog <top>
```

Rezultat je Verilog netlista. Ona opisuje registre, žice, memorije i logičke operacije koje je GHDL izveo iz VHDL-a.

To nije isti tekst koji je korisnik napisao. To je niži opis sintetisanog hardvera.

### Prevod netliste

`server/fastsim.py` čita podskup Veriloga koji GHDL generiše u ovom toku.

Backend zatim:

1. poravna hijerarhiju modula;
2. spoji veze portova i alias signale;
3. pronađe registre i memorije;
4. odredi zavisnosti kombinacione logike;
5. pripremi široke vrednosti;
6. generiše JavaScript funkcije.

Model se pravi za trenutno učitani dizajn. Nije ručno napisan samo za primere iz repozitorijuma.

### Široke vrednosti

JavaScript bit-operacije rade sa 32-bitnim vrednostima. VHDL dizajn može da koristi šire brojače i magistrale.

Zato se šira vrednost deli na više 32-bitnih delova. Stanje se čuva u `Uint32Array` strukturama.

### Registri i memorija

Registarski blokovi prate ivice i događaje iz sintetisane netliste. Podržani su asinhroni reset, `falling_edge` i izvedeni taktovi pokriveni testovima.

Upis u memoriju primenjuje se posle računanja tekućeg koraka. Time se čuva očekivano neblokirajuće ponašanje.

### Kombinacione petlje

Kombinaciona logika se računa redosledom zavisnosti kada je to moguće.

Petlja se izvršava kroz više internih iteracija. Ako se stabilizuje, simulacija nastavlja. Ako ne može da se stabilizuje, engine prijavljuje oscilaciju.

### Događajna evaluacija

Kod velikog dizajna nije potrebno svaki put računati logiku čiji se ulazi nisu promenili.

Engine grupiše čvorove i prati koje grupe su aktivne. Neaktivne grupe se preskaču.

Testovi ekvivalencije pokreću i ovaj put kako bi se proverilo da optimizacija ne menja pinove.

### Izvršavanje u browseru

Generisani model šalje se Web Workeru.

Worker izvršava taktove u kratkim vremenskim isečcima. Glavna browser nit ostaje slobodna za interfejs.

Približno 30 puta u sekundi Worker šalje novo stanje ploče i promene signala.

Korisnik može da izabere realnu brzinu, maksimalnu brzinu ili sporiji prikaz.

## Dekodiranje LPRS1 ploče

Simulator daje nivoe na portovima. Korisniku su potrebne LED diode, displeji i tasteri.

Dekoder povezuje ta dva nivoa.

Za GHDL engine dekoder se nalazi u `server/board.py`. Brzi engine koristi `src/fast/decoder.ts`.

Oba razumeju:

- osam prekidača i osam LED dioda;
- smerne tastere, RESET i USER taster;
- tri svetla semafora;
- zajedničke linije matrice i displeja;
- active-low izlaze;
- pull-up ponašanje nepovezanih linija.

### Multipleks

Matrica i displeji ne prikazuju sve elemente u istom trenutku. Dizajn brzo bira red, boju ili cifru.

Dekoder pamti poslednje stanje svakog reda i cifre. Brzi engine dodatno meri koliko dugo je element bio aktivan u prikaznom kadru.

Taj odnos se koristi kao svetlina.

## Frontend

`src/useSimulator.ts` sakriva razliku između engine-a od ostatka React aplikacije.

Oba puta daju isti oblik `BoardState` podataka i isti `WaveStore` za signale.

Važna pravila su:

- samo jedan backend zahtev može da bude aktivan;
- svaka promena ulaza dobija najmanje jedan takt;
- promena engine-a vraća simulaciju na početak;
- stabilna ploča se ne crta ponovo samo zato što vreme napreduje.

`src/App.tsx` upravlja projektom i rasporedom. `src/board/Board.tsx` crta ploču. `src/wave/LogicAnalyzer.tsx` prikazuje signale.

## Logic analyzer

Signali se čuvaju kao niz promena. Vrednost se dodaje samo kada se signal promeni.

Analizator podržava:

- zoom i horizontalno pomeranje;
- praćenje kraja simulacije;
- markere A i B;
- binarni, heksadecimalni, unsigned i signed prikaz;
- skrivanje, pinovanje i promenu redosleda;
- CSV, VCD i replay testbench izvoz.

Brzi signal može da napravi više promena nego što browser treba da iscrta u jednom kadru. U tom slučaju prikazuje se oznaka čestih promena i završna vrednost.

Za potpun događajni zapis koristi se GHDL VCD.

## Granice sistema

Projekat nije zamena za kompletan Quartus tok.

Ne modeluje:

- kašnjenja fizičkih ruta;
- setup i hold uslove;
- timing closure;
- generisanje `.sof` fajla;
- analogna svojstva pinova;
- svaku Intel ili Altera primitivu;
- svaku VHDL konstrukciju u brzom engine-u.

GHDL engine služi za precizniju događajnu simulaciju. Brzi engine služi za interaktivan rad sa sintetisanim modelom.
