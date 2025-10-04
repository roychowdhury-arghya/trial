// Import Firebase modules for v9 syntax
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { getAuth, signInAnonymously, signInWithCustomToken } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

// Global variables for Firebase setup
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-app-id';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : null;
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;

// --- DOM Elements ---
const toggleMicButton = document.getElementById('toggle-mic');
const micStatusText = document.getElementById('mic-status-text');
const micIcon = document.getElementById('mic-icon');
const currentCaption = document.getElementById('current-caption');
const loadingSpinner = document.getElementById('loading-spinner');
const captionHistory = document.getElementById('caption-history');
const statusLog = document.getElementById('status-log');
const sourceLanguageSelect = document.getElementById('source-language');
const targetLanguageSelect = document.getElementById('target-language');
const themeToggle = document.getElementById('theme-toggle');
const sourceTextDisplay = document.getElementById('source-text');
const sizeIncreaseButton = document.getElementById('size-increase');
const sizeDecreaseButton = document.getElementById('size-decrease');
const moonIcon = document.getElementById('moon-icon');
const sunIcon = document.getElementById('sun-icon');
const launchViewerButton = document.getElementById('launch-viewer');
const contextSelector = document.getElementById('context-selector');
const clearHistoryButton = document.getElementById('clear-history');
// NEW: VU Meter Elements
const vuMeter = document.getElementById('vu-meter');
const vuBars = [
    document.getElementById('vu-bar-1'),
    document.getElementById('vu-bar-2'),
    document.getElementById('vu-bar-3')
];


// --- State Variables ---
let recognition;
let isListening = false;
let isProcessing = false;
let currentFontSizePx = 40;
const FONT_SIZE_STEP = 5;
const MAX_FONT_SIZE = 80;
const MIN_FONT_SIZE = 25;

// NEW: Audio Visualization State
let audioContext;
let analyser;
let microphoneStream;
let animationFrameId; // To stop the VU meter drawing loop

const GEMINI_API_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=`;
const API_KEY = "AIzaSyBSXlBab087ifMqXRbXCF4B3I6p-SzNtr8"; // Canvas will inject the API key

// --- Utility Functions ---

/**
 * Updates the system status log with timestamp.
 * @param {string} message - The status message.
 * @param {string} [color='text-gray-400'] - Tailwind CSS text color class.
 */
function updateStatus(message, color = 'text-gray-400') {
    statusLog.innerHTML = `<p class="${color}">${new Date().toLocaleTimeString()} - ${message}</p>`;
}

/**
 * Handles exponential backoff for fetch retries.
 * @param {Function} fn - The function to retry (e.g., fetch call).
 * @param {number} maxRetries - Maximum number of retries.
 * @returns {Promise<Response>}
 */
async function fetchWithRetry(fn, maxRetries = 3) {
    for (let i = 0; i < maxRetries; i++) {
        try {
            return await fn();
        } catch (error) {
            if (i === maxRetries - 1) throw error;
            const delay = Math.pow(2, i) * 1000 + Math.random() * 1000;
            updateStatus(`API call failed. Retrying in ${Math.round(delay / 1000)}s...`, 'text-yellow-500');
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}

// --- NEW: VU METER LOGIC ---

/**
 * Updates the visual state of the VU meter bars based on volume.
 * @param {number} volume - The average volume level (0-255).
 */
function updateVuBars(volume) {
    // Reset all bars
    vuBars.forEach(bar => {
        bar.className = 'vu-bar';
    });

    // Thresholds: Low (60), Medium (90), High (120) out of 255
    if (volume > 60) {
        vuBars[0].classList.add('active-low');
    }
    if (volume > 90) {
        vuBars[1].classList.add('active-medium');
    }
    if (volume > 120) {
        vuBars[2].classList.add('active-high');
    }
}

/**
 * Continuously draws the VU meter by sampling the audio.
 */
function drawVuMeter() {
    if (!isListening || !analyser) {
        return;
    }

    const bufferLength = analyser.fftSize; // 2048
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);

    // Calculate the average volume (RMS proxy)
    let sum = 0;
    for (let i = 0; i < bufferLength; i++) {
        sum += dataArray[i];
    }
    const averageVolume = sum / bufferLength;

    updateVuBars(averageVolume);

    // Loop the drawing function
    animationFrameId = requestAnimationFrame(drawVuMeter);
}

/**
 * Starts the Web Audio API stream and visualization.
 */
async function startAudioAnalysis() {
    try {
        if (audioContext && audioContext.state === 'suspended') {
            await audioContext.resume();
        }

        if (!audioContext) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 2048; // Set for a good balance of frequency data

            microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const source = audioContext.createMediaStreamSource(microphoneStream);
            source.connect(analyser);

            updateStatus('Microphone audio stream connected for visualization.', 'text-green-500');
        }

        vuMeter.style.display = 'flex';
        drawVuMeter(); // Start the visualization loop
    } catch (err) {
        console.error('Error accessing microphone for VU Meter:', err);
        updateStatus('ERROR: Could not access microphone for visualization. Check permissions.', 'text-red-500');
        vuMeter.style.display = 'none';
    }
}

/**
 * Stops the Web Audio API stream and visualization.
 */
function stopAudioAnalysis() {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }
    vuMeter.style.display = 'none';
    updateVuBars(0); // Reset bars

    // Disconnect the stream
    if (microphoneStream) {
        microphoneStream.getTracks().forEach(track => track.stop());
        microphoneStream = null;
    }
    // Suspend the context to release resources
    if (audioContext) {
        audioContext.suspend();
    }
}

// --- ML/API Pipeline (unchanged for brevity, but relies on new contextSelector) ---

async function processAndTranslate(rawTranscript, targetLanguage) {
    if (isProcessing) return;

    const currentContext = contextSelector.value;

    currentCaption.textContent = '';
    sourceTextDisplay.textContent = 'Processing...';

    isProcessing = true;
    loadingSpinner.classList.remove('hidden');
    currentCaption.classList.add('hidden');
    updateStatus(`Processing: Simplification & Translation to ${targetLanguage} (Context: ${currentContext})...`, 'text-red-500');

    try {
        const systemPrompt = `You are a Real-time Captioning System's core ML engine. The content context is: **${currentContext}**. Your job is twofold: first, simplify the provided raw speech transcript into clear, concise, short sentences, removing filler words, repetitive phrases, and keeping only the core semantic meaning. The output should be easy-to-read, short text suitable for closed captioning. Second, translate this simplified English text into the target Indian language: ${targetLanguage}. You must only return a JSON object following the provided schema.`;

        const userQuery = `Raw transcript: "${rawTranscript}". Target language: ${targetLanguage}.`;

        const payload = {
            contents: [{ parts: [{ text: userQuery }] }],
            systemInstruction: {
                parts: [{ text: systemPrompt }]
            },
            generationConfig: {
                responseMimeType: "application/json",
                responseSchema: {
                    type: "OBJECT",
                    properties: {
                        "simplified_english_text": { "type": "STRING", "description": "The simplified and concise English version of the raw transcript." },
                        "translated_text": { "type": "STRING", "description": "The translation of the simplified English text into the target Indian language." }
                    },
                    "propertyOrdering": ["simplified_english_text", "translated_text"]
                }
            }
        };

        const fetchFn = () => fetch(GEMINI_API_URL + API_KEY, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const response = await fetchWithRetry(fetchFn);
        const result = await response.json();

        const jsonText = result.candidates?.[0]?.content?.parts?.[0]?.text;

        if (!jsonText) {
            throw new Error("API response was empty or malformed.");
        }

        const parsedData = JSON.parse(jsonText);
        const translatedCaption = parsedData.translated_text || 'Translation unavailable.';
        const simplifiedEnglish = parsedData.simplified_english_text || 'Simplification unavailable.';

        // --- Ui update ---

        currentCaption.textContent = translatedCaption;
        currentCaption.classList.remove('text-red-800', 'text-yellow-400', 'text-indigo-400', 'dark:text-indigo-300');
        currentCaption.classList.add('text-red-600', 'dark:text-red-400');

        sourceTextDisplay.textContent = simplifiedEnglish;
        sourceTextDisplay.classList.remove('italic', 'text-red-500');
        sourceTextDisplay.classList.add('font-medium');

        const historyItem = document.createElement('div');
        historyItem.className = 'py-3 px-4 bg-gray-200 dark:bg-gray-700 rounded-lg border-l-4 border-indigo-500 shadow-sm';
        historyItem.innerHTML = `
                    <p class="font-bold text-gray-900 dark:text-white text-base">${translatedCaption}</p>
                    <p class="text-xs text-gray-500 dark:text-gray-400 mt-1 italic">
                        Simplified English: ${simplifiedEnglish}
                    </p>
                `;
        captionHistory.prepend(historyItem);

        if (captionHistory.querySelector('p.italic.text-gray-500')) {
            captionHistory.querySelector('p.italic.text-gray-500').remove();
        }

        updateStatus(`Caption delivered in ${targetLanguage}.`, 'text-red-400');

    } catch (error) {
        console.error("Gemini API Error:", error);
        currentCaption.textContent = `Error: Could not process or translate. (${error.message.substring(0, 50)}...)`;
        currentCaption.classList.add('text-red-500');

        sourceTextDisplay.textContent = 'Error during processing.';
        sourceTextDisplay.classList.remove('font-medium');
        sourceTextDisplay.classList.add('italic', 'text-red-500');

        updateStatus(`Error in ML pipeline: ${error.message}`, 'text-red-500');
    } finally {
        isProcessing = false;
        loadingSpinner.classList.add('hidden');
        currentCaption.classList.remove('hidden');
        captionHistory.scrollTop = 0;
    }
}

// --- Speech Recognition (MODIFIED SETUP TO USE DYNAMIC SOURCE LANGUAGE) ---

function setupSpeechRecognition() {
    if (!('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) {
        updateStatus('ERROR: Your browser does does not support the Web Speech API. Please use Chrome or Edge.', 'text-red-500');
        toggleMicButton.disabled = true;
        return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SpeechRecognition();

    recognition.lang = sourceLanguageSelect.value;
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onstart = () => {
        isListening = true;
        // Start Audio Visualization
        startAudioAnalysis(); // NEW
        
        toggleMicButton.classList.remove('bg-indigo-600', 'hover:bg-red-600', 'hover:bg-indigo-700');
        toggleMicButton.classList.add('bg-red-600', 'hover:bg-red-700', 'blinking-mic');
        micStatusText.textContent = 'Listening...';
        updateStatus('Microphone is ON. Listening for speech.', 'text-green-500');
    };

    recognition.onend = () => {
        isListening = false;
        // Stop Audio Visualization
        stopAudioAnalysis(); // NEW

        toggleMicButton.classList.remove('bg-red-600', 'hover:bg-red-700', 'blinking-mic');
        toggleMicButton.classList.add('bg-indigo-600', 'hover:bg-indigo-700');
        micStatusText.textContent = 'Start';
        updateStatus('Microphone is OFF. Click to restart.', 'text-yellow-500');

        sourceTextDisplay.textContent = 'Simplified English will appear here.';
        sourceTextDisplay.classList.add('italic', 'text-gray-600', 'dark:text-gray-300');
        sourceTextDisplay.classList.remove('font-medium', 'text-red-500');
    };

    recognition.onresult = (event) => {
        let interimTranscript = '';
        let finalTranscript = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
            const transcript = event.results[i][0].transcript;
            if (event.results[i].isFinal) {
                finalTranscript += transcript;
            } else {
                interimTranscript += transcript;
            }
        }

        currentCaption.textContent = interimTranscript;
        currentCaption.classList.remove('text-red-600', 'dark:text-red-400');
        currentCaption.classList.add('text-indigo-600', 'dark:text-indigo-400');

        sourceTextDisplay.textContent = `Raw: "${interimTranscript}"`;
        sourceTextDisplay.classList.add('italic');
        sourceTextDisplay.classList.remove('font-medium');

        if (finalTranscript.length > 0) {
            updateStatus(`Raw Transcript Captured: "${finalTranscript}"`, 'text-white');
            processAndTranslate(finalTranscript.trim(), targetLanguageSelect.value);
        }
    };

    recognition.onerror = (event) => {
        console.error('Speech Recognition Error:', event.error);
        updateStatus(`ERROR: Speech Recognition failed. (${event.error})`, 'text-red-500');
        recognition.stop();
    };
}

// --- OTHER NEW FUNCTIONALITY (from previous response) ---

function clearHistory() {
    if (confirm("Are you sure you want to clear the entire caption history? This cannot be undone.")) {
        captionHistory.innerHTML = `
            <p class="text-gray-500 dark:text-gray-500 italic">Captions will appear here after each sentence is
                spoken and processed.</p>
        `;
        updateStatus('Caption history cleared.', 'text-blue-300');
    }
}

function launchViewer() {
    const viewerWindow = window.open("", "EkasrutiViewer", "width=800,height=200,resizable=yes,scrollbars=no,menubar=no,toolbar=no");
    if (!viewerWindow) {
        alert("Please allow pop-ups for this site to launch the viewer.");
        return;
    }

    const viewerHtml = `
        <!DOCTYPE html>
        <html lang="en" class="dark">
        <head>
            <title>Ekasruti Live Viewer</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <style>
                html, body {
                    margin: 0;
                    padding: 0;
                    width: 100%;
                    height: 100%;
                    background-color: #030712;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                }
                #live-caption-display {
                    color: #f87171;
                    font-size: ${currentFontSizePx + 20}px;
                    font-weight: 800;
                    text-align: center;
                    padding: 20px;
                    line-height: 1.5;
                    font-family: 'Inter', sans-serif;
                }
            </style>
        </head>
        <body>
            <p id="live-caption-display">${currentCaption.textContent}</p>
        </body>
        </html>
    `;
    viewerWindow.document.write(viewerHtml);
    viewerWindow.document.close();

    const channel = new BroadcastChannel('ekasruti_caption_channel');

    const updateViewer = (newText) => {
        channel.postMessage({ caption: newText, fontSize: currentFontSizePx + 20 });
    };

    const originalSetContent = currentCaption.textContent;
    Object.defineProperty(currentCaption, 'textContent', {
        set: function(value) {
            this.innerHTML = value;
            updateViewer(value);
        },
        get: function() {
            return this.innerHTML;
        }
    });

    updateStatus('Launched Full-Screen Viewer. Captions are now streaming to the new window.', 'text-indigo-400');

    const cleanupInterval = setInterval(() => {
        if (viewerWindow.closed) {
            clearInterval(cleanupInterval);
            channel.close();
            currentCaption.textContent = currentCaption.innerHTML;
            updateStatus('Full-Screen Viewer closed. Stream ended.', 'text-yellow-500');
        }
    }, 1000);
}


// theme change --- (unchanged)
function toggleTheme() {
    if (document.documentElement.classList.contains('dark')) {
        document.documentElement.classList.remove('dark');
        moonIcon.classList.add('hidden');
        sunIcon.classList.remove('hidden');
        localStorage.setItem('theme', 'light');
    } else {
        document.documentElement.classList.add('dark');
        moonIcon.classList.remove('hidden');
        sunIcon.classList.add('hidden');
        localStorage.setItem('theme', 'dark');
    }
}

// seting initial theme (unchanged)
function setInitialTheme() {
    const storedTheme = localStorage.getItem('theme');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;

    if (storedTheme === 'light' || (!storedTheme && !prefersDark)) {
        document.documentElement.classList.remove('dark');
        moonIcon.classList.add('hidden');
        sunIcon.classList.remove('hidden');
    } else {
        document.documentElement.classList.add('dark');
        moonIcon.classList.remove('hidden');
        sunIcon.classList.add('hidden');
    }
}

// --- Font Size Control Logic --- (unchanged)
function changeCaptionSize(direction) {
    if (direction === 'increase' && currentFontSizePx < MAX_FONT_SIZE) {
        currentFontSizePx += FONT_SIZE_STEP;
    } else if (direction === 'decrease' && currentFontSizePx > MIN_FONT_SIZE) {
        currentFontSizePx -= FONT_SIZE_STEP;
    }
    currentCaption.style.fontSize = `${currentFontSizePx}px`;
}


// --- Event Listeners and Initialization ---

toggleMicButton.addEventListener('click', () => {
    if (!recognition) {
        setupSpeechRecognition();
    }
    if (isListening) {
        recognition.stop();
    } else {
        try {
            setupSpeechRecognition();
            recognition.start();
        } catch (e) {
            console.error("Recognition start error:", e);
        }
    }
});

themeToggle.addEventListener('click', toggleTheme);
sizeIncreaseButton.addEventListener('click', () => changeCaptionSize('increase'));
sizeDecreaseButton.addEventListener('click', () => changeCaptionSize('decrease'));

launchViewerButton.addEventListener('click', launchViewer);
clearHistoryButton.addEventListener('click', clearHistory);
contextSelector.addEventListener('change', () => {
    updateStatus(`Context set to: ${contextSelector.value}. Future translations will be optimized for this domain.`, 'text-blue-300');
    if (isListening) {
        recognition.stop();
    }
});

sourceLanguageSelect.addEventListener('change', () => {
    if (isListening) {
        recognition.stop();
    }
    updateStatus(`Source language set to ${sourceLanguageSelect.options[sourceLanguageSelect.selectedIndex].text}.`, 'text-blue-300');
});

targetLanguageSelect.addEventListener('change', () => {
    updateStatus(`Target language changed to ${targetLanguageSelect.options[targetLanguageSelect.selectedIndex].text}.`, 'text-blue-300');
});


// Initialize Firebase (unchanged)
function initializeFirebase() {
    if (firebaseConfig) {
        const app = initializeApp(firebaseConfig);
        const auth = getAuth(app);
        const db = getFirestore(app);

        if (initialAuthToken) {
            signInWithCustomToken(auth, initialAuthToken)
                .then((userCredential) => {
                    console.log("Firebase signed in with custom token.", userCredential.user.uid);
                })
                .catch((error) => {
                    console.error("Firebase Auth Error (Custom Token):", error);
                });
        } else {
            signInAnonymously(auth)
                .then((userCredential) => {
                    console.log("Firebase signed in anonymously.", userCredential.user.uid);
                })
                .catch((error) => {
                    console.error("Firebase Auth Error (Anonymous):", error);
                });
        }
    } else {
        console.warn("Firebase config not available. Database features are disabled.");
    }
}

// Setup on window load (unchanged)
window.onload = () => {
    setInitialTheme();
    initializeFirebase();
    setupSpeechRecognition();
    currentCaption.style.fontSize = `${currentFontSizePx}px`;
};