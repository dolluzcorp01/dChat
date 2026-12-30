// R2. An escalation is raised on the Escalations page and nowhere else.
//
// Until now there were two other ways in: a button beside Send in every
// chat, and one on the hover toolbar of every single message. Both are
// gone, and so is the Escalated chip and the marker it put on a chat row,
// because an escalation no longer belongs to a chat at all.
//
// Also here, because they shipped in the same round: the rail order, and
// the audit log table fitting inside its panel.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

// The order Shoban set on 22 December. Tickets slots in second in R7,
// which is why it is not here yet: a rail entry that goes nowhere is
// worse than one that is not there.
const RAIL_ORDER = ["Chats", "Files", "People", "Escalations"];

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768 at 125%", width: 1093, height: 518 },
];

test.describe("escalations are out of the chats", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    test.describe("staff", () => {
        test.use({ storageState: STATE.staff });

        test("no chat offers Escalate, beside Send or on a message", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

            // Open the first chat there is, so the composer and at least
            // one message are really on the screen.
            const room = page.locator(".dz-room").first();
            await expect(room).toBeVisible();
            await room.click();
            await expect(page.locator(".dz-composer, .dz-composer-actions").first()).toBeVisible();

            // Nothing called Escalate anywhere on the screen.
            await expect(page.getByRole("button", { name: /^Escalate/i })).toHaveCount(0);

            // And not hiding in a hover toolbar either: hover a message
            // and look again. The toolbar only exists while hovered, which
            // is exactly why a plain count would have missed it.
            const message = page.locator(".dz-message").first();
            if (await message.count()) {
                await message.locator(".dz-message-main").hover();
                await page.waitForTimeout(400);
                await expect(page.getByRole("button", { name: /Escalate this message/i })).toHaveCount(0);
                await expect(page.getByRole("button", { name: /^Escalate/i })).toHaveCount(0);
            }
        });

        test("the chat list chips are All, Unread and Groups, with no Escalated", async ({ page }) => {
            await page.goto("/chats");
            const chips = page.locator(".dz-list .dz-chip");
            await expect(chips.first()).toBeVisible();

            const labels = (await chips.allTextContents()).map((t) => t.trim().replace(/\s+\d+$/, ""));
            // Tasks and Mentions arrived with Tickets part 3. Escalated is
            // the one that must never come back: an escalation is raised on
            // its own page and does not belong to a chat.
            expect(labels).toEqual(["All", "Unread", "Groups", "Tasks", "Mentions"]);
            expect(labels.join(" ")).not.toMatch(/Escalated/i);
        });

        test("no chat row carries an Escalated marker", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.locator(".dz-room").first()).toBeVisible();
            await expect(page.locator(".dz-room-escalated")).toHaveCount(0);
        });

        test("the rail reads Chats, Files, People, Escalations", async ({ page }) => {
            await page.goto("/chats");
            const rail = page.getByRole("navigation", { name: "Main" });
            await expect(rail).toBeVisible();

            // The badge rides in FRONT of the label and the screen reader
            // text follows it, so an entry with two open escalations reads
            // "2Escalations, 2 open". Strip the leading count and keep
            // what comes before the comma, which is the label itself.
            const labels = await rail.locator(".dz-rail-link").allTextContents();
            const trimmed = labels.map((t) =>
                t.trim().replace(/\s+/g, " ").replace(/^\d+/, "").split(",")[0].trim());

            // The rail is in the document twice at every width: once as
            // the rail and once as the phone tab bar, because CSS decides
            // which is visible and a headless browser has no opinion. So
            // only the first run of entries is the rail.
            const firstRail = trimmed.slice(0, trimmed.lastIndexOf("Command centre") + 1);

            const positions = RAIL_ORDER.map((name) => firstRail.indexOf(name));
            expect(positions.every((i) => i >= 0), `rail reads ${firstRail.join(", ")}`).toBe(true);
            expect(positions, `rail reads ${firstRail.join(", ")}`)
                .toEqual([...positions].sort((a, b) => a - b));
            expect(firstRail[0]).toBe("Chats");

            // Escalations moved down, out of second place. That is the
            // whole point of the reorder, so it is worth saying out loud
            // rather than leaving it implied by the sort above.
            expect(firstRail.indexOf("Escalations")).toBeGreaterThan(firstRail.indexOf("People"));
        });

        test("the Escalations page still raises one, and says it is the only place", async ({ page }) => {
            await page.goto("/escalations");
            // The form is open where it stands: there is no button that
            // opens it any more, so what is checked is the form itself
            // and the button that sends it.
            await expect(page.getByLabel("What needs attention?")).toBeVisible();
            const raise = page.locator(".dz-esc-side")
                .getByRole("button", { name: /Raise escalation/ });
            await expect(raise).toBeVisible();

            // An empty form means a grey button, and a grey button says
            // what it is waiting for rather than offering a pointer.
            await expect(raise).toBeDisabled();
            await expect(raise).toHaveAttribute("title", /Say what the problem is/);
            await expect(raise).toHaveCSS("cursor", "not-allowed");

            // The pointer rule is checked on a control that is live from
            // the start. Raise escalation goes on waiting for the team
            // after the title is typed, for an account in more than one,
            // and a test that filled the whole form to look at a cursor
            // would be a test about something else.
            await expect(page.locator(".dz-esc-side")
                .getByRole("button", { name: "General", exact: true }))
                .toHaveCSS("cursor", "pointer");

            // The card used to tell people to press Escalate in a chat.
            await expect(page.getByText(/press Escalate on any message/i)).toHaveCount(0);
            await expect(page.getByText(/one place an escalation is raised/i)).toBeVisible();
        });

        // The audit table wanted 1171px inside a 1050px panel and lost its
        // IP column off the right at every window size. Measured, not
        // eyeballed: a screenshot cannot tell a clipped column from a
        // narrow one.
        for (const size of SIZES) {
            test(`the audit log fits its panel at ${size.tag}`, async ({ page }) => {
                await page.setViewportSize({ width: size.width, height: size.height });
                await page.goto("/command-centre?view=audit");
                await expect(page.locator(".dz-cc-table")).toBeVisible();
                await page.waitForTimeout(800);

                const m = await page.evaluate(() => {
                    const wrap = document.querySelector(".dz-cc-tablewrap");
                    return {
                        over: wrap.scrollWidth - wrap.clientWidth,
                        columns: document.querySelectorAll(".dz-cc-table thead th").length,
                    };
                });
                expect(m.over, `the table overflows its panel by ${m.over}px`).toBeLessThanOrEqual(1);
                // All seven, including the IP column that used to be the
                // one pushed out of sight.
                expect(m.columns).toBe(7);
                await expect(page.getByRole("columnheader", { name: "IP" })).toBeVisible();
            });
        }
    });

    test.describe("client", () => {
        test.use({ storageState: STATE.client });

        test("a client has no Escalate in a chat either, and can still raise one", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
            await expect(page.getByRole("button", { name: /^Escalate/i })).toHaveCount(0);
            await expect(page.locator(".dz-room-escalated")).toHaveCount(0);

            // The page is still theirs to use: any user may raise one.
            await page.goto("/escalations");
            await expect(page.getByLabel("What needs attention?")).toBeVisible();
            await expect(page.locator(".dz-esc-side")
                .getByRole("button", { name: /Raise escalation/ })).toBeVisible();
        });
    });
});
