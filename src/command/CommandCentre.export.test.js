// A FILE ARRIVES WHEN SOMEBODY PRESSES EXPORT, AND AT NO OTHER MOMENT.
//
// Pavithran saw a download he had not asked for. This drives the screen
// the way he was using it - load it, change the dates, press Apply, move
// between tabs, let it re-render - and fails if a single byte is
// requested. Then it presses Export once and checks that exactly one
// request went out, to the right address.

import React from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import CommandCentre from "./CommandCentre";

jest.mock("../api", () => ({
    api: { get: jest.fn(), post: jest.fn() },
    downloadFile: jest.fn(),
}));
jest.mock("../realtime", () => ({ getSocket: () => null }));

const { api, downloadFile } = require("../api");

const PRESENCE = {
    figures: { avg_online: 3, people: 1, days: 1 },
    rows: [{
        member_key: "e:TEST001", name: "TEST Person", emp_id: "TEST001",
        date: "2026-12-21", first_seen: "09:02", last_seen: "18:10", minutes: 480,
    }],
};
const AUDIT = {
    rows: [{
        audit_id: 1, created_time: "2026-12-21T06:00:00.000Z",
        who: "TEST Person", who_id: "TEST001", action: "Audit log export",
        entity_type: "audit_log", entity_id: null, detail: "15/12/2026 to 21/12/2026, 2 rows",
        ip: "127.0.0.1",
    }],
    actions: ["Audit log export"],
    clients: [],
};

beforeEach(() => {
    api.get.mockReset();
    downloadFile.mockReset();
    api.get.mockImplementation((path) => {
        if (path.startsWith("/api/v1/admin/presence")) return Promise.resolve(PRESENCE);
        if (path.startsWith("/api/v1/admin/audit")) return Promise.resolve(AUDIT);
        if (path.includes("dm-review/escalations")) return Promise.resolve({ escalations: [] });
        return Promise.resolve({ tiles: {}, clients: [], escalations: [] });
    });
});

const show = () => render(
    <MemoryRouter initialEntries={["/command?view=presence"]}>
        <CommandCentre />
    </MemoryRouter>
);

test("loading the page, filtering, applying and changing tabs downloads nothing", async () => {
    show();
    await screen.findByText("TEST Person");

    // Change both dates.
    const boxes = document.querySelectorAll('input[type="date"]');
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    fireEvent.change(boxes[0], { target: { value: "2026-12-01" } });
    fireEvent.change(boxes[1], { target: { value: "2026-12-21" } });

    // Press Apply.
    const apply = await screen.findByRole("button", { name: /Apply|Reading/ });
    await act(async () => { fireEvent.click(apply); });

    // Move to the audit tab and back.
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Audit log" }));
    });
    await screen.findByText(/15\/12\/2026 to 21\/12\/2026/);
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Presence report" }));
    });
    await screen.findByText("TEST Person");

    expect(downloadFile).not.toHaveBeenCalled();
});

test("pressing Export downloads once, from the address the filters say", async () => {
    downloadFile.mockResolvedValue(true);
    show();
    await screen.findByText("TEST Person");

    const boxes = document.querySelectorAll('input[type="date"]');
    fireEvent.change(boxes[0], { target: { value: "2026-12-01" } });
    fireEvent.change(boxes[1], { target: { value: "2026-12-21" } });

    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    });

    expect(downloadFile).toHaveBeenCalledTimes(1);
    expect(downloadFile.mock.calls[0][0])
        .toBe("/api/v1/admin/presence.xlsx?from=2026-12-01&to=2026-12-21");
});

// F2 page 4 writes this column as "16 Dec". The report already says
// which range it covers at the top, so the year on every row was noise.
test("the date column reads the way F2 draws it", async () => {
    show();
    await screen.findByText("TEST Person");
    expect(screen.getByText("21 Dec")).toBeInTheDocument();
    expect(screen.queryByText("2026-12-21")).toBeNull();
    expect(screen.queryByText("21/12/2026")).toBeNull();
});

test("the audit log shows plain words, not the JSON underneath", async () => {
    render(
        <MemoryRouter initialEntries={["/command?view=audit"]}>
            <CommandCentre />
        </MemoryRouter>
    );
    await screen.findByText(/15\/12\/2026 to 21\/12\/2026, 2 rows/);
    expect(document.body.textContent).not.toMatch(/\{"/);
    expect(document.body.textContent).not.toMatch(/null/);
    // And who did it is a person, not an id.
    expect(screen.getByText("TEST Person")).toBeInTheDocument();
});

// ── Your review requests, and the filter bar ─────────────────────────────

const REVIEWS = {
    reviews: [{
        request_id: 7, conversation_id: 6, escalation_id: 8, reference: "ESC-008",
        requested_by: "TEST001", requested_by_name: "TEST Admin",
        asked_time: "2026-12-21T05:40:00.000Z", reason: "checking the dates",
        urgency: "urgent", state: "allowed", word: "Allowed",
        people: [
            { member_key: "c:101", name: "TEST Client", answer: "allow", answered_time: "2026-12-21T05:45:00.000Z" },
            { member_key: "e:TEST002", name: "TEST Person", answer: "allow", answered_time: "2026-12-21T05:46:00.000Z" },
        ],
        waiting_on: [], declined_by: [], wait_minutes: 120, seconds_left: 0,
        may_override: false, may_open: true, blocked_because: "", session: null,
    }],
};

test("the review tab lists the requests you have made, after a reload", async () => {
    api.get.mockImplementation((path) => {
        if (path === "/api/v1/admin/dm-review") return Promise.resolve(REVIEWS);
        if (path.includes("dm-review/escalations")) return Promise.resolve({ escalations: [] });
        return Promise.resolve({ tiles: {}, clients: [], escalations: [] });
    });

    render(
        <MemoryRouter initialEntries={["/command?view=review"]}>
            <CommandCentre />
        </MemoryRouter>
    );

    await screen.findByText("Your review requests");
    expect(await screen.findByText("ESC-008")).toBeInTheDocument();
    expect(screen.getByText("Allowed")).toBeInTheDocument();
    expect(screen.getByText(/TEST Client and TEST Person/)).toBeInTheDocument();
    // The way back in is on the row itself.
    expect(screen.getByRole("button", { name: /Open read only/ })).toBeEnabled();
});

test("a request still waiting says who on, and offers no way in", async () => {
    api.get.mockImplementation((path) => {
        if (path === "/api/v1/admin/dm-review") {
            return Promise.resolve({ reviews: [{
                ...REVIEWS.reviews[0],
                state: "waiting", word: "Waiting", may_open: false,
                waiting_on: ["TEST Client"], seconds_left: 300,
                people: [{ member_key: "c:101", name: "TEST Client", answer: null, answered_time: null }],
                blocked_because: "Waiting for TEST Client.",
            }] });
        }
        if (path.includes("dm-review/escalations")) return Promise.resolve({ escalations: [] });
        return Promise.resolve({ tiles: {}, clients: [], escalations: [] });
    });

    render(
        <MemoryRouter initialEntries={["/command?view=review"]}>
            <CommandCentre />
        </MemoryRouter>
    );

    await screen.findByText("Waiting");
    expect(screen.getByText(/Waiting for TEST Client/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open read only/ })).toBeNull();
});

test("one being read says Open and does not offer to open it again", async () => {
    api.get.mockImplementation((path) => {
        if (path === "/api/v1/admin/dm-review") {
            return Promise.resolve({ reviews: [{
                ...REVIEWS.reviews[0],
                word: "Open",
                session: { session_id: 3, open_now: true, seconds_open_left: 600, messages_shown: 12, ended_reason: null },
            }] });
        }
        if (path.includes("dm-review/escalations")) return Promise.resolve({ escalations: [] });
        return Promise.resolve({ tiles: {}, clients: [], escalations: [] });
    });

    render(
        <MemoryRouter initialEntries={["/command?view=review"]}>
            <CommandCentre />
        </MemoryRouter>
    );

    await screen.findByText("Open");
    expect(screen.getByText(/Being read now, closes in 10 min/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open read only/ })).toBeNull();
});

test("the three audit filters all carry their label above the control", async () => {
    render(
        <MemoryRouter initialEntries={["/command?view=audit"]}>
            <CommandCentre />
        </MemoryRouter>
    );
    await screen.findByText(/15\/12\/2026 to 21\/12\/2026/);

    const bar = document.querySelector(".dz-cc-filters");
    expect(bar).toBeTruthy();
    // Action is a picker and From and To are date boxes. All three must
    // put their label first, so the bar reads as one line.
    const action = bar.querySelector(".dz-drop");
    expect(action.firstElementChild.className).toMatch(/dz-drop-label/);
    for (const field of bar.querySelectorAll(".dz-cc-field > .dz-label")) {
        expect(field).toBeInTheDocument();
    }
});

test("the detail column is allowed to wrap", async () => {
    render(
        <MemoryRouter initialEntries={["/command?view=audit"]}>
            <CommandCentre />
        </MemoryRouter>
    );
    const cell = await screen.findByText(/15\/12\/2026 to 21\/12\/2026, 2 rows/);
    expect(cell.className).toMatch(/dz-cc-detail/);
});

test("asking clears the form and leaves the action on the row", async () => {
    const asked = { ...REVIEWS.reviews[0] };
    let listed = { reviews: [] };
    api.get.mockImplementation((path) => {
        if (path === "/api/v1/admin/dm-review") return Promise.resolve(listed);
        if (path === "/api/v1/admin/dm-review/escalations") {
            return Promise.resolve({ escalations: [{
                escalation_id: 8, reference: "ESC-008", title: "TEST late delivery",
                client_name: "TEST Client", team_name: "TEST Team", urgency: "urgent",
            }] });
        }
        if (path.includes("/chats")) {
            return Promise.resolve({ chats: [{
                conversation_id: 6, label: "TEST Client and TEST Person",
                last_message_time: "2026-12-21T05:00:00.000Z",
            }] });
        }
        return Promise.resolve({ tiles: {}, clients: [], escalations: [] });
    });
    api.post.mockImplementation(() => {
        listed = { reviews: [asked] };
        return Promise.resolve({ review: asked });
    });

    render(
        <MemoryRouter initialEntries={["/command?view=review"]}>
            <CommandCentre />
        </MemoryRouter>
    );
    await screen.findByText("Your review requests");

    // Fill the form in and ask.
    await waitFor(() => expect(document.getElementById("dz-cc-esc")).not.toBeDisabled());
    fireEvent.click(document.getElementById("dz-cc-esc"));
    fireEvent.click(await screen.findByText(/ESC-008 - TEST late delivery/));

    await waitFor(() => expect(document.getElementById("dz-cc-conv")).not.toBeDisabled());
    fireEvent.click(document.getElementById("dz-cc-conv"));
    fireEvent.click(await screen.findByText("TEST Client and TEST Person"));
    fireEvent.change(screen.getByLabelText(/Reason/), {
        target: { value: "checking what was agreed" },
    });

    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Ask to review" }));
    });

    // The form is empty again and says so, and there is exactly one way
    // into the chat: the button on the row.
    expect(screen.getByText(/Asked. It is in your list below/)).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(screen.getAllByRole("button", { name: /Open read only/ })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Start again" })).toBeNull();
});

test("a review of an escalation that is over says so and offers no way in", async () => {
    api.get.mockImplementation((path) => {
        if (path === "/api/v1/admin/dm-review") {
            return Promise.resolve({ reviews: [{
                ...REVIEWS.reviews[0],
                word: "Closed: escalation resolved",
                escalation_over: "resolved", may_open: false,
                blocked_because: "That escalation was resolved, so its chat can no longer be read.",
            }] });
        }
        if (path.includes("dm-review/escalations")) return Promise.resolve({ escalations: [] });
        return Promise.resolve({ tiles: {}, clients: [], escalations: [] });
    });

    render(
        <MemoryRouter initialEntries={["/command?view=review"]}>
            <CommandCentre />
        </MemoryRouter>
    );
    await screen.findByText("Closed: escalation resolved");
    expect(screen.queryByRole("button", { name: /Open read only/ })).toBeNull();
});
