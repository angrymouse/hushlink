# VEIL — How It Works

## What It Is

You set a few secret phrases. Your phone listens. If it hears one, it silently calls for help and streams your coordinates. The attacker doesn't know whether the alarm triggered or not. No recordings. No storage. Provably.

## Alignment With the Original Vision

The original idea:
> Everyone should have easy and deniable on-hand ways of calling the police. You pre-select a few secret words. When your device hears these words, it silently auto calls 911 and streams your real-time location. The device provably has no RAM, only at most a few kB cache, and anyone can inspect and verify that this is true.

**What matches conceptually:**
- Secret phrases
- Silent trigger model
- Privacy-first streaming instead of recording
- Background-call framing via WebRTC

**What is still incomplete in the code:**
- phrase storage is not real Argon2id yet
- phrase detection is not end-to-end yet
- alerts, SMS, and live location are still simulated
- the current client is a web prototype, not a mobile app

---

## Architecture: Why WebRTC

### The Problem

Mobile operating systems (iOS and Android) kill background processes. If the app is in the background, it gets frozen within 30 seconds to 3 minutes. The microphone is cut. There's nothing to listen with. This means: if you put the phone in your pocket or the screen turns off, VEIL is dead.

### The Solution: Act Like a Phone Call

```text
Phone / Browser                    VEIL Encore Backend
  |                                       |
  | ── WebRTC PeerConnection ────────────>|
  |    (audio track attached)             |
  |                                       |
  |    OS sees: "active call"             | Server receives audio stream
  |    → better background survival       | → Opus decode
  |    → microphone stays active longer   | → PCM ring buffer
  |                                       | → optional whisper.cpp STT
```

**Why this is the right transport direction:**
1. A WebRTC connection with an audio track = the OS treats it as a VoIP call
2. That gives the app a stronger background execution story than plain browser timers or polling
3. The backend receives a real live audio stream instead of fake connection timers
4. The same transport can later support a real mobile client

**What the OS sees:**
- An active VoIP call (green bar on iOS, persistent notification on Android)
- Indistinguishable from a regular FaceTime / WhatsApp / Telegram call

**What the attacker sees:**
- Nothing, if the phone is in a pocket
- If looking at the screen — an active call/session indicator

### Where Speech Is Processed

```text
Phone / Browser               Encore Backend
  |                               |
  |  RTP/Opus audio  ────────────>|  Pion WebRTC receiver
  |                               |  ↓
  |                               |  Opus decode
  |                               |  ↓
  |                               |  PCM ring buffer
  |                               |  ↓
  |                               |  optional whisper.cpp STT
  |                               |
  |  ON THE CLIENT:               |  ON THE SERVER:
  |  - 0 app-managed audio files  |  - in-memory audio buffer
  |  - audio leaves via WebRTC    |  - no file writes in the hot path
  |  - no local STT today         |  - testing logs can show frame stats
```

Audio is streamed via WebRTC. The backend receives Opus packets, decodes them, and keeps a rolling in-memory PCM buffer for STT work. The alert workflow is not fully wired yet.

### What Happens When a Phrase Is Detected

```text
1. Backend detects a phrase match
2. Backend signals the client
3. Client starts the alert workflow
4. Location sharing and contact notifications begin
5. Cancel window applies
```

This is still the intended flow, not the fully implemented one.

---

## Current State of the Prototype

### What actually works in the code:
- **Web Audio API** — real microphone capture via `getUserMedia()`, visualization via `AnalyserNode`, zero storage
- **Zustand store** — full state management across all screens, phrases, contacts, configuration
- **8 interactive screens** — complete flow from welcome through armed
- **Connection flow UI** — the armed screen reflects the real backend connection state
- **Call bar** — iOS-style green bar with a live uptime timer
- **System status panel** — backend status, server STT, latency, buffer, persistent storage
- **Alert simulation** — countdown → active state, colors shift green → amber → red across the entire UI
- **Waveform** — responds to real sound when microphone access is granted
- **WebRTC ingest** — the browser creates an `RTCPeerConnection` and posts its offer to `apps/server`
- **Go ingest path** — the Encore service accepts the offer, receives RTP/Opus audio, and decodes it to PCM

### What is simulated or incomplete:
- **Phrase detection** — the "Simulate Phrase Detection" button triggers the alert flow, but there is no real speech-to-text matching against stored phrases yet.
- **STT-driven alerts** — audio transport is real, but transcription is not yet tied to the alert workflow.
- **SMS / 911** — the alert flow works visually, but no messages are actually sent.
- **Mobile keepalive guarantees** — the transport is correct, but the current client is still a browser app rather than a CallKit / ConnectionService mobile app.

### What is needed for production:
1. **Real phrase matching** — compare STT output against stored phrases
2. **React Native client** — port to mobile with `react-native-webrtc`
3. **CallKit (iOS) / ConnectionService (Android)** — so the OS treats the session as a call
4. **SMS / alert dispatch** — native or API-driven notifications
5. **Hardened secret storage** — replace browser `localStorage`
6. **Observability and runtime hardening** — production-safe logging, deployment, and trace handling

---

## Privacy Model: How to Prove There Is No Recording

### On the device:
- Audio → WebRTC stream → leaves the device immediately
- What stays on the device: 0 bytes of audio, 0 transcripts
- What is stored: prototype phrase entries, contacts, configuration
- Pipeline: open source and auditable, but still prototype-grade

### On the server:
- Audio → STT → text tokens → phrase match → discard
- Volatile buffer: small in-memory rolling PCM buffer
- No audio files written in the ingest path
- Optional decoded-frame stats logging for local testing
- Server can be self-hosted

### Provability:
- Entire pipeline is open source
- Client and server can both be audited directly
- The hot audio path is simple enough to inspect
- Deployment integrity and mobile guarantees still need real production work

---

*VEIL v1.0 prototype. Deployed: https://veil-web-five.vercel.app*
*Repo: https://github.com/Alexcitten/veil*
