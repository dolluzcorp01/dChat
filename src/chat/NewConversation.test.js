// ============================================================================
//  NEW CHAT IS SIR'S F1 PAGE 3.
//
//  The dialog had three kinds in it - Channel, Group chat, Direct message -
//  drawn as three cards. Sir's screen has two tabs and a different shape
//  underneath them, and the Channel tab should never have been there: no
//  screen in F1 or F2 lets a person make a channel.
//
//  WHAT THESE TESTS PIN, and each is a thing somebody would notice:
//    - two tabs and no third
//    - Group name required, and the button says so while it is empty
//    - the search box reads "Search people working with <workspace>"
//    - picked people become chips with an x that takes them off
//    - each row is a face, a name and "Dolluz - online" under it
//    - the note line, WITHOUT the two sentences sir overruled
//    - the workspace dropdown only for somebody in more than one
// ============================================================================

import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import NewConversation from "./NewConversation";
import { api } from "../api";

jest.mock("../api", () => ({ api: { get: jest.fn(), post: jest.fn() } }));

const ONE_WORKSPACE = [{ team_id: 11, label: "HCL Tech" }];
const TWO_WORKSPACES = [
    { team_id: 11, label: "HCL Tech" },
    { team_id: 12, label: "Verizon" },
];

const PEOPLE = [
    { member_key: "e:EMP1", name: "Neeha", side: "Dolluz", is_me: false },
    { member_key: "e:EMP2", name: "Rajinesh", side: "Dolluz", is_me: false },
    { member_key: "c:101", name: "George", side: "Client", is_me: false },
];

const PRESENCE = { "e:EMP1": "online", "e:EMP2": "away" };

function show(extra = {}) {
    return render(
        <NewConversation
            workspaces={ONE_WORKSPACE}
            viewer={{ kind: "employee" }}
            presence={PRESENCE}
            onClose={() => {}}
            onCreated={() => {}}
            {...extra}
        />
    );
}

beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
    api.get.mockResolvedValue({ members: PEOPLE });
});

test("the dialog is called New chat and has two tabs, with no Channel", async () => {
    show();
    expect(screen.getByRole("dialog", { name: "New chat" })).toBeInTheDocument();
    expect(await screen.findByText("Neeha")).toBeInTheDocument();

    expect(screen.getByRole("tab", { name: "Direct message" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Group" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.queryByText("Channel")).not.toBeInTheDocument();
});

test("the search box names the workspace, as the screen does", async () => {
    show();
    await screen.findByText("Neeha");
    expect(screen.getByPlaceholderText("Search people working with HCL Tech")).toBeInTheDocument();
});

test("each person reads as a name over Dolluz and their dot, or just Client", async () => {
    show();
    await screen.findByText("Neeha");
    expect(screen.getByText("Dolluz - online")).toBeInTheDocument();
    expect(screen.getByText("Dolluz - away")).toBeInTheDocument();
    // A client is written as just "Client". Their hours are nobody's
    // business: a line reading "Client - away" leaks an hour of somebody's
    // day one word at a time.
    expect(screen.getByText("Client")).toBeInTheDocument();
    expect(screen.queryByText(/Client - /)).not.toBeInTheDocument();
});

test("a group needs a name, and the button says which thing is missing", async () => {
    show();
    await screen.findByText("Neeha");
    fireEvent.click(screen.getByRole("tab", { name: "Group" }));

    // Nothing picked and no name: the name is named first, as the screen
    // puts it first.
    expect(screen.getByRole("button", { name: "Give the group a name" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Overpayment rework" } });
    expect(screen.getByRole("button", { name: "Pick at least one person" })).toBeDisabled();

    fireEvent.click(screen.getByText("Neeha"));
    expect(screen.getByRole("button", { name: "Create group" })).toBeEnabled();
});

test("picking somebody makes a chip, and the chip takes them off again", async () => {
    show();
    await screen.findByText("Neeha");
    fireEvent.click(screen.getByRole("tab", { name: "Group" }));
    fireEvent.click(screen.getByText("Neeha"));

    const chip = screen.getByTitle("Take Neeha off");
    expect(chip).toBeInTheDocument();

    fireEvent.click(chip);
    expect(screen.queryByTitle("Take Neeha off")).not.toBeInTheDocument();
});

test("the note line drops the two sentences sir overruled", async () => {
    show();
    await screen.findByText("Neeha");

    expect(screen.getByText(/You can only add people working with HCL Tech/)).toBeInTheDocument();
    // No member limit. Sir overruled "Up to 12 people per group" in writing.
    expect(screen.queryByText(/12 people/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Up to/)).not.toBeInTheDocument();
    // And he is not added to anything made in dChat.
    expect(screen.queryByText(/added to every group automatically/)).not.toBeInTheDocument();
    expect(screen.getByText(/Nobody is added for you/)).toBeInTheDocument();
});

test("the workspace dropdown is hidden for somebody in one workspace", async () => {
    show();
    await screen.findByText("Neeha");
    // Not on sir's screen, so it is not drawn for the person it was drawn
    // for: they are in one workspace.
    expect(screen.queryByLabelText("Workspace")).not.toBeInTheDocument();
});

test("the workspace dropdown appears for somebody in more than one", async () => {
    show({ workspaces: TWO_WORKSPACES });
    await screen.findByText("Neeha");
    expect(screen.getByText("Workspace")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Verizon" })).toBeInTheDocument();
});

// Each row is a label wrapping its own radio, so the person's name IS the
// radio's accessible name. Asking for it by role keeps the test reading the
// page the way somebody using it would.
const radioFor = (name) => screen.getByRole("radio", { name: new RegExp(name) });

test("a direct message takes one person, and picking a second swaps the first", async () => {
    show();
    await screen.findByText("Neeha");

    expect(screen.getByRole("button", { name: "Pick one person" })).toBeDisabled();
    fireEvent.click(screen.getByText("Neeha"));
    expect(screen.getByRole("button", { name: "Start chat" })).toBeEnabled();

    fireEvent.click(screen.getByText("Rajinesh"));
    // No chips on this tab: with one person there is a highlighted row
    // saying their name, and a chip above it would be the same fact twice.
    expect(screen.queryByTitle("Take Rajinesh off")).not.toBeInTheDocument();
    expect(radioFor("Rajinesh").checked).toBe(true);
    expect(radioFor("Neeha").checked).toBe(false);
});

// Pavithran, 28 December: clicking the chosen person again is the obvious
// way to change your mind, and before this the only way back was the x on
// a chip above the list. A radio sends no change event when it is already
// on, so this needs its own click handler and its own test.
test("clicking the chosen person again unchooses them", async () => {
    show();
    await screen.findByText("Neeha");

    fireEvent.click(screen.getByText("Neeha"));
    expect(radioFor("Neeha").checked).toBe(true);
    expect(screen.getByRole("button", { name: "Start chat" })).toBeEnabled();

    fireEvent.click(screen.getByText("Neeha"));
    expect(radioFor("Neeha").checked).toBe(false);
    expect(screen.getByRole("button", { name: "Pick one person" })).toBeDisabled();
});

test("the search narrows the list but never hides somebody already picked", async () => {
    show();
    await screen.findByText("Neeha");
    fireEvent.click(screen.getByRole("tab", { name: "Group" }));
    fireEvent.click(screen.getByText("Neeha"));

    fireEvent.change(screen.getByLabelText("Search people"), { target: { value: "raj" } });
    expect(screen.getByText("Rajinesh")).toBeInTheDocument();
    expect(screen.queryByText("George")).not.toBeInTheDocument();
    // A chip with no row behind it reads as a bug, and unticking the row
    // is how a chip comes off. Two Neehas on screen is the right answer
    // here: the chip, and the row it came from.
    expect(screen.getAllByText("Neeha")).toHaveLength(2);
});

test("creating a group sends the name and the people, and no channel ever", async () => {
    api.post.mockResolvedValue({ conversation: { conversation_id: 77 } });
    show();
    await screen.findByText("Neeha");

    fireEvent.click(screen.getByRole("tab", { name: "Group" }));
    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Overpayment rework" } });
    fireEvent.click(screen.getByText("Neeha"));
    fireEvent.click(screen.getByRole("button", { name: "Create group" }));

    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post).toHaveBeenCalledWith("/api/v1/conversations", {
        team_id: 11,
        kind: "group",
        members: ["e:EMP1"],
        name: "Overpayment rework",
    });
});
