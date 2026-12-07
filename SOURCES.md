# Acknowledgements and sources

Ovaj dokument razdvaja **primarne tehničke izvore**, **konceptualne reference** i **softverske zavisnosti** korišćene tokom razvoja projekta LPRS1 Virtual FPGA Bench.

## Primarni izvori za LPRS1 platformu

- Fotografija `docs/reference/lprs1-board-photo.jpg`, koju je napravio vlasnik repozitorijuma, korišćena je za geometriju, proporcije i raspored komponenti. Aplikacija je ne koristi kao teksturu niti je prikazuje korisniku.
- `LPRS1-FPGA_pins.pdf` je zvanična tabela pinova korišćena za proveru FPGA pin profila. PDF nije uključen u repozitorijum; prepisana mapa je u `README.md` i `server/board.py`.
- Materijali laboratorijskih vežbi, naročito Lab 5, korišćeni su za multipleksiranje sedmosegmentnih displeja, redosled cifara i podrazumevano pull-up ponašanje.
- Korisnikovi VHDL, QSF, QPF i SDC Quartus projekti korišćeni su kao realni testni slučajevi za učitavanje projekata i mapiranje portova po fizičkim pinovima.

## Napomena o RGB matrici

Tokom razvoja je zatražena zvanična dokumentacija koja bi jednoznačno opisala fizičku orijentaciju redova/kolona i vezu vrednosti selektora sa kanalima R/G/B. Takav dokument nije bio dostupan među dostavljenim i pregledanim materijalima.

Zbog toga su sledeće stavke eksplicitne pretpostavke trenutne implementacije:

- red 0 je gore, a kolona 0 levo;
- vrednosti selektora `00`, `01` i `10` tumače se kao R, G i B;
- vrednost `11` bira sedmosegmentne displeje, u skladu sa materijalom Lab 5;
- `o_n_col_or_7segm` je active-low, prema nazivu signala i zajedničkoj pin tabeli.

Pretpostavke su izolovane u `server/board.py` i mogu se promeniti kada zvanična šema ili dokumentacija matrice postane dostupna. Ovo ograničenje ne utiče na GHDL izvršavanje VHDL koda, već samo na vizuelno tumačenje multipleksiranih izlaza.

## Konceptualne reference

Ovaj repozitorijum nije Git fork navedenih projekata, ne čuva njihovu Git istoriju i ne sadrži ih kao vendored kod ili submodule. Projekti su korišćeni za poređenje arhitekture, funkcionalnosti i edukativnog UX-a:

- [fpga-sim](https://github.com/adamatieh007/fpga-sim), Adam Atieh — lokalna web-aplikacija koja povezuje editor, virtuelnu DE2-115 ploču, WebSocket backend, GHDL/Icarus i waveform prikaz. To je najbliža konceptualna referenca za tok browser ↔ simulator ↔ virtuelna ploča.
- [HDLBoard](https://github.com/rlangoy/HDLBoard), Richard Langøy — edukativni simulator sa realnim GHDL/Icarus izvršavanjem, interaktivnim pločama i waveform prikazom. Projekat je objavljen pod GPL-2.0 licencom.
- [fpga-board-sim](https://github.com/Machai-Kydoimos/fpga-board-sim) — referenca za interaktivne virtuelne FPGA ploče, GHDL/NVC simulaciju i širu podršku za definicije ploča.
- [Kmila](https://kmila.com.mx/en/demo) — referenca za objedinjeni editor, simulaciju, interaktivne talasne oblike i vizuelni runtime u pregledaču.

LPRS1 Virtual FPGA Bench je posebna implementacija usmerena na LPRS1 MAX1000 Shield, njen pin profil, RGB/7-segment multipleksiranje, semafor i tok laboratorijskih vežbi.

## Glavni alati i biblioteke

- [GHDL](https://github.com/ghdl/ghdl) — analiza, elaboracija i izvršavanje VHDL-a; pokreće se kao spoljašnji lokalni proces i nije uključen u repozitorijum.
- [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/) i [Vite](https://vite.dev/) — korisnički interfejs i build sistem.
- [FastAPI](https://fastapi.tiangolo.com/) i Uvicorn — lokalni Python HTTP/WebSocket backend.
- [Playwright](https://playwright.dev/) core — automatizovani browser E2E testovi sa lokalno instaliranim Edge/Chrome pregledačem.
- [Phosphor Icons](https://phosphoricons.com/) — UI ikone.

Zavisnosti se instaliraju preko npm/pip upravljača paketa i zadržavaju sopstvene licence. Njihove verzije su navedene u `package-lock.json`, `requirements.txt` i `requirements-dev.txt`.

## Licenca ovog projekta

Originalni kod i dokumentacija ovog repozitorijuma objavljeni su pod [MIT licencom](LICENSE). MIT licenca dozvoljava korišćenje, izmenu i distribuciju uz zadržavanje copyright i licencnog obaveštenja. Ne menja niti preuzima licence spoljašnjih alata i referentnih projekata navedenih iznad.
