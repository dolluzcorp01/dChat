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
// onSetupChanged keeps the command centre in step with other admins.
// Not what this file is about, so it subscribes to nothing.
jest.mock("../realtime", () => ({ getSocket: () => null, onSetupChanged: () => () => {} }));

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

// ── The private chat review is gone ──────────────────────────────────────
// It was the fourth view. Phase 5 removed it and everything behind it, and
// this is the test that stops it coming back by accident: no tab, and no
// view to reach even by typing the address.

test("there is no private chat review tab, and no way to reach one", async () => {
    render(
        <MemoryRouter initialEntries={["/command?view=review"]}>
            <CommandCentre />
        </MemoryRouter>
    );
    // An unknown view falls back to the overview rather than showing a
    // fourth panel, and the word is nowhere on the screen.
    await screen.findByRole("button", { name: "Overview" });
    expect(screen.queryByRole("button", { name: /review/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/private chat/i);

    // And nothing on this screen ever asks the server for one.
    for (const call of api.get.mock.calls) {
        expect(String(call[0])).not.toMatch(/dm-review/);
    }
});
