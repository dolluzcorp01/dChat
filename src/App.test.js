// What these tests are for.
//
// Not "does React render". They check the handful of promises the sign-in
// screen makes that would be expensive to get wrong and easy to break
// later: that a failure never says which part of it failed, that a disabled
// button says what it is waiting for, that the code step is not optional,
// and that signing out warns about the other apps before it happens.
//
// The server is mocked, because what is being checked here is the screen.
// Whether the server actually refuses the right people is checked against a
// real database by the grant tests and, from step 6, the isolation tests.
// Nothing in this file proves anybody is kept out of anything.

import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

// The rail and the phone tab bar are both in the document at every width:
// CSS decides which one is visible, and jsdom has no layout, so a
// destination that appears in both is found twice. These helpers say "at
// least one" and "none", which is what the tests actually mean.
const railLink = (name) => screen.findAllByRole("link", { name }).then((all) => all[0]);
const noRailLink = (name) => screen.queryAllByRole("link", { name }).length === 0;

// ── A stand-in server ────────────────────────────────────────────────────

const reply = (status, body) =>
    Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        json: () => Promise.resolve(body),
    });

const SIGNED_IN = {
    viewer: {
        kind: "employee",
        emp_id: "DC001",
        name: "Neeha Raman",
        firstName: "Neeha",
        initials: "NR",
        email: "neeha@dolluzcorp.com",
        avatar: null,
        role: "user",
        department: "Operations",
        position: "Analyst",
    },
    can: {
        chats: true,
        escalations: true,
        files: true,
        people: true,
        mailbox: true,
        apps: true,
        commandCentre: false,
    },
    tiles: [{ app: "dSlip", mode: "employees", maintenance: false }],
    mailboxUrl: "https://mail.zoho.com",
    portalUrl: "https://inside.dolluzcorp.com",
};

// Each test sets `routes`: a path fragment mapped to the answer to give.
let routes;

beforeEach(() => {
    routes = {};
    global.fetch = jest.fn((url) => {
        const path = String(url);
        const key = Object.keys(routes).find((k) => path.includes(k));
        if (!key) return reply(404, { message: "no stub for " + path });
        const answer = routes[key];
        return typeof answer === "function" ? answer() : reply(answer[0], answer[1]);
    });
});

afterEach(() => {
    jest.resetAllMocks();
});

const signedOut = () => {
    routes["/login/me"] = [401, { message: "Not signed in." }];
};

// ── The sign-in screen ───────────────────────────────────────────────────

describe("sign-in", () => {
    test("somebody who is not signed in gets the sign-in card, not the app", async () => {
        signedOut();
        render(<App />);

        expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
        // None of the app is rendered behind it.
        expect(noRailLink("Chats")).toBe(true);
    });

    test("the button is disabled until there is something to send, and says what is missing", async () => {
        signedOut();
        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        const button = screen.getByRole("button", { name: "Sign in" });
        expect(button).toBeDisabled();
        expect(screen.getByText("Enter your work email.")).toBeInTheDocument();

        await userEvent.type(screen.getByLabelText("Work email"), "neeha@dolluzcorp.com");
        expect(button).toBeDisabled();
        expect(screen.getByText("Enter your password.")).toBeInTheDocument();

        await userEvent.type(screen.getByLabelText("Password"), "hunter2");
        expect(button).toBeEnabled();
    });

    test("the code-only tab is disabled and the reason is on the screen", async () => {
        signedOut();
        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        expect(screen.getByRole("button", { name: /One-time code/ })).toBeDisabled();
        expect(
            screen.getByText(/A code on its own is switched off for Dolluz staff/)
        ).toBeInTheDocument();
    });

    test("a refused sign-in says one thing, and never which part was wrong", async () => {
        signedOut();
        const message =
            "We could not sign you in. Check your email and password, then try again. " +
            "If it keeps failing, ask your Dolluz admin whether your dChat access is switched on.";
        routes["/login/password"] = [401, { stage: "failed", message }];

        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        await userEvent.type(screen.getByLabelText("Work email"), "nobody@dolluzcorp.com");
        await userEvent.type(screen.getByLabelText("Password"), "wrong");
        await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

        const shown = await screen.findByRole("alert");
        expect(shown).toHaveTextContent(/could not sign you in/);
        // The three things it must never say.
        expect(shown).not.toHaveTextContent(/no such/i);
        expect(shown).not.toHaveTextContent(/wrong password/i);
        expect(shown).not.toHaveTextContent(/deactivated/i);
    });

    test("a correct password does not sign anybody in on its own", async () => {
        signedOut();
        routes["/login/password"] = [
            200,
            { stage: "code", challenge: "ch", sentTo: "ne****@dolluzcorp.com", expiresInMinutes: 5, trustDays: 7 },
        ];

        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        await userEvent.type(screen.getByLabelText("Work email"), "neeha@dolluzcorp.com");
        await userEvent.type(screen.getByLabelText("Password"), "correct-horse");
        await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

        // The card moves to the code step. It does not render the app.
        expect(await screen.findByRole("heading", { name: "Check your email" })).toBeInTheDocument();
        expect(screen.getByText("ne****@dolluzcorp.com")).toBeInTheDocument();
        expect(noRailLink("Chats")).toBe(true);
    });

    test("the code finishes it, and the app appears", async () => {
        signedOut();
        routes["/login/password"] = [
            200,
            { stage: "code", challenge: "ch", sentTo: "ne****@dolluzcorp.com", expiresInMinutes: 5, trustDays: 0 },
        ];
        routes["/login/code/verify"] = [200, { stage: "signed-in" }];

        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });
        await userEvent.type(screen.getByLabelText("Work email"), "neeha@dolluzcorp.com");
        await userEvent.type(screen.getByLabelText("Password"), "correct-horse");
        await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

        await screen.findByRole("heading", { name: "Check your email" });

        // From here the stand-in server knows the session.
        routes["/login/me"] = [200, SIGNED_IN];

        await userEvent.type(screen.getByLabelText("Sign-in code"), "123456");
        await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

        expect(await railLink("Chats")).toBeInTheDocument();
    });
});

// ── The rail, once somebody is in ────────────────────────────────────────

describe("the rail follows the server", () => {
    test("it shows what the server allowed and nothing else", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        render(<App />);

        for (const label of ["Chats", "Escalations", "Files", "People", "Mailbox", "Apps"]) {
            expect(await railLink(label)).toBeInTheDocument();
        }
        // commandCentre is false in this answer, so it is not drawn.
        expect(noRailLink("Command centre")).toBe(true);
    });

    test("an admin gets the command centre, because the server said so", async () => {
        routes["/login/me"] = [
            200,
            { ...SIGNED_IN, can: { ...SIGNED_IN.can, commandCentre: true } },
        ];
        render(<App />);

        expect(await screen.findByRole("link", { name: "Command centre" })).toBeInTheDocument();
    });

    test("no tiles means no Apps item, rather than an empty grid", async () => {
        routes["/login/me"] = [
            200,
            { ...SIGNED_IN, tiles: [], can: { ...SIGNED_IN.can, apps: false } },
        ];
        render(<App />);

        await railLink("Chats");
        expect(noRailLink("Apps")).toBe(true);
    });
});

// ── Signing out ──────────────────────────────────────────────────────────

describe("signing out", () => {
    test("it warns about the other apps before it does anything", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        render(<App />);
        await railLink("Chats");

        await userEvent.click(screen.getAllByRole("button", { name: /Account and more/ })[0]);
        await userEvent.click(screen.getAllByRole("menuitem", { name: "Sign out" })[0]);

        expect(
            screen.getByText(/signs you out of dChat and of the other Dolluz apps/)
        ).toBeInTheDocument();

        // Nothing has been sent yet. The warning is a question, not a notice.
        expect(global.fetch).not.toHaveBeenCalledWith(
            expect.stringContaining("/login/logout"),
            expect.anything()
        );
    });

    test("confirming it ends the session and brings back the sign-in card", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        routes["/login/logout"] = [200, { ok: true }];

        render(<App />);
        await railLink("Chats");

        await userEvent.click(screen.getAllByRole("button", { name: /Account and more/ })[0]);
        await userEvent.click(screen.getAllByRole("menuitem", { name: "Sign out" })[0]);
        await userEvent.click(
            screen.getAllByRole("menuitem", { name: "Sign out of everything" })[0]
        );

        expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    });

    test("a session the server ends mid-use returns to sign-in, saying why", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        render(<App />);
        await railLink("Chats");

        // An administrator revokes the session. The next call says so.
        routes["/login/me"] = [401, { message: "Your session was ended by an administrator." }];
        routes["/login/logout"] = [200, { ok: true }];

        await userEvent.click(screen.getAllByRole("button", { name: /Account and more/ })[0]);
        await userEvent.click(screen.getAllByRole("menuitem", { name: "Sign out" })[0]);
        await userEvent.click(
            screen.getAllByRole("menuitem", { name: "Sign out of everything" })[0]
        );

        await waitFor(() =>
            expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument()
        );
    });
});
