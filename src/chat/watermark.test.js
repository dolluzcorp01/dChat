// The watermark carries the viewer's own name and id, and NOBODY ELSE'S.
// That is sir's answer 6 and it is the whole privacy question in this
// feature: a tile naming the other person in the chat would leak a name
// into every screenshot of every conversation.

import { watermarkText, watermarkTile, watermarkStyle } from "./watermark";

describe("the viewer watermark", () => {
    const staff = { kind: "employee", name: "TEST Person", emp_id: "TEST001" };
    const client = { kind: "client", name: "TEST Client", client_user_id: 7 };

    test("an employee is named with their employee id", () => {
        expect(watermarkText(staff)).toBe("TEST Person - TEST001");
    });

    test("a client is named with their own id, marked as one", () => {
        expect(watermarkText(client)).toBe("TEST Client - C-7");
    });

    test("it carries nothing about anybody else", () => {
        const text = watermarkText(staff);
        expect(text).not.toMatch(/TEST Client/);
        expect(text).not.toMatch(/@/);
    });

    test("nobody to name means no watermark, rather than an empty one", () => {
        expect(watermarkStyle(null)).toEqual({});
        expect(watermarkStyle({ kind: "employee", name: "", emp_id: "" })).toEqual({});
    });

    test("a name with an ampersand in it still draws", () => {
        // An unescaped & breaks the SVG, and a broken SVG is no watermark
        // at all, which is the one failure nobody would notice.
        const tile = watermarkTile("Smith & Co - E1");
        expect(tile).toContain("data:image/svg+xml");
        expect(decodeURIComponent(tile)).toContain("Smith &amp; Co");
        expect(decodeURIComponent(tile)).not.toContain("Co &");
    });

    test("the style is a repeating background, not a hundred elements", () => {
        const style = watermarkStyle(staff);
        expect(style.backgroundImage).toContain("url(");
        expect(decodeURIComponent(style.backgroundImage)).toContain("TEST001");
    });
});
