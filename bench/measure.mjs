// Measures the real app in Chrome against a fake backend.
//   npm run measure                  everything
//   npm run measure -- typing live   only some parts
import { spawn, spawnSync } from "node:child_process";
import { chromium } from "playwright-core";
import {
  addDocument,
  connectLive,
  delay,
  people,
  PORT,
  sent,
  sessionCookie,
  startBackend,
} from "./fake-supabase.mjs";

const APP_PORT = 3999;
const APP = `http://localhost:${APP_PORT}`;
/** Roughly what one call to the live Supabase took on 2026-12-26. */
const DATABASE_DELAY = 600;

const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
};

/** The writing pane, before or after the editor has loaded. */
const TEXT = 'pre[aria-label="Markdown"], .cm-line';

const round = (value) => Math.round(value * 10) / 10;
const sorted = (values) => [...values].sort((a, b) => a - b);
const median = (values) => sorted(values)[Math.floor(values.length / 2)];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let browser;

async function openBrowser(person, screen = DESKTOP) {
  const context = await browser.newContext(screen);
  context.setDefaultTimeout(10_000);
  // The editor only draws the lines on screen, so ask it for the text. This is
  // how CodeMirror's own EditorView.findFromDOM works.
  await context.addInitScript(() => {
    window.getEditor = () =>
      document.querySelector(".cm-content")?.cmTile?.root?.view;
  });
  await context.routeWebSocket(/\/realtime\/v1\//, connectLive);
  await context.addCookies([sessionCookie(person)]);
  return { context, page: await context.newPage() };
}

async function openDocument(person, id) {
  const { context, page } = await openBrowser(person);
  await page.goto(`${APP}/editor/${id}`);
  await page.waitForFunction(() => window.getEditor()?.state.doc.length);
  // Give the live channel time to connect
  await pause(700);
  return { context, page };
}

/** Puts the cursor at a position, or at the first empty line after halfway. */
const placeCursor = (page, position) =>
  page.evaluate((wanted) => {
    const editor = window.getEditor();
    const text = editor.state.doc.toString();
    const at = wanted ?? text.indexOf("\n\n", text.length / 2);
    editor.dispatch({ selection: { anchor: at }, scrollIntoView: true });
    editor.focus();
  }, position);

async function slowDown(context, page, { cpu, network }) {
  const devtools = await context.newCDPSession(page);
  await devtools.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  if (network) {
    await devtools.send("Network.enable");
    await devtools.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
  }
}

/**
 * Time until a page shows its content, and until a document can be edited.
 * Also how much JavaScript that took in total.
 */
async function load() {
  delay.database = DATABASE_DELAY;
  const pages = {
    dashboard: ["/dashboard", "h3", "h3"],
    "editor, 10 KB": [`/editor/${addDocument(10_000)}`, TEXT, ".cm-line"],
    "editor, 100 KB": [`/editor/${addDocument(100_000)}`, TEXT, ".cm-line"],
  };
  const rows = [];
  // Phone runs are slow, and vary very little
  for (const [device, runs] of [
    ["desktop", 3],
    ["slow phone", 1],
  ]) {
    for (const [name, [path, shown, ready]] of Object.entries(pages)) {
      const times = { shown: [], ready: [] };
      let script = 0;
      for (let run = 0; run < runs; run++) {
        const phone = device === "slow phone";
        const { context, page } = await openBrowser(
          people[0],
          phone ? PHONE : DESKTOP,
        );
        if (phone) await slowDown(context, page, { cpu: 4, network: true });
        await page.addInitScript((wanted) => {
          window.times = {};
          const timer = setInterval(() => {
            for (const [name, selector] of Object.entries(wanted)) {
              if (document.querySelector(selector)) {
                window.times[name] ??= performance.now();
              }
            }
            if (window.times.ready) clearInterval(timer);
          }, 5);
        }, { shown, ready });
        await page.goto(APP + path, { waitUntil: "commit" });
        await page.waitForFunction(() => window.times?.ready);
        const measured = await page.evaluate(() => window.times);
        times.shown.push(measured.shown);
        times.ready.push(measured.ready);
        script = await page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .filter((entry) => entry.name.includes(".js"))
            .reduce((total, entry) => total + entry.encodedBodySize, 0),
        );
        await context.close();
      }
      rows.push({
        device,
        page: name,
        "shown after (ms)": Math.round(median(times.shown)),
        "ready after (ms)": Math.round(median(times.ready)),
        "JavaScript (KB)": Math.round(script / 1024),
      });
    }
  }
  delay.database = 0;
  return rows;
}

/** Time from pressing a key to the screen being updated. */
async function typing() {
  const rows = [];
  for (const [device, cpu, sizes] of [
    ["desktop", 1, [10, 100, 200]],
    ["slow phone", 4, [10, 100]],
  ]) {
    for (const size of sizes) {
      const { context, page } = await openDocument(
        people[0],
        addDocument(size * 1000),
      );
      await slowDown(context, page, { cpu });
      await placeCursor(page);
      await page.evaluate(() => {
        window.delays = [];
        const afterPaint = (callback) =>
          requestAnimationFrame(() => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = callback;
            port2.postMessage(null);
          });
        document.addEventListener(
          "keydown",
          ({ timeStamp }) =>
            afterPaint(() => window.delays.push(performance.now() - timeStamp)),
          true,
        );
      });
      Object.assign(sent, { messages: 0, bytes: 0 });
      for (let count = 1; count <= 14; count++) {
        await page.keyboard.press("x");
        await page.waitForFunction((n) => window.delays.length >= n, count);
      }
      await pause(200);
      // The first keys include one-off setup work
      const delays = (await page.evaluate(() => window.delays)).slice(2);
      rows.push({
        device,
        "document (KB)": size,
        "typical delay (ms)": round(median(delays)),
        "worst delay (ms)": round(Math.max(...delays)),
        "sent per key (KB)": round(sent.bytes / 14 / 1024),
      });
      await context.close();
    }
  }
  return rows;
}

/** Time for an edit to show on someone else's screen, with no network delay. */
async function live() {
  const rows = [];
  for (const size of [10, 100]) {
    const id = addDocument(size * 1000);
    const writer = await openDocument(people[0], id);
    const reader = await openDocument(people[1], id);
    await writer.page.evaluate(() => {
      window.typedAt = [];
      document.addEventListener(
        "keydown",
        () => window.typedAt.push(performance.timeOrigin + performance.now()),
        true,
      );
    });
    await reader.page.evaluate(() => {
      window.seenAt = [];
      const length = () => window.getEditor().state.doc.length;
      let last = length();
      const check = () => {
        if (length() !== last) {
          last = length();
          window.seenAt.push(performance.timeOrigin + performance.now());
        }
        requestAnimationFrame(check);
      };
      check();
    });
    await placeCursor(writer.page);
    for (let count = 1; count <= 12; count++) {
      await writer.page.keyboard.press("x");
      await reader.page.waitForFunction(
        (n) => window.seenAt.length >= n,
        count,
      );
      await pause(30);
    }
    const typedAt = await writer.page.evaluate(() => window.typedAt);
    const seenAt = await reader.page.evaluate(() => window.seenAt);
    const delays = typedAt.map((time, i) => seenAt[i] - time).slice(1);
    rows.push({
      "document (KB)": size,
      "typical delay (ms)": round(median(delays)),
      "worst delay (ms)": round(Math.max(...delays)),
    });
    await writer.context.close();
    await reader.context.close();
  }
  return rows;
}

/** Two people type in different places at once. Does all of it survive? */
async function together() {
  delay.live = 40;
  const id = addDocument("START\n\nmiddle\n\nEND");
  const first = await openDocument(people[0], id);
  const second = await openDocument(people[1], id);
  await placeCursor(first.page, "START".length);
  await placeCursor(second.page, "START\n\nmiddle\n\nEND".length);
  await Promise.all([
    first.page.keyboard.type("1".repeat(50), { delay: 100 }),
    second.page.keyboard.type("2".repeat(50), { delay: 100 }),
  ]);
  await pause(1500);
  const texts = await Promise.all(
    [first, second].map(({ page }) =>
      page.evaluate(() => window.getEditor().state.doc.toString()),
    ),
  );
  delay.live = 0;
  await first.context.close();
  await second.context.close();
  const count = (text, letter) => text.split(letter).length - 1;
  return texts.map((text, i) => ({
    "on the screen of": `person ${i + 1}`,
    "person 1's 50 letters": count(text, "1"),
    "person 2's 50 letters": count(text, "2"),
    "screens match": texts[0] === texts[1],
  }));
}

/** Taps low on the page. The keyboard then takes the bottom of the screen. */
async function isCursorCovered(page) {
  const { width, height } = page.viewportSize();
  await page.touchscreen.tap(100, height - 30);
  await pause(300);
  const heightLeft = Math.round(height * 0.6);
  await page.setViewportSize({ width, height: heightLeft });
  await pause(500);
  const cursorBottom = await page.evaluate(() => {
    const { focusNode } = getSelection();
    const element = focusNode.closest ? focusNode : focusNode.parentElement;
    return element.closest(".cm-line").getBoundingClientRect().bottom;
  });
  await page.setViewportSize({ width, height });
  return cursorBottom > heightLeft;
}

/** Things that make a page hard to use on a phone. Everything should be 0. */
async function phone() {
  const id = addDocument(4000);
  const rows = [];
  for (const [width, height] of [
    [390, 844],
    [320, 568],
  ]) {
    const { context, page } = await openBrowser(people[0], {
      ...PHONE,
      viewport: { width, height },
    });
    const check = async (name) => {
      await pause(300);
      const problems = await page.evaluate(() => {
        const isShown = (element) =>
          element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        const all = (selector) => [...document.querySelectorAll(selector)];
        const buttons = all("button");
        const fields = all("input:not([type=checkbox]), select, .cm-content");
        const box = (element) => element.getBoundingClientRect();
        const isCutOff = (element) =>
          box(element).left < 0 ||
          box(element).right > innerWidth ||
          // Code and tables can be scrolled sideways, other text can't
          (element.matches(".prose > :is(p, h1, h2)") &&
            element.scrollWidth > element.clientWidth);
        return {
          "invisible buttons": buttons.filter(
            (button) => !isShown(button) || !isShown(button.parentElement),
          ).length,
          "cut off": [...buttons, ...fields, ...all(".prose > *")].filter(
            (element) => isShown(element) && isCutOff(element),
          ).length,
          // Smaller ones are easy to miss with a finger
          "buttons under 40 px": buttons.filter(
            (button) =>
              isShown(button) &&
              Math.min(box(button).width, box(button).height) < 40,
          ).length,
          // iPhones zoom in on these when they are tapped
          "fields under 16 px": fields.filter(
            (field) =>
              isShown(field) && parseFloat(getComputedStyle(field).fontSize) < 16,
          ).length,
          "sideways scroll (px)":
            document.documentElement.scrollWidth - innerWidth,
        };
      });
      rows.push({ screen: `${width} px`, page: name, ...problems });
    };
    await page.goto(`${APP}/dashboard`);
    await page.waitForSelector("h3");
    await check("dashboard");
    await page.goto(`${APP}/editor/${id}`);
    await page.waitForSelector(".cm-line");
    await check("editor, write");
    rows.at(-1)["cursor behind keyboard"] = await isCursorCovered(page);
    const preview = page.getByRole("button", { name: "Preview" });
    if (await preview.count()) {
      await preview.click();
      await check("editor, preview");
    }
    await page.getByTitle("Share Document").click();
    await check("share");
    await context.close();
  }
  return rows;
}

const parts = { load, typing, live, together, phone };
const chosen = process.argv.slice(2);
const unknown = chosen.filter((name) => !parts[name]);
if (unknown.length) {
  console.error(`Unknown: ${unknown}. Use ${Object.keys(parts).join(", ")}.`);
  process.exit(1);
}

const env = {
  ...process.env,
  MEASURE: "1",
  NEXT_PUBLIC_SUPABASE_URL: `http://localhost:${PORT}`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "not-a-real-key",
};
const next = ["node_modules/next/dist/bin/next"];
const build = spawnSync(process.execPath, [...next, "build"], {
  env,
  encoding: "utf8",
});
if (build.status !== 0) {
  console.error(build.stdout, build.stderr);
  process.exit(1);
}

const backend = await startBackend();
const app = spawn(process.execPath, [...next, "start", "-p", `${APP_PORT}`], {
  env,
  stdio: ["ignore", "ignore", "inherit"],
});
try {
  for (let tries = 0; ; tries++) {
    if (app.exitCode !== null) throw new Error("The app didn't start");
    if (await fetch(`${APP}/login`).catch(() => null)) break;
    if (tries > 100) throw new Error("The app took too long to start");
    await pause(100);
  }
  browser = await chromium.launch({
    channel: "chrome",
    // Nothing outside this computer can be reached
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
  });
  for (const name of chosen.length ? chosen : Object.keys(parts)) {
    console.log(`\n${name}`);
    console.table(await parts[name]());
  }
} finally {
  await browser?.close();
  app.kill();
  backend.close();
  backend.closeAllConnections();
}
