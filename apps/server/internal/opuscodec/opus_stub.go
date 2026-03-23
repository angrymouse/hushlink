//go:build !cgo

package opuscodec

import "fmt"

type Application int

const (
	AppVoIP               Application = 0
	AppAudio              Application = 0
	AppRestrictedLowDelay Application = 0
)

type Decoder struct{}

func NewDecoder(sampleRate, channels int) (*Decoder, error) {
	return nil, fmt.Errorf("opus codec requires cgo/libopus in this build")
}

func (d *Decoder) Decode(data []byte, pcm []int16) (int, error) {
	return 0, fmt.Errorf("opus codec requires cgo/libopus in this build")
}

func (d *Decoder) Close() {}

type Encoder struct{}

func NewEncoder(sampleRate, channels int, application Application) (*Encoder, error) {
	return nil, fmt.Errorf("opus codec requires cgo/libopus in this build")
}

func (e *Encoder) Encode(pcm []int16, data []byte) (int, error) {
	return 0, fmt.Errorf("opus codec requires cgo/libopus in this build")
}

func (e *Encoder) Close() {}
