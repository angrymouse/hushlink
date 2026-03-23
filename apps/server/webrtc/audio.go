package webrtc

import (
	"fmt"
	"strings"

	"encore.app/internal/opuscodec"
	pion "github.com/pion/webrtc/v4"
)

const (
	whisperSampleRate   = 16000
	defaultOpusChannels = 2
	maxFrameDurationMs  = 60
	maxFrameSamples     = whisperSampleRate * maxFrameDurationMs / 1000
)

type opusPCMDecoder struct {
	decoder  *opuscodec.Decoder
	channels int
	pcm      []int16
	mono     []int16
	bytes    []byte
}

func newOpusPCMDecoder(codec pion.RTPCodecParameters) (*opusPCMDecoder, error) {
	if !strings.EqualFold(codec.MimeType, pion.MimeTypeOpus) {
		return nil, fmt.Errorf("unsupported audio codec: %s", codec.MimeType)
	}

	channels := int(codec.Channels)
	if channels == 0 {
		channels = defaultOpusChannels
	}
	if channels != 1 && channels != 2 {
		return nil, fmt.Errorf("unsupported opus channel count: %d", channels)
	}

	decoder, err := opuscodec.NewDecoder(whisperSampleRate, channels)
	if err != nil {
		return nil, fmt.Errorf("create opus decoder: %w", err)
	}

	return &opusPCMDecoder{
		decoder:  decoder,
		channels: channels,
		pcm:      make([]int16, maxFrameSamples*channels),
		mono:     make([]int16, maxFrameSamples),
		bytes:    make([]byte, maxFrameSamples*2),
	}, nil
}

func (d *opusPCMDecoder) Decode(payload []byte) ([]byte, error) {
	if len(payload) == 0 {
		return nil, nil
	}

	samplesPerChannel, err := d.decoder.Decode(payload, d.pcm)
	if err != nil {
		return nil, fmt.Errorf("decode opus payload: %w", err)
	}
	if samplesPerChannel == 0 {
		return nil, nil
	}

	samples := d.pcm[:samplesPerChannel*d.channels]
	mono := samples
	if d.channels == 2 {
		mono = downmixStereoToMono(samples, d.mono[:samplesPerChannel])
	}

	return pcm16ToBytes(mono, d.bytes[:len(mono)*2]), nil
}

func (d *opusPCMDecoder) Close() {
	if d.decoder != nil {
		d.decoder.Close()
	}
}

func downmixStereoToMono(samples []int16, dst []int16) []int16 {
	for i := 0; i < len(dst); i++ {
		left := int32(samples[i*2])
		right := int32(samples[i*2+1])
		dst[i] = int16((left + right) / 2)
	}
	return dst
}

func pcm16ToBytes(samples []int16, dst []byte) []byte {
	for i, sample := range samples {
		j := i * 2
		dst[j] = byte(sample)
		dst[j+1] = byte(sample >> 8)
	}
	return dst[:len(samples)*2]
}
