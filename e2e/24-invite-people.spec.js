// INVITE PEOPLE, SIR'S F1 PAGE 12, AND THE BUG THAT HID IT.
//
// Found on 30 December: a client lead with "Can invite" ticked in dAdmin
// saw no Invite people item in the room menu of their team chat, and a
// reload changed nothing. The route behind the panel was asking the
// settings table for columns it does not have, MySQL refused the query,
// the route answered 503, and the menu reads "may this person invite"
// off that answer. A failed call looks exactly like a no.
//
// SO THE STEP CHECKS THE TWO AGREE, rather than demanding a particular
// answer. The smoke client's tick is set in dAdmin and is not this
// suite's to change, so the step asks the server what it says and then
// looks at the menu. Either both say yes or both say no. What it will
// not tolerate is the route failing, which is the shape the bug had.
//
// NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
// round that builds the thing, and the suite runs once, at the end.

const { test, expect } = require("./smoke-test");
const { client, MISSING } = require("./accounts");
const {
    STATE, API, settleBetweenTests, settleBeforeFile, smokeTeamIds, refuseStrayRoom,
} = require("./helpers");

test.describe("Invite people on a client's team chat", () => {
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

    test("the room menu agrees with the server about who may invite", async () => {
        const rooms = await page.request
            .get(`${API()}/api/v1/conversations`)
            .then(async (r) => (await r.json()).conversations || [])
            .catch(() => []);

        // The smoke client's own team chat, and nothing else: the fence
        // in smoke-test.js refuses any other room anyway.
        const allowed = await smokeTeamIds(page);
        const mine = allowed
            ? rooms.filter((c) => allowed.has(Number(c.team_id)))
            : rooms;
        const teamChat = mine.find((c) => c.is_team_chat && !c.archived);
        expect(teamChat, "the smoke client has no team chat to look at").toBeTruthy();

        // WHAT THE SERVER SAYS. A 503 here is the bug itself: before the
        // fix this is exactly what came back, and the menu read it as no.
        const answer = await page.request.get(`${API()}/api/v1/team-invites/${teamChat.team_id}`);
        expect(answer.status(), "the invite route failed, so the menu will show nothing")
            .toBe(200);
        const said = await answer.json();

        // WHAT THE SCREEN SHOWS.
        await page.goto(`/chats/${teamChat.conversation_id}`);
        await refuseStrayRoom(page);
        await expect(page.getByLabel("Write a message")).toBeVisible({ timeout: 25000 });
        await page.getByRole("button", { name: "More" }).click();
        const item = page.getByRole("menuitem", { name: "Invite people" });

        if (said.may_invite) {
            await expect(item, "the tick is on and the menu item is missing").toBeVisible();

            // And it opens the panel sir drew, naming the one team they
            // are inviting into.
            await item.click();
            const dialog = page.getByRole("dialog", { name: "Invite people" });
            await expect(dialog).toBeVisible();
            await expect(dialog.getByText(`They will join ${said.label} only.`)).toBeVisible();
            await expect(dialog.getByLabel("Work email")).toBeVisible();
            await dialog.getByTitle("Close").click();
            await expect(dialog).toHaveCount(0);
        } else {
            await expect(item, "the tick is off and the menu item is there anyway")
                .toHaveCount(0);
            await page.keyboard.press("Escape");
        }
    });

    test("the panel says which addresses may be invited, and refuses the rest", async () => {
        const rooms = await page.request
            .get(`${API()}/api/v1/conversations`)
            .then(async (r) => (await r.json()).conversations || [])
            .catch(() => []);
        const allowed = await smokeTeamIds(page);
        const mine = allowed
            ? rooms.filter((c) => allowed.has(Number(c.team_id)))
            : rooms;
        const teamChat = mine.find((c) => c.is_team_chat && !c.archived);
        expect(teamChat).toBeTruthy();

        const said = await page.request
            .get(`${API()}/api/v1/team-invites/${teamChat.team_id}`)
            .then((r) => r.json());
        // Nothing to check when this account has not been given the tick.
        test.skip(!said.may_invite, "the smoke client does not have Can invite");

        await page.goto(`/chats/${teamChat.conversation_id}`);
        await refuseStrayRoom(page);
        await page.getByRole("button", { name: "More" }).click();
        await page.getByRole("menuitem", { name: "Invite people" }).click();

        const dialog = page.getByRole("dialog", { name: "Invite people" });
        const box = dialog.getByLabel("Work email");

        // An address at a domain the workspace does not allow is refused
        // in words, before anything is sent, and the chip stays so it can
        // be corrected.
        await box.fill("nobody@not-an-allowed-domain.invalid");
        await box.press("Enter");
        if ((said.domains || []).length) {
            await expect(dialog.getByText(/can't be invited\. Only @/)).toBeVisible();
            await expect(dialog.getByRole("button", { name: /Take .* out/ })).toBeVisible();
            await dialog.getByRole("button", { name: /Take .* out/ }).click();
        }

        // NOTHING IS SENT BY THIS STEP. An invite is an email to a real
        // address and a row an admin then has to revoke, so the step
        // stops at the refusal and closes the panel.
        await dialog.getByTitle("Close").click();
        await expect(dialog).toHaveCount(0);
    });
});
