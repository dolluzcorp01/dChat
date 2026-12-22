// Screenshots of a real screen, in the states somebody will actually see.
//
//   npm run shots
//
// Written because a measurement is not proof. On 22 December the Apps panel
// was measured, found correct, and was in fact invisible: it was rendered
// inside the rail's scrolling list, so opening it gave the rail two
// scrollbars and clipped the panel out of sight. Numbers said yes. The
// screen said no. The screen is right.
//
// It drives the same Chrome the smoke suite uses, signed in with the same
// stored staff session, and writes into e2e/screens, which is gitignored:
// a screenshot of a development machine holds real names and real rooms.
//
// IT NEVER REACHES A DOLLUZ SERVER. Clicking a tile opens that app for
// real, so everything that is not localhost is refused at the door. The
// tab still opens and its address is still read, which is the thing worth
// checking; nothing is fetched from production.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";

// Page height, not screen height: a 768 tall screen gives Chrome about 648
// of page once its own furniture is out of the way, and at 125% zoom the
// page sees 1366/1.25 by 648/1.25.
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
    for (const f of fs.readdirSync(OUT)) {
        if (f.endsWith(".png")) fs.unlinkSync(path.join(OUT, f));
    }

    const browser = await chromium.launch({ channel: "chrome" });

    for (const size of SIZES) {
        const ctx = await browser.newContext({
            storageState: STATE.staff,
            viewport: { width: size.width, height: size.height },
        });

        // The door. Localhost only.
        await ctx.route("**/*", (route) => {
            const url = route.request().url();
            if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) || url.startsWith("data:")) {
                return route.continue();
            }
            return route.abort();
        });

        const page = await ctx.newPage();
        await page.goto(`${BASE}/chats`);
        await page.waitForSelector(".dz-rail", { timeout: 30000 });
        await page.waitForTimeout(1200);

        const apps = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Apps" });
        const panel = page.getByRole("dialog", { name: "Apps" });

        await shot(page, `${size.tag}-1-rail-at-rest`);

        // 1. open it
        await apps.click();
        await panel.waitFor({ state: "visible", timeout: 10000 });
        await page.waitForTimeout(400);
        await shot(page, `${size.tag}-2-panel-open`);

        // The rail must not have gained a scrollbar in either direction.
        const rail = await page.evaluate(() => {
            const list = document.querySelector(".dz-rail-links");
            return {
                downWanted: list.scrollHeight, downGot: list.clientHeight,
                acrossWanted: list.scrollWidth, acrossGot: list.clientWidth,
            };
        });
        const scrollsDown = rail.downWanted > rail.downGot + 1;
        const scrollsAcross = rail.acrossWanted > rail.acrossGot + 1;
        console.log(
            `  ${size.tag}: rail with the panel open -> down ${rail.downWanted}/${rail.downGot}`
            + ` ${scrollsDown ? "SCROLLS" : "ok"}, across ${rail.acrossWanted}/${rail.acrossGot}`
            + ` ${scrollsAcross ? "SCROLLS" : "ok"}`
        );
        if (scrollsDown || scrollsAcross) throw new Error(`the rail scrolls at ${size.tag}`);

        // Where the panel sits relative to the rail, which is the whole fix.
        const where = await page.evaluate(() => {
            const r = document.querySelector(".dz-rail").getBoundingClientRect();
            const p = document.querySelector(".dz-apps-panel").getBoundingClientRect();
            return {
                railRight: Math.round(r.right),
                panelLeft: Math.round(p.left),
                panelRight: Math.round(p.right),
                panelTop: Math.round(p.top),
                panelBottom: Math.round(p.bottom),
                windowH: window.innerHeight,
                inRail: document.querySelector(".dz-rail").contains(document.querySelector(".dz-apps-panel")),
            };
        });
        console.log(`  ${size.tag}: panel ${where.panelLeft}..${where.panelRight} beside a rail ending at`
            + ` ${where.railRight}, top ${where.panelTop} bottom ${where.panelBottom} of ${where.windowH},`
            + ` inside the rail: ${where.inRail}`);
        if (where.inRail) throw new Error("the panel is still inside the rail");
        if (where.panelLeft < where.railRight) throw new Error("the panel overlaps the rail");
        if (where.panelBottom > where.windowH) throw new Error("the panel runs off the bottom");

        // 2. click a tile: a new tab, to the app's own address
        const first = page.locator("a.dz-app-tile").first();
        const href = await first.getAttribute("href");
        const [popup] = await Promise.all([
            page.waitForEvent("popup", { timeout: 10000 }),
            first.click(),
        ]);
        // The tab is blank because the door above refused it, which is the
        // point. What matters is that a tab opened and that the tile points
        // at the app's own address.
        console.log(`  ${size.tag}: a tile opened a new tab, pointing at ${href}`);
        await popup.close();
        await page.waitForTimeout(300);
        await shot(page, `${size.tag}-3-after-a-tile-was-clicked`);

        // No tile name may be cut in half, the same rule the rail labels
        // follow. Read back line by line rather than eyeballed.
        const split = await page.evaluate(() => {
            const bad = [];
            for (const el of document.querySelectorAll(".dz-app-name")) {
                const node = el.firstChild;
                if (!node || node.nodeType !== 3) continue;
                const text = node.textContent;
                const range = document.createRange();
                const lines = new Map();
                for (let i = 0; i < text.length; i += 1) {
                    range.setStart(node, i);
                    range.setEnd(node, i + 1);
                    const top = Math.round(range.getBoundingClientRect().top);
                    lines.set(top, (lines.get(top) || "") + text[i]);
                }
                const rows = [...lines.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
                for (let i = 0; i < rows.length - 1; i += 1) {
                    if (!/\s$/.test(rows[i])) bad.push(`${text} -> ${rows.join(" | ")}`);
                }
            }
            return bad;
        });
        if (split.length) throw new Error(`a tile name is cut in half at ${size.tag}: ${split.join(", ")}`);
        console.log(`  ${size.tag}: every tile name is whole`);

        // 3. close with Escape
        if (!(await panel.isVisible())) await apps.click();
        await panel.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
        await page.waitForTimeout(300);
        await shot(page, `${size.tag}-4-closed-with-escape`);

        // 4. close with a click outside
        await apps.click();
        await panel.waitFor({ state: "visible" });
        await page.mouse.click(Math.round(size.width * 0.7), Math.round(size.height * 0.5));
        await panel.waitFor({ state: "hidden" });
        await page.waitForTimeout(300);
        await shot(page, `${size.tag}-5-closed-by-clicking-outside`);

        // 5. close by changing page
        await apps.click();
        await panel.waitFor({ state: "visible" });
        await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Files" }).click();
        await panel.waitFor({ state: "hidden" });
        await page.waitForTimeout(600);
        await shot(page, `${size.tag}-6-closed-by-changing-page`);

        await ctx.close();
    }

    await browser.close();

    console.log("\nScreenshots written:");
    for (const f of written) console.log("  " + f);
}

run().catch((e) => {
    console.error("\nFAILED: " + e.message);
    process.exit(1);
});
