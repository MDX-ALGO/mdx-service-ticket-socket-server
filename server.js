const crypto = require("crypto");
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");

const app = express();
const server = http.createServer(app);

const STAFF_ROOM = "service-tickets";
const MAX_TOKEN_TTL_SECONDS = 24 * 60 * 60;

// Events the portal posts to POST /emit. Anything else is rejected.
const ALLOWED_EMIT_EVENTS = new Set([
  "ticket:created",
  "ticket:updated",
  "ticket:deleted",
  "ticket:moved",
  "user:joined",
  "user:left",
]);

const ALLOWED_EMIT_ROOMS = new Set([STAFF_ROOM]);

function readSecret() {
  const secret = process.env.SOCKET_EMIT_SECRET;
  if (typeof secret !== "string" || secret.trim() === "") {
    return null;
  }
  return secret;
}

function parseAllowedOrigins(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    return [];
  }
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== "*");
}

function devCorsEnabled() {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.ALLOW_DEV_CORS === "true"
  );
}

const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const corsCredentials = allowedOrigins.length > 0;

function isCrossOriginAllowed(origin) {
  if (allowedOrigins.indexOf(origin) !== -1) {
    return true;
  }
  // Open CORS only for local development when the operator opts in.
  // Production, and development without the flag, stay fail-closed.
  if (allowedOrigins.length === 0 && devCorsEnabled()) {
    return true;
  }
  return false;
}

function originCallback(origin, callback) {
  // No Origin header: non-browser clients. Do not reflect a credentialed origin.
  if (!origin) {
    return callback(null, true);
  }
  if (isCrossOriginAllowed(origin)) {
    return callback(null, origin);
  }
  // Reject the request. Omitting the CORS header is enough for fetch, but a
  // WebSocket handshake must be failed or the browser connection still opens.
  return callback(new Error("Not allowed by CORS"), false);
}

// Credentials are enabled only for an explicit allow-list.
// An unset allow-list never pairs credentials with a reflected origin.
const corsOptions = {
  origin: originCallback,
  methods: ["GET", "POST", "OPTIONS"],
  credentials: corsCredentials,
  allowedHeaders: ["Content-Type", "Authorization", "x-emit-secret"],
};

const io = new Server(server, {
  cors: corsOptions,
  allowEIO3: true,
});

app.use(cors(corsOptions));
app.use(express.json());

app.use((err, req, res, next) => {
  if (err && err.message === "Not allowed by CORS") {
    res.status(403).json({ success: false, error: "Not allowed by CORS" });
    return;
  }
  next(err);
});

// socketId -> { userId, name, isTabActive }
// Identity comes from the signed handshake token, never from the join payload.
const serviceTicketsUsers = new Map();

function timingSafeEqualBytes(left, right) {
  const leftHash = crypto.createHash("sha256").update(left).digest();
  const rightHash = crypto.createHash("sha256").update(right).digest();
  return crypto.timingSafeEqual(leftHash, rightHash);
}

function secretsMatch(provided, expected) {
  if (typeof expected !== "string" || expected.length === 0) {
    return false;
  }
  const providedValue = typeof provided === "string" ? provided : "";
  return timingSafeEqualBytes(
    Buffer.from(providedValue, "utf8"),
    Buffer.from(expected, "utf8")
  );
}

function decodeBase64Url(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  try {
    return Buffer.from(value, "base64url");
  } catch (error) {
    return null;
  }
}

// token = base64url(json) + "." + base64url(HMAC_SHA256(secret, base64url(json)))
// json: { userId, name, exp } with exp in unix seconds, at most 24h ahead.
function verifyStaffToken(token, secret) {
  if (typeof token !== "string" || typeof secret !== "string" || secret.length === 0) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const providedSig = decodeBase64Url(parts[1]);
  if (!providedSig) {
    return null;
  }
  const expectedSig = crypto.createHmac("sha256", secret).update(parts[0]).digest();
  if (!timingSafeEqualBytes(providedSig, expectedSig)) {
    return null;
  }

  const payloadBytes = decodeBase64Url(parts[0]);
  if (!payloadBytes) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(payloadBytes.toString("utf8"));
  } catch (error) {
    return null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return null;
  }
  if (payload.exp <= now || payload.exp > now + MAX_TOKEN_TTL_SECONDS) {
    return null;
  }

  let userId = null;
  if (typeof payload.userId === "number" && Number.isSafeInteger(payload.userId)) {
    userId = payload.userId;
  } else if (typeof payload.userId === "string") {
    const trimmed = payload.userId.trim();
    if (trimmed.length > 0 && trimmed.length <= 64) {
      userId = trimmed;
    }
  }
  if (userId === null) {
    return null;
  }

  const name =
    typeof payload.name === "string"
      ? payload.name.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 200)
      : "";

  return { userId, name };
}

function authenticateSocket(socket) {
  const secret = readSecret();
  if (!secret) {
    return null;
  }
  const auth = socket.handshake && socket.handshake.auth ? socket.handshake.auth : {};
  const fromToken = verifyStaffToken(auth.token, secret);
  if (fromToken) {
    return { staff: fromToken };
  }
  if (secretsMatch(auth.secret, secret)) {
    // Shared secret authenticates a trusted caller but carries no user identity.
    return { staff: null };
  }
  return null;
}

io.use((socket, next) => {
  const authenticated = authenticateSocket(socket);
  if (!authenticated) {
    return next(new Error("unauthorized"));
  }
  socket.data.authenticated = true;
  socket.data.staff = authenticated.staff;
  return next();
});

function stripEmailFields(value) {
  if (Array.isArray(value)) {
    return value.map(stripEmailFields);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const cleaned = {};
  Object.keys(value).forEach((key) => {
    if (key.toLowerCase() === "email") {
      return;
    }
    cleaned[key] = stripEmailFields(value[key]);
  });
  return cleaned;
}

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    connectedClients: io.sockets.sockets.size,
    serviceTicketsUsers: serviceTicketsUsers.size,
  });
});

app.get("/", (req, res) => {
  res.json({
    service: "Service Tickets Socket.IO Server",
    version: "1.0.0",
    status: "running",
    connectedClients: io.sockets.sockets.size,
    serviceTicketsUsers: serviceTicketsUsers.size,
  });
});

app.post("/emit", (req, res) => {
  try {
    const expected = readSecret();
    // Missing secret fails closed. Do not accept the request.
    if (!expected || !secretsMatch(req.get("x-emit-secret"), expected)) {
      return res.status(401).json({
        success: false,
        error: "Unauthorized",
      });
    }

    const { event, room, data } = req.body || {};
    if (typeof event !== "string" || typeof room !== "string") {
      return res.status(400).json({
        success: false,
        error: "Missing required fields: event, room",
      });
    }
    if (!ALLOWED_EMIT_EVENTS.has(event) || !ALLOWED_EMIT_ROOMS.has(room)) {
      return res.status(400).json({
        success: false,
        error: "Event or room is not allowed",
      });
    }

    const payload =
      event === "user:joined" || event === "user:left" ? stripEmailFields(data) : data;
    io.to(room).emit(event, payload);
    console.log(`Event emitted: ${event} to room: ${room}`);

    res.json({ success: true, event, room });
  } catch (error) {
    console.error("Error emitting event:", error);
    res.status(500).json({
      success: false,
      error: "Failed to emit event",
    });
  }
});

function broadcastOnlineUsers() {
  const users = Array.from(serviceTicketsUsers.values()).map((user) => ({
    userId: user.userId,
    name: user.name,
    isTabActive: user.isTabActive !== false,
  }));

  io.to(STAFF_ROOM).emit("online-users:updated", { users });

  const uniqueUserIds = new Set(users.map((user) => user.userId));
  console.log(
    `Broadcasted online users: ${users.length} sessions from ${uniqueUserIds.size} unique users`
  );
}

io.on("connection", (socket) => {
  console.log("Client connected:", socket.id);

  socket.on("join-service-tickets-room", () => {
    try {
      if (!socket.data.authenticated) {
        console.warn(`Rejected guest join from socket ${socket.id}`);
        return;
      }

      socket.join(STAFF_ROOM);
      console.log(`Socket ${socket.id} joined service-tickets room`);

      const staff = socket.data.staff;
      if (!staff || staff.userId === undefined || staff.userId === null) {
        console.log(
          `Socket ${socket.id} joined without a signed user identity`
        );
        return;
      }

      serviceTicketsUsers.set(socket.id, {
        userId: staff.userId,
        name: staff.name,
        isTabActive: true,
      });
      console.log(
        `User ${staff.userId} joined service tickets page [Socket: ${socket.id}]`
      );
      broadcastOnlineUsers();
    } catch (error) {
      console.error("Error handling join-service-tickets-room:", error);
    }
  });

  socket.on("tab-visibility-changed", (data) => {
    try {
      if (!serviceTicketsUsers.has(socket.id)) {
        return;
      }
      const user = serviceTicketsUsers.get(socket.id);
      const isTabActive =
        data && typeof data === "object" ? data.isTabActive !== false : true;
      user.isTabActive = isTabActive;
      serviceTicketsUsers.set(socket.id, user);
      broadcastOnlineUsers();
    } catch (error) {
      console.error("Error handling tab-visibility-changed:", error);
    }
  });

  socket.on("leave-service-tickets-room", () => {
    try {
      socket.leave(STAFF_ROOM);
      console.log(`Socket ${socket.id} left service-tickets room`);

      if (serviceTicketsUsers.has(socket.id)) {
        const user = serviceTicketsUsers.get(socket.id);
        serviceTicketsUsers.delete(socket.id);
        console.log(
          `User ${user.userId} left service tickets page [Socket: ${socket.id}]`
        );
      }

      broadcastOnlineUsers();
    } catch (error) {
      console.error("Error handling leave-service-tickets-room:", error);
    }
  });

  socket.on("disconnect", (reason) => {
    console.log(`Client disconnected: ${socket.id}, reason: ${reason}`);

    if (serviceTicketsUsers.has(socket.id)) {
      const user = serviceTicketsUsers.get(socket.id);
      serviceTicketsUsers.delete(socket.id);
      console.log(
        `User ${user.userId} disconnected from service tickets page [Socket: ${socket.id}]`
      );
    }

    broadcastOnlineUsers();
  });

  socket.on("error", (error) => {
    console.error(`Socket error for ${socket.id}:`, error);
  });
});

const PORT = process.env.PORT || 3002;
server.listen(PORT, () => {
  console.log(`✅ Service Tickets Socket.IO server running on port ${PORT}`);
  console.log(`📡 Environment: ${process.env.NODE_ENV || "unset"}`);
  if (!readSecret()) {
    console.warn(
      "SOCKET_EMIT_SECRET is unset. POST /emit and staff-room joins fail closed."
    );
  } else {
    console.log("SOCKET_EMIT_SECRET is configured.");
  }
  if (allowedOrigins.length > 0) {
    console.log(`🌐 Allowed origins: ${allowedOrigins.join(", ")}`);
  } else if (devCorsEnabled()) {
    console.log(
      "🌐 CORS development override is on (ALLOW_DEV_CORS=true). Credentials are disabled."
    );
  } else {
    console.log("🌐 CORS fail closed: no cross-origin access.");
  }
  console.log(`🔗 Health check: http://localhost:${PORT}/health`);
});
