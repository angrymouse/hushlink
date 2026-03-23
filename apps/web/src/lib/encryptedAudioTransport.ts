import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_DURATION_MS = 240;
const CHUNK_SAMPLES = (TARGET_SAMPLE_RATE * CHUNK_DURATION_MS) / 1000;
const FRAME_MAGIC = new Uint8Array([0x56, 0x45, 0x49, 0x4c]); // VEIL
const FRAME_VERSION = 2;
const FRAME_TYPE_INIT = 1;
const FRAME_TYPE_AUDIO = 2;
const FRAME_TYPE_CLOSE = 3;
const FRAME_TYPE_ACK = 4;
const SESSION_KEY_BYTES = 32;
const XCHACHA_NONCE_BYTES = 24;
const MAX_BUFFERED_AMOUNT = 256 * 1024;
const BUFFERED_AMOUNT_LOW_THRESHOLD = 64 * 1024;
const SERVER_ACK_TIMEOUT_MS = 5000;
const FIRST_CAPTURE_SAMPLES_TIMEOUT_MS = 3000;
const ZSTD_FAST_LEVEL = 1;

export const ENCRYPTED_AUDIO_DATA_CHANNEL_LABEL = "hushlink-audio";

let primedCaptureContext: AudioContext | null = null;
let primedKeepAliveSource: ConstantSourceNode | null = null;
let zstdModulePromise: Promise<ZstdModule> | null = null;

interface MediaStreamTrackProcessorInstance {
  readable: ReadableStream<AudioData>;
}

interface MediaStreamTrackProcessorConstructor {
  new (options: { track: MediaStreamTrack }): MediaStreamTrackProcessorInstance;
}

interface ZstdModule {
  init(path?: string): Promise<void>;
  compress(buffer: Uint8Array, compressionLevel?: number): Uint8Array;
}

export interface EncryptedAudioTransportConfig {
  protocol: string;
  public_key_pem: string;
  public_key_fingerprint_sha256: string;
  audio_encoding: string;
  audio_compression: string;
  audio_encryption: string;
}

export interface EncryptedAudioTransportStats {
  chunksSent: number;
  bytesSent: number;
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
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(`Request to ${path} failed (${response.status}): ${detail || response.statusText}`);
  }

  const text = await response.text();
  if (!text.trim()) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

export async function fetchEncryptedAudioTransportConfig(baseUrl: string): Promise<EncryptedAudioTransportConfig> {
  return postJSON<EncryptedAudioTransportConfig>(baseUrl, "/webrtc/transport-config", {});
}

export async function primeEncryptedAudioCaptureContext(): Promise<void> {
  if (typeof AudioContext === "undefined") {
    return;
  }

  if (!primedCaptureContext || primedCaptureContext.state === "closed") {
    primedCaptureContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
    primedKeepAliveSource = primedCaptureContext.createConstantSource();
    primedKeepAliveSource.offset.value = 0;
    primedKeepAliveSource.connect(primedCaptureContext.destination);
    primedKeepAliveSource.start();
  }

  if (primedCaptureContext.state !== "running") {
    await primedCaptureContext.resume();
  }
}

export class EncryptedAudioTransport {
  private readonly dataChannel: RTCDataChannel;
  private readonly inputStream: MediaStream;
  private readonly config: EncryptedAudioTransportConfig;
  private readonly onFatalError: (error: Error) => void;

  private captureContext: AudioContext | null = null;
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private captureProcessor: ScriptProcessorNode | null = null;
  private captureReader: ReadableStreamDefaultReader<AudioData> | null = null;
  private captureLoopPromise: Promise<void> | null = null;
  private sinkGain: GainNode | null = null;
  private captureContextReusable = false;
  private disposed = false;
  private firstSamplesPromise: Promise<void> | null = null;
  private firstSamplesResolve: (() => void) | null = null;
  private firstSamplesSeen = false;
  private readyPromise: Promise<void>;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((reason?: unknown) => void) | null = null;
  private sessionKey: Uint8Array | null = null;
  private sequence = 0;
  private sampleQueue: number[] = [];
  private sampleOffset = 0;
  private flushInFlight: Promise<void> | null = null;
  private forceFlushPending = false;
  private stats: EncryptedAudioTransportStats = {
    chunksSent: 0,
    bytesSent: 0,
  };

  private constructor(
    dataChannel: RTCDataChannel,
    inputStream: MediaStream,
    config: EncryptedAudioTransportConfig,
    onFatalError: (error: Error) => void,
  ) {
    this.dataChannel = dataChannel;
    this.inputStream = inputStream;
    this.config = config;
    this.onFatalError = onFatalError;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.dataChannel.binaryType = "arraybuffer";
    this.dataChannel.bufferedAmountLowThreshold = BUFFERED_AMOUNT_LOW_THRESHOLD;
  }

  static async create(
    dataChannel: RTCDataChannel,
    inputStream: MediaStream,
    config: EncryptedAudioTransportConfig,
    onFatalError: (error: Error) => void,
  ): Promise<EncryptedAudioTransport> {
    const transport = new EncryptedAudioTransport(dataChannel, inputStream, config, onFatalError);
    transport.start();
    return transport;
  }

  async waitUntilReady(): Promise<void> {
    return this.readyPromise;
  }

  getStats(): EncryptedAudioTransportStats {
    return { ...this.stats };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    if (this.dataChannel.readyState === "open") {
      try {
        this.dataChannel.send(toArrayBuffer(this.buildCloseFrame()));
      } catch {
        // Ignore teardown send failures.
      }
    }
    this.resetCapturePipeline();

    this.readyReject?.(new Error("Encrypted audio transport closed"));
    this.readyResolve = null;
    this.readyReject = null;
  }

  private start(): void {
    void this.run().catch((error) => {
      const transportError = error instanceof Error ? error : new Error(String(error));
      this.readyReject?.(transportError);
      this.readyResolve = null;
      this.readyReject = null;
      this.onFatalError(transportError);
    });
  }

  private async run(): Promise<void> {
    if (!globalThis.crypto?.subtle) {
      throw new Error("This browser does not support the encrypted audio transport.");
    }
    if (
      this.config.protocol !== "hushlink.webrtc.encrypted-audio.v2" ||
      !this.config.public_key_pem.trim() ||
      !this.config.public_key_fingerprint_sha256.trim()
    ) {
      throw new Error("The server did not advertise the required encrypted audio transport.");
    }
    if (
      this.config.audio_encoding !== "pcm_s16le_mono_16000" ||
      this.config.audio_compression !== "zstd-fast" ||
      this.config.audio_encryption !== "xchacha20poly1305"
    ) {
      throw new Error("Unsupported encrypted audio transport parameters.");
    }

    await this.waitForOpen();
    const serverAck = this.waitForServerAck();
    await this.sendInitFrame();
    await serverAck;
    await this.startCapture();

    this.readyResolve?.();
    this.readyResolve = null;
    this.readyReject = null;
  }

  private waitForOpen(): Promise<void> {
    if (this.dataChannel.readyState === "open") {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.dataChannel.removeEventListener("open", handleOpen);
        this.dataChannel.removeEventListener("close", handleClose);
        this.dataChannel.removeEventListener("error", handleError);
      };

      const handleOpen = () => {
        cleanup();
        resolve();
      };
      const handleClose = () => {
        cleanup();
        reject(new Error("Encrypted audio data channel closed before opening"));
      };
      const handleError = () => {
        cleanup();
        reject(new Error("Encrypted audio data channel failed before opening"));
      };

      this.dataChannel.addEventListener("open", handleOpen);
      this.dataChannel.addEventListener("close", handleClose);
      this.dataChannel.addEventListener("error", handleError);
    });
  }

  private async sendInitFrame(): Promise<void> {
    const publicKey = await importTransportPublicKey(this.config.public_key_pem);
    const rawKey = globalThis.crypto.getRandomValues(new Uint8Array(SESSION_KEY_BYTES));
    const wrappedKey = new Uint8Array(
      await globalThis.crypto.subtle.encrypt(
        {
          name: "RSA-OAEP",
        },
        publicKey,
        toArrayBuffer(rawKey),
      ),
    );

    const frame = new Uint8Array(8 + wrappedKey.length);
    frame.set(FRAME_MAGIC, 0);
    frame[4] = FRAME_VERSION;
    frame[5] = FRAME_TYPE_INIT;
    new DataView(frame.buffer).setUint16(6, wrappedKey.length);
    frame.set(wrappedKey, 8);

    this.sessionKey = rawKey;
    this.dataChannel.send(toArrayBuffer(frame));
    this.stats.bytesSent += frame.byteLength;
  }

  private waitForServerAck(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("Encrypted audio transport handshake timed out"));
      }, SERVER_ACK_TIMEOUT_MS);

      const cleanup = () => {
        clearTimeout(timeout);
        this.dataChannel.removeEventListener("message", handleMessage);
        this.dataChannel.removeEventListener("close", handleClose);
        this.dataChannel.removeEventListener("error", handleError);
      };

      const handleMessage = (event: MessageEvent<ArrayBuffer | Blob | string>) => {
        if (typeof event.data === "string") {
          cleanup();
          reject(new Error("Encrypted audio transport server sent an unexpected text frame"));
          return;
        }

        const data = event.data instanceof Blob ? undefined : new Uint8Array(event.data);
        if (!data) {
          cleanup();
          reject(new Error("Encrypted audio transport server sent an unexpected blob frame"));
          return;
        }
        if (data.byteLength !== 6) {
          return;
        }
        if (FRAME_MAGIC.some((value, index) => data[index] !== value) || data[4] !== FRAME_VERSION) {
          return;
        }
        if (data[5] !== FRAME_TYPE_ACK) {
          return;
        }

        cleanup();
        resolve();
      };

      const handleClose = () => {
        cleanup();
        reject(new Error("Encrypted audio data channel closed before handshake completed"));
      };

      const handleError = () => {
        cleanup();
        reject(new Error("Encrypted audio data channel failed before handshake completed"));
      };

      this.dataChannel.addEventListener("message", handleMessage as EventListener);
      this.dataChannel.addEventListener("close", handleClose);
      this.dataChannel.addEventListener("error", handleError);
    });
  }

  private async startCapture(): Promise<void> {
    if (canUseTrackProcessorCapture()) {
      this.prepareFirstSamplesWaiter();
      try {
        await this.startTrackProcessorCapture();
        await this.waitForFirstSamples("Direct microphone capture did not produce audio frames.");
        this.captureLoopPromise = this.captureLoopPromise?.catch((error) => {
          if (this.disposed) {
            return;
          }
          const captureError = error instanceof Error ? error : new Error(String(error));
          this.onFatalError(captureError);
        }) ?? null;
        return;
      } catch {
        this.resetCapturePipeline();
      }
    }

    this.prepareFirstSamplesWaiter();
    const { context, reusable } = await getCaptureAudioContext();
    this.captureContext = context;
    this.captureContextReusable = reusable;
    this.captureSource = context.createMediaStreamSource(this.inputStream);
    this.captureProcessor = context.createScriptProcessor(4096, 1, 1);
    this.sinkGain = context.createGain();
    this.sinkGain.gain.value = 0;

    this.captureProcessor.onaudioprocess = (event) => {
      if (this.disposed || this.dataChannel.readyState !== "open") {
        return;
      }

      const input = event.inputBuffer.getChannelData(0);
      const pcm = this.convertBlockToPCM16(input, context.sampleRate);
      if (pcm.length === 0) {
        return;
      }
      this.enqueueSamples(pcm);
    };

    this.captureSource.connect(this.captureProcessor);
    this.captureProcessor.connect(this.sinkGain);
    this.sinkGain.connect(context.destination);
    if (context.state !== "running") {
      await context.resume();
    }
    if (context.state !== "running") {
      throw new Error("Microphone processing graph could not start");
    }
    await this.waitForFirstSamples("Microphone processing graph started but produced no audio frames.");
  }

  private async startTrackProcessorCapture(): Promise<void> {
    const inputTrack = this.inputStream.getAudioTracks()[0];
    if (!inputTrack) {
      throw new Error("Microphone track was not available for encrypted capture");
    }

    const Processor = getMediaStreamTrackProcessor();
    if (!Processor) {
      throw new Error("This browser does not support direct encrypted audio capture.");
    }

    const processor = new Processor({ track: inputTrack });
    const reader = processor.readable.getReader();
    this.captureReader = reader;
    this.captureLoopPromise = this.runTrackProcessorLoop(reader);
  }

  private async runTrackProcessorLoop(reader: ReadableStreamDefaultReader<AudioData>): Promise<void> {
    while (!this.disposed && this.dataChannel.readyState === "open") {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }

      try {
        const pcm = this.convertAudioDataToPCM16(value);
        if (pcm.length > 0) {
          this.enqueueSamples(pcm);
        }
      } finally {
        value.close();
      }
    }
  }

  private convertAudioDataToPCM16(audioData: AudioData): Int16Array {
    const frameCount = audioData.numberOfFrames;
    const channelCount = audioData.numberOfChannels;
    if (frameCount <= 0 || channelCount <= 0) {
      return new Int16Array(0);
    }

    const mono = new Float32Array(frameCount);
    const scratch = new Float32Array(frameCount);

    for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
      scratch.fill(0);
      audioData.copyTo(scratch, {
        planeIndex: channelIndex,
        format: "f32-planar",
      });
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        mono[frameIndex] += scratch[frameIndex] ?? 0;
      }
    }

    if (channelCount > 1) {
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        mono[frameIndex] /= channelCount;
      }
    }

    return this.convertBlockToPCM16(mono, audioData.sampleRate);
  }

  private convertBlockToPCM16(input: Float32Array, sourceSampleRate: number): Int16Array {
    if (sourceSampleRate === TARGET_SAMPLE_RATE) {
      return floatToPCM16(input);
    }

    const ratio = sourceSampleRate / TARGET_SAMPLE_RATE;
    if (!Number.isFinite(ratio) || ratio <= 1) {
      return floatToPCM16(input);
    }

    const outputLength = Math.floor(input.length / ratio);
    const output = new Int16Array(outputLength);

    let inputOffset = 0;
    for (let i = 0; i < outputLength; i++) {
      const nextInputOffset = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = inputOffset; j < nextInputOffset; j++) {
        sum += input[j];
        count++;
      }
      output[i] = floatSampleToPCM16(count > 0 ? sum / count : input[inputOffset] ?? 0);
      inputOffset = nextInputOffset;
    }

    return output;
  }

  private enqueueSamples(samples: Int16Array): void {
    if (!this.firstSamplesSeen && samples.length > 0) {
      this.firstSamplesSeen = true;
      this.firstSamplesResolve?.();
      this.firstSamplesResolve = null;
    }

    for (let i = 0; i < samples.length; i++) {
      this.sampleQueue.push(samples[i]);
    }

    if (this.availableSamples() >= CHUNK_SAMPLES) {
      this.scheduleFlush(false);
    }
  }

  private availableSamples(): number {
    return this.sampleQueue.length - this.sampleOffset;
  }

  private takeSamples(sampleCount: number): Int16Array {
    const chunk = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      chunk[i] = this.sampleQueue[this.sampleOffset + i] ?? 0;
    }

    this.sampleOffset += sampleCount;
    if (this.sampleOffset > 8192 && this.sampleOffset * 2 >= this.sampleQueue.length) {
      this.sampleQueue = this.sampleQueue.slice(this.sampleOffset);
      this.sampleOffset = 0;
    }

    return chunk;
  }

  private scheduleFlush(force: boolean): void {
    this.forceFlushPending ||= force;
    if (this.flushInFlight) {
      return;
    }

    this.flushInFlight = this.flushQueuedChunks()
      .catch((error) => {
        const transportError = error instanceof Error ? error : new Error(String(error));
        this.onFatalError(transportError);
      })
      .finally(() => {
        this.flushInFlight = null;
        if (!this.disposed && (this.forceFlushPending || this.availableSamples() >= CHUNK_SAMPLES)) {
          this.scheduleFlush(false);
        }
      });
  }

  private async flushQueuedChunks(): Promise<void> {
    while (!this.disposed) {
      const available = this.availableSamples();
      const shouldForceFlush = this.forceFlushPending && available > 0;
      if (available < CHUNK_SAMPLES && !shouldForceFlush) {
        this.forceFlushPending = false;
        return;
      }

      const sampleCount = available >= CHUNK_SAMPLES ? CHUNK_SAMPLES : available;
      this.forceFlushPending = false;
      const chunk = this.takeSamples(sampleCount);
      await this.sendChunk(chunk);
    }
  }

  private async sendChunk(samples: Int16Array): Promise<void> {
    if (!this.sessionKey) {
      throw new Error("Encrypted audio session key is not initialized");
    }
    if (this.dataChannel.readyState !== "open") {
      throw new Error("Encrypted audio data channel is not open");
    }

    const pcmBytes = int16ToBytes(samples);
    const compressed = await zstdCompress(pcmBytes);
    const seq = ++this.sequence;
    const seqAAD = new Uint8Array(4);
    new DataView(seqAAD.buffer).setUint32(0, seq);
    const nonce = globalThis.crypto.getRandomValues(new Uint8Array(XCHACHA_NONCE_BYTES));
    const ciphertext = xchacha20poly1305(this.sessionKey, nonce, seqAAD).encrypt(compressed);

    const frame = new Uint8Array(10 + nonce.length + ciphertext.length);
    frame.set(FRAME_MAGIC, 0);
    frame[4] = FRAME_VERSION;
    frame[5] = FRAME_TYPE_AUDIO;
    new DataView(frame.buffer).setUint32(6, seq);
    frame.set(nonce, 10);
    frame.set(ciphertext, 10 + nonce.length);

    await this.waitForBufferedAmount();
    this.dataChannel.send(toArrayBuffer(frame));
    this.stats.chunksSent += 1;
    this.stats.bytesSent += frame.byteLength;
  }

  private async waitForBufferedAmount(): Promise<void> {
    if (this.dataChannel.bufferedAmount <= MAX_BUFFERED_AMOUNT) {
      return;
    }

    await new Promise<void>((resolve) => {
      let finished = false;
      const cleanup = () => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timeout);
        this.dataChannel.removeEventListener("bufferedamountlow", handleLow);
        this.dataChannel.removeEventListener("close", handleClose);
      };

      const handleLow = () => {
        cleanup();
        resolve();
      };
      const handleClose = () => {
        cleanup();
        resolve();
      };
      const timeout = setTimeout(() => {
        cleanup();
        resolve();
      }, 250);

      this.dataChannel.addEventListener("bufferedamountlow", handleLow);
      this.dataChannel.addEventListener("close", handleClose);
    });
  }

  private buildCloseFrame(): Uint8Array {
    const frame = new Uint8Array(6);
    frame.set(FRAME_MAGIC, 0);
    frame[4] = FRAME_VERSION;
    frame[5] = FRAME_TYPE_CLOSE;
    return frame;
  }

  private prepareFirstSamplesWaiter(): void {
    this.firstSamplesSeen = false;
    this.firstSamplesPromise = new Promise<void>((resolve) => {
      this.firstSamplesResolve = resolve;
    });
  }

  private async waitForFirstSamples(timeoutMessage: string): Promise<void> {
    const firstSamplesPromise = this.firstSamplesPromise;
    if (!firstSamplesPromise) {
      return;
    }

    await Promise.race([
      firstSamplesPromise,
      this.captureLoopPromise
        ? this.captureLoopPromise.then(() => {
            throw new Error("Microphone capture ended before any audio frames were delivered.");
          })
        : new Promise<never>(() => {
            // Intentionally unresolved when there is no async capture loop.
          }),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          reject(new Error(timeoutMessage));
        }, FIRST_CAPTURE_SAMPLES_TIMEOUT_MS);
      }),
    ]);
  }

  private resetCapturePipeline(): void {
    this.captureProcessor?.disconnect();
    if (this.captureProcessor) {
      this.captureProcessor.onaudioprocess = null;
      this.captureProcessor = null;
    }
    void this.captureReader?.cancel().catch(() => {
      // Ignore teardown failures.
    });
    this.captureReader = null;
    this.captureLoopPromise = null;
    this.captureSource?.disconnect();
    this.captureSource = null;
    this.sinkGain?.disconnect();
    this.sinkGain = null;
    if (this.captureContext && !this.captureContextReusable) {
      void this.captureContext.close().catch(() => {
        // Ignore teardown failures.
      });
    }
    this.captureContext = null;
    this.captureContextReusable = false;
    this.firstSamplesPromise = null;
    this.firstSamplesResolve = null;
    this.firstSamplesSeen = false;
  }
}

async function getCaptureAudioContext(): Promise<{ context: AudioContext; reusable: boolean }> {
  await primeEncryptedAudioCaptureContext().catch(() => {
    // Fall through to an owned context below if priming was blocked.
  });

  if (primedCaptureContext && primedCaptureContext.state !== "closed") {
    return { context: primedCaptureContext, reusable: true };
  }

  const context = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  if (context.state !== "running") {
    await context.resume();
  }
  return { context, reusable: false };
}

function getMediaStreamTrackProcessor(): MediaStreamTrackProcessorConstructor | null {
  const processor = (globalThis as typeof globalThis & { MediaStreamTrackProcessor?: MediaStreamTrackProcessorConstructor })
    .MediaStreamTrackProcessor;
  return typeof processor === "function" ? processor : null;
}

function canUseTrackProcessorCapture(): boolean {
  return getMediaStreamTrackProcessor() !== null;
}

async function importTransportPublicKey(publicKeyPEM: string): Promise<CryptoKey> {
  const base64 = publicKeyPEM
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");

  const raw = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return globalThis.crypto.subtle.importKey(
    "spki",
    toArrayBuffer(raw),
    {
      name: "RSA-OAEP",
      hash: "SHA-256",
    },
    false,
    ["encrypt"],
  );
}

function floatToPCM16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    pcm[i] = floatSampleToPCM16(samples[i]);
  }
  return pcm;
}

function floatSampleToPCM16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

function int16ToBytes(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, samples[i], true);
  }
  return bytes;
}

async function zstdCompress(data: Uint8Array): Promise<Uint8Array> {
  const module = await getZstdModule();
  return module.compress(data, ZSTD_FAST_LEVEL);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function getZstdModule(): Promise<ZstdModule> {
  if (!zstdModulePromise) {
    zstdModulePromise = import("@bokuweb/zstd-wasm").then(async (module) => {
      const zstd = module as unknown as ZstdModule;
      await zstd.init(resolveZstdWasmPath());
      return zstd;
    });
  }

  return zstdModulePromise;
}

function resolveZstdWasmPath(): string {
  if (typeof window === "undefined") {
    return "/vendor/hushlink-zstd.wasm";
  }

  return new URL("/vendor/hushlink-zstd.wasm", window.location.origin).href;
}
