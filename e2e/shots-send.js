// A LOOK AT THE SEND PILL, IN EVERY STATE IT HAS.
//
//   node e2e/shots-send.js
//
// Written for the 28 December split-button fix. Not a test: it opens a
// direct message and a group chat at 1366x768 and 1920x1080, photographs
// the composer empty, with something typed, and with the menu open, and
// then reads the real painted colour of each half back out of the browser.
//
// A MEASUREMENT IS NOT PROOF, which is why the pictures are taken as well,
// but one thing here is worth measuring: whether the two halves of the pill
// are the same colour. That is the whole complaint, and the eye can be
// fooled by a hairline where a colour reading cannot.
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

const SIZES = [
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1920x1080", width: 1920, height: 960 },
];

const notes = [];

// What the two halves are actually painted, once everything behind them has
// been taken into account. A transparent half shows the pill underneath, so
// the pill is read too and the three are compared.
async function colours(page) {
    return page.evaluate(() => {
        const wrap = document.querySelector(".dz-send-wrap");
        if (!wrap) return null;
        const send = wrap.querySelector(".dz-button");
        const caret = wrap.querySelector(".dz-send-caret");
        const read = (el) => {
            if (!el) return null;
            const s = getComputedStyle(el);
            const box = el.getBoundingClientRect();
            return {
                background: s.backgroundColor,
                opacity: s.opacity,
                width: Math.round(box.width),
                height: Math.round(box.height),
            };
        };
        return {
            pill: read(wrap),
            send: read(send),
            caret: read(caret),
            off: wrap.classList.contains("is-off"),
            hasCaret: Boolean(caret),
        };
    });
}

function check(where, seen) {
    if (!seen) {
        notes.push(`${where}: no send pill on screen at all`);
        return;
    }
    // Both halves must paint nothing of their own: the pill is the colour.
    for (const half of ["send", "caret"]) {
        const part = seen[half];
        if (!part) continue;
        if (!/rgba\(0, 0, 0, 0\)|transparent/.test(part.background)) {
            notes.push(`${where}: the ${half} half paints its own background`
                + ` (${part.background}), so it can disagree with the other`);
        }
        if (part.opacity !== "1") {
            notes.push(`${where}: the ${half} half carries its own opacity`
                + ` (${part.opacity}), so one half can be paler than the other`);
        }
    }
    if (seen.caret && (seen.caret.width < 28 || seen.caret.width > 36)) {
        notes.push(`${where}: the chevron half is ${seen.caret.width} wide, not about 32`);
    }
    if (seen.caret && seen.send && Math.abs(seen.caret.height - seen.send.height) > 1) {
        notes.push(`${where}: the two halves are ${seen.send.height} and`
            + ` ${seen.caret.height} tall, so the pill is not level`);
    }
}

async function openKind(page, wantTeam) {
    await page.goto(`${BASE}/chats`);
    await page.waitForSelector(".dz-rail", { timeout: 30000 });
    await page.waitForTimeout(1200);

    const rows = page.locator(".dz-room");
    const count = await rows.count();
    for (let i = 0; i < count; i += 1) {
        const row = rows.nth(i);
        // The client name is a tag on a direct message too, so the thing
        // to look for is the team marker, which only a group carries.
        const isTeam = (await row.locator(".dz-room-tag--team").count()) > 0;
        if (isTeam === wantTeam) {
            await row.click();
            await page.waitForTimeout(1200);
            return true;
        }
    }
    return false;
}

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    for (const f of fs.readdirSync(OUT)) {
        if (f.startsWith("send-") && f.endsWith(".png")) fs.unlinkSync(path.join(OUT, f));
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

        // ── A DIRECT MESSAGE: empty, typed, menu open ───────────────────
        if (!(await openKind(page, false))) {
            notes.push(`${size.tag}: no direct message to open`);
        } else {
            const clip = async (name) => {
                const wrap = page.locator(".dz-send-wrap").first();
                const box = await wrap.boundingBox();
                await page.screenshot({
                    path: path.join(OUT, `send-${size.tag}-${name}.png`),
                    clip: box
                        ? {
                            x: Math.max(0, box.x - 260),
                            y: Math.max(0, box.y - 230),
                            width: Math.min(560, size.width),
                            height: Math.min(300, size.height),
                        }
                        : undefined,
                });
            };

            await clip("dm-empty");
            check(`${size.tag} dm empty`, await colours(page));

            await page.locator(".dz-composer-box").fill("Checking the pill.");
            await page.waitForTimeout(300);
            await clip("dm-typed");
            check(`${size.tag} dm typed`, await colours(page));

            await page.locator(".dz-send-caret").click();
            await page.waitForTimeout(300);
            await page.screenshot({ path: path.join(OUT, `send-${size.tag}-dm-menu.png`) });
            const open = await page.locator('.dz-send-caret[aria-expanded="true"]').count();
            if (!open) notes.push(`${size.tag}: the chevron does not say it is open`);
            const menu = await page.locator(".dz-send-menu").boundingBox();
            const wrapBox = await page.locator(".dz-send-wrap").first().boundingBox();
            if (menu && wrapBox) {
                if (menu.y + menu.height > wrapBox.y + 2) {
                    notes.push(`${size.tag}: the menu is not above the button`);
                }
                if (Math.abs((menu.x + menu.width) - (wrapBox.x + wrapBox.width)) > 2) {
                    notes.push(`${size.tag}: the menu does not line up with the right edge`);
                }
            }
            await page.keyboard.press("Escape");
            await page.locator(".dz-composer-box").fill("");
        }

        // ── A GROUP OR TEAM CHAT: a plain pill, no chevron ──────────────
        if (!(await openKind(page, true))) {
            notes.push(`${size.tag}: no group or team chat to open`);
        } else {
            await page.screenshot({ path: path.join(OUT, `send-${size.tag}-group.png`) });
            const seen = await colours(page);
            if (seen && seen.hasCaret) {
                notes.push(`${size.tag}: a group chat has a chevron, and sir's rule is that it does not`);
            }
            check(`${size.tag} group`, seen);
        }

        await ctx.close();
    }

    await browser.close();

    console.log("");
    if (!notes.length) {
        console.log("One pill, both halves the same, chevron only in a direct message.");
    } else {
        for (const n of notes) console.log(`  ${n}`);
    }
    const shots = fs.readdirSync(OUT).filter((f) => f.startsWith("send-"));
    console.log(`\n${shots.length} pictures in e2e/screens`);
    for (const f of shots) console.log(`  ${f}`);
}

run().catch((e) => {
    console.error(e.message);
    process.exit(1);
});
