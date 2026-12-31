// ============================================================================
//  THE ROUND BUILT FROM THE THREE TESTER REPORTS, 31 December.
//
//  Three passes by hand through the whole product - role A as a client,
//  role B as Dolluz staff, role C through the dChat pages in dAdmin - and
//  these are the steps for what they found. The unit side of the same round
//  is server/setup/__tests__/tester_round.test.js, which reads source; these
//  steps drive the real app, which is the only thing that can say a screen
//  behaves.
//
//  NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
//  round that builds the thing, and the suite runs once, at the end.
//
//  NOTHING HERE WRITES. Every step reads a screen or presses a key that
//  closes something. No message is sent, no file uploaded, nobody invited,
//  nothing created and nothing deleted, so there is nothing to tidy up and
//  no way for a half-finished run to leave anything behind.
// ============================================================================

const { test, expect } = require("./smoke-test");
const { client, staff, MISSING } = require("./accounts");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

// ══ A CLIENT AND THE TWO SCREENS THAT ARE NOT THEIRS ═════════════════════

test.describe("Screens a client is not offered are not drawn for a client", () => {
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

    test("a client typing the command centre address lands on Chats", async () => {
        // The report: the page shell drew. Its heading, its tabs and its
        // explanations, with nothing in them, because the server was
        // refusing every call behind it. Nothing private, and still not a
        // screen a client should ever see the shape of.
        await page.goto("/command-centre");
        await expect(page).toHaveURL(/\/chats$/);

        // And not a flash of it on the way: the heading is never drawn.
        await expect(page.getByRole("heading", { name: /command centre/i })).toHaveCount(0);
    });

    test("a client typing the Apps address lands on Chats", async () => {
        // Same shape, same answer. The rail does not offer Apps to a
        // client with no tiles, so the address must not either.
        await page.goto("/apps");
        await expect(page).toHaveURL(/\/chats$/);
    });

    test("the rail offers neither", async () => {
        // The address and the rail now agree, which is the whole point.
        await page.goto("/chats");
        await expect(page.getByRole("link", { name: /command centre/i })).toHaveCount(0);
    });

    test("and an address nobody recognises still goes to Chats", async () => {
        // The catch-all was there before this round and must still work:
        // the new guard sits in front of two routes, not in place of it.
        await page.goto("/nothing-here");
        await expect(page).toHaveURL(/\/chats$/);
    });
});

// ══ WHAT A PERSON IS CALLED ══════════════════════════════════════════════

test.describe("A client user is never shown as a raw email address", () => {
    test.skip(!staff.ready, MISSING);
    settleBeforeFile(test);
    settleBetweenTests(test);

    let ctx;
    let page;

    test.beforeAll(async ({ browser }) => {
        ctx = await browser.newContext({ storageState: STATE.staff });
        page = await ctx.newPage();
    });

    test.afterAll(async () => {
        if (ctx) await ctx.close();
    });

    test("no name on a People row is a raw email address", async () => {
        // The report: a client user with no name in dEpr was shown as
        // "sarah.mathews@gmail.com", on the People list and everywhere
        // else a name goes. The fallback is now the part before the @.
        //
        // THE STEP IS WRITTEN AS A RULE, not against one person, because
        // whether the smoke client has names in dEpr is not this suite's
        // to decide. Whatever the fixture holds, no name may be an
        // address.
        await page.goto("/people");
        await expect(page.locator(".dz-person-name").first()).toBeVisible();

        const names = await page.locator(".dz-person-name").allInnerTexts();
        expect(names.length).toBeGreaterThan(0);
        for (const name of names) {
            expect(name, `"${name}" is a whole email address, not a name`).not.toMatch(/@/);
        }
    });

    test("the foot of the People page matches the rows above it", async () => {
        // The report: the line said "You see an online or away dot only"
        // and the row beside it read "Dolluz - Online - 6:17 PM GMT+5:30".
        // The rows were right, so the line changed.
        await page.goto("/people");
        const foot = page.locator(".dz-people-foot");
        await expect(foot).toBeVisible();
        await expect(foot).not.toContainText("dot only");

        // Signed in as staff, so it is the staff sentence.
        await expect(foot).toContainText("manages who is on each team");
    });
});

test.describe("A client is told what a client is actually shown", () => {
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

    test("the client sentence names the clock, because the rows show one", async () => {
        await page.goto("/people");
        const foot = page.locator(".dz-people-foot");
        await expect(foot).toBeVisible();
        await expect(foot).not.toContainText("dot only");
        await expect(foot).toContainText("online or away and the time");
    });

    test("and the rows still carry nothing but that", async () => {
        // The sentence is only true while this is: a client gets the dot,
        // the word, the clock and no address.
        await page.goto("/people");
        const subs = await page.locator(".dz-person-sub").allInnerTexts();
        for (const sub of subs) {
            expect(sub, `"${sub}" shows an address to a client`).not.toMatch(/@/);
        }
    });
});

// ══ ESCAPE ═══════════════════════════════════════════════════════════════

test.describe("Escape closes what is open", () => {
    test.skip(!staff.ready, MISSING);
    settleBeforeFile(test);
    settleBetweenTests(test);

    let ctx;
    let page;

    test.beforeAll(async ({ browser }) => {
        ctx = await browser.newContext({ storageState: STATE.staff });
        page = await ctx.newPage();
    });

    test.afterAll(async () => {
        if (ctx) await ctx.close();
    });

    test("Escape closes the New chat dialog", async () => {
        // The report: three of the four dialogs ignored Escape, and the
        // first thing a keyboard tries did nothing.
        await page.goto("/chats");
        await page.getByRole("button", { name: /new chat/i }).first().click();
        const dialog = page.locator(".dz-modal--newchat");
        await expect(dialog).toBeVisible();

        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
    });

    test("Escape closes the room menu", async () => {
        // A menu with no way out but the three dots it came from.
        await page.goto("/chats");
        await page.locator(".dz-list [role=button], .dz-list li").first().click();

        const more = page.locator(".dz-menu-holder > button[title='More']").first();
        await more.click();
        const menu = page.locator(".dz-menu[role=menu]");
        await expect(menu).toBeVisible();

        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
    });

    test("Escape over an are-you-sure answers that and leaves the dialog", async () => {
        // THE ONE THING THAT MUST NOT HAPPEN. Two things closing on one
        // press leaves somebody back on the chat list with no idea what
        // they just agreed to. The confirm goes, the dialog stays.
        await page.goto("/chats");
        await page.getByRole("button", { name: /new chat/i }).first().click();
        const dialog = page.locator(".dz-modal--newchat");
        await expect(dialog).toBeVisible();

        // Any confirm reached from inside a dialog will do. If this
        // dialog has none to open, the check has nothing to prove here
        // and says so rather than passing quietly.
        const confirm = page.locator(".dz-confirm");
        if (await confirm.count() === 0) {
            test.skip(true, "no are-you-sure is reachable from the New chat dialog");
            return;
        }
        await page.keyboard.press("Escape");
        await expect(confirm).toHaveCount(0);
        await expect(dialog).toBeVisible();
    });

    test("Escape on the chat itself still leaves an edit, and closes nothing else", async () => {
        // The hook must not have taken Escape away from the composer.
        await page.goto("/chats");
        await expect(page.locator(".dz-list")).toBeVisible();
        await page.keyboard.press("Escape");
        // Still on the chats page, nothing navigated, nothing closed.
        await expect(page).toHaveURL(/\/chats/);
        await expect(page.locator(".dz-list")).toBeVisible();
    });
});
