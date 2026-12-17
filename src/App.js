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
// Signing out does not navigate. The address stays where it was, so somebody
// who was sent a link to a conversation, signs in, and lands on that
// conversation rather than on the home screen.

import React from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import AppShell from "./AppShell";
import Placeholder from "./Placeholder";
import SignIn from "./SignIn";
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

    if (status === "loading") return <Holding />;
    if (status === "out") return <SignIn />;

    return (
            <Routes>
                <Route element={<AppShell />}>
                    <Route index element={<Navigate to="/chats" replace />} />

                    <Route
                        path="/chats"
                        element={
                            <Placeholder
                                title="Chats"
                                summary="Your conversations, newest first, with unread counts and mention badges. Channels, group chats and one to one chats, inside the teams you belong to."
                                phase="phase 2"
                            />
                        }
                    />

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

                    <Route
                        path="/files"
                        element={
                            <Placeholder
                                title="Files"
                                summary="Everything shared in the chats you are part of. Files open only for people in that chat, and download links last minutes, not forever."
                                phase="phase 2"
                            />
                        }
                    />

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
