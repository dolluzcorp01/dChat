// The app shell: the left rail, and the area every page renders into.
//
// The rail shows an icon AND a label on every page, as CLAUDE.md requires.
// There is no collapsed icon-only mode and no toggle, on purpose: an icon on
// its own is a guess, and a rail that remembers a width is one more thing to
// be wrong about.
//
// Below 760px the rail becomes a bottom tab bar, which is what the phone
// screens in the F1 set show. The tab bar holds at most four destinations
// plus the avatar; anything that does not fit is reachable from the avatar,
// so nothing becomes unreachable just because the window is narrow.

import React, { useCallback, useMemo, useState, useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
// Feather, not Font Awesome. The F1 rail draws every icon as line art at
// about a 2px stroke, and solid glyphs next to a light rail read far heavier
// than the screens do.
import {
    FiMessageSquare,
    FiCheckSquare,
    FiAlertTriangle,
    FiFile,
    FiUser,
    FiMail,
    FiGrid,
    FiSliders,
    FiLogOut,
} from "react-icons/fi";
import { useSession } from "./session";
import SearchPanel from "./search/SearchPanel";
import useEscalationAlerts from "./escalations/useEscalationAlerts";
import useTicketBadge from "./tickets/useTicketBadge";
import useUnread from "./chat/useUnread";
import { setTabCount } from "./utils/tabTitle";
import useAwayBlur from "./utils/useAwayBlur";
import EscalationToasts from "./escalations/EscalationToasts";
import { ConfirmHost } from "./ui/Confirm";
import { AppsPanel } from "./apps/Apps";
import dolluzMark from "./assets/img/dolluz-mark-96.png";
import "./AppShell.css";

// The destinations, in the order CLAUDE.md lists them. `key` matches a field
// on the capabilities object, so adding one means adding it in both places
// and nowhere else.
// ORDER, as Shoban set it on 22 December: Chats, Tickets, Files, People,
// Escalations, then the rest. R7 filled the gap that was held between
// Chats and Files. Escalations moved DOWN, from second to fifth, because an
// escalation is now raised on its own page rather than from a chat, so it
// is somewhere you go on purpose rather than something you reach for.
//
// This is sir's 22 December order and NOT the order the F1 screens draw,
// which is Chats, Escalations, Files, People with no Tickets at all. A
// later written instruction from him beats the screen it touches, and this
// one touches the rail.
const DESTINATIONS = [
    { key: "chats", label: "Chats", to: "/chats", icon: FiMessageSquare },
    { key: "tickets", label: "Tickets", to: "/tickets", icon: FiCheckSquare },
    { key: "files", label: "Files", to: "/files", icon: FiFile },
    { key: "people", label: "People", to: "/people", icon: FiUser },
    { key: "escalations", label: "Escalations", to: "/escalations", icon: FiAlertTriangle },
    // Mailbox is not a page and never was meant to be one. It is a way
    // OUT of dChat, to the company mailbox, in a new tab. `to` is gone
    // with the placeholder page it pointed at; where it goes is the
    // mailbox_url setting, read on /me, and an empty setting means the
    // server does not offer the item at all. dChat never reads, stores or
    // connects to any mailbox: this is a link and nothing more.
    { key: "mailbox", label: "Mailbox", icon: FiMail, outward: "mailboxUrl" },
    // Apps is the one entry that is not a page on a wide screen: it opens a
    // panel in place, as the frozen F1 screen draws it. `to` is kept because
    // the phone tab bar's overflow menu is a list of links and needs one;
    // /apps renders the same grid as a page. Round C makes that the F1 phone
    // sheet.
    { key: "apps", label: "Apps", to: "/apps", icon: FiGrid, panel: true },
    { key: "commandCentre", label: "Command centre", to: "/command-centre", icon: FiSliders },
];

// THE PHONE BOTTOM BAR, NAMED RATHER THAN SLICED. Chats, Tickets,
// Escalations, Files, and Me - four destinations and the avatar, which is
// five targets across 390px, the narrowest width the app has to work at.
//
// THIS IS A DIFFERENCE FROM F1 PAGE 10, APPROVED BY SIR ON 25 DECEMBER. The
// screen draws Chats, Escalations, Files, Apps, Me. Tickets did not exist
// when it was drawn and is now a rail entry of its own, so it takes the
// place Apps had; Apps, Mailbox and People all move inside Me. A later
// written instruction from him beats the screen it touches.
//
// It used to be the first four of whatever the rail showed, which made the
// bar depend on the rail's order: moving Escalations down on 22 December
// silently pushed it off the phone. Named keys cannot do that.
const PHONE_BAR = ["chats", "tickets", "escalations", "files"];

// The count rides on the icon, not after the label, so it sits in the same
// place in the rail and in the phone tab bar, where there is no label.
function RailLink({ item, variant, badge, badgeWord = "open" }) {
    const Icon = item.icon;
    const n = Number(badge) || 0;
    return (
        <NavLink
            to={item.to}
            className={({ isActive }) =>
                `dz-rail-link dz-rail-link--${variant}${isActive ? " is-active" : ""}`
            }
        >
            <span className="dz-rail-icon" aria-hidden="true">
                <Icon />
                {n > 0 && (
                    <span className="dz-rail-badge">{n > 99 ? "99+" : n}</span>
                )}
            </span>
            <span className="dz-rail-label">{item.label}</span>
            {n > 0 && (
                <span className="dz-visually-hidden">
                    {`, ${n} ${badgeWord}`}
                </span>
            )}
        </NavLink>
    );
}

// A rail entry that leaves dChat. Same shape as RailLink so the two sit
// level in the rail, but an anchor rather than a NavLink, because this is
// not a route and a router link to an outside address would be a bug.
//
// rel="noreferrer" with the new tab, which is two things at once: the new
// tab cannot reach back into this one through window.opener, and the
// mailbox is not told which page sent somebody to it.
//
// No badge. Nothing in dChat knows what is in the mailbox, so a count
// here would be a number about nothing.
function OutwardRailLink({ item, variant, href }) {
    const Icon = item.icon;
    return (
        <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className={`dz-rail-link dz-rail-link--${variant}`}
        >
            <span className="dz-rail-icon" aria-hidden="true">
                <Icon />
            </span>
            <span className="dz-rail-label">{item.label}</span>
            <span className="dz-visually-hidden">, opens in a new tab</span>
        </a>
    );
}

// The account button and its menu.
//
// A COMPONENT, rendered twice, rather than one element placed twice. That
// distinction caused a real bug and is worth the paragraph. The rail and the
// phone tab bar both carry an avatar, and both are in the document at every
// width: CSS decides which one is seen. When the two shared a single ref,
// the "click outside closes the menu" check pointed at whichever had
// mounted last, so on a wide screen clicking an item INSIDE the rail's menu
// counted as clicking outside and the menu shut before the click landed.
// Two components, two refs, two pieces of open state, and each menu answers
// only for itself.
// `labelled` is the phone tab bar's copy: it is the fifth tab, "Me", and a
// tab without a word under it beside four that have one reads as a gap.
function AccountMenu({ viewer, overflow, onSignOut, outward = {}, labelled = false }) {
    const [open, setOpen] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const wrapRef = useRef(null);
    const location = useLocation();

    // Close on a click outside, and on Escape, which CLAUDE.md asks for
    // across the app.
    useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
        };
        const onKey = (e) => {
            if (e.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    // A route change should not leave a menu hanging open over the new page.
    //
    // Only a real change, though. The app opens on "/" and redirects to
    // "/chats", so a naive effect on pathname fires once just after the
    // first paint and closes a menu nobody has had time to open yet.
    const lastPath = useRef(location.pathname);
    useEffect(() => {
        if (lastPath.current === location.pathname) return;
        lastPath.current = location.pathname;
        setOpen(false);
    }, [location.pathname]);

    // Closing forgets a half-made decision, so reopening never starts on
    // the confirmation step.
    useEffect(() => {
        if (!open) setConfirming(false);
    }, [open]);

    return (
        <div className="dz-avatar-wrap" ref={wrapRef}>
            <button
                type="button"
                className="dz-avatar-button"
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
            >
                <span className="dz-avatar" aria-hidden="true">{viewer.initials}</span>
                {labelled && <span className="dz-rail-label">Me</span>}
                <span className="dz-visually-hidden">
                    {viewer.name}. Account and more
                    {labelled ? ": your profile, apps and sign out" : ""}
                </span>
            </button>

            {open && (
                <div className="dz-avatar-menu" role="menu">
                    <div className="dz-avatar-menu-head">
                        <div className="dz-avatar-menu-name">{viewer.name}</div>
                        <div className="dz-avatar-menu-org">{viewer.email}</div>
                    </div>

                    {/* Destinations that did not fit the phone tab bar. On a
                        wide screen this list is empty, because the rail shows
                        everything. */}
                    {overflow.length > 0 && !confirming && (
                        <div className="dz-avatar-menu-overflow">
                            {overflow.map((item) => (
                                // An outward entry, Mailbox today, is an
                                // anchor here too. The overflow list is the
                                // only place on a phone where it can land,
                                // and a router link to an outside address
                                // would go nowhere.
                                item.outward ? (
                                    <a
                                        key={item.key}
                                        href={outward[item.outward]}
                                        target="_blank"
                                        rel="noreferrer"
                                        role="menuitem"
                                        className="dz-avatar-menu-item"
                                    >
                                        <item.icon aria-hidden="true" />
                                        <span>{item.label}</span>
                                        <span className="dz-visually-hidden">
                                            , opens in a new tab
                                        </span>
                                    </a>
                                ) : (
                                    <NavLink
                                        key={item.key}
                                        to={item.to}
                                        role="menuitem"
                                        className="dz-avatar-menu-item"
                                    >
                                        <item.icon aria-hidden="true" />
                                        <span>{item.label}</span>
                                    </NavLink>
                                )
                            ))}
                        </div>
                    )}

                    {confirming ? (
                        // Said before it happens, not after. Signing out of
                        // dChat clears the shared portal cookie as well, which
                        // ends the session for Inside D and every other dApp
                        // leaning on it. That is the correct reading of what a
                        // sign-out button promises, and it is not the sort of
                        // thing somebody should discover by finding themselves
                        // signed out of dSlip.
                        <div className="dz-avatar-menu-confirm">
                            <p className="dz-avatar-menu-warn">
                                This signs you out of dChat and of the other Dolluz
                                apps on this browser.
                            </p>
                            <button
                                type="button"
                                className="dz-avatar-menu-item dz-avatar-menu-item--danger"
                                role="menuitem"
                                onClick={onSignOut}
                            >
                                <FiLogOut aria-hidden="true" />
                                <span>Sign out of everything</span>
                            </button>
                            <button
                                type="button"
                                className="dz-avatar-menu-item"
                                role="menuitem"
                                onClick={() => setConfirming(false)}
                            >
                                <span>Stay signed in</span>
                            </button>
                        </div>
                    ) : (
                        <button
                            type="button"
                            className="dz-avatar-menu-item"
                            role="menuitem"
                            onClick={() => setConfirming(true)}
                        >
                            <FiLogOut aria-hidden="true" />
                            <span>Sign out</span>
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}

export default function AppShell() {
    // Who is signed in, and what they may see, both decided by the server.
    // The rail draws what it is given and works nothing out for itself.
    const { viewer, can, signOut, mailboxUrl } = useSession();

    // R6: when this window is not the one being used, the message area
    // goes unreadable. Installed here because it is one listener for the
    // whole app, not one per screen. See utils/useAwayBlur.js.
    useAwayBlur();

    // SEARCH (CTRL K), F1 page 7. One listener for the whole app, in the one
    // place every page already sits inside. Cmd K as well, because a Mac
    // keyboard has no Ctrl habit, and the browser's own Ctrl K is stopped
    // only while dChat is the thing in front.
    const [finding, setFinding] = useState(false);
    const closeFinding = useCallback(() => setFinding(false), []);
    useEffect(() => {
        const onKey = (e) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === "k") {
                e.preventDefault();
                setFinding(true);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    // What an outward rail entry points at. One place, so the rail, the
    // phone tab bar and the overflow menu cannot drift apart.
    const outward = { mailboxUrl };

    const visible = useMemo(
        () => DESTINATIONS.filter((d) => can[d.key]),
        [can]
    );

    // The open count, the toast and the tab title, all one hook. Only for
    // somebody who can see the Escalations page at all: a badge on a rail
    // item that is not drawn would be a number about nothing.
    const viewerKey = viewer
        ? (viewer.kind === "client" ? `c:${viewer.client_user_id}` : `e:${viewer.emp_id}`)
        : null;
    const alerts = useEscalationAlerts({
        enabled: Boolean(can && can.escalations),
        viewerKey,
    });
    // Chats holding something unread. Everybody who has the Chats page
    // gets this, client and employee alike. The icon carries the number of
    // ROOMS waiting, because that is the thing somebody acts on; the tab
    // title carries the messages, which is what an unread count means to
    // a person looking at a row of browser tabs.
    const unread = useUnread({ enabled: Boolean(can && can.chats) });

    useEffect(() => {
        setTabCount("chats", unread.messages);
        return () => setTabCount("chats", 0);
    }, [unread.messages]);

    // Tasks still In progress that are mine to do. Same test as the
    // escalations badge: only for somebody who has the page at all, because
    // a number on a rail item that is not drawn is a number about nothing.
    const tasks = useTicketBadge({ enabled: Boolean(can && can.tickets) });

    const badgeFor = (key) => {
        if (key === "escalations") return alerts.open;
        if (key === "chats") return unread.chats;
        if (key === "tickets") return tasks.mine;
        return 0;
    };

    // "3 open" reads right for escalations and wrong for chats, where the
    // number is rooms with something nobody has read yet.
    const badgeWordFor = (key) => {
        if (key === "chats") return "unread";
        // "3 open" would be wrong here: a task is In progress, not open,
        // and Open is the one state correction 3 took away.
        if (key === "tickets") return "in progress";
        return "open";
    };

    // Only the ones this person may see, in sir's bar order, and everything
    // else behind Me. An entry missing from the bar is not hidden: it is in
    // the Me menu, which is the one place on a phone where the rest lands.
    const phonePrimary = PHONE_BAR
        .map((key) => visible.find((d) => d.key === key))
        .filter(Boolean);
    const phoneOverflow = visible.filter((d) => !PHONE_BAR.includes(d.key));

    return (
        <div className="dz-shell">
            {/* ---- the rail, 760px and wider ---- */}
            <nav className="dz-rail" aria-label="Main">
                <div className="dz-rail-brand">
                    {/* THE DOLLUZ MARK, the same one every other dApp
                        carries, on the navy rounded square this app has
                        always used. It replaced a "d." built out of type.
                        The type version was crisper at any zoom and cost
                        no request, which is why it was built that way, but
                        one company with one logo beats one app with a
                        clever one. The file is 96px for a 44px slot, so it
                        is still sharp on a 2x screen and at 125% zoom. */}
                    <span className="dz-rail-mark">
                        <img src={dolluzMark} alt="" width="30" height="30" />
                    </span>
                    <span className="dz-visually-hidden">dChat, by Dolluz Corp</span>
                </div>

                <div className="dz-rail-links">
                    {visible.map((item) =>
                        item.panel ? (
                            <AppsPanel key={item.key} variant="rail" />
                        ) : item.outward ? (
                            <OutwardRailLink
                                key={item.key}
                                item={item}
                                variant="rail"
                                href={outward[item.outward]}
                            />
                        ) : (
                            <RailLink
                                key={item.key}
                                item={item}
                                variant="rail"
                                badge={badgeFor(item.key)}
                                badgeWord={badgeWordFor(item.key)}
                            />
                        )
                    )}
                </div>

                <div className="dz-rail-foot">
                    {/* No overflow list in the rail's own menu, deliberately.
                        The rail already shows every destination the person is
                        allowed, so repeating three of them under the avatar
                        gives two ways to reach the same page and makes the
                        menu look like it holds something the rail does not.
                        The rail menu is who you are and how to leave; the
                        overflow list belongs to the phone tab bar, which is
                        the only place that genuinely runs out of room. */}
                    <AccountMenu
                        viewer={viewer}
                        overflow={[]}
                        onSignOut={signOut}
                    />
                </div>
            </nav>

            {/* ---- the page ---- */}
            <main className="dz-main">
                <Outlet context={{ viewer, can }} />
            </main>

            {/* ---- the tab bar, below 760px ----
                 This avatar DOES carry the overflow list, because the tab bar
                 holds four destinations and a person allowed seven would
                 otherwise have no way to reach the last three. ---- */}
            <nav className="dz-tabbar" aria-label="Main">
                {phonePrimary.map((item) =>
                    item.panel ? (
                        <AppsPanel key={item.key} variant="tab" />
                    ) : item.outward ? (
                        <OutwardRailLink
                            key={item.key}
                            item={item}
                            variant="tab"
                            href={outward[item.outward]}
                        />
                    ) : (
                        <RailLink
                            key={item.key}
                            item={item}
                            variant="tab"
                            badge={badgeFor(item.key)}
                            badgeWord={badgeWordFor(item.key)}
                        />
                    )
                )}
                <AccountMenu
                    viewer={viewer}
                    overflow={phoneOverflow}
                    onSignOut={signOut}
                    outward={outward}
                    labelled
                />
            </nav>

            <SearchPanel open={finding} onClose={closeFinding} />

            <EscalationToasts toasts={alerts.toasts} onDismiss={alerts.dismiss} />

            {/* The app's own "are you sure" window, mounted once. Anything
                anywhere under here can ask with dzConfirm; the browser's own
                confirm() box, which reads "localhost says...", is used
                nowhere. */}
            <ConfirmHost />
        </div>
    );
}
