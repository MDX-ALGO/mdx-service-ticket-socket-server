const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");

const app = express();
const server = http.createServer(app);

// CORS configuration
const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(",").map((origin) => origin.trim())
    : [
          "http://localhost:5173",
          "http://localhost:80",
          "http://localhost",
          "http://127.0.0.1:5173",
          "http://127.0.0.1:80",
          "http://127.0.0.1",
      ];

const io = new Server(server, {
    cors: {
        origin: (origin, callback) => {
            // Allow requests with no origin (like mobile apps or curl requests)
            if (!origin) return callback(null, true);

            // In development, allow all origins
            if (
                process.env.NODE_ENV === "development" ||
                !process.env.NODE_ENV
            ) {
                return callback(null, true);
            }

            // Check if origin is in allowed list
            if (allowedOrigins.indexOf(origin) !== -1) {
                callback(null, true);
            } else {
                console.warn(`CORS blocked origin: ${origin}`);
                callback(new Error("Not allowed by CORS"));
            }
        },
        methods: ["GET", "POST", "OPTIONS"],
        credentials: true,
        allowedHeaders: ["Content-Type", "Authorization"],
    },
    allowEIO3: true, // Allow Engine.IO v3 clients
});

// Middleware
app.use(
    cors({
        origin: (origin, callback) => {
            if (
                !origin ||
                process.env.NODE_ENV === "development" ||
                !process.env.NODE_ENV
            ) {
                return callback(null, true);
            }
            if (allowedOrigins.indexOf(origin) !== -1) {
                callback(null, true);
            } else {
                callback(new Error("Not allowed by CORS"));
            }
        },
        credentials: true,
    })
);
app.use(express.json());

// Store online users for service tickets page
// Map structure: socketId -> { id, name, email, profile_photo_path, userId, isTabActive }
// Using socketId as key allows same user to have multiple sessions
// isTabActive: true = tab is active, false = tab is inactive (but user is still on page)
const serviceTicketsUsers = new Map();

// Health check endpoint
app.get("/health", (req, res) => {
    res.json({
        status: "ok",
        timestamp: new Date().toISOString(),
        connectedClients: io.sockets.sockets.size,
        serviceTicketsUsers: serviceTicketsUsers.size,
    });
});

// Root endpoint
app.get("/", (req, res) => {
    res.json({
        service: "Service Tickets Socket.IO Server",
        version: "1.0.0",
        status: "running",
        connectedClients: io.sockets.sockets.size,
        serviceTicketsUsers: serviceTicketsUsers.size,
    });
});

// HTTP endpoint to receive events from Laravel
app.post("/emit", (req, res) => {
    try {
        const { event, room, data } = req.body;

        if (!event || !room) {
            return res.status(400).json({
                success: false,
                error: "Missing required fields: event, room",
            });
        }

        if (room === "service-tickets") {
            // Emit to all clients in the service-tickets room
            io.to("service-tickets").emit(event, data);
            console.log(`Event emitted: ${event} to room: ${room}`, data);
        } else {
            // Emit to other rooms if needed
            io.to(room).emit(event, data);
            console.log(`Event emitted: ${event} to room: ${room}`, data);
        }

        res.json({ success: true, event, room });
    } catch (error) {
        console.error("Error emitting event:", error);
        res.status(500).json({
            success: false,
            error: error.message,
        });
    }
});

// Function to broadcast online users
function broadcastOnlineUsers() {
    // Get all users (same user can appear multiple times if they have multiple sessions)
    const users = Array.from(serviceTicketsUsers.values()).map((user) => ({
        id: user.id,
        userId: user.userId,
        name: user.name,
        email: user.email,
        profile_photo_path: user.profile_photo_path,
        socketId: user.socketId, // Include socketId for debugging if needed
        isTabActive: user.isTabActive !== undefined ? user.isTabActive : true, // Default to true if not set
    }));

    io.to("service-tickets").emit("online-users:updated", { users });

    // Count unique users and total sessions
    const uniqueUserIds = new Set(users.map((u) => u.userId));
    console.log(
        `Broadcasted online users: ${users.length} sessions from ${uniqueUserIds.size} unique users`
    );
}

// Socket.IO connection handling
io.on("connection", (socket) => {
    console.log("Client connected:", socket.id);

    // Handle joining service tickets room
    socket.on("join-service-tickets-room", (userData) => {
        try {
            socket.join("service-tickets");
            console.log(`Socket ${socket.id} joined service-tickets room`);

            // If user data is provided, track them by socket ID (allows multiple sessions per user)
            if (userData && userData.userId) {
                serviceTicketsUsers.set(socket.id, {
                    id: userData.userId,
                    name: userData.name,
                    email: userData.email,
                    profile_photo_path: userData.profile_photo_path,
                    userId: userData.userId,
                    socketId: socket.id,
                    isTabActive:
                        userData.isTabActive !== undefined
                            ? userData.isTabActive
                            : true, // Default to active
                });

                console.log(
                    `User ${userData.userId} (${userData.name}) joined service tickets page [Socket: ${socket.id}]`
                );

                // Broadcast updated online users list
                broadcastOnlineUsers();
            } else {
                console.log(
                    `Socket ${socket.id} joined without user data (guest or anonymous)`
                );
            }
        } catch (error) {
            console.error("Error handling join-service-tickets-room:", error);
        }
    });

    // Handle tab visibility updates
    socket.on("tab-visibility-changed", (data) => {
        try {
            const { isTabActive } = data;
            if (serviceTicketsUsers.has(socket.id)) {
                const user = serviceTicketsUsers.get(socket.id);
                user.isTabActive =
                    isTabActive !== undefined ? isTabActive : true;
                serviceTicketsUsers.set(socket.id, user);

                // Broadcast updated online users list
                broadcastOnlineUsers();
            }
        } catch (error) {
            console.error("Error handling tab-visibility-changed:", error);
        }
    });

    // Handle leaving service tickets room
    socket.on("leave-service-tickets-room", () => {
        try {
            socket.leave("service-tickets");
            console.log(`Socket ${socket.id} left service-tickets room`);

            // Remove user from tracking by socket ID
            if (serviceTicketsUsers.has(socket.id)) {
                const user = serviceTicketsUsers.get(socket.id);
                serviceTicketsUsers.delete(socket.id);
                console.log(
                    `User ${user.id} (${user.name}) left service tickets page [Socket: ${socket.id}]`
                );
            }

            // Broadcast updated online users list
            broadcastOnlineUsers();
        } catch (error) {
            console.error("Error handling leave-service-tickets-room:", error);
        }
    });

    // Handle disconnection
    socket.on("disconnect", (reason) => {
        console.log(`Client disconnected: ${socket.id}, reason: ${reason}`);

        // Remove user from tracking by socket ID
        if (serviceTicketsUsers.has(socket.id)) {
            const user = serviceTicketsUsers.get(socket.id);
            serviceTicketsUsers.delete(socket.id);
            console.log(
                `User ${user.id} (${user.name}) disconnected from service tickets page [Socket: ${socket.id}]`
            );
        }

        // Broadcast updated online users list
        broadcastOnlineUsers();
    });

    // Handle errors
    socket.on("error", (error) => {
        console.error(`Socket error for ${socket.id}:`, error);
    });
});

// Start server
const PORT = process.env.PORT || 3002;
server.listen(PORT, () => {
    console.log(`✅ Service Tickets Socket.IO server running on port ${PORT}`);
    console.log(`📡 Environment: ${process.env.NODE_ENV || "development"}`);
    console.log(`🌐 Allowed origins: ${allowedOrigins.join(", ")}`);
    console.log(`🔗 Health check: http://localhost:${PORT}/health`);
});
