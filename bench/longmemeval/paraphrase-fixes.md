# Reworded questions: causes and candidate fixes (pre-registered)

Follows [paraphrase-preregistration.md](paraphrase-preregistration.md). There, the 8k ledger printed all evidence for 90.9% of the original questions and for 49.5% of the paraphrases (430 kept questions). With agent-written keyword sets (`queries`), the paraphrases came back to 87.7%. The auto-recall hook has no agent to write keyword sets, so this page asks what the search itself can do without breaking the design rules: no npm dependency, no LLM or embedding call when storing, one SQLite file.

Sections 1 and 2 were written and committed before any change to `src/`. Results go below the line at the end, without changing anything above it.

## 1. Step 0: why the evidence is missed (no LLM)

Script: [paraphrase-causes.mjs](paraphrase-causes.mjs), with the WordNet 3.0 reader [wordnet.mjs](wordnet.mjs) (bench only, WordNet data not in the repository). Per-question output: [results/paraphrase-causes.jsonl](results/paraphrase-causes.jsonl). The search is the one the hook makes today (v0.9.9 at feb19cc): focus ledger, limit 50, 8k.

With this code, the 8k ledger misses evidence for 43 of the 470 answerable original questions (9.1%) and for 204 of the 430 kept paraphrases (47.4%; the earlier run measured 49.5% with v0.9.7).

**How the paraphrases replaced the words that matched the evidence.** This is the main table. For each original search word that the evidence contains and the paraphrase lost, the script checks its relation to each word of the paraphrase, in this order:

- **c form:** a WordNet base or irregular form, or a derivation.
- **d number:** a digit vs a number word.
- **a synonym:** the two words share one of their 3 most frequent senses.
- **b broader/narrower:** up to 2 steps up or down from such a sense.
- **e other:** no relation to any paraphrase word. The word was described in other words ("laptop" → "portable computer") or dropped.

| Paraphrases | Replaced evidence words | c form | d number | a synonym | b broader/narrower | e other |
|---|---|---|---|---|---|---|
| missed @8k (204) | 797 | 3 (0.4%) | 1 (0.1%) | 79 (9.9%) | 197 (24.7%) | 517 (64.9%) |
| complete @8k (226) | 1,035 | 12 (1.2%) | 1 (0.1%) | 98 (9.5%) | 242 (23.4%) | 682 (65.9%) |

By question (204 missed), the first relation in the order c, d, a, b, e is: c 3, d 1, a 58, b 81, e 53, and no evidence word lost 8. 60 missed questions have at least one synonym replacement, and 117 have at least one broader or narrower one.

Examples:
- synonyms: play → drama, handbag → purse, coupon → voucher, thesis → dissertation, taxi → cab
- broader/narrower: shoes → sneakers, cousin → relative, parents → mother, denver → city, march → month
- other: degree, laptop, yarn, guitar, recipe, birthday

**Reading it.**
- **English word forms and numbers are not the problem.** The word index already folds plural and tense (porter), and only 4 of 797 replacements are form or number changes.
- **A thesaurus could reach about a third of the replaced words at most.** Synonyms are 10% and broader/narrower terms 25%. Many of the broader terms are categories that no table can expand ("denver → city", "march → month").
- **Two thirds are descriptions.** Only a reader that understands the question can bridge them, for example the agent writing `queries`.
- **Missed and complete paraphrases have the same mix.** A paraphrase misses when it loses *enough* evidence words, whatever the kind of replacement.

**Original questions that miss (43 of 470).** 33 of them already reach the answer session but do not print every evidence turn. The usual reasons are evidence spread over several turns or sessions, or the budget. A second check compares each missing question word with *all* evidence words. With the original questions, the relation counts are no higher than for an unrelated session of the same question (the control column of the script): synonym 10 vs 11, broader/narrower 22 vs 18. So the misses on the original wording are mostly not a vocabulary gap.

The same evidence-wide check on the paraphrases gives synonym 91 vs control 47, but broader/narrower 60 vs control 100. Broader and narrower WordNet relations match unrelated text about as often as the evidence. That is why the table above compares word pairs instead.

**Korean (no benchmark set exists, so a probe set was written for this).** Korean search folds particles (조사) and matches 2-letter pieces, but not other endings of a predicate. The probe set is [../korean-forms/probes.jsonl](../korean-forms/probes.jsonl): 30 queries whose predicate has another ending than the target sentence, plus 10 queries with the same form as a control. Every query also has one common noun that 40 filler sentences share. Today, only 1 of the 30 targets ranks first and 11 rank in the top 3 ([run.mjs](../korean-forms/run.mjs)). The noun finds the target, but the predicate adds nothing: "배포하기" does not match "배포했어요", and "고치기" does not match "고쳤습니다". When the predicate is the only content word, the target is not found at all: "배포하기", "설치하는", "고친" and "미룬" each returned nothing in a quick check. All 10 controls rank first.

## 2. Candidates, rules and pass criteria (fixed before any `src/` change)

Common rules:
- **Measurement:** no `src/` change while a measurement runs. Every number is from a real run, including unfavourable ones. A candidate that misses a criterion is not shipped; its result is still written here.
- **Primary retrieval metric:** evidence complete @8k (every answer turn printed), with an exact McNemar test on paired questions. It is measured on the 430 kept paraphrases (B) and on all 470 answerable original questions (A).
- **"Bank size":** every candidate below works on the query side only. The index and the stored data do not change, so the bank size cannot grow; this is checked by the schema version staying the same.

### K1. Korean predicate endings (query side, no data file)

Rules, applied to each Hangul search word after the particle is removed, in the passage search (the one the hook and `context_recall` use):
1. **하다/되다/시키다 predicates.** Endings are removed after the noun: 하기, 하는, 하던, 하고, 하면, 하며, 하지, 하게, 하자, 하여, 하려고, 하려, 한, 할, 함, 해, 해서, 해야, 해도, 했, 했던, 했다, 했고, 했어, 했지, 했는데, 했을, 합니다, 했습니다, 해요, 했어요, 되기, 되는, 되던, 되고, 되면, 된, 될, 됨, 돼, 돼서, 됐, 됐던, 됐다, 됐어, 되었, 되어, 시키기, 시키는, 시킨, 시킬, 시켰. The longest matching ending is removed, but only if at least 2 syllables remain. The word is then *replaced* by the noun ("배포하기" → "배포"). Every passage that matched the full word also matches the noun, so nothing found before is lost.
2. **Other predicates.** Endings removed: 기, 던, 고, 면, 며, 지, 게, 자, 기로, 기를, 는데, 니까, 려고, 려면, 었, 았, 었던, 았던. At least 2 syllables must remain. The stem is added, and so are its contracted forms when the last syllable has no final consonant: ㅣ→ㅕ (고치 → 고쳐, 고쳤), ㅜ→ㅝ (미루 → 미뤄, 미뤘), ㅗ→ㅘ, ㅡ→ㅓ (끄 → 꺼, 껐), and ㅏ/ㅓ/ㅐ/ㅔ + ㅆ (보내 → 보냈).
3. **Final ㄴ/ㄹ (고친, 미룬, 지운).** The final consonant is removed and rule 2's forms are added, but only when the word as written matches no passage in the bank (df = 0). The fallback keeps nouns that end in ㄴ/ㄹ ("토큰", "버전") unchanged in any bank that contains them.
4. At most 4 added words per search, after the search's own words, within the existing limit of search words.

**Pass criteria (all must hold):**
- probe set: the "ending" probes found in the top 3 rise from 11/30 to **at least 23/30**;
- probe set: the "same" controls stay at **10/10** ranked first;
- LongMemEval: the A (470) and B (430) 8k ledgers print **the same evidence ids** as without K1 (there is no Hangul in the set);
- `npm test` passes;
- the mean recall time on the probe bank grows by at most 1 ms.

### S1. English synonym table (WordNet, most frequent sense)

Data: `src/data/en-lexicon.txt`, built by [../../tools/build-en-lexicon.mjs](../../tools/build-en-lexicon.mjs) from WordNet 3.0. The WordNet license allows redistribution, and the notice is kept at the top of the file. The builder's rules are written at the top of the script and fixed. Each entry is a common headword (tagged in SemCor, not a plural of another noun) with up to 6 words from its most frequent sense. A word counts only if that sense is also among its own 3 most frequent senses. The dry build has 8,749 headwords, 19,355 words and 242 KB.

Recall side, in `recall()` (hook and `context_recall` alike):
1. For each English search word of the query (letters only, 3+ letters, not a stopword), look up the word itself. If it is not there, look up base forms in this order: -ies→-y, -es→'', -s→'', -ed→'', -ed→-e, -ing→'', -ing→-e, and a doubled final consonant removed (running → run).
2. Take up to 3 related words per search word, in table order, and skip words that are already search words. Stop at 16 words in total, in the order of the query words.
3. If any word was found, run one extra search with them, joined by spaces. It is fused with the same rank fusion and weight as the existing alias search: the question itself counts twice, the extra search once.
4. On by default. It can be turned off with `"synonyms": false` under `recall` in `config.json`.

### S2. S1 plus one step broader and narrower

The same, but the table also has, for the most frequent sense, the words of its direct hypernyms, and of its direct hyponyms when there are at most 8 ([build-en-lexicon.mjs](../../tools/build-en-lexicon.mjs) `--related`). Same frequent-sense test and the same cap of 6 words per entry. The dry build has 12,679 headwords, 44,361 words and 491 KB.

**Pass criteria for S1 and for S2 (each against the code without them, all must hold):**
- B complete @8k rises by **at least 5.0 points**;
- A complete @8k on 470 falls by **at most 0.5 points**;
- `bench/perf/scale.mjs` at 10k and 50k messages: the median and p95 of "recall + 8k ledger" are each **at most 1.5 times** the value without the table;
- the data file is **at most 600 KB**.

If both pass, S2 ships only if its B gain is more than 1.0 point above S1's; otherwise S1 ships, because it is smaller and less noisy.

**Also reported, with no decision attached:**
- entered @8k, and both metrics @16k;
- `Aq` and `Bq` (the first-call keyword sets of [first-queries-s.jsonl](results/first-queries-s.jsonl)) with and without the table, to show whether the table matters when the agent already sends `queries`;
- B on the 156 paraphrases that share no word with the evidence.

### N1. One line in the first-prompt hook block

When the hook attaches a ledger on the first prompt, this line goes last, inside `</memory hits>`:

> `This ledger came from a word search, not a meaning search. If it does not show what the message asks about, call context_recall with 2-3 alternative keyword sets in queries (synonyms, broader or narrower terms, concrete names) before answering.`

This is the hook output area that another branch is changing (split into parts, `--part`). If N1 passes, this overlap is noted in the report.

**LLM-free guard:**
- the hook's evidence complete rate on the 470 original questions (the `hook` condition of [evidence-loss.mjs](evidence-loss.mjs)) falls by **at most 0.5 points**, because the line uses some of the 9,500-character cap.

**LLM test**, only if the guard passes:
- Settings: `run.mjs --mode auto --hook --guide --auto-budget 8000`, Haiku 5.5 answers and Sonnet 5.5 judges. This is the setting of the v0.9.9 baseline runs `results/v0.9.9/s500-hook8k-guide-r1/r2`. Since then, `src/` and `bin/` changed only in comments.
- **Paraphrases (430):** one run with N1 and one without, paired.
- **Original 500:** one run with N1, compared with r1 and r2.
- Ships if both hold:
  - paraphrase accuracy rises with exact McNemar **p < 0.05**;
  - S500 accuracy falls by **at most 1.0 point** against the mean of r1 and r2.
- Also reported: the share of questions where the model called a tool (`answer_turns > 1`), with and without N1.

### Step 2 for a retrieval candidate that passes (S1 or S2)

- **Paraphrases (430):** the same paired setting with and without the table.
- **Original 500:** one run with the table, compared with r1 and r2.
- Kept only if S500 accuracy falls by **at most 1.0 point** against the mean of r1 and r2. The paraphrase result is reported as measured, with exact McNemar.
- **K1** changes nothing in this English set (by its third criterion), so it needs no LLM run here.

### Dry runs

Before the full runs, each script runs on the first 10 questions to check the procedure. A procedural fix found there (not a change of rule or threshold) is written in the results with the reason, as in the earlier pre-registration.

---

## Results

### K1, S1, S2: retrieval (2026-12-18)

Script: [paraphrase-fixes-retrieval.mjs](paraphrase-fixes-retrieval.mjs). Per-question results: [results/paraphrase-fixes-retrieval.jsonl](results/paraphrase-fixes-retrieval.jsonl). Each candidate was turned on by a `recall` option on the same code, so `base` is the search before this change.

**Evidence complete @8k (primary).**

| Set | base | K1 | S1 | S2 |
|---|---|---|---|---|
| A, all answerable (470) | 90.9% | 90.9% (0 lost / 0 won) | **88.9%** (−1.9 pt; 11 / 2, p = 0.022) | **89.1%** (−1.7 pt; 14 / 6, p = 0.12) |
| B, paraphrases (430) | 52.6% | 52.6% | 54.2% (+1.6 pt; 20 / 27, p = 0.38) | 53.3% (+0.7 pt; 27 / 30, p = 0.79) |

**Secondary.**

| Set and metric | base | S1 | S2 |
|---|---|---|---|
| A entered @8k (470) | 97.9% | 97.0% | 96.2% (8 / 0, p = 0.008) |
| A complete @16k (470) | 95.1% | 94.5% | 94.9% |
| B complete @16k | 66.5% | **71.6%** (+5.1 pt; 15 / 37, p = 0.003) | **72.1%** (+5.6 pt; 14 / 38, p = 0.001) |
| B entered @16k | 86.7% | 89.5% | 91.4% |
| B with no word shared with the evidence (156), complete @8k | 37.8% | 47.4% (+9.6 pt) | 46.2% |
| B, same, complete @16k | 48.7% | 61.5% | 60.9% |
| Aq (original + first-call keyword sets), complete @8k | 95.3% | 95.6% | 94.7% |
| Bq (paraphrase + first-call keyword sets), complete @8k | 90.7% | 88.6% (−2.1 pt) | 89.5% |
| recall ms, A, median / p95 | 11.8 / 26.2 | 14.4 / 34.8 | 18.4 / 39.3 |
| mean ledger tokens, B @8k | 7,754 | 7,797 | 7,807 |

**Decisions, by the rules in section 2:**
- **S1 fails.** B gains +1.6 points, below the +5.0 bar, and A loses 1.9 points, beyond the −0.5 floor. Not shipped.
- **S2 fails** for the same two reasons (+0.7 and −1.7). Not shipped.
- The latency test (`scale.mjs`) was not run, because both failed on retrieval.
- The synonym code stays in `src/lexicon.mjs` as an option that runs only when a bench passes a table (`recall({ lexicon })`), so this result can be reproduced. No table is shipped, and the default path does not change.

**Why the synonym search costs evidence at 8k.** It adds one more ranked list to the fusion. Its top passages share a synonym with the question but are often from the wrong session, and at 8k they take the place of answer turns that the question's own words had found. At 16k there is room for both, and B gains 5 points. The thesaurus also does not help when the agent already sends `queries` (Bq −2.1 points): the agent's sets name the same things better.

**K1 on this English set:** every A and B ledger, at 8k and 16k, printed the same evidence ids with and without K1. Recall time did not change (median 11.4 vs 11.8 ms).

**K1 on the Korean probe set** ([../korean-forms/run.mjs](../korean-forms/run.mjs), results in [../korean-forms/results-k1.jsonl](../korean-forms/results-k1.jsonl)):

| | top 1 | top 3 | top 10 |
|---|---|---|---|
| "ending" probes (30), before | 1 | 11 | 30 |
| "ending" probes (30), K1 | **21** | **26** | 30 |
| "same" controls (10), before and K1 | 10 | 10 | 10 |

- Mean recall time on the probe bank, measured as 20 passes after a warm-up, twice: 2.11 and 2.39 ms without K1, 2.32 and 1.95 ms with K1.
- Procedural fix: the first timing included the first call's one-time costs. The runner now times 20 passes after a warm-up, and its `--korean-forms off` option turns K1 off on the same code. The rule and the thresholds did not change.
- `npm test`: all pass.
- **K1 passes all five criteria and ships.**

Misses after K1:
- **n15 "빼기":** the stem has one syllable, and rule 2 needs two.
- **h02 "설치하는", h10 "비활성화하는", h11 "생성되는":** an interaction that the rules did not foresee. The particle step runs first and removes "는" as if it were the topic particle, which leaves "설치하", "비활성화하" and "생성되". Rule 1 has no bare "하" or "되" ending, so nothing more happens. This is handled by the addendum below, which is pre-registered separately.

### Addendum K1b (pre-registered 2026-12-18, before the change)

Add the bare endings **하** and **되** to rule 1's list. They are what remains of "하는"/"되는" after the particle step. The other conditions stay the same: the longest ending is removed and at least 2 syllables must remain.

Pass criteria:
- probe set "ending" @3 ≥ 26/30, the K1 level, with no probe that K1 found @3 lost;
- "same" controls 10/10 ranked first;
- the A and B ledgers identical to base (as for K1);
- `npm test` passes.

Risk to watch: a noun that ends in 하 or 되 and has 3 or more syllables would be cut. Examples are "이하", "상하" and "폐하", but these have 2 syllables, so their 1-syllable remainder is not allowed. An example with 3 syllables would be "무조건하", which is rare.

### K1b: result (2026-12-18)

| | top 1 | top 3 | top 10 |
|---|---|---|---|
| "ending" probes (30), K1 | 21 | 26 | 30 |
| "ending" probes (30), K1 + K1b | **25** | **29** | 30 |
| "same" controls (10) | 10 | 10 | 10 |

- No probe that K1 found @3 was lost. The one remaining miss is n15 "빼기", whose stem has one syllable.
- Results: [../korean-forms/results-k1b.jsonl](../korean-forms/results-k1b.jsonl).
- The LongMemEval ledgers are identical by construction. The Korean rule runs only when a search word contains Hangul, and none of the 500 questions, the 430 paraphrases or the keyword sets contains any (checked).
- `npm test` passes.
- **K1b passes and ships with K1.**

**Scope note (K1).** Section 2 calls the passage search "the one the hook and `context_recall` use". That holds for the hook. `context_recall` uses it only when `config.json` sets `"ledger": "focus"`, which is the recommended setting; with no `config.json` the tool uses the older event search, which K1 does not change. State items are not changed either.

### N1: LLM-free guard (2026-12-18)

The hook condition of [evidence-loss.mjs](evidence-loss.mjs) was run on the 470 answerable questions with the base code and with N1 (a separate checkout of the base commit with only the line added).

| | Evidence complete in the hook output | Mean characters |
|---|---|---|
| base | 380 / 470 (80.9%) | 8,803 |
| N1 | 380 / 470 (80.9%), 2 lost and 2 won | 8,946 |

The guard (a fall of at most 0.5 points) holds, so the LLM test runs. Per-question output with N1: [results/paraphrase-fixes/evidence-loss-hook-n1.jsonl](results/paraphrase-fixes/evidence-loss-hook-n1.jsonl). The base output is the same as the v0.9.9 hook numbers in the README (380 of 470).

### Paraphrases through the hook, base (2026-12-18)

The run was `run.mjs --paraphrase results/paraphrase-s.jsonl --mode auto --hook --guide --auto-budget 8000` on the base code, with Haiku 5.5 answering and Sonnet 5.5 judging. File: [results/paraphrase-fixes/para430-hook8k-guide-base-haiku-5-5.jsonl](results/paraphrase-fixes/para430-hook8k-guide-base-haiku-5-5.jsonl).

| 430 kept questions | Correct | Tool called (`answer_turns > 1`) | Hook printed all evidence |
|---|---|---|---|
| original wording, v0.9.9 r1 / r2 | 84.9% / 85.8% | 24.7% / 24.7% | — |
| paraphrase, base | **63.5%** | **67.7%** | 154 (35.8%) |

With the guide, the model already searches again on two thirds of the reworded questions. The 21-point gap is what remains after that.

### N1: LLM test (2026-12-18)

The runs used the same settings as the baseline, from the separate N1 checkout. Comparison script: [paraphrase-fixes-report.mjs](paraphrase-fixes-report.mjs). Files: [para430 N1](results/paraphrase-fixes/para430-hook8k-guide-n1-haiku-5-5.jsonl) and [S500 N1](results/paraphrase-fixes/s500-hook8k-guide-n1-haiku-5-5.jsonl).

| Run | Correct | Tool called | Mean turns |
|---|---|---|---|
| paraphrases (430), base | 63.5% | 67.7% | 2.03 |
| paraphrases (430), N1 | 62.3% | 68.4% | 2.14 |
| original S500, v0.9.9 r1 / r2 | 84.0% / 85.2% | 30.0% / 29.8% | 1.38 / 1.41 |
| original S500, N1 | **82.6%** | 31.2% | 1.41 |

- **Paraphrases:**
  - 48 questions were right only in base and 43 only with N1 (exact McNemar p = 0.68);
  - the criterion (a rise with p < 0.05) fails.
- **Original S500:**
  - 82.6% against the r1/r2 mean of 84.6%, a fall of 2.0 points;
  - the floor (−1.0) fails;
  - paired: r1 21 vs 14 (p = 0.31), r2 26 vs 13 (p = 0.053).
- **The line hardly changes what the model does.** The share of questions with a tool call rose by 0.7 points on the paraphrases and by about 1.3 points on the original questions. With `--guide`, the model already searches again on two thirds of the reworded questions. The line adds nothing measurable to that.
- **N1 fails and is not shipped.** The hook output does not change, so there is no overlap with the branch that splits the hook output.

## Summary

| Candidate | Result | Shipped |
|---|---|---|
| K1 + K1b, Korean predicate endings (query side) | probes @3 11 → 29 of 30; English ledgers identical; time unchanged | **yes** |
| S1, WordNet synonyms | paraphrases +1.6, original −1.9 points (8k) | no |
| S2, S1 + one step broader/narrower | paraphrases +0.7, original −1.7 points (8k) | no |
| N1, one hint line in the hook | paraphrases −1.2 (p = 0.68), original −2.0 points | no |

What the measurements leave open:
- **Rules for the reader.** Two thirds of the lost evidence words were replaced by descriptions. Only a reader that understands the question can bridge them, and the agent already does this through `queries`.
- **Optional features outside the design rules** (not tested here):
  - an embedding index computed when storing;
  - a local model that rewrites the hook's query into keyword sets before the search.

  Both would break "no LLM or embedding call when storing" (the second only at query time, but it would need a model in the hook).
- **The thesaurus helped at 16k (+5 points) and on paraphrases that share no word with the evidence (+9.6 points).** A variant that adds synonyms only when the question's own search is weak could be tested. But the earlier signal test found no runtime signal that separates weak searches on paraphrases (AUC 0.48), so such a variant would first need a better signal.
