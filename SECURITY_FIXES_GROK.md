# Security fixes (AUD-006)

Branch `mdx-grok-bot-ai`, based on `master` at `54d7b33`. This repository was not given a pull request, and `master` was not changed.

## AUD-006 — unauthenticated emit, staff-room impersonation, open CORS

`POST /emit` previously accepted any caller and relayed any event name into any Socket.IO room. `join-service-tickets-room` trusted `email`, `name`, and `userId` from the client and broadcast those values, including email addresses, to the staff room. CORS defaulted to every origin, allowed all origins whenever `NODE_ENV` was unset, and sent `Access-Control-Allow-Credentials: true` while reflecting the request origin.

### POST /emit

- The route requires header `x-emit-secret`.
- The header is compared to `process.env.SOCKET_EMIT_SECRET` by hashing both values with SHA-256 and then calling `crypto.timingSafeEqual`.
- If `SOCKET_EMIT_SECRET` is missing or whitespace, the route returns 401. A wrong or missing header also returns 401.
- Event names are limited to `ticket:created`, `ticket:updated`, `ticket:deleted`, `ticket:moved`, `user:joined`, and `user:left`.
- The only allowed room is `service-tickets`.
- `user:joined` and `user:left` payloads have `email` fields removed before they are broadcast.

### Staff room

- A socket must present either `handshake.auth.secret` (the same `SOCKET_EMIT_SECRET`) or `handshake.auth.token` (an HMAC token signed with that secret).
- If the secret is unset, every handshake is rejected.
- Guests cannot join `service-tickets`.
- The join handler ignores client-supplied `email`, `name`, and `userId`.
- `online-users:updated` includes `userId` and `name` only when those claims came from a valid signed token, plus `isTabActive` as session state. It does not include email, profile photo, or socket id.
- A caller that authenticates with the raw secret and no token may enter the room but is not added to the presence list, because the secret does not prove a user identity.

Staff token format:

```text
base64url(json) + "." + base64url(HMAC_SHA256(SOCKET_EMIT_SECRET, base64url(json)))
```

`json` must be an object with `userId` (string or safe integer), `name` (display name), and `exp` (unix seconds). `exp` must be in the future and at most 24 hours ahead. The HMAC covers the base64url payload segment exactly. Do not put `SOCKET_EMIT_SECRET` in browser code. The portal backend mints the token and the browser sends it in `auth.token`.

### CORS

- `ALLOWED_ORIGINS` is a comma-separated list of exact origins. `*` is ignored.
- If the variable is unset or empty, cross-origin browser requests are rejected. Fetch gets no `Access-Control-Allow-Origin` header. Socket.IO handshakes that send a disallowed `Origin` are closed, because a WebSocket does not enforce that header by itself.
- `Access-Control-Allow-Credentials: true` is set only when that explicit list is non-empty. Credentials are never combined with a reflected arbitrary origin.
- Cross-origin is allowed without an allow-list only when `NODE_ENV` is `development` and `ALLOW_DEV_CORS` is exactly `true`. In that mode credentials stay off.
- An unset `NODE_ENV` does not open CORS.

## Environment variables

Set these on the host process. This server does not load a `.env` file by itself. `ecosystem.config.js` passes through the host values and ships no real secrets.

| Variable | Required | Empty behavior |
| --- | --- | --- |
| `SOCKET_EMIT_SECRET` | Yes | `POST /emit` returns 401 and staff handshakes are rejected |
| `ALLOWED_ORIGINS` | Yes in production | No cross-origin access |
| `ALLOW_DEV_CORS` | No | Only `true` together with `NODE_ENV=development` opens CORS |
| `NODE_ENV` | Yes for production | `ecosystem.config.js` sets `production` |
| `PORT` | No | Defaults to 3002. PM2 config uses 3001 |

`.env.example` lists `SOCKET_EMIT_SECRET=` and `ALLOWED_ORIGINS=` empty. `.gitignore` already ignores `.env`.

## This repository is public

`https://github.com/MDX-ALGO/mdx-service-ticket-socket-server` is a public GitHub repository. The owner should make it private in GitHub settings. This change does not modify repository visibility.

After deploying this branch, set `SOCKET_EMIT_SECRET` and `ALLOWED_ORIGINS` on the host before restarting PM2. Until those are set, emit and staff joins fail closed on purpose.

## Manual follow-up in the portal

`ServiceTicketSocketService` is not in this repository. It lives in the private portal repo `MDX-ALGO/mdx-algo-portal`:

- `app/Services/ServiceTicketSocketService.php` posts to `/emit` with no auth header.
- `resources/js/Services/serviceTicketSocketService.js` joins `service-tickets` with client-supplied `userId`, `name`, and `email`, and it does not send handshake auth.

Those files were not changed here.

Portal backend: send the shared secret on every `/emit` call.

```php
Http::withHeaders([
    'x-emit-secret' => config('services.socket.emit_secret'),
])->timeout(5)->post("{$this->socketUrl}/emit", [
    'event' => 'ticket:created',
    'room' => 'service-tickets',
    'data' => [/* existing payload */],
]);
```

Read the secret from the host environment (`SOCKET_EMIT_SECRET`). Use the same value as this socket server. Header name is `x-emit-secret`.

Portal browser client: do not embed the secret. Have Laravel mint the HMAC token described above for the signed-in staff user, pass it to the page as a short-lived prop, and connect with:

```javascript
io(socketUrl, {
    transports: ["websocket", "polling"],
    auth: { token: staffSocketToken },
});
```

Stop sending email in `join-service-tickets-room`. The socket server ignores that payload. Also stop putting `email` on `UserJoinedServiceTicketsPage`; this server strips `email` from `user:joined` and `user:left`, and the presence list no longer includes it.

Until the portal sends `x-emit-secret` and a signed handshake token, ticket events and the staff room will not connect. That is the fail-closed result.

## Verification

`node --check server.js` parses the server. A local HTTP and Socket.IO exercise covers missing secret, wrong secret, allowed and rejected events, CORS fail-closed behavior, the development flag, guest rejection, ignored client identity, and token presence without email. See the commit and the agent report for the command results.
