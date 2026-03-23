package stt

// ringBuffer is a fixed-size circular buffer that keeps the last N bytes.
type ringBuffer struct {
	data []byte
	size int
	pos  int
	full bool
}

func newRingBuffer(size int) *ringBuffer {
	return &ringBuffer{
		data: make([]byte, size),
		size: size,
	}
}

// Write appends data to the ring buffer, overwriting oldest data if full.
func (r *ringBuffer) Write(p []byte) {
	for _, b := range p {
		r.data[r.pos] = b
		r.pos = (r.pos + 1) % r.size
		if r.pos == 0 {
			r.full = true
		}
	}
}

// Snapshot returns a copy of the buffered data in chronological order.
func (r *ringBuffer) Snapshot() []byte {
	if !r.full {
		out := make([]byte, r.pos)
		copy(out, r.data[:r.pos])
		return out
	}
	out := make([]byte, r.size)
	// Data from pos..end is older, 0..pos is newer.
	n := copy(out, r.data[r.pos:])
	copy(out[n:], r.data[:r.pos])
	return out
}

// Len returns how many bytes are currently in the buffer.
func (r *ringBuffer) Len() int {
	if r.full {
		return r.size
	}
	return r.pos
}
