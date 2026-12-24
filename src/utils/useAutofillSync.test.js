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

    const autofill = useAutofillSync([
        { name: "email", ref: emailRef, value: email, set: setEmail },
        { name: "password", ref: passRef, value: password, set: setPassword },
    ]);

    // The real cards gate the button this way: a value we can see, OR the
    // browser's word that it filled the box.
    const emailFilled = Boolean(email) || Boolean(autofill.filled.email);
    const passFilled = Boolean(password) || Boolean(autofill.filled.password);

    return (
        <form>
            <input aria-label="email" ref={emailRef} value={email} onChange={(e) => setEmail(e.target.value)} />
            <input aria-label="password" type="password" ref={passRef} value={password} onChange={(e) => setPassword(e.target.value)} />
            {/* Stands in for the real submit button, which is gated on state. */}
            <button type="submit" disabled={!emailFilled || !passFilled}>Sign in</button>
            <button type="button" onClick={autofill.clear}>Forget the fill</button>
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

// ─────────────────────────────────────────────────────────────────────────
//  CHROME'S SEALED AUTOFILL, which is the half this hook got wrong until
//  24 December 2026 and which the tests above cannot catch.
//
//  Chrome fills the boxes and then REFUSES TO SAY WHAT IT PUT IN THEM until
//  the person has interacted with the page: el.value reads back as the empty
//  string while the email is plainly visible on screen and the password dots
//  are drawn. Every test above hands the hook a readable value, so every one
//  of them passed while the real Chrome sign-in sat there with a grey button.
//
//  This is what that actually looks like: a filled field that reads empty
//  and answers to :-webkit-autofill. jsdom has never heard of that
//  pseudo-class and throws on it, so matches is stubbed per element.
// ─────────────────────────────────────────────────────────────────────────

function chromeSealedFill(el) {
    // Value stays "" to JavaScript, exactly as Chrome leaves it.
    const realMatches = el.matches.bind(el);
    el.matches = (sel) => (sel === ":-webkit-autofill" ? true : realMatches(sel));
    return () => { el.matches = realMatches; };
}

function chromeUnseals(el, value) {
    el.value = value;
}

describe("useAutofillSync and Chrome's sealed autofill", () => {
    test("THE REPORTED BUG: a sealed fill leaves the button grey without this", () => {
        render(<Harness />);
        const email = screen.getByLabelText("email");
        const pass = screen.getByLabelText("password");
        chromeSealedFill(email);
        chromeSealedFill(pass);

        // Nothing readable anywhere. Reading values, which is all the old
        // hook did, learns precisely nothing here.
        expect(email.value).toBe("");
        expect(pass.value).toBe("");
        expect(screen.getByTestId("state")).toHaveTextContent("|");
    });

    test("the settle window enables the button on a sealed fill, with nothing clicked", () => {
        render(<Harness />);
        chromeSealedFill(screen.getByLabelText("email"));
        chromeSealedFill(screen.getByLabelText("password"));

        act(() => { jest.advanceTimersByTime(1300); });

        // Still unreadable, and that is fine: the button is live anyway.
        expect(screen.getByTestId("state")).toHaveTextContent("|");
        expect(screen.getByRole("button", { name: /sign in/i })).toBeEnabled();
    });

    test("animationstart alone is enough, with no readable value", () => {
        render(<Harness />);
        const email = screen.getByLabelText("email");
        const pass = screen.getByLabelText("password");
        act(() => { jest.advanceTimersByTime(1300); });
        expect(screen.getByRole("button", { name: /sign in/i })).toBeDisabled();

        chromeSealedFill(email);
        chromeSealedFill(pass);
        act(() => { fireEvent.animationStart(email); });

        expect(screen.getByRole("button", { name: /sign in/i })).toBeEnabled();
    });

    test("the value wins the moment it can be read", () => {
        render(<Harness />);
        const email = screen.getByLabelText("email");
        chromeSealedFill(email);
        act(() => { jest.advanceTimersByTime(1300); });

        // The gesture happens and Chrome starts telling the truth.
        chromeUnseals(email, "saved@dolluzcorp.com");
        act(() => { fireEvent.pointerDown(document.body); });

        expect(screen.getByTestId("state")).toHaveTextContent("saved@dolluzcorp.com|");
    });

    test("emptying a sealed field turns the button grey again", () => {
        render(<Harness />);
        const email = screen.getByLabelText("email");
        const pass = screen.getByLabelText("password");
        const unsealEmail = chromeSealedFill(email);
        chromeSealedFill(pass);
        act(() => { jest.advanceTimersByTime(1300); });
        expect(screen.getByRole("button", { name: /sign in/i })).toBeEnabled();

        // The person clears the email. Chrome drops the pseudo-class.
        unsealEmail();
        act(() => { fireEvent.input(email, { target: { value: "" } }); });

        // A flag that could not be let go of would leave the button orange
        // over an empty box, which is a worse bug than the one being fixed.
        expect(screen.getByRole("button", { name: /sign in/i })).toBeDisabled();
    });

    test("clear() drops the browser's word, for use once submit has read the real values", () => {
        render(<Harness />);
        chromeSealedFill(screen.getByLabelText("email"));
        chromeSealedFill(screen.getByLabelText("password"));
        act(() => { jest.advanceTimersByTime(1300); });
        expect(screen.getByRole("button", { name: /sign in/i })).toBeEnabled();

        act(() => { fireEvent.click(screen.getByRole("button", { name: /forget the fill/i })); });

        expect(screen.getByRole("button", { name: /sign in/i })).toBeDisabled();
    });

    test("an unknown pseudo-class never throws, for jsdom and old browsers", () => {
        render(<Harness />);
        const email = screen.getByLabelText("email");
        email.matches = () => { throw new SyntaxError("unknown pseudo-class"); };
        expect(() => act(() => { jest.advanceTimersByTime(1300); })).not.toThrow();
    });
});
