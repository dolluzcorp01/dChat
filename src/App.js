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
import Placeholder from "./Placeholder";
import Chats from "./chat/Chats";
import Files from "./files/Files";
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

function Gate() {
    const { status } = useSession();
    const navigate = useNavigate();
    const invitePath = useMatch("/invite/:token");

    // Only the TRANSITIONS matter, which is why the previous status is kept.
    // Acting on the status itself would redirect on every render and would
    // make a reload behave like a sign-in.
    const previous = useRef(status);
    useEffect(() => {
        const was = previous.current;
        previous.current = status;

        const leaving = status === "out" && was !== "out";
        const arriving = status === "in" && was === "out";
        if (!leaving && !arriving) return;

        // Already there. Navigating anyway would be a location change for
        // no reason, and things that close on a location change - the
        // account menu, for one - would close for no reason with it.
        if (window.location.pathname === "/chats") return;
        navigate("/chats", { replace: true });
    }, [status, navigate]);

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

                    <Route
                        path="/escalations"
                        element={
                            <Placeholder
                                title="Escalations"
                                summary="Raise an issue to Dolluz leadership and follow it to closure, with the time taken to acknowledge and to resolve."
                                phase="phase 3"
                            />
                        }
                    />

                    {/* The filters live in the address (?q=, ?kind=,
                        ?chat=), so a filtered view can be sent to
                        somebody, survives a reload, and back works. The
                        chat search links here with the words already in
                        it. */}
                    <Route path="/files" element={<Files />} />

                    <Route
                        path="/people"
                        element={
                            <Placeholder
                                title="People"
                                summary="The people on your teams, and your own status. Clients see an online or away dot only, never hours."
                                phase="phase 3"
                            />
                        }
                    />

                    <Route
                        path="/mailbox"
                        element={
                            <Placeholder
                                title="Mailbox"
                                summary="A shortcut out to the company mailbox. Dolluz people only, never clients. dChat never reads, stores or connects to any mailbox."
                                phase="phase 2, when it stops being a page and becomes a link that opens the mailbox in a new tab"
                            />
                        }
                    />

                    <Route
                        path="/apps"
                        element={
                            <Placeholder
                                title="Apps"
                                summary="Shortcuts to the other Dolluz apps you have been granted. The list comes from the server, so a tile you cannot open is never shown."
                                phase="phase 2"
                            />
                        }
                    />

                    <Route
                        path="/command-centre"
                        element={
                            <Placeholder
                                title="Command centre"
                                summary="Admins only. Who is online, open escalations, presence figures, chat export and the audit log. A sub-admin sees only their assigned clients and teams."
                                phase="phase 3"
                            />
                        }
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
