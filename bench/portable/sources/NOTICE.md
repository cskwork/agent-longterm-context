# Public fixture sources

The engineering snapshot uses short issue titles, PR titles, merge timestamps, merge commit IDs and changed implementation paths from the Pallets projects. Each case identifies a specific issue and a GitHub closing PR. The evidence for a case is available at `https://github.com/<repo>/issues/<issue>`, `https://github.com/<repo>/pull/<pr>/files` and the recorded merge commit. The source metadata is frozen because maintainers can edit titles and issue links after a merge. Use `collect-engineering.py` with Python 3 and an authenticated GitHub CLI to recollect from GitHub. Network access is only needed when rebuilding data.

- Click is distributed under the BSD 3-Clause License. [Repository](https://github.com/pallets/click) · [License](click-LICENSE.txt)
- Flask is distributed under the BSD 3-Clause License. [Repository](https://github.com/pallets/flask) · [License](flask-LICENSE.txt)

LongMemEval-S is attributed to Di Wu and the LongMemEval authors. The cleaned dataset declares the MIT license. The bundled subset retains the full conversation histories of the 48 selected questions. Session aliases are neutral, and the answer-turn labels are kept outside stored events. `build-lme.mjs` verifies the SHA-256 of the full pinned download before regenerating the subset. [Dataset revision](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/tree/98d7416c24c778c2fee6e6f3006e7a073259d48f) · [Authors' repository](https://github.com/xiaowu0162/LongMemEval) · [License](longmemeval-LICENSE.txt)
