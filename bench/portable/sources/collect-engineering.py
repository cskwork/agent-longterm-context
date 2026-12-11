import concurrent.futures, hashlib, json, pathlib, re, subprocess

root = pathlib.Path(__file__).resolve().parents[1] / "fixtures"
gql = """query($q:String!,$cursor:String) { search(type:ISSUE,query:$q,first:50,after:$cursor) {pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number title url createdAt mergedAt mergeCommit{oid} changedFiles closingIssuesReferences(first:50){totalCount nodes{number title url repository{nameWithOwner}}} files(first:60){totalCount nodes{path}}}}}}"""


def clean(t):
    return re.sub(
        r"\s+", " ", re.sub(r"(?:https?://\S+|(?:[\w.-]+/[\w.-]+)?#\d+)", " ", t)
    ).strip()


def collect(repo):
    acc = []
    cursor = None
    for page in range(5):
        args = [
            "gh",
            "api",
            "graphql",
            "--raw-field",
            "query=" + gql,
            "--raw-field",
            "q=repo:pallets/"
            + repo
            + " is:pr is:merged merged:2022-01-01..2025-12-31 sort:created-desc",
        ]
        if cursor:
            args += ["--raw-field", "cursor=" + cursor]
        res = json.loads(subprocess.check_output(args, timeout=90))
        assert "errors" not in res, res.get("errors")
        data = res["data"]["search"]
        acc.extend(data["nodes"])
        cursor = data["pageInfo"]["endCursor"]
        if not data["pageInfo"]["hasNextPage"]:
            break
    assert len({r["number"] for r in acc}) == len(acc) and acc == sorted(
        acc, key=lambda r: r["createdAt"], reverse=True
    )
    hist = []
    links = {}
    for r in acc:
        if not r["mergeCommit"] or r["changedFiles"] != len(r["files"]["nodes"]):
            continue
        paths = sorted(
            x["path"]
            for x in r["files"]["nodes"]
            if x["path"].startswith("src/") and x["path"].endswith(".py")
        )
        if not paths:
            continue
        pr = r["number"]
        hist.append(
            dict(
                pr=pr,
                title=clean(r["title"]),
                paths=paths,
                merged=r["mergedAt"],
                commit=r["mergeCommit"]["oid"],
            )
        )
        refs = r["closingIssuesReferences"]
        assert refs["totalCount"] == len(refs["nodes"])
        for i in refs["nodes"]:
            if i["repository"]["nameWithOwner"] == "pallets/" + repo:
                links.setdefault(i["number"], []).append((pr, clean(i["title"])))
    eligible = {}
    for no, ref in sorted(links.items()):
        for pr, title in ref:
            eligible.setdefault(pr, (no, title))
    cases = [
        dict(issue=no, query=title, pr=pr)
        for pr, (no, title) in sorted(eligible.items())
        if len(links[no]) == 1 and title
    ]
    return dict(
        repo="pallets/" + repo,
        sampledPulls=len(acc),
        history=sorted(hist, key=lambda r: r["pr"]),
        questions=cases,
    )


with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    panels = list(pool.map(collect, ["click", "flask"]))
assert all(len(p["questions"]) >= 8 for p in panels)
p = root / "engineering.json"
p.write_text(json.dumps(panels, ensure_ascii=False, indent=2) + "\n")
for panel in panels:
    print(
        panel["repo"],
        panel["sampledPulls"],
        len(panel["history"]),
        len(panel["questions"]),
    )
print(hashlib.sha256(p.read_bytes()).hexdigest())
