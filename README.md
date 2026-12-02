# Service ticket socket server

Real-time board for MDX service tickets. The portal posts events to `POST /emit`.

## Environment

| Name | Required | Behavior when empty |
| --- | --- | --- |
| `SOCKET_EMIT_SECRET` | Yes | `POST /emit` returns 401. Staff room joins are rejected. |
| `ALLOWED_ORIGINS` | Yes in production | Cross-origin browser access is denied. |
| `PORT` | No | Defaults to 3002. |

`SOCKET_EMIT_SECRET` must be the same value the portal reads for its `x-emit-secret` header. The compare is timing-safe. Do not put the value in browser code or in this file.

Copy `.env.example` to `.env` on the host and set the variables there before starting the process.
