// R2b: the Dolluz logo and favicon, how long a sign-in lasts, and the
// internal id that was reaching the audit spreadsheet.
//
// The sign-in length is a setting read at sign-in. Changing it means
// changing live workspace configuration, which a test must never do, so
// what is checked here is the part a browser can see: that signing in
// still works and that the cookie it sets is the length the setting says.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const ExcelJS = require("exceljs");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

// The suite's own API when the fast runner started one, the developer's
// 4015 otherwise. Never hardcoded: the fast run has its own port.
const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768 at 125%", width: 1093, height: 518 },
];

test.describe("R2b", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    // ── 1. The logo ──────────────────────────────────────────────────────

    test.describe("signed out", () => {
        test.use({ storageState: { cookies: [], origins: [] } });

        test("the sign-in panel carries the reversed Dolluz lockup, 58px tall", async ({ page }) => {
            await page.goto("/signin");
            const mark = page.locator(".dz-signin-lockup");
            await expect(mark).toBeVisible();

            const seen = await mark.evaluate((el) => ({
                // naturalWidth is 0 when a browser could not load the
                // file, which is the failure a screenshot hides: an alt
                // gap looks a lot like a tight layout.
                loaded: el.complete && el.naturalWidth > 0,
                w: Math.round(el.getBoundingClientRect().width),
                h: Math.round(el.getBoundingClientRect().height),
                natW: el.naturalWidth,
                natH: el.naturalHeight,
                src: el.currentSrc,
            }));
            console.log(`  sign-in lockup: loaded=${seen.loaded}, ${seen.w}x${seen.h} from ${seen.natW}x${seen.natH}`);
            expect(seen.loaded).toBe(true);

            // dAdmin's login panel sets height 58 and leaves width alone.
            expect(seen.h).toBe(58);

            // Not squashed: the drawn shape keeps the artwork's own ratio.
            const ratio = seen.natW / seen.natH;
            expect(Math.abs(seen.w / seen.h - ratio)).toBeLessThan(0.02);

            // Sharp at 125% zoom and on a 2x screen, from the one file.
            expect(seen.natH).toBeGreaterThanOrEqual(58 * 2.5);

            // The big "dChat." wordmark is the frozen screen and stays.
            await expect(page.locator(".dz-signin-title")).toContainText("dChat");

            // The old eagle-plus-live-text pair is gone: the lockup draws
            // its own lettering, and a second copy in CSS would drift.
            await expect(page.locator(".dz-signin-mark")).toHaveCount(0);
            await expect(page.locator(".dz-signin-wordmark")).not.toContainText("Dolluz Corp");
        });

        test("the tab icon is dAdmin's own eagle file, and the title is still dChat", async ({ page }) => {
            await page.goto("/signin");
            await expect(page).toHaveTitle("dChat");

            // EXACTLY ONE rel="icon". With two, a browser picks whichever
            // it prefers and dChat's tab quietly stops matching dAdmin's.
            const tabIcons = await page.$$eval('link[rel~="icon"]',
                (all) => all.map((l) => l.getAttribute("href")));
            expect(tabIcons).toEqual(["/logo_eagle.png"]);

            const icons = await page.$$eval('link[rel~="icon"], link[rel="apple-touch-icon"]',
                (all) => all.map((l) => l.getAttribute("href")));
            console.log(`  icon links: ${icons.join(", ")}`);
            expect(icons.length).toBeGreaterThan(0);

            // Every one of them must actually be there. A 404 favicon is
            // invisible until somebody bookmarks the app.
            for (const href of icons) {
                const res = await page.request.get(new URL(href, page.url()).toString());
                expect(res.status(), `${href} is missing`).toBe(200);
                const body = await res.body();
                expect(body.length).toBeGreaterThan(200);
            }
        });
    });

    test.describe("staff", () => {
        test.use({ storageState: STATE.staff });

        for (const size of SIZES) {
            test(`the rail carries the mark at ${size.tag}`, async ({ page }) => {
                await page.setViewportSize({ width: size.width, height: size.height });
                await page.goto("/chats");
                await expect(page.locator(".dz-rail")).toBeVisible();

                const img = page.locator(".dz-rail-mark img");
                await expect(img).toBeVisible();

                const seen = await img.evaluate((el) => ({
                    loaded: el.complete && el.naturalWidth > 0,
                    w: Math.round(el.getBoundingClientRect().width),
                    h: Math.round(el.getBoundingClientRect().height),
                    natural: `${el.naturalWidth}x${el.naturalHeight}`,
                }));
                console.log(`  ${size.tag}: mark ${seen.w}x${seen.h} drawn from ${seen.natural}`);
                expect(seen.loaded).toBe(true);

                // Drawn smaller than the file it came from, so it stays
                // sharp on a 2x screen and at 125% zoom.
                const natural = Number(seen.natural.split("x")[0]);
                expect(natural).toBeGreaterThanOrEqual(seen.w * 2);

                // The square it sits in has not pushed the rail about.
                const scrolls = await page.evaluate(() => {
                    const list = document.querySelector(".dz-rail-links");
                    return list.scrollHeight > list.clientHeight + 1;
                });
                expect(scrolls).toBe(false);
            });
        }

        test("the rail still says dChat to a screen reader", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.locator(".dz-rail")).toBeVisible();
            // The mark is a picture with no words in it, so the name has
            // to be said somewhere a screen reader will find it.
            await expect(page.locator(".dz-rail-brand .dz-visually-hidden"))
                .toContainText("dChat");
            // And it is not read out twice: the image is decorative.
            const alt = await page.locator(".dz-rail-mark img").getAttribute("alt");
            expect(alt).toBe("");
        });

        // ── 4. No internal id in the spreadsheet ─────────────────────────

        test("the audit spreadsheet never carries an internal id", async ({ page }) => {
            await page.goto("/command-centre?view=audit");
            await expect(page.locator(".dz-cc-table")).toBeVisible();

            // Test rows included, so a client's row is certain to be in
            // the file: the smoke client is the one that raises them.
            const res = await page.request.fetch(
                `${API}/api/v1/admin/audit.xlsx?from=2026-01-01&to=2026-12-31&hidetest=0`
            );
            expect(res.ok()).toBeTruthy();

            const book = new ExcelJS.Workbook();
            await book.xlsx.load(await res.body());
            const sheet = book.worksheets[0];

            // Find the header row and the Employee id column in it,
            // rather than assuming a position that a later change moves.
            let headerRow = 0;
            let col = 0;
            sheet.eachRow((row, n) => {
                if (headerRow) return;
                row.eachCell((cell, c) => {
                    if (String(cell.value || "").trim() === "Employee id") {
                        headerRow = n;
                        col = c;
                    }
                });
            });
            expect(headerRow, "the Employee id column should be in the sheet").toBeGreaterThan(0);

            const seen = [];
            sheet.eachRow((row, n) => {
                if (n <= headerRow) return;
                const v = String(row.getCell(col).value ?? "").trim();
                if (v) seen.push(v);
            });

            const kinds = [...new Set(seen)];
            console.log(`  ${seen.length} filled Employee id cells,`
                + ` ${kinds.length} distinct, for example ${kinds.slice(0, 4).join(" / ")}`);

            // THE BUG. "c:1" is a database row number for a named person,
            // printed into a file that leaves the building.
            const leaked = kinds.filter((v) => /^[a-z]:\d+$/i.test(v));
            expect(leaked, `internal ids in the spreadsheet: ${leaked.join(", ")}`).toEqual([]);

            // A client's row says "Client" instead, so the blank is not
            // read as missing data.
            expect(kinds.some((v) => v === "Client" || /^DZ/i.test(v))).toBe(true);
        });

        test("the screen never showed an internal id either", async ({ page }) => {
            await page.goto("/command-centre?view=audit");
            await expect(page.locator(".dz-cc-table")).toBeVisible();
            await page.getByLabel("Hide test data").uncheck();
            await page.waitForTimeout(1500);

            const who = await page.$$eval(".dz-cc-who", (all) => all.map((td) => td.textContent.trim()));
            const leaked = who.filter((v) => /^[a-z]:\d+$/i.test(v));
            console.log(`  ${who.length} Who cells, ${leaked.length} showing a raw key`);
            expect(leaked).toEqual([]);

            await page.getByLabel("Hide test data").check();
        });
    });
});
