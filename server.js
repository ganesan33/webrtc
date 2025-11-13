const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
require("dotenv").config(); // Optional: for environment variables

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

// Store connected users
const users = new Map();

// Optional: Azure Speech SDK on server-side
// Uncomment if you want to handle transcription on backend
/*
const sdk = require("microsoft-cognitiveservices-speech-sdk");

function getAzureSpeechConfig(language = "ta-IN") {
    const speechConfig = sdk.SpeechConfig.fromSubscription(
        process.env.AZURE_SPEECH_KEY,
        process.env.AZURE_SPEECH_REGION
    );
    speechConfig.speechRecognitionLanguage = language;
    return speechConfig;
}
*/

// API endpoint to get Azure credentials (more secure than exposing in client)
app.get("/api/speech-token", (req, res) => {
    const key = process.env.AZURE_SPEECH_KEY;
    const region = process.env.AZURE_SPEECH_REGION;
    
    if (!key || !region) {
        return res.status(500).json({ error: "Azure credentials not configured" });
    }
    
    // In production, you should use Azure's token exchange endpoint
    // This is a simplified version
    res.json({
        key: key,
        region: region
    });
});

io.on("connection", (socket) => {
    console.log("🔗 A user connected:", socket.id);
    
    // Add user to the list
    users.set(socket.id, { 
        id: socket.id, 
        name: `User ${socket.id.substring(0, 5)}` 
    });
    
    // Send updated user list to all clients
    io.emit("users-list", Array.from(users.values()));

    // Handle call request
    socket.on("call-request", ({ to, from, fromName }) => {
        console.log(`📞 Call request from ${from} to ${to}`);
        io.to(to).emit("incoming-call", { from, fromName });
    });

    // Handle call accepted
    socket.on("call-accepted", ({ to }) => {
        console.log(`✅ Call accepted by ${socket.id} to ${to}`);
        io.to(to).emit("call-accepted", { from: socket.id });
    });

    // Handle call rejected
    socket.on("call-rejected", ({ to }) => {
        console.log(`❌ Call rejected by ${socket.id}`);
        io.to(to).emit("call-rejected");
    });

    // WebRTC signaling
    socket.on("offer", ({ offer, to }) => {
        console.log(`📤 Sending offer from ${socket.id} to ${to}`);
        io.to(to).emit("offer", { offer, from: socket.id });
    });

    socket.on("answer", ({ answer, to }) => {
        console.log(`📥 Sending answer from ${socket.id} to ${to}`);
        io.to(to).emit("answer", { answer, from: socket.id });
    });

    socket.on("ice-candidate", ({ candidate, to }) => {
        io.to(to).emit("ice-candidate", { candidate, from: socket.id });
    });

    // Handle TTS audio transmission
    socket.on("tts-audio", ({ to, audioData, text }) => {
        console.log(`🎤 TTS audio from ${socket.id} to ${to}: "${text}"`);
        io.to(to).emit("tts-audio", { audioData, text });
    });

    // Handle call end
    socket.on("end-call", ({ to }) => {
        console.log(`🛑 Call ended by ${socket.id}`);
        if (to) {
            io.to(to).emit("call-ended");
        }
    });

    socket.on("disconnect", () => {
        console.log("❌ A user disconnected:", socket.id);
        users.delete(socket.id);
        io.emit("users-list", Array.from(users.values()));
    });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
});