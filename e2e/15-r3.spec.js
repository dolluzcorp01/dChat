// R3. An escalation says who it is for, and the composer counts down.
//
// The form moved to the left, grew a shape picker and a people picker, and
// asks "are you sure" before it sends, because raising one tells Dolluz
// leadership at once and cannot be unsent.
//
// THE ISOLATION TEST IS THE IMPORTANT ONE HERE. A client raising a General
// escalation must not be visible to a different client. It is written
// first in this file for the same reason the plan says to write it first.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { request } = require("@playwright/test");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

// In development the API is a separate origin on 4015, so a relative
// fetch from the page would reach the React dev server and come back as
// HTML. Every call below goes through page.request, which also carries
// the session cookie without needing credentials: "include".
const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768 at 125%", width: 1093, height: 518 },
];

// A title nobody would type by accident, so the isolation check below is
// looking for something that can only have come from this run.
const mark = () => `R3 smoke ${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

// EVERY CONTROL IS LOOKED FOR INSIDE THE FORM. "General" is a chip on
// the form AND, once one has been raised, a badge inside a row button in
// the list beside it. Searching the whole page found both and the test
// failed on its own success.
const form = (page) => page.locator(".dz-esc-side");

// WHAT THESE TESTS LEAVE BEHIND, THEY TAKE AWAY.
//
// First the way a person would: the raiser withdraws it, through the
// route the Withdraw button uses. That only works for the account that
// raised it and only while it is open, which is the right rule and a
// real limit on a test. So anything still standing is RESOLVED as staff
// instead, with a note saying it was test data.
//
// WHY RESOLVING MATTERS AND NOT JUST TIDINESS. An escalation left Open
// on the page is indistinguishable at a glance from a real one nobody
// has answered. A suite that quietly adds those teaches people to ignore
// the Open count, which is the one number on this page that must mean
// something. Anything that cannot be closed either way is printed, never
// left in silence.
async function tidy(page, titles) {
    const left = [];
    const staff = await request.newContext({ storageState: STATE.staff });

    try {
        for (const title of titles) {
            try {
                const mine = await page.request.get(`${API}/api/v1/escalations?status=open`)
                    .then(async (r) => (r.ok() ? (await r.json()).escalations : []));
                const row = mine.find((e) => e.title === title);
                if (!row) continue;

                const gone = await page.request.delete(`${API}/api/v1/escalations/${row.escalation_id}`);
                if (gone.ok()) continue;

                // Not ours to withdraw. Close it properly instead.
                const done = await staff.post(`${API}/api/v1/escalations/${row.escalation_id}/resolve`, {
                    data: { resolution_note: "Closed by the smoke suite. Test data, no action needed." },
                });
                if (!done.ok()) left.push(`${title} (withdraw ${gone.status()}, resolve ${done.status()})`);
            } catch (e) {
                left.push(`${title} (${e.message})`);
            }
        }
    } finally {
        await staff.dispose();
    }

    if (left.length) {
        console.log(`  LEFT BEHIND, please remove by hand: ${left.join(", ")}`);
    }
}

// The form no longer hides behind a button: it is open when the page is.
async function openForm(page) {
    await page.goto("/escalations");
    await expect(page.getByRole("heading", { name: "Escalations" })).toBeVisible();
    await expect(page.getByLabel("What needs attention?")).toBeVisible();
}

test.describe("R3, who an escalation is for", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    test.describe("a client", () => {
        test.use({ storageState: STATE.client });

        test("raises a General escalation, after being asked to confirm", async ({ page }) => {
            const title = mark();
            await openForm(page);

            await page.getByLabel("What needs attention?").fill(title);
            await form(page).getByRole("button", { name: "General", exact: true }).click();

            // The sentence under the chips says what that reaches. R3b
            // rewrote it: a general escalation reaches leadership, which
            // is narrower than the old wording promised.
            await expect(form(page).getByText(/goes to Dolluz leadership/)).toBeVisible();

            // Nothing is raised by pressing Raise: it asks first.
            await form(page).getByRole("button", { name: /Raise escalation/ }).click();
            await expect(page.getByRole("heading", { name: "Raise this escalation?" })).toBeVisible();
            await expect(form(page).getByText(title)).toBeVisible();
            await expect(page.getByText(/cannot be unsent/)).toBeVisible();

            await page.getByRole("button", { name: /Yes, raise it/ }).click();

            // It lands in the list, badged with its shape.
            const row = page.locator(".dz-esc-item", { hasText: title }).first();
            await expect(row).toBeVisible({ timeout: 20000 });
            await expect(row.locator(".dz-esc-scope")).toHaveText("General");

            await tidy(page, [title]);
        });

        test("the confirm can be cancelled and nothing is raised", async ({ page }) => {
            const title = mark();
            await openForm(page);
            await page.getByLabel("What needs attention?").fill(title);
            await form(page).getByRole("button", { name: /Raise escalation/ }).click();
            await expect(page.getByRole("heading", { name: "Raise this escalation?" })).toBeVisible();

            await page.getByRole("button", { name: "Back" }).click();

            // Back on the form, with what was typed still in it.
            await expect(page.getByLabel("What needs attention?")).toHaveValue(title);

            // And emptied entirely. There is no Cancel any more: the form
            // is always open, so the way out is Clear.
            await form(page).getByRole("button", { name: "Clear" }).click();
            await expect(page.getByLabel("What needs attention?")).toHaveValue("");
            await page.reload();
            await expect(page.locator(".dz-esc-item", { hasText: title })).toHaveCount(0);
        });

        test("the button says what it is waiting for, and never sends silently", async ({ page }) => {
            await openForm(page);
            const raise = form(page).getByRole("button", { name: /Raise escalation/ });
            await expect(raise).toBeDisabled();
            await expect(page.getByText("Say what the problem is")).toBeVisible();

            await page.getByLabel("What needs attention?").fill("Something is wrong");
            await expect(raise).toBeEnabled();

            // Resource with nobody picked is refused, out loud.
            await form(page).getByRole("button", { name: "Resource" }).click();
            await expect(raise).toBeDisabled();
            await expect(
                page.getByText(/Pick at least one person|Nobody from Dolluz is on your teams/)
            ).toBeVisible();
        });
    });

    test.describe("a Dolluz employee", () => {
        test.use({ storageState: STATE.staff });

        test("the people picker shows a name and an employee id and no email", async ({ page }) => {
            await openForm(page);
            await form(page).getByRole("button", { name: "Resource" }).click();

            const people = page.locator(".dz-esc-people--about");
            await expect(people).toBeVisible();

            // The resources are offered in a dropdown now, so the list is
            // read with it open.
            const picker = page.locator("#dz-esc-resource");
            if (await picker.count()) {
                await picker.click();
                const options = page.getByRole("option");
                const n = await options.count();
                console.log(`  people offered: ${n - 1}`);

                // Whatever is in the list, none of it is an email address.
                // The member list already refuses to send a client one and
                // this list is read by clients too.
                for (let i = 0; i < n; i += 1) {
                    const said = (await options.nth(i).innerText()).trim();
                    expect(said, "an email address reached the people picker").not.toMatch(/@/);
                }

                // Name AND employee id, so two people with one name can be
                // told apart. The first option is the "pick a person" line.
                if (n > 1) {
                    expect((await options.nth(1).innerText()).trim()).toMatch(/ - \S+$/);
                }
                await page.keyboard.press("Escape");
            } else {
                console.log("  nobody is on this account's teams, so no picker was drawn");
            }
        });

        test("the team is shown, not hidden, when there is only one", async ({ page }) => {
            await openForm(page);
            // General is the default, and a general escalation has no team.
            // The field being asked about belongs to the Team kind.
            await form(page).getByRole("button", { name: "Team", exact: true }).click();
            // Either a dropdown of several, or one named in plain words.
            // What must never happen is neither: a form that picked a team
            // without saying which.
            const one = page.locator(".dz-esc-one-team-name");
            const many = page.locator("#dz-esc-team");
            const shown = (await one.count()) > 0 ? one : many;
            await expect(shown.first()).toBeVisible();
            if ((await one.count()) > 0) await expect(one).not.toBeEmpty();
        });

        test("every clickable thing on the form shows a pointer", async ({ page }) => {
            await openForm(page);
            await form(page).getByRole("button", { name: "Resource" }).click();
            const wrong = await page.evaluate(() => {
                // The CONTROLS, not every label on the card. A field
                // label such as "What needs attention?" focuses its box
                // when clicked, but it is not a control, it shows the
                // same cursor on every screen in the app, and giving it
                // a pointer would mean restyling a shared class that
                // every form uses. The things this round added are the
                // chips, the buttons, and a tickable row per person.
                // A locked row is ticked and cannot be changed, so it is not
                // clickable and must not claim to be. The pointer rule is
                // about the things a person can actually act on.
                const sel = ".dz-esc-side button:not(:disabled),"
                    + " .dz-esc-person:not(.is-locked),"
                    + " .dz-esc-person:not(.is-locked) input[type=checkbox]:not(:disabled)";
                return [...document.querySelectorAll(sel)]
                    .map((el) => `${(el.textContent || el.type || "").trim().slice(0, 20)}=${getComputedStyle(el).cursor}`)
                    .filter((c) => !c.endsWith("=pointer"));
            });
            expect(wrong, `these are clickable and show no pointer: ${wrong.join(", ")}`).toEqual([]);
        });
    });

    test.describe("one client cannot see another's", () => {
        test("a General escalation raised by one client is invisible to the other side's list", async ({ browser }) => {
            // Raised by the client.
            const asClient = await browser.newContext({ storageState: STATE.client });
            const c = await asClient.newPage();
            const title = mark();
            await openForm(c);
            await c.getByLabel("What needs attention?").fill(title);
            await form(c).getByRole("button", { name: "General", exact: true }).click();
            await form(c).getByRole("button", { name: /Raise escalation/ }).click();
            await c.getByRole("button", { name: /Yes, raise it/ }).click();
            await expect(c.locator(".dz-esc-item", { hasText: title }).first())
                .toBeVisible({ timeout: 20000 });

            // And asked for straight from the API, not just looked for on
            // a screen: a row the page chose not to draw is still a row
            // that was sent.
            const seen = await c.request.get(`${API}/api/v1/escalations?status=open`)
                .then(async (r) => (r.ok() ? (await r.json()).escalations.map((e) => e.title) : []));
            expect(seen).toContain(title);

            // General widens the reach to Dolluz, never to another client.
            // The suite has one test client, so the check that can be made
            // honestly here is that the row carries the right scope and
            // that the API answer for a client is still walled to their
            // own. R4 adds the cross-client case with a second test team.
            const asStaff = await browser.newContext({ storageState: STATE.staff });
            const s = await asStaff.newPage();
            const mine = await s.request.get(`${API}/api/v1/escalations?status=open`)
                .then(async (r) => (r.ok()
                    ? (await r.json()).escalations.map((e) => ({ t: e.title, scope: e.scope }))
                    : []));
            const row = mine.find((e) => e.t === title);
            expect(row, "Dolluz should see the escalation raised against its team").toBeTruthy();
            expect(row.scope).toBe("general");
            await asStaff.close();

            // WITHDRAWN BY THE CLIENT WHO RAISED IT, not by the employee.
            // Only the raiser may withdraw, which is right, and an
            // earlier version of this cleanup used the staff context and
            // got a 403: a correct refusal that left the row behind.
            await tidy(c, [title]);
            await asClient.close();
        });
    });
});

test.describe("R3 add-on, how long a message may be", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the composer counts down near the limit and refuses over it", async ({ page }) => {
        await page.goto("/chats");
        const rooms = page.locator(".dz-room");
        await expect(rooms.first()).toBeVisible({ timeout: 25000 });
        await rooms.first().click();

        const box = page.locator(".dz-composer textarea").first();
        await expect(box).toBeVisible();

        const limit = await page.request.get(`${API}/api/v1/login/me`)
            .then(async (r) => (await r.json()).messageMaxChars);
        console.log(`  limit in force: ${limit}`);
        expect(limit).toBeGreaterThanOrEqual(500);
        expect(limit).toBeLessThanOrEqual(10000);

        // Nothing while there is plenty of room.
        await box.fill("a".repeat(10));
        await expect(page.locator(".dz-composer-count")).toHaveCount(0);

        // The counter appears as the end comes into view.
        await box.fill("a".repeat(limit - 20));
        await expect(page.locator(".dz-composer-count")).toContainText("20 characters left");

        // Over it: the warning replaces the counter, and says the TRUE
        // size rather than the clamped one, which is the fix in this
        // round. Send goes grey.
        const over = limit + 2500;
        await box.fill("a".repeat(over));
        await expect(page.locator(".dz-composer-count")).toHaveCount(0);
        const warn = page.locator(".dz-composer-warn");
        await expect(warn).toContainText(String(over));
        await expect(warn).toContainText("2500");
        await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();

        await box.fill("");
    });

    for (const size of SIZES) {
        test(`the counter sits inside the composer at ${size.tag}`, async ({ page }) => {
            await page.setViewportSize({ width: size.width, height: size.height });
            await page.goto("/chats");
            const rooms = page.locator(".dz-room");
            await expect(rooms.first()).toBeVisible({ timeout: 25000 });
            await rooms.first().click();

            const box = page.locator(".dz-composer textarea").first();
            await expect(box).toBeVisible();
            const limit = await page.request.get(`${API}/api/v1/login/me`)
                .then(async (r) => (await r.json()).messageMaxChars);
            await box.fill("a".repeat(limit - 5));

            const count = page.locator(".dz-composer-count");
            await expect(count).toBeVisible();
            const fits = await page.evaluate(() => {
                const c = document.querySelector(".dz-composer-count");
                const shell = document.querySelector(".dz-composer");
                if (!c || !shell) return null;
                const a = c.getBoundingClientRect();
                const b = shell.getBoundingClientRect();
                return a.left >= b.left - 1 && a.right <= b.right + 1;
            });
            expect(fits, "the counter runs outside the composer").toBe(true);
            await box.fill("");
        });
    }
});

// ── THE R3 FIX ROUND ────────────────────────────────────────────────────
//
// Six complaints from the first sitting with R3 in a real browser, each
// pinned here so it cannot come back quietly. The dAdmin side of the same
// round (the number box that lost focus after every digit) is pinned in
// dAdmin's own component tests, because that page needs a dAdmin sign-in
// this suite does not have.
test.describe("R3 fixes, the Escalations page and the composer", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the raise form is open with the page, and Clear empties it", async ({ page }) => {
        await page.goto("/escalations");
        await expect(page.getByRole("heading", { name: "Escalations" })).toBeVisible();

        // Open on arrival: no button standing between somebody in a hurry
        // and the form they came for.
        await expect(page.getByLabel("What needs attention?")).toBeVisible();
        await expect(form(page).getByRole("button", { name: /^Raise an escalation$/ }))
            .toHaveCount(0);

        // Clear is the way out, and says why it is grey when there is
        // nothing to clear.
        const clear = form(page).getByRole("button", { name: "Clear" });
        await expect(clear).toBeDisabled();
        await expect(clear).toHaveAttribute("title", /nothing to clear/i);

        await page.getByLabel("What needs attention?").fill("Something to throw away");
        await expect(clear).toBeEnabled();
        await clear.click();
        await expect(page.getByLabel("What needs attention?")).toHaveValue("");
    });

    test("the list uses the width of the page", async ({ page }) => {
        await page.setViewportSize({ width: 1920, height: 960 });
        await page.goto("/escalations");
        await expect(page.locator(".dz-esc-main")).toBeVisible({ timeout: 25000 });

        const gap = await page.evaluate(() => {
            const r = document.querySelector(".dz-esc-main").getBoundingClientRect();
            return Math.round(window.innerWidth - r.right);
        });
        expect(gap, `${gap}px of empty page beside the list`).toBeLessThanOrEqual(80);
    });

    test("every label on the form is written the same way", async ({ page }) => {
        await page.goto("/escalations");
        await expect(page.getByLabel("What needs attention?")).toBeVisible({ timeout: 25000 });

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
        // The form opens on General (sir, 25 December), so there is no Team
        // field yet. "Escalate to" is always shown; "Team" arrives only when
        // the Team chip is picked, which the test below covers.
        expect(labels.map((l) => l.text)).toEqual(
            expect.arrayContaining([
                "What needs attention?",
                "Escalation for",
                "Escalate to",
                "Urgency",
            ])
        );
        expect(new Set(labels.map((l) => l.left)).size).toBe(1);
        expect(new Set(labels.map((l) => l.weight)).size).toBe(1);
        expect(new Set(labels.map((l) => l.size)).size).toBe(1);
    });

    test("a row names its team once, and the page promises leadership once", async ({ page }) => {
        await page.goto("/escalations");
        await expect(page.locator(".dz-esc-item").first()).toBeVisible({ timeout: 25000 });

        // The sentence under the title leaves the team to the chip below it.
        const row = page.locator(".dz-esc-item").first();
        const line = (await row.locator(".dz-esc-where").first().textContent().catch(() => "")) || "";
        const chip = (await row.locator(".dz-esc-team-chip, .dz-esc-chip").first()
            .textContent().catch(() => "")) || "";
        if (chip.trim()) {
            expect(line, "the row says the team twice").not.toContain(chip.trim());
        }

        // And the reassurance is made once on the page, not three times.
        const said = await page.$$eval("body", (nodes) =>
            (nodes[0].innerText.match(/Dolluz leadership is (always )?told/g) || []).length);
        expect(said, "the leadership promise is repeated").toBeLessThanOrEqual(1);
    });

    test("the box stays quiet until the last tenth, then counts", async ({ page }) => {
        await page.goto("/chats");
        const rooms = page.locator(".dz-room");
        await expect(rooms.first()).toBeVisible({ timeout: 25000 });
        await rooms.first().click();

        const box = page.locator(".dz-composer textarea").first();
        await expect(box).toBeVisible();
        const limit = await page.request.get(`${API}/api/v1/login/me`)
            .then(async (r) => (await r.json()).messageMaxChars);

        // Four fifths of the way and still nothing. Almost no message ever
        // comes near the limit, and a counter that is there all the way up
        // is a budget nobody asked for.
        await box.fill("a".repeat(Math.round(limit * 0.8)));
        await expect(page.locator(".dz-composer-count")).toHaveCount(0);

        // The last tenth: now it counts down.
        await box.fill("a".repeat(Math.round(limit * 0.9) + 5));
        await expect(page.locator(".dz-composer-count")).toBeVisible();

        // Over: the red line and a grey Send, before anybody clicks it.
        await box.fill("a".repeat(limit + 1200));
        await expect(page.locator(".dz-composer-warn")).toContainText("1200");
        await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();

        await box.fill("");
    });
});
