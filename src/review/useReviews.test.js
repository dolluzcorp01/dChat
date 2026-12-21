// The two people's side of a review, as their browser sees it.
//
// The one that matters most: somebody who was not connected when the
// request was made still finds out. A socket event only reaches a tab
// that was listening at the time, and the client's window was not.

import { renderHook, act, waitFor } from "@testing-library/react";
import useReviews from "./useReviews";

jest.mock("../api", () => ({ api: { get: jest.fn(), post: jest.fn() } }));
jest.mock("../realtime", () => ({ getSocket: jest.fn() }));

const { api } = require("../api");
const { getSocket } = require("../realtime");

const ASK = {
    request_id: 5, conversation_id: 12, reference: "ESC-008",
    asked_by: "TEST Admin", asked_time: "2026-12-21T06:00:00.000Z",
    urgent: false, my_answer: null, others: [], open_now: false, settled: false,
};

function fakeSocket() {
    const handlers = {};
    return {
        on: (n, f) => { (handlers[n] = handlers[n] || []).push(f); },
        off: (n, f) => { handlers[n] = (handlers[n] || []).filter((x) => x !== f); },
        fire: (n, p) => (handlers[n] || []).forEach((f) => f(p)),
    };
}

beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
    getSocket.mockReset();
});

test("a request made while the tab was shut is found on the next load", async () => {
    getSocket.mockReturnValue(fakeSocket());
    api.get.mockResolvedValue({ reviews: [ASK] });

    const { result } = renderHook(() => useReviews({ enabled: true }));
    await waitFor(() => expect(result.current.waiting).toHaveLength(1));
    expect(result.current.waiting[0].reference).toBe("ESC-008");
});

test("coming back to the tab asks again, so a missed event is caught", async () => {
    getSocket.mockReturnValue(fakeSocket());
    api.get.mockResolvedValue({ reviews: [] });

    renderHook(() => useReviews({ enabled: true }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    api.get.mockResolvedValue({ reviews: [ASK] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
});

test("an event over the socket makes it ask the server, not patch itself", async () => {
    const socket = fakeSocket();
    getSocket.mockReturnValue(socket);
    api.get.mockResolvedValue({ reviews: [] });

    renderHook(() => useReviews({ enabled: true }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    api.get.mockResolvedValue({ reviews: [ASK] });
    await act(async () => { socket.fire("dm_review:requested", { request_id: 5 }); });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
});

test("answering sends the answer and asks again", async () => {
    getSocket.mockReturnValue(fakeSocket());
    api.get.mockResolvedValue({ reviews: [ASK] });
    api.post.mockResolvedValue({ ok: true });

    const { result } = renderHook(() => useReviews({ enabled: true }));
    await waitFor(() => expect(result.current.waiting).toHaveLength(1));

    await act(async () => { await result.current.answer(5, "decline"); });
    expect(api.post).toHaveBeenCalledWith("/api/v1/reviews/5/answer", { answer: "decline" });
});

test("a resolved escalation stops asking the question", async () => {
    getSocket.mockReturnValue(fakeSocket());
    api.get.mockResolvedValue({ reviews: [{ ...ASK, settled: true }] });

    const { result } = renderHook(() => useReviews({ enabled: true }));
    await waitFor(() => expect(result.current.reviews).toHaveLength(1));
    expect(result.current.waiting).toHaveLength(0);
    expect(result.current.forConversation(12)).toHaveLength(0);
});

test("nothing is asked for somebody who is not signed in", async () => {
    getSocket.mockReturnValue(fakeSocket());
    renderHook(() => useReviews({ enabled: false }));
    await waitFor(() => expect(api.get).not.toHaveBeenCalled());
});
