package webrtc

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

const (
	transportPrivateKeyFile = "webrtc_transport_private_key.pem"
	transportPublicKeyFile  = "webrtc_transport_public_key.pem"
	transportKeyBits        = 3072
	transportConfigDirEnv   = "VEIL_TRANSPORT_CONFIG_DIR"
)

type transportKeys struct {
	PrivateKey           *rsa.PrivateKey
	PublicKeyPEM         string
	PublicKeyFingerprint string
}

var (
	transportKeysOnce sync.Once
	transportKeysCfg  transportKeys
	transportKeysErr  error

	transportConfigDirFunc = defaultTransportConfigDir
)

func getTransportKeys() (transportKeys, error) {
	transportKeysOnce.Do(func() {
		transportKeysCfg, transportKeysErr = loadOrCreateTransportKeys()
	})
	return transportKeysCfg, transportKeysErr
}

func loadOrCreateTransportKeys() (transportKeys, error) {
	if key, err := loadTransportKeysFromDisk(); err == nil {
		return key, nil
	}

	privateKey, err := rsa.GenerateKey(rand.Reader, transportKeyBits)
	if err != nil {
		return transportKeys{}, fmt.Errorf("generate transport rsa key: %w", err)
	}

	publicPEM, fingerprint, err := marshalTransportPublicKey(&privateKey.PublicKey)
	if err != nil {
		return transportKeys{}, err
	}

	privatePEM, err := marshalTransportPrivateKey(privateKey)
	if err != nil {
		return transportKeys{}, err
	}

	if err := writeTransportConfigText(transportPrivateKeyFile, privatePEM); err != nil {
		return transportKeys{}, fmt.Errorf("persist transport private key: %w", err)
	}
	if err := writeTransportConfigText(transportPublicKeyFile, publicPEM); err != nil {
		return transportKeys{}, fmt.Errorf("persist transport public key: %w", err)
	}

	return transportKeys{
		PrivateKey:           privateKey,
		PublicKeyPEM:         publicPEM,
		PublicKeyFingerprint: fingerprint,
	}, nil
}

func loadTransportKeysFromDisk() (transportKeys, error) {
	privatePEM := readTransportConfigText(transportPrivateKeyFile)
	if privatePEM == "" {
		return transportKeys{}, fmt.Errorf("transport private key missing")
	}

	privateKey, err := parseTransportPrivateKeyPEM(privatePEM)
	if err != nil {
		return transportKeys{}, fmt.Errorf("parse transport private key: %w", err)
	}

	publicPEM, fingerprint, err := marshalTransportPublicKey(&privateKey.PublicKey)
	if err != nil {
		return transportKeys{}, err
	}

	storedPublicPEM := readTransportConfigText(transportPublicKeyFile)
	if storedPublicPEM != publicPEM {
		if err := writeTransportConfigText(transportPublicKeyFile, publicPEM); err != nil {
			return transportKeys{}, fmt.Errorf("repair transport public key: %w", err)
		}
	}

	return transportKeys{
		PrivateKey:           privateKey,
		PublicKeyPEM:         publicPEM,
		PublicKeyFingerprint: fingerprint,
	}, nil
}

func parseTransportPrivateKeyPEM(value string) (*rsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(strings.TrimSpace(value)))
	if block == nil {
		return nil, fmt.Errorf("missing private key pem block")
	}

	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}

	privateKey, ok := key.(*rsa.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("unexpected private key type %T", key)
	}

	return privateKey, nil
}

func marshalTransportPrivateKey(privateKey *rsa.PrivateKey) (string, error) {
	privateDER, err := x509.MarshalPKCS8PrivateKey(privateKey)
	if err != nil {
		return "", fmt.Errorf("marshal transport private key: %w", err)
	}

	return string(pem.EncodeToMemory(&pem.Block{
		Type:  "PRIVATE KEY",
		Bytes: privateDER,
	})), nil
}

func marshalTransportPublicKey(publicKey *rsa.PublicKey) (string, string, error) {
	publicDER, err := x509.MarshalPKIXPublicKey(publicKey)
	if err != nil {
		return "", "", fmt.Errorf("marshal transport public key: %w", err)
	}

	sum := sha256.Sum256(publicDER)
	fingerprint := base64.RawURLEncoding.EncodeToString(sum[:])

	return string(pem.EncodeToMemory(&pem.Block{
		Type:  "PUBLIC KEY",
		Bytes: publicDER,
	})), fingerprint, nil
}

func defaultTransportConfigDir() string {
	if dir := strings.TrimSpace(os.Getenv(transportConfigDirEnv)); dir != "" {
		return filepath.Join(dir, "veil")
	}
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "veil")
	}
	if dir := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); dir != "" {
		return filepath.Join(dir, "veil")
	}
	if home := strings.TrimSpace(os.Getenv("HOME")); home != "" {
		return filepath.Join(home, ".config", "veil")
	}
	return filepath.Join(os.TempDir(), "veil")
}

func readTransportConfigText(name string) string {
	dir := transportConfigDirFunc()
	if dir == "" {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func writeTransportConfigText(name, value string) error {
	dir := transportConfigDirFunc()
	if dir == "" {
		return fmt.Errorf("resolve transport config dir")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, name), []byte(strings.TrimSpace(value)), 0o600)
}

func resetTransportKeysForTesting() {
	transportKeysOnce = sync.Once{}
	transportKeysCfg = transportKeys{}
	transportKeysErr = nil
}
