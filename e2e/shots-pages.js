// A LOOK AT EVERY PAGE, AT THE TWO SIZES PEOPLE ACTUALLY USE.
//
//   node e2e/shots-pages.js
//
// Written for the 28 December layout sweep. It is not a test: it opens each
// dChat page at 1366x768 and 1920x1080, saves a picture, and measures the
// three things that go wrong when a page is laid out by eye - a panel that
// scrolls inside a mostly empty screen, text clipped by its own box, and a
// row of controls that wrapped onto a second line.
//
// The pictures go in e2e/screens, which is gitignored: a screenshot of a
// development machine holds real names and real rooms.
//
// IT NEVER REACHES A DOLLUZ SERVER. Everything that is not localhost is
// refused at the door.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";

// Page height, not screen height: a 768 tall screen gives Chrome about 648
// of page once its own furniture is out of the way.
const SIZES = [
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1920x1080", width: 1920, height: 960 },
];

const PAGES = [
    { name: "chats", url: "/chats" },
    { name: "escalations", url: "/escalations" },
    { name: "tickets", url: "/tickets" },
    { name: "files", url: "/files" },
    { name: "people", url: "/people" },
    { name: "apps", url: "/apps" },
    { name: "command-centre", url: "/command-centre" },
];

const notes = [];

// A box that scrolls while the window below it is empty. The classic shape
// of the People bug: the page sat in a short box with its own bar and two
// thirds of the screen showed nothing.
async function measure(page) {
    return page.evaluate(() => {
        const out = { scrollers: [], clipped: [], wrapped: [] };
        const seen = document.querySelectorAll("div, section, ul, main");
        for (const el of seen) {
            const style = getComputedStyle(el);
            const scrolls = /auto|scroll/.test(style.overflowY)
                && el.scrollHeight > el.clientHeight + 2
                && el.clientHeight > 40;
            if (!scrolls) continue;
            const box = el.getBoundingClientRect();
            // Only interesting when the window has room going spare.
            const spare = window.innerHeight - box.bottom;
            if (spare > 80) {
                out.scrollers.push({
                    what: el.className || el.tagName,
                    height: Math.round(box.height),
                    wants: el.scrollHeight,
                    spareBelow: Math.round(spare),
                });
            }
        }
        // Text cut off by its own box, the "Team meeti..." shape.
        for (const el of document.querySelectorAll("span, a, h1, h2, h3, button, td, th")) {
            if (el.children.length) continue;
            // Text drawn for a screen reader only is clipped on purpose:
            // that is how .dz-visually-hidden hides it.
            if (el.closest(".dz-visually-hidden")) continue;
            const text = (el.textContent || "").trim();
            if (text.length < 4) continue;
            if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
                out.clipped.push({ what: el.className || el.tagName, text: text.slice(0, 40) });
            }
        }
        return out;
    });
}

// A row of chips or buttons that fell onto a second line: every child of the
// named element should share a top edge.
async function rowFits(page, selector) {
    return page.evaluate((sel) => {
        const row = document.querySelector(sel);
        if (!row) return null;
        const tops = [...row.children].map((c) => Math.round(c.getBoundingClientRect().top));
        const lines = [...new Set(tops)];
        return { found: row.children.length, lines: lines.length };
    }, selector);
}

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    for (const f of fs.readdirSync(OUT)) {
        if (f.startsWith("page-") && f.endsWith(".png")) fs.unlinkSync(path.join(OUT, f));
    }

    const browser = await chromium.launch({ channel: "chrome" });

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

        for (const one of PAGES) {
            await page.goto(`${BASE}${one.url}`);
            await page.waitForSelector(".dz-rail", { timeout: 30000 });
            await page.waitForTimeout(1400);
            await page.screenshot({ path: path.join(OUT, `page-${size.tag}-${one.name}.png`) });

            const found = await measure(page);
            for (const s of found.scrollers) {
                notes.push(`${size.tag} ${one.name}: "${s.what}" scrolls (${s.height} tall, wants`
                    + ` ${s.wants}) with ${s.spareBelow} of empty screen under it`);
            }
            for (const c of found.clipped.slice(0, 8)) {
                notes.push(`${size.tag} ${one.name}: cut text in "${c.what}" -> ${c.text}`);
            }

            if (one.name === "chats") {
                const chips = await rowFits(page, ".dz-chips");
                if (chips && chips.lines > 1) {
                    notes.push(`${size.tag} chats: the filter chips take ${chips.lines} lines`);
                }
            }
        }

        await ctx.close();
    }

    await browser.close();

    console.log("");
    if (!notes.length) {
        console.log("Nothing clipped, nothing squashed, nothing wrapped.");
    } else {
        for (const n of notes) console.log(`  ${n}`);
    }
    console.log(`\n${fs.readdirSync(OUT).filter((f) => f.startsWith("page-")).length} pictures in e2e/screens`);
}

run().catch((e) => {
    console.error(e.message);
    process.exit(1);
});
