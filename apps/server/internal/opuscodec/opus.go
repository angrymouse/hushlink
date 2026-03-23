//go:build cgo

package opuscodec

/*
#cgo CFLAGS: -I/usr/include/opus
#cgo LDFLAGS: -lopus -lm
#include <opus.h>
#include <stdlib.h>
*/
import "C"

import (
	"fmt"
	"runtime"
	"unsafe"
)

type Application int

const (
	AppVoIP               = Application(C.OPUS_APPLICATION_VOIP)
	AppAudio              = Application(C.OPUS_APPLICATION_AUDIO)
	AppRestrictedLowDelay = Application(C.OPUS_APPLICATION_RESTRICTED_LOWDELAY)
)

type Decoder struct {
	ptr      *C.OpusDecoder
	channels int
}

func NewDecoder(sampleRate, channels int) (*Decoder, error) {
	if channels != 1 && channels != 2 {
		return nil, fmt.Errorf("opus decoder channels must be 1 or 2, got %d", channels)
	}

	var errno C.int
	ptr := C.opus_decoder_create(C.opus_int32(sampleRate), C.int(channels), &errno)
	if ptr == nil {
		return nil, opusError(errno)
	}

	decoder := &Decoder{
		ptr:      ptr,
		channels: channels,
	}
	runtime.SetFinalizer(decoder, (*Decoder).Close)
	return decoder, nil
}

func (d *Decoder) Decode(data []byte, pcm []int16) (int, error) {
	if d.ptr == nil {
		return 0, fmt.Errorf("opus decoder is closed")
	}
	if len(data) == 0 {
		return 0, fmt.Errorf("opus payload is empty")
	}
	if len(pcm) == 0 {
		return 0, fmt.Errorf("opus target PCM buffer is empty")
	}
	if len(pcm)%d.channels != 0 {
		return 0, fmt.Errorf("opus target PCM buffer must be a multiple of channels")
	}

	n := C.opus_decode(
		d.ptr,
		(*C.uchar)(unsafe.Pointer(&data[0])),
		C.opus_int32(len(data)),
		(*C.opus_int16)(unsafe.Pointer(&pcm[0])),
		C.int(len(pcm)/d.channels),
		0,
	)
	if n < 0 {
		return 0, opusError(C.int(n))
	}
	return int(n), nil
}

func (d *Decoder) Close() {
	if d.ptr != nil {
		runtime.SetFinalizer(d, nil)
		C.opus_decoder_destroy(d.ptr)
		d.ptr = nil
	}
}

type Encoder struct {
	ptr      *C.OpusEncoder
	channels int
}

func NewEncoder(sampleRate, channels int, application Application) (*Encoder, error) {
	if channels != 1 && channels != 2 {
		return nil, fmt.Errorf("opus encoder channels must be 1 or 2, got %d", channels)
	}

	var errno C.int
	ptr := C.opus_encoder_create(
		C.opus_int32(sampleRate),
		C.int(channels),
		C.int(application),
		&errno,
	)
	if ptr == nil {
		return nil, opusError(errno)
	}

	encoder := &Encoder{
		ptr:      ptr,
		channels: channels,
	}
	runtime.SetFinalizer(encoder, (*Encoder).Close)
	return encoder, nil
}

func (e *Encoder) Encode(pcm []int16, data []byte) (int, error) {
	if e.ptr == nil {
		return 0, fmt.Errorf("opus encoder is closed")
	}
	if len(pcm) == 0 {
		return 0, fmt.Errorf("opus input PCM buffer is empty")
	}
	if len(data) == 0 {
		return 0, fmt.Errorf("opus target payload buffer is empty")
	}
	if len(pcm)%e.channels != 0 {
		return 0, fmt.Errorf("opus input PCM buffer must be a multiple of channels")
	}

	n := C.opus_encode(
		e.ptr,
		(*C.opus_int16)(unsafe.Pointer(&pcm[0])),
		C.int(len(pcm)/e.channels),
		(*C.uchar)(unsafe.Pointer(&data[0])),
		C.opus_int32(len(data)),
	)
	if n < 0 {
		return 0, opusError(C.int(n))
	}
	return int(n), nil
}

func (e *Encoder) Close() {
	if e.ptr != nil {
		runtime.SetFinalizer(e, nil)
		C.opus_encoder_destroy(e.ptr)
		e.ptr = nil
	}
}

func opusError(code C.int) error {
	return fmt.Errorf("opus error %d: %s", int(code), C.GoString(C.opus_strerror(code)))
}
