// SIGN IN. The one screen everybody meets, and the one that has broken
// twice: once because the button was grey over an autofilled form, and
// once because it was orange over an empty one with a red box above it.
//
// Nothing here needs an account except the last two checks.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { staff, MISSING } = require("./accounts");
const { settleBetweenTests } = require("./helpers");

settleBetweenTests(test);

test("the app is up", async ({ page }) => {
    const answer = await page.goto("/");
    expect(answer, "The front end did not answer on 3000. Start it with npm start.").toBeTruthy();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("an empty form cannot be sent, and says why, with nothing red", async ({ page }) => {
    await page.goto("/");

    const button = page.getByRole("button", { name: "Sign in" });
    await expect(button).toBeDisabled();
    await expect(page.locator(".dz-signin-error")).toHaveCount(0);
    await expect(page.getByText("Enter your work email")).toBeVisible();

    // Every disabled button in dChat says what it is waiting for.
    await expect(page.locator(".dz-signin-missing")).toBeVisible();
});

test("the button wakes up as the form is filled", async ({ page }) => {
    await page.goto("/");
    const button = page.getByRole("button", { name: "Sign in" });

    await page.locator("#dz-email").fill("not-an-email");
    await expect(page.getByText("That does not look like an email address")).toBeVisible();
    await expect(button).toBeDisabled();

    await page.locator("#dz-email").fill("someone@example.com");
    await expect(page.getByText("Enter your password")).toBeVisible();

    await page.locator("#dz-password").fill("a passphrase");
    await expect(button).toBeEnabled();
});

test("a browser autofill enables it with nothing clicked", async ({ page }) => {
    await page.goto("/");
    const button = page.getByRole("button", { name: "Sign in" });
    await expect(button).toBeDisabled();

    // What a password manager does: write the value, fire no event.
    await page.evaluate(() => {
        document.getElementById("dz-email").value = "saved@example.com";
        document.getElementById("dz-password").value = "a saved passphrase";
    });

    await expect(button).toBeEnabled();
});

// ── CHROME'S SEALED AUTOFILL ─────────────────────────────────────────────
//
// The test above writes a value and checks the button wakes up. Chrome does
// not give us a value. It fills the boxes and then refuses to say what it
// put in them until the page has been touched, so el.value reads "" over a
// field that visibly holds an email. Every readable-value test passed while
// the real thing sat there grey.
//
// Playwright cannot make Chrome's password manager fill a form, so this
// reproduces the exact state Chrome leaves behind - empty to JavaScript,
// answering to :-webkit-autofill - and checks the button anyway. The real
// Chrome proof, with a credential saved in Chrome's own password store, is
// a separate script that cannot run inside this suite.

const sealFields = (page) => page.evaluate(() => {
    for (const id of ["dz-email", "dz-password"]) {
        const el = document.getElementById(id);
        const real = el.matches.bind(el);
        el.matches = (sel) => (sel === ":-webkit-autofill" ? true : real(sel));
    }
});

test("a sealed Chrome autofill enables it, with nothing readable and nothing clicked", async ({ page }) => {
    await page.goto("/");
    const button = page.getByRole("button", { name: "Sign in" });
    await expect(button).toBeDisabled();

    await sealFields(page);

    // Nothing to read anywhere. This is the whole difficulty.
    const readable = await page.evaluate(() => [
        document.getElementById("dz-email").value,
        document.getElementById("dz-password").value,
    ]);
    expect(readable).toEqual(["", ""]);

    await expect(button).toBeEnabled();
});

test("Chrome re-sealing a field a few seconds later does not turn the button grey", async ({ page }) => {
    // The regression that cost an afternoon: Chrome fires an input event
    // carrying the real value and re-seals five milliseconds later. Read as
    // "somebody is editing", that put the button back to grey after it had
    // already gone live.
    await page.goto("/");
    await sealFields(page);
    const button = page.getByRole("button", { name: "Sign in" });
    await expect(button).toBeEnabled();

    await page.evaluate(() => {
        const el = document.getElementById("dz-email");
        el.value = "saved@example.com";
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.value = "";                       // Chrome re-seals it
        el.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await page.waitForTimeout(800);
    await expect(button).toBeEnabled();
});

test("emptying a filled field turns the button grey again, with the reason", async ({ page }) => {
    // A flag that cannot be let go of would be a worse bug than the one
    // being fixed: an orange button over an empty box.
    await page.goto("/");
    await sealFields(page);
    const button = page.getByRole("button", { name: "Sign in" });
    await expect(button).toBeEnabled();

    await page.evaluate(() => {
        const el = document.getElementById("dz-email");
        el.matches = Element.prototype.matches.bind(el);   // Chrome drops it
        el.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await expect(button).toBeDisabled();
    await expect(page.getByText("Enter your work email")).toBeVisible();
});

test("every clickable thing on the card shows a pointer", async ({ page }) => {
    await page.goto("/");
    const cursors = await page.evaluate(() =>
        [...document.querySelectorAll(".dz-signin button:not(:disabled), .dz-signin a")]
            .map((el) => `${(el.textContent || "").trim().slice(0, 24)}=${getComputedStyle(el).cursor}`)
    );
    const wrong = cursors.filter((c) => !c.endsWith("=pointer"));
    expect(wrong, `these are clickable and do not show a pointer: ${wrong.join(", ")}`).toEqual([]);
});

test("a wrong password is refused, out loud", async ({ page }) => {
    test.skip(!staff.ready, MISSING);
    await page.goto("/");

    await page.locator("#dz-email").fill(staff.email);
    await page.locator("#dz-password").fill("definitely-not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.locator(".dz-signin-error")).toBeVisible();
});
