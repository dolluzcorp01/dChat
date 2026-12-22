// Screenshots for round B: the Mailbox becomes a link out of dChat.
//
//   node e2e/shots-roundb.js        (or: npm run shots:roundb)
//
// Same shape and same rules as shots.js: the same Chrome the smoke suite
// drives, the stored staff AND client sessions, the same three sizes, and
// everything that is not localhost refused at the door. Output goes to
// e2e/screens, which is gitignored, because a screenshot of a development
// machine holds real names and real rooms.
//
// IT DELETES NOTHING. Each file is written by name and overwrites the one
// before it.
//
// THE STATES THAT MATTER HERE, and why each one is photographed.
//
//   The item itself, on the rail, for staff. It moved from fifth to fifth
//   and did not move, but it stopped being a page, so the thing to look at
//   is whether it still sits level with its neighbours now that it is an
//   anchor rather than a router link. A link that drifts by a pixel is the
//   kind of thing only a picture shows.
//
//   HOVERED. CLAUDE.md asks for a pointer and a hover on everything
//   clickable, and this element was written from scratch this round, so
//   its hover is new code and not the shared one.
//
//   The client's rail, which must simply not have it.
//
//   The phone tab bar's overflow menu, because at that width Mailbox does
//   not fit the bar and the menu is the only way to it. That list was a
//   list of router links until this round and now has to hold an anchor.
//
//   The old address, /mailbox, landing on the chat list instead of on a
//   page that no longer exists.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";
const API = process.env.API_URL || "http://localhost:4015";

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768-at-125", width: 1093, height: 518 },
];

// Narrow enough that the tab bar replaces the rail and Mailbox falls into
// the overflow menu. 390px is the narrowest width the app has to work at.
const PHONE = { tag: "390x844-phone", width: 390, height: 844 };

const written = [];

async function shot(page, name) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    written.push(path.relative(path.join(__dirname, ".."), file).replace(/\\/g, "/"));
}

function onlyLocal(ctx) {
    return ctx.route("**/*", (route) => {
        const url = route.request().url();
        if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) || url.startsWith("data:")) {
            return route.continue();
        }
        return route.abort();
    });
}

const MAILBOX = 'nav[aria-label="Main"] a.dz-rail-link[target="_blank"]';

async function run() {
    fs.mkdirSync(OUT, { recursive: true });

    const browser = await chromium.launch({ channel: "chrome" });
    let trouble = null;

    try {
        // ── STAFF, at the three sizes ───────────────────────────────────
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-rail", { timeout: 30000 });
            await page.waitForTimeout(1500);
            await shot(page, `roundb-${size.tag}-1-rail-with-mailbox`);

            // What the server actually offered, so the picture and the
            // answer behind it are checked against each other rather than
            // the picture being taken on trust.
            const sent = await page.evaluate(async (api) => {
                const r = await fetch(`${api}/api/v1/login/me`, { credentials: "include" });
                const b = await r.json();
                return { can: Boolean(b.can && b.can.mailbox), url: b.mailboxUrl || "" };
            }, API);
            console.log(`  ${size.tag}: server says mailbox=${sent.can}, address "${sent.url}"`);

            const link = page.locator(MAILBOX).first();
            const count = await page.locator(MAILBOX).count();

            if (!sent.can) {
                if (count) throw new Error(`${size.tag}: no address, yet the item is drawn`);
                console.log(`  ${size.tag}: no address set, so no item. Correct, but nothing to photograph`);
            } else {
                if (!count) throw new Error(`${size.tag}: an address is set, yet no item is drawn`);

                const seen = await link.evaluate((el) => ({
                    text: el.textContent.trim().replace(/\s+/g, " "),
                    href: el.getAttribute("href"),
                    target: el.getAttribute("target"),
                    rel: el.getAttribute("rel"),
                    cursor: getComputedStyle(el).cursor,
                }));
                console.log(`  ${size.tag}: "${seen.text}" goes to ${seen.href}`
                    + ` target=${seen.target} rel=${seen.rel} cursor=${seen.cursor}`);

                if (seen.href !== sent.url) {
                    throw new Error(`${size.tag}: the rail points at ${seen.href}, the server said ${sent.url}`);
                }
                if (seen.target !== "_blank") throw new Error(`${size.tag}: it does not open a new tab`);
                if (seen.rel !== "noreferrer") throw new Error(`${size.tag}: rel is ${seen.rel}`);
                if (seen.cursor !== "pointer") throw new Error(`${size.tag}: cursor is ${seen.cursor}`);

                // The rail must not have gained a scrollbar.
                const scrolls = await page.evaluate(() => {
                    const list = document.querySelector(".dz-rail-links");
                    return list.scrollHeight > list.clientHeight + 1
                        || list.scrollWidth > list.clientWidth + 1;
                });
                if (scrolls) throw new Error(`${size.tag}: the rail scrolls`);

                // Level with its neighbours. An anchor among NavLinks is
                // exactly the sort of thing that sits two pixels off.
                //
                // THE RAIL ONLY. Both the rail and the phone tab bar are
                // labelled "Main" and both are in the document at every
                // width, so a query on the label alone also picks up the
                // tab bar's hidden copies, which measure zero and make a
                // level rail look crooked. That is what this check said
                // the first time it ran.
                const widths = await page.evaluate(() =>
                    [...document.querySelectorAll(".dz-rail .dz-rail-link")]
                        .map((el) => Math.round(el.getBoundingClientRect().width)));
                const odd = widths.filter((w) => w !== widths[0]);
                console.log(`  ${size.tag}: rail item widths ${widths.join("/")}`);
                if (!widths.length) throw new Error(`${size.tag}: no rail items were measured`);
                if (odd.length) throw new Error(`${size.tag}: the Mailbox item is not level with the rest`);

                // ── HOVERED ─────────────────────────────────────────────
                await link.hover();
                await page.waitForTimeout(500);
                await shot(page, `roundb-${size.tag}-2-mailbox-hovered`);
            }

            // ── The old address ─────────────────────────────────────────
            await page.goto(`${BASE}/mailbox`);
            await page.waitForTimeout(1500);
            const landed = page.url();
            console.log(`  ${size.tag}: /mailbox landed on ${landed}`);
            if (!/\/chats\b/.test(landed)) {
                throw new Error(`${size.tag}: /mailbox landed on ${landed}, not on the chats`);
            }
            await shot(page, `roundb-${size.tag}-3-old-address-lands-on-chats`);

            await ctx.close();
        }

        // ── THE CLIENT, who must not have it at all ─────────────────────
        {
            const ctx = await browser.newContext({
                storageState: STATE.client,
                viewport: { width: 1920, height: 960 },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-rail", { timeout: 30000 });
            await page.waitForTimeout(1500);
            await shot(page, "roundb-1920x1080-4-client-rail-no-mailbox");

            const sent = await page.evaluate(async (api) => {
                const r = await fetch(`${api}/api/v1/login/me`, { credentials: "include" });
                const b = await r.json();
                return { can: Boolean(b.can && b.can.mailbox), url: b.mailboxUrl || "" };
            }, API);
            console.log(`  client: server says mailbox=${sent.can}, address "${sent.url}"`);
            if (sent.can) throw new Error("the client was offered a mailbox");
            if (sent.url) throw new Error("the client was sent the address");

            const labels = await page.evaluate(() =>
                [...document.querySelectorAll(".dz-rail .dz-rail-link")]
                    .map((el) => el.textContent.trim().replace(/\s+/g, " ")
                        .replace(/^\d+/, "").split(",")[0].trim()));
            console.log(`  client: rail is ${labels.join(", ")}`);
            if (labels.some((l) => /mailbox/i.test(l))) {
                throw new Error("the client's rail has a Mailbox item");
            }

            await ctx.close();
        }

        // ── THE PHONE, where it lives in the overflow menu ──────────────
        {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: PHONE.width, height: PHONE.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-tabbar", { timeout: 30000 });
            await page.waitForTimeout(1500);
            await shot(page, `roundb-${PHONE.tag}-5-tabbar-closed`);

            const avatar = page.locator(".dz-tabbar .dz-avatar-button").first();
            if (await avatar.count()) {
                await avatar.click();
                await page.waitForTimeout(700);
                await shot(page, `roundb-${PHONE.tag}-6-overflow-menu-open`);

                const items = await page.$$eval('.dz-tabbar [role="menuitem"]',
                    (all) => all.map((el) => ({
                        text: el.textContent.trim().replace(/\s+/g, " "),
                        tag: el.tagName.toLowerCase(),
                        href: el.getAttribute("href") || "",
                        target: el.getAttribute("target") || "",
                    })));
                console.log("  phone overflow menu:");
                for (const i of items) {
                    console.log(`    ${i.tag} "${i.text}" ${i.href} ${i.target}`.trimEnd());
                }

                const mail = items.find((i) => /^Mailbox/.test(i.text));
                if (mail) {
                    if (mail.tag !== "a") throw new Error("Mailbox in the menu is not an anchor");
                    if (mail.target !== "_blank") throw new Error("Mailbox in the menu does not open a new tab");
                }
            } else {
                console.log("  phone: no avatar button, step 6 skipped out loud");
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
