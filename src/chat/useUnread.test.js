// The badge on the Chats rail icon. The number is the server's; a socket
// event only means "ask again". These tests prove the asking, because the
// counting is the database's job and is tested on the server.

import React from "react";
import { render, screen, act, waitFor } from "@testing-library/react";
import useUnread, { unreadChanged } from "./useUnread";

jest.mock("../api", () => ({ api: { get: jest.fn() } }));

const handlers = {};
jest.mock("../realtime", () => ({
    getSocket: () => ({
        on: (name, fn) => { handlers[name] = fn; },
        off: (name) => { delete handlers[name]; },
    }),
}));

const { api } = require("../api");

function Probe({ enabled = true }) {
    const unread = useUnread({ enabled });
    return <span data-testid="n">{unread.chats}/{unread.messages}</span>;
}

beforeEach(() => {
    api.get.mockReset();
    for (const k of Object.keys(handlers)) delete handlers[k];
});

test("it asks the server once and shows what it is told", async () => {
    api.get.mockResolvedValue({ chats: 2, messages: 5 });
    render(<Probe />);

    await waitFor(() => expect(screen.getByTestId("n")).toHaveTextContent("2/5"));
    expect(api.get).toHaveBeenCalledWith("/api/v1/conversations/unread");
});

test("a new message makes it ask again rather than adding one itself", async () => {
    jest.useFakeTimers();
    try {
        api.get.mockResolvedValue({ chats: 1, messages: 1 });
        render(<Probe />);
        await act(async () => {});
        expect(api.get).toHaveBeenCalledTimes(1);

        api.get.mockResolvedValue({ chats: 2, messages: 4 });
        act(() => { handlers["message:new"]({ conversation_id: 9 }); });
        // Settled, so twenty messages in a busy room are one question.
        act(() => { handlers["message:new"]({ conversation_id: 9 }); });
        expect(api.get).toHaveBeenCalledTimes(1);

        await act(async () => { jest.advanceTimersByTime(400); });
        expect(api.get).toHaveBeenCalledTimes(2);
    } finally {
        jest.useRealTimers();
    }
});

test("the tab that did the reading tells the rail itself", async () => {
    jest.useFakeTimers();
    try {
        api.get.mockResolvedValue({ chats: 1, messages: 1 });
        render(<Probe />);
        await act(async () => {});

        api.get.mockResolvedValue({ chats: 0, messages: 0 });
        act(() => { unreadChanged(); });
        await act(async () => { jest.advanceTimersByTime(400); });

        expect(screen.getByTestId("n")).toHaveTextContent("0/0");
    } finally {
        jest.useRealTimers();
    }
});

test("nobody who cannot see Chats is counted at all", async () => {
    render(<Probe enabled={false} />);
    await act(async () => {});
    expect(api.get).not.toHaveBeenCalled();
    expect(screen.getByTestId("n")).toHaveTextContent("0/0");
});

test("a failed count leaves the rail bare and says nothing", async () => {
    api.get.mockRejectedValue(new Error("down"));
    render(<Probe />);
    await act(async () => {});
    expect(screen.getByTestId("n")).toHaveTextContent("0/0");
});
