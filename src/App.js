// Routes, and the gate in front of them.
//
// Nothing below the gate renders until the server has said who is signed in.
// That is a convenience, not a security control: the real check happens on
// the server on every single request, and a person who forced this component
// to render would see empty screens and get 401s.
//
// Three states, and they are genuinely different. While the answer is being
// fetched the app shows a quiet holding screen; collapsing that into "signed
// out" would flash the sign-in card at somebody who is already signed in,
// every time they opened the app.
//
// SIGNING OUT CLEARS THE ADDRESS, AND SIGNING IN LANDS ON THE CHAT LIST.
//
// It used to do neither, so that somebody sent a link to a conversation
// could sign in and land on it. That is a nice thing to have and it is the
// wrong trade: on a shared machine the address bar still said
// /chats/4012 after the last person signed out, and the next person to
// sign in opened it. Even when they are allowed to read that conversation,
// landing in it is the previous person's business showing through.
//
// So: signing out puts the address back to /chats, and so does signing in.
// A reload while already signed in is NOT a sign-in and stays exactly where
// it was, which is what keeps back, forward and a bookmarked conversation
// working for the person who is already in.
//
// The cost, said out loud: a link to a conversation sent to somebody who is
// signed out takes them to their chat list rather than to that
// conversation. Opening it is then one click, and the alternative was
// opening somebody else's chat without one.

import React, { useEffect, useRef } from "react";
import { BrowserRouter, Routes, Route, Navigate, useMatch, useNavigate } from "react-router-dom";
import AppShell from "./AppShell";
import AppsPage from "./apps/Apps";
import Chats from "./chat/Chats";
import Files from "./files/Files";
import Escalations from "./escalations/Escalations";
import People from "./people/People";
import Tickets from "./tickets/Tickets";
import CommandCentre from "./command/CommandCentre";
import SignIn from "./SignIn";
import ClientInvite from "./ClientInvite";
import { SessionProvider, useSession } from "./session";

function Holding() {
    return (
        <div className="dz-holding" role="status">
            <span className="dz-holding-mark" aria-hidden="true">
                d<span className="dz-holding-dot">.</span>
            </span>
            <span className="dz-visually-hidden">Opening dChat</span>
        </div>
    );
}

export default function App() {
    return (
        <SessionProvider>
            <BrowserRouter>
                <Gate />
            </BrowserRouter>
        </SessionProvider>
    );
}

// ── AN ADDRESS THEY ARE NOT MEANT TO HAVE ────────────────────────────────
//
//  THE SERVER WAS ALREADY SAYING NO. Every route behind the command centre
//  answers 404 to anybody who is not an Admin or Sub Admin, and the Apps
//  grid is empty for somebody with no tiles. What a client typing the
//  address got was not data, though: it was the page itself - its heading,
//  its tabs, its explanations, the shape of a screen built for running
//  Dolluz - with nothing in it. Found by testing on 31 December.
//
//  A screen that is not theirs should not draw at all, and dChat already
//  had the right answer for this in /mailbox: send them to the chat list.
//  So these two do the same, out of the same `can` the rail is drawn from,
//  which keeps "who sees this" in one place rather than two.
//
//  THIS IS TIDINESS, NOT A FENCE. The fence is on the server and is
//  unchanged. Somebody who forced this component to render would still get
//  401s and 404s on every call it made.
function OnlyIf({ able, children }) {
    const { can } = useSession();
    // The session is still arriving. Sending them away now would bounce
    // somebody who is allowed in, so wait a moment instead.
    if (!can) return <Holding />;
    return able(can) ? children : <Navigate to="/chats" replace />;
}

function Gate() {
    const { status } = useSession();
    const navigate = useNavigate();
    const invitePath = useMatch("/invite/:token");

    // Only the TRANSITIONS matter, which is why the previous status is kept.
    // Acting on the status itself would redirect on every render and would
    // make a reload behave like a sign-in.
    const previous = useRef(status);
    const onInvite = Boolean(invitePath);
    useEffect(() => {
        const was = previous.current;
        previous.current = status;

        // The invite page is the exception. A first load there goes
        // "loading" then "out", which counts as leaving and would send
        // somebody following an invite link to /chats before the Join
        // screen ever rendered: they would land on the password form with
        // nothing said about the invite. Once they are IN, the redirect
        // below is exactly what should happen, so only the signed-out case
        // is held back.
        if (onInvite && status !== "in") return;

        const leaving = status === "out" && was !== "out";
        const arriving = status === "in" && was === "out";
        if (!leaving && !arriving) return;

        // Already there. Navigating anyway would be a location change for
        // no reason, and things that close on a location change - the
        // account menu, for one - would close for no reason with it.
        if (window.location.pathname === "/chats") return;
        navigate("/chats", { replace: true });
    }, [status, navigate, onInvite]);

    // THE ONE PUBLIC PAGE. Somebody following an invite link has no session
    // yet, so the gate below would show them the sign-in card and the link
    // they were sent would do nothing. It is checked before the gate rather
    // than inside it, and it is the only address that is.
    //
    // Once they finish, refresh() moves the status to "in" and the effect
    // above takes them to /chats, so nobody is left sitting on /invite with
    // a used link.
    if (invitePath && status !== "in") return <ClientInvite token={invitePath.params.token} />;

    if (status === "loading") return <Holding />;
    if (status === "out") return <SignIn />;

    return (
            <Routes>
                <Route element={<AppShell />}>
                    <Route index element={<Navigate to="/chats" replace />} />

                    {/* The conversation is in the address, so a link to one
                        works, back and forward work, and a reload stays put.
                        Both paths render the same screen: with no id it shows
                        the list and an invitation to pick something. */}
                    <Route path="/chats" element={<Chats />} />
                    <Route path="/chats/:conversationId" element={<Chats />} />

                    {/* The status filter and the opened item live in the
                        address (?status=, ?open=), so a view can be sent to
                        somebody, survives a reload, and back works. */}
                    <Route path="/escalations" element={<Escalations />} />
                    {/* R7 part 1. The list, the detail and the form that
                        makes one; the rest of the life of a task is part 2. */}
                    <Route path="/tickets" element={<Tickets />} />

                    {/* The filters live in the address (?q=, ?kind=,
                        ?chat=), so a filtered view can be sent to
                        somebody, survives a reload, and back works. The
                        chat search links here with the words already in
                        it. */}
                    <Route path="/files" element={<Files />} />

                    {/* People and My profile, F1 page 6. The team lists
                        are scoped on the server, and a client is sent a dot
                        and nothing more. */}
                    <Route path="/people" element={<People />} />

                    {/* THERE IS NO MAILBOX PAGE ANY MORE. Round B turned
                        it into what it was always described as: a link out
                        to the company mailbox, in a new tab, drawn in the
                        rail only for Dolluz people and only when the
                        mailbox_url setting has something usable in it.

                        The address stays, pointed at the chat list, because
                        somebody bookmarked a placeholder at some point and a
                        dead address is a worse answer than the page they
                        actually wanted. */}
                    <Route path="/mailbox" element={<Navigate to="/chats" replace />} />

                    {/* On a wide screen Apps is a panel that drops out of
                        the rail, not a page. This route is how the phone tab
                        bar's overflow menu reaches the same grid, and round C
                        turns it into the F1 phone sheet with the Mailbox card
                        on top. */}
                    <Route
                        path="/apps"
                        element={(
                            <OnlyIf able={(can) => can.apps}>
                                <AppsPage />
                            </OnlyIf>
                        )}
                    />

                    {/* The view and the chosen client live in the
                        address (?view=, ?client=). Admins only, and the
                        server answers 404 to everybody else on every route
                        behind it, so this is what is drawn rather than what
                        is allowed. */}
                    <Route
                        path="/command-centre"
                        element={(
                            <OnlyIf able={(can) => can.commandCentre}>
                                <CommandCentre />
                            </OnlyIf>
                        )}
                    />

                    {/* An address nobody recognises goes to Chats rather than
                        a dead end. Somebody who is not signed in never reaches
                        this at all: the gate above shows them the sign-in card
                        instead, whatever address they arrived at, and brings
                        them back to that address once they are in. */}
                    <Route path="*" element={<Navigate to="/chats" replace />} />
                </Route>
            </Routes>
    );
}
