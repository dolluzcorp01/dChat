// Screenshots for R1: the private chat review is gone.
//
//   node e2e/shots-r1.js        (or: npm run shots:r1)
//
// Same shape and same rules as shots.js: the same Chrome the smoke suite
// drives, the same stored staff session, the same three sizes, and
// everything that is not localhost refused at the door. Output goes to
// e2e/screens, which is gitignored, because a screenshot of a development
// machine holds real names and real rooms.
//
// IT DELETES NOTHING. Each file is written by name and overwrites the one
// before it. shots.js clears the folder first; this one does not, so the
// two can be run in either order without either wiping the other's work.
//
// WHY A REMOVAL NEEDS SCREENSHOTS AT ALL. Taking a tab out of a row of
// tabs is exactly the kind of change that measures correct and looks
// wrong: a gap where the fourth chip was, a panel that kept its width for
// a column that is no longer there, a chat whose message list starts
// higher than it used to because a banner was removed from above it. The
// states below are the ones with something to get wrong.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768-at-125", width: 1093, height: 518 },
];

const written = [];

async function shot(page, name) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    written.push(path.relative(path.join(__dirname, ".."), file).replace(/\\/g, "/"));
}

async function run() {
    fs.mkdirSync(OUT, { recursive: true });

    const browser = await chromium.launch({ channel: "chrome" });
    let trouble = null;

    try {
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });

            // The door. Localhost only, exactly as shots.js has it.
            await ctx.route("**/*", (route) => {
                const url = route.request().url();
                if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) || url.startsWith("data:")) {
                    return route.continue();
                }
                return route.abort();
            });

            const page = await ctx.newPage();

            // ── 1. The Command centre, where the fourth view used to be ──
            await page.goto(`${BASE}/command-centre`);
            await page.waitForSelector(".dz-chip", { timeout: 30000 });
            await page.waitForTimeout(1200);
            await shot(page, `r1-${size.tag}-1-command-centre-overview`);

            const chips = await page.$$eval(".dz-chip", (all) => all.map((c) => c.textContent.trim()));
            console.log(`  ${size.tag}: the views are ${chips.join(", ")}`);
            if (chips.length !== 3) {
                throw new Error(`${size.tag}: expected three views, found ${chips.length}: ${chips.join(", ")}`);
            }
            if (chips.some((c) => /review/i.test(c))) {
                throw new Error(`${size.tag}: a review view is still drawn`);
            }

            // The row of chips must not have been left looking odd by
            // losing one: they stay on a single line at every size.
            const row = await page.evaluate(() => {
                const all = [...document.querySelectorAll(".dz-chip")];
                const last = all[all.length - 1].getBoundingClientRect();
                const first = all[0].getBoundingClientRect();
                return {
                    firstLeft: Math.round(first.left),
                    lastRight: Math.round(last.right),
                    sameLine: Math.abs(first.top - last.top) < 2,
                    windowW: window.innerWidth,
                };
            });
            console.log(`  ${size.tag}: chips run ${row.firstLeft}..${row.lastRight} of ${row.windowW},`
                + ` on one line: ${row.sameLine}`);
            if (!row.sameLine) throw new Error(`${size.tag}: the view chips wrapped onto two lines`);

            // ── 2. The old address, typed in ─────────────────────────────
            await page.goto(`${BASE}/command-centre?view=review`);
            await page.waitForSelector(".dz-chip", { timeout: 30000 });
            await page.waitForTimeout(1000);
            await shot(page, `r1-${size.tag}-2-old-review-address`);

            const said = await page.evaluate(() => document.body.textContent);
            if (/private chat/i.test(said)) {
                throw new Error(`${size.tag}: the old address still says "private chat"`);
            }

            // ── 3. The audit log, which keeps the old rows ───────────────
            await page.goto(`${BASE}/command-centre?view=audit`);
            await page.waitForSelector(".dz-cc-filters", { timeout: 30000 });
            await page.waitForTimeout(1500);
            await shot(page, `r1-${size.tag}-3-audit-log-keeps-its-history`);

            // ── 4. The chat list, with no toast stack asking anything ────
            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-rail", { timeout: 30000 });
            await page.waitForTimeout(1500);
            await shot(page, `r1-${size.tag}-4-chats-no-banner`);

            const banners = await page.$$(".dz-rv-banner, .dz-rv-toast");
            if (banners.length) throw new Error(`${size.tag}: a review banner is still drawn`);

            // ── 5. A room open, which is where the banner used to sit ────
            const firstRoom = page.locator(".dz-room").first();
            if (await firstRoom.count()) {
                await firstRoom.click();
                await page.waitForTimeout(1500);
                await shot(page, `r1-${size.tag}-5-room-open-no-banner`);
                const inRoom = await page.$$(".dz-rv-banner");
                if (inRoom.length) throw new Error(`${size.tag}: a review banner is drawn inside a room`);
            } else {
                console.log(`  ${size.tag}: no room to open on this account, step 5 skipped out loud`);
            }

            await ctx.close();
        }
    } catch (e) {
        trouble = e;
    }

    await browser.close();

    console.log("\nWritten:");
    for (const f of written) console.log(`  ${f}`);
    if (trouble) {
        console.error(`\nFAILED: ${trouble.message}`);
        process.exitCode = 1;
    }
}

run().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
