// Regression test for the autofill bug described in useAutofillSync.js.
//
// Copied from dSlip along with the hook, deliberately unchanged apart from
// this note. The bug is identical in every Dolluz sign-in screen and the
// fix should not drift between them.
//
// Why this test exists rather than "just click it":
// The bug only appears for users who have a SAVED password. A browser filling
// saved credentials writes straight to the DOM without firing onChange, so a
// controlled input visibly holds a value while React still thinks it is empty
// - and a submit button gated on that state stays disabled forever.
//
// Nobody reproduces that by hand, so the hook looks like dead code and gets
// "tidied away". These tests simulate exactly what the browser does - set
// el.value directly, fire no change event - and assert the state catches up.

import React, { useRef, useState } from "react";
import { render, screen, act, fireEvent } from "@testing-library/react";
import useAutofillSync from "./useAutofillSync";

function Harness() {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const emailRef = useRef(null);
    const passRef = useRef(null);

    useAutofillSync([
        { ref: emailRef, value: email, set: setEmail },
        { ref: passRef, value: password, set: setPassword },
    ]);

    return (
        <form>
            <input aria-label="email" ref={emailRef} value={email} onChange={(e) => setEmail(e.target.value)} />
            <input aria-label="password" type="password" ref={passRef} value={password} onChange={(e) => setPassword(e.target.value)} />
            {/* Stands in for the real submit button, which is gated on state. */}
            <button type="submit" disabled={!email || !password}>Sign in</button>
            <output data-testid="state">{`${email}|${password}`}</output>
        </form>
    );
}

// What a browser autofill actually does: writes the DOM value, fires no
// React onChange.
function browserAutofill(el, value) {
    el.value = value;
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe("useAutofillSync", () => {
    test("submit is disabled while state has not caught up (the bug it fixes)", () => {
        render(<Harness />);
        browserAutofill(screen.getByLabelText("email"), "admin@dolluzcorp.com");
        browserAutofill(screen.getByLabelText("password"), "s3cret");

        // Before any sync runs, React still believes both fields are empty.
        expect(screen.getByTestId("state")).toHaveTextContent("|");
        expect(screen.getByRole("button", { name: /sign in/i })).toBeDisabled();
    });

    test("the settle window reconciles state without an onChange", () => {
        render(<Harness />);
        browserAutofill(screen.getByLabelText("email"), "admin@dolluzcorp.com");
        browserAutofill(screen.getByLabelText("password"), "s3cret");

        // Chrome fills shortly AFTER first paint, which is why one frame is not
        // enough. Advance past the last timer in the settle window.
        act(() => { jest.advanceTimersByTime(700); });

        expect(screen.getByTestId("state")).toHaveTextContent("admin@dolluzcorp.com|s3cret");
        expect(screen.getByRole("button", { name: /sign in/i })).toBeEnabled();
    });

    test("animationstart from the :-webkit-autofill keyframe reconciles immediately", () => {
        render(<Harness />);
        const email = screen.getByLabelText("email");

        // Let the settle timers pass with the fields still empty, so this test
        // can only pass via the animation listener.
        act(() => { jest.advanceTimersByTime(700); });

        browserAutofill(email, "late@dolluzcorp.com");
        act(() => { fireEvent.animationStart(email); });

        expect(screen.getByTestId("state")).toHaveTextContent("late@dolluzcorp.com|");
    });

    test("a pointerdown anywhere reconciles, for browsers that fire no animation", () => {
        render(<Harness />);
        act(() => { jest.advanceTimersByTime(700); });

        browserAutofill(screen.getByLabelText("password"), "filled-silently");
        // Capture-phase listener on document, so any click on the page counts.
        act(() => { fireEvent.pointerDown(document.body); });

        expect(screen.getByTestId("state")).toHaveTextContent("|filled-silently");
    });

    test("does not clobber what the user typed", () => {
        render(<Harness />);
        const email = screen.getByLabelText("email");

        fireEvent.change(email, { target: { value: "typed@dolluzcorp.com" } });
        act(() => { jest.advanceTimersByTime(700); });

        // DOM and state already agree, so sync must be a no-op.
        expect(screen.getByTestId("state")).toHaveTextContent("typed@dolluzcorp.com|");
    });

    test("listeners are torn down on unmount", () => {
        const removeSpy = jest.spyOn(document, "removeEventListener");
        const { unmount } = render(<Harness />);
        unmount();
        expect(removeSpy).toHaveBeenCalledWith("pointerdown", expect.any(Function), { capture: true });
        removeSpy.mockRestore();
    });
});
