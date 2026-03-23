package webrtc

import (
	"crypto/x509"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTransportKeysReturnParseablePublicKey(t *testing.T) {
	withTempTransportConfigDir(t)

	keys, err := getTransportKeys()
	if err != nil {
		t.Fatalf("get transport keys: %v", err)
	}
	if keys.PublicKeyPEM == "" {
		t.Fatal("expected public key pem")
	}
	if keys.PublicKeyFingerprint == "" {
		t.Fatal("expected public key fingerprint")
	}

	block, _ := pem.Decode([]byte(keys.PublicKeyPEM))
	if block == nil {
		t.Fatal("failed to decode returned public key pem")
	}
	if _, err := x509.ParsePKIXPublicKey(block.Bytes); err != nil {
		t.Fatalf("parse public key: %v", err)
	}

	publicPath := filepath.Join(transportConfigDirFunc(), transportPublicKeyFile)
	if _, err := os.Stat(publicPath); err != nil {
		t.Fatalf("expected public key file on disk: %v", err)
	}
}

func TestTransportKeysPersistAndReload(t *testing.T) {
	withTempTransportConfigDir(t)

	first, err := getTransportKeys()
	if err != nil {
		t.Fatalf("first get transport keys: %v", err)
	}
	if first.PublicKeyPEM == "" || first.PublicKeyFingerprint == "" {
		t.Fatal("expected generated transport keys")
	}

	resetTransportKeysForTesting()

	second, err := getTransportKeys()
	if err != nil {
		t.Fatalf("reload transport keys: %v", err)
	}
	if strings.TrimSpace(first.PublicKeyPEM) != strings.TrimSpace(second.PublicKeyPEM) {
		t.Fatal("expected persisted public key to survive reload")
	}
	if first.PublicKeyFingerprint != second.PublicKeyFingerprint {
		t.Fatal("expected persisted fingerprint to survive reload")
	}
}

func TestDefaultTransportConfigDirFallsBackWithoutHome(t *testing.T) {
	t.Setenv(transportConfigDirEnv, "")
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("HOME", "")

	got := defaultTransportConfigDir()
	want := filepath.Join(os.TempDir(), "veil")
	if got != want {
		t.Fatalf("expected temp fallback %q, got %q", want, got)
	}
}

func withTempTransportConfigDir(t *testing.T) {
	t.Helper()

	tempDir := t.TempDir()
	previous := transportConfigDirFunc
	transportConfigDirFunc = func() string { return tempDir }
	resetTransportKeysForTesting()
	t.Cleanup(func() {
		transportConfigDirFunc = previous
		resetTransportKeysForTesting()
	})
}
