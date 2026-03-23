package webrtc

import (
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"sync"

	"encore.app/stt"
	"github.com/klauspost/compress/zstd"
	pion "github.com/pion/webrtc/v4"
	"golang.org/x/crypto/chacha20poly1305"
)

const (
	encryptedAudioDataChannelLabel      = "hushlink-audio"
	transportFrameMagic                 = "VEIL"
	transportFrameVersion          byte = 2
	transportFrameTypeInit         byte = 1
	transportFrameTypeAudio        byte = 2
	transportFrameTypeClose        byte = 3
	transportFrameTypeAck          byte = 4
	transportSessionKeyBytes            = chacha20poly1305.KeySize
	transportNonceBytes                 = chacha20poly1305.NonceSizeX
)

type encryptedPCMReceiver struct {
	sessionID string
	onReady   func()
	onFatal   func(error)

	mu          sync.Mutex
	sendControl func([]byte) error
	aead        cipher.AEAD
	initialized bool
	lastSeq     uint32
	fatalOnce   sync.Once
}

var zstdDecoderPool sync.Pool

func newEncryptedPCMReceiver(sessionID string, onReady func(), onFatal func(error)) *encryptedPCMReceiver {
	return &encryptedPCMReceiver{
		sessionID: sessionID,
		onReady:   onReady,
		onFatal:   onFatal,
	}
}

func (r *encryptedPCMReceiver) attach(dc *pion.DataChannel) {
	r.mu.Lock()
	r.sendControl = dc.Send
	r.mu.Unlock()

	dc.OnOpen(func() {
		logInfo("encrypted audio data channel open", "session_id", r.sessionID, "label", dc.Label())
	})
	dc.OnClose(func() {
		logInfo("encrypted audio data channel closed", "session_id", r.sessionID, "label", dc.Label())
		if !r.isInitialized() {
			r.fail(fmt.Errorf("encrypted audio data channel closed before initialization"))
		}
	})
	dc.OnMessage(func(msg pion.DataChannelMessage) {
		if msg.IsString {
			r.fail(fmt.Errorf("unexpected string data channel message"))
			return
		}
		if err := r.handleMessage(msg.Data); err != nil {
			logError("encrypted audio data channel message failed", "session_id", r.sessionID, "label", dc.Label(), "err", err)
			r.fail(err)
		}
	})
}

func (r *encryptedPCMReceiver) isInitialized() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.initialized
}

func (r *encryptedPCMReceiver) fail(err error) {
	if err == nil {
		return
	}
	r.fatalOnce.Do(func() {
		if r.onFatal != nil {
			r.onFatal(err)
		}
	})
}

func (r *encryptedPCMReceiver) handleMessage(data []byte) error {
	if len(data) < 6 {
		return fmt.Errorf("frame too short: %d", len(data))
	}
	if string(data[:4]) != transportFrameMagic {
		return fmt.Errorf("unexpected frame magic")
	}
	if data[4] != transportFrameVersion {
		return fmt.Errorf("unsupported frame version: %d", data[4])
	}

	switch data[5] {
	case transportFrameTypeInit:
		return r.handleInitFrame(data)
	case transportFrameTypeAudio:
		return r.handleAudioFrame(data)
	case transportFrameTypeClose:
		return nil
	default:
		return fmt.Errorf("unknown frame type: %d", data[5])
	}
}

func (r *encryptedPCMReceiver) handleInitFrame(frame []byte) error {
	if len(frame) < 8 {
		return fmt.Errorf("init frame too short: %d", len(frame))
	}

	wrappedKeyLen := int(binary.BigEndian.Uint16(frame[6:8]))
	if wrappedKeyLen == 0 || len(frame) != 8+wrappedKeyLen {
		return fmt.Errorf("invalid wrapped key length: %d", wrappedKeyLen)
	}

	keys, err := getTransportKeys()
	if err != nil {
		return err
	}

	rawKey, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, keys.PrivateKey, frame[8:], nil)
	if err != nil {
		return fmt.Errorf("unwrap session key: %w", err)
	}
	if len(rawKey) != transportSessionKeyBytes {
		return fmt.Errorf("unexpected session key length: %d", len(rawKey))
	}

	aead, err := chacha20poly1305.NewX(rawKey)
	if err != nil {
		return fmt.Errorf("create xchacha20poly1305: %w", err)
	}

	r.mu.Lock()
	sendControl := r.sendControl
	r.aead = aead
	r.initialized = true
	r.lastSeq = 0
	r.mu.Unlock()

	if sendControl == nil {
		return fmt.Errorf("encrypted audio data channel unavailable for ack")
	}
	if err := sendControl(r.buildControlFrame(transportFrameTypeAck)); err != nil {
		return fmt.Errorf("send init ack: %w", err)
	}
	if r.onReady != nil {
		r.onReady()
	}

	return nil
}

func (r *encryptedPCMReceiver) handleAudioFrame(frame []byte) error {
	if len(frame) < 10+transportNonceBytes+16 {
		return fmt.Errorf("audio frame too short: %d", len(frame))
	}

	r.mu.Lock()
	aead := r.aead
	initialized := r.initialized
	lastSeq := r.lastSeq
	r.mu.Unlock()

	if !initialized || aead == nil {
		return fmt.Errorf("audio frame received before init")
	}

	seq := binary.BigEndian.Uint32(frame[6:10])
	if seq <= lastSeq {
		return fmt.Errorf("out-of-order audio frame: %d <= %d", seq, lastSeq)
	}

	nonce := frame[10 : 10+transportNonceBytes]
	ciphertext := frame[10+transportNonceBytes:]
	if len(ciphertext) == 0 {
		return fmt.Errorf("audio frame has empty ciphertext")
	}

	seqAAD := make([]byte, 4)
	binary.BigEndian.PutUint32(seqAAD, seq)

	compressed, err := aead.Open(nil, nonce, ciphertext, seqAAD)
	if err != nil {
		return fmt.Errorf("decrypt audio frame: %w", err)
	}

	pcm, err := zstdDecompressPCM(compressed)
	if err != nil {
		return fmt.Errorf("decompress audio frame: %w", err)
	}
	if len(pcm) == 0 {
		return nil
	}

	r.mu.Lock()
	r.lastSeq = seq
	r.mu.Unlock()

	return stt.AppendPCM(r.sessionID, pcm)
}

func (r *encryptedPCMReceiver) buildControlFrame(frameType byte) []byte {
	frame := make([]byte, 6)
	copy(frame[:4], []byte(transportFrameMagic))
	frame[4] = transportFrameVersion
	frame[5] = frameType
	return frame
}

func zstdDecompressPCM(data []byte) ([]byte, error) {
	decoder, err := getZstdDecoder()
	if err != nil {
		return nil, err
	}
	defer zstdDecoderPool.Put(decoder)

	return decoder.DecodeAll(data, nil)
}

func getZstdDecoder() (*zstd.Decoder, error) {
	if pooled := zstdDecoderPool.Get(); pooled != nil {
		if decoder, ok := pooled.(*zstd.Decoder); ok {
			return decoder, nil
		}
	}

	return zstd.NewReader(nil, zstd.WithDecoderConcurrency(1), zstd.WithDecoderLowmem(true))
}
