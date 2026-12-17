// Routes.
//
// Phase 1 step 2: the shell and its destinations. Every destination renders a
// placeholder saying what it will hold and when, so the shell can be walked
// end to end and judged against the frozen screens before any screen exists.
//
// There is no sign-in yet, so nothing here is protected. Step 5 adds the
// sign-in route and wraps these in a guard. The guard will be a formality on
// top of the real check, which happens on the server on every request.

import React from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import AppShell from "./AppShell";
import Placeholder from "./Placeholder";

export default function App() {
    return (
        <BrowserRouter>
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

                    {/* An address nobody recognises goes to Chats rather than a
                        dead end. There is nothing secret behind any of these
                        yet, so there is nothing to be careful about here; step
                        5 changes that and this becomes a sign-in redirect. */}
                    <Route path="*" element={<Navigate to="/chats" replace />} />
                </Route>
            </Routes>
        </BrowserRouter>
    );
}
