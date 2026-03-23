// Package webrtc handles WebRTC signaling and audio reception via Pion.
package webrtc

import (
	"context"
	"sync"
	"time"

	"encore.dev/rlog"
	pion "github.com/pion/webrtc/v4"

	"encore.app/stt"
)

func logInfo(msg string, keysAndValues ...any) {
	defer func() {
		_ = recover()
	}()
	rlog.Info(msg, keysAndValues...)
}

func logError(msg string, keysAndValues ...any) {
	defer func() {
		_ = recover()
	}()
	rlog.Error(msg, keysAndValues...)
}

// peers tracks active peer connections by session ID.
var (
	peers   = make(map[string]*pion.PeerConnection)
	peersMu sync.RWMutex
)

var iceConfig = pion.Configuration{
	ICEServers: []pion.ICEServer{
		{URLs: []string{"stun:stun.l.google.com:19302"}},
	},
}

const encryptedTransportInitTimeout = 10 * time.Second

// OfferRequest is the SDP offer from the client.
type OfferRequest struct {
	SessionID               string   `json:"session_id"`
	SDP                     string   `json:"sdp"`
	Phrases                 []string `json:"phrases"`
	WatchChannelToken       string   `json:"watch_channel_token"`
	WatchChannelOwnerSecret string   `json:"watch_channel_owner_secret"`
}

// AnswerResponse is the SDP answer returned to the client.
type AnswerResponse struct {
	SDP string `json:"sdp"`
}

type TransportConfigResponse struct {
	Protocol                   string `json:"protocol"`
	PublicKeyPEM               string `json:"public_key_pem"`
	PublicKeyFingerprintSHA256 string `json:"public_key_fingerprint_sha256"`
	AudioEncoding              string `json:"audio_encoding"`
	AudioCompression           string `json:"audio_compression"`
	AudioEncryption            string `json:"audio_encryption"`
}

// TransportConfig returns the public key and transport parameters the client
// uses to encrypt and compress audio before sending it over the WebRTC data channel.
//
//encore:api public method=POST path=/webrtc/transport-config
func TransportConfig(ctx context.Context) (*TransportConfigResponse, error) {
	_ = ctx

	keys, err := getTransportKeys()
	if err != nil {
		logError("webrtc transport config failed", "err", err)
		return nil, err
	}

	return &TransportConfigResponse{
		Protocol:                   "hushlink.webrtc.encrypted-audio.v2",
		PublicKeyPEM:               keys.PublicKeyPEM,
		PublicKeyFingerprintSHA256: keys.PublicKeyFingerprint,
		AudioEncoding:              "pcm_s16le_mono_16000",
		AudioCompression:           "zstd-fast",
		AudioEncryption:            "xchacha20poly1305",
	}, nil
}

// Offer accepts a WebRTC SDP offer from the client, creates a peer connection
// configured to receive audio only, and returns an SDP answer.
//
//encore:api public method=POST path=/webrtc/offer
func Offer(ctx context.Context, req *OfferRequest) (*AnswerResponse, error) {
	if err := stt.ConfigureSession(req.SessionID, req.Phrases, req.WatchChannelToken, req.WatchChannelOwnerSecret); err != nil {
		return nil, err
	}

	pc, err := pion.NewPeerConnection(iceConfig)
	if err != nil {
		return nil, err
	}

	// Receive audio only.
	_, err = pc.AddTransceiverFromKind(pion.RTPCodecTypeAudio, pion.RTPTransceiverInit{
		Direction: pion.RTPTransceiverDirectionRecvonly,
	})
	if err != nil {
		pc.Close()
		return nil, err
	}

	if err := attachBackgroundAudio(pc, req.SessionID); err != nil {
		pc.Close()
		return nil, err
	}

	transportReady := make(chan struct{})
	var transportReadyOnce sync.Once
	var transportFailOnce sync.Once
	markTransportReady := func() {
		transportReadyOnce.Do(func() {
			close(transportReady)
		})
	}
	failEncryptedTransport := func(reason string, err error) {
		transportFailOnce.Do(func() {
			if err != nil {
				logError(reason, "session_id", req.SessionID, "err", err)
			} else {
				logError(reason, "session_id", req.SessionID)
			}
			removePeer(req.SessionID)
			if closeErr := pc.Close(); closeErr != nil {
				logError("failed to close peer after encrypted transport failure", "session_id", req.SessionID, "err", closeErr)
			}
			if closeErr := stt.CloseSession(context.Background(), &stt.CloseSessionParams{
				SessionID: req.SessionID,
			}); closeErr != nil {
				logError("failed to close stt session after encrypted transport failure", "session_id", req.SessionID, "err", closeErr)
			}
		})
	}
	audioReceiver := newEncryptedPCMReceiver(req.SessionID, markTransportReady, func(err error) {
		failEncryptedTransport("encrypted audio transport failed", err)
	})

	pc.OnTrack(func(track *pion.TrackRemote, receiver *pion.RTPReceiver) {
		logError("rejecting unexpected unencrypted audio track",
			"session_id", req.SessionID,
			"codec", track.Codec().MimeType,
		)
		failEncryptedTransport("unexpected unencrypted audio track", nil)
	})

	pc.OnDataChannel(func(dc *pion.DataChannel) {
		logInfo("data channel received",
			"session_id", req.SessionID,
			"label", dc.Label(),
		)
		if dc.Label() != encryptedAudioDataChannelLabel {
			failEncryptedTransport("unexpected data channel label", nil)
			return
		}
		audioReceiver.attach(dc)
	})

	pc.OnICEConnectionStateChange(func(state pion.ICEConnectionState) {
		logInfo("ice state changed",
			"session_id", req.SessionID,
			"state", state.String(),
		)
		if state == pion.ICEConnectionStateFailed || state == pion.ICEConnectionStateClosed {
			removePeer(req.SessionID)
		}
	})

	// Set the remote offer.
	offer := pion.SessionDescription{
		Type: pion.SDPTypeOffer,
		SDP:  req.SDP,
	}
	if err := pc.SetRemoteDescription(offer); err != nil {
		pc.Close()
		return nil, err
	}

	// Create and set the answer.
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		pc.Close()
		return nil, err
	}
	gatherComplete := pion.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		pc.Close()
		return nil, err
	}

	storePeer(req.SessionID, pc)

	go func() {
		timer := time.NewTimer(encryptedTransportInitTimeout)
		defer timer.Stop()

		select {
		case <-transportReady:
		case <-timer.C:
			failEncryptedTransport("encrypted audio transport did not initialize", nil)
		}
	}()

	select {
	case <-gatherComplete:
	case <-ctx.Done():
		removePeer(req.SessionID)
		pc.Close()
		return nil, ctx.Err()
	}

	return &AnswerResponse{SDP: pc.LocalDescription().SDP}, nil
}

// CandidateRequest is a trickle ICE candidate from the client.
type CandidateRequest struct {
	SessionID string `json:"session_id"`
	Candidate string `json:"candidate"`
	SDPMid    string `json:"sdp_mid"`
	SDPMLine  uint16 `json:"sdp_mline_index"`
}

// Candidate adds a trickle ICE candidate to an existing peer connection.
//
//encore:api public method=POST path=/webrtc/candidate
func Candidate(ctx context.Context, req *CandidateRequest) error {
	peersMu.RLock()
	pc, ok := peers[req.SessionID]
	peersMu.RUnlock()
	if !ok {
		return &errSessionNotFound{SessionID: req.SessionID}
	}

	return pc.AddICECandidate(pion.ICECandidateInit{
		Candidate:     req.Candidate,
		SDPMid:        &req.SDPMid,
		SDPMLineIndex: &req.SDPMLine,
	})
}

type errSessionNotFound struct {
	SessionID string
}

func (e *errSessionNotFound) Error() string {
	return "session not found: " + e.SessionID
}

func storePeer(id string, pc *pion.PeerConnection) {
	peersMu.Lock()
	// Close any existing connection for this session.
	if old, ok := peers[id]; ok {
		old.Close()
	}
	peers[id] = pc
	peersMu.Unlock()
}

func removePeer(id string) {
	peersMu.Lock()
	if pc, ok := peers[id]; ok {
		pc.Close()
		delete(peers, id)
	}
	peersMu.Unlock()
}
