# Template-line folding: reworded rule copies in notes

Compaction summaries (notes) repeat the standing rules of a project, and each new summary rewords them a little: particles, word order, punctuation, a word added. Until 0.9.7 the recall ledger folded only lines that repeat **exactly** (five or more words, in three or more of the latest 400 notes). Reworded copies stayed, used ledger space, and let a long summary be recalled for the words of its rule copy (CHANGELOG 0.9.4, "Not solved").

0.9.9 also folds **near-duplicate** note lines. [run.mjs](run.mjs) measures how many rule copies fold, how many other lines fold by mistake, and what the recall ledger shows before and after. No LLM is used.

## Method (src/near-dup.mjs)

- A line is normalized to lower case with everything except letters and digits removed. Digits are kept: with digits treated as equal, lines that share a skeleton but differ in content ("ts=… ticket PROJ-12 done") were grouped in the author's bank.
- Two lines are compared by the Jaccard similarity of their character 3-grams. MinHash signatures (24 values, 8 bands of 3) select the pairs to compare, so not every pair is compared.
- Lines of 25 or more characters and 6 or more words in the latest 400 notes are linked when the similarity is 0.7 or more. A linked group that occurs in 3 or more different notes is a template. A line of a later note is folded when it is 0.7 or more similar to a line of such a group.
- Only notes use this. User messages still fold only exact repeats: a user asking for similar things several times is not a template.

## Synthetic bank (`synth`)

40 sessions. Each has four user messages, four agent replies and one compaction note: 50 content lines and 8 rule lines. Each rule line is a random variant of one of 8 rules (3 to 5 slots with 2 to 4 wordings each). The rule copies are 10.5% of the note characters. Content lines combine a topic with one of 10 reasons and one of 10 actions, so lines that differ only in topic and file name occur across sessions. 120 queries (3 per session) contain words of the rules and of the session topic.

| Seed | Rule-copy lines folded, 0.9.7 → 0.9.9 (of 320) | Content lines folded (of 2,040) |
|---|---|---|
| 1 | 159 → 281 | 0 → 0 |
| 2 | 156 → 285 | 0 → 4 |
| 3 | 158 → 285 | 0 → 0 |

Recall ledger, mean per query, 0.9.7 → 0.9.9:

| Seed 1 | Raw lines | Note lines | Note lines showing rule text | Rule-copy characters shown | Sessions | Answer session shown |
|---|---|---|---|---|---|---|
| `session` ledger, 4,000 tokens | 77.17 → 78.73 | 3.02 → 3.53 | 1.43 → 1.82 | 169 → 84 | 14.71 → 15.03 | 120 → 120 |
| `session` ledger, 2,000 tokens | 36.06 → 35.06 | 1.10 → 1.52 | 0.53 → 0.90 | 54 → 42 | 6.92 → 6.53 | 113 → 113 |
| `focus` ledger, 2,300 tokens | 43.93 → 44.58 | 2.08 → 2.90 | 1.95 → 2.52 | 134 → 97 | 7.06 → 7.00 | 120 → 120 |

Seeds 2 and 3 give the same picture ([results/](results/)). Over the three seeds and three ledgers, rule-copy characters shown fell by 13% to 53%. More notes were shown, each with a shorter excerpt, and many of those excerpts still hold one of the rule lines that did not fold (11 to 12%), so the number of note lines showing rule text went up. The answer session was shown as often as before.

## False positives

| Data | User lines folded | Note lines folded |
|---|---|---|
| LongMemEval-S, 470 banks (`lme`) | 683 of 180,760 (0.378%), 0.9.7 and 0.9.9 alike | (no notes) |
| Author's Claude Code transcripts, 628 files, one bank (`bank`) | 80,833 of 155,271, 0.9.7 and 0.9.9 alike | 748 → 1,016 of 12,313 (6.1% → 8.3%) |

- User lines are unchanged by construction. The 0.378% on LongMemEval are exact repeats folded since 0.9.4 (that data has no templates, so these are false positives of the older rule). The author's bank folds half of the user lines because its prompts carry long relay headers.
- In the author's bank 268 more note lines fold (1,016 against 748), all of them through near-duplicate matching (re-measured on 2026-12-18). In a systematic sample of 60 of those (read by the author; the bank is private), 51 were standing rules, tool lists or boilerplate copied from summary to summary, 1 was a session description repeated across summaries, 6 were copies of the same user quote in several summaries (the quote itself is a user message and still folds only if repeated exactly), and 2 were specific items with a shared skeleton (a numbered request line, a "last action" line). An earlier trial with threshold 0.6 folded 410 lines, and about 8 to 10% of its sample were specific items.
- Inside the synthetic bank, 4 of 2,040 content lines folded with seed 2 (lines that differ only in topic).

## Cost

Building the index takes about 0.3 to 0.4 s for the 94 notes (12,313 lines) of the author's bank (Node 24.24.0). Fold results are now cached per text, because the hook re-renders the ledger up to nine times to fit its character cap. With the cache, five prompts × three runs of `alc auto-recall` on that bank took 2,216 ms on average with 0.9.7 and 2,173 ms with 0.9.9.

## Limits

- 0.7 misses 11 to 12% of the synthetic rule copies (short lines with several reworded slots).
- A note line that keeps the skeleton of lines in three other notes and changes a few words folds even when those words are the content. That was 2 of 60 sampled lines in the author's bank.
- The synthetic bank is one generator; the false-positive sample is one person's bank.

## Run it

```sh
node bench/template-fold/run.mjs synth --seed 1 --json out.json
node bench/template-fold/run.mjs lme --cache <dir>     # banks kept by ../longmemeval/evidence-loss.mjs --cache <dir>
node bench/template-fold/run.mjs bank --file <bank.db> # e.g. a bank made with `alc import-transcript`; --show 20 prints folded lines (do not publish)
```
