"""Run the public decision-source checks against a checkout, using its CLI and MCP server."""

import argparse
import datetime
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile


def check(checkout, golden, env):
    db = sqlite3.connect(Path(env["ALC_HOME"]) / "banks/fixture.db")
    proc = subprocess.Popen(
        ["node", str(checkout / "src/mcp.mjs"), "--bank", "fixture"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        env=env,
    )
    seq = 0

    def request(method, params):
        nonlocal seq
        seq += 1
        proc.stdin.write(
            json.dumps(dict(jsonrpc="2.0", id=seq, method=method, params=params)) + "\n"
        )
        proc.stdin.flush()
        response = json.loads(proc.stdout.readline())
        assert (
            response["id"] == seq
            and "error" not in response
            and not response["result"].get("isError")
        )
        return response["result"]

    scores = dict(
        expected=len(golden), captured=0, correct=0, wrong=0, missing=0, unexpected=0
    )
    try:
        request(
            "initialize",
            dict(
                protocolVersion="2025-06-18",
                capabilities={},
                clientInfo=dict(name="source-check", version="1"),
            ),
        )
        seen = set()
        rows = db.execute(
            "select o.id, i.id, i.subject, i.body from ops o join items i on i.created_op=o.id"
        )
        for op, item, subject, body in rows:
            key = (subject, body)
            if key not in golden or key in seen:
                scores["unexpected"] += 1
                continue
            seen.add(key)
            scores["captured"] += 1
            sid, ts, text = golden[key]
            history = request(
                "tools/call",
                dict(name="context_history", arguments=dict(id=item, budget=20000)),
            )["content"][0]["text"]
            evidence = db.execute(
                "select e.id,e.session,e.ts,e.role,e.text from events e join op_sources s on s.event_id=e.id where s.op_id=? order by e.id",
                (op,),
            ).fetchall()
            if not evidence:
                scores["missing"] += 1
                continue
            ids = [r[0] for r in evidence]
            exact = (
                all(r[1:4] == (sid, ts, "user") for r in evidence)
                and "".join(r[4] for r in evidence) == text
            )
            if exact and all(f"ev#{i}" in history for i in ids):
                # Read each chunk separately so the event label cannot be mistaken for part of the original text.
                for row in evidence:
                    result = request(
                        "tools/call",
                        dict(
                            name="context_read",
                            arguments=dict(ids=[row[0]], around=0, budget=50000),
                        ),
                    )
                    exact = exact and row[4] in result["content"][0]["text"]
            else:
                exact = False
            scores["correct" if exact else "wrong"] += 1
        return scores
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)
        db.close()


def fixtures(home):
    golden = {}
    files = []
    for number in range(3):
        sid = "example-" + str(number)
        stamp = lambda sec: f"2026-10-{number + 10}T08:00:{sec:02}.000Z"
        q = f"Which mode for service {number}?"
        plan = f"Archive plan {number}"
        note = f"Use the documented path for service {number}."
        records = []

        def add(tool, tid, args, result, sec, metadata=None, error=False):
            records.append(
                dict(
                    type="assistant",
                    sessionId=sid,
                    timestamp=stamp(sec),
                    message=dict(
                        content=[dict(type="tool_use", id=tid, name=tool, input=args)]
                    ),
                )
            )
            records.append(
                dict(
                    type="user",
                    sessionId=sid,
                    timestamp=stamp(sec + 1),
                    toolUseResult=metadata,
                    message=dict(
                        content=[
                            dict(
                                type="tool_result",
                                tool_use_id=tid,
                                is_error=error,
                                content=result,
                            )
                        ]
                    ),
                )
            )

        add(
            "AskUserQuestion",
            "q",
            {"questions": [{"question": q}]},
            "Choices recorded",
            1,
            {"answers": {q: "Standard"}},
        )
        add("ExitPlanMode", "p", {"plan": plan}, "User has approved your plan.", 3)
        add(
            "Write",
            "r",
            {},
            "The user doesn't want to proceed with this tool use. The tool use was rejected. the user said: "
            + note,
            5,
            error=True,
        )
        add(
            "Read",
            "info",
            {},
            "A log reports that the user said: a different example.",
            7,
        )
        add(
            "Bash",
            "err",
            {},
            "The input file contains the user said: placeholder.",
            9,
            error=True,
        )
        add(
            "AskUserQuestion",
            "cancel",
            {"questions": [{"question": "Cancelled choice?"}]},
            "Question cancelled.",
            11,
            error=True,
        )
        add(
            "AskUserQuestion",
            "empty",
            {"questions": [{"question": "No selection?"}]},
            "No selection was recorded.",
            13,
        )
        s = "conversation:" + sid
        for subject, body, t, raw in [
            (q, "Standard", 2, "Standard"),
            (plan, plan, 4, "계획 승인"),
            ("도구 실행 제한 (Write)", note, 6, note),
        ]:
            golden[subject, body] = (s, stamp(t), raw)
        f = home / (sid + ".jsonl")
        contents = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in records)
        files.append((f, contents))
    return files, golden


def run_import(repo, file, env):
    subprocess.run(
        [
            "node",
            str(repo / "bin/alc.mjs"),
            "import-transcript",
            "--bank",
            "fixture",
            "--format",
            "claude",
            "--file",
            str(file),
        ],
        env=env,
        check=True,
        capture_output=True,
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("checkout", type=Path)
    p.add_argument(
        "--from-checkout",
        type=Path,
        help="seed a legacy bank with an already-consumed cursor",
    )
    args = p.parse_args()
    repo = args.checkout.resolve()
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        env = {**os.environ, "ALC_HOME": tmp, "ALC_AUTO_RECALL": "on", "ALC_TZ": "UTC"}
        files, gold = fixtures(home)
        for f, contents in files:
            lines = contents.splitlines(keepends=True)
            f.write_text("".join(lines[:1]))
            run_import((args.from_checkout or repo).resolve(), f, env)
            f.write_text(contents)
            run_import((args.from_checkout or repo).resolve(), f, env)
        if args.from_checkout:
            for f, _ in files:
                run_import(repo, f, env)
        before = check(repo, gold, env)
        for f, _ in files:
            run_import(repo, f, env)
        assert before == check(repo, gold, env)
        print(json.dumps({**before, "repeat_identical": True}))


if __name__ == "__main__":
    main()
