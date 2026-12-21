// SIGN IN. The one screen everybody meets, and the one that has broken
// twice: once because the button was grey over an autofilled form, and
// once because it was orange over an empty one with a red box above it.
//
// Nothing here needs an account except the last two checks.

const { test, expect } = require("@playwright/test");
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
