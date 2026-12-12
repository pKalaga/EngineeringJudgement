# Learning Box

This directory provides an example workspace for the
[Teach skill](../skills/teach/SKILL.md). Each subdirectory has one learning
mission, public resources, lessons, references, and reusable assets.
Personal notes and learning records belong in a private copy, not this bundle.

## Workspaces

| Workspace | Mission |
|---|---|
| [`mcp-servers`](./mcp-servers/) | Design, build, test, secure, and operate production-quality MCP servers |

## Workspace convention

```text
learning-box/
└── topic-name/
    ├── MISSION.md
    ├── RESOURCES.md
    ├── NOTES.md
    ├── assets/
    ├── lessons/
    ├── reference/
    └── learning-records/
```

`NOTES.md` and `learning-records/` are local state and are ignored by Git.
A lesson is not a learning record: records follow demonstrated understanding,
not a generated score.

## Try the example

Open `mcp-servers/lessons/0001-map-the-mcp-boundary.html` in a browser.
The page uses local CSS and JavaScript. Answers stay in the page unless you
choose to copy and share them. There is no analytics or remote script.

The automated check looks for keywords, not correct relationships.
Use the reference and review the full answers with your teacher before
deciding what to learn next. Protocol links are pinned to MCP 2026-07-28;
check the current specification before implementing a server.

For engineering-judgment exercises verified by real code execution rather than
keyword matching—and spoiler-free `learner` vs `review` case exports—see
[`examples/casebook/`](../examples/casebook/cases/001-stale-async-response.json)
and [`tools/casebook.mjs`](../tools/casebook.mjs).

