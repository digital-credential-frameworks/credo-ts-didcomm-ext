---
'@credo-ts/didcomm-drpc': minor
---

Conform to Aries RFC 0804 and JSON-RPC 2.0 while staying wire-compatible with the ACA-Py DRPC plugin and earlier Credo releases.

- A JSON-RPC request `id` is now optional: a request without an `id` member is a notification, while `id: null` is a regular request answered with `id: null`. Notifications no longer get response entries, an all-notifications request is answered with `"response": {}`, and empty objects are never sent inside response arrays.
- The server automatically answers an empty batch or invalid request entries with JSON-RPC `Invalid Request` (`-32600`, `id: null`) errors, and answers a request that is not recognizable as JSON-RPC with a generic `notification/1.0/problem-report` on the request thread.
- The client validates requests locally before sending (rejecting invalid JSON-RPC, empty batches, and reserved `rpc.` methods), and the server validates controller responses against the stored request before anything is saved or sent.
- Received responses are accepted as-is without ever replying, including quirks of existing peers: empty objects inside response arrays (earlier Credo), empty array responses, and `id: null` results answering notifications (ACA-Py).
- A new `abandoned` record state tracks client exchanges terminated by a problem report. The module accepts the generic RFC 0035 problem report (without claiming the message type agent-wide) as well as `drpc/1.0/problem-report`, correlated via `thid` or `pthid`. The waiter returned by `sendRequest` rejects for abandoned exchanges. A postgres migration adds the enum value.
- `sendRequest` registers its response listener before sending so a fast response can no longer be missed, listeners are isolated per tenant context, and incoming requests are stored under their thread id instead of their message id.
- `DidCommDrpcService.createRequestListener` and `createResponseListener` now take the agent context as their first argument, and `DidCommDrpcResponseError.code` accepts any integer.
- The package no longer depends directly on `class-transformer` and `class-validator`: all JSON-RPC validation uses zod in the service, and the message classes are plain DTOs handled by `@credo-ts/didcomm`.
