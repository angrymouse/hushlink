"use client";

let armedBackgroundAudio: HTMLAudioElement | null = null;
let pipVideo: HTMLVideoElement | null = null;
let pipCanvas: HTMLCanvasElement | null = null;
let pipFrameInterval: ReturnType<typeof setInterval> | null = null;
let keepAliveAudioContext: AudioContext | null = null;
let keepAliveAudioSource: AudioBufferSourceNode | null = null;
let pipActive = false;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let webLock: Promise<any> | null = null;
let webLockResolver: (() => void) | null = null;
let keepAliveInterval: ReturnType<typeof setInterval> | null = null;

const PIP_WIDTH = 320;
const PIP_HEIGHT = 180;
const PIP_FRAME_INTERVAL_MS = 1000;

type WebKitPiPVideo = HTMLVideoElement & {
  webkitPresentationMode?: "inline" | "picture-in-picture" | "fullscreen";
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture" | "fullscreen") => void;
  webkitSupportsPresentationMode?: (mode: "inline" | "picture-in-picture" | "fullscreen") => boolean;
};

// ── Background audio (media session keepalive) ──

function getArmedBackgroundAudio(): HTMLAudioElement | null {
  if (typeof window === "undefined") {
    return null;
  }

  if (!armedBackgroundAudio) {
    const audio = new Audio("/media/session-silence.mp3");
    audio.loop = true;
    audio.volume = 0.01;
    audio.preload = "auto";
    audio.autoplay = false;
    audio.setAttribute("playsinline", "");
    armedBackgroundAudio = audio;
  }

  return armedBackgroundAudio;
}

export async function primeArmedMediaSession(): Promise<void> {
  if (typeof window === "undefined") {
    return;
  }

  acquireWebLock();
  startKeepAlive();
  await Promise.allSettled([playArmedBackgroundAudio(), startKeepAliveAudio(), startPiP()]);
}

export function isArmedPictureInPictureActive(): boolean {
  return pipActive;
}

export function canArmPictureInPicture(): boolean {
  if (typeof document === "undefined") {
    return false;
  }

  if (document.pictureInPictureEnabled) {
    return true;
  }

  return Boolean((HTMLVideoElement.prototype as WebKitPiPVideo).webkitSetPresentationMode);
}

export async function requestArmedPictureInPicture(): Promise<boolean> {
  if (typeof document === "undefined") {
    return false;
  }

  await startPiP(true);
  return pipActive;
}

export function stopArmedMediaSession(): void {
  const audio = armedBackgroundAudio;
  if (audio) {
    audio.pause();
    audio.currentTime = 0;
  }

  releaseWebLock();
  stopKeepAlive();
  stopKeepAliveAudio();
  stopPiP();
}

// ── Picture-in-Picture (keeps page alive in background) ──

async function playArmedBackgroundAudio(): Promise<void> {
  const audio = getArmedBackgroundAudio();
  if (!audio) {
    return;
  }

  if (!audio.paused) {
    return;
  }

  try {
    await audio.play();
  } catch {
    // Best-effort only. ArmedScreen will retry while visible.
  }
}

function startKeepAliveAudio(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.resolve();
  }

  try {
    if (!keepAliveAudioContext) {
      const context = new AudioContext({ latencyHint: "playback" });
      const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
      const data = buffer.getChannelData(0);

      for (let i = 0; i < data.length; i += 1) {
        data[i] = (Math.random() * 2 - 1) * 0.0002;
      }

      const source = context.createBufferSource();
      const gain = context.createGain();

      source.buffer = buffer;
      source.loop = true;
      gain.gain.value = 0.0001;

      source.connect(gain);
      gain.connect(context.destination);
      source.start();

      keepAliveAudioContext = context;
      keepAliveAudioSource = source;
    }

    return keepAliveAudioContext.state === "running" ? Promise.resolve() : keepAliveAudioContext.resume();
  } catch {
    return Promise.resolve();
  }
}

function stopKeepAliveAudio(): void {
  if (keepAliveAudioSource) {
    try {
      keepAliveAudioSource.stop();
    } catch {
      // The source may already be stopped.
    }
    keepAliveAudioSource.disconnect();
    keepAliveAudioSource = null;
  }

  if (keepAliveAudioContext) {
    void keepAliveAudioContext.close().catch(() => {
      // Best-effort cleanup only.
    });
    keepAliveAudioContext = null;
  }
}

function supportsPiP(video: HTMLVideoElement): boolean {
  if (typeof document === "undefined") {
    return false;
  }

  if ("pictureInPictureEnabled" in document && document.pictureInPictureEnabled && "requestPictureInPicture" in video) {
    return true;
  }

  const webkitVideo = video as WebKitPiPVideo;
  return (
    typeof webkitVideo.webkitSupportsPresentationMode === "function" &&
    typeof webkitVideo.webkitSetPresentationMode === "function" &&
    webkitVideo.webkitSupportsPresentationMode("picture-in-picture")
  );
}

function drawPiPFrame(ctx: CanvasRenderingContext2D): void {
  const pulse = 0.45 + (Math.sin(Date.now() / 650) + 1) * 0.2;

  ctx.clearRect(0, 0, PIP_WIDTH, PIP_HEIGHT);
  ctx.fillStyle = "#08111c";
  ctx.fillRect(0, 0, PIP_WIDTH, PIP_HEIGHT);

  const gradient = ctx.createLinearGradient(0, 0, PIP_WIDTH, PIP_HEIGHT);
  gradient.addColorStop(0, "#10273d");
  gradient.addColorStop(1, "#07111a");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, PIP_WIDTH, PIP_HEIGHT);

  ctx.fillStyle = `rgba(77, 143, 247, ${pulse})`;
  ctx.beginPath();
  ctx.arc(34, 38, 9, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f8fbff";
  ctx.font = "600 22px system-ui";
  ctx.fillText("Hush Link", 54, 45);

  ctx.fillStyle = "#7db5ff";
  ctx.font = "500 16px system-ui";
  ctx.fillText("Live listening active", 24, 102);

  ctx.fillStyle = "rgba(224, 235, 247, 0.78)";
  ctx.font = "500 13px system-ui";
  ctx.fillText("Leave this PiP bubble open while the phone is locked.", 24, 130);
}

async function requestPiP(video: HTMLVideoElement): Promise<void> {
  if (typeof document === "undefined") {
    return;
  }

  if ("requestPictureInPicture" in video && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled) {
    if (document.pictureInPictureElement !== video) {
      await video.requestPictureInPicture();
    }
    pipActive = true;
    return;
  }

  const webkitVideo = video as WebKitPiPVideo;
  if (
    typeof webkitVideo.webkitSupportsPresentationMode === "function" &&
    typeof webkitVideo.webkitSetPresentationMode === "function" &&
    webkitVideo.webkitSupportsPresentationMode("picture-in-picture") &&
    webkitVideo.webkitPresentationMode !== "picture-in-picture"
  ) {
    webkitVideo.webkitSetPresentationMode("picture-in-picture");
    pipActive = true;
  }
}

async function attemptPiP(video: HTMLVideoElement): Promise<boolean> {
  try {
    await requestPiP(video);
    return pipActive || document.pictureInPictureElement === video;
  } catch {
    return false;
  }
}

async function startPiP(forceRequest = false): Promise<void> {
  if (typeof document === "undefined") {
    return;
  }

  if (pipVideo) {
    if (pipActive && !forceRequest) {
      return;
    }

    if (pipVideo.paused) {
      try {
        await pipVideo.play();
      } catch {
        // Best-effort only.
      }
    }

    await attemptPiP(pipVideo);
    return;
  }

  try {
    const canvas = document.createElement("canvas");
    canvas.width = PIP_WIDTH;
    canvas.height = PIP_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.disablePictureInPicture = false;
    video.setAttribute("playsinline", "");
    video.style.position = "fixed";
    video.style.top = "-9999px";
    video.style.width = "1px";
    video.style.height = "1px";
    video.style.opacity = "0";
    video.style.pointerEvents = "none";
    document.body.appendChild(video);

    if (!supportsPiP(video)) {
      video.remove();
      return;
    }

    drawPiPFrame(ctx);
    const stream = canvas.captureStream(1);
    video.srcObject = stream;
    video.addEventListener("enterpictureinpicture", () => {
      pipActive = true;
    });
    video.addEventListener("leavepictureinpicture", () => {
      pipActive = false;
    });
    video.addEventListener("loadedmetadata", () => {
      void attemptPiP(video);
    });
    video.addEventListener("playing", () => {
      void attemptPiP(video);
    });

    pipCanvas = canvas;
    pipVideo = video;
    pipFrameInterval = setInterval(() => {
      if (!pipCanvas || !pipVideo) {
        return;
      }
      drawPiPFrame(ctx);
    }, PIP_FRAME_INTERVAL_MS);

    const playPromise = video.play();
    await attemptPiP(video);

    await playPromise;
    await attemptPiP(video);
  } catch {
    stopPiP();
  }
}

function stopPiP(): void {
  if (pipFrameInterval) {
    clearInterval(pipFrameInterval);
    pipFrameInterval = null;
  }

  if (typeof document !== "undefined" && document.pictureInPictureElement) {
    document.exitPictureInPicture().catch(() => {});
  }

  if (pipVideo) {
    pipVideo.pause();
    pipVideo.srcObject = null;
    pipVideo.remove();
    pipVideo = null;
  }

  pipCanvas = null;
  pipActive = false;
}

// ── Web Locks API (prevents browser from freezing the page) ──

function acquireWebLock(): void {
  if (typeof navigator === "undefined" || !("locks" in navigator)) {
    return;
  }

  if (webLock) {
    return;
  }

  const locks = navigator.locks as LockManager;
  webLock = locks.request("hushlink-armed-session", () => {
    return new Promise<void>((resolve) => {
      webLockResolver = resolve;
    });
  });
}

function releaseWebLock(): void {
  if (webLockResolver) {
    webLockResolver();
    webLockResolver = null;
  }
  webLock = null;
}

// ── Periodic keep-alive ping (prevents idle throttling) ──

function startKeepAlive(): void {
  if (keepAliveInterval) {
    return;
  }

  // Ping every 20 seconds to prevent the browser from throttling timers
  keepAliveInterval = setInterval(() => {
    // Touch the service worker to keep it alive
    if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: "keepalive" });
    }

    void playArmedBackgroundAudio();
    void startKeepAliveAudio();
  }, 20_000);
}

function stopKeepAlive(): void {
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
}
