package systemupdate

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
)

// ReleasePublicKey is the base64 raw Ed25519 key embedded in release builds.
var ReleasePublicKey string

// ReleaseProof binds a binary to the signed checksum manifest of its release.
type ReleaseProof struct {
	Checksums string `json:"checksums"`
	Signature []byte `json:"signature"`
}

func releaseKey() ed25519.PublicKey {
	key, err := base64.StdEncoding.Strict().DecodeString(ReleasePublicKey)
	if err != nil || len(key) != ed25519.PublicKeySize || base64.StdEncoding.EncodeToString(key) != ReleasePublicKey {
		return nil
	}
	return key
}

func (proof *ReleaseProof) authentic() bool {
	if proof == nil || len(proof.Checksums) > maxChecksumBytes {
		return false
	}
	key := releaseKey()
	return key != nil && ed25519.Verify(key, []byte(proof.Checksums), proof.Signature)
}

// Permits checks the signed executable digest for the selected platform and version.
func (proof *ReleaseProof) Permits(version, platform, arch, digest string) bool {
	if !proof.authentic() || len(digest) != 64 {
		return false
	}
	name := ArchiveName(version, platform, arch)
	// Comments keep checksums.txt compatible with sha256sum -c on release tarballs.
	for _, line := range strings.Split(proof.Checksums, "\n") {
		if line == "# binary "+name+" "+digest {
			return true
		}
	}
	return false
}
