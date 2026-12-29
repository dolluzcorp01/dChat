// ============================================================================
//  INVITE PEOPLE IS SIR'S F1 PAGE 12.
//
//  WHAT THESE TESTS PIN, and each is a thing somebody would notice:
//    - the one line that says where they will land
//    - the field label naming the allowed domain
//    - an address at another domain refused in sir's own words, with the
//      chip marked and the button disabled with a reason on it
//    - the footnote: reply-to, the hours, and that Dolluz admins are told
//    - "Your invites" with Resend and Cancel on one that is still out, and
//      "Joined" on one that is in
//    - somebody without the right is told so and shown no Send button
// ============================================================================

import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import InvitePeople from "./InvitePeople";
import { api } from "../api";

jest.mock("../api", () => ({ api: { get: jest.fn(), post: jest.fn() } }));

const MAY = {
    may_invite: true,
    team_id: 11,
    label: "TEST Client - Team One",
    team_live: true,
    domains: ["test-client.invalid"],
    hours: 72,
    reply_to: "lead@test-client.invalid",
    invites: [
        {
            invite_id: 1, email: "waiting@test-client.invalid", status: "sent",
            created_time: "2026-12-27T09:00:00.000Z", joined_time: null, hours_left: 41,
        },
        {
            invite_id: 2, email: "inalready@test-client.invalid", status: "joined",
            created_time: "2026-12-14T09:00:00.000Z", joined_time: "2026-12-14T10:00:00.000Z",
            hours_left: 0,
        },
    ],
};

beforeEach(() => {
    jest.clearAllMocks();
    api.get.mockResolvedValue(MAY);
    api.post.mockResolvedValue({ sent: [], refused: [] });
});

const typeOne = (value) => {
    const box = screen.getByLabelText("Work email");
    fireEvent.change(box, { target: { value } });
    fireEvent.keyDown(box, { key: "Enter" });
};

test("it says where they will land and which domain is allowed", async () => {
    render(<InvitePeople teamId={11} onClose={() => {}} />);
    expect(await screen.findByText("They will join TEST Client - Team One only."))
        .toBeInTheDocument();
    expect(screen.getByText("Work emails (@test-client.invalid only)")).toBeInTheDocument();
});

test("an address at another domain is refused in sir's words", async () => {
    render(<InvitePeople teamId={11} onClose={() => {}} />);
    await screen.findByLabelText("Work email");
    typeOne("someone@gmail.com");

    expect(await screen.findByText(
        "someone@gmail.com can't be invited."
        + " Only @test-client.invalid addresses can join this workspace."
    )).toBeInTheDocument();

    // And nothing can be sent while it is there, with the reason on the button.
    const send = screen.getByRole("button", { name: /Fix the address above/ });
    expect(send).toBeDisabled();
});

test("a chip can be taken off again, and then it sends", async () => {
    render(<InvitePeople teamId={11} onClose={() => {}} />);
    await screen.findByLabelText("Work email");
    typeOne("someone@gmail.com");
    fireEvent.click(await screen.findByRole("button", { name: "Take someone@gmail.com out" }));

    typeOne("good@test-client.invalid");
    const send = await screen.findByRole("button", { name: "Send 1 invite" });
    expect(send).toBeEnabled();

    fireEvent.click(send);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
        "/api/v1/team-invites/11", { emails: ["good@test-client.invalid"] }
    ));
});

test("the footnote says who replies are sent to, and that Dolluz is told", async () => {
    render(<InvitePeople teamId={11} onClose={() => {}} />);
    const note = await screen.findByText(/Replies go to lead@test-client.invalid/);
    expect(note).toHaveTextContent("The link works for 72 hours");
    expect(note).toHaveTextContent("Dolluz admins are notified of every invite");
});

test("Your invites offers Resend and Cancel on one still out, and Joined on one in", async () => {
    render(<InvitePeople teamId={11} onClose={() => {}} />);
    const rows = await screen.findAllByRole("listitem");
    const out = within(rows.find((li) => li.textContent.includes("waiting@test-client.invalid")));
    expect(out.getByText(/expires in 41 h/)).toBeInTheDocument();
    expect(out.getByRole("button", { name: "Resend" })).toBeInTheDocument();
    expect(out.getByRole("button", { name: "Cancel" })).toBeInTheDocument();

    const inAlready = within(rows.find((li) => li.textContent.includes("inalready@")));
    expect(inAlready.getByText("Joined")).toBeInTheDocument();
    expect(inAlready.queryByRole("button")).not.toBeInTheDocument();
});

test("somebody without the right is told so and offered nothing", async () => {
    api.get.mockResolvedValue({ may_invite: false, domains: [], invites: [], hours: 72 });
    render(<InvitePeople teamId={11} onClose={() => {}} />);
    expect(await screen.findByText(/You cannot invite people into this workspace/))
        .toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send/ })).not.toBeInTheDocument();
});
