// AWAY MEANS UNREADABLE, and "away" has to mean two different things.
//
// A tab can be VISIBLE and UNFOCUSED at the same time, which is exactly
// what a screen share looks like: the conversation is on the screen being
// shared while somebody works in another window. Watching visibilitychange
// alone would miss the only case that matters most.

import React from "react";
import { render, act } from "@testing-library/react";
import useAwayBlur, { AWAY_CLASS, isAway } from "./useAwayBlur";

function Screen() {
    useAwayBlur();
    return <div>a screen</div>;
}

// jsdom's hasFocus and visibilityState are both read only, so they are
// stood in for here rather than asked to behave like a real window.
function pretend({ focused = true, visible = true }) {
    jest.spyOn(document, "hasFocus").mockReturnValue(focused);
    Object.defineProperty(document, "visibilityState", {
        value: visible ? "visible" : "hidden",
        configurable: true,
    });
}

describe("away blur", () => {
    afterEach(() => {
        jest.restoreAllMocks();
        document.body.classList.remove(AWAY_CLASS);
    });

    test("a visible window that is not focused counts as away", () => {
        pretend({ focused: false, visible: true });
        expect(isAway()).toBe(true);
    });

    test("a hidden tab counts as away even if it thinks it has focus", () => {
        pretend({ focused: true, visible: false });
        expect(isAway()).toBe(true);
    });

    test("the window in front, in use, is not away", () => {
        pretend({ focused: true, visible: true });
        expect(isAway()).toBe(false);
    });

    test("losing focus marks the page, and getting it back clears it", () => {
        pretend({ focused: true, visible: true });
        render(<Screen />);
        expect(document.body.classList.contains(AWAY_CLASS)).toBe(false);

        pretend({ focused: false, visible: true });
        act(() => { window.dispatchEvent(new Event("blur")); });
        expect(document.body.classList.contains(AWAY_CLASS)).toBe(true);

        pretend({ focused: true, visible: true });
        act(() => { window.dispatchEvent(new Event("focus")); });
        expect(document.body.classList.contains(AWAY_CLASS)).toBe(false);
    });

    test("leaving the screen never leaves the app blurred", () => {
        pretend({ focused: false, visible: true });
        const view = render(<Screen />);
        expect(document.body.classList.contains(AWAY_CLASS)).toBe(true);

        view.unmount();
        expect(document.body.classList.contains(AWAY_CLASS)).toBe(false);
    });
});
