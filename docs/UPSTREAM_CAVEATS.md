# Upstream Skill Adoption Caveats

Vendored MIT files under `skills/` stay byte-for-byte identical to the pinned
commits in the [vendor lockfile](../vendor-lock.json). Apply
[Engineering judgement](../skills/engineering-judgement/SKILL.md) first, and
use the caveats below when adapting rules that reflect another host or dogma.

| Vendored source | Caveat when adapting | Recommended practice |
|---|---|---|
| `skills/test-driven-development/SKILL.md` | `"Delete means delete"` for implementation written before a test is too rigid for exploratory or legacy work. | Use `writing-good-tests.md` as the primary test-design guide: derive expectations independently, name the realistic break, mock at the right side-effect boundary, and account for variants with `tools/python/regression.py` or `tools/go/cmd/regression`. |
| `skills/systematic-debugging/SKILL.md` | Treating 3+ failed fixes as automatic proof of architectural failure can misdiagnose an incomplete reproduction or hidden dependency. | Pause after repeated failures and re-check assumptions, but gather causal evidence before condemning the architecture. Use `tools/python/timeline.py` or `tools/go/cmd/timeline` to test hypothesis predictions without inferring root causes from timestamp order. |
| `skills/systematic-debugging/condition-based-waiting.md` | Copy-pasting generic `setTimeout` polling loops can duplicate or fight test-runner primitives. | Keep the principle (wait for observable state instead of fixed sleeps), and prefer your test framework's native condition-waiting utilities. |
| `skills/requesting-code-review/SKILL.md` | Automatic reviewer subagent dispatch assumes multi-agent host support and adds overhead to low-risk edits. | Scale review depth with risk tier and host capability; pass exact commit ranges and invariants when independent review is warranted. |
| Agent prompts (`comprehensive-code-reviewer`, `architect-review`, `backend-architect`, `application-performance`) | Frontmatter such as `model: opus` and broad taxonomies reflect their upstream host rather than portable workflows. | Adapt model selection to your host, treat taxonomies as selective checklists, and back claims with measurements (`tools/python/impact.py`, `tools/python/trace.py`, or their Go equivalents). |
| `learning-box/mcp-servers/assets/retrieval-check.js` | Keyword matching cannot verify conceptual understanding or correct causal relationships. | Treat keyword prompts as recall warm-ups only. For verified practice, run behavior-checked exercises and spoiler-free exports with `tools/python/casebook.py` or `tools/go/cmd/casebook`. |
