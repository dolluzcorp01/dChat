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
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";

// The socket is stubbed out. These tests are about the screen, and a real
// socket.io client in jsdom would spend every test retrying a connection to
// a port that is not there. The cut-off the socket delivers is proved
// against a real gateway by the realtime tests, not here.
let mockRealtimeHandlers = {};
// Plain functions rather than jest.fn, because afterEach resets every mock
// and a reset jest.fn forgets its implementation, so the handler would be
// captured in the first test and nowhere after it.
jest.mock("./realtime", () => ({
    connectRealtime: (handlers) => {
        mockRealtimeHandlers = handlers || {};
        return {};
    },
    disconnectRealtime: () => {},
    // The Chats screen listens to the one open connection. Null means "there
    // is none", which is exactly the situation in a test, and the screen is
    // written to accept that rather than to require a socket.
    getSocket: () => null,
}));

// The rail and the phone tab bar are both in the document at every width:
// CSS decides which one is visible, and jsdom has no layout, so a
// destination that appears in both is found twice. These helpers say "at
// least one" and "none", which is what the tests actually mean.
const railLink = (name) => screen.findAllByRole("link", { name }).then((all) => all[0]);
const noRailLink = (name) => screen.queryAllByRole("link", { name }).length === 0;

// APPS IS NOT A LINK AND HAS NOT BEEN SINCE ROUND A. It opens a panel
// beside the rail instead of going to a page, so it is a button, and a
// button is the right element for a thing that opens something rather
// than going somewhere. This test looked for a link and had been failing
// since round A shipped; the test was wrong, not the rail.
const railButton = (name) => screen.findAllByRole("button", { name }).then((all) => all[0]);
const noRailButton = (name) => screen.queryAllByRole("button", { name }).length === 0;

// MAILBOX IS NOT A ROUTE AND STOPPED BEING ONE IN ROUND B. It is a link
// out of dChat to the company mailbox, in a new tab, so its accessible
// name carries ", opens in a new tab" after the label. Somebody reading
// the rail with a screen reader is told where the click is going to take
// them before they make it, which is the whole reason that text is there,
// and it is why these tests cannot ask for the bare word.
//
// Matched with a pattern rather than a string, because the label and the
// warning are two elements and the accessible name is built by joining
// them: whether a space lands before the comma is the name calculation's
// business, not this test's.
const outwardName = (label) => new RegExp(`^${label}\\s*,\\s*opens in a new tab$`);
const outwardLink = (label) =>
    screen.findAllByRole("link", { name: outwardName(label) }).then((all) => all[0]);
const noOutwardLink = (label) =>
    screen.queryAllByRole("link", { name: outwardName(label) }).length === 0;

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
        name: "Neeha R.",
        firstName: "Neeha",
        initials: "NR",
        email: "staff@dolluzcorp.com",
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
    // Chats is a real screen from phase 2, so a signed-in test renders it and
    // it asks for these two. Answered with nothing rather than left to 404,
    // because a test about the rail should not also be a test about what the
    // conversation list does when the server is broken.
    routes = {
        "/api/v1/workspaces": [200, { workspaces: [] }],
        "/api/v1/conversations": [200, { conversations: [] }],
    };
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

    // THE BUTTON IS GREY UNTIL THE FORM CAN WORK, which is the house rule
    // for every disabled button in dChat, and the grey line under it says
    // what is missing so a grey button is never a dead end. The autofill
    // race that once argued for a live button is handled where it belongs,
    // in useAutofillSync plus a late sweep; see SignIn.test.js, which
    // proves a DOM-only fill turns the button orange with nothing clicked.
    // No red box on arrival: red is for a real failed attempt.
    test("Sign in stays grey until the form can work, and says what is missing", async () => {
        signedOut();
        const { container } = render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        const button = screen.getByRole("button", { name: "Sign in" });
        expect(button).toBeDisabled();
        expect(container.querySelector(".dz-signin-error")).toBeNull();
        expect(screen.getByText("Enter your work email")).toBeInTheDocument();
        expect(global.fetch).not.toHaveBeenCalledWith(
            expect.stringContaining("/login/password"),
            expect.anything()
        );

        await userEvent.type(screen.getByLabelText("Work email"), "not-an-email");
        expect(await screen.findByText("That does not look like an email address")).toBeInTheDocument();
        expect(button).toBeDisabled();

        await userEvent.clear(screen.getByLabelText("Work email"));
        await userEvent.type(screen.getByLabelText("Work email"), "staff@dolluzcorp.com");
        expect(await screen.findByText("Enter your password")).toBeInTheDocument();
        expect(button).toBeDisabled();

        await userEvent.type(screen.getByLabelText("Password"), "a long passphrase");
        expect(button).toBeEnabled();
        expect(container.querySelector(".dz-signin-error")).toBeNull();
    });

    // THE CODE TAB SERVES BOTH SIDES SINCE 28 DECEMBER. It asks the staff
    // door first and the client door second, which is the order the
    // password tab uses. A client address finds nobody at the first door,
    // so the second is asked and that is where the code comes from.
    test("the code tab asks staff first, then clients, and says so", async () => {
        signedOut();
        // The quiet staff answer: a masked address and NO challenge, which
        // is what every address that is not a live dChat employee gets.
        routes["/api/v1/login/code/request"] =
            [200, { stage: "code", sentTo: "ka****@example.com", expiresInMinutes: 5 }];
        routes["/api/v1/client/code"] =
            [200, { sentTo: "ka****@example.com", challenge: "ch", expiresInMinutes: 10 }];

        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        await userEvent.click(screen.getByRole("button", { name: /One-time code/ }));
        expect(screen.getByText(/Dolluz staff and clients\. We email a code/)).toBeInTheDocument();
        expect(screen.queryByText(/For client accounts/)).not.toBeInTheDocument();

        // No password field on this tab: there is nothing to type.
        expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();

        await userEvent.type(screen.getByLabelText("Your email"), "karen@example.com");
        await userEvent.click(screen.getByRole("button", { name: "Email me a code" }));

        await screen.findByRole("heading", { name: "Check your email" });
        expect(global.fetch).toHaveBeenCalledWith(
            expect.stringContaining("/api/v1/login/code/request"),
            expect.anything()
        );
        expect(global.fetch).toHaveBeenCalledWith(
            expect.stringContaining("/api/v1/client/code"),
            expect.anything()
        );
    });

    // AN EMPLOYEE IS SIGNED IN BY THE CODE ALONE. No password before it and
    // no second code after it: the staff door answers with a challenge, the
    // code is typed, and that is the session. The client door is never
    // asked, so nothing is spent on a limit that is not theirs.
    test("an employee signs in with the code and nothing else", async () => {
        signedOut();
        routes["/api/v1/login/code/request"] =
            [200, { stage: "code", challenge: "ch", sentTo: "ne****@dolluzcorp.com", expiresInMinutes: 5 }];
        routes["/login/code/verify"] = [200, { stage: "signed-in" }];

        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        await userEvent.click(screen.getByRole("button", { name: /One-time code/ }));
        await userEvent.type(screen.getByLabelText("Your email"), "staff@dolluzcorp.com");
        await userEvent.click(screen.getByRole("button", { name: "Email me a code" }));

        await screen.findByRole("heading", { name: "Check your email" });
        expect(global.fetch).not.toHaveBeenCalledWith(
            expect.stringContaining("/api/v1/client/code"),
            expect.anything()
        );

        routes["/login/me"] = [200, SIGNED_IN];
        await userEvent.type(screen.getByLabelText("Sign-in code"), "123456");
        await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

        await waitFor(() =>
            expect(global.fetch).toHaveBeenCalledWith(
                expect.stringContaining("/login/code/verify"),
                expect.anything()
            )
        );
    });

    // A code that was never sent, because the address is not known, must
    // still behave like a wrong code. Anything else turns this screen into a
    // way to find out who has an account.
    test("an unknown address on the code tab looks exactly like a known one", async () => {
        signedOut();
        // The quiet answer: a masked address, and NO challenge.
        routes["/api/v1/login/code/request"] =
            [200, { stage: "code", sentTo: "no****@example.com", expiresInMinutes: 5 }];
        routes["/api/v1/client/code"] = [200, { sentTo: "no****@example.com", expiresInMinutes: 10 }];

        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        await userEvent.click(screen.getByRole("button", { name: /One-time code/ }));
        await userEvent.type(screen.getByLabelText("Your email"), "nobody@example.com");
        await userEvent.click(screen.getByRole("button", { name: "Email me a code" }));

        await screen.findByRole("heading", { name: "Check your email" });
        await userEvent.type(screen.getByLabelText("Sign-in code"), "123456");
        await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

        const shown = await screen.findByRole("alert");
        expect(shown).toHaveTextContent(/wrong or has expired/i);
        expect(global.fetch).not.toHaveBeenCalledWith(
            expect.stringContaining("/code/verify"),
            expect.anything()
        );
    });

    test("a refused sign-in says one thing, and never which part was wrong", async () => {
        signedOut();
        const message =
            "We could not sign you in. Check your email and password, then try again. " +
            "If it keeps failing, ask your Dolluz admin whether your dChat access is switched on.";
        routes["/login/password"] = [401, { stage: "failed", message }];
        // The card tries the client door after the staff one refuses, and
        // the second answer is the one shown. Both are the same sentence,
        // which is the point.
        routes["/api/v1/client/password"] = [401, { message }];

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

        await userEvent.type(screen.getByLabelText("Work email"), "staff@dolluzcorp.com");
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
        await userEvent.type(screen.getByLabelText("Work email"), "staff@dolluzcorp.com");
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

        for (const label of ["Chats", "Files", "People", "Escalations"]) {
            expect(await railLink(label)).toBeInTheDocument();
        }
        // Mailbox leaves the app, so it is an outward link. See the note
        // on outwardLink above.
        expect(await outwardLink("Mailbox")).toBeInTheDocument();
        // Apps opens a panel rather than going to a page, so it is a
        // button. See the note on railButton above.
        expect(await railButton("Apps")).toBeInTheDocument();
        // commandCentre is false in this answer, so it is not drawn.
        expect(noRailLink("Command centre")).toBe(true);
    });

    // ── ROUND B: THE MAILBOX IS A LINK OUT, NOT A PAGE ──────────────────

    test("Mailbox points at the address the server sent, in a new tab", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        render(<App />);

        const link = await outwardLink("Mailbox");
        expect(link.getAttribute("href")).toBe(SIGNED_IN.mailboxUrl);
        expect(link.getAttribute("target")).toBe("_blank");
        // noreferrer does two jobs at once: the new tab cannot reach back
        // into this one through window.opener, and the mailbox is never
        // told which page sent somebody to it.
        expect(link.getAttribute("rel")).toBe("noreferrer");
    });

    test("an empty mailbox setting means no Mailbox item at all", async () => {
        // This is what the server sends when the mailbox_url setting is
        // blank, or holds something that is not an http address. A dead
        // link is worse than no link, so the item is not drawn.
        routes["/login/me"] = [200, {
            ...SIGNED_IN,
            can: { ...SIGNED_IN.can, mailbox: false },
            mailboxUrl: "",
        }];
        render(<App />);

        await railLink("Chats");
        expect(noOutwardLink("Mailbox")).toBe(true);
        expect(noRailLink("Mailbox")).toBe(true);
    });

    test("a client is never shown the Mailbox, and never sent the address", async () => {
        // The company mailbox is a Dolluz thing. The server decides this,
        // not the browser: a client's answer carries mailbox false AND an
        // empty address, so there is nothing to draw and nothing to find
        // by reading the response.
        const CLIENT = {
            ...SIGNED_IN,
            viewer: {
                kind: "client",
                client_user_id: 7,
                client_id: 3,
                name: "Riya Shah",
                firstName: "Riya",
                initials: "RS",
                email: "riya@example.com",
                avatar: null,
                role: null,
            },
            can: {
                chats: true,
                escalations: true,
                files: true,
                people: true,
                mailbox: false,
                apps: false,
                commandCentre: false,
            },
            tiles: [],
            mailboxUrl: "",
        };
        routes["/login/me"] = [200, CLIENT];
        render(<App />);

        await railLink("Chats");
        expect(noOutwardLink("Mailbox")).toBe(true);
        expect(noRailLink("Mailbox")).toBe(true);
        expect(CLIENT.mailboxUrl).toBe("");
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
        // Neither shape of it: not a link and not the panel button.
        expect(noRailLink("Apps")).toBe(true);
        expect(noRailButton("Apps")).toBe(true);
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

// ── The address bar, across a sign-out ──────────────────────────
//
// THE BUG THESE EXIST FOR. On a shared machine the address bar still said
// /chats/4012 after somebody signed out, and the next person to sign in
// opened that conversation. Even when they were allowed to read it,
// landing in it is the previous person's business showing through.

describe("the address across a sign-out", () => {
    test("signing out takes the conversation out of the address", async () => {
        window.history.pushState({}, "", "/chats/4012");
        routes["/login/me"] = [200, SIGNED_IN];
        routes["/login/logout"] = [200, { ok: true }];
        // The screen will ask for the conversation. It does not matter what
        // comes back: this test is about the address.
        routes["/api/v1/conversations/4012"] = [404, { message: "Conversation not found." }];

        render(<App />);
        await railLink("Chats");
        expect(window.location.pathname).toBe("/chats/4012");

        await userEvent.click(screen.getAllByRole("button", { name: /Account and more/ })[0]);
        await userEvent.click(screen.getAllByRole("menuitem", { name: "Sign out" })[0]);
        await userEvent.click(
            screen.getAllByRole("menuitem", { name: "Sign out of everything" })[0]
        );

        await waitFor(() =>
            expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument()
        );
        expect(window.location.pathname).toBe("/chats");
    });

    test("arriving at a conversation while signed out lands on the list, not on it", async () => {
        window.history.pushState({}, "", "/chats/4012");
        signedOut();

        render(<App />);
        await screen.findByRole("heading", { name: "Sign in" });

        await waitFor(() => expect(window.location.pathname).toBe("/chats"));
    });
});

// ── The account menu ────────────────────────────────────────────

// The rail and the phone tab bar each have their own avatar, and both are in
// the document at every width because CSS decides which is seen. In DOM
// order the rail comes first, so index 0 is the desktop menu and index 1 is
// the phone one.
const DESKTOP = 0;
const PHONE = 1;

const openMenu = async (which) => {
    await userEvent.click(screen.getAllByRole("button", { name: /Account and more/ })[which]);
};

describe("the account menu", () => {
    test("on desktop it is who you are and how to leave, and nothing else", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        render(<App />);
        await railLink("Chats");

        await openMenu(DESKTOP);

        const menu = screen.getAllByRole("menu")[DESKTOP];
        expect(menu).toHaveTextContent(SIGNED_IN.viewer.name);
        expect(menu).toHaveTextContent(SIGNED_IN.viewer.email);

        // The rail already shows every destination this person is allowed.
        // Repeating three of them here would be two routes to the same page
        // and would make the menu look like it held something extra.
        const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
        expect(items.map((el) => el.textContent)).toEqual(["Sign out"]);
    });

    test("on a phone it carries the destinations the tab bar could not fit", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        render(<App />);
        await railLink("Chats");

        await openMenu(PHONE);

        const menu = screen.getAllByRole("menu")[0];
        const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
        const labels = items.map((el) => el.textContent);

        // SIR'S 25 DECEMBER ANSWER. The bar is Chats, Tickets, Escalations,
        // Files and Me; everything else is in here, which now means People
        // as well as Mailbox and Apps. Without them a narrow window would
        // make them unreachable.
        expect(labels).toContain("People");
        expect(labels).toContain("Mailbox, opens in a new tab");
        expect(labels).toContain("Apps");
        expect(labels).toContain("Sign out");
    });
});

// ── The brand ───────────────────────────────────────────────────

test("the sign-in title carries the orange dot, and the panel carries the lockup", async () => {
    routes["/login/me"] = [401, { message: "Not signed in." }];
    const { container } = render(<App />);

    const title = await screen.findByRole("heading", { name: /^dChat\s*\.$/, level: 1 });
    // The dot is its own element so it can be orange while the word is not.
    expect(title.querySelector(".dz-signin-dot")).toHaveTextContent(".");

    // Exactly one. There used to be a second, in a "Dolluz Corp." built
    // out of live text at the top of the panel. That is now the reversed
    // lockup image, which draws its own lettering and its own dot, so a
    // CSS dot there would be a duplicate nobody could keep in step.
    expect(container.querySelectorAll(".dz-signin-dot").length).toBe(1);

    const lockup = container.querySelector(".dz-signin-lockup");
    expect(lockup).toBeInTheDocument();
    expect(lockup.tagName).toBe("IMG");
    // The words are in the picture, so they have to be in the alt text or
    // a screen reader hears nothing at all where the brand should be.
    expect(lockup).toHaveAttribute("alt", expect.stringContaining("Dolluz Corp"));
});

// ── The one minute cut-off, as the person sees it ───────────────────

test("a connection the server cuts returns the app to sign-in, saying why", async () => {
    // The server sweeps its open sockets every minute and says session:ended
    // on the way out. This is the browser's half of that: the tab does not
    // sit there looking signed in until somebody clicks something.
    routes["/login/me"] = [200, SIGNED_IN];
    render(<App />);
    await railLink("Chats");

    await waitFor(() => expect(mockRealtimeHandlers.onEnded).toBeDefined());

    await act(async () => {
        mockRealtimeHandlers.onEnded("Your session was ended by an administrator.");
    });

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(
        screen.getByText("Your session was ended by an administrator.")
    ).toBeInTheDocument();
});

// ── Autofill, on the real sign-in screen ───────────────────────────

test("a browser filling a saved email and password signs in on the first press", async () => {
    // The hook has its own tests against a harness. This one is the screen
    // itself, because the bug was reported here: Chrome filled both fields
    // and the button stayed disabled saying "Enter your work email" over a
    // field that visibly held one.
    //
    // What a browser autofill actually does: writes the DOM value and fires
    // no change event at all. Typing into the field would hide the bug.
    signedOut();
    render(<App />);

    const email = await screen.findByLabelText("Work email");
    const password = screen.getByLabelText("Password");
    const button = screen.getByRole("button", { name: "Sign in" });

    // The screen has had no change event, so React still believes both
    // fields are empty. The press has to work anyway.
    await act(async () => {
        email.value = "staff@dolluzcorp.com";
        password.value = "whatever-was-saved";
    });

    routes["/login/password"] = [200, { stage: "code", challenge: "x", sentTo: "s...@dolluzcorp.com" }];
    await userEvent.click(button);

    await waitFor(() => {
        const call = global.fetch.mock.calls.find((c) => String(c[0]).includes("/login/password"));
        expect(call).toBeTruthy();
        expect(JSON.parse(call[1].body)).toMatchObject({
            email: "staff@dolluzcorp.com",
            password: "whatever-was-saved",
        });
    });
    expect(screen.queryByText("Enter your work email.")).not.toBeInTheDocument();
});

// ── The invite link ──────────────────────────────────────────────────────
//
// Found in the browser on 19 December: the gate redirects to /chats when
// the session goes from "loading" to "out", and on a first load that fired
// before the Join screen had rendered. Somebody following an invite link
// landed on the password form with nothing said about the invite at all.

describe("the invite link", () => {
    const atInvite = (token = "a-token") => {
        window.history.pushState({}, "", `/invite/${token}`);
    };

    afterEach(() => {
        window.history.pushState({}, "", "/");
    });

    test("an invite link shows the Join screen and stays at its own address", async () => {
        signedOut();
        atInvite();
        routes["/api/v1/client/invite/"] = [200, {
            state: "ok",
            email: "ka****@example.com",
            clientName: "A client",
            hasPassword: false,
        }];
        render(<App />);

        expect(await screen.findByText(/ka\*\*\*\*@example\.com/)).toBeInTheDocument();
        expect(window.location.pathname).toBe("/invite/a-token");
        expect(screen.queryByLabelText(/work email/i)).not.toBeInTheDocument();
    });

    test("a dead invite link says so, rather than showing the password form", async () => {
        signedOut();
        atInvite("not-a-real-token");
        routes["/api/v1/client/invite/"] = [404, {
            state: "dead",
            message: "This invite link is no longer valid. Ask whoever invited you for a new one.",
        }];
        render(<App />);

        expect(await screen.findByText(/no longer valid/i)).toBeInTheDocument();
        expect(window.location.pathname).toBe("/invite/not-a-real-token");
        expect(screen.queryByLabelText(/work email/i)).not.toBeInTheDocument();
        expect(screen.getByText(/go to the sign-in page/i)).toBeInTheDocument();
    });

    test("a signed-in person does not sit on an invite link", async () => {
        routes["/login/me"] = [200, SIGNED_IN];
        atInvite();
        render(<App />);

        await waitFor(() => expect(window.location.pathname).toBe("/chats"));
    });
});
