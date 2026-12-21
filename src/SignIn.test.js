// The sign-in card must never greet somebody with a red box.
//
// THE REGRESSION THIS EXISTS FOR
// For one build the Sign in button was live over two empty fields and a red
// "Enter your work email." sat above it before anybody had typed. That is
// backwards twice over: the button promises something it cannot do, and the
// card opens by telling you off. The rule is the house rule for every
// disabled button in dChat - grey until it can work, with a small grey line
// saying what is missing, and red reserved for a real failed attempt.
//
// The autofill case is the one that cannot be found by clicking: a saved
// password is written into the DOM without an onChange, so React believes
// the fields are empty and the button would stay grey over a filled form.

import React from "react";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import SignIn from "./SignIn";

jest.mock("./api", () => ({
    api: { get: jest.fn(), post: jest.fn() },
    ApiError: class ApiError extends Error {},
}));
jest.mock("./session", () => ({
    useSession: () => ({ refresh: jest.fn(), notice: "" }),
}));

const { api } = require("./api");

const signInButton = () => screen.getByRole("button", { name: "Sign in" });

beforeEach(() => {
    api.post.mockReset();
    api.get.mockReset();
});

test("an untouched card has a grey button and no red box", () => {
    const { container } = render(<SignIn />);

    expect(signInButton()).toBeDisabled();
    expect(container.querySelector(".dz-signin-error")).toBeNull();
    expect(screen.getByText("Enter your work email")).toBeInTheDocument();
});

test("the grey line names the one thing still missing, in order", () => {
    render(<SignIn />);

    fireEvent.change(document.getElementById("dz-email"), { target: { value: "someone" } });
    expect(screen.getByText("That does not look like an email address")).toBeInTheDocument();
    expect(signInButton()).toBeDisabled();

    fireEvent.change(document.getElementById("dz-email"), {
        target: { value: "someone@example.com" },
    });
    expect(screen.getByText("Enter your password")).toBeInTheDocument();
    expect(signInButton()).toBeDisabled();

    fireEvent.change(document.getElementById("dz-password"), { target: { value: "a passphrase" } });
    expect(signInButton()).toBeEnabled();
});

test("a browser autofill enables the button with nothing clicked", async () => {
    jest.useFakeTimers();
    try {
        render(<SignIn />);
        expect(signInButton()).toBeDisabled();

        // What a password manager does: write the value, fire nothing.
        document.getElementById("dz-email").value = "saved@example.com";
        document.getElementById("dz-password").value = "a saved passphrase";

        // No click, no keystroke, no pointerdown. Only time passing.
        act(() => {
            jest.advanceTimersByTime(1200);
        });

        expect(signInButton()).toBeEnabled();
    } finally {
        jest.useRealTimers();
    }
});

test("red appears only after a real failed attempt", async () => {
    api.post.mockRejectedValue(new Error("We could not sign you in."));

    const { container } = render(<SignIn />);
    fireEvent.change(document.getElementById("dz-email"), {
        target: { value: "someone@example.com" },
    });
    fireEvent.change(document.getElementById("dz-password"), { target: { value: "wrong one" } });

    expect(container.querySelector(".dz-signin-error")).toBeNull();

    fireEvent.click(signInButton());

    await waitFor(() => {
        expect(container.querySelector(".dz-signin-error")).not.toBeNull();
    });
    expect(screen.getByText("We could not sign you in.")).toBeInTheDocument();
});

test("the code tab asks only for an email, and wants a real one", () => {
    render(<SignIn />);
    fireEvent.click(screen.getByRole("button", { name: "One-time code (OTP)" }));

    expect(screen.getByText("Enter your email")).toBeInTheDocument();

    fireEvent.change(document.getElementById("dz-email"), {
        target: { value: "someone@example.com" },
    });
    expect(screen.getByRole("button", { name: "Email me a code" })).toBeEnabled();
});
