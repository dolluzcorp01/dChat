// Screenshots for R2: escalations out of the chats, the rail reordered,
// and the audit log made to fit.
//
//   node e2e/shots-r2.js        (or: npm run shots:r2)
//
// Same shape and same rules as shots.js: the same Chrome the smoke suite
// drives, the same stored staff session, the same three sizes, and
// everything that is not localhost refused at the door. Output goes to
// e2e/screens, which is gitignored, because a screenshot of a development
// machine holds real names and real rooms.
//
// IT DELETES NOTHING. Each file is written by name and overwrites the one
// before it.
//
// THE STATES THAT MATTER HERE. A removal leaves a shape behind: the
// composer had two buttons and now has one, the hover toolbar had five
// icons and now has four, the chip row had four chips and now has three.
// Each of those is a thing that can end up with a gap in it, and the
// hover toolbar in particular only exists while the pointer is on a
// message, so it is the one state a person testing by hand is most
// likely to miss.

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

            await ctx.route("**/*", (route) => {
                const url = route.request().url();
                if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) || url.startsWith("data:")) {
                    return route.continue();
                }
                return route.abort();
            });

            const page = await ctx.newPage();

            // ── 1. The rail and the chip row, at rest ───────────────────
            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-rail", { timeout: 30000 });
            await page.waitForTimeout(1500);
            await shot(page, `r2-${size.tag}-1-rail-and-chips`);

            const rail = await page.evaluate(() =>
                [...document.querySelectorAll('nav[aria-label="Main"] .dz-rail-link')]
                    .map((el) => el.textContent.trim().replace(/\s+/g, " ")
                        .replace(/^\d+/, "").split(",")[0].trim()));
            console.log(`  ${size.tag}: rail is ${rail.slice(0, rail.lastIndexOf("Command centre") + 1).join(", ")}`);

            const chips = await page.$$eval(".dz-list .dz-chip",
                (all) => all.map((c) => c.textContent.trim()));
            console.log(`  ${size.tag}: chips are ${chips.join(", ")}`);
            if (chips.some((c) => /Escalated/i.test(c))) {
                throw new Error(`${size.tag}: the Escalated chip is still drawn`);
            }

            // The rail must not have gained a scrollbar by being reordered.
            const scrolls = await page.evaluate(() => {
                const list = document.querySelector(".dz-rail-links");
                return list.scrollHeight > list.clientHeight + 1
                    || list.scrollWidth > list.clientWidth + 1;
            });
            if (scrolls) throw new Error(`${size.tag}: the rail scrolls`);

            // ── 2. A room open: the composer, with Send and no Escalate ──
            const room = page.locator(".dz-room").first();
            if (await room.count()) {
                await room.click();
                await page.waitForTimeout(1800);
                await shot(page, `r2-${size.tag}-2-room-open-composer`);

                const escalate = await page.$$('button:has-text("Escalate")');
                if (escalate.length) throw new Error(`${size.tag}: Escalate is still in the composer`);

                // ── 3. HOVERED. The one state that only exists while the
                //     pointer is on a message, and the one a hand test
                //     misses. ───────────────────────────────────────────
                // NOT just the first message: a deleted one draws no
                // toolbar at all, so hovering it photographs nothing and
                // the shot silently proves nothing. The first one with a
                // body is the one with a toolbar to look at.
                const message = page.locator(".dz-message")
                    .filter({ hasNot: page.locator(".dz-message-gone") })
                    .first();
                if (await message.count()) {
                    await message.scrollIntoViewIfNeeded();
                    await message.locator(".dz-message-main").hover();
                    await page.waitForTimeout(700);
                    await shot(page, `r2-${size.tag}-3-message-hovered-toolbar`);

                    // Read off the hovered row alone, not off every row
                    // on the screen, so the list is the toolbar and not
                    // eleven copies of it.
                    const onToolbar = await message.evaluate((el) =>
                        [...el.querySelectorAll("button")]
                            .map((b) => (b.getAttribute("title") || b.textContent || "").trim())
                            .filter(Boolean));
                    console.log(`  ${size.tag}: the hover toolbar is ${onToolbar.join(" | ")}`);
                    if (!onToolbar.length) {
                        throw new Error(`${size.tag}: nothing was hovered, so the shot proves nothing`);
                    }
                    if (onToolbar.some((t) => /escalate/i.test(t))) {
                        throw new Error(`${size.tag}: Escalate is still on the hover toolbar`);
                    }
                } else {
                    console.log(`  ${size.tag}: no message to hover, step 3 skipped out loud`);
                }
            } else {
                console.log(`  ${size.tag}: no room to open, steps 2 and 3 skipped out loud`);
            }

            // ── 4. The Escalations page, closed and then with the form ──
            await page.goto(`${BASE}/escalations`);
            await page.waitForSelector(".dz-esc-layout", { timeout: 30000 });
            await page.waitForTimeout(1200);
            await shot(page, `r2-${size.tag}-4-escalations-card`);

            const raise = page.getByRole("button", { name: /Raise an escalation/i }).first();
            if (await raise.count()) {
                await raise.click();
                await page.waitForTimeout(800);
                await shot(page, `r2-${size.tag}-5-escalations-form-open`);
            }

            // ── 6. The audit log, which had to be made to fit ───────────
            await page.goto(`${BASE}/command-centre?view=audit`);
            await page.waitForSelector(".dz-cc-table", { timeout: 30000 });
            await page.waitForTimeout(1500);
            await shot(page, `r2-${size.tag}-6-audit-log-fits`);

            const table = await page.evaluate(() => {
                const wrap = document.querySelector(".dz-cc-tablewrap");
                const heads = [...document.querySelectorAll(".dz-cc-table thead th")];
                return {
                    over: wrap.scrollWidth - wrap.clientWidth,
                    columns: heads.map((th) => th.textContent.trim()),
                    lastRight: Math.round(heads[heads.length - 1].getBoundingClientRect().right),
                    wrapRight: Math.round(wrap.getBoundingClientRect().right),
                };
            });
            console.log(`  ${size.tag}: audit table overflows by ${table.over}px,`
                + ` columns ${table.columns.join("/")},`
                + ` last ends at ${table.lastRight} inside a panel ending at ${table.wrapRight}`);
            if (table.over > 1) throw new Error(`${size.tag}: the audit table overflows by ${table.over}px`);
            if (table.columns.length !== 7) {
                throw new Error(`${size.tag}: expected seven columns, found ${table.columns.length}`);
            }
            if (table.lastRight > table.wrapRight + 1) {
                throw new Error(`${size.tag}: the last column runs past the panel`);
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
