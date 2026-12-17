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

import React, { useMemo, useState, useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
// Feather, not Font Awesome. The F1 rail draws every icon as line art at
// about a 2px stroke, and solid glyphs next to a light rail read far heavier
// than the screens do.
import {
    FiMessageSquare,
    FiAlertTriangle,
    FiFile,
    FiUser,
    FiMail,
    FiGrid,
    FiSliders,
    FiLogOut,
} from "react-icons/fi";
import { getViewer, capabilities } from "./viewer";
import "./AppShell.css";

// The destinations, in the order CLAUDE.md lists them. `key` matches a field
// on the capabilities object, so adding one means adding it in both places
// and nowhere else.
const DESTINATIONS = [
    { key: "chats", label: "Chats", to: "/chats", icon: FiMessageSquare },
    { key: "escalations", label: "Escalations", to: "/escalations", icon: FiAlertTriangle },
    { key: "files", label: "Files", to: "/files", icon: FiFile },
    { key: "people", label: "People", to: "/people", icon: FiUser },
    { key: "mailbox", label: "Mailbox", to: "/mailbox", icon: FiMail },
    { key: "apps", label: "Apps", to: "/apps", icon: FiGrid },
    { key: "commandCentre", label: "Command centre", to: "/command-centre", icon: FiSliders },
];

// How many destinations fit in the phone tab bar beside the avatar. Four and
// an avatar is five targets across 390px, which is the narrowest width the
// app has to work at.
const PHONE_TABS = 4;

function RailLink({ item, variant }) {
    const Icon = item.icon;
    return (
        <NavLink
            to={item.to}
            className={({ isActive }) =>
                `dz-rail-link dz-rail-link--${variant}${isActive ? " is-active" : ""}`
            }
        >
            <span className="dz-rail-icon" aria-hidden="true">
                <Icon />
            </span>
            <span className="dz-rail-label">{item.label}</span>
        </NavLink>
    );
}

export default function AppShell() {
    const viewer = useMemo(() => getViewer(), []);
    const can = useMemo(() => capabilities(viewer), [viewer]);
    const location = useLocation();

    const visible = useMemo(
        () => DESTINATIONS.filter((d) => can[d.key]),
        [can]
    );

    const phonePrimary = visible.slice(0, PHONE_TABS);
    const phoneOverflow = visible.slice(PHONE_TABS);

    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef(null);

    // Close the avatar menu on a click outside it, and on Escape, which
    // CLAUDE.md asks for across the app.
    useEffect(() => {
        if (!menuOpen) return undefined;
        const onDown = (e) => {
            if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
        };
        const onKey = (e) => {
            if (e.key === "Escape") setMenuOpen(false);
        };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
        };
    }, [menuOpen]);

    // A route change should not leave a menu hanging open over the new page.
    useEffect(() => setMenuOpen(false), [location.pathname]);

    const avatar = (
        <div className="dz-avatar-wrap" ref={menuRef}>
            <button
                type="button"
                className="dz-avatar-button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
            >
                <span className="dz-avatar" aria-hidden="true">{viewer.initials}</span>
                <span className="dz-visually-hidden">
                    {viewer.name}. Account and more
                </span>
            </button>

            {menuOpen && (
                <div className="dz-avatar-menu" role="menu">
                    <div className="dz-avatar-menu-head">
                        <div className="dz-avatar-menu-name">{viewer.name}</div>
                        <div className="dz-avatar-menu-org">{viewer.org}</div>
                    </div>

                    {/* Destinations that did not fit the phone tab bar. On a
                        wide screen this list is empty, because the rail shows
                        everything. */}
                    {phoneOverflow.length > 0 && (
                        <div className="dz-avatar-menu-overflow">
                            {phoneOverflow.map((item) => (
                                <NavLink
                                    key={item.key}
                                    to={item.to}
                                    role="menuitem"
                                    className="dz-avatar-menu-item"
                                >
                                    <item.icon aria-hidden="true" />
                                    <span>{item.label}</span>
                                </NavLink>
                            ))}
                        </div>
                    )}

                    <button type="button" className="dz-avatar-menu-item" role="menuitem" disabled>
                        <FiLogOut aria-hidden="true" />
                        <span>Sign out</span>
                    </button>
                    <p className="dz-avatar-menu-note">
                        Sign out works from step 5, once there is a session to end.
                    </p>
                </div>
            )}
        </div>
    );

    return (
        <div className="dz-shell">
            {/* ---- the rail, 760px and wider ---- */}
            <nav className="dz-rail" aria-label="Main">
                <div className="dz-rail-brand">
                    {/* Navy rounded square, white "d", orange dot. Built from
                        type rather than an image so it stays crisp at any
                        zoom and needs no extra request. */}
                    <span className="dz-rail-mark" aria-hidden="true">
                        d<span className="dz-rail-mark-dot">.</span>
                    </span>
                    <span className="dz-visually-hidden">dChat</span>
                </div>

                <div className="dz-rail-links">
                    {visible.map((item) => (
                        <RailLink key={item.key} item={item} variant="rail" />
                    ))}
                </div>

                <div className="dz-rail-foot">{avatar}</div>
            </nav>

            {/* ---- the page ---- */}
            <main className="dz-main">
                <Outlet context={{ viewer, can }} />
            </main>

            {/* ---- the tab bar, below 760px ---- */}
            <nav className="dz-tabbar" aria-label="Main">
                {phonePrimary.map((item) => (
                    <RailLink key={item.key} item={item} variant="tab" />
                ))}
                {avatar}
            </nav>
        </div>
    );
}
