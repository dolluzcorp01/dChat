// The open card has to move when somebody else moves it.
//
// This is the bug Pavithran found on the client side: an escalation was
// acknowledged and resolved by an admin, and the client's card changed its
// header to "Resolved in 5 min" while the timeline underneath still said
// "Waiting for acknowledgement", the resolution never appeared, and
// "Withdraw it" was still offered on something already closed. The socket
// reloaded the list and nothing reloaded the card.

import React from "react";
import { render, screen, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

jest.mock("../api", () => ({ api: { get: jest.fn(), post: jest.fn(), del: jest.fn() } }));
// onSetupChanged is part of this module now: the recipient list on the
// Raise form re-reads when an Admin changes it. Nothing here uses it,
// so it hands back the unsubscribe an effect expects and does no more.
jest.mock("../realtime", () => ({ getSocket: jest.fn(), onSetupChanged: () => () => {} }));
jest.mock("../session", () => ({ useSession: () => ({ data: { viewer: { kind: "client" } } }) }));

const { api } = require("../api");
const { getSocket } = require("../realtime");
const Escalations = require("./Escalations").default;

function fakeSocket() {
    const handlers = {};
    return {
        on: (n, f) => { (handlers[n] = handlers[n] || []).push(f); },
        off: (n, f) => { handlers[n] = (handlers[n] || []).filter((x) => x !== f); },
        fire: (n, p) => (handlers[n] || []).forEach((f) => f(p)),
    };
}

const ROW = {
    escalation_id: 3, reference: "ESC-003", title: "TEST invoice", status: "open",
    urgency: "normal", team_id: 1, team_name: "TEST Team", client_name: "TEST Client",
    conversation_id: 6, conversation_kind: "dm", conversation_with: "TEST Admin",
    in_conversation: true, raised_by: "TEST Client One", raised_by_me: true,
    raised_time: "2026-12-19 17:00:00", acknowledged_time: null, resolved_time: null,
    resolution_note: null, owner_name: null, minutes_open: 1,
    minutes_to_acknowledge: null, minutes_to_resolve: null,
};

const OPEN_CARD = {
    escalation: ROW,
    timeline: [{ event_id: 1, kind: "raised", who: "TEST Client One", detail: null, created_time: "2026-12-19 17:00:00" }],
    messages: [], notes: [],
    can: { administer: false, withdraw: true, note: false },
};

const RESOLVED = { ...ROW, status: "resolved", resolution_note: "TEST invoice corrected", resolved_time: "2026-12-19 17:05:00", minutes_to_resolve: 5, minutes_open: null };

const RESOLVED_CARD = {
    escalation: RESOLVED,
    timeline: [
        ...OPEN_CARD.timeline,
        { event_id: 2, kind: "acknowledged", who: "TEST Admin", detail: null, created_time: "2026-12-19 17:02:00" },
        { event_id: 3, kind: "resolved", who: "TEST Admin", detail: null, created_time: "2026-12-19 17:05:00" },
    ],
    messages: [], notes: [],
    // The server already says so. The screen has to ask it again to find out.
    can: { administer: false, withdraw: false, note: false },
};

function route(state) {
    api.get.mockImplementation((path) => {
        if (path.startsWith("/api/v1/escalations?")) {
            return Promise.resolve({
                escalations: [state === "open" ? ROW : RESOLVED],
                counts: { all: 1, open: state === "open" ? 1 : 0, acknowledged: 0, resolved: state === "open" ? 0 : 1 },
                can: { administer: false },
            });
        }
        if (path === "/api/v1/escalations/3") {
            return Promise.resolve(state === "open" ? OPEN_CARD : RESOLVED_CARD);
        }
        return Promise.resolve({});
    });
}

beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset().mockResolvedValue({});
    getSocket.mockReset();
});

test("an open card is rewritten in full when somebody else moves the escalation", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    route("open");

    render(
        <MemoryRouter initialEntries={["/escalations?open=3"]}>
            <Escalations />
        </MemoryRouter>
    );

    // The card as it starts: open, waiting, and withdrawable.
    await screen.findByText("Waiting for acknowledgement");
    expect(screen.getByText(/Withdraw it/)).toBeInTheDocument();
    expect(screen.queryByText("TEST invoice corrected")).not.toBeInTheDocument();

    // An admin somewhere else resolves it.
    route("resolved");
    await act(async () => { socket.fire("escalation:updated", { escalation_id: 3 }); });

    // Every part of the card, not just the header.
    await waitFor(() => expect(screen.getByText("TEST invoice corrected")).toBeInTheDocument());
    expect(screen.queryByText("Waiting for acknowledgement")).not.toBeInTheDocument();
    expect(screen.getByText(/marked it resolved/)).toBeInTheDocument();
    // And the one that mattered most: withdrawing something already closed.
    expect(screen.queryByText(/Withdraw it/)).not.toBeInTheDocument();
});

test("the card is asked again, rather than patched from the event", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    route("open");

    render(
        <MemoryRouter initialEntries={["/escalations?open=3"]}>
            <Escalations />
        </MemoryRouter>
    );
    await screen.findByText("Waiting for acknowledgement");

    const before = api.get.mock.calls.filter((c) => c[0] === "/api/v1/escalations/3").length;
    // An event carrying a status would be a second source of truth. This one
    // carries nothing useful on purpose, and the card must still be right.
    await act(async () => { socket.fire("escalation:updated", {}); });
    await waitFor(() => {
        const after = api.get.mock.calls.filter((c) => c[0] === "/api/v1/escalations/3").length;
        expect(after).toBeGreaterThan(before);
    });
});
