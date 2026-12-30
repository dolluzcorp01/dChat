// The Apps launcher, as the frozen F1 "Apps and Mailbox" screen draws it.
//
// The two halves that matter are "a staff member sees their granted apps"
// and "a client sees no Apps icon at all". The second is the one worth a
// test: a client being handed a shortcut into a Dolluz app is the kind of
// mistake nobody notices until it is embarrassing.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

const NEEDS_SQL =
    "The Apps panel is not in the rail. Two ordinary causes: handover 020 has "
    + "not been run against your local dchat database, so there are no tiles to "
    + "show; or the staff test account has not been granted a single app in "
    + "dAdmin > Access Center > App Configuration. Run 020, grant the account "
    + "one app, and run this again.";

test.describe("the Apps launcher", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    test.describe("staff", () => {
        test.use({ storageState: STATE.staff });

        test("the panel opens from the rail and every tile can be opened", async ({ page }) => {
            await page.goto("/chats");

            const rail = page.getByRole("navigation", { name: "Main" });
            await expect(rail).toBeVisible();

            const apps = rail.getByRole("button", { name: "Apps" });
            await expect(apps, NEEDS_SQL).toBeVisible();

            // Closed until it is asked for.
            const panel = page.getByRole("dialog", { name: "Apps" });
            await expect(panel).toBeHidden();

            // A pointer on the thing you click, as CLAUDE.md asks everywhere.
            await expect(apps).toHaveCSS("cursor", "pointer");

            await apps.click();
            await expect(panel).toBeVisible();
            await expect(panel.getByText("Opens in a new tab")).toBeVisible();

            // REPORTED 22 DECEMBER, AND THE REASON THIS CHECK EXISTS.
            // The panel used to be a child of the rail's scrolling list.
            // Opening it gave the rail a vertical AND a horizontal
            // scrollbar, pushed Escalations out of sight, and clipped the
            // panel to an 84px strip where it could not be seen at all.
            // It has to live outside the rail, beside it, as F1 page 9
            // draws it.
            const where = await page.evaluate(() => {
                const rail = document.querySelector(".dz-rail");
                const list = document.querySelector(".dz-rail-links");
                const box = document.querySelector(".dz-apps-panel");
                return {
                    insideTheRail: rail.contains(box),
                    railRight: Math.round(rail.getBoundingClientRect().right),
                    panelLeft: Math.round(box.getBoundingClientRect().left),
                    scrollsDown: list.scrollHeight > list.clientHeight + 1,
                    scrollsAcross: list.scrollWidth > list.clientWidth + 1,
                };
            });

            expect(where.insideTheRail, "the panel must not be inside the rail").toBe(false);
            expect(where.panelLeft, "the panel must sit beside the rail, not over it")
                .toBeGreaterThanOrEqual(where.railRight);
            expect(where.scrollsDown, "the rail must not scroll with the panel open").toBe(false);
            expect(where.scrollsAcross, "the rail must never scroll sideways").toBe(false);

            // And no app name may be cut in half, the same rule the rail
            // labels follow. "dAttendance" read "dAttendanc e" at 340px.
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
            expect(split, "an app name is cut in half").toEqual([]);

            const tiles = panel.locator("a.dz-app-tile");
            await expect(tiles.first()).toBeVisible();
            const count = await tiles.count();
            expect(count, "a panel with no tiles should never have been drawn").toBeGreaterThan(0);

            for (let i = 0; i < count; i += 1) {
                const tile = tiles.nth(i);
                // Every tile goes somewhere, in a new tab, and says so.
                await expect(tile).toHaveAttribute("target", "_blank");
                await expect(tile).toHaveCSS("cursor", "pointer");
                const href = await tile.getAttribute("href");
                expect(href, "a tile with nowhere to go must never be drawn").toMatch(/^https?:\/\/.+/);
            }

            await expect(
                panel.getByText("Showing the apps granted to you in Access Center.")
            ).toBeVisible();
        });

        // Reported on 22 December: Apps arrived wearing the browser's own
        // button styles, so it read as a grey box with a border, half the
        // width of its neighbours and not centred. It is the only entry in
        // the rail that is a button rather than a link, so it is the only
        // one that can drift like this, and nothing but a test will notice
        // if it does again.
        test("the Apps entry is the same as every other rail entry", async ({ page }) => {
            await page.goto("/chats");

            const rail = page.getByRole("navigation", { name: "Main" });
            const apps = rail.getByRole("button", { name: "Apps" });
            const files = rail.getByRole("link", { name: "Files" });
            await expect(apps).toBeVisible();

            const box = async (thing) => {
                const b = await thing.boundingBox();
                return { w: Math.round(b.width), h: Math.round(b.height) };
            };

            // Same size as a link beside it.
            expect(await box(apps)).toEqual(await box(files));

            // No grey fill and no border of its own at rest.
            await expect(apps).toHaveCSS("border-top-width", "0px");
            const resting = await apps.evaluate((el) => getComputedStyle(el).backgroundColor);
            const restingLink = await files.evaluate((el) => getComputedStyle(el).backgroundColor);
            expect(resting).toBe(restingLink);

            // And it answers to the pointer exactly as the link does. The
            // fill fades in over 150ms, so the colour is read after it has
            // settled: reading mid-fade compares two points on the same
            // animation and fails for no reason.
            const settledFill = async (thing) => {
                await thing.hover();
                await page.waitForTimeout(400);
                return thing.evaluate((el) => getComputedStyle(el).backgroundColor);
            };

            const hovered = await settledFill(apps);
            const hoveredLink = await settledFill(files);
            expect(hovered).toBe(hoveredLink);
            expect(hovered).not.toBe(resting);

            // A mouse click must not leave a focus ring behind. The ring is
            // for somebody using the keyboard.
            await apps.click();
            expect(
                await apps.evaluate((el) => el.matches(":focus-visible")),
                "a mouse click should not leave a focus ring"
            ).toBe(false);
            await page.keyboard.press("Escape");
        });

        // Reported in the same breath: on a shorter window the rail grew a
        // scrollbar and labels broke inside a word, "Escalatio ns" and
        // "Comman d centre". Checked at the sizes sir named, 125% browser
        // zoom among them, which is the one that actually overflowed.
        test("the rail fits every laptop size, with no scrollbar and no broken words", async ({ page }) => {
            // Height is the page's, not the screen's: a 768 tall screen
            // gives a browser about 648 of page, and at 125% zoom the page
            // sees 518 CSS pixels.
            const SIZES = [
                { what: "1366x768", width: 1366, height: 648 },
                { what: "1280x720", width: 1280, height: 600 },
                { what: "1920x1080", width: 1920, height: 960 },
                { what: "1366x768 at 125%", width: 1093, height: 518 },
            ];

            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

            for (const size of SIZES) {
                await page.setViewportSize({ width: size.width, height: size.height });
                await page.waitForTimeout(250);

                const scrolls = await page.evaluate(() => {
                    const list = document.querySelector(".dz-rail-links");
                    return { wanted: list.scrollHeight, got: list.clientHeight };
                });
                expect(
                    scrolls.wanted,
                    `the rail scrolls at ${size.what}: it wants ${scrolls.wanted}px and has ${scrolls.got}px`
                ).toBeLessThanOrEqual(scrolls.got + 1);

                // Every label is read back line by line. A line that is not
                // the last and does not end in a space means a word was cut
                // in half.
                const broken = await page.evaluate(() => {
                    const bad = [];
                    for (const el of document.querySelectorAll(".dz-rail .dz-rail-label")) {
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
                expect(broken, `a word is broken in half at ${size.what}`).toEqual([]);

                // And every entry still shows its icon and its words, which
                // is what the rail is for.
                const labels = await page.locator(".dz-rail .dz-rail-label").allTextContents();
                expect(labels, `the rail lost entries at ${size.what}`).toContain("Command centre");
            }
        });

        test("it closes on Escape and on a click outside", async ({ page }) => {
            await page.goto("/chats");

            const apps = page.getByRole("navigation", { name: "Main" })
                .getByRole("button", { name: "Apps" });
            const panel = page.getByRole("dialog", { name: "Apps" });

            await apps.click();
            await expect(panel).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(panel).toBeHidden();

            await apps.click();
            await expect(panel).toBeVisible();
            await page.locator("main.dz-main").click({ position: { x: 20, y: 20 } });
            await expect(panel).toBeHidden();
        });
    });

    test.describe("client", () => {
        test.use({ storageState: STATE.client });

        test("a client has no Apps icon and no way to the panel", async ({ page }) => {
            await page.goto("/chats");

            const rail = page.getByRole("navigation", { name: "Main" });
            await expect(rail).toBeVisible();

            await expect(
                rail.getByRole("button", { name: "Apps" }),
                "a client must not be offered a shortcut into a Dolluz app"
            ).toHaveCount(0);

            // Nor by going straight at the address. The page is reachable,
            // because the phone overflow uses it, but it has nothing in it
            // and says so rather than drawing an empty grid.
            await page.goto("/apps");
            await expect(page.getByRole("dialog", { name: "Apps" })).toHaveCount(0);
            await expect(page.locator("a.dz-app-tile")).toHaveCount(0);
            await expect(
                page.getByText("No apps have been shared with you yet.")
            ).toBeVisible();
        });
    });
});
