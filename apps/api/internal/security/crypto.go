package security

import (
	"bufio"
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"strings"

	"hoprism/internal/platform/problem"
)

const (
	encPrefix = "enc:v1:"
	// The colon in the escape marker is outside the ciphertext base64 alphabet.
	plainEscape = encPrefix + "plain:"
	// #nosec G101 -- public authenticated-data context for the credential format.
	credAAD           = "hoprism:cred:v1"
	snapshotMagicV2   = "HPRMENC2"
	snapshotChunkSize = 64 << 10
)

// Cipher provides optional AES-256-GCM envelope encryption for persisted credentials.
type Cipher struct {
	aead cipher.AEAD
}

// NewCipher constructs a Cipher from HOPRISM_MASTER_KEY_FILE or HOPRISM_MASTER_KEY.
// When neither is configured, a disabled pass-through Cipher is returned.
func NewCipher(masterKey, keyFile string) (*Cipher, error) {
	raw := strings.TrimSpace(masterKey)
	if strings.TrimSpace(keyFile) != "" {
		content, err := os.ReadFile(strings.TrimSpace(keyFile))
		if err != nil {
			return nil, err
		}
		raw = strings.TrimSpace(string(content))
	}
	if raw == "" {
		return &Cipher{}, nil
	}
	var keyBytes []byte
	if decoded, err := hex.DecodeString(raw); err == nil && len(decoded) == 32 {
		keyBytes = decoded
	} else if decoded, err := base64.StdEncoding.DecodeString(raw); err == nil && len(decoded) == 32 {
		keyBytes = decoded
	} else {
		var err error
		keyBytes, err = pbkdf2.Key(sha256.New, raw, []byte("hoprism:master:v2"), pbkdf2Iterations, 32)
		if err != nil {
			return nil, err
		}
	}
	block, err := aes.NewCipher(keyBytes)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Cipher{aead: aead}, nil
}

func (c *Cipher) Enabled() bool {
	return c != nil && c.aead != nil
}

func (c *Cipher) EncryptString(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	if !c.Enabled() {
		if strings.HasPrefix(plain, encPrefix) {
			return plainEscape + plain, nil
		}
		return plain, nil
	}

	nonce := make([]byte, c.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := c.aead.Seal(nonce, nonce, []byte(plain), []byte(credAAD))
	return encPrefix + base64.StdEncoding.EncodeToString(sealed), nil
}

// EncryptExisting is reserved for explicit, offline migration. Verify any
// ciphertext in place so a retry never encrypts the same value twice.
func (c *Cipher) EncryptExisting(stored string) (string, error) {
	if !c.Enabled() {
		return "", errors.New("credential migration requires a master key")
	}
	if strings.HasPrefix(stored, encPrefix) && !strings.HasPrefix(stored, plainEscape+encPrefix) {
		_, err := c.DecryptString(stored)
		return stored, err
	}
	if strings.HasPrefix(stored, plainEscape+encPrefix) {
		stored = strings.TrimPrefix(stored, plainEscape)
	}
	return c.EncryptString(stored)
}

func (c *Cipher) DecryptString(stored string) (string, error) {
	if stored == "" {
		return "", nil
	}
	if !c.Enabled() {
		if strings.HasPrefix(stored, plainEscape+encPrefix) {
			return strings.TrimPrefix(stored, plainEscape), nil
		}
		if strings.HasPrefix(stored, encPrefix) {
			return "", problem.NewLocalizedError(
				"MASTER_KEY_REQUIRED",
				"",
				"数据库包含加密凭据，但未配置主密钥 HOPRISM_MASTER_KEY 或 HOPRISM_MASTER_KEY_FILE",
				"Database contains encrypted credentials, but HOPRISM_MASTER_KEY or HOPRISM_MASTER_KEY_FILE is not configured",
			)
		}
		return stored, nil
	}
	if !strings.HasPrefix(stored, encPrefix) {
		return "", problem.NewLocalizedError(
			"PLAINTEXT_CREDENTIALS_REJECTED",
			"",
			"数据库包含未加密凭据，无法在启用主密钥时读取",
			"Database contains unencrypted credentials, which cannot be read while master key encryption is enabled",
		)
	}

	payload, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, encPrefix))
	if err != nil {
		return "", problem.NewLocalizedError("INVALID_CREDENTIAL", "", "加密凭据格式无效", "Invalid encrypted credential format")
	}
	ns := c.aead.NonceSize()
	if len(payload) < ns {
		return "", problem.NewLocalizedError("CORRUPT_CREDENTIAL", "", "加密凭据已损坏", "Encrypted credential is corrupted")
	}
	plain, err := c.aead.Open(nil, payload[:ns], payload[ns:], []byte(credAAD))
	if err != nil {
		return "", problem.NewLocalizedError("CREDENTIAL_DECRYPT_FAILED", "", "主密钥无法解密保存的凭据", "Master key failed to decrypt stored credentials")
	}
	return string(plain), nil
}

func IsEncryptedSnapshot(data []byte) bool {
	return len(data) >= len(snapshotMagicV2) &&
		bytes.Equal(data[:len(snapshotMagicV2)], []byte(snapshotMagicV2))
}

const pbkdf2Iterations = 600_000

func deriveSnapshotKey(passphrase string, salt []byte) ([]byte, error) {
	return pbkdf2.Key(sha256.New, passphrase, salt, pbkdf2Iterations, 32)
}

func snapshotChunkNonce(baseNonce []byte, chunkIdx uint64) []byte {
	var nonce [12]byte
	copy(nonce[:], baseNonce)
	var seq [8]byte
	binary.BigEndian.PutUint64(seq[:], chunkIdx)
	for i := range 8 {
		nonce[4+i] ^= seq[i]
	}
	return nonce[:]
}

func snapshotChunkAAD(header []byte, chunkIdx uint64, final bool) []byte {
	aad := make([]byte, len(header)+9)
	copy(aad, header)
	binary.BigEndian.PutUint64(aad[len(header):], chunkIdx)
	if final {
		aad[len(header)+8] = 1
	}
	return aad
}

// EncryptSnapshotStream wraps a snapshot reader with PBKDF2-SHA256 + chunked AES-256-GCM (HPRMENC2).
func EncryptSnapshotStream(dst io.Writer, src io.Reader, passphrase string, maxPlainBytes int64) error {
	if passphrase == "" {
		return problem.NewLocalizedError("PASSPHRASE_REQUIRED", "passphrase", "加密口令不能为空", "Encryption passphrase cannot be empty")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return err
	}
	baseNonce := make([]byte, 12)
	if _, err := rand.Read(baseNonce); err != nil {
		return err
	}
	snapshotKey, err := deriveSnapshotKey(passphrase, salt)
	if err != nil {
		return err
	}
	block, err := aes.NewCipher(snapshotKey)
	if err != nil {
		return err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}

	header := make([]byte, 0, len(snapshotMagicV2)+len(salt)+len(baseNonce))
	header = append(header, snapshotMagicV2...)
	header = append(header, salt...)
	header = append(header, baseNonce...)
	if _, err := dst.Write(header); err != nil {
		return err
	}

	buf := make([]byte, snapshotChunkSize)
	out := make([]byte, 4+snapshotChunkSize+aead.Overhead())
	reader := bufio.NewReaderSize(src, snapshotChunkSize)
	var totalRead int64
	var chunkIdx uint64

	for {
		n, readErr := io.ReadFull(reader, buf)
		if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
			return readErr
		}
		totalRead += int64(n)
		if maxPlainBytes > 0 && totalRead > maxPlainBytes {
			return problem.NewLocalizedError("SNAPSHOT_TOO_LARGE", "", "面板快照超过大小限制", "Panel snapshot exceeds size limit")
		}
		peekErr := io.EOF
		if readErr == nil {
			_, peekErr = reader.Peek(1)
			if peekErr != nil && !errors.Is(peekErr, io.EOF) {
				return peekErr
			}
		}
		final := errors.Is(readErr, io.EOF) || errors.Is(readErr, io.ErrUnexpectedEOF) || errors.Is(peekErr, io.EOF)
		nonce := snapshotChunkNonce(baseNonce, chunkIdx)
		aad := snapshotChunkAAD(header, chunkIdx, final)
		sealed := aead.Seal(out[4:4], nonce, buf[:n], aad)
		binary.BigEndian.PutUint32(out[:4], uint32(len(sealed))) // #nosec G115 -- one 64 KiB chunk plus GCM overhead.
		if _, err := dst.Write(out[:4+len(sealed)]); err != nil {
			return err
		}
		chunkIdx++
		if final {
			break
		}
	}
	return nil
}

// DecryptSnapshotStream decrypts an HPRMENC2 streaming snapshot payload into dst.
func DecryptSnapshotStream(dst io.Writer, src io.Reader, passphrase string, maxPlainBytes int64) error {
	var magic [8]byte
	if _, err := io.ReadFull(src, magic[:]); err != nil {
		return problem.NewLocalizedError("NOT_ENCRYPTED_SNAPSHOT", "", "不是加密的 Hoprism 快照", "Not an encrypted Hoprism snapshot")
	}
	if string(magic[:]) != snapshotMagicV2 {
		return problem.NewLocalizedError("NOT_ENCRYPTED_SNAPSHOT", "", "不是加密的 Hoprism 快照", "Not an encrypted Hoprism snapshot")
	}
	if passphrase == "" {
		return problem.NewLocalizedError("PASSPHRASE_REQUIRED", "passphrase", "此快照已加密，请输入解密口令", "This snapshot is encrypted; enter the decryption passphrase")
	}
	return decryptSnapshotStreamV2(dst, magic[:], src, passphrase, maxPlainBytes)
}

func decryptSnapshotStreamV2(dst io.Writer, magic []byte, src io.Reader, passphrase string, maxPlainBytes int64) error {
	var restHeader [28]byte
	if _, err := io.ReadFull(src, restHeader[:]); err != nil {
		return problem.NewLocalizedError("CORRUPT_SNAPSHOT", "", "加密快照已损坏", "Encrypted snapshot is corrupted")
	}
	header := append(append([]byte(nil), magic...), restHeader[:]...)
	salt := restHeader[:16]
	baseNonce := restHeader[16:28]

	snapshotKey, err := deriveSnapshotKey(passphrase, salt)
	if err != nil {
		return err
	}
	block, err := aes.NewCipher(snapshotKey)
	if err != nil {
		return err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}

	maxCipherChunk := snapshotChunkSize + aead.Overhead()
	cipherBuf := make([]byte, maxCipherChunk)
	plainBuf := make([]byte, 0, snapshotChunkSize)
	var lenBuf [4]byte
	var chunkIdx uint64
	var totalWritten int64

	reader := bufio.NewReaderSize(src, snapshotChunkSize)
	for {
		if _, err := io.ReadFull(reader, lenBuf[:]); err != nil {
			return problem.NewLocalizedError("SNAPSHOT_DECRYPT_FAILED", "passphrase", "快照解密口令错误或文件已损坏", "Incorrect snapshot passphrase or corrupted file")
		}
		frameLen := int(binary.BigEndian.Uint32(lenBuf[:]))
		if frameLen < aead.Overhead() || frameLen > maxCipherChunk {
			return problem.NewLocalizedError("SNAPSHOT_DECRYPT_FAILED", "passphrase", "快照解密口令错误或文件已损坏", "Incorrect snapshot passphrase or corrupted file")
		}
		if _, err := io.ReadFull(reader, cipherBuf[:frameLen]); err != nil {
			return problem.NewLocalizedError("SNAPSHOT_DECRYPT_FAILED", "passphrase", "快照解密口令错误或文件已损坏", "Incorrect snapshot passphrase or corrupted file")
		}
		_, peekErr := reader.Peek(1)
		if peekErr != nil && !errors.Is(peekErr, io.EOF) {
			return peekErr
		}
		final := errors.Is(peekErr, io.EOF)
		nonce := snapshotChunkNonce(baseNonce, chunkIdx)
		aad := snapshotChunkAAD(header, chunkIdx, final)
		plain, err := aead.Open(plainBuf[:0], nonce, cipherBuf[:frameLen], aad)
		if err != nil {
			return problem.NewLocalizedError("SNAPSHOT_DECRYPT_FAILED", "passphrase", "快照解密口令错误或文件已损坏", "Incorrect snapshot passphrase or corrupted file")
		}
		totalWritten += int64(len(plain))
		if maxPlainBytes > 0 && totalWritten > maxPlainBytes {
			return problem.NewLocalizedError("SNAPSHOT_TOO_LARGE", "", "面板快照超过大小限制", "Panel snapshot exceeds size limit")
		}
		if _, err := dst.Write(plain); err != nil {
			return err
		}
		chunkIdx++
		if final {
			break
		}
	}
	return nil
}

// EncryptSnapshot wraps a SQLite snapshot with PBKDF2-SHA256 + chunked AES-256-GCM (HPRMENC2).
func EncryptSnapshot(plain []byte, passphrase string) ([]byte, error) {
	var out bytes.Buffer
	out.Grow(len(plain) + 64)
	if err := EncryptSnapshotStream(&out, bytes.NewReader(plain), passphrase, 0); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// DecryptSnapshot decrypts an HPRMENC2 snapshot payload.
func DecryptSnapshot(data []byte, passphrase string) ([]byte, error) {
	if !IsEncryptedSnapshot(data) {
		return nil, problem.NewLocalizedError("NOT_ENCRYPTED_SNAPSHOT", "", "不是加密的 Hoprism 快照", "Not an encrypted Hoprism snapshot")
	}
	var out bytes.Buffer
	if err := DecryptSnapshotStream(&out, bytes.NewReader(data), passphrase, 0); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
