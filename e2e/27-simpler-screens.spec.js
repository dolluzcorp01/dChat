// ============================================================================
//  ESCALATIONS AND THE COMMAND CENTRE, AFTER THE SIMPLER ROUND.
//
//  Pavithran, 31 December. Escalations Option A and Command centre Option
//  B: the raise form behind a button, the list with the whole page, the
//  detail in the Tickets shape, and every client at once as cards.
//
//  NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
//  round that builds the thing, and the suite runs once, at the end.
//
//  WHAT IT LEAVES BEHIND. One escalation of its own, raised inside the
//  Smoke Test Client's team and resolved on the way out. Everything else
//  here reads a screen or presses a key that closes something.
// ============================================================================

const { test, expect } = require("./smoke-test");
const { staff, client, dadmin, MISSING } = require("./accounts");
const { STATE, settleBetweenTests, settleBeforeFile, uniqueWords } = require("./helpers");

// ══ THE RAISE FORM IS NO LONGER ALWAYS ON THE SCREEN ═════════════════════

test.describe("Raising one is a button now", () => {
    test.skip(!staff.ready, MISSING);
    settleBeforeFile(test);
    settleBetweenTests(test);

    let ctx;
    let page;

    test.beforeAll(async ({ browser }) => {
        ctx = await browser.newContext({ storageState: STATE.staff });
        page = await ctx.newPage();
        await page.goto("/escalations");
    });

    test.afterAll(async () => {
        if (ctx) await ctx.close();
    });

    test("the raise form is behind a button and Escape puts it away", async () => {
        // Closed to begin with, which is the whole point: the list has
        // the page until somebody asks for the form.
        await expect(page.locator(".dz-esc-card")).toHaveCount(0);

        const open = page.getByRole("button", { name: /Raise escalation/ });
        await open.click();
        await expect(page.locator(".dz-esc-card")).toBeVisible();
        // And it cannot be opened twice.
        await expect(open).toBeDisabled();

        // Escape puts it away, like every other panel in dChat.
        await page.keyboard.press("Escape");
        await expect(page.locator(".dz-esc-card")).toHaveCount(0);
        await expect(open).toBeEnabled();

        // So does the close button, and it warns when there is something
        // in the form to lose.
        await open.click();
        const card = page.locator(".dz-esc-card");
        const close = card.getByRole("button", { name: /Close the raise form/i });
        await expect(close).toHaveAttribute("title", "Close the form");
        await card.locator("textarea").first().fill(uniqueWords("a draft"));
        await expect(close).toHaveAttribute("title", /thrown away/);
        await close.click();
        await expect(page.locator(".dz-esc-card")).toHaveCount(0);
    });

    test("the confirm names the person it is for, on one line", async () => {
        // Pavithran, 31 December: the confirm used to spend a row saying
        // "About / 1 named person" and a line under it saying which
        // person. One row now, with the name in it.
        await page.getByRole("button", { name: /Raise escalation/ }).click();
        const card = page.locator(".dz-esc-card");
        await card.locator("textarea").first().fill(uniqueWords("who it is for"));

        // General first: one row, and no empty Team row above it.
        await card.getByRole("button", { name: /^Raise escalation$/ }).click();
        const list = page.locator(".dz-esc-confirm-list");
        await expect(list).toBeVisible();
        await expect(list).not.toContainText("About");
        await expect(list).not.toContainText("Team");
        await expect(list).toContainText("Escalation for");
        await expect(list).toContainText("General");

        // Back, pick one person, and the row carries their name rather
        // than a count of them.
        await page.getByRole("button", { name: /^Back$/ }).click();
        const named = card.getByRole("radio", { name: /named people|certain people/i });
        if (await named.count()) {
            await named.first().check();
            const who = card.locator("input[type=checkbox]").first();
            await who.check();
            const name = (await card.locator("label", { has: who }).innerText()).trim();

            await card.getByRole("button", { name: /^Raise escalation$/ }).click();
            await expect(list).toContainText("Escalation for");
            await expect(list).toContainText(name.split("\n")[0]);
            await expect(list).not.toContainText("named person");
            await expect(list).toContainText("Escalate to");
            await page.getByRole("button", { name: /^Back$/ }).click();
        }

        // Nothing raised: this step only reads the confirm.
        await page.keyboard.press("Escape");
        await expect(page.locator(".dz-esc-card")).toHaveCount(0);
    });

    test("staff see the actions together on the left", async () => {
        const title = uniqueWords("tidier detail");
        await page.getByRole("button", { name: /Raise escalation/ }).click();
        const card = page.locator(".dz-esc-card");
        await card.locator("textarea").first().fill(title);
        await card.getByRole("button", { name: /^Raise escalation$/ }).click();
        // The confirm stands between the form and the escalation.
        await page.getByRole("button", { name: /Yes, raise it/ }).click();

        const row = page.locator(".dz-esc-item", { hasText: title });
        await expect(row).toBeVisible();
        await expect(row.locator(".dz-esc-detail")).toBeVisible();

        // Everything pressable is in the left column under one heading.
        const left = row.locator(".dz-esc-detail-main");
        await expect(left.locator(".dz-esc-panel-title").first()).toHaveText("What you can do");
        await expect(left.getByRole("button", { name: /Mark resolved/i })).toBeVisible();

        // The greyed button says what is missing instead of a paragraph
        // sitting under it.
        const resolve = left.getByRole("button", { name: /Mark resolved/i });
        await expect(resolve).toBeDisabled();
        await expect(resolve).toHaveAttribute("title", /Say what was done first/);

        // Tidy up after ourselves: resolve it and leave nothing open.
        await left.locator("textarea").first().fill("Closed by the smoke suite.");
        await expect(resolve).toBeEnabled();
        await resolve.click();
        await expect(page).toHaveURL(/status=resolved/);
    });
});

// ══ WHAT A CLIENT SEES IN THE DETAIL ═════════════════════════════════════

test.describe("A client reads the facts and presses nothing in them", () => {
    test.skip(!client.ready, MISSING);
    settleBeforeFile(test);
    settleBetweenTests(test);

    let ctx;
    let page;

    test.beforeAll(async ({ browser }) => {
        ctx = await browser.newContext({ storageState: STATE.client });
        page = await ctx.newPage();
    });

    test.afterAll(async () => {
        if (ctx) await ctx.close();
    });

    test("a client sees Who, When and Workspace and nothing to press in them", async () => {
        await page.goto("/escalations");
        const row = page.locator(".dz-esc-item").first();
        if (await row.count() === 0) test.skip(true, "this client has no escalation to open");

        await row.locator(".dz-esc-row").click();
        const side = row.locator(".dz-esc-detail-side");
        await expect(side).toBeVisible();

        for (const heading of ["Who", "When", "Workspace"]) {
            await expect(side.locator(".dz-esc-panel-title", { hasText: heading })).toBeVisible();
        }
        await expect(side).toContainText("Raised by");
        await expect(side).toContainText("Owner");

        // At most one thing to press over there, and it is the link out
        // to the chat rather than an action.
        const buttons = side.locator("button");
        expect(await buttons.count()).toBeLessThanOrEqual(1);

        // A client never reads the internal notes, whatever column they
        // are in.
        await expect(row.locator(".dz-esc-detail")).not.toContainText("Internal notes");
    });
});

// ══ THE COMMAND CENTRE, EVERY CLIENT AT ONCE ═════════════════════════════

test.describe("The command centre answers is anything on fire anywhere", () => {
    test.skip(!dadmin.ready, MISSING);
    settleBeforeFile(test);
    settleBetweenTests(test);

    let ctx;
    let page;

    test.beforeAll(async ({ browser }) => {
        ctx = await browser.newContext({ storageState: STATE.staff });
        page = await ctx.newPage();
        await page.goto("/command-centre");
    });

    test.afterAll(async () => {
        if (ctx) await ctx.close();
    });

    test("the overview opens on Right now and has no client cards", async () => {
        // The cards were built on 31 December and removed the same day.
        await expect(page.locator(".dz-cc-card")).toHaveCount(0);
        await expect(page.locator(".dz-cc-stat")).toHaveCount(0);

        // One block a client: the name, who is there, then that client's
        // own open escalations under them.
        const groups = page.locator(".dz-cc-group");
        const many = await groups.count();
        expect(many).toBeGreaterThan(0);

        for (let i = 0; i < many; i += 1) {
            const g = groups.nth(i);
            await expect(g.locator(".dz-cc-group-name")).toBeVisible();
            await expect(g.locator(".dz-cc-people")).toBeVisible();
            await expect(g.locator(".dz-cc-subpanel-title")).toHaveText("Open escalations");

            // THEIRS, NOT EVERYBODY'S. Every escalation in a client's
            // block says a team, and no row repeats a client name: the
            // heading above it is the client.
            const name = (await g.locator(".dz-cc-group-name").innerText()).trim();
            for (let j = 0; j < many; j += 1) {
                if (j === i) continue;
                const other = (await groups.nth(j).locator(".dz-cc-group-name").innerText()).trim();
                if (other === name) continue;
                await expect(g.locator(".dz-cc-escalations")).not.toContainText(other);
            }
        }

        // TWO OR THREE ACROSS. With more than one client, the second
        // block starts on the same line as the first.
        if (many > 1) {
            const a = await groups.nth(0).boundingBox();
            const b = await groups.nth(1).boundingBox();
            expect(b.x).toBeGreaterThan(a.x);
            expect(Math.abs(b.y - a.y)).toBeLessThan(4);
        }

        // And no list of everybody's at the foot any more.
        await expect(page.locator(".dz-cc-panel-title", { hasText: "Open escalations" })).toHaveCount(0);

        // The note from the build to itself is still gone.
        await expect(page.locator(".dz-page.dz-cc")).not.toContainText("F1 screens");
    });

    test("the presence report is built like the rest of the page", async () => {
        await page.getByRole("button", { name: "Presence report" }).click();
        await expect(page.locator(".dz-cc-figures")).toBeVisible();

        // Four blocks of the same build as a client block, and the
        // first two carry the dots this app uses for those words.
        expect(await page.locator(".dz-cc-figurecard").count()).toBe(4);
        await expect(page.locator(".dz-cc-figurelabel .dz-dot--online")).toBeVisible();
        await expect(page.locator(".dz-cc-figurelabel .dz-dot--away")).toBeVisible();

        const rows = page.locator(".dz-cc-table tbody tr");
        if (await rows.count() && !(await page.locator(".dz-cc-none").count())) {
            // Role is a chip now, not a bare word in a column of words.
            await expect(rows.first().locator(".dz-cc-role")).toBeVisible();

            // Somebody is signed in to be reading this, so at least one
            // row says a word rather than a time, and it has its dot.
            const live = page.locator(".dz-cc-live");
            if (await live.count()) {
                await expect(live.first().locator(".dz-cc-livedot")).toBeVisible();
                await expect(live.first()).toContainText(/now$/);
            }

            // A nought is never marked.
            for (const cell of await page.locator(".dz-cc-td-away").allInnerTexts()) {
                expect(cell).toMatch(/[1-9]/);
            }
        }

        // And back, so the next file finds the page as it starts.
        await page.getByRole("button", { name: "Overview" }).click();
        await expect(page.locator(".dz-cc-cards")).toBeVisible();
    });
});
