// THE TWO HOUSE RULES, ON EVERY PAGE SOMEBODY LANDS ON.
//
// From CLAUDE.md: a disabled button says what is missing, and everything
// clickable shows a pointer and hovers. They are easy to keep and easy to
// forget, which is why they are a test and not a note.
//
// One pass over the pages rather than two. The server allows 300 requests
// a minute from one machine and loading every page twice to ask two
// questions is a waste of a budget the rest of the suite needs.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { staff, MISSING } = require("./accounts");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

settleBetweenTests(test);
settleBeforeFile(test);

// Walked to through the rail, the way a person moves around the app. A
// fresh page load for each would boot the whole app four times over and
// spend seventeen requests a time, which the 300 a minute the server
// allows does not need spending on a styling check.
// In rail order, which R2 changed to Chats, Files, People, Escalations.
const PAGES = ["Chats", "Files", "People", "Escalations"];

test.describe("the basics, everywhere", () => {
    test.skip(!staff.ready, MISSING);

    test("a pointer on everything clickable, and no silent grey button", async ({ browser }) => {
        const ctx = await browser.newContext({ storageState: STATE.staff });
        const page = await ctx.newPage();
        try {
            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible({ timeout: 25000 });

            for (const where of PAGES) {
                await page.getByRole("link", { name: new RegExp(`^${where}`) }).first().click();
                await page.waitForTimeout(1800);

                const found = await page.evaluate(() => {
                    const noPointer = [];
                    const silent = [];

                    for (const el of document.querySelectorAll("button:not(:disabled), a[href], [role=button]")) {
                        const box = el.getBoundingClientRect();
                        if (box.width === 0 || box.height === 0) continue;
                        if (getComputedStyle(el).cursor !== "pointer") {
                            noPointer.push((el.textContent || el.getAttribute("aria-label") || el.className || "?")
                                .trim().slice(0, 30));
                        }
                    }

                    // A disabled button has to say what it is waiting for,
                    // somewhere a person can read it: its own title, or a
                    // line beside it.
                    for (const el of document.querySelectorAll("button:disabled")) {
                        const box = el.getBoundingClientRect();
                        if (box.width === 0 || box.height === 0) continue;
                        const near = el.parentElement ? el.parentElement.textContent || "" : "";
                        const said = (el.title || "").trim()
                            || (el.getAttribute("aria-describedby") || "").trim()
                            || (near.replace(el.textContent || "", "").trim().length > 8);
                        if (!said) silent.push((el.textContent || "?").trim().slice(0, 30));
                    }

                    return { noPointer, silent };
                });

                expect(found.noPointer, `on ${where} these are clickable with no pointer: ${found.noPointer.join(" | ")}`)
                    .toEqual([]);
                expect(found.silent, `on ${where} these buttons are grey and silent: ${found.silent.join(" | ")}`)
                    .toEqual([]);
            }
        } finally {
            await ctx.close();
        }
    });
});
