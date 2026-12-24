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

// ── R3b add-on: every tile carries the id, not just the name ─────────────
//
// What was wrong: the tile was a fixed 340px wide and held two lines, the
// second placed at 52% of that width. A name and id longer than the space
// left ran past the tile's own viewport, and an SVG background clips there,
// so every other line on the page read "Pavithran V V - " with the id gone.
describe("every watermark tile fits the whole of what it says", () => {
    const { watermarkTile } = require("./watermark");

    // The SVG comes back wrapped in url("data:image/svg+xml,...") and
    // percent-encoded. This unwraps it so the geometry can be read.
    const svgOf = (text) => {
        const url = watermarkTile(text);
        const inner = url.slice(url.indexOf(",") + 1, url.lastIndexOf('"'));
        return decodeURIComponent(inner);
    };

    const sizeOf = (svg) => ({
        width: Number(/width="(\d+)"/.exec(svg)[1]),
        height: Number(/height="(\d+)"/.exec(svg)[1]),
    });

    test("the tile is wider than the text it holds, at every length", () => {
        for (const text of [
            "A - B",
            "Pavithran V V - DZIND148",
            "Somebody With A Very Long Name Indeed - DZIND000123",
        ]) {
            const svg = svgOf(text);
            const { width } = sizeOf(svg);
            // 7.4px a character is what the tile is sized from. The tile
            // must leave room for the rotated line plus both margins.
            assert(width > text.length * 7.4 * 0.9,
                `a ${text.length} character line does not fit a ${width}px tile`);
        }
    });

    test("there is one line per tile, and it is the whole text", () => {
        const svg = svgOf("Pavithran V V - DZIND148");
        const texts = svg.match(/<text[^>]*>([^<]*)<\/text>/g) || [];
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain("Pavithran V V - DZIND148");
    });

    test("nothing is placed outside the tile", () => {
        const svg = svgOf("Pavithran V V - DZIND148");
        const { width, height } = sizeOf(svg);
        const x = Number(/<text x="(\d+)"/.exec(svg)[1]);
        const y = Number(/<text x="\d+" y="(\d+)"/.exec(svg)[1]);
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(width);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(height);
    });

    function assert(ok, message) {
        if (!ok) throw new Error(message);
    }
});
