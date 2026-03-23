/**
 * Hush Link backend client.
 *
 * Streams microphone audio to the Encore backend over WebRTC.
 * Audio is losslessly compressed and encrypted in the browser/app before being
 * sent over a reliable WebRTC data channel.
 */

import { Capacitor } from "@capacitor/core";
import {
  ENCRYPTED_AUDIO_DATA_CHANNEL_LABEL,
  EncryptedAudioTransport,
  fetchEncryptedAudioTransportConfig,
} from "@/lib/encryptedAudioTransport";

const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

const STATS_POLL_INTERVAL_MS = 1000;
const CONNECT_TIMEOUT_MS = 10000;
const ICE_GATHER_TIMEOUT_MS = 2000;
const NATIVE_ANDROID_MIC_BOOST_GAIN = 8;
const NATIVE_ANDROID_POST_COMPRESSOR_GAIN = 1.6;

export type BackendStatus = "disconnected" | "connecting" | "connected" | "error";
export type CaptureState = "inactive" | "live" | "muted" | "ended";

export interface BackendStats {
  chunks: number;
  bytesProcessed: number;
  bytesStored: number;
  uptime: number;
  sttLatency: number;
  bufferKb: string;
}

interface MatchResponse {
  matched: boolean;
  matched_phrase?: string;
  detected_at?: string | null;
}

interface SnoozeMatchResponse {
  suppressed_windows: number;
}

interface OfferResponse {
  sdp: string;
}

interface OfferRequest {
  session_id: string;
  sdp: string;
  phrases: string[];
  watch_channel_token?: string;
  watch_channel_owner_secret?: string;
}

interface CandidateRequest {
  session_id: string;
  candidate: string;
  sdp_mid: string;
  sdp_mline_index: number;
}

interface SessionConfig {
  phrases: string[];
  watchChannelToken?: string;
  watchChannelOwnerSecret?: string;
}

type StatusCallback = (status: BackendStatus) => void;
type StatsCallback = (stats: BackendStats) => void;
type MatchCallback = (matchedPhrase: string) => void;
type CaptureStateCallback = (state: CaptureState) => void;

function getServerBaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_SERVER_BASE_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/$/, "");
  }

  return "";
}

function createSessionId(): string {
  const randomId =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  return `web-${randomId}`;
}

function shouldDisableNativeAudioProcessing(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

async function postJSON<T>(baseUrl: string, path: string, body: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "";
    let detail = response.statusText;

    if (!contentType.includes("text/html")) {
      try {
        const text = await response.text();
        if (text.length < 300) {
          detail = text || response.statusText;
        }
      } catch {
        // Ignore response-body parsing failures for error paths.
      }
    }

    throw new Error(
      response.status === 404
        ? "Backend server not reachable. Is the Encore server running?"
        : `Request to ${path} failed (${response.status}): ${detail}`,
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text.trim()) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

function waitForIceGatheringComplete(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const handleChange = () => {
      if (pc.iceGatheringState === "complete") {
        pc.removeEventListener("icegatheringstatechange", handleChange);
        resolve();
      }
    };

    pc.addEventListener("icegatheringstatechange", handleChange);
  });
}

async function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  await Promise.race([
    waitForIceGatheringComplete(pc),
    new Promise<void>((resolve) => {
      setTimeout(resolve, ICE_GATHER_TIMEOUT_MS);
    }),
  ]);
}

function waitForConnected(pc: RTCPeerConnection): Promise<void> {
  if (pc.connectionState === "connected") {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `Timed out waiting for WebRTC connection (connection=${pc.connectionState}, ice=${pc.iceConnectionState}, gathering=${pc.iceGatheringState})`,
        ),
      );
    }, CONNECT_TIMEOUT_MS);

    const handleConnectionStateChange = () => {
      if (pc.connectionState === "connected") {
        cleanup();
        resolve();
        return;
      }

      if (pc.connectionState === "failed" || pc.connectionState === "disconnected" || pc.connectionState === "closed") {
        cleanup();
        reject(new Error(`WebRTC connection ${pc.connectionState} (ice=${pc.iceConnectionState})`));
      }
    };

    const handleIceStateChange = () => {
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        cleanup();
        resolve();
        return;
      }

      if (
        pc.iceConnectionState === "failed" ||
        pc.iceConnectionState === "disconnected" ||
        pc.iceConnectionState === "closed"
      ) {
        cleanup();
        reject(new Error(`ICE connection ${pc.iceConnectionState} (peer=${pc.connectionState})`));
      }
    };

    const cleanup = () => {
      clearTimeout(timeout);
      pc.removeEventListener("connectionstatechange", handleConnectionStateChange);
      pc.removeEventListener("iceconnectionstatechange", handleIceStateChange);
    };

    pc.addEventListener("connectionstatechange", handleConnectionStateChange);
    pc.addEventListener("iceconnectionstatechange", handleIceStateChange);
  });
}

class BackendClient {
  private captureStream: MediaStream | null = null;
  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private onStatus: StatusCallback | null = null;
  private onStats: StatsCallback | null = null;
  private onMatch: MatchCallback | null = null;
  private onCaptureState: CaptureStateCallback | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private connectedAt = 0;
  private intentionalClose = false;
  private sessionId: string | null = null;
  private baseUrl: string | null = null;
  private answerApplied = false;
  private pendingCandidates: CandidateRequest[] = [];
  private matchPollInFlight = false;
  private ready = false;
  private localTrackCleanup: (() => void) | null = null;
  private audioPipelineCleanup: (() => void) | null = null;
  private encryptedAudioTransport: EncryptedAudioTransport | null = null;
  private activeConfigKey: string | null = null;

  setCallbacks(
    onStatus: StatusCallback,
    onStats: StatsCallback,
    onMatch?: MatchCallback,
    onCaptureState?: CaptureStateCallback,
  ) {
    this.onStatus = onStatus;
    this.onStats = onStats;
    this.onMatch = onMatch ?? null;
    this.onCaptureState = onCaptureState ?? null;
  }

  async connect(phrases: string[] = [], watchChannelToken?: string, watchChannelOwnerSecret?: string): Promise<void> {
    const sessionConfig = this.normalizeSessionConfig(phrases, watchChannelToken, watchChannelOwnerSecret);
    const sessionConfigKey = JSON.stringify(sessionConfig);
    const connectionState = this.pc?.connectionState;

    if (this.pc && (connectionState === "new" || connectionState === "connecting" || connectionState === "connected")) {
      if (this.activeConfigKey === sessionConfigKey) {
        this.syncCurrentState();
        return;
      }

      this.intentionalClose = true;
      this.releaseConnection(false);
    } else if (this.pc) {
      this.intentionalClose = true;
      this.releaseConnection(false);
    }

    this.intentionalClose = false;
    this.baseUrl = getServerBaseUrl();
    this.sessionId = createSessionId();
    this.answerApplied = false;
    this.pendingCandidates = [];
    this.matchPollInFlight = false;
    this.ready = false;
    this.activeConfigKey = sessionConfigKey;
    this.onStatus?.("connecting");

    try {
      const disableNativeAudioProcessing = shouldDisableNativeAudioProcessing();
      const audioConstraints: MediaTrackConstraints & { volume?: ConstrainDouble } = {
        channelCount: 1,
        sampleRate: { ideal: 48000 },
        volume: { ideal: 1 },
        echoCancellation: !disableNativeAudioProcessing,
        noiseSuppression: false,
        autoGainControl: true,
      };

      this.captureStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
      });
      const inputTrack = this.captureStream.getAudioTracks()[0];
      if (inputTrack) {
        inputTrack.contentHint = "speech";
      }
      this.stream = this.createOutgoingAudioStream(this.captureStream, disableNativeAudioProcessing);
      this.bindLocalAudioTrack(this.captureStream);

      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      this.pc = pc;
      const transportConfig = await fetchEncryptedAudioTransportConfig(this.baseUrl);
      const encryptedAudioDataChannel = pc.createDataChannel(ENCRYPTED_AUDIO_DATA_CHANNEL_LABEL, {
        ordered: true,
      });
      this.encryptedAudioTransport = await EncryptedAudioTransport.create(
        encryptedAudioDataChannel,
        this.captureStream,
        transportConfig,
        (error) => {
          if (this.intentionalClose) {
            return;
          }
          this.intentionalClose = true;
          this.releaseConnection(false);
          this.onStatus?.("error");
          console.error(error);
        },
      );

      pc.addEventListener("track", (event) => {
        if (event.track.kind !== "audio") {
          return;
        }

        const remoteStream = event.streams[0] ?? new MediaStream([event.track]);
        void this.attachRemoteAudio(remoteStream);
      });

      pc.addEventListener("icecandidate", (event) => {
        if (!event.candidate || !this.sessionId) {
          return;
        }

        const candidateRequest: CandidateRequest = {
          session_id: this.sessionId,
          candidate: event.candidate.candidate,
          sdp_mid: event.candidate.sdpMid ?? "0",
          sdp_mline_index: event.candidate.sdpMLineIndex ?? 0,
        };

        if (!this.answerApplied) {
          this.pendingCandidates.push(candidateRequest);
          return;
        }

        void this.sendCandidate(candidateRequest);
      });

      pc.addEventListener("connectionstatechange", () => {
        if (this.intentionalClose) {
          return;
        }

        if (pc.connectionState === "connected") {
          return;
        }

        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          this.onStatus?.("error");
          return;
        }

        if (pc.connectionState === "closed") {
          this.stopStatsPolling();
          this.onStatus?.("disconnected");
        }
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc);

      const localDescription = pc.localDescription;
      if (!localDescription?.sdp) {
        throw new Error("Local SDP offer was not created");
      }

      const answer = await postJSON<OfferResponse>(this.baseUrl, "/webrtc/offer", {
        session_id: this.sessionId,
        sdp: localDescription.sdp,
        phrases: sessionConfig.phrases,
        watch_channel_token: sessionConfig.watchChannelToken,
        watch_channel_owner_secret: sessionConfig.watchChannelOwnerSecret,
      } satisfies OfferRequest);

      await pc.setRemoteDescription({
        type: "answer",
        sdp: answer.sdp,
      });

      this.answerApplied = true;
      await this.flushPendingCandidates();
      this.startStatsPolling();
      await waitForConnected(pc);
      if (!this.encryptedAudioTransport) {
        throw new Error("Encrypted audio transport was not initialized");
      }
      await this.encryptedAudioTransport.waitUntilReady();
      this.markReady();
    } catch (error) {
      this.intentionalClose = true;
      this.releaseConnection(false);
      this.onStatus?.("error");
      throw error;
    }
  }

  private async sendCandidate(candidate: CandidateRequest): Promise<void> {
    if (!this.baseUrl) {
      return;
    }

    try {
      await postJSON<void>(this.baseUrl, "/webrtc/candidate", candidate);
    } catch {
      // Best-effort trickle ICE only.
    }
  }

  private async flushPendingCandidates(): Promise<void> {
    const pending = this.pendingCandidates;
    this.pendingCandidates = [];

    for (const candidate of pending) {
      await this.sendCandidate(candidate);
    }
  }

  private startStatsPolling(): void {
    this.stopStatsPolling();

    const publishStats = async () => {
      if (!this.pc) {
        return;
      }

      try {
        const stats = await this.collectStats(this.pc);
        this.onStats?.(stats);
      } catch {
        // Ignore transient stats polling failures while the connection settles.
      }

      await this.pollMatch();
    };

    void publishStats();
    this.statsTimer = setInterval(() => {
      void publishStats();
    }, STATS_POLL_INTERVAL_MS);
  }

  private stopStatsPolling(): void {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  private async pollMatch(): Promise<void> {
    if (this.matchPollInFlight || !this.baseUrl || !this.sessionId) {
      return;
    }

    this.matchPollInFlight = true;
    try {
      const match = await postJSON<MatchResponse>(this.baseUrl, "/stt/match/consume", {
        session_id: this.sessionId,
      });
      if (match?.matched && match.matched_phrase) {
        this.onMatch?.(match.matched_phrase);
      }
    } catch {
      // Best-effort live trigger polling only.
    } finally {
      this.matchPollInFlight = false;
    }
  }

  private async attachRemoteAudio(stream: MediaStream): Promise<void> {
    if (!this.remoteAudio) {
      const audio = new Audio();
      audio.autoplay = true;
      audio.loop = true;
      audio.setAttribute("playsinline", "");
      this.remoteAudio = audio;
    }

    if (this.remoteAudio.srcObject !== stream) {
      this.remoteAudio.srcObject = stream;
    }

    try {
      await this.remoteAudio.play();
    } catch {
      // Remote audio is best-effort only; some browsers gate autoplay more aggressively.
    }
  }

  private markReady(): void {
    if (this.ready) {
      return;
    }

    this.ready = true;
    this.connectedAt = Date.now();
    this.onStatus?.("connected");
    this.startStatsPolling();
  }

  private async collectStats(pc: RTCPeerConnection): Promise<BackendStats> {
    const report = await pc.getStats();

    let bytesSent = 0;
    let packetsSent = 0;
    let roundTripTimeMs = 0;
    const encryptedTransportStats = this.encryptedAudioTransport?.getStats();

    report.forEach((stat) => {
      const typedStat = stat as RTCStats & {
        kind?: string;
        mediaType?: string;
        bytesSent?: number;
        packetsSent?: number;
        currentRoundTripTime?: number;
        nominated?: boolean;
        state?: string;
      };

      if (typedStat.type === "outbound-rtp" && (typedStat.kind === "audio" || typedStat.mediaType === "audio")) {
        bytesSent = typedStat.bytesSent ?? bytesSent;
        packetsSent = typedStat.packetsSent ?? packetsSent;
      }

      if (typedStat.type === "candidate-pair" && typedStat.state === "succeeded" && typedStat.nominated !== false) {
        roundTripTimeMs = typedStat.currentRoundTripTime
          ? Math.round(typedStat.currentRoundTripTime * 1000)
          : roundTripTimeMs;
      }
    });

    if (encryptedTransportStats) {
      bytesSent = encryptedTransportStats.bytesSent;
      packetsSent = encryptedTransportStats.chunksSent;
    }

    const uptime = this.connectedAt > 0 ? Math.floor((Date.now() - this.connectedAt) / 1000) : 0;

    return {
      chunks: packetsSent,
      bytesProcessed: bytesSent,
      bytesStored: 0,
      uptime,
      sttLatency: roundTripTimeMs,
      bufferKb: packetsSent > 0 ? (bytesSent / packetsSent / 1024).toFixed(1) : "0.0",
    };
  }

  private releaseConnection(notifyDisconnected: boolean): void {
    const sessionId = this.sessionId;
    const baseUrl = this.baseUrl;
    this.stopStatsPolling();
    this.bindLocalAudioTrack(null);

    const captureStream = this.captureStream;
    const outgoingStream = this.stream;
    this.encryptedAudioTransport?.dispose();
    this.encryptedAudioTransport = null;
    this.audioPipelineCleanup?.();
    this.audioPipelineCleanup = null;

    captureStream?.getTracks().forEach((track) => track.stop());
    if (outgoingStream && outgoingStream !== captureStream) {
      outgoingStream.getTracks().forEach((track) => track.stop());
    }

    this.captureStream = null;
    this.stream = null;
    if (this.remoteAudio) {
      this.remoteAudio.pause();
      this.remoteAudio.srcObject = null;
      this.remoteAudio = null;
    }

    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }

    this.sessionId = null;
    this.baseUrl = null;
    this.connectedAt = 0;
    this.answerApplied = false;
    this.pendingCandidates = [];
    this.matchPollInFlight = false;
    this.ready = false;
    this.activeConfigKey = null;

    if (sessionId && baseUrl) {
      void postJSON<void>(baseUrl, "/stt/close", { session_id: sessionId }).catch(() => {
        // Best-effort cleanup only.
      });
    }

    if (notifyDisconnected) {
      this.onStatus?.("disconnected");
    }
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.releaseConnection(true);
  }

  async snoozeMatches(windows = 3): Promise<number> {
    if (!this.baseUrl || !this.sessionId) {
      return 0;
    }

    const response = await postJSON<SnoozeMatchResponse>(this.baseUrl, "/stt/match/snooze", {
      session_id: this.sessionId,
      windows,
    });

    return response.suppressed_windows ?? 0;
  }

  isConnected(): boolean {
    return this.pc?.connectionState === "connected";
  }

  private normalizeSessionConfig(
    phrases: string[],
    watchChannelToken?: string,
    watchChannelOwnerSecret?: string,
  ): SessionConfig {
    return {
      phrases: phrases.map((phrase) => phrase.trim()).filter(Boolean),
      watchChannelToken: watchChannelToken?.trim() || undefined,
      watchChannelOwnerSecret: watchChannelOwnerSecret?.trim() || undefined,
    };
  }

  private getStatus(): BackendStatus {
    const connectionState = this.pc?.connectionState;
    if (!connectionState || connectionState === "closed") {
      return "disconnected";
    }
    if (connectionState === "connected") {
      return "connected";
    }
    if (connectionState === "new" || connectionState === "connecting") {
      return "connecting";
    }
    return "error";
  }

  private syncCurrentState(): void {
    const status = this.getStatus();
    this.onStatus?.(status);
    this.onCaptureState?.(this.getCaptureState());

    if (status === "connected") {
      this.startStatsPolling();
    }
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  getCaptureState(): CaptureState {
    const track = this.captureStream?.getAudioTracks()[0];
    if (!track) {
      return "inactive";
    }
    if (track.readyState === "ended") {
      return "ended";
    }
    if (!track.enabled || track.muted) {
      return "muted";
    }
    return "live";
  }

  private bindLocalAudioTrack(stream: MediaStream | null): void {
    this.localTrackCleanup?.();
    this.localTrackCleanup = null;

    const track = stream?.getAudioTracks()[0];
    if (!track) {
      this.onCaptureState?.("inactive");
      return;
    }

    const publish = () => {
      this.onCaptureState?.(this.getCaptureState());
    };

    track.addEventListener("mute", publish);
    track.addEventListener("unmute", publish);
    track.addEventListener("ended", publish);
    this.localTrackCleanup = () => {
      track.removeEventListener("mute", publish);
      track.removeEventListener("unmute", publish);
      track.removeEventListener("ended", publish);
    };
    publish();
  }

  private createOutgoingAudioStream(inputStream: MediaStream, disableNativeAudioProcessing: boolean): MediaStream {
    this.audioPipelineCleanup?.();
    this.audioPipelineCleanup = null;

    if (!disableNativeAudioProcessing || typeof AudioContext === "undefined") {
      return inputStream;
    }

    try {
      const context = new AudioContext({ sampleRate: 48000 });
      const source = context.createMediaStreamSource(inputStream);
      const highPass = context.createBiquadFilter();
      highPass.type = "highpass";
      highPass.frequency.value = 100;

      const presence = context.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 1800;
      presence.Q.value = 1.1;
      presence.gain.value = 6;

      const gain = context.createGain();
      gain.gain.value = NATIVE_ANDROID_MIC_BOOST_GAIN;

      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -38;
      compressor.knee.value = 18;
      compressor.ratio.value = 16;
      compressor.attack.value = 0.001;
      compressor.release.value = 0.2;

      const postGain = context.createGain();
      postGain.gain.value = NATIVE_ANDROID_POST_COMPRESSOR_GAIN;

      const destination = context.createMediaStreamDestination();
      source.connect(highPass);
      highPass.connect(presence);
      presence.connect(gain);
      gain.connect(compressor);
      compressor.connect(postGain);
      postGain.connect(destination);

      const inputTrack = inputStream.getAudioTracks()[0];
      const outputTrack = destination.stream.getAudioTracks()[0];
      if (!outputTrack) {
        void context.close().catch(() => {
          // Ignore teardown failures.
        });
        return inputStream;
      }
      outputTrack.contentHint = "speech";

      const syncEnabled = () => {
        outputTrack.enabled = inputTrack?.enabled ?? true;
      };
      const stopOutput = () => {
        outputTrack.stop();
      };

      inputTrack?.addEventListener("mute", syncEnabled);
      inputTrack?.addEventListener("unmute", syncEnabled);
      inputTrack?.addEventListener("ended", stopOutput);
      syncEnabled();

      void context.resume().catch(() => {
        // Best-effort only; the user gesture may already be gone on reconnects.
      });

      this.audioPipelineCleanup = () => {
        inputTrack?.removeEventListener("mute", syncEnabled);
        inputTrack?.removeEventListener("unmute", syncEnabled);
        inputTrack?.removeEventListener("ended", stopOutput);
        try {
          source.disconnect();
          highPass.disconnect();
          presence.disconnect();
          gain.disconnect();
          compressor.disconnect();
          postGain.disconnect();
          destination.disconnect();
        } catch {
          // Ignore disconnect failures while tearing down.
        }
        void context.close().catch(() => {
          // Ignore teardown failures.
        });
      };

      return destination.stream;
    } catch {
      return inputStream;
    }
  }
}

// Singleton — one backend connection per app
export const backendClient = new BackendClient();
