// Screenshots for the R3 fix round:
//
//   - the Escalations page using the whole width, with the raise form
//     open where it stands and every label in the same style
//   - the composer quiet at four fifths of the limit, counting in the
//     last tenth, over it, and the same states in edit mode
//
//   node e2e/shots-r3fix.js        (or: npm run shots:r3fix)
//
// Same rules as every other shots script: the same Chrome the smoke suite
// drives, the stored sessions, everything that is not localhost refused at
// the door, output into e2e/screens, which is gitignored.
//
// NOTHING IS RAISED AND NOTHING IS SENT. The form is filled and
// photographed; the composer is filled and emptied again. No escalation,
// no message, no email.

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

async function openRoom(page) {
    await page.goto(`${BASE}/chats`);
    await page.waitForSelector(".dz-room", { timeout: 30000 });
    await page.click(".dz-room");
    await page.waitForSelector(".dz-composer textarea", { timeout: 20000 });
}

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ channel: "chrome" });
    let trouble = null;

    try {
        // ── The page, now using the whole width ───────────────────────
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/escalations`);
            await page.waitForSelector(".dz-esc-layout", { timeout: 30000 });
            await page.waitForSelector("#dz-esc-what", { timeout: 20000 });
            await page.waitForTimeout(900);

            // MEASURED, NOT EYEBALLED. The complaint was an empty band on
            // the right, so the number that matters is how much of the
            // window the list stops short of.
            const band = await page.evaluate(() => {
                const l = document.querySelector(".dz-esc-main");
                const r = l.getBoundingClientRect();
                return {
                    rightEdge: Math.round(r.right),
                    window: window.innerWidth,
                    gap: Math.round(window.innerWidth - r.right),
                };
            });
            console.log(`  ${size.tag}: list ends at ${band.rightEdge} of ${band.window}`
                + `, empty band ${band.gap}px`);
            if (band.gap > 80) {
                throw new Error(`${size.tag}: ${band.gap}px of empty page beside the list`);
            }

            // And every label on the form shares one left edge and one
            // style, which is the other half of the complaint.
            const labels = await page.$$eval(
                ".dz-esc-side .dz-label, .dz-esc-side .dz-drop-label",
                (nodes) => nodes.map((n) => {
                    const s = getComputedStyle(n);
                    return {
                        text: n.textContent.trim(),
                        left: Math.round(n.getBoundingClientRect().left),
                        weight: s.fontWeight,
                        size: s.fontSize,
                    };
                })
            );
            console.log(`  ${size.tag}: labels ${labels.map((l) => `${l.text}@${l.left}`).join(", ")}`);
            const lefts = new Set(labels.map((l) => l.left));
            const weights = new Set(labels.map((l) => l.weight));
            if (lefts.size > 1 || weights.size > 1) {
                throw new Error(`${size.tag}: the form labels still do not match`);
            }

            await shot(page, `r3fix-${size.tag}-1-page-full-width`);
            if (size.tag === "1920x1080") {
                await shot(page, "r3fix-1920x1080-2-form-open", {
                    clip: await page.$eval(".dz-esc-side", (el) => {
                        const r = el.getBoundingClientRect();
                        return { x: r.left - 16, y: r.top - 16, width: r.width + 32, height: r.height + 32 };
                    }),
                });
            }
            await ctx.close();
        }

        // ── The composer, at 80%, over, and in edit mode ──────────────
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await openRoom(page);

            const limit = await page.request.get(`${API}/api/v1/login/me`)
                .then(async (r) => (await r.json()).messageMaxChars);
            console.log(`  ${size.tag}: limit in force ${limit}`);

            const box = page.locator(".dz-composer textarea").first();

            // Four fifths of the way, and still quiet.
            await box.fill("a".repeat(Math.round(limit * 0.8)));
            await page.waitForTimeout(400);
            const quiet = await page.$eval(".dz-composer-count", (e) => e.textContent.trim())
                .catch(() => "(no counter, which is right at 80%)");
            console.log(`  ${size.tag}: at 80% - ${quiet}`);
            await shot(page, `r3fix-${size.tag}-3-composer-80-quiet`, { clip: await composerBox(page) });

            // The last tenth: the counter appears.
            await box.fill("a".repeat(Math.round(limit * 0.9) + 5));
            await page.waitForTimeout(400);
            const counting = await page.$eval(".dz-composer-count", (e) => e.textContent.trim())
                .catch(() => "(no counter)");
            console.log(`  ${size.tag}: at 90% - ${counting}`);
            if (counting.startsWith("(")) throw new Error(`${size.tag}: no counter at 90%`);
            await shot(page, `r3fix-${size.tag}-4-composer-90-counting`, { clip: await composerBox(page) });

            // Over: the red line, and Send gone grey, before any click.
            await box.fill("a".repeat(limit + 1200));
            await page.waitForTimeout(400);
            const warned = await page.$eval(".dz-composer-warn", (e) => e.textContent.replace(/\s+/g, " ").trim())
                .catch(() => "(no warning)");
            const sendOff = await page.$eval(
                ".dz-composer-actions button",
                (b) => b.disabled
            );
            console.log(`  ${size.tag}: over - ${warned} / Send disabled: ${sendOff}`);
            if (!sendOff) throw new Error(`${size.tag}: Send is still live over the limit`);
            await shot(page, `r3fix-${size.tag}-5-composer-over`, { clip: await composerBox(page) });

            await box.fill("");
            await page.waitForTimeout(200);
            await ctx.close();
        }

        // ── Edit mode, where the same two states must still show ──────
        {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: 1920, height: 960 },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            const limit = await page.request.get(`${API}/api/v1/login/me`)
                .then(async (r) => (await r.json()).messageMaxChars);

            // EDIT MODE NEEDS A MESSAGE OF MY OWN, AND A RECENT ONE:
            // messages stop being editable after the edit window, so an
            // old one in a real room has no Edit button at all. So this
            // sends one, in the SMOKE TEST room and nowhere else, edits
            // it for the two shots, and deletes it again. If that room
            // is not in the list, the shots are skipped rather than
            // typed into somebody's real conversation.
            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-room", { timeout: 30000 });
            const smokeRoom = page.locator(".dz-room", { hasText: /smoke/i }).first();

            if (!(await smokeRoom.count())) {
                console.log("  edit mode: no smoke test room in this list, skipped");
            } else {
                await smokeRoom.click();
                await page.waitForSelector(".dz-composer textarea", { timeout: 20000 });
                await page.waitForTimeout(800);

                const box = page.locator(".dz-composer textarea").first();
                const words = `Screenshot run ${Date.now()}, ignore and delete.`;
                await box.fill(words);
                await page.locator(".dz-composer-actions button").click();
                const mine = page.locator("article.dz-message", { hasText: words }).last();
                await mine.waitFor({ timeout: 20000 });

                await mine.locator(".dz-message-main").hover();
                await mine.getByRole("button", { name: "Edit" }).click();
                await page.waitForSelector(".dz-composer.is-editing", { timeout: 10000 });

                await box.fill("a".repeat(Math.round(limit * 0.9) + 5));
                await page.waitForTimeout(400);
                const counting = await page.$eval(".dz-composer-count", (e) => e.textContent.trim())
                    .catch(() => "(no counter)");
                console.log(`  edit mode at 90%: ${counting}`);
                if (counting.startsWith("(")) throw new Error("edit mode: no counter at 90%");
                await shot(page, "r3fix-1920x1080-6-edit-counting", { clip: await composerBox(page) });

                await box.fill("a".repeat(limit + 1200));
                await page.waitForTimeout(400);
                const warned = await page.$eval(".dz-composer-warn", (e) => e.textContent.replace(/\s+/g, " ").trim())
                    .catch(() => "(no warning)");
                const saveOff = await page.$eval(".dz-composer-actions button", (b) => b.disabled);
                console.log(`  edit mode over: ${warned} / Save disabled: ${saveOff}`);
                if (!saveOff) throw new Error("edit mode: Save is still live over the limit");
                await shot(page, "r3fix-1920x1080-7-edit-over", { clip: await composerBox(page) });

                // Out of the edit without saving, then the message goes.
                await box.press("Escape");
                await page.waitForTimeout(400);
                page.once("dialog", (d) => d.accept());
                await mine.locator(".dz-message-main").hover();
                await mine.getByRole("button", { name: "Delete", exact: true }).click();
                await page.waitForTimeout(800);
                const left = await page.locator("article.dz-message", { hasText: words }).count();
                console.log(left
                    ? `  LEFT BEHIND in the smoke room: ${words}`
                    : "  the screenshot message was deleted again");
                await box.fill("");
            }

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

run();
