// How much of the bottom of the window is already spoken for.
//
// The escalation toast is fixed to the bottom right of the SHELL, and the
// message box is fixed to the bottom of the CHAT PANE. Neither knows about
// the other, and the first thing a toast did on a real screen was sit on
// top of the Send button.
//
// So the page that owns a bottom bar measures it and writes the height to
// a custom property on the document. Anything floating at the bottom adds
// that in. A page with no bottom bar never sets it and the fallback of
// zero is right.

import { useEffect } from "react";

const PROPERTY = "--dz-bottom-inset";

export default function useBottomInset(ref) {
    useEffect(() => {
        const node = ref && ref.current;
        const root = document.documentElement;
        if (!node) {
            root.style.removeProperty(PROPERTY);
            return undefined;
        }

        const measure = () => {
            // The gap from the bottom of the window to the top of the bar.
            // Measured rather than assumed, because the box grows as
            // somebody types and a fixed number would be wrong on the
            // second line.
            const box = node.getBoundingClientRect();
            const used = Math.max(0, Math.round(window.innerHeight - box.top));
            root.style.setProperty(PROPERTY, `${used}px`);
        };

        measure();
        const watch = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
        if (watch) watch.observe(node);
        window.addEventListener("resize", measure);

        return () => {
            if (watch) watch.disconnect();
            window.removeEventListener("resize", measure);
            // Left behind, it would push a toast up the screen on a page
            // that has no message box at all.
            root.style.removeProperty(PROPERTY);
        };
    }, [ref]);
}
