package stt

import (
	"bytes"
	"testing"
)

func TestNewRingBuffer(t *testing.T) {
	rb := newRingBuffer(10)
	if rb.Len() != 0 {
		t.Fatalf("expected len 0, got %d", rb.Len())
	}
	if len(rb.Snapshot()) != 0 {
		t.Fatalf("expected empty snapshot")
	}
}

func TestRingBuffer_WritePartial(t *testing.T) {
	rb := newRingBuffer(10)
	rb.Write([]byte{1, 2, 3})

	if rb.Len() != 3 {
		t.Fatalf("expected len 3, got %d", rb.Len())
	}

	snap := rb.Snapshot()
	expected := []byte{1, 2, 3}
	if !bytes.Equal(snap, expected) {
		t.Fatalf("expected %v, got %v", expected, snap)
	}
}

func TestRingBuffer_WriteFull(t *testing.T) {
	rb := newRingBuffer(5)
	rb.Write([]byte{1, 2, 3, 4, 5})

	if rb.Len() != 5 {
		t.Fatalf("expected len 5, got %d", rb.Len())
	}

	snap := rb.Snapshot()
	expected := []byte{1, 2, 3, 4, 5}
	if !bytes.Equal(snap, expected) {
		t.Fatalf("expected %v, got %v", expected, snap)
	}
}

func TestRingBuffer_WriteOverflow(t *testing.T) {
	rb := newRingBuffer(5)
	rb.Write([]byte{1, 2, 3, 4, 5, 6, 7})

	if rb.Len() != 5 {
		t.Fatalf("expected len 5, got %d", rb.Len())
	}

	// Should keep only the last 5 bytes.
	snap := rb.Snapshot()
	expected := []byte{3, 4, 5, 6, 7}
	if !bytes.Equal(snap, expected) {
		t.Fatalf("expected %v, got %v", expected, snap)
	}
}

func TestRingBuffer_MultipleWrites(t *testing.T) {
	rb := newRingBuffer(5)
	rb.Write([]byte{1, 2, 3})
	rb.Write([]byte{4, 5, 6})

	snap := rb.Snapshot()
	expected := []byte{2, 3, 4, 5, 6}
	if !bytes.Equal(snap, expected) {
		t.Fatalf("expected %v, got %v", expected, snap)
	}
}

func TestRingBuffer_WrapAroundTwice(t *testing.T) {
	rb := newRingBuffer(4)
	rb.Write([]byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10})

	snap := rb.Snapshot()
	expected := []byte{7, 8, 9, 10}
	if !bytes.Equal(snap, expected) {
		t.Fatalf("expected %v, got %v", expected, snap)
	}
}

func TestRingBuffer_SingleByte(t *testing.T) {
	rb := newRingBuffer(3)
	rb.Write([]byte{1})
	rb.Write([]byte{2})
	rb.Write([]byte{3})
	rb.Write([]byte{4})

	snap := rb.Snapshot()
	expected := []byte{2, 3, 4}
	if !bytes.Equal(snap, expected) {
		t.Fatalf("expected %v, got %v", expected, snap)
	}
}

func TestRingBuffer_EmptyWrite(t *testing.T) {
	rb := newRingBuffer(5)
	rb.Write([]byte{1, 2})
	rb.Write([]byte{})
	rb.Write([]byte{3})

	snap := rb.Snapshot()
	expected := []byte{1, 2, 3}
	if !bytes.Equal(snap, expected) {
		t.Fatalf("expected %v, got %v", expected, snap)
	}
}
