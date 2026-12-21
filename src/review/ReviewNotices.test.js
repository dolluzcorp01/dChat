// What the two people are shown when somebody asks to read their chat.
//
// The sentence, the two buttons, and the one thing that must never be on
// the screen: the admin's reason.

import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { ReviewBanner, ReviewToasts, askSentence } from "./ReviewNotices";

const ASK = {
    request_id: 5,
    conversation_id: 12,
    reference: "ESC-008",
    asked_by: "TEST Admin",
    asked_time: "2026-12-21T06:00:00.000Z",
    urgent: false,
    my_answer: null,
    others: [],
    open_now: false,
};

test("the sentence names who asked and which escalation, and nothing else", () => {
    expect(askSentence(ASK)).toBe("TEST Admin asked to review this chat for ESC-008");
});

test("the banner asks, with Allow and Decline", () => {
    const onAnswer = jest.fn();
    render(<ReviewBanner reviews={[ASK]} onAnswer={onAnswer} busy={0} trouble="" />);

    expect(screen.getByText(/TEST Admin asked to review this chat for ESC-008/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onAnswer).toHaveBeenCalledWith(5, "allow");
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onAnswer).toHaveBeenCalledWith(5, "decline");
});

test("it says both of them have to allow it, and that it is read only", () => {
    render(<ReviewBanner reviews={[ASK]} onAnswer={() => {}} busy={0} trouble="" />);
    expect(screen.getByText(/Both of you have to allow it/)).toBeInTheDocument();
    expect(screen.getByText(/read only/)).toBeInTheDocument();
});

test("the reason is never on the screen, because it is never in the data", () => {
    const { container } = render(
        <ReviewBanner reviews={[{ ...ASK, reason: "the invoice was wrong" }]}
            onAnswer={() => {}} busy={0} trouble="" />
    );
    expect(container.textContent).not.toMatch(/invoice/);
    expect(container.textContent).toMatch(/not shown their reason/);
});

test("the other person's answer is shown, by name", () => {
    render(<ReviewBanner
        reviews={[{ ...ASK, others: [{ name: "TEST Client", answer: "decline" }] }]}
        onAnswer={() => {}} busy={0} trouble="" />);
    expect(screen.getByText(/TEST Client has declined/)).toBeInTheDocument();
});

test("an urgent escalation says plainly that it can be opened without them", () => {
    render(<ReviewBanner reviews={[{ ...ASK, urgent: true }]} onAnswer={() => {}} busy={0} trouble="" />);
    expect(screen.getByText(/opened anyway after the waiting time/)).toBeInTheDocument();
});

test("while it is open the chat says so, and stops asking", () => {
    render(<ReviewBanner
        reviews={[{ ...ASK, open_now: true, my_answer: "allow" }]}
        onAnswer={() => {}} busy={0} trouble="" />);
    expect(screen.getByText(/being read right now/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
});

test("after answering it says what you chose, and offers one way back", () => {
    const onAnswer = jest.fn();
    render(<ReviewBanner reviews={[{ ...ASK, my_answer: "allow" }]}
        onAnswer={onAnswer} busy={0} trouble="" />);

    // The thing that was wrong: Allow and Decline were still sitting
    // there, so a band somebody had answered looked like one they had not.
    expect(screen.getByText(/You allowed it/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Change my mind" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onAnswer).toHaveBeenCalledWith(5, "decline");
});

test("once the chat has been read, there is nothing left to change", () => {
    render(<ReviewBanner
        reviews={[{ ...ASK, my_answer: "allow", can_change: false }]}
        onAnswer={() => {}} busy={0} trouble="" />);
    expect(screen.getByText(/It has been opened, so your answer cannot change now/))
        .toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change my mind" })).toBeNull();
});

test("declining reads back as declined, in your own words", () => {
    render(<ReviewBanner reviews={[{ ...ASK, my_answer: "decline" }]}
        onAnswer={() => {}} busy={0} trouble="" />);
    expect(screen.getByText(/You declined it/)).toBeInTheDocument();
    expect(screen.getByText(/It will not be opened/)).toBeInTheDocument();
});

test("once it is open there is nothing to change, so nothing is offered", () => {
    render(<ReviewBanner
        reviews={[{ ...ASK, my_answer: "allow", open_now: true }]}
        onAnswer={() => {}} busy={0} trouble="" />);
    expect(screen.getByText(/being read right now/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change my mind" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
});

test("the toast goes once that person has answered", () => {
    const answered = { ...ASK, my_answer: "allow" };
    // useReviews only puts unanswered ones in `waiting`; this is the
    // other half of the same promise, drawn from the same field.
    const { container } = render(
        <ReviewToasts waiting={[answered].filter((r) => !r.my_answer)}
            onAnswer={() => {}} busy={0} dismissed={[]} onDismiss={() => {}} />
    );
    expect(container.textContent).toBe("");
});

test("the buttons go dead while the answer is being sent", () => {
    render(<ReviewBanner reviews={[ASK]} onAnswer={() => {}} busy={5} trouble="" />);
    expect(screen.getByRole("button", { name: "Sending..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
});

test("nothing is drawn when nobody has asked anything", () => {
    const { container } = render(
        <ReviewBanner reviews={[]} onAnswer={() => {}} busy={0} trouble="" />);
    expect(container.textContent).toBe("");
});

test("the toast carries the same sentence and can be put off", () => {
    const onDismiss = jest.fn();
    render(<ReviewToasts waiting={[ASK]} onAnswer={() => {}} busy={0}
        dismissed={[]} onDismiss={onDismiss} />);
    expect(screen.getByText(askSentence(ASK))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Hide this for now/ }));
    expect(onDismiss).toHaveBeenCalledWith(5);
});

test("a toast that was put off stays gone, but the chat still asks", () => {
    const { container } = render(
        <ReviewToasts waiting={[ASK]} onAnswer={() => {}} busy={0}
            dismissed={[5]} onDismiss={() => {}} />);
    expect(container.textContent).toBe("");
});
