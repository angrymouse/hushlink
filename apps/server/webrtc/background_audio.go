package webrtc

import (
	"time"

	pion "github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

const (
	backgroundAudioSampleRate    = 48000
	backgroundAudioChannels      = 2
	backgroundAudioFrameDuration = 20 * time.Millisecond
)

var backgroundSilentOpusFrame = []byte{0xfc, 0xff, 0xfe}

func attachBackgroundAudio(pc *pion.PeerConnection, sessionID string) error {
	track, err := pion.NewTrackLocalStaticSample(
		pion.RTPCodecCapability{
			MimeType:  pion.MimeTypeOpus,
			ClockRate: backgroundAudioSampleRate,
			Channels:  backgroundAudioChannels,
		},
		"audio",
		"ambient-session",
	)
	if err != nil {
		return err
	}

	sender, err := pc.AddTrack(track)
	if err != nil {
		return err
	}

	go drainSenderRTCP(sender)
	go streamBackgroundAudio(pc, track, sessionID)
	return nil
}

func drainSenderRTCP(sender *pion.RTPSender) {
	buf := make([]byte, 1500)
	for {
		if _, _, err := sender.Read(buf); err != nil {
			return
		}
	}
}

func streamBackgroundAudio(pc *pion.PeerConnection, track *pion.TrackLocalStaticSample, sessionID string) {
	ticker := time.NewTicker(backgroundAudioFrameDuration)
	defer ticker.Stop()

	for range ticker.C {
		switch pc.ConnectionState() {
		case pion.PeerConnectionStateClosed, pion.PeerConnectionStateFailed:
			return
		}

		if err := track.WriteSample(media.Sample{
			Data:     append([]byte(nil), backgroundSilentOpusFrame...),
			Duration: backgroundAudioFrameDuration,
		}); err != nil {
			if pc.ConnectionState() == pion.PeerConnectionStateClosed || pc.ConnectionState() == pion.PeerConnectionStateFailed {
				return
			}
			logError("background audio write failed", "session_id", sessionID, "err", err)
			return
		}
	}
}
