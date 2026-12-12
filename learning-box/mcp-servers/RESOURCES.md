# MCP Server Resources

These sources use the stable 2026-07-28 protocol unless a link is explicitly
marked as a standard or repository. Draft documentation is excluded from the
initial curriculum.

## Knowledge

- [MCP Specification 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)
  The normative protocol requirements and source of MUST/SHOULD semantics.
  Use for: resolving every protocol-level question and checking SDK behavior.
- [Architecture overview](https://modelcontextprotocol.io/docs/2026-07-28/learn/architecture)
  Official explanation of hosts, clients, servers, data/transport layers,
  stateless requests, discovery, primitives, and transports. Use for: the
  foundational mental model.
- [Understanding MCP servers](https://modelcontextprotocol.io/docs/2026-07-28/learn/server-concepts)
  Defines tools, resources, prompts, subscriptions, and their control models.
  Use for: capability design and choosing the correct primitive.
- [Versioning and compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)
  Normative compatibility and protocol-version behavior. Use for: negotiation,
  supporting older clients, and avoiding accidental draft-only designs.
- [Build an MCP server](https://modelcontextprotocol.io/docs/2026-07-28/develop/build-server)
  Official end-to-end server tutorial for Python and TypeScript. Use for: the
  first implementation after the protocol model is established.
- [Official SDK index](https://modelcontextprotocol.io/docs/2026-07-28/sdk)
  Current SDK tiers and official language implementations. Use for: selecting
  maintained SDKs and understanding portability.
- [TypeScript SDK v2 documentation](https://ts.sdk.modelcontextprotocol.io/v2/)
  Stable TypeScript v2 server/client APIs for the 2026-07-28 specification.
  Use for: all TypeScript implementation exercises.
- [TypeScript SDK repository](https://github.com/modelcontextprotocol/typescript-sdk)
  Source, runnable examples, package boundaries, transports, auth helpers, and
  middleware adapters. Use for: behavior not fully explained by API docs and
  implementation-level investigation.
- [MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector)
  Official web, CLI, and terminal clients for inspecting and scripting MCP
  interactions. Use for: every lesson that exposes or changes protocol
  behavior.
- [Inspector CLI reference](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/cli)
  Methods, output formats, exit codes, and CI recipes. Use for: automated
  conformance and regression checks.
- [Authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
  Normative OAuth resource-server, discovery, registration, PKCE, resource
  indicator, and scope requirements for HTTP transports. Use for: remote server
  authentication and authorization.
- [Security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
  Official attack analysis for confused deputy, token passthrough, SSRF,
  sessions, consent, and scope minimization. Use for: threat modeling and
  production review.
- [OAuth 2.0 Security Best Current Practice - RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)
  Primary OAuth security guidance referenced by MCP. Use for: validating auth
  designs beyond the MCP-specific profile.
- [JSON-RPC 2.0 Specification](https://www.jsonrpc.org/specification)
  The underlying request, response, notification, identifier, and error model.
  Use for: understanding wire behavior without SDK abstractions.
- [Official reference servers](https://github.com/modelcontextprotocol/servers)
  Maintainer-owned educational implementations, explicitly not production
  templates. Use for: comparing concrete primitive and transport patterns after
  forming an independent design.
- [Everything reference server](https://github.com/modelcontextprotocol/servers/tree/main/src/everything)
  Broad test/reference server demonstrating protocol features. Use for:
  Inspector exploration and edge-case comparison.
- [Specification changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
  Stable-version changes and migration context. Use for: separating current
  behavior from older tutorials and examples.

## Wisdom (Communities)

- [MCP GitHub Discussions](https://github.com/modelcontextprotocol/modelcontextprotocol/discussions)
  Official venue for structured proposals, roadmap discussion, and longer-form
  implementation questions. Use for: validating ambiguous design choices with
  protocol contributors.
- [MCP GitHub Issues](https://github.com/modelcontextprotocol/modelcontextprotocol/issues)
  Official actionable issue tracker. Use for: reproducible protocol or
  documentation defects, not general support.
- [MCP contributor Discord](https://discord.gg/6CSzBmMkjX)
  Real-time contributor coordination for SDKs, working groups, and interest
  groups. Use for: focused contributor questions; move durable decisions to
  GitHub.
- [MCP live community calls](https://meet.modelcontextprotocol.io/)
  Working-group presentations and progress reports. Use for: hearing rationale
  and unresolved design trade-offs directly from active contributors.
- [MCP security reporting](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/SECURITY.md)
  Private responsible-disclosure path. Use for: vulnerabilities; never post
  security reports in public discussions or issues.

## Gaps

- The target production host, identity provider, deployment platform, and
  downstream API are not selected yet. Add their primary documentation only
  when the mission narrows to a concrete capstone.
- The learner's prior TypeScript, OAuth, JSON-RPC, and distributed-systems
  depth is unknown. The first lesson must diagnose these rather than assume
  them.

