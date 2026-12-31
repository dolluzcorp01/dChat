Hunspell word lists for the dChat typo fixer.

WHERE THEY CAME FROM
  en-us  dictionary-en 4.0.0 on npm (en_US)
  en-gb  dictionary-en-gb 3.0.0 on npm (en_GB-ise)
Both are SCOWL, built by Kevin Atkinson and packaged by Titus Wormer.

THE LICENCE IS MIT AND BSD, and the full text of each is in the
LICENSE.txt beside the list it covers. SCOWL also draws on Ispell and on
Princeton's WordNet, whose terms are included in those files. Keeping the
licence beside the list is the condition of using them, which is why
these files are committed rather than fetched at build time.

WHY THEY ARE SERVED FROM OUR OWN BUILD
A word list on somebody else's CDN would tell that somebody each time
dChat was opened. These are ours, fetched from our own origin, and the
checking happens in the browser. Nothing anybody types is sent anywhere.

WHAT READS THEM
src/chat/autocorrect/dictionary.js, and only once the switch in My
profile is on. Nobody who leaves it off ever downloads them.

DO NOT EDIT THEM BY HAND. To add a word, use My words on the My profile
screen, which keeps it in that person's own browser.
