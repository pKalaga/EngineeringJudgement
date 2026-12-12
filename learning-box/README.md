# Learning Box

This directory provides an example workspace for the
[Teach skill](../skills/teach/SKILL.md). Each subdirectory owns one learning
mission, public resources, lessons, references, and reusable assets. Keep
personal notes and learning records in a private copy outside this repository.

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

Git ignores `NOTES.md` and `learning-records/` as local learner state. Add a
learning record only after demonstrated understanding changes what to teach
next—never from an automated keyword score alone.

## Try the example

1. Open [Lesson 0001: Map the MCP boundary](mcp-servers/lessons/0001-map-the-mcp-boundary.html)
   in your browser.
2. Answer from memory, then compare your wording against the
   [MCP boundary reference](mcp-servers/reference/mcp-boundary-map.html).

The page uses local CSS and JavaScript and loads no analytics or remote
scripts. Your answers stay in the browser unless you copy and share them. The
built-in check detects keywords only, not correct relationships; review your
full answers with a teacher or peer before advancing. Protocol links target
MCP `2026-07-28`; verify current specification changes before shipping a server.

For engineering-judgment practice verified by code execution rather than
keyword matching—plus spoiler-free `learner` versus `review` exports—see the
[casebook examples](../examples/casebook/cases/001-stale-async-response.json),
[`tools/python/casebook.py`](../tools/python/casebook.py), and
[`tools/go/cmd/casebook`](../tools/go/cmd/casebook/main.go).

