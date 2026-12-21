// The badge, the toast and the tab title.
//
// What is worth pinning here is not that a number appears. It is the three
// rules that make the alert trustworthy: the count comes from the server
// and is never added up locally, the toast carries no title, and the person
// who raised it is not told about their own escalation.

import { renderHook, act, waitFor } from "@testing-library/react";
import useEscalationAlerts from "./useEscalationAlerts";

jest.mock("../api", () => ({ api: { get: jest.fn() } }));
jest.mock("../realtime", () => ({ getSocket: jest.fn() }));

const { api } = require("../api");
const { getSocket } = require("../realtime");

function fakeSocket() {
    const handlers = {};
    return {
        on: (name, fn) => { (handlers[name] = handlers[name] || []).push(fn); },
        off: (name, fn) => {
            handlers[name] = (handlers[name] || []).filter((f) => f !== fn);
        },
        fire: (name, payload) => (handlers[name] || []).forEach((f) => f(payload)),
    };
}

beforeEach(() => {
    api.get.mockReset();
    getSocket.mockReset();
    document.title = "dChat";
});

test("the open count comes from the server, not from counting events", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    api.get.mockResolvedValue({ counts: { open: 3 } });

    const { result } = renderHook(() =>
        useEscalationAlerts({ enabled: true, viewerKey: "e:ME" }));

    await waitFor(() => expect(result.current.open).toBe(3));

    // Four events arrive. The count is still whatever the server last said,
    // because a tab that added one per event drifts the first time it
    // misses one during a reconnect.
    api.get.mockResolvedValue({ counts: { open: 5 } });
    await act(async () => {
        socket.fire("escalation:new", { escalation_id: 1, reference: "ESC-001" });
        socket.fire("escalation:new", { escalation_id: 2, reference: "ESC-002" });
    });
    await waitFor(() => expect(result.current.open).toBe(5));
});

test("a toast carries the reference and nothing anybody typed", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    api.get.mockResolvedValue({ counts: { open: 1 } });

    const { result } = renderHook(() =>
        useEscalationAlerts({ enabled: true, viewerKey: "e:ME" }));
    await waitFor(() => expect(result.current.open).toBe(1));

    await act(async () => {
        socket.fire("escalation:new", {
            escalation_id: 7, reference: "ESC-007", urgency: "urgent",
            raised_by_key: "c:9",
        });
    });

    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0]).toEqual({
        id: 7, reference: "ESC-007", urgent: true,
    });
    expect(JSON.stringify(result.current.toasts)).not.toMatch(/title/i);
});

test("the person who raised it is not told about their own escalation", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    api.get.mockResolvedValue({ counts: { open: 1 } });

    const { result } = renderHook(() =>
        useEscalationAlerts({ enabled: true, viewerKey: "c:9" }));
    await waitFor(() => expect(result.current.open).toBe(1));

    await act(async () => {
        socket.fire("escalation:new", {
            escalation_id: 7, reference: "ESC-007", raised_by_key: "c:9",
        });
    });
    expect(result.current.toasts).toHaveLength(0);
});

test("the same escalation does not toast twice, however many times it arrives", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    api.get.mockResolvedValue({ counts: { open: 1 } });

    const { result } = renderHook(() =>
        useEscalationAlerts({ enabled: true, viewerKey: "e:ME" }));
    await waitFor(() => expect(result.current.open).toBe(1));

    await act(async () => {
        socket.fire("escalation:new", { escalation_id: 7, reference: "ESC-007" });
        socket.fire("escalation:new", { escalation_id: 7, reference: "ESC-007" });
        socket.fire("escalation:new", { escalation_id: 7, reference: "ESC-007" });
    });
    expect(result.current.toasts).toHaveLength(1);
});

test("the tab title carries the count, and gives it back when there are none", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    api.get.mockResolvedValue({ counts: { open: 2 } });

    const { result, unmount } = renderHook(() =>
        useEscalationAlerts({ enabled: true, viewerKey: "e:ME" }));

    await waitFor(() => expect(document.title).toBe("(2) dChat"));

    api.get.mockResolvedValue({ counts: { open: 0 } });
    await act(async () => { socket.fire("escalation:updated", {}); });
    await waitFor(() => expect(result.current.open).toBe(0));
    expect(document.title).toBe("dChat");

    unmount();
    expect(document.title).toBe("dChat");
});

test("somebody who cannot see escalations is not counted at or toasted", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    api.get.mockResolvedValue({ counts: { open: 4 } });

    const { result } = renderHook(() =>
        useEscalationAlerts({ enabled: false, viewerKey: "e:ME" }));

    await act(async () => { socket.fire("escalation:new", { escalation_id: 1, reference: "ESC-001" }); });
    expect(api.get).not.toHaveBeenCalled();
    expect(result.current.open).toBe(0);
    expect(result.current.toasts).toHaveLength(0);
    expect(document.title).toBe("dChat");
});

test("a count that cannot be read leaves the rail alone rather than shouting", async () => {
    getSocket.mockReturnValue(fakeSocket());
    api.get.mockRejectedValue(new Error("TEST the server said no"));

    const { result } = renderHook(() =>
        useEscalationAlerts({ enabled: true, viewerKey: "e:ME" }));

    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(result.current.open).toBe(0);
    expect(document.title).toBe("dChat");
});
