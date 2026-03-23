package webrtc

import (
	"encoding/binary"
	"math"
	"testing"

	"encore.app/internal/opuscodec"
	pion "github.com/pion/webrtc/v4"
)

func TestOpusPCMDecoder_DecodeStereoToMonoPCM16(t *testing.T) {
	encoder, err := opuscodec.NewEncoder(48000, 2, opuscodec.AppVoIP)
	if err != nil {
		t.Fatalf("create opus encoder: %v", err)
	}
	defer encoder.Close()

	frame := makeStereoSineFrame(48000, 960)
	encoded := make([]byte, 4096)
	n, err := encoder.Encode(frame, encoded)
	if err != nil {
		t.Fatalf("encode opus frame: %v", err)
	}

	decoder, err := newOpusPCMDecoder(pion.RTPCodecParameters{
		RTPCodecCapability: pion.RTPCodecCapability{
			MimeType:  pion.MimeTypeOpus,
			ClockRate: 48000,
			Channels:  2,
		},
	})
	if err != nil {
		t.Fatalf("create opus decoder: %v", err)
	}

	pcm, err := decoder.Decode(encoded[:n])
	if err != nil {
		t.Fatalf("decode opus frame: %v", err)
	}

	if len(pcm) != 320*2 {
		t.Fatalf("expected 320 mono PCM16 samples for 20ms at 16kHz, got %d bytes", len(pcm))
	}

	maxAbs := int16(0)
	for i := 0; i < len(pcm); i += 2 {
		sample := int16(binary.LittleEndian.Uint16(pcm[i : i+2]))
		if abs := absInt16(sample); abs > maxAbs {
			maxAbs = abs
		}
	}
	if maxAbs == 0 {
		t.Fatal("expected decoded PCM to contain non-zero audio")
	}
}

func TestNewOpusPCMDecoder_DefaultsZeroChannelsToStereo(t *testing.T) {
	decoder, err := newOpusPCMDecoder(pion.RTPCodecParameters{
		RTPCodecCapability: pion.RTPCodecCapability{
			MimeType:  pion.MimeTypeOpus,
			ClockRate: 48000,
		},
	})
	if err != nil {
		t.Fatalf("create opus decoder: %v", err)
	}
	if decoder.channels != defaultOpusChannels {
		t.Fatalf("expected default channel count %d, got %d", defaultOpusChannels, decoder.channels)
	}
}

func TestPCM16ToBytes(t *testing.T) {
	encoded := pcm16ToBytes([]int16{1, -2, 256}, make([]byte, 6))
	got := []uint16{
		binary.LittleEndian.Uint16(encoded[0:2]),
		binary.LittleEndian.Uint16(encoded[2:4]),
		binary.LittleEndian.Uint16(encoded[4:6]),
	}
	want := []uint16{1, 65534, 256}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("sample %d: expected %d, got %d", i, want[i], got[i])
		}
	}
}

func makeStereoSineFrame(sampleRate, samplesPerChannel int) []int16 {
	frame := make([]int16, samplesPerChannel*2)
	for i := 0; i < samplesPerChannel; i++ {
		value := int16(math.Sin(2*math.Pi*440*float64(i)/float64(sampleRate)) * 12000)
		frame[i*2] = value
		frame[i*2+1] = value
	}
	return frame
}

func absInt16(v int16) int16 {
	if v < 0 {
		return -v
	}
	return v
}
