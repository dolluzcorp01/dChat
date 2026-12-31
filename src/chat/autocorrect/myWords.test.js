// The switch and the word list live in the browser. These tests are about
// the two promises made on the screen: nothing reaches the server, and
// signing out leaves nothing behind.

import {
    STORAGE_PREFIX, addWord, forgetEverything, forgetWords, isOn, myWords,
    removeWord, setOn, wordSet,
} from "./myWords";

beforeEach(() => window.localStorage.clear());

test("the switch is off until somebody turns it on", () => {
    expect(isOn("e:DZIND148")).toBe(false);
    setOn("e:DZIND148", true);
    expect(isOn("e:DZIND148")).toBe(true);
});

test("two people on one laptop do not share a switch", () => {
    setOn("e:DZIND148", true);
    expect(isOn("c:41")).toBe(false);
});

test("a word is kept lower case, once, and in order", () => {
    addWord("me", "Metformin");
    addWord("me", "metformin");
    addWord("me", "apixaban");
    expect(myWords("me")).toEqual(["apixaban", "metformin"]);
    expect(wordSet("me").has("metformin")).toBe(true);
});

test("a word with a number or a space in it is not a word", () => {
    addWord("me", "covid 19");
    addWord("me", "x1");
    expect(myWords("me")).toEqual([]);
});

test("a word can be taken back out", () => {
    addWord("me", "apixaban");
    expect(removeWord("me", "apixaban")).toEqual([]);
});

test("Forget my words empties one person's list", () => {
    addWord("me", "apixaban");
    forgetWords("me");
    expect(myWords("me")).toEqual([]);
});

test("signing out leaves nothing of this feature behind, for anybody", () => {
    setOn("e:DZIND148", true);
    addWord("e:DZIND148", "apixaban");
    addWord("c:41", "futtaim");
    window.localStorage.setItem("something.else", "kept");

    forgetEverything();

    expect(myWords("e:DZIND148")).toEqual([]);
    expect(myWords("c:41")).toEqual([]);
    expect(isOn("e:DZIND148")).toBe(false);
    // And it clears its own keys only.
    expect(window.localStorage.getItem("something.else")).toBe("kept");
    for (let i = 0; i < window.localStorage.length; i += 1) {
        expect(window.localStorage.key(i).startsWith(STORAGE_PREFIX)).toBe(false);
    }
});
