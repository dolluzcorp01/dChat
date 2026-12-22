// Screenshots for the five fixes sir asked for after testing round B.
//
//   node e2e/shots-roundb-fixes.js     (or: npm run shots:roundb-fixes)
//
// Same rules as the other shots scripts: the same Chrome the smoke suite
// drives, the stored sessions, everything that is not localhost refused at
// the door, and output into e2e/screens, which is gitignored.
//
// THE PHONE SHOTS RUN ON A CONTEXT THAT GENUINELY HAS NO HOVER, with
// hasTouch and isMobile set, and each one prints what the browser says
// about itself before it photographs anything. Sir asked whether the long
// press was real or whether DevTools was faking a hover, and a picture
// cannot answer that on its own.
//
// THE STATES. The header with a short name and with a long one, because
// the bug only shows on a name that reaches the buttons. The message list
// untouched and then held, which are the before and after of fix 3. The
// audit log with the box ticked and cleared, which are the two states of
// fix 4, and the Detail column in both, which is fix 5.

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

const PHONE = { tag: "390x844-phone", width: 390, height: 844 };
const HOLD_MS = 900;

const written = [];

async function shot(page, name) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    written.push(path.relative(path.join(__dirname, ".."), file).replace(/\\/g, "/"));
}

const onlyLocal = (ctx) => ctx.route("**/*", (route) => {
    const url = route.request().url();
    if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) || url.startsWith("data:")) {
        return route.continue();
    }
    return route.abort();
});

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ channel: "chrome" });
    let trouble = null;

    try {
        // ── THE PHONE: fixes 1 and 3 ────────────────────────────────────
        const ctx = await browser.newContext({
            storageState: STATE.staff,
            viewport: { width: PHONE.width, height: PHONE.height },
            hasTouch: true,
            isMobile: true,
        });
        await onlyLocal(ctx);
        const page = await ctx.newPage();

        await page.goto(`${BASE}/chats`);
        await page.waitForSelector(".dz-room", { timeout: 30000 });

        const device = await page.evaluate(() => ({
            hover: window.matchMedia("(hover: none)").matches,
            coarse: window.matchMedia("(pointer: coarse)").matches,
            touchPoints: navigator.maxTouchPoints,
        }));
        console.log(`  the browser says: (hover: none)=${device.hover},`
            + ` (pointer: coarse)=${device.coarse}, touch points=${device.touchPoints}`);
        if (!device.hover || !device.coarse) {
            throw new Error("this context still hovers, so the phone shots prove nothing");
        }

        // Every chat, so the longest name on this machine is photographed
        // whichever one it is.
        const howMany = await page.locator(".dz-room").count();
        for (let i = 0; i < howMany; i += 1) {
            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-room", { timeout: 30000 });
            await page.locator(".dz-room").nth(i).click();
            await page.waitForSelector(".dz-room-head", { timeout: 30000 });
            await page.waitForTimeout(900);

            const head = await page.evaluate(() => {
                const name = document.querySelector(".dz-room-head-name");
                const tools = document.querySelector(".dz-room-head-tools");
                const n = name.getBoundingClientRect();
                const t = tools.getBoundingClientRect();
                return {
                    text: name.textContent.trim(),
                    nameRight: Math.round(n.right),
                    toolsLeft: Math.round(t.left),
                    cut: name.scrollWidth > name.clientWidth + 1,
                };
            });
            console.log(`  header ${i + 1}: "${head.text}" ends at ${head.nameRight},`
                + ` buttons start at ${head.toolsLeft}${head.cut ? ", cut" : ""}`);
            if (head.nameRight > head.toolsLeft) {
                throw new Error(`"${head.text}" runs under the buttons`);
            }
            await shot(page, `fixes-${PHONE.tag}-1-header-${i + 1}${head.cut ? "-long-name" : "-short-name"}`);
        }

        // ── Fix 3, before and after ─────────────────────────────────────
        await page.goto(`${BASE}/chats`);
        await page.waitForSelector(".dz-room", { timeout: 30000 });
        await page.locator(".dz-room").first().click();
        await page.waitForSelector(".dz-messages", { timeout: 30000 });
        await page.waitForTimeout(1500);

        const quiet = await page.evaluate(() => ({
            messages: document.querySelectorAll(".dz-message").length,
            bars: [...document.querySelectorAll(".dz-message-tools")]
                .filter((el) => getComputedStyle(el).display !== "none").length,
        }));
        console.log(`  untouched: ${quiet.messages} messages, ${quiet.bars} toolbars drawn`);
        if (quiet.bars !== 0) throw new Error(`${quiet.bars} toolbars are drawn with nothing touched`);
        await shot(page, `fixes-${PHONE.tag}-2-messages-untouched-no-icons`);

        const message = page.locator(".dz-message")
            .filter({ hasNot: page.locator(".dz-message-gone") })
            .first();
        await message.scrollIntoViewIfNeeded();
        const at = await message.boundingBox();
        await message.dispatchEvent("pointerdown", {
            pointerType: "touch",
            clientX: Math.round(at.x + at.width / 2),
            clientY: Math.round(at.y + at.height / 2),
            isPrimary: true,
        });
        await page.waitForTimeout(HOLD_MS);

        const held = await page.evaluate(() => ({
            open: document.querySelectorAll(".dz-message.is-tools-open").length,
            bars: [...document.querySelectorAll(".dz-message-tools")]
                .filter((el) => getComputedStyle(el).display !== "none").length,
        }));
        console.log(`  held: ${held.open} message open, ${held.bars} toolbar drawn`);
        if (held.bars !== 1) throw new Error(`expected one toolbar after a hold, found ${held.bars}`);
        await shot(page, `fixes-${PHONE.tag}-3-message-held-toolbar`);
        await message.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true });

        await ctx.close();

        // ── THE DESK: fixes 4 and 5 ─────────────────────────────────────
        for (const size of SIZES) {
            const deskCtx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(deskCtx);
            const desk = await deskCtx.newPage();

            await desk.goto(`${BASE}/command-centre?view=audit`);
            await desk.waitForSelector(".dz-cc-table", { timeout: 30000 });
            await desk.waitForTimeout(1600);
            await shot(desk, `fixes-${size.tag}-4-audit-hide-test-on`);

            const on = await desk.$$eval(".dz-cc-table tbody tr td:nth-child(5)",
                (all) => all.map((td) => td.textContent.trim()));
            console.log(`  ${size.tag}: ticked, ${on.length} rows,`
                + ` clients ${[...new Set(on)].filter(Boolean).join(" / ")}`);
            if (on.some((c) => /Smoke Test Client/i.test(c))) {
                throw new Error(`${size.tag}: a smoke row is still on the screen`);
            }

            // Hovered, because CLAUDE.md asks for a hover on anything
            // clickable and this control is new.
            const label = desk.locator(".dz-cc-check");
            await label.hover();
            await desk.waitForTimeout(400);
            await shot(desk, `fixes-${size.tag}-5-hide-test-hovered`);

            await desk.getByLabel("Hide test data").uncheck();
            await desk.waitForTimeout(1800);
            await shot(desk, `fixes-${size.tag}-6-audit-hide-test-off`);

            const off = await desk.$$eval(".dz-cc-table tbody tr td:nth-child(5)",
                (all) => all.map((td) => td.textContent.trim()));
            console.log(`  ${size.tag}: cleared, ${off.length} rows,`
                + ` clients ${[...new Set(off)].filter(Boolean).join(" / ")}`);

            // Fix 5, read off whichever view is showing.
            const details = await desk.$$eval(".dz-cc-detail",
                (all) => all.map((td) => td.textContent.trim()));
            const stale = details.filter((d) => /no chat to post|posted in the chat/i.test(d));
            if (stale.length) throw new Error(`${size.tag}: old wording on screen: ${stale[0]}`);
            const resolved = details.filter((d) => /^Resolved/.test(d));
            console.log(`  ${size.tag}: ${resolved.length} resolved rows,`
                + ` for example "${resolved[0] || "(none in range)"}"`);

            await deskCtx.close();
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

run().catch((e) => { console.error(e); process.exitCode = 1; });
