30 sessions, 300 questions per condition (30 first, 270 later)

| Condition | All [95% CI] | First | Later [95% CI] | Median input tokens (later) | Cost |
|---|---|---|---|---|---|
| none | 0.0% [0.0, 0.0] | 0.0% | 0.0% [0.0, 0.0] | 1,076 | $5.49 |
| hindsight | 66.7% [62.0, 71.7] | 80.0% | 65.2% [60.0, 70.7] | 22,671 | $6.98 |
| every | 79.7% [75.0, 84.3] | 80.0% | 79.6% [75.2, 83.7] | 80,070 | $12.30 |
| later2k | 71.7% [67.0, 76.3] | 83.3% | 70.4% [65.2, 75.6] | 30,568 | $6.49 |
| later8k | 75.7% [70.7, 80.7] | 86.7% | 74.4% [69.6, 79.3] | 43,861 | $7.10 |
| later8kr | 78.7% [74.3, 83.3] | 86.7% | 77.8% [73.0, 82.6] | 45,026 | $7.26 |

Later turns by what the hook attached:

| Condition | Attached | n | Accuracy | Same questions under every | Model searched |
|---|---|---|---|---|---|
| none | none | 270 | 0.0% | 79.6% | 0 |
| hindsight | none | 270 | 65.2% | 79.6% | 97 |
| every | hits | 270 | 79.6% | 79.6% | 1 |
| later2k | later-hits | 101 | 85.1% | 87.1% | 1 |
| later2k | reminder | 169 | 61.5% | 75.1% | 40 |
| later8k | later-hits | 73 | 87.7% | 89.0% | 0 |
| later8k | reminder | 197 | 69.5% | 76.1% | 23 |
| later8kr | later-hits | 73 | 89.0% | 89.0% | 0 |
| later8kr | reminder | 197 | 73.6% | 76.1% | 49 |

Paired McNemar, all questions (A only right / B only right, exact p, Holm-adjusted p):

| A | B | A only | B only | p | p (Holm) |
|---|---|---|---|---|---|
| none | hindsight | 0 | 200 | 0.0000 | 0.0000 |
| none | every | 0 | 239 | 0.0000 | 0.0000 |
| none | later2k | 0 | 215 | 0.0000 | 0.0000 |
| none | later8k | 0 | 227 | 0.0000 | 0.0000 |
| none | later8kr | 0 | 236 | 0.0000 | 0.0000 |
| hindsight | every | 23 | 62 | 0.0000 | 0.0003 |
| hindsight | later2k | 42 | 57 | 0.1591 | 0.4488 |
| hindsight | later8k | 27 | 54 | 0.0036 | 0.0216 |
| hindsight | later8kr | 23 | 59 | 0.0001 | 0.0008 |
| every | later2k | 36 | 12 | 0.0007 | 0.0057 |
| every | later8k | 27 | 15 | 0.0884 | 0.4035 |
| every | later8kr | 20 | 17 | 0.7428 | 0.7428 |
| later2k | later8k | 14 | 26 | 0.0807 | 0.4035 |
| later2k | later8kr | 10 | 31 | 0.0015 | 0.0102 |
| later8k | later8kr | 11 | 20 | 0.1496 | 0.4488 |

Paired McNemar, later turns (A only right / B only right, exact p, Holm-adjusted p):

| A | B | A only | B only | p | p (Holm) |
|---|---|---|---|---|---|
| none | hindsight | 0 | 176 | 0.0000 | 0.0000 |
| none | every | 0 | 215 | 0.0000 | 0.0000 |
| none | later2k | 0 | 190 | 0.0000 | 0.0000 |
| none | later8k | 0 | 201 | 0.0000 | 0.0000 |
| none | later8kr | 0 | 210 | 0.0000 | 0.0000 |
| hindsight | every | 18 | 57 | 0.0000 | 0.0001 |
| hindsight | later2k | 38 | 52 | 0.1702 | 0.4488 |
| hindsight | later8k | 24 | 49 | 0.0046 | 0.0278 |
| hindsight | later8kr | 20 | 54 | 0.0001 | 0.0009 |
| every | later2k | 36 | 11 | 0.0003 | 0.0028 |
| every | later8k | 27 | 13 | 0.0385 | 0.1924 |
| every | later8kr | 20 | 15 | 0.4996 | 0.4996 |
| later2k | later8k | 14 | 25 | 0.1081 | 0.4325 |
| later2k | later8kr | 10 | 30 | 0.0022 | 0.0156 |
| later8k | later8kr | 11 | 20 | 0.1496 | 0.4488 |

By LoCoMo category (1 multi-hop, 2 temporal, 3 open-domain, 4 single-hop):

| Category | n | none | hindsight | every | later2k | later8k | later8kr |
|---|---|---|---|---|---|---|---|
| 1 | 51 | 0.0% | 60.8% | 49.0% | 31.4% | 39.2% | 49.0% |
| 2 | 60 | 0.0% | 71.7% | 81.7% | 71.7% | 81.7% | 76.7% |
| 3 | 14 | 0.0% | 42.9% | 50.0% | 57.1% | 57.1% | 50.0% |
| 4 | 175 | 0.0% | 68.6% | 90.3% | 84.6% | 85.7% | 90.3% |
