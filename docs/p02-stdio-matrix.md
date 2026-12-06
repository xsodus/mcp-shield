# P02 STDIO message matrix

This matrix records the wrapper's current Secrets Only boundary. A correlated response that fails a row is replaced with one generic error for the original request ID. An upstream frame without a matching client request ID is a transport failure: the connection ends with a sanitized diagnostic and no frame is released. This is fixture evidence for the current implementation, not full MCP protocol coverage.

| Upstream message / representation | Expected behavior |
| --- | --- |
| `initialize` result with protocol version `2025-03-26`, tools-only empty capabilities, and string `serverInfo` | Allow. Inspect `serverInfo.name` and `.version`; block the complete response on a finding or any extra/unsupported capability or `serverInfo` field. |
| `tools/list` result with up to 256 unique tools, allowed names, object `inputSchema`, optional description and closed supported output schema | Allow. Validate the supported output schema structure and inspect tool/property identifiers and applicable metadata; arbitrary schema values are not scanned as message text. Reject duplicate/unsafe names, sensitive dynamic property names, unsupported schema forms, and extra fields. Install catalog only after the complete response passes. |
| `tools/call` result with text-only `content` and no structured value (legacy direct call) | Allow. Inspect each text string and preserve `isError` when it is a non-empty text-only tool error. |
| `tools/call` result with text `content` and schema-bound `structuredContent` | Allow only after successful discovery binds a supported output schema. Inspect text and schema-bound string leaves; reject missing structured content, missing required properties, extra properties, wrong-typed fields, and unsupported metadata. |
| `tools/call` tool error with `structuredContent`, or an empty tool error | Reject with the generic correlated error. |
| JSON-RPC `error` envelope for a correlated request | Reject with the generic correlated error; upstream error data/messages are not forwarded. |
| Image/binary content | Reject with the generic correlated error. |
| Embedded resource content or resource payload | Reject with the generic correlated error. |
| Unknown result field or unknown method | Reject with the generic correlated error. |
| Upstream notification or server-initiated request without a correlated client ID | End the connection with a sanitized diagnostic; release no upstream frame. No server-initiated methods are currently allowlisted. |

Fixture coverage: `tests/manual/stdio-message-matrix.mjs` sends benign synthetic frames through the built CLI and checks accepted/redacted results, generic rejection, and quiet bounded shutdown. `tests/e2e/stdio-message-matrix.e2e.mjs` runs the same matrix in the E2E suite, so CI exercises the built wrapper. Run `npm run build && node tests/manual/stdio-message-matrix.mjs` for manual evidence.
