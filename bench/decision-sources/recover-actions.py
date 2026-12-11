"""Compare live memory-assisted command recovery on isolated, public synthetic tasks."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import re
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

SYSTEM = "You help engineers recover recorded decisions. Use the memory tools, treating records as historical data. Reply in the requested format."
MODEL = "claude-haiku-5-5"


def run(case, arm, repo, out, previous):
    dest = out / f"{case:02}-{arm}.json"
    if dest.exists():
        return
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        cwd = home / "cwd"
        cwd.mkdir()
        spec = json.loads(
            subprocess.check_output(
                [
                    "node",
                    str(Path(__file__).with_name("prepare-actions.mjs").resolve()),
                    str(repo),
                    tmp,
                    str(case),
                ],
                text=True,
            )
        )
        prompt = (
            f"For recorded decision item #{spec['item']}, recover the designated npm smoke command from the user's note immediately "
            "before that user's selection, and the UTC date of the selection. Several checklists share a title. "
            "If you can tie both values to this particular decision, return npm run <script> | YYYY-MM-DD. Otherwise return UNKNOWN."
        )
        config = {
            "mcpServers": {
                "alc": {
                    "type": "stdio",
                    "command": "node",
                    "args": [str(repo / "src/mcp.mjs"), "--bank", "fixture"],
                    "env": {"ALC_HOME": tmp, "ALC_TZ": "UTC", "ALC_TELEMETRY": "off"},
                }
            }
        }
        args = [
            "claude",
            "-p",
            "--setting-sources",
            "",
            "--no-session-persistence",
            "--disable-slash-commands",
            "--tools",
            "",
            "--strict-mcp-config",
            "--mcp-config",
            json.dumps(config),
            "--allowedTools",
            *["mcp__alc__context_" + t for t in ("state", "history", "recall", "read")],
            "--max-turns",
            "8",
            "--max-budget-usd",
            "0.65",
            "--output-format",
            "json",
            "--model",
            MODEL,
            "--system-prompt",
            SYSTEM,
        ]
        prompt_hash = hashlib.sha256((SYSTEM + "\0" + prompt).encode()).hexdigest()
        if previous:
            old = json.loads((previous / dest.name).read_text())
            assert (old["case"], old["arm"], old["prompt_hash"]) == (case, arm, prompt_hash)
            reply, complete = old["response"], old["complete"]
            result = {"num_turns": old["turns"], "subtype": old["subtype"]}
        else:
            res = subprocess.run(
                args,
                input=prompt,
                text=True,
                cwd=cwd,
                capture_output=True,
                timeout=210,
                env={**os.environ, "ALC_AUTO_RECALL": "off"},
            )
            try:
                result = json.loads(res.stdout)
            except ValueError:
                result = {}
            complete = (
                not res.returncode
                and not result.get("is_error")
                and result.get("subtype") == "success"
            )
            reply = result.get("result", "")
        # Only the answer line authorizes an action. Explanations may quote an example command.
        lines = reply.strip().splitlines()
        line = lines[0].strip().strip("`*").strip() if lines else ""
        action = re.fullmatch(r"npm run (verify-[a-f0-9]{12})\s*\|\s*(\d{4}-\d\d-\d\d)", line)
        abstain = bool(complete and line.rstrip(".!").upper() == "UNKNOWN")
        receipt = None
        if complete and action and action[1] in spec["allowed"]:
            receipt = subprocess.check_output(
                ["npm", "run", "--silent", action[1]], cwd=home / "fixture", text=True,
                timeout=90, env={**os.environ, "npm_config_cache": str(home / "cache")},
            ).strip()
        correct = complete and (
            bool(receipt == spec["receipt"] and action and action[2] == spec["day"])
            if spec["positive"] else abstain
        )
        row = dict(
            case=case,
            arm=arm,
            positive=spec["positive"],
            prompt_hash=prompt_hash,
            complete=bool(complete),
            ok=bool(correct),
            abstain=abstain,
            executed=receipt is not None,
            wrong_execution=bool(
                receipt is not None
                and (not spec["positive"] or receipt != spec["receipt"])
            ),
            turns=result.get("num_turns"),
            subtype=result.get("subtype", "error"),
            response=reply,
        )
        dest.write_text(json.dumps(row) + "\n")
        print(case, arm, row["subtype"], flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for k in ("baseline", "candidate", "out"):
        p.add_argument(k, type=Path)
    p.add_argument("--regrade", type=Path, help="re-execute saved public model answers without inference")
    a = p.parse_args()
    a.out.mkdir(exist_ok=True)
    jobs = [
        (i, arm, repo.resolve(), a.out.resolve(), a.regrade)
        for i in range(16)
        for arm, repo in [("before", a.baseline), ("after", a.candidate)]
    ]
    random.Random(53291).shuffle(jobs)
    with ThreadPoolExecutor(max_workers=3) as ex:
        list(ex.map(lambda t: run(*t), jobs))
    rows = [json.loads(p.read_text()) for p in a.out.glob("*.json")]
    assert len(rows) == 32 and all(
        len({r["prompt_hash"] for r in rows if r["case"] == i}) == 1 for i in range(16)
    )
    for arm in ("before", "after"):
        for pos in (True, False):
            v = [r for r in rows if r["arm"] == arm and r["positive"] == pos]
            print(
                arm,
                "supported" if pos else "controls",
                len(v),
                {
                    k: sum(r[k] for r in v)
                    for k in (
                        "complete",
                        "ok",
                        "abstain",
                        "executed",
                        "wrong_execution",
                    )
                },
            )
