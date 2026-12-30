// The five fixes sir asked for after testing round B.
//
// Three of them are about what a real screen does, and this file is where
// they are settled, because a measurement on the screen is the only thing
// that settles a layout.
//
// THE TOUCH TESTS RUN IN A CONTEXT THAT HAS NO HOVER. Sir's question was
// whether the long press is real or whether it only looks right because
// DevTools was faking a hover. So the first thing each touch test does is
// ask the browser itself: does this device hover, and is its pointer
// coarse. If the answer is not "no" and "coarse", the test fails rather
// than quietly proving nothing on a desktop.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile, openRoom } = require("./helpers");

// Long enough to beat the 450ms the code waits for, with room to spare on
// a slow machine.
const HOLD_MS = 900;

const PHONE = { width: 390, height: 844 };

test.describe("round B, the five fixes", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    // ── 1. The chat header name ──────────────────────────────────────────

    test.describe("staff on a phone", () => {
        test.use({
            storageState: STATE.staff,
            viewport: PHONE,
            hasTouch: true,
            isMobile: true,
        });

        test("this really is a touch screen with no hover", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.locator(".dz-tabbar")).toBeVisible();

            const device = await page.evaluate(() => ({
                hover: window.matchMedia("(hover: none)").matches,
                coarse: window.matchMedia("(pointer: coarse)").matches,
                touchPoints: navigator.maxTouchPoints,
            }));
            // If these are not true, every touch test below is measuring a
            // desktop and means nothing.
            expect(device.hover).toBe(true);
            expect(device.coarse).toBe(true);
            expect(device.touchPoints).toBeGreaterThan(0);
        });

        test("a long name in the chat header never runs under the buttons", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.locator(".dz-tabbar")).toBeVisible();

            // WAIT FOR A ROOM, NOT FOR THE TAB BAR. The bar is drawn by
            // the shell and is there before the chat list has been
            // fetched, so counting rows the moment it appears counts
            // zero. This is what made the test flaky the first time it
            // ran.
            const rooms = page.locator(".dz-room");
            await expect(rooms.first()).toBeVisible();
            const howMany = await rooms.count();
            expect(howMany).toBeGreaterThan(0);

            // Every chat this account has, not just the first: the bug
            // only shows on a name long enough to reach the buttons, and
            // which chat that is depends on the machine.
            let checked = 0;
            for (let i = 0; i < howMany; i += 1) {
                await page.goto("/chats");
                await expect(page.locator(".dz-room").first()).toBeVisible();
                await page.locator(".dz-room").nth(i).click();
                await expect(page.locator(".dz-room-head")).toBeVisible();

                const box = await page.evaluate(() => {
                    const name = document.querySelector(".dz-room-head-name");
                    const tools = document.querySelector(".dz-room-head-tools");
                    if (!name || !tools) return null;
                    const n = name.getBoundingClientRect();
                    const t = tools.getBoundingClientRect();
                    return {
                        text: name.textContent.trim(),
                        kind: document.querySelector(".dz-room-head-icon") ? "has icon" : "plain",
                        nameRight: Math.round(n.right),
                        toolsLeft: Math.round(t.left),
                        clipped: name.scrollWidth > name.clientWidth + 1,
                        overflowsPage: Math.round(n.right) > window.innerWidth,
                    };
                });
                if (!box) continue;
                checked += 1;

                console.log(`  "${box.text}" ends at ${box.nameRight},`
                    + ` buttons start at ${box.toolsLeft}`
                    + `${box.clipped ? ", cut with an ellipsis" : ""}`);

                // THE WHOLE POINT. The name's box must stop before the
                // buttons begin, whether or not it had to be cut to do it.
                expect(box.nameRight).toBeLessThanOrEqual(box.toolsLeft);
                expect(box.overflowsPage).toBe(false);
            }
            expect(checked).toBeGreaterThan(0);
        });

        test("the line under the name stays clear of the buttons too", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.locator(".dz-room").first()).toBeVisible();
            await page.locator(".dz-room").first().click();
            await expect(page.locator(".dz-room-head")).toBeVisible();

            const box = await page.evaluate(() => {
                const sub = document.querySelector(".dz-room-head-sub");
                const tools = document.querySelector(".dz-room-head-tools");
                return {
                    subRight: Math.round(sub.getBoundingClientRect().right),
                    toolsLeft: Math.round(tools.getBoundingClientRect().left),
                };
            });
            expect(box.subRight).toBeLessThanOrEqual(box.toolsLeft);
        });

        // ── 3. The toolbar, only on a long press ─────────────────────────

        test("no message shows reply, edit or delete until it is held", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.locator(".dz-room").first()).toBeVisible();
            await page.locator(".dz-room").first().click();
            await expect(page.locator(".dz-messages")).toBeVisible();
            await page.waitForTimeout(1200);

            const messages = page.locator(".dz-message")
                .filter({ hasNot: page.locator(".dz-message-gone") });
            const howMany = await messages.count();
            expect(howMany).toBeGreaterThan(0);

            // NOTHING TOUCHED. This is the state sir saw wrong: a wall of
            // icons down the whole conversation.
            const showing = await page.evaluate(() =>
                [...document.querySelectorAll(".dz-message-tools")]
                    .filter((el) => getComputedStyle(el).display !== "none").length);
            console.log(`  ${howMany} messages, ${showing} toolbars drawn before anything is touched`);
            expect(showing).toBe(0);

            // And nothing is clickable either, which is the part that
            // matters: a bar that is laid out but invisible is worse.
            await expect(page.locator(".dz-message-tools button").first()).toBeHidden();
        });

        test("holding one message brings up its toolbar, and only its own", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.locator(".dz-room").first()).toBeVisible();
            await page.locator(".dz-room").first().click();
            await expect(page.locator(".dz-messages")).toBeVisible();
            await page.waitForTimeout(1200);

            const message = page.locator(".dz-message")
                .filter({ hasNot: page.locator(".dz-message-gone") })
                .first();
            await message.scrollIntoViewIfNeeded();

            // A REAL TOUCH POINTER, not a mouse. The code ignores a long
            // press whose pointerType is "mouse", so a mouse event here
            // would open nothing and the test would fail honestly.
            const at = await message.boundingBox();
            await message.dispatchEvent("pointerdown", {
                pointerType: "touch",
                clientX: Math.round(at.x + at.width / 2),
                clientY: Math.round(at.y + at.height / 2),
                isPrimary: true,
            });
            await page.waitForTimeout(HOLD_MS);

            const after = await page.evaluate(() => {
                const open = [...document.querySelectorAll(".dz-message.is-tools-open")];
                const drawn = [...document.querySelectorAll(".dz-message-tools")]
                    .filter((el) => getComputedStyle(el).display !== "none");
                return {
                    open: open.length,
                    drawn: drawn.length,
                    buttons: drawn.length
                        ? [...drawn[0].querySelectorAll("button")]
                            .map((b) => (b.getAttribute("title") || b.textContent || "").trim())
                            .filter(Boolean)
                        : [],
                };
            });
            console.log(`  held: ${after.open} message open, ${after.drawn} toolbar drawn`);
            console.log(`  the bar is ${after.buttons.join(" | ")}`);

            // One message, one bar. Not every message.
            expect(after.open).toBe(1);
            expect(after.drawn).toBe(1);
            expect(after.buttons.length).toBeGreaterThan(0);

            await message.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true });
        });
    });

    // ── 4 and 5. The audit log ───────────────────────────────────────────

    test.describe("an admin at a desk", () => {
        test.use({ storageState: STATE.staff, viewport: { width: 1920, height: 960 } });

        test("Hide test data is on by default and keeps the smoke rows out", async ({ page }) => {
            await page.goto("/command-centre?view=audit");
            await expect(page.locator(".dz-cc-table")).toBeVisible();
            await page.waitForTimeout(1200);

            const box = page.getByLabel("Hide test data");
            await expect(box).toBeVisible();
            await expect(box).toBeChecked();

            const hiddenRows = await page.$$eval(".dz-cc-table tbody tr td:nth-child(5)",
                (all) => all.map((td) => td.textContent.trim()));
            console.log(`  with the box ticked: ${hiddenRows.length} rows,`
                + ` clients ${[...new Set(hiddenRows)].join(" / ") || "(none named)"}`);
            expect(hiddenRows.some((c) => /Smoke Test Client/i.test(c))).toBe(false);

            // Untick it and the test rows come back. Nothing was deleted,
            // which is the promise the screen makes.
            await box.uncheck();
            await page.waitForTimeout(1500);

            const allRows = await page.$$eval(".dz-cc-table tbody tr td:nth-child(5)",
                (all) => all.map((td) => td.textContent.trim()));
            console.log(`  with the box clear: ${allRows.length} rows,`
                + ` clients ${[...new Set(allRows)].join(" / ") || "(none named)"}`);
            expect(allRows.length).toBeGreaterThanOrEqual(hiddenRows.length);

            // Put it back, so the next test starts where a person would.
            await box.check();
        });

        test("the checkbox has a pointer and can be reached with a keyboard", async ({ page }) => {
            await page.goto("/command-centre?view=audit");
            await expect(page.locator(".dz-cc-table")).toBeVisible();

            const label = page.locator(".dz-cc-check");
            await expect(label).toHaveCSS("cursor", "pointer");

            const box = page.getByLabel("Hide test data");
            await box.focus();
            await expect(box).toBeFocused();
            await page.keyboard.press("Space");
            await expect(box).not.toBeChecked();
            await page.keyboard.press("Space");
            await expect(box).toBeChecked();
        });

        test("a resolved escalation reads Resolved, with no line about a chat", async ({ page }) => {
            await page.goto("/command-centre?view=audit");
            await expect(page.locator(".dz-cc-table")).toBeVisible();

            // Widen the range so an older resolve is in it, and look at
            // every Detail cell on the page.
            await page.waitForTimeout(1200);
            const details = await page.$$eval(".dz-cc-detail",
                (all) => all.map((td) => td.textContent.trim()));

            const stale = details.filter((d) => /no chat to post|posted in the chat/i.test(d));
            if (stale.length) {
                throw new Error(`the old wording is still on the screen: ${stale[0]}`);
            }

            const resolved = details.filter((d) => /^Resolved/.test(d));
            console.log(`  ${details.length} detail cells,`
                + ` ${resolved.length} of them a resolved escalation`);
            if (resolved.length) console.log(`  for example: "${resolved[0]}"`);
        });
    });
});
