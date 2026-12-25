package files

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
)

// Key opens one file. It is random and used once, so that two files with the same picture have nothing in common, no
// key opens more than one file, and there is no main key that could be lost or stolen.
//
// The function keeps it out of a log: whatever prints a Key prints an address or nothing. fmt follows a pointer when
// the verb does not fit.
type Key struct{ of func() []byte }

func keyOf(secret []byte) Key { return Key{func() []byte { return bytes.Clone(secret) }} }

// KeyFrom takes a key out of its row.
func KeyFrom(row []byte) (Key, error) {
	if len(row) != 32 {
		return Key{}, ErrKey
	}
	return keyOf(bytes.Clone(row)), nil
}

// Bytes is for the row of the file only.
func (k Key) Bytes() []byte {
	if k.of == nil {
		return nil
	}
	return k.of()
}

const (
	// form is at the start of a sealed file. Another way to seal gets another one.
	form = "PFE1"
	// The size of a file would tell which picture it is to somebody who has the picture. So it only grows in steps.
	step = 64 << 10
)

func isSealed(data []byte) bool { return bytes.HasPrefix(data, []byte(form)) }

// seal encrypts a file in one piece, because a file is never larger than MaxSize. Nothing of it comes out before all
// of it is known to be right, so no part can be changed, moved or cut off.
func seal(content []byte) ([]byte, Key, error) {
	secret := make([]byte, 32)
	_, _ = rand.Read(secret) // never fails
	key := keyOf(secret)
	lock, err := lockOf(key)
	if err != nil {
		return nil, Key{}, err
	}
	padded := make([]byte, (len(content)/step+1)*step)
	padded[copy(padded, content)] = 1 // where the content ends
	nonce := make([]byte, lock.NonceSize())
	_, _ = rand.Read(nonce) // never fails
	return lock.Seal(append([]byte(form), nonce...), nonce, padded, []byte(form)), key, nil
}

func unseal(data []byte, key Key) ([]byte, error) {
	sealed, ok := bytes.CutPrefix(data, []byte(form))
	if !ok || key.of == nil {
		return nil, ErrKey
	}
	lock, err := lockOf(key)
	if err != nil {
		return nil, err
	}
	if len(sealed) < lock.NonceSize() {
		return nil, ErrDamaged
	}
	padded, err := lock.Open(nil, sealed[:lock.NonceSize()], sealed[lock.NonceSize():], []byte(form))
	if err != nil {
		return nil, ErrKey
	}
	return padded[:bytes.LastIndexByte(padded, 1)], nil
}

func lockOf(key Key) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key.Bytes())
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
