# Izmene

## 2026-12-07 — Brzi engine: simulacija u realnom vremenu (12 MHz)

Commitovi: `f4264b5`, `150a718`, `34a2874`.

### Zašto

Postojeći engine pokreće živ GHDL proces i čita VCD koji GHDL piše. Tačan je, ali spor:
izmereno je 16 000–170 000 taktova u sekundi, a sam GHDL bez VCD-a oko 2 miliona
(≈ 17 % realnog vremena). Laboratorijski zadaci koriste prave delitelje takta — npr.
`automat` iz Lab 6 broji 6 000 000 taktova za jedan korak od 0,5 s — pa je na staroj
simulaciji jedan korak trajao minutima i studenti su morali da skraćuju brojače.
Zvanični MAX1000 simulator predmeta rešava to tako što simulira netlistu koju Quartus
sintetiše. Cilj je bio isto ponašanje („radi kao prava ploča“), bez gubitka GHDL
dijagnostika i bez izmišljenih rezultata.

### Šta je promenjeno

**Backend — `server/fastsim.py` (novo)**
- Posle GHDL analize pokreće se `ghdl --synth --out=verilog <top>`. GHDL od VHDL-a pravi
  registre, multipleksere, sabirače, komparatore i RAM/ROM — isti nivo kao Quartus pre fitovanja.
- Netlista se parsira, hijerarhija modula poravnava (žice portova se spajaju, pa takt
  podmodula postaje takt ploče), kombinaciona logika sortira topološki i prevodi u
  JavaScript funkciju koja izvršava jedan takt.
- Vrednosti do 32 bita su brojevi; šire (40/64-bitni brojači, memorija od 4096 bita) se dele
  na 32-bitne delove; stanje je u `Uint32Array` (bez alokacija u petlji).
- Registri se okidaju tačno na ivicama iz liste osetljivosti: asinhroni reset,
  `falling_edge`, izvedeni taktovi. RAM upisi su neblokirajući.
- Strukturne kombinacione petlje koje se u praksi ne aktiviraju (CPU iz Lab 8: adresa
  memorije preko multipleksera sa izlazom te memorije) računaju se iterativno, kao delta
  ciklusi; petlja koja stvarno osciluje prijavljuje grešku.
- Ako sinteza nije moguća (`wait for`, inout portovi, latch), konzola navodi razlog i
  koristi se GHDL engine.
- `server/session.py` šalje model uz odgovor na kompajliranje; `server/main.py` dobija
  POST rutu za replay testbench iz dnevnika ulaza brzog engine-a.

**Browser**
- `src/fast/engine.worker.ts`: Web Worker izvršava model takt po takt i drži korak sa
  stvarnim vremenom (ili izabranom brzinom: maksimalno, sporije 10×…100 000×). Svaka
  promena ulaza traje bar jedan takt, pa se ni kratak klik ne gubi.
- `src/fast/decoder.ts`: LPRS1 multipleks (7-seg, RGB matrica) sa stvarnom svetlinom po
  duty cycle-u; promene izlaza se sabiraju po vrednosti izlazne reči (4–6× brže).
- Talasni oblici: do 256 promena po signalu po kadru beleži se tačno; signal koji se menja
  češće dobija šrafiran segment „česte promene“ i tačnu vrednost na kraju kadra.
- UI: izbor engine-a (Project panel), izbor brzine u traci, prikaz procenta realnog vremena,
  VCD izvoz iz browsera, testbench izvoz za oba engine-a.
- Ispravljeno usput: lanac React ažuriranja pri 30 kadrova/s („Maximum update depth
  exceeded“), nepotrebno precrtavanje ploče, preklapanje elemenata u traci na 1280 px,
  stil radio dugmeta koji je nadjačavao `.form-grid input`.

**Primeri:** `examples/blink_divider` — pravi delitelj 12 MHz → 2 Hz, bez skraćivanja.

### Kako je provereno

- `tests/test_fastsim.py` (11 testova): isti nasumični niz ulaza ide kroz **oba** engine-a,
  a pinovi ploče se porede posle svakog takta — demo, svi primeri i namerno teški dizajni
  (široka i označena aritmetika, promenljiva pomeranja, množenje, RAM sa promenljivom
  adresom, izvedeni takt, `falling_edge`, hijerarhija sa generic-ima, kombinaciona petlja).
- Isto poređenje ručno nad 13 rešenih lab zadataka (Lab 3–8, uklj. CPU): nijedna razlika.
- `npm run test:backend` 28/28, `npm run test:e2e` 17/17 (nove provere: realno vreme sa
  pravim deliteljem, VCD/testbench izvoz, prebacivanje engine-a), typecheck, build,
  `test:sites` 4/4, smoke.

### Rezultat (ovaj računar)

| Dizajn | GHDL engine | Brzi engine |
|---|---|---|
| `automat` (Lab 6) | ~29 000 taktova/s | ~18,6 M taktova/s (~155 % realnog vremena, Node) |
| `blink_divider` | — | 165–226 % realnog vremena (Edge) |
| `lprs1_demo`, `seg7_hex` (izlazi se menjaju svakog takta) | ~16 000/s | 88–106 % realnog vremena |
| CPU iz Lab 8 | ~16 000/s | ~0,5 M taktova/s (~4 %) |

### Ograničenja

- Brzi engine simulira sintetisan hardver: nepotpuna lista osetljivosti ponaša se kao na
  FPGA, registri bez početne vrednosti kreću od 0 (GHDL engine pokazuje `U` do reseta).
- Signali koji se menjaju češće od 256 puta po kadru nisu zapamćeni ivicu po ivicu.
- Veliki dizajni (CPU iz Lab 8) su znatno sporiji od realnog vremena.
- E2e provera realnog vremena meri zidno vreme i može povremeno da padne na opterećenom računaru.
