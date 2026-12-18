# Pre-registration: an advice rule for preference questions

Written and committed before the full run. Results will be added below the line, without changing anything above it.

## Why preference questions fail (no LLM, measured before this file)

Single-session preference (30 of the 500 S questions) is the weakest type: 60–63% on the hook path (v0.9.9, two runs), 70–77% with the 8k and 16k ledgers (v0.9.7, three runs each), 77–83% with the whole history in the prompt. Its gold answer is a rubric ("The user would prefer responses that …"), so the evidence-loss stage (c) "gold answer cut" cannot be tested; whether a turn is shown is tested instead.

**Is the evidence in what the model reads?** [preference-loss.mjs](preference-loss.mjs) reruns the hook on each question and checks every evidence turn. The rerun printed the same number of characters as the measured v0.9.9 runs on all 30 questions. [evidence-loss.mjs](evidence-loss.mjs) gives the same check for the 8k and 16k ledgers.

| Path | Wrong answers | Evidence session not printed | Session printed, evidence turn not | Evidence turn printed but under 80% of it | Every evidence turn printed |
|---|---:|---:|---:|---:|---:|
| Hook v0.9.9, run 1 | 11 | 4 | 2 | 0 | 5 |
| Hook v0.9.9, run 2 | 12 | 5 | 1 | 0 | 6 |
| 8k ledger v0.9.7, three runs | 23 | 3 | – (whole sessions are printed) | 0 | 20 |
| 16k ledger v0.9.7, three runs | 29 | 0 | – | 0 | 29 |

- Evidence turns are short user messages (116–354 characters), so none was clipped.
- On the hook path, the 5 questions whose evidence session was not printed all had it among the recall candidates, at ranks 1, 5, 7, 11 and 21 of 33–41. The hook printed 3–4 sessions for them within its 9,500 characters. The questions use general words ("tips", "suggest", "this weekend"). For one of them (d24813b1), the evidence session is rank 1 for the whole question, but the hook drops the leading "I'm thinking of" as a template (earlier user messages start the same way), and with the shorter query it is rank 5 of 31. This is a packing limit of the hook output, which another branch is changing (splitting the hook output); it is not changed here.
- **With the 16k ledger, every wrong answer had all its evidence in front of the model.** The failures are in the answer.

**What the wrong answers did (hand reading of the 29 wrong 16k answers).**

| Kind | Answers | Questions |
|---|---:|---|
| Declined or deferred: "I don't have a record of your Miami trip / your battery trouble / your reunion / where you live, so I can't …", then little or no tailored suggestion | 12 | 0edc2aef ×3, d6233ab6 ×3, 35a27287 ×3, 09d032c9 ×2, 75f70248 ×1 |
| Used the memory, but built on other interests or missed the detail the rubric names (other-session hobbies for "evening activities", a different theme park focus, no mention of the bar from the earlier Denver story) | 17 | 195a1a1b ×3, a89d7624 ×3, fca70973 ×3, 75832dbd ×2, b6025781 ×2, 57f827a0, 0a34ad58, 6b7dfb22, b0479f84 |
| Generic advice without the memory | 0 | |

The declines follow the second line of the answer rules ("If the question asks about a person, item or activity that never appears (only a similar one does), say the information is not there"): a request for a Miami hotel is read as a question about a Miami trip that never appears. The whole-history runs got 0edc2aef wrong in both runs with the same rules.

## Change under test

`run.mjs --advice-rule` replaces the advice line of `--guide`:

- Before: `For advice, suggestions or recommendations, tailor the answer to what the sessions tell you about the user (preferences, past experiences, things they own or already tried). Do not answer generically, and do not ask for details you already have.`
- After: `For advice, suggestions or recommendations, always give concrete suggestions, even when the sessions never mention the exact trip, event or item the question names: the "not there" rule above is for questions that ask for a fact. Build the suggestions on what the sessions tell you about the user that bears on this request (preferences, past experiences, things they own or already tried, plans they mentioned), say which of those you used, and leave out interests that are unrelated to it. Do not answer generically, and do not ask for details you already have.`

The wording was written from the wrong answers of this benchmark, so it can overfit. That is why the decision uses all 500 questions and not only the 30 it targets.

## Runs

- `node bench/longmemeval/run.mjs --data longmemeval_s_cleaned.json --out <dir> --mode auto --hook --auto-budget 8000 --guide --advice-rule --n 500 --model claude-haiku-5-5`, two runs (r1, r2). Judge Sonnet 5.5 (default). Subscription CLI, no API key.
- Baseline: the two v0.9.9 hook runs ([r1](results/v0.9.9/s500-hook8k-guide-r1-haiku-5-5.jsonl), [r2](results/v0.9.9/s500-hook8k-guide-r2-haiku-5-5.jsonl)), same command without `--advice-rule`. The ledger code is unchanged since those runs (the schema upgrade change does not touch the hook output); `auto_chars` of every question will be compared with the baseline and mismatches reported. Pairs: new r1 with baseline r1, new r2 with baseline r2.
- Dry run before this file: 3 questions (0edc2aef, 09d032c9, e47becba) with `--advice-rule`, to check the flag and the result rows. Two of three were right; 09d032c9 still declined and gave general tips. These three answers are not part of the result.

## Decision (fixed before the run)

The rule is adopted (made the default of `--guide` and written into `skills/agent-longterm-context/SKILL.md`) only if **all** hold:

1. **Preference improves.** Over the 60 preference pairs (30 questions × 2 runs), wrong→right exceeds right→wrong and the exact McNemar test gives p < 0.05.
2. **Nothing else gets worse overall.** Over the 940 pairs of the other 470 questions, right→wrong minus wrong→right is at most 5, and the exact McNemar test does not show a significant loss (p ≥ 0.05 when right→wrong exceeds wrong→right).
3. **No other type falls by more than 5 points** (pooled over the two runs), abstention questions included.

Otherwise the rule is not adopted and the runs are reported as measured. Either way the per-type table, both runs, and the McNemar counts are published.

---

## Results (2026-12-18)

**Decision: not adopted.** `--guide` and the skill keep the old advice line.

Two runs with `--advice-rule`, paired with the v0.9.9 hook runs of 2026-12-17 ([advice r1](results/v0.9.9/s500-hook8k-guide-advice-r1-haiku-5-5.jsonl), [advice r2](results/v0.9.9/s500-hook8k-guide-advice-r2-haiku-5-5.jsonl)). The hook output had the same length as in the baseline on every non-abstention pair. Computed with [advice-rule-report.mjs](advice-rule-report.mjs).

| Run | Baseline (2026-12-17) | With the rule | wrong→right | right→wrong | exact McNemar p |
|---|---:|---:|---:|---:|---:|
| 1 | 84.0% | 81.8% | 10 | 21 | 0.071 |
| 2 | 85.2% | 80.6% | 14 | 37 | 0.0018 |

| Type (both runs) | Pairs | Baseline | With the rule | Change | wrong→right | right→wrong |
|---|---:|---:|---:|---:|---:|---:|
| abstention | 60 | 91.7% | 81.7% | −10.0 | 0 | 6 |
| knowledge-update | 144 | 98.6% | 97.9% | −0.7 | 1 | 2 |
| multi-session | 242 | 67.8% | 63.2% | −4.5 | 7 | 18 |
| single-session-assistant | 112 | 100.0% | 98.2% | −1.8 | 0 | 2 |
| **single-session-preference** | 60 | 61.7% | 66.7% | **+5.0** | 10 | 7 |
| single-session-user | 128 | 94.5% | 93.0% | −1.6 | 2 | 4 |
| temporal-reasoning | 254 | 84.6% | 78.7% | −5.9 | 4 | 19 |

1. Preference: 10 wrong→right, 7 right→wrong, p = 0.63. **Not met.**
2. The other 940 pairs: 14 wrong→right, 51 right→wrong, p = 4.5×10⁻⁶. **Not met.**
3. Types down more than 5 points: abstention, temporal reasoning. **Not met.**

**Same-day control (added after the decision, not pre-registered).** The losses outside preference were large for a one-line change about advice, so the unchanged command (no `--advice-rule`) was run once more on 2026-12-18 ([r3](results/v0.9.9/s500-hook8k-guide-r3-haiku-5-5.jsonl)). It scored **80.6%**, against 84.0% for run 1 the day before (15 wrong→right, 32 right→wrong, p = 0.019), with the same hook output. So most of the drop above is day-to-day variation of the answer or judge model, not the rule. Against this same-day control:

| | Control r3 | Rule r1 | Rule r2 |
|---|---:|---:|---:|
| All 500 | 80.6% | 81.8% (25 / 19, p = 0.45) | 80.6% (28 / 28, p = 1.0) |
| Preference (30) | 56.7% | 66.7% (5 / 2, p = 0.45) | 66.7% |

(wrong→right / right→wrong against the control.) The rule is neutral overall against the same-day run and gains 3 preference questions per run, which 30 questions cannot separate from noise. It did not remove the declines it was written for: 18 of the 60 preference answers with the rule still open with "I don't have a record …" or similar, against 15 of 60 in the baseline.

**Correction to the text above the line.** The 8k and 16k ledgers scored 63–77% on preference, not 70–77% (the third 16k run had 19 of 30).

**Also checked, not changed: the template prefix in the hook query.** The hook drops a leading phrase that three earlier user messages start with (d24813b1 above). Rerunning the evidence trace on all 470 answerable questions with the hook query left whole (a patched copy, not committed): 42 queries changed, the evidence was complete on 380 questions either way, one question gained its evidence (d24813b1) and one lost it (d6233ab6, "I've been feeling nostalgic …"). No change is made.
