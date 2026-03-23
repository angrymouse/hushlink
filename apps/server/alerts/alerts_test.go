package alerts

import "testing"

func TestNormalizeVAPIDKeysSwappedPair(t *testing.T) {
	const publicKey = "BLN5lQfAV4wL95OHnqd7qV3CyMfCVxYvBy06SnVAk0nnNAQCTsRmRykGGBqBPdZiZsaAJ2bXqIuAv89xDSHLhec"
	const privateKey = "4vl8vLwTkx2UY8ailqXFz3vGN9VOGBev5nYeD1yfknc"

	keys, swapped, err := normalizeVAPIDKeys(privateKey, publicKey)
	if err != nil {
		t.Fatalf("normalizeVAPIDKeys returned error: %v", err)
	}
	if !swapped {
		t.Fatal("expected swapped pair to be corrected")
	}
	if keys.PublicKey != publicKey {
		t.Fatalf("unexpected public key: %q", keys.PublicKey)
	}
	if keys.PrivateKey != privateKey {
		t.Fatalf("unexpected private key: %q", keys.PrivateKey)
	}
}

func TestNormalizeVAPIDKeysValidPair(t *testing.T) {
	const publicKey = "BLN5lQfAV4wL95OHnqd7qV3CyMfCVxYvBy06SnVAk0nnNAQCTsRmRykGGBqBPdZiZsaAJ2bXqIuAv89xDSHLhec"
	const privateKey = "4vl8vLwTkx2UY8ailqXFz3vGN9VOGBev5nYeD1yfknc"

	keys, swapped, err := normalizeVAPIDKeys(publicKey, privateKey)
	if err != nil {
		t.Fatalf("normalizeVAPIDKeys returned error: %v", err)
	}
	if swapped {
		t.Fatal("did not expect valid pair to be marked as swapped")
	}
	if keys.PublicKey != publicKey {
		t.Fatalf("unexpected public key: %q", keys.PublicKey)
	}
	if keys.PrivateKey != privateKey {
		t.Fatalf("unexpected private key: %q", keys.PrivateKey)
	}
}
