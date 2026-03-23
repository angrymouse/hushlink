package webrtc

import (
	"testing"

	"github.com/pion/webrtc/v4"
)

func TestStorePeer(t *testing.T) {
	// Clean global state.
	peersMu.Lock()
	peers = make(map[string]*webrtc.PeerConnection)
	peersMu.Unlock()

	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatalf("failed to create peer connection: %v", err)
	}
	defer pc.Close()

	storePeer("sess-1", pc)

	peersMu.RLock()
	got, ok := peers["sess-1"]
	peersMu.RUnlock()

	if !ok {
		t.Fatal("expected peer to be stored")
	}
	if got != pc {
		t.Fatal("expected same peer connection")
	}

	// Clean up.
	removePeer("sess-1")
}

func TestStorePeer_ReplacesExisting(t *testing.T) {
	peersMu.Lock()
	peers = make(map[string]*webrtc.PeerConnection)
	peersMu.Unlock()

	pc1, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}

	pc2, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc2.Close()

	storePeer("sess-2", pc1)
	storePeer("sess-2", pc2)

	peersMu.RLock()
	got := peers["sess-2"]
	peersMu.RUnlock()

	if got != pc2 {
		t.Fatal("expected peer to be replaced with pc2")
	}

	// pc1 should be closed by storePeer.
	if pc1.ConnectionState() != webrtc.PeerConnectionStateClosed {
		t.Fatal("expected old peer connection to be closed")
	}

	removePeer("sess-2")
}

func TestRemovePeer(t *testing.T) {
	peersMu.Lock()
	peers = make(map[string]*webrtc.PeerConnection)
	peersMu.Unlock()

	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}

	storePeer("sess-3", pc)
	removePeer("sess-3")

	peersMu.RLock()
	_, ok := peers["sess-3"]
	peersMu.RUnlock()

	if ok {
		t.Fatal("expected peer to be removed")
	}

	if pc.ConnectionState() != webrtc.PeerConnectionStateClosed {
		t.Fatal("expected peer connection to be closed")
	}
}

func TestRemovePeer_NonExistent(t *testing.T) {
	peersMu.Lock()
	peers = make(map[string]*webrtc.PeerConnection)
	peersMu.Unlock()

	// Should not panic.
	removePeer("does-not-exist")
}

func TestErrSessionNotFound(t *testing.T) {
	err := &errSessionNotFound{SessionID: "abc"}
	expected := "session not found: abc"
	if err.Error() != expected {
		t.Fatalf("expected %q, got %q", expected, err.Error())
	}
}

func TestICEConfig(t *testing.T) {
	if len(iceConfig.ICEServers) != 1 {
		t.Fatalf("expected 1 ICE server, got %d", len(iceConfig.ICEServers))
	}
	if iceConfig.ICEServers[0].URLs[0] != "stun:stun.l.google.com:19302" {
		t.Fatalf("unexpected STUN URL: %s", iceConfig.ICEServers[0].URLs[0])
	}
}
