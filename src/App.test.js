// What the shell must get right, before anything is built on top of it.
//
// These are UI tests, not permission tests. They prove the rail draws the
// right destinations for each kind of person. They prove nothing about what
// those people may actually reach, which is decided on the server on every
// request and will be tested there, in step 10.

import React from "react";
import { render, screen, within } from "@testing-library/react";
import App from "./App";
import { capabilities } from "./viewer";

// getViewer reads ?as= from the address. jsdom lets us set that.
function viewAs(which) {
    window.history.pushState({}, "", which ? `/chats?as=${which}` : "/chats");
}

describe("the rail", () => {
    test("every destination shows a label, not only an icon", () => {
        viewAs("employee");
        render(<App />);

        // There are two navs on purpose, the rail and the phone tab bar. CSS
        // decides which is visible; both are in the document, so the rail is
        // addressed by position.
        const rail = screen.getAllByRole("navigation", { name: "Main" })[0];

        for (const label of ["Chats", "Escalations", "Files", "People"]) {
            expect(within(rail).getByText(label)).toBeInTheDocument();
        }
    });

    test("a client sees no Mailbox and no Apps", () => {
        viewAs("client");
        render(<App />);
        const rail = screen.getAllByRole("navigation", { name: "Main" })[0];

        expect(within(rail).getByText("Chats")).toBeInTheDocument();
        // Never a client, under any role. This is a locked rule.
        expect(within(rail).queryByText("Mailbox")).not.toBeInTheDocument();
        // A client has no tiles in this build, so the icon goes with them
        // rather than opening an empty grid.
        expect(within(rail).queryByText("Apps")).not.toBeInTheDocument();
        expect(within(rail).queryByText("Command centre")).not.toBeInTheDocument();
    });

    test("an employee sees Mailbox and Apps but not the command centre", () => {
        viewAs("employee");
        render(<App />);
        const rail = screen.getAllByRole("navigation", { name: "Main" })[0];

        expect(within(rail).getByText("Mailbox")).toBeInTheDocument();
        expect(within(rail).getByText("Apps")).toBeInTheDocument();
        expect(within(rail).queryByText("Command centre")).not.toBeInTheDocument();
    });

    test("an admin sees the command centre", () => {
        viewAs("admin");
        render(<App />);
        const rail = screen.getAllByRole("navigation", { name: "Main" })[0];

        expect(within(rail).getByText("Command centre")).toBeInTheDocument();
    });
});

describe("capabilities", () => {
    test("Apps is hidden when there are no tiles, whoever you are", () => {
        const noTiles = { side: "dolluz", role: "admin", appTiles: [] };
        expect(capabilities(noTiles).apps).toBe(false);
        // The rest of an admin's rail is unaffected.
        expect(capabilities(noTiles).commandCentre).toBe(true);
        expect(capabilities(noTiles).mailbox).toBe(true);
    });

    test("Mailbox is never shown to a client, even an admin one", () => {
        const clientAdmin = { side: "client", role: "admin", appTiles: ["dEpr"] };
        expect(capabilities(clientAdmin).mailbox).toBe(false);
    });
});

describe("routing", () => {
    test("the app opens on Chats", () => {
        viewAs("employee");
        window.history.pushState({}, "", "/");
        render(<App />);
        expect(screen.getByRole("heading", { name: "Chats" })).toBeInTheDocument();
    });

    test("an unknown address lands on Chats rather than a dead end", () => {
        viewAs("employee");
        window.history.pushState({}, "", "/no-such-page");
        render(<App />);
        expect(screen.getByRole("heading", { name: "Chats" })).toBeInTheDocument();
    });
});
