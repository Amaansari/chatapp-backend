const express = require("express");
const http = require("http");
const mongoose = require("mongoose");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json());

// --- DB Models ---
const UserSchema = new mongoose.Schema({
  username: String,
  password: String,
  online: { type: Boolean, default: false },
  socketId: { type: String, default: null }, // Track which socket the user is on
});

const MessageSchema = new mongoose.Schema({
  from: String,
  to: String,
  text: String,
  read: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

const User = mongoose.model("User", UserSchema);
const Message = mongoose.model("Message", MessageSchema);

// --- Auth Routes ---
app.post("/auth/register", async (req, res) => {
  const { username, password } = req.body;
  const existing = await User.findOne({ username });
  if (existing) return res.status(400).json({ error: "Username already exists" });

  const hash = await bcrypt.hash(password, 10);
  const user = await User.create({ username, password: hash });
  res.json(user);
});

app.post("/auth/login", async (req, res) => {
  const { username, password } = req.body;
  const user = await User.findOne({ username });
  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(400).json({ error: "Invalid credentials" });
  }
  const token = jwt.sign({ id: user._id }, "secret");
  res.json({ token, user });
});

app.get("/users", async (req, res) => {
  const users = await User.find({}, "username online");
  res.json(users);
});

app.get("/conversations/:id/messages", async (req, res) => {
  const { id } = req.params;
  const { userId } = req.query;
  const messages = await Message.find({
    $or: [
      { from: userId, to: id },
      { from: id, to: userId }
    ]
  }).sort({ createdAt: 1 });
  res.json(messages);
});

// --- Socket.IO ---
io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  // 🔹 Handle user going online
  socket.on("user:online", async (userId) => {
    await User.findByIdAndUpdate(userId, { online: true, socketId: socket.id });
    io.emit("user:status", { userId, online: true });
  });

  // 🔹 Send new message
  socket.on("message:send", async (msg) => {
    const saved = await Message.create(msg);
    io.emit("message:new", saved); // broadcast new message

    // 🔹 Update "lastMessage" for home screen
    io.emit("conversation:update", {
      from: msg.from,
      to: msg.to,
      lastMessage: msg.text,
      createdAt: saved.createdAt
    });
  });

  // 🔹 Typing indicator
  socket.on("typing:start", (data) => {
    socket.broadcast.emit("typing:start", data);
  });

  socket.on("typing:stop", (data) => {
    socket.broadcast.emit("typing:stop", data);
  });

  // 🔹 Mark message as read
  socket.on("message:read", async (msgId) => {
    await Message.findByIdAndUpdate(msgId, { read: true });
    io.emit("message:read", msgId);
  });

  // 🔹 Handle user disconnect (set offline)
  socket.on("disconnect", async () => {
    console.log("User disconnected", socket.id);
    const user = await User.findOne({ socketId: socket.id });
    if (user) {
      user.online = false;
      user.socketId = null;
      await user.save();
      io.emit("user:status", { userId: user._id, online: false });
    }
  });
});

// --- DB Connection ---
mongoose
  .connect(process.env.MongoDB_URL)
  .then(() => {
    server.listen(5000, () => console.log("Server running on 5000"));
  });
