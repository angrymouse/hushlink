package webrtc

import (
	"bytes"
	"context"
	"crypto/rand"
	"math"
	"testing"
	"time"

	"encore.app/internal/opuscodec"
	"encore.app/stt"
	pion "github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

func TestOffer_EndToEndRejectsPlainAudioTrack(t *testing.T) {
	const sessionID = "e2e-plain-audio-rejected"

	removePeer(sessionID)
	defer removePeer(sessionID)
	_ = stt.CloseSession(context.Background(), &stt.CloseSessionParams{SessionID: sessionID})
	defer stt.CloseSession(context.Background(), &stt.CloseSessionParams{SessionID: sessionID})

	clientPC, err := pion.NewPeerConnection(pion.Configuration{})
	if err != nil {
		t.Fatalf("create client peer connection: %v", err)
	}
	defer clientPC.Close()

	audioTrack, err := pion.NewTrackLocalStaticSample(
		pion.RTPCodecCapability{MimeType: pion.MimeTypeOpus},
		"audio",
		"veil-test",
	)
	if err != nil {
		t.Fatalf("create local audio track: %v", err)
	}

	sender, err := clientPC.AddTrack(audioTrack)
	if err != nil {
		t.Fatalf("add local track: %v", err)
	}
	go drainRTCP(sender)

	offer, err := clientPC.CreateOffer(nil)
	if err != nil {
		t.Fatalf("create offer: %v", err)
	}
	offerGatheringComplete := pion.GatheringCompletePromise(clientPC)
	if err := clientPC.SetLocalDescription(offer); err != nil {
		t.Fatalf("set client local description: %v", err)
	}
	<-offerGatheringComplete

	answer, err := Offer(context.Background(), &OfferRequest{
		SessionID: sessionID,
		SDP:       clientPC.LocalDescription().SDP,
	})
	if err != nil {
		t.Fatalf("server offer handling failed: %v", err)
	}
	if answer.SDP == "" {
		t.Fatal("expected non-empty SDP answer")
	}

	serverPC := peerForSession(t, sessionID)
	serverGatheringComplete := pion.GatheringCompletePromise(serverPC)
	<-serverGatheringComplete

	if err := clientPC.SetRemoteDescription(*serverPC.LocalDescription()); err != nil {
		t.Fatalf("set client remote description: %v", err)
	}

	waitForPeerConnected(t, clientPC, 5*time.Second)
	waitForPeerConnected(t, serverPC, 5*time.Second)

	packet := makeVoiceLikeOpusPackets(t, 1)[0]
	if err := audioTrack.WriteSample(media.Sample{
		Data:     packet,
		Duration: 20 * time.Millisecond,
	}); err != nil {
		t.Fatalf("write audio sample: %v", err)
	}

	waitForPeerClosed(t, serverPC, 5*time.Second)
}

func TestOffer_EndToEndEncryptedDataChannelIntoSTTBuffer(t *testing.T) {
	withTempTransportConfigDir(t)

	const sessionID = "e2e-encrypted-session"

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

	clientPC, err := pion.NewPeerConnection(pion.Configuration{})
	if err != nil {
		t.Fatalf("create client peer connection: %v", err)
	}
	defer clientPC.Close()

	if _, err := clientPC.AddTransceiverFromKind(pion.RTPCodecTypeAudio, pion.RTPTransceiverInit{
		Direction: pion.RTPTransceiverDirectionRecvonly,
	}); err != nil {
		t.Fatalf("add recvonly audio transceiver: %v", err)
	}

	audioChannel, err := clientPC.CreateDataChannel(encryptedAudioDataChannelLabel, nil)
	if err != nil {
		t.Fatalf("create data channel: %v", err)
	}

	offer, err := clientPC.CreateOffer(nil)
	if err != nil {
		t.Fatalf("create offer: %v", err)
	}
	offerGatheringComplete := pion.GatheringCompletePromise(clientPC)
	if err := clientPC.SetLocalDescription(offer); err != nil {
		t.Fatalf("set client local description: %v", err)
	}
	<-offerGatheringComplete

	answer, err := Offer(context.Background(), &OfferRequest{
		SessionID: sessionID,
		SDP:       clientPC.LocalDescription().SDP,
	})
	if err != nil {
		t.Fatalf("server offer handling failed: %v", err)
	}
	if answer.SDP == "" {
		t.Fatal("expected non-empty SDP answer")
	}

	serverPC := peerForSession(t, sessionID)
	serverGatheringComplete := pion.GatheringCompletePromise(serverPC)
	<-serverGatheringComplete

	if err := clientPC.SetRemoteDescription(*serverPC.LocalDescription()); err != nil {
		t.Fatalf("set client remote description: %v", err)
	}

	waitForPeerConnected(t, clientPC, 5*time.Second)
	waitForPeerConnected(t, serverPC, 5*time.Second)
	waitForDataChannelOpen(t, audioChannel, 5*time.Second)

	rawSessionKey := make([]byte, transportSessionKeyBytes)
	if _, err := rand.Read(rawSessionKey); err != nil {
		t.Fatalf("read session key: %v", err)
	}

	initFrame, err := buildInitFrame(&keys.PrivateKey.PublicKey, rawSessionKey)
	if err != nil {
		t.Fatalf("build init frame: %v", err)
	}
	ack := listenForEncryptedTransportAck(audioChannel)
	if err := audioChannel.Send(initFrame); err != nil {
		t.Fatalf("send init frame: %v", err)
	}
	waitForEncryptedTransportAck(t, ack, 5*time.Second)

	pcm := bytes.Repeat([]byte{0x44, 0x55}, 3200)
	audioFrame, err := buildAudioFrame(rawSessionKey, 1, pcm)
	if err != nil {
		t.Fatalf("build audio frame: %v", err)
	}
	if err := audioChannel.Send(audioFrame); err != nil {
		t.Fatalf("send audio frame: %v", err)
	}

	var capturedPCM []byte
	restoreWhisper := stt.SetWhisperRunnerForTesting(func(ctx context.Context, req stt.TranscriptionRequest) (string, error) {
		capturedPCM = append([]byte(nil), req.PCM...)
		return "ok", nil
	})
	defer restoreWhisper()

	gotPCM := waitForDecodedPCM(t, sessionID, len(pcm), func() []byte {
		return append([]byte(nil), capturedPCM...)
	})
	if !bytes.Equal(gotPCM, pcm) {
		t.Fatal("encrypted data channel pcm did not reach STT unchanged")
	}
}

func drainRTCP(sender *pion.RTPSender) {
	buf := make([]byte, 1500)
	for {
		if _, _, err := sender.Read(buf); err != nil {
			return
		}
	}
}

func peerForSession(t *testing.T, sessionID string) *pion.PeerConnection {
	t.Helper()

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		peersMu.RLock()
		pc := peers[sessionID]
		peersMu.RUnlock()
		if pc != nil {
			return pc
		}
		time.Sleep(10 * time.Millisecond)
	}

	t.Fatalf("peer connection for session %q was not stored", sessionID)
	return nil
}

func waitForPeerConnected(t *testing.T, pc *pion.PeerConnection, timeout time.Duration) {
	t.Helper()

	if pc.ConnectionState() == pion.PeerConnectionStateConnected {
		return
	}

	connected := make(chan struct{})
	pc.OnConnectionStateChange(func(state pion.PeerConnectionState) {
		if state == pion.PeerConnectionStateConnected {
			select {
			case <-connected:
			default:
				close(connected)
			}
		}
	})

	select {
	case <-connected:
	case <-time.After(timeout):
		t.Fatalf("peer connection did not reach connected state, current=%s", pc.ConnectionState())
	}
}

func waitForPeerClosed(t *testing.T, pc *pion.PeerConnection, timeout time.Duration) {
	t.Helper()

	if pc.ConnectionState() == pion.PeerConnectionStateClosed {
		return
	}

	closed := make(chan struct{})
	pc.OnConnectionStateChange(func(state pion.PeerConnectionState) {
		if state == pion.PeerConnectionStateClosed || state == pion.PeerConnectionStateFailed {
			select {
			case <-closed:
			default:
				close(closed)
			}
		}
	})

	select {
	case <-closed:
	case <-time.After(timeout):
		t.Fatalf("peer connection did not close, current=%s", pc.ConnectionState())
	}
}

func waitForDecodedPCM(t *testing.T, sessionID string, expectedLen int, snapshot func() []byte) []byte {
	t.Helper()

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := stt.Transcribe(context.Background(), &stt.TranscribeParams{SessionID: sessionID}); err != nil {
			t.Fatalf("transcribe session %q: %v", sessionID, err)
		}

		got := snapshot()
		if len(got) >= expectedLen {
			return got
		}

		time.Sleep(20 * time.Millisecond)
	}

	t.Fatalf("timed out waiting for %d decoded bytes", expectedLen)
	return nil
}

func waitForDataChannelOpen(t *testing.T, dc *pion.DataChannel, timeout time.Duration) {
	t.Helper()

	if dc.ReadyState() == pion.DataChannelStateOpen {
		return
	}

	opened := make(chan struct{})
	dc.OnOpen(func() {
		select {
		case <-opened:
		default:
			close(opened)
		}
	})

	select {
	case <-opened:
	case <-time.After(timeout):
		t.Fatalf("data channel did not reach open state, current=%s", dc.ReadyState())
	}
}

func listenForEncryptedTransportAck(dc *pion.DataChannel) <-chan struct{} {
	acked := make(chan struct{})
	dc.OnMessage(func(msg pion.DataChannelMessage) {
		if msg.IsString || len(msg.Data) != 6 {
			return
		}
		if string(msg.Data[:4]) != transportFrameMagic || msg.Data[4] != transportFrameVersion {
			return
		}
		if msg.Data[5] != transportFrameTypeAck {
			return
		}

		select {
		case <-acked:
		default:
			close(acked)
		}
	})
	return acked
}

func waitForEncryptedTransportAck(t *testing.T, acked <-chan struct{}, timeout time.Duration) {
	t.Helper()

	select {
	case <-acked:
	case <-time.After(timeout):
		t.Fatal("timed out waiting for encrypted transport ack")
	}
}

func makeVoiceLikeOpusPackets(t *testing.T, frameCount int) [][]byte {
	t.Helper()

	encoder, err := opuscodec.NewEncoder(48000, 2, opuscodec.AppVoIP)
	if err != nil {
		t.Fatalf("create opus encoder: %v", err)
	}
	defer encoder.Close()

	packets := make([][]byte, 0, frameCount)
	for frame := 0; frame < frameCount; frame++ {
		pcm := makeVoiceLikeStereoFrame48k(frame * 960)
		encoded := make([]byte, 4096)
		n, err := encoder.Encode(pcm, encoded)
		if err != nil {
			t.Fatalf("encode voice frame %d: %v", frame, err)
		}
		packets = append(packets, append([]byte(nil), encoded[:n]...))
	}

	return packets
}

func makeVoiceLikeStereoFrame48k(sampleOffset int) []int16 {
	const samplesPerChannel = 960

	frame := make([]int16, samplesPerChannel*2)
	for i := 0; i < samplesPerChannel; i++ {
		sampleIndex := sampleOffset + i
		t := float64(sampleIndex) / 48000.0
		voice := 0.55*math.Sin(2*math.Pi*180*t) +
			0.25*math.Sin(2*math.Pi*540*t) +
			0.18*math.Sin(2*math.Pi*900*t)
		envelope := 0.6 + 0.4*math.Sin(2*math.Pi*3*t)
		value := int16(voice * envelope * 12000)

		frame[i*2] = value
		frame[i*2+1] = value
	}
	return frame
}
