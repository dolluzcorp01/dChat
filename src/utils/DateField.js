// A date box where clicking the BOX opens the calendar.
//
// A bare <input type="date"> only opens its picker when the little icon at
// the right end is hit. Everybody clicks the middle of the box, nothing
// happens, and the field looks broken. showPicker() is the browser's own
// way to say "open it now", and it is what this adds.
//
// WHY A COMPONENT AND NOT A LINE IN EACH PLACE. There are four of these on
// the Command centre alone and more coming. One of them would get the
// handler and the next would not, and the difference would only show up
// when somebody clicked.
//
// showPicker throws in two cases that are both normal: a browser that does
// not have it (Safari draws its own and needs no help), and a call the
// browser does not consider user driven. Neither is an error worth telling
// anybody about, so both fall back to the ordinary behaviour.

import React, { useRef } from "react";

export default function DateField({ id, label, value, onChange, min, max, className = "" }) {
    const ref = useRef(null);

    const open = () => {
        const node = ref.current;
        if (!node || node.disabled || node.readOnly) return;
        if (typeof node.showPicker !== "function") return;
        try {
            node.showPicker();
        } catch (e) {
            // A browser that refused. The field still types and still
            // opens from its own icon.
        }
    };

    return (
        <label className={`dz-cc-field${className ? ` ${className}` : ""}`} htmlFor={id}>
            {label && <span className="dz-label">{label}</span>}
            <input
                ref={ref}
                id={id}
                type="date"
                className="dz-input dz-datefield"
                value={value}
                min={min}
                max={max}
                onChange={(e) => onChange(e.target.value)}
                // Click covers the mouse. Focus covers tab and touch, where
                // there is no click before the keyboard appears.
                onClick={open}
                onFocus={open}
                // Enter or Space on a focused date box should open it too,
                // the same as every other thing in this app that opens.
                onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        open();
                    }
                }}
            />
        </label>
    );
}
