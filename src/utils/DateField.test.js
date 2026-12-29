// Clicking the box opens the calendar. The whole box, not the icon.

import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import DateField, { deviceDay } from "./DateField";

function setup(props = {}) {
    const onChange = jest.fn();
    render(<DateField id="d" label="From" value="2026-12-15" onChange={onChange} {...props} />);
    const box = document.getElementById("d");
    box.showPicker = jest.fn();
    return { box, onChange };
}

test("clicking anywhere in the box opens the picker", () => {
    const { box } = setup();
    fireEvent.click(box);
    expect(box.showPicker).toHaveBeenCalled();
});

test("tabbing into it opens it too, which is what touch does", () => {
    const { box } = setup();
    fireEvent.focus(box);
    expect(box.showPicker).toHaveBeenCalled();
});

test("Enter and Space open it, like everything else that opens", () => {
    const { box } = setup();
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.keyDown(box, { key: " " });
    expect(box.showPicker).toHaveBeenCalledTimes(2);
});

test("a browser that refuses does not break the field", () => {
    const { box, onChange } = setup();
    box.showPicker = () => { throw new Error("NotAllowedError"); };
    expect(() => fireEvent.click(box)).not.toThrow();
    fireEvent.change(box, { target: { value: "2026-12-21" } });
    expect(onChange).toHaveBeenCalledWith("2026-12-21");
});

test("a browser without showPicker is left alone", () => {
    const { box } = setup();
    delete box.showPicker;
    expect(() => fireEvent.click(box)).not.toThrow();
});

test("it is labelled, so it can be found by its words", () => {
    setup();
    expect(screen.getByText("From")).toBeInTheDocument();
});

// ── IT IS A TIME BOX TOO, AND THE ONLY ONE IN THE APP ───────────────
//
// Send later and the two ticket forms each had their own pair of raw
// inputs, which is how four of the six fields ended up without the
// handler. They all come through here now.

test("a time box opens the same way a date box does", () => {
    render(<DateField id="t" type="time" label="Time" value="09:30" onChange={jest.fn()} />);
    const box = screen.getByLabelText("Time");
    box.showPicker = jest.fn();
    fireEvent.click(box);
    expect(box.showPicker).toHaveBeenCalled();
    expect(box).toHaveAttribute("type", "time");
});

test("the earliest day it may offer is passed in and honoured", () => {
    render(<DateField id="m" label="Date" value="" onChange={jest.fn()} min="2026-12-28" />);
    expect(screen.getByLabelText("Date")).toHaveAttribute("min", "2026-12-28");
});

test("it wears the dress of whatever form it is standing in", () => {
    render(
        <DateField
            id="w"
            label="ETA date"
            value=""
            onChange={jest.fn()}
            fieldClassName="dz-tkt-field"
            labelClassName=""
            inputClassName=""
        />
    );
    // The class the pointer cursor hangs on is always there, whatever the
    // form around it looks like.
    expect(screen.getByLabelText("ETA date")).toHaveClass("dz-datefield");
});

test("today on this device is what a picker of future moments starts from", () => {
    const day = deviceDay(new Date(2026, 11, 28, 23, 30));
    expect(day).toBe("2026-12-28");
});
