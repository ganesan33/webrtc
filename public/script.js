const socket = io();

// State Management
let localStream = null;
let peerConnection = null;
let remoteAudio = new Audio();
let localRecognizer = null;
let remoteRecognizer = null;
let captionsEnabled = false;
let currentPeerId = null;
let mySocketId = null;
let audioContextLocal = null;
let audioContextRemote = null;
let azureConfig = null;

// UI Elements
const usersListDiv = document.getElementById("usersList");
const endCallButton = document.getElementById("endCall");
const toggleCaptionsButton = document.getElementById("toggleCaptions");
const languageSelect = document.getElementById("languageSelect");
const statusText = document.getElementById("status");
const localLevel = document.getElementById("localLevel");
const remoteLevel = document.getElementById("remoteLevel");
const localCaptionDiv = document.getElementById("localCaption");
const remoteCaptionDiv = document.getElementById("remoteCaption");
const callModal = document.getElementById("callModal");
const callerNameText = document.getElementById("callerName");
const acceptCallButton = document.getElementById("acceptCall");
const rejectCallButton = document.getElementById("rejectCall");

// Text to Speech Elements
const ttsText = document.getElementById("ttsText");
const ttsVoiceSelect = document.getElementById("ttsVoiceSelect");
const sendTTSButton = document.getElementById("sendTTS");
const previewTTSButton = document.getElementById("previewTTS");

// ICE Configuration
const iceConfig = {
    iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        {
            urls: "turn:openrelay.metered.ca:80",
            username: "openrelayproject",
            credential: "openrelayproject"
        }
    ]
};

// Fetch Azure credentials from server (More secure approach)
async function fetchAzureCredentials() {
    try {
        const response = await fetch('/api/speech-token');
        const data = await response.json();
        azureConfig = data;
        console.log("✅ Azure credentials loaded");
    } catch (error) {
        console.error("Failed to fetch Azure credentials:", error);
        alert("Failed to load Azure credentials. Please ensure:\n1. Server is running\n2. .env file is configured\n3. Azure credentials are valid");
        azureConfig = null;
    }
}

// Initialize Azure credentials on page load
fetchAzureCredentials();

// Get Speech Config with current language
function getSpeechConfig() {
    if (!azureConfig) {
        throw new Error("Azure credentials not loaded");
    }
    const speechConfig = SpeechSDK.SpeechConfig.fromSubscription(
        azureConfig.key,
        azureConfig.region
    );
    speechConfig.speechRecognitionLanguage = languageSelect.value;
    return speechConfig;
}

// ========================
// SOCKET EVENT LISTENERS
// ========================

socket.on("connect", () => {
    mySocketId = socket.id;
    console.log("Connected with ID:", mySocketId);
});

socket.on("users-list", (users) => {
    renderUsersList(users);
});

socket.on("incoming-call", ({ from, fromName }) => {
    currentPeerId = from;
    callerNameText.textContent = `${fromName} is calling...`;
    callModal.classList.add("show");
});

socket.on("call-accepted", async ({ from }) => {
    console.log("Call accepted by:", from);
    await createOffer(from);
});

socket.on("call-rejected", () => {
    alert("Call was rejected");
    resetCall();
});

socket.on("offer", async ({ offer, from }) => {
    console.log("Received offer from:", from);
    currentPeerId = from;
    await handleOffer(offer, from);
});

socket.on("answer", async ({ answer }) => {
    console.log("Received answer");
    if (peerConnection) {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
    }
});

socket.on("ice-candidate", async ({ candidate }) => {
    if (peerConnection && candidate) {
        try {
            await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (error) {
            console.error("Error adding ICE candidate:", error);
        }
    }
});

socket.on("call-ended", () => {
    alert("Call ended by remote user");
    resetCall();
});

// Handle incoming TTS audio
socket.on("tts-audio", ({ audioData, text }) => {
    console.log("Received TTS audio:", text);
    playReceivedTTS(audioData, text);
});

// ========================
// USER LIST FUNCTIONS
// ========================

function renderUsersList(users) {
    if (users.length === 0) {
        usersListDiv.innerHTML = '<p class="info">No users online</p>';
        return;
    }

    usersListDiv.innerHTML = users.map(user => {
        const isSelf = user.id === mySocketId;
        return `
            <div class="user-card ${isSelf ? 'self' : ''}" data-id="${user.id}">
                <h3>${isSelf ? '👤 You' : '👥 ' + user.name}</h3>
                <p>${user.id.substring(0, 8)}...</p>
                ${isSelf ? '<p style="color: #27ae60; font-weight: bold;">● Online</p>' : '<p style="color: #3498db;">Click to call</p>'}
            </div>
        `;
    }).join('');

    // Add click listeners to user cards
    document.querySelectorAll('.user-card:not(.self)').forEach(card => {
        card.addEventListener('click', () => {
            const userId = card.dataset.id;
            initiateCall(userId);
        });
    });
}

// ========================
// CALL MANAGEMENT FUNCTIONS
// ========================

async function initiateCall(userId) {
    if (!localStream) {
        try {
            localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            setupLocalAudioMonitoring();
        } catch (error) {
            console.error("Error accessing microphone:", error);
            alert("Please allow microphone access to make a call");
            return;
        }
    }

    currentPeerId = userId;
    const fromName = `User ${mySocketId.substring(0, 5)}`;
    socket.emit("call-request", { to: userId, from: mySocketId, fromName });
    statusText.textContent = "📞 Calling...";
    statusText.classList.add("connected");
}

acceptCallButton.addEventListener("click", async () => {
    callModal.classList.remove("show");

    try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setupLocalAudioMonitoring();
        socket.emit("call-accepted", { to: currentPeerId });
        updateUIForActiveCall();
    } catch (error) {
        console.error("Error accepting call:", error);
        alert("Failed to access microphone");
    }
});

rejectCallButton.addEventListener("click", () => {
    socket.emit("call-rejected", { to: currentPeerId });
    callModal.classList.remove("show");
    currentPeerId = null;
});

async function createOffer(peerId) {
    peerConnection = new RTCPeerConnection(iceConfig);
    setupPeerConnectionHandlers(peerId);

    localStream.getTracks().forEach(track => {
        peerConnection.addTrack(track, localStream);
    });

    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);
    socket.emit("offer", { offer, to: peerId });

    updateUIForActiveCall();
}

async function handleOffer(offer, peerId) {
    peerConnection = new RTCPeerConnection(iceConfig);
    setupPeerConnectionHandlers(peerId);

    localStream.getTracks().forEach(track => {
        peerConnection.addTrack(track, localStream);
    });

    await peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    socket.emit("answer", { answer, to: peerId });

    updateUIForActiveCall();
}

function setupPeerConnectionHandlers(peerId) {
    peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
            socket.emit("ice-candidate", { candidate: event.candidate, to: peerId });
        }
    };

    peerConnection.ontrack = (event) => {
        console.log("Received remote track");
        remoteAudio.srcObject = event.streams[0];
        remoteAudio.play().catch(e => console.error("Error playing audio:", e));
        setupRemoteAudioMonitoring(event.streams[0]);
    };

    peerConnection.onconnectionstatechange = () => {
        console.log("Connection state:", peerConnection.connectionState);
        if (peerConnection.connectionState === "connected") {
            statusText.textContent = "✅ Connected";
        }
    };
}

endCallButton.addEventListener("click", () => {
    socket.emit("end-call", { to: currentPeerId });
    resetCall();
});

function resetCall() {
    // Close peer connection
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }

    // Stop local stream
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }

    // Stop recognizers
    if (localRecognizer) {
        localRecognizer.stopContinuousRecognitionAsync();
        localRecognizer.close();
        localRecognizer = null;
    }
    if (remoteRecognizer) {
        remoteRecognizer.stopContinuousRecognitionAsync();
        remoteRecognizer.close();
        remoteRecognizer = null;
    }

    // Close audio contexts
    if (audioContextLocal) {
        audioContextLocal.close();
        audioContextLocal = null;
    }
    if (audioContextRemote) {
        audioContextRemote.close();
        audioContextRemote = null;
    }

    // Reset UI
    statusText.textContent = "🔴 Not Connected";
    statusText.classList.remove("connected");
    endCallButton.disabled = true;
    toggleCaptionsButton.disabled = true;
    languageSelect.disabled = true;
    captionsEnabled = false;
    toggleCaptionsButton.textContent = "📝 Enable Captions";

    localLevel.textContent = "";
    remoteLevel.textContent = "";
    localCaptionDiv.innerHTML = "";
    remoteCaptionDiv.innerHTML = "";

    // Reset TTS
    ttsText.value = "";
    ttsText.disabled = true;
    ttsVoiceSelect.disabled = true;
    sendTTSButton.disabled = true;
    previewTTSButton.disabled = true;

    currentPeerId = null;
}

function updateUIForActiveCall() {
    statusText.textContent = "📞 In Call";
    statusText.classList.add("connected");
    endCallButton.disabled = false;
    toggleCaptionsButton.disabled = false;
    languageSelect.disabled = false;
    ttsText.disabled = false;
    ttsVoiceSelect.disabled = false;
    sendTTSButton.disabled = false;
    previewTTSButton.disabled = false;
}

// ========================
// AUDIO MONITORING FUNCTIONS
// ========================

function setupLocalAudioMonitoring() {
    if (audioContextLocal) {
        audioContextLocal.close();
    }
    audioContextLocal = new AudioContext();
    monitorAudioLevel(localStream, localLevel, "Your Volume", audioContextLocal);
}

function setupRemoteAudioMonitoring(stream) {
    if (audioContextRemote) {
        audioContextRemote.close();
    }
    audioContextRemote = new AudioContext();
    monitorAudioLevel(stream, remoteLevel, "Remote Volume", audioContextRemote);
}

function monitorAudioLevel(stream, element, label, audioContext) {
    const analyser = audioContext.createAnalyser();
    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);

    analyser.fftSize = 256;
    const dataArray = new Uint8Array(analyser.frequencyBinCount);

    function update() {
        analyser.getByteFrequencyData(dataArray);
        const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
        const level = Math.round(avg);
        element.textContent = `${label}: ${level} ${level < 5 ? "🔇 (Muted)" : "🔊"}`;

        if (element.parentElement) {
            requestAnimationFrame(update);
        }
    }

    update();
}

// ========================
// SPEECH RECOGNITION FUNCTIONS
// ========================

function startRecognition(stream, element, isLocal) {
    try {
        const speechConfig = getSpeechConfig();

        // Create audio config from stream
        const audioConfig = SpeechSDK.AudioConfig.fromStreamInput(stream);
        const recognizer = new SpeechSDK.SpeechRecognizer(speechConfig, audioConfig);

        recognizer.recognizing = (_, event) => {
            if (event.result.reason === SpeechSDK.ResultReason.RecognizingSpeech) {
                const prefix = isLocal ? "🎤 You:" : "🔊 Remote:";
                element.innerHTML = `<div style="color: #999; font-style: italic;">${prefix} ${event.result.text}</div>`;
            }
        };

        recognizer.recognized = (_, event) => {
            if (event.result.reason === SpeechSDK.ResultReason.RecognizedSpeech && event.result.text) {
                const prefix = isLocal ? "🎤 You:" : "🔊 Remote:";
                const timestamp = new Date().toLocaleTimeString();
                const finalText = `<div style="margin-bottom: 10px;"><strong>${prefix}</strong> ${event.result.text} <span style="color: #999; font-size: 12px;">[${timestamp}]</span></div>`;

                // Append to existing content
                const currentContent = element.innerHTML.replace(/<div style="color: #999.*?<\/div>/, '');
                element.innerHTML = currentContent + finalText;
                element.scrollTop = element.scrollHeight;
            }
        };

        recognizer.canceled = (_, event) => {
            console.error("Recognition canceled:", event.errorDetails);
        };

        recognizer.startContinuousRecognitionAsync(
            () => console.log("Recognition started for", isLocal ? "local" : "remote"),
            (error) => console.error("Failed to start recognition:", error)
        );

        return recognizer;
    } catch (error) {
        console.error("Error setting up recognition:", error);
        alert("Failed to start transcription. Please check Azure credentials.");
        return null;
    }
}

toggleCaptionsButton.addEventListener("click", () => {
    if (!azureConfig) {
        alert("Azure credentials not loaded. Please refresh the page.");
        return;
    }

    captionsEnabled = !captionsEnabled;
    toggleCaptionsButton.textContent = captionsEnabled ? "📝 Disable Captions" : "📝 Enable Captions";

    if (captionsEnabled) {
        localCaptionDiv.innerHTML = "";
        remoteCaptionDiv.innerHTML = "";

        if (localStream) {
            localRecognizer = startRecognition(localStream, localCaptionDiv, true);
        }

        if (remoteAudio.srcObject) {
            remoteRecognizer = startRecognition(remoteAudio.srcObject, remoteCaptionDiv, false);
        }
    } else {
        if (localRecognizer) {
            localRecognizer.stopContinuousRecognitionAsync();
            localRecognizer.close();
            localRecognizer = null;
        }
        if (remoteRecognizer) {
            remoteRecognizer.stopContinuousRecognitionAsync();
            remoteRecognizer.close();
            remoteRecognizer = null;
        }
        localCaptionDiv.innerHTML = "";
        remoteCaptionDiv.innerHTML = "";
    }
});

languageSelect.addEventListener("change", () => {
    const lang = languageSelect.value;
    const voiceOptions = ttsVoiceSelect.options;

    // Try to find matching voice
    for (let i = 0; i < voiceOptions.length; i++) {
        if (voiceOptions[i].value.startsWith(lang.substring(0, 5))) {
            ttsVoiceSelect.selectedIndex = i;
            break;
        }
    }

    if (captionsEnabled) {
        // Restart recognition with new language
        toggleCaptionsButton.click(); // Disable
        setTimeout(() => toggleCaptionsButton.click(), 500); // Re-enable
    }
});

// ========================
// TEXT TO SPEECH FUNCTIONS
// ========================

async function synthesizeSpeech(text, voiceName) {
    if (!azureConfig) {
        alert("Azure credentials not loaded");
        return null;
    }

    if (!text.trim()) {
        alert("Please enter some text");
        return null;
    }

    try {
        const speechConfig = SpeechSDK.SpeechConfig.fromSubscription(
            azureConfig.key,
            azureConfig.region
        );
        speechConfig.speechSynthesisVoiceName = voiceName;

        // Use audio config for in-memory synthesis
        const synthesizer = new SpeechSDK.SpeechSynthesizer(speechConfig, null);

        return new Promise((resolve, reject) => {
            synthesizer.speakTextAsync(
                text,
                (result) => {
                    if (result.reason === SpeechSDK.ResultReason.SynthesizingAudioCompleted) {
                        console.log("Speech synthesized successfully");
                        const audioData = result.audioData;
                        synthesizer.close();
                        resolve(audioData);
                    } else {
                        console.error("Speech synthesis failed:", result.errorDetails);
                        synthesizer.close();
                        reject(new Error(result.errorDetails));
                    }
                },
                (error) => {
                    console.error("Speech synthesis error:", error);
                    synthesizer.close();
                    reject(error);
                }
            );
        });
    } catch (error) {
        console.error("Error synthesizing speech:", error);
        alert("Failed to synthesize speech");
        return null;
    }
}

function playAudioData(audioData) {
    const blob = new Blob([audioData], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);

    audio.onended = () => {
        URL.revokeObjectURL(url);
    };

    audio.play().catch(e => console.error("Error playing audio:", e));
    return audio;
}

function playReceivedTTS(audioDataArray, text) {
    const uint8Array = new Uint8Array(audioDataArray);
    const blob = new Blob([uint8Array], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);

    // Show notification
    remoteCaptionDiv.innerHTML += `<div style="margin-bottom: 10px; background: #e3f2fd; padding: 10px; border-radius: 5px;">
        <strong>🔊 Remote TTS:</strong> ${text}
    </div>`;
    remoteCaptionDiv.scrollTop = remoteCaptionDiv.scrollHeight;

    audio.onended = () => {
        URL.revokeObjectURL(url);
    };

    audio.play().catch(e => console.error("Error playing received TTS:", e));
}

previewTTSButton.addEventListener("click", async () => {
    const text = ttsText.value.trim();
    const voice = ttsVoiceSelect.value;

    if (!text) {
        alert("Please enter some text");
        return;
    }

    previewTTSButton.disabled = true;
    previewTTSButton.textContent = "⏳ Generating...";

    try {
        const audioData = await synthesizeSpeech(text, voice);
        if (audioData) {
            playAudioData(audioData);

            // Show in local captions
            localCaptionDiv.innerHTML += `<div style="margin-bottom: 10px; background: #e8f5e9; padding: 10px; border-radius: 5px;">
                <strong>🎤 You (TTS):</strong> ${text}
            </div>`;
            localCaptionDiv.scrollTop = localCaptionDiv.scrollHeight;
        }
    } catch (error) {
        alert("Failed to preview speech");
    } finally {
        previewTTSButton.disabled = false;
        previewTTSButton.textContent = "▶️ Preview";
    }
});

sendTTSButton.addEventListener("click", async () => {
    const text = ttsText.value.trim();
    const voice = ttsVoiceSelect.value;

    if (!text) {
        alert("Please enter some text");
        return;
    }

    if (!currentPeerId) {
        alert("No active call");
        return;
    }

    sendTTSButton.disabled = true;
    sendTTSButton.textContent = "⏳ Sending...";

    try {
        const audioData = await synthesizeSpeech(text, voice);
        if (audioData) {
            // Play locally
            playAudioData(audioData);

            // Send to remote user
            const audioArray = Array.from(new Uint8Array(audioData));
            socket.emit("tts-audio", {
                to: currentPeerId,
                audioData: audioArray,
                text: text
            });

            // Show in local captions
            localCaptionDiv.innerHTML += `<div style="margin-bottom: 10px; background: #e8f5e9; padding: 10px; border-radius: 5px;">
                <strong>🎤 You (TTS):</strong> ${text} <span style="color: #27ae60;">✓ Sent</span>
            </div>`;
            localCaptionDiv.scrollTop = localCaptionDiv.scrollHeight;

            // Clear text area
            ttsText.value = "";
        }
    } catch (error) {
        alert("Failed to send speech");
    } finally {
        sendTTSButton.disabled = false;
        sendTTSButton.textContent = "🎤 Send Speech";
    }
});