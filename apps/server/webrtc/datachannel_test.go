package webrtc

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/binary"
	"testing"
	"time"

	"encore.app/stt"
	"github.com/klauspost/compress/zstd"
	"golang.org/x/crypto/chacha20poly1305"
)

func TestEncryptedPCMReceiverDecryptsAndAppendsPCM(t *testing.T) {
	withTempTransportConfigDir(t)

	const sessionID = "encrypted-audio-session"
	removePeer(sessionID)
	defer removePeer(sessionID)
	_ = stt.CloseSession(context.Background(), &stt.CloseSessionParams{SessionID: sessionID})
	defer stt.CloseSession(context.Background(), &stt.CloseSessionParams{SessionID: sessionID})

	if err := stt.ConfigureSession(sessionID, []string{"call my sister"}, "", ""); err != nil {
		t.Fatalf("configure session: %v", err)
	}

	keys, err := getTransportKeys()
	if err != nil {
		t.Fatalf("get transport keys: %v", err)
	}

	rawSessionKey := make([]byte, transportSessionKeyBytes)
	if _, err := rand.Read(rawSessionKey); err != nil {
		t.Fatalf("read session key: %v", err)
	}

	receiver := newEncryptedPCMReceiver(sessionID, nil, nil)
	receiver.sendControl = func([]byte) error { return nil }
	initFrame, err := buildInitFrame(keys.PrivateKey.Public().(*rsa.PublicKey), rawSessionKey)
	if err != nil {
		t.Fatalf("build init frame: %v", err)
	}
	if err := receiver.handleMessage(initFrame); err != nil {
		t.Fatalf("handle init frame: %v", err)
	}

	pcm := bytes.Repeat([]byte{0x11, 0x22}, 3200)
	audioFrame, err := buildAudioFrame(rawSessionKey, 1, pcm)
	if err != nil {
		t.Fatalf("build audio frame: %v", err)
	}
	if err := receiver.handleMessage(audioFrame); err != nil {
		t.Fatalf("handle audio frame: %v", err)
	}

	var capturedPCM []byte
	restoreWhisper := stt.SetWhisperRunnerForTesting(func(ctx context.Context, req stt.TranscriptionRequest) (string, error) {
		capturedPCM = append([]byte(nil), req.PCM...)
		return "ok", nil
	})
	defer restoreWhisper()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := stt.Transcribe(context.Background(), &stt.TranscribeParams{SessionID: sessionID}); err != nil {
			t.Fatalf("transcribe session: %v", err)
		}
		if len(capturedPCM) >= len(pcm) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	if !bytes.Equal(capturedPCM, pcm) {
		t.Fatal("decrypted pcm did not reach STT unchanged")
	}
}

func buildInitFrame(publicKey *rsa.PublicKey, rawSessionKey []byte) ([]byte, error) {
	wrappedKey, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, publicKey, rawSessionKey, nil)
	if err != nil {
		return nil, err
	}

	frame := make([]byte, 8+len(wrappedKey))
	copy(frame[:4], []byte(transportFrameMagic))
	frame[4] = transportFrameVersion
	frame[5] = transportFrameTypeInit
	binary.BigEndian.PutUint16(frame[6:8], uint16(len(wrappedKey)))
	copy(frame[8:], wrappedKey)
	return frame, nil
}

func buildAudioFrame(rawSessionKey []byte, seq uint32, pcm []byte) ([]byte, error) {
	compressedPCM, err := zstdCompressPCM(pcm)
	if err != nil {
		return nil, err
	}

	aead, err := chacha20poly1305.NewX(rawSessionKey)
	if err != nil {
		return nil, err
	}

	nonce := make([]byte, transportNonceBytes)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}

	seqAAD := make([]byte, 4)
	binary.BigEndian.PutUint32(seqAAD, seq)
	ciphertext := aead.Seal(nil, nonce, compressedPCM, seqAAD)

	frame := make([]byte, 10+len(nonce)+len(ciphertext))
	copy(frame[:4], []byte(transportFrameMagic))
	frame[4] = transportFrameVersion
	frame[5] = transportFrameTypeAudio
	binary.BigEndian.PutUint32(frame[6:10], seq)
	copy(frame[10:10+len(nonce)], nonce)
	copy(frame[10+len(nonce):], ciphertext)
	return frame, nil
}

func zstdCompressPCM(pcm []byte) ([]byte, error) {
	encoder, err := zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedFastest), zstd.WithEncoderConcurrency(1))
	if err != nil {
		return nil, err
	}
	defer encoder.Close()

	return encoder.EncodeAll(pcm, make([]byte, 0, len(pcm))), nil
}
