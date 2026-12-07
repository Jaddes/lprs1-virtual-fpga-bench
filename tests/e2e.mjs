// End-to-end test of the main bench flow against the real backend and GHDL.
// Requires `python dev.py` (or the API on :8000 and Vite on :4173) and Microsoft Edge or Chrome.
//   node tests/e2e.mjs [--shots docs/screenshots]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const URL = process.env.BENCH_URL ?? "http://127.0.0.1:4173/";
const shotsIndex = process.argv.indexOf("--shots");
const shotsDir = shotsIndex > 0 ? process.argv[shotsIndex + 1] : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const channel = process.env.BENCH_BROWSER ?? "msedge";
const browser = await chromium.launch({ channel });
const problems = [];
const results = [];
// Blob downloads leave a pending internal Playwright promise that rejects when the context closes.
process.on("unhandledRejection", (error) => {
  if (/Target page, context or browser has been closed/.test(String(error?.message))) return;
  console.error(error);
  process.exitCode = 1;
});

async function check(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message.split("\n").slice(0, 3).join(" ")}`);
    process.exitCode = 1;
  }
}

async function open(width, height) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(`${width}x${height} ${m.type()}: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`${width}x${height} pageerror: ${e.message}`));
  await page.goto(URL);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector(".status-pill.idle, .status-pill.ready", { timeout: 20_000 });
  return { page, context };
}

const cycle = async (page) => Number((await page.locator(".counters span").first().locator("b").textContent()).replace(/,/g, ""));
const ledOn = async (page, bit) => (await page.getByRole("img", { name: new RegExp(`^LED${bit} `) }).getAttribute("aria-label")).endsWith("uključena");
const compile = async (page) => {
  await page.getByRole("button", { name: /^\S* ?(Compile|Kompajliraj izmene)$/ }).click();
  await page.waitForSelector(".status-pill.ready", { timeout: 60_000 });
};

const { page, context } = await open(1440, 900);

await check("demo compiles through GHDL and resets to cycle 3", async () => {
  await compile(page);
  assert.equal(await cycle(page), 3);
  assert.match(await page.locator(".status-pill").textContent(), /Spremno/);
});

await check("switch SW7 drives LED7 and the red traffic light through simulation", async () => {
  assert.equal(await ledOn(page, 7), false);
  await page.getByRole("switch", { name: "Prekidač SW7" }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label^="LED7 "]')?.getAttribute("aria-label")?.endsWith("uključena"));
  assert.match(await page.getByRole("img", { name: /^Semafor/ }).getAttribute("aria-label"), /red/);
  assert.equal(await cycle(page), 4, "an input change advances exactly one cycle");
});

await check("holding UP counts while pressed (counter visible on LEDs)", async () => {
  const up = page.getByRole("button", { name: /Taster UP/ });
  await up.hover();
  await page.mouse.down();
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector(".status-pill.compiling"));
  await page.waitForTimeout(300);
  // demo: o_led = i_sw xor counter; SW7 still on -> bit0 reflects counter after one press cycle
  assert.equal(await ledOn(page, 0), true);
});

await check("step advances one cycle, 100-step advances 100", async () => {
  const before = await cycle(page);
  await page.getByRole("button", { name: "Jedan takt" }).click();
  await page.waitForFunction((b) => Number(document.querySelector(".counters b").textContent.replace(/,/g, "")) === b + 1, before);
  await page.getByRole("button", { name: "100 taktova" }).click();
  await page.waitForFunction((b) => Number(document.querySelector(".counters b").textContent.replace(/,/g, "")) === b + 101, before);
});

await check("run advances time, pause stops it", async () => {
  const before = await cycle(page);
  await page.getByRole("button", { name: /^Run/ }).click();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /^Pause/ }).click();
  await page.waitForTimeout(400);
  const paused = await cycle(page);
  assert.ok(paused > before + 50, `expected progress, ${before} -> ${paused}`);
  await page.waitForTimeout(600);
  assert.equal(await cycle(page), paused);
});

if (shotsDir) await page.screenshot({ path: `${shotsDir}/bench-1440x900.png` });

await check("analyzer zoom, fit and cursor work on long data", async () => {
  const axis = page.locator(".axis-canvas");
  await page.getByRole("button", { name: /Fit/ }).click();
  await page.getByRole("button", { name: "Približi" }).last().click();
  const box = await axis.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 60);
  await page.waitForFunction(() => /A \d/.test(document.querySelector(".readout.a").textContent));
  await page.keyboard.down("Shift");
  await page.mouse.click(box.x + box.width / 2 + 120, box.y + 60);
  await page.keyboard.up("Shift");
  assert.match(await page.locator(".readouts").textContent(), /Δ \d/);
});

await check("reset button clears the counter", async () => {
  await page.getByRole("switch", { name: "Prekidač SW7" }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await page.waitForTimeout(600);
  for (let bit = 0; bit < 8; bit += 1) assert.equal(await ledOn(page, bit), false, `LED${bit}`);
});

await check("stop restarts the simulation at t = 0", async () => {
  await page.getByRole("button", { name: "Stop" }).click();
  await page.waitForFunction(() => document.querySelector(".counters b").textContent === "3");
});

await check("waveform focus and reset layout", async () => {
  await page.getByRole("tab", { name: /Waveform/ }).click();
  assert.equal(await page.locator(".side-pane").count(), 0);
  await page.getByRole("button", { name: "Reset layout" }).click();
  assert.equal(await page.locator(".side-pane").count(), 1);
});

await check("7-segment example shows the switch value in hex", async () => {
  await page.getByRole("tab", { name: /Project/ }).click();
  await page.getByRole("button", { name: /7-segmentni heks/ }).click();
  await compile(page);
  for (const bit of [0, 1, 2, 3, 5]) await page.getByRole("switch", { name: `Prekidač SW${bit}` }).click();
  await page.getByRole("button", { name: "100 taktova" }).click();
  await page.waitForTimeout(800);
  // 0x2F: digit 0 = F (a,e,f,g), digit 1 = 2 (a,b,d,e,g)
  assert.equal(await page.getByRole("img", { name: /^Displej 0:/ }).getAttribute("aria-label"), "Displej 0: 10001110");
  assert.equal(await page.getByRole("img", { name: /^Displej 1:/ }).getAttribute("aria-label"), "Displej 1: 11011010");
});

if (shotsDir) await page.screenshot({ path: `${shotsDir}/seg7-example-1440x900.png` });

await check("VHDL error is reported with file:line and opens the source", async () => {
  await page.getByRole("tab", { name: /Source/ }).click();
  const editor = page.getByRole("textbox", { name: "Izvorni kod" });
  const text = await editor.inputValue();
  await editor.fill(text.replace("s_scan <= s_scan + 1;", "s_scan <= s_scan + ;"));
  await page.getByRole("button", { name: /Kompajliraj izmene/ }).click();
  await page.waitForSelector(".diag.error", { timeout: 60_000 });
  const location = await page.locator(".diag.error .loc").first().textContent();
  assert.match(location, /^seg7_hex\.vhd:\d+:\d+$/);
  await page.locator(".diag.error").first().click();
  assert.equal(await page.locator(".gutter .ln.error").count() > 0, true);
  if (shotsDir) await page.screenshot({ path: `${shotsDir}/compile-error-1440x900.png` });
  await editor.fill(text);
  await compile(page);
});

await check("FSM states appear by name in the analyzer", async () => {
  await page.getByRole("tab", { name: /Project/ }).click();
  await page.getByRole("button", { name: /FSM semafor/ }).click();
  await compile(page);
  // SW0 is still on from the previous test: the FSM must be in hazard (blinking) mode
  let row = page.locator(".label-row.fsm", { hasText: "s_state" });
  assert.match(await row.locator(".sig-value").textContent(), /HAZARD_(ON|OFF)/);
  await page.getByRole("switch", { name: "Prekidač SW0" }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: /Taster CENTER/ }).click();
  await page.waitForTimeout(500);
  row = page.locator(".label-row.fsm", { hasText: "s_state" });
  assert.match(await row.locator(".sig-name").textContent(), /^FSMs_state$/);
  assert.equal(await row.locator(".sig-value").textContent(), "RED_YELLOW", "one CENTER tap = one state step");
});

await check("board: focus on a part, double-click zoom, pin labels next to parts", async () => {
  const zoom = async () => Number((await page.locator(".zoom-readout").textContent()).replace("%", ""));
  await page.getByLabel("Fokus na deo ploče").selectOption({ label: "Prekidači" });
  await page.waitForTimeout(300);
  assert.ok((await zoom()) > 150, `fokus zoom ${await zoom()}`);
  const sw = page.getByRole("switch", { name: "Prekidač SW3" });
  const box = await sw.boundingBox();
  assert.ok(box && box.width > 40, "prekidač je uvećan");
  await page.getByLabel("Fokus na deo ploče").selectOption({ label: "Cela ploča" });
  await page.waitForTimeout(300);
  const before = await zoom();
  const svg = await page.locator(".board-svg").boundingBox();
  await page.mouse.dblclick(svg.x + svg.width * 0.2, svg.y + svg.height * 0.5);
  await page.waitForTimeout(300);
  assert.equal(await zoom(), Math.round(before * 2));
  await page.getByRole("button", { name: /Pinovi/ }).click();
  const tags = await page.locator(".pin-tags text").allTextContents();
  for (const pin of ["M3", "K1", "E1", "F1", "H13", "A8", "D8", "H8", "J12"]) assert.ok(tags.includes(pin), `nema oznake ${pin}`);
  await page.getByRole("button", { name: /Pinovi/ }).click();
  await page.getByRole("button", { name: /Reset view/ }).click();
});

const ledValue = async (target) => {
  let value = 0;
  for (let bit = 0; bit < 8; bit++) if (await ledOn(target, bit)) value |= 1 << bit;
  return value;
};

await check("fast engine runs a real 12 MHz / 2 Hz divider in real time", async () => {
  await page.getByRole("tab", { name: /Project/ }).click();
  await page.getByRole("button", { name: /Brojač 2 Hz/ }).click();
  await compile(page);
  assert.match(await page.locator(".status-pill").textContent(), /Brzi engine/);
  assert.equal(await page.getByLabel("Brzina simulacije").inputValue(), "1");
  const c0 = await cycle(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const t0 = Date.now();
  await page.waitForTimeout(2600);
  const shownSpeed = await page.locator(".counters span", { hasText: "Realno vreme" }).locator("b").textContent();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const elapsed = (Date.now() - t0) / 1000;
  await page.waitForTimeout(300);
  const c1 = await cycle(page);
  const ratio = (c1 - c0) / (12e6 * elapsed);
  assert.ok(ratio > 0.8 && ratio < 1.1, `odnos prema realnom vremenu ${ratio.toFixed(2)}`);
  assert.match(shownSpeed, /^(9\d|10\d)%$/, shownSpeed);
  const expected = Math.floor((c1 - 2) / 6_000_000) & 0xff;
  const value = await ledValue(page);
  assert.ok(value >= 4 && Math.abs(value - expected) <= 1, `LED ${value}, očekivano ~${expected} posle ${c1} taktova`);
});

await check("fast engine exports VCD and a replay testbench", async () => {
  const [vcd] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "VCD", exact: true }).click()]);
  const vcdText = await (await import("node:fs/promises")).readFile(await vcd.path(), "utf8");
  assert.match(vcdText, /\$enddefinitions \$end/);
  assert.match(vcdText, /\$var wire 8 \S+ o_led \$end/);
  const [tb] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Testbench", exact: true }).click()]);
  const tbText = await (await import("node:fs/promises")).readFile(await tb.path(), "utf8");
  assert.match(tbText, /entity lprs1_generated_tb/);
  assert.match(tbText, /LPRS_STEPS/);
});

await check("engine switch: the GHDL engine still runs the same design", async () => {
  await page.getByRole("tab", { name: /Project/ }).click();
  await page.locator("input[name=engine]").nth(1).check();
  await page.waitForFunction(() => !/Brzi engine/.test(document.querySelector(".status-pill")?.textContent ?? ""));
  await page.waitForFunction(() => document.querySelector(".counters b")?.textContent === "3");
  await page.getByRole("button", { name: "Jedan takt" }).click();
  await page.waitForFunction(() => document.querySelector(".counters b")?.textContent === "4");
  await page.locator("input[name=engine]").nth(0).check();
  await page.waitForFunction(() => /Brzi engine/.test(document.querySelector(".status-pill")?.textContent ?? ""));
  await page.waitForFunction(() => document.querySelector(".counters b")?.textContent === "3");
});

await context.close();

const small = await open(1280, 720);
await check("1280x720: all key controls are visible and do not overlap", async () => {
  await compile(small.page);
  const names = ["Prekidač SW7", "Prekidač SW0"];
  const boxes = [];
  for (const name of names) boxes.push(await small.page.getByRole("switch", { name }).boundingBox());
  for (const label of ["UP", "LEFT", "CENTER", "RIGHT", "DOWN", "RESET"]) boxes.push(await small.page.getByRole("button", { name: new RegExp(`Taster ${label} `) }).boundingBox());
  for (const b of boxes) assert.ok(b && b.y > 56 && b.y + b.height < 720 && b.x > 0 && b.x + b.width < 1280, JSON.stringify(b));
  for (const label of ["Run", "Compile"]) {
    const b = await small.page.getByRole("button", { name: new RegExp(label) }).first().boundingBox();
    assert.ok(b && b.x + b.width <= 1280);
  }
  const scrollWidth = await small.page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(scrollWidth <= 1280, `horizontal overflow ${scrollWidth}`);
});
if (shotsDir) await small.page.screenshot({ path: `${shotsDir}/bench-1280x720.png` });
await small.context.close();

await browser.close();
const consoleProblems = problems.filter((p) => !/favicon/.test(p));
results.push(consoleProblems.length ? `FAIL browser console: ${consoleProblems.join(" | ")}` : "PASS browser console has no errors or warnings");
if (consoleProblems.length) process.exitCode = 1;
console.log(results.join("\n"));
