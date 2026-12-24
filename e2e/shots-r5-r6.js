// Screenshots for R6, the three web deterrents:
//
//   - a conversation with the viewer's watermark across it, at three sizes
//   - a close crop, because the watermark is meant to be faint and a full
//     page shot at 1920 can hide whether it is there at all
//   - the same conversation while this window is not the one being used
//
//   node e2e/shots-r5-r6.js        (or: npm run shots:r5r6)
//
// R5 HAS NO SCREENSHOT HERE and that is not an oversight. Its switch is on
// a dAdmin page this suite has no sign-in for, and its other two halves
// are rules about who is in a room, which look like nothing on screen.
// They are covered by tests instead.
//
// NOTHING IS SENT. The script opens a room, photographs it, and leaves.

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

async function openRoom(page) {
    await page.goto(`${BASE}/chats`);
    await page.waitForSelector(".dz-room", { timeout: 30000 });
    await page.click(".dz-room");
    await page.waitForSelector(".dz-messages", { timeout: 20000 });
    await page.waitForTimeout(900);
}

async function messagesBox(page, { tall = 420 } = {}) {
    const b = await page.$eval(".dz-messages", (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    return {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.round(b.width),
        height: Math.round(Math.min(b.height, tall)),
    };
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
            await onlyLocal(ctx);
            const page = await ctx.newPage();
            await openRoom(page);

            // MEASURED, because a watermark this faint is exactly the kind
            // of thing that can be missing in a picture nobody checked.
            const me = await page.request.get(`${API}/api/v1/login/me`)
                .then(async (r) => (await r.json()).viewer);
            const image = await page.$eval(".dz-messages",
                (el) => getComputedStyle(el).backgroundImage);
            const drawn = decodeURIComponent(image || "");
            const mine = me.kind === "client" ? `C-${me.client_user_id}` : me.emp_id;
            console.log(`  ${size.tag}: watermark `
                + (drawn.includes(mine) ? `carries ${me.name} - ${mine}` : "MISSING"));
            if (!drawn.includes(mine)) throw new Error(`${size.tag}: no watermark on the messages`);

            await shot(page, `r6-${size.tag}-1-chat-watermarked`);

            if (size.tag === "1920x1080") {
                await shot(page, "r6-1920x1080-2-watermark-close", {
                    clip: await messagesBox(page, { tall: 420 }),
                });
            }

            // Away. The real listener, with the document's answer stood
            // in for: a headless Chrome never actually loses focus.
            await page.evaluate(() => {
                Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
                window.dispatchEvent(new Event("blur"));
            });
            await page.waitForTimeout(400);

            const blurred = await page.$eval(".dz-message, .dz-messages-empty",
                (el) => getComputedStyle(el).filter);
            console.log(`  ${size.tag}: away - filter ${blurred}`);
            if (!/blur\(/.test(blurred)) throw new Error(`${size.tag}: nothing blurred while away`);

            await shot(page, `r6-${size.tag}-3-away-blurred`);

            await page.evaluate(() => {
                Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
                window.dispatchEvent(new Event("focus"));
            });
            await page.waitForTimeout(300);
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
