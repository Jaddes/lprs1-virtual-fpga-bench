# Dnevnik većih izmena

Ovaj dokument ne navodi svaki commit. Beleži promene kod kojih je važno objasniti problem, odluku i način provere.

Kompletna istorija dostupna je kroz `git log`.

## 7. decembar 2026: brži Lab 8 CPU

### Problem

CPU iz Lab 8 radio je oko 0,5 miliona taktova u sekundi u brzom engine-u. To je približno četiri odsto takta ploče.

Glavni uzrok bila je memorija podataka od 256 × 16 bita. Zbog načina inicijalizacije, GHDL ju je sintetisao kao veliki skup registara i kombinacione logike.

Engine je zatim računao oko 1.500 čvorova u svakom taktu. To se dešavalo čak i kada se većina ulaza nije menjala.

### Izmena

Za velike dizajne uvedena je događajna evaluacija u `server/fastsim.py`.

Kombinacioni čvor se ponovo računa tek kada se promeni neki od njegovih ulaza. Grupe bez promena se preskaču. Mali dizajni i dalje koriste jednostavniji put, jer je za njih brži.

### Provera

Svi testovi ekvivalencije sa GHDL-om ponovljeni su i sa prinudno uključenom događajnom evaluacijom.

Isti pristup je tokom razvoja ručno proveren nad laboratorijskim projektima od Lab 3 do Lab 8. Ti projekti nisu deo javnog repozitorijuma.

### Rezultat

Kada program CPU-a završi i procesor ostane u petlji, brzina raste na približno 11,5 miliona taktova u sekundi. Sa snimanjem talasnih oblika izmereno je oko osam miliona.

Dobitak zavisi od aktivnosti dizajna. Dok CPU aktivno izvršava instrukcije, veći deo logike se menja i brzina je manja.

Commit: `c65ce91`

## 7. decembar 2026: fokus i pregled pinova

### Problem

Oznake pinova bile su grupisane u nekoliko dugačkih nizova. Teško se videlo koji pin pripada konkretnom prekidaču, LED diodi ili tasteru.

Ploča je mogla da se uveća, ali nije postojao brz način da se prikaže tačno određeni deo.

### Izmena

Svaki element je dobio sopstvenu oznaku pina. Oznake se nalaze uz prekidače, LED diode, tastere, semafor i kolone matrice.

Dodat je zoom ka pokazivaču, uvećavanje dvostrukim klikom i meni za fokus. Fokus može da prikaže displeje, matricu, MAX1000 modul, prekidače, tastere ili semafor.

### Provera

Browser test proverava da fokus uvećava izabrani deo i da element ostaje interaktivan. Proverava i očekivane oznake pinova.

Commit: `639eaa5`

## 7. decembar 2026: brzi engine na 12 MHz

Povezani commitovi: `f4264b5`, `150a718`, `34a2874` i `fd8cf95`.

### Problem

GHDL engine sa VCD zapisom izvršavao je između približno 16.000 i 170.000 taktova u sekundi, u zavisnosti od dizajna.

Laboratorijski zadaci koriste delitelje takta. Na primer, promena na pola sekunde pri 12 MHz zahteva šest miliona taktova. Takav zadatak nije bio dovoljno interaktivan u preciznom engine-u.

### Odluka

GHDL je zadržan kao precizan put. Dodat je drugi engine za interaktivan rad.

Posle uspešne GHDL analize, backend pokreće `ghdl --synth`. Dobijena Verilog netlista prevodi se u JavaScript model. Model se zatim izvršava u Web Workeru.

Ako sinteza ne uspe, aplikacija ostaje na GHDL engine-u.

### Backend

Novi `server/fastsim.py` radi sledeće:

1. parsira netlistu koju generiše GHDL;
2. poravnava hijerarhiju modula;
3. priprema registre, memorije i kombinacionu logiku;
4. deli široke vrednosti na delove pogodne za JavaScript;
5. generiše model koji izvršava taktove;
6. prijavljuje nepodržanu ili oscilujuću konstrukciju.

### Browser

`src/fast/engine.worker.ts` izvršava model van glavne niti. Korisnik može da izabere realnu brzinu, maksimalnu brzinu ili sporiji prikaz.

`src/fast/decoder.ts` tumači multipleks ploče i meri duty cycle. Zbog toga svetlina LED dioda, segmenata i tačaka matrice odgovara vremenu tokom kog su aktivni.

### Provera

`tests/test_fastsim.py` pokreće isti dizajn i isti niz ulaza kroz oba engine-a. Posle relevantnih taktova porede se svi izlazni pinovi ploče.

Testovi pokrivaju primere iz repozitorijuma i ciljane konstrukcije kao što su:

- široka i signed aritmetika;
- promenljivo pomeranje i množenje;
- RAM sa promenljivom adresom;
- izvedeni takt i `falling_edge`;
- hijerarhija sa generic parametrima;
- kombinacione petlje.

### Izmerena brzina

Merenja su napravljena na razvojnom računaru. Služe kao orijentacija, a ne kao univerzalna garancija.

| Dizajn | GHDL engine | Brzi engine |
| --- | --- | --- |
| `automat`, Lab 6 | oko 29.000 taktova/s | oko 18,6 miliona taktova/s u Node testu |
| `blink_divider` | nije posebno meren | 165 do 226 odsto realnog vremena u Edge-u |
| `lprs1_demo` i `seg7_hex` | oko 16.000 taktova/s | 88 do 106 odsto realnog vremena |
| CPU iz Lab 8, pre kasnije optimizacije | oko 16.000 taktova/s | oko 0,5 miliona taktova/s |

### Ograničenja

Brzi engine izvršava sintetisan hardver. Ne predstavlja svaki detalj događajne VHDL simulacije.

Registri bez početne vrednosti kreću od nule u brzom engine-u. GHDL može da ih prikaže kao `U` do reseta.

Signali sa veoma mnogo promena mogu da budu sažeti u browser prikazu. Za potpun događajni zapis koristi se GHDL VCD.

Merenje realnog vremena zavisi od računara i trenutnog opterećenja.
