// THE dCHAT PAGES INSIDE dADMIN, at the two sizes people use.
//
//   node e2e/shots-dadmin.js
//
// The companion to shots-pages.js, for the other half of dChat: the five
// setup screens that live in dAdmin. It signs in with the shared
// dolluzcorp_token already in the staff session - a cookie belongs to a
// host, not to a port, so the same one that opens dChat on 3000 opens
// dAdmin on 3001.
//
// Pictures go in e2e/screens, which is gitignored. Localhost only.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.DADMIN_URL || "http://localhost:3001";

const SIZES = [
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1920x1080", width: 1920, height: 960 },
];

const PAGES = [
    { name: "clients", url: "/dChat_Clients" },
    { name: "teams", url: "/dChat_Teams" },
    { name: "invites", url: "/dChat_Invites" },
    { name: "settings", url: "/dChat_Settings" },
    { name: "history", url: "/dChat_SetupHistory" },
];

const notes = [];

async function measure(page) {
    return page.evaluate(() => {
        const out = { clipped: [], wide: null, scrollers: [] };
        const doc = document.documentElement;
        if (doc.scrollWidth > doc.clientWidth + 2) {
            out.wide = { wants: doc.scrollWidth, got: doc.clientWidth };
        }
        for (const el of document.querySelectorAll("span, a, h1, h2, h3, button, td, th, label, p")) {
            if (el.children.length) continue;
            // Screen-reader-only text is clipped on purpose, and dAdmin's
            // own left rail truncates its labels by design: neither is a
            // dChat page's layout and neither is this round's business.
            if (el.closest(".dchat-sr, .visually-hidden, .nav-label")) continue;
            if (el.classList.contains("nav-label")) continue;
            const text = (el.textContent || "").trim();
            if (text.length < 4) continue;
            if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
                out.clipped.push({ what: String(el.className || el.tagName).slice(0, 30), text: text.slice(0, 40) });
            }
        }
        for (const el of document.querySelectorAll("div, section, table")) {
            const style = getComputedStyle(el);
            if (!/auto|scroll/.test(style.overflowY)) continue;
            if (el.scrollHeight <= el.clientHeight + 2 || el.clientHeight < 40) continue;
            const spare = window.innerHeight - el.getBoundingClientRect().bottom;
            if (spare > 80) {
                out.scrollers.push({
                    what: String(el.className || el.tagName).slice(0, 30),
                    height: Math.round(el.getBoundingClientRect().height),
                    wants: el.scrollHeight, spareBelow: Math.round(spare),
                });
            }
        }
        return out;
    });
}

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    for (const f of fs.readdirSync(OUT)) {
        if (f.startsWith("dadmin-") && f.endsWith(".png")) fs.unlinkSync(path.join(OUT, f));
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
            await page.waitForTimeout(2600);
            await page.screenshot({ path: path.join(OUT, `dadmin-${size.tag}-${one.name}.png`) });

            const signedOut = await page.locator("input[type=password]").count();
            if (signedOut) {
                notes.push(`${size.tag} ${one.name}: the sign-in screen, not the page`);
                continue;
            }

            const found = await measure(page);
            if (found.wide) {
                notes.push(`${size.tag} ${one.name}: the page is ${found.wide.wants} wide in a`
                    + ` ${found.wide.got} window, so it scrolls sideways`);
            }
            for (const s of found.scrollers) {
                notes.push(`${size.tag} ${one.name}: "${s.what}" scrolls (${s.height} tall, wants`
                    + ` ${s.wants}) with ${s.spareBelow} of empty screen under it`);
            }
            for (const c of found.clipped.slice(0, 8)) {
                notes.push(`${size.tag} ${one.name}: cut text in "${c.what}" -> ${c.text}`);
            }
        }

        await ctx.close();
    }

    await browser.close();

    console.log("");
    if (!notes.length) console.log("Nothing clipped, nothing squashed, nothing wrapped.");
    else for (const n of notes) console.log(`  ${n}`);
    console.log(`\n${fs.readdirSync(OUT).filter((f) => f.startsWith("dadmin-")).length} pictures in e2e/screens`);
}

run().catch((e) => { console.error(e.message); process.exit(1); });
