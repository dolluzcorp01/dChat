// Screenshots for R3: the Escalations page with the form on the left and
// the shape picker on it, and the composer's countdown.
//
//   node e2e/shots-r3.js        (or: npm run shots:r3)
//
// Same rules as the other shots scripts: the same Chrome the smoke suite
// drives, the stored sessions, everything that is not localhost refused at
// the door, and output into e2e/screens, which is gitignored.
//
// NOTHING IS RAISED BY THIS SCRIPT. It fills the form, photographs it, and
// photographs the confirm, but never presses the last button. A screenshot
// run must not leave escalations behind or send anybody an email.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";
const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768-at-125", width: 1093, height: 518 },
];

const written = [];

async function shot(page, name, opts = {}) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file, ...opts });
    written.push(path.relative(path.join(__dirname, ".."), file).replace(/\\/g, "/"));
}

const onlyLocal = (ctx) => ctx.route("**/*", (route) => {
    const url = route.request().url();
    if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url)
        || url.startsWith("data:") || url.startsWith("file:")) {
        return route.continue();
    }
    return route.abort();
});

async function openForm(page) {
    await page.goto(`${BASE}/escalations`);
    await page.waitForSelector(".dz-esc-layout", { timeout: 30000 });
    // The form is open with the page now: there is nothing to click.
    await page.waitForSelector("#dz-esc-what", { timeout: 15000 });
    await page.waitForTimeout(600);
    await pickTeam(page);
}

// The account these shots run as is in more than one team, so the form
// shows the dropdown and waits, which is correct and is also why the
// first version of this script sat on a disabled button for 30 seconds.
// Somebody in a single team sees the name in plain words instead and
// there is nothing to pick.
async function pickTeam(page) {
    const dd = await page.locator("#dz-esc-team").count();
    if (!dd) {
        const one = await page.locator(".dz-esc-one-team-name").first().innerText()
            .catch(() => null);
        console.log(`  team: ${one ? one.trim() : "none offered"}`);
        return;
    }
    await page.locator("#dz-esc-team").click();
    await page.waitForSelector(".dz-drop-list [role=option]", { timeout: 10000 });
    const options = page.locator(".dz-drop-list [role=option]");
    // The first is the "Pick a team" placeholder.
    const n = await options.count();
    const target = options.nth(n > 1 ? 1 : 0);
    const name = (await target.innerText()).trim();
    await target.click();
    await page.waitForTimeout(500);
    console.log(`  team picked: ${name}`);
}

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ channel: "chrome" });
    let trouble = null;

    try {
        // ── The page, form left and list right, at the three sizes ─────
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/escalations`);
            await page.waitForSelector(".dz-esc-layout", { timeout: 30000 });
            await page.waitForTimeout(900);

            // The form has to be the LEFT column now. Measured rather
            // than eyeballed, because "it looked right in the picture" is
            // how a layout ships the wrong way round at one width.
            const sides = await page.evaluate(() => {
                const f = document.querySelector(".dz-esc-side");
                const l = document.querySelector(".dz-esc-main");
                if (!f || !l) return null;
                return {
                    form: Math.round(f.getBoundingClientRect().left),
                    list: Math.round(l.getBoundingClientRect().left),
                    stacked: f.getBoundingClientRect().left === l.getBoundingClientRect().left,
                };
            });
            console.log(`  ${size.tag}: form at ${sides.form}, list at ${sides.list}`
                + (sides.stacked ? " (stacked, one column)" : ""));
            if (!sides.stacked && sides.form >= sides.list) {
                throw new Error(`${size.tag}: the form is not on the left`);
            }

            await shot(page, `r3-${size.tag}-1-page-form-left`);
            await ctx.close();
        }

        // ── The form, in each of its three shapes ──────────────────────
        {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: 1920, height: 960 },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await openForm(page);
            await page.fill("#dz-esc-what", "The weekly report did not arrive and the client is waiting.");
            await page.waitForTimeout(300);
            await shot(page, "r3-1920x1080-2-form-team", { clip: await cardBox(page) });

            await page.click(".dz-esc-side button:has-text('Everyone')");
            await page.waitForTimeout(300);
            await shot(page, "r3-1920x1080-3-form-everyone", { clip: await cardBox(page) });

            await page.click(".dz-esc-side button:has-text('Named people')");
            await page.waitForTimeout(900);
            const people = await page.$$eval(".dz-esc-person", (n) => n.length);
            console.log(`  people offered by the picker: ${people}`);
            await shot(page, "r3-1920x1080-4-form-named-people", { clip: await cardBox(page) });

            // The confirm. Filled and opened, never sent.
            await page.click(".dz-esc-side button:has-text('This team')");
            await page.waitForTimeout(300);
            await page.click(".dz-esc-side button:has-text('Raise escalation')");
            await page.waitForSelector(".dz-esc-confirm", { timeout: 10000 });
            await page.waitForTimeout(400);
            await shot(page, "r3-1920x1080-5-confirm", { clip: await cardBox(page) });

            // Backed out, so nothing is raised even if the tab lingers.
            await page.click("button:has-text('Back')");
            await ctx.close();
        }

        // ── The composer: quiet, counting down, and over the limit ─────
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-room", { timeout: 30000 });
            await page.click(".dz-room");
            await page.waitForSelector(".dz-composer textarea", { timeout: 20000 });

            const limit = await page.request.get(`${API}/api/v1/login/me`)
                .then(async (r) => (await r.json()).messageMaxChars);

            const box = page.locator(".dz-composer textarea").first();

            await box.fill("Nothing to see here yet.");
            await page.waitForTimeout(400);
            await shot(page, `r3-${size.tag}-6-composer-quiet`, { clip: await composerBox(page) });

            await box.fill("a".repeat(limit - 42));
            await page.waitForTimeout(400);
            const counting = await page.$eval(".dz-composer-count", (e) => e.textContent.trim())
                .catch(() => "(no counter)");
            console.log(`  ${size.tag}: ${counting}`);
            await shot(page, `r3-${size.tag}-7-composer-counting`, { clip: await composerBox(page) });

            await box.fill("a".repeat(limit + 2500));
            await page.waitForTimeout(400);
            const warned = await page.$eval(".dz-composer-warn", (e) => e.textContent.replace(/\s+/g, " ").trim())
                .catch(() => "(no warning)");
            console.log(`  ${size.tag}: ${warned}`);
            await shot(page, `r3-${size.tag}-8-composer-over`, { clip: await composerBox(page) });

            // Emptied, so nothing is left typed in a real room.
            await box.fill("");
            await page.waitForTimeout(200);
            await ctx.close();
        }
    } catch (e) {
        trouble = e;
    } finally {
        await browser.close();
    }

    console.log("\nWritten:");
    for (const f of written) console.log(`  ${f}`);
    if (trouble) {
        console.log(`\nFAILED: ${trouble.message}`);
        process.exitCode = 1;
    }
}

// The card, with a margin, so the shot is the thing being shown rather
// than a whole screen with a small form somewhere on the left.
async function cardBox(page) {
    const b = await page.$eval(".dz-esc-side", (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    const pad = 16;
    return {
        x: Math.max(0, b.x - pad),
        y: Math.max(0, b.y - pad),
        width: b.width + pad * 2,
        height: b.height + pad * 2,
    };
}

async function composerBox(page) {
    const b = await page.$eval(".dz-composer", (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    const pad = 12;
    return {
        x: Math.max(0, b.x - pad),
        y: Math.max(0, b.y - pad),
        width: b.width + pad * 2,
        height: b.height + pad * 2,
    };
}

run();
