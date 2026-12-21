// The same rule as the sign-in card, on the card that follows it: grey
// until it can work, a small grey line saying what is missing, red only
// after a real failed attempt. A password manager offering a new password
// fills both boxes without an onChange, so that case is tested too.

import React from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import SetPassword from "./SetPassword";

jest.mock("./api", () => ({
    api: { get: jest.fn(), post: jest.fn() },
    ApiError: class ApiError extends Error {},
}));

const { api } = require("./api");

const saveButton = () => screen.getByRole("button", { name: "Save and open dChat" });

beforeEach(() => api.post.mockReset());

test("the card opens grey, asking for a password, with no red box", () => {
    const { container } = render(<SetPassword setupToken="t" onDone={() => {}} />);

    expect(saveButton()).toBeDisabled();
    expect(container.querySelector(".dz-signin-error")).toBeNull();
    expect(screen.getByText("Enter a password of at least 10 characters")).toBeInTheDocument();
});

test("it counts down the characters, then asks for the second copy", () => {
    render(<SetPassword setupToken="t" onDone={() => {}} />);

    fireEvent.change(document.getElementById("dz-newpass"), { target: { value: "short" } });
    expect(screen.getByText("5 more characters needed")).toBeInTheDocument();

    fireEvent.change(document.getElementById("dz-newpass"), { target: { value: "a long enough one" } });
    expect(screen.getByText("Type it a second time to confirm")).toBeInTheDocument();

    fireEvent.change(document.getElementById("dz-newpass2"), { target: { value: "a long" } });
    expect(screen.getByText("The two do not match yet")).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    fireEvent.change(document.getElementById("dz-newpass2"), { target: { value: "a long enough one" } });
    expect(saveButton()).toBeEnabled();
});

test("a generated password filled into both boxes enables the button", () => {
    jest.useFakeTimers();
    try {
        render(<SetPassword setupToken="t" onDone={() => {}} />);
        document.getElementById("dz-newpass").value = "a generated passphrase";
        document.getElementById("dz-newpass2").value = "a generated passphrase";

        act(() => {
            jest.advanceTimersByTime(1200);
        });

        expect(saveButton()).toBeEnabled();
    } finally {
        jest.useRealTimers();
    }
});
