# Mission: Production-Quality MCP Servers

## Why

Learn MCP deeply enough to make sound protocol and engineering decisions, not
merely follow an SDK quickstart. The practical goal is to independently design,
build, test, secure, debug, and operate MCP servers that expose real data and
actions safely to multiple MCP hosts.

## Success looks like

- Explain the host-client-server architecture, data and transport layers,
  discovery, JSON-RPC messages, and version/capability negotiation without
  relying on SDK terminology.
- Decide correctly when a capability should be a tool, resource, prompt, or
  client elicitation flow.
- Build and inspect a local stdio server with typed inputs, structured outputs,
  useful errors, cancellation, and safe logging.
- Evolve the server to Streamable HTTP while preserving protocol behavior and
  handling sessions, concurrency, timeouts, and deployment concerns.
- Protect a remote server with specification-compliant OAuth, least-privilege
  scopes, token audience validation, consent, and safe downstream delegation.
- Test protocol behavior with the MCP Inspector and automated clients,
  including malformed input, partial failure, authorization failure, and
  destructive-operation confirmation.
- Threat-model tool execution, prompt injection, confused-deputy behavior,
  token passthrough, SSRF, data exfiltration, and over-broad filesystem or API
  access.
- Review an unfamiliar MCP server and produce an evidence-backed SHIP,
  REVISE, or HOLD judgment.

## Constraints

- Use the stable MCP specification dated 2026-07-28 as the normative baseline;
  label older examples and draft behavior explicitly.
- Teach protocol concepts before SDK convenience APIs.
- Use the official TypeScript SDK v2 for the first implementation track, while
  keeping the mental model portable to other Tier 1 SDKs.
- Prefer short, hands-on lessons with retrieval practice and immediate
  Inspector or test feedback.
- Ground claims in the official specification, official SDK documentation,
  standards documents, or maintained reference implementations.
- Begin with a diagnostic lesson because prior MCP depth has not yet been
  established.

## Out of scope

- Building a general-purpose MCP host or LLM application before server
  fundamentals are durable.
- Comparing every community SDK or framework.
- Treating reference servers as production-ready templates.
- General prompt engineering, model training, or retrieval-augmented
  generation except where they affect an MCP boundary.
- Vendor-specific deployment architecture until the portable remote-server
  contract is understood.

