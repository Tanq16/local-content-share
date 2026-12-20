package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/storage"
)

const codeTries = 3

var totpEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

func hotp(key []byte, counter int64) string {
	mac := hmac.New(sha1.New, key)
	binary.Write(mac, binary.BigEndian, counter)
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	code := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", code%1_000_000)
}

func matchStep(secret, code string, now time.Time) int64 {
	key, err := totpEncoding.DecodeString(secret)
	if err != nil || len(key) < 20 || len(code) != 6 {
		return 0
	}
	step := now.Unix() / 30
	for s := step - 1; s <= step+1; s++ {
		if subtle.ConstantTimeCompare([]byte(hotp(key, s)), []byte(code)) == 1 {
			return s
		}
	}
	return 0
}

func acceptCode(u *User, code string, now time.Time) (int64, bool) {
	step := matchStep(u.TOTPSecret, code, now)
	return step, step > u.TOTPLastStep
}

func (a *Auth) HandleMFAStart(w http.ResponseWriter, r *http.Request, acc Access) {
	a.mu.Lock()
	u := a.users[acc.User.ID]
	if u == nil {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusUnauthorized, "Unauthorized")
		return
	}
	if u.TOTPSecret != "" {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusConflict, "Two-factor authentication is already enabled")
		return
	}
	username := u.Username
	a.mu.Unlock()

	var raw [20]byte
	rand.Read(raw[:])
	sec := totpEncoding.EncodeToString(raw[:])
	uri := fmt.Sprintf("otpauth://totp/%s:%s?secret=%s&issuer=%s",
		url.PathEscape(a.cfg.Name), url.PathEscape(username), sec, url.PathEscape(a.cfg.Name))
	respond.JSON(w, r, http.StatusOK, map[string]string{
		"secret": sec,
		"uri":    uri,
	})
}

func (a *Auth) HandleMFAConfirm(w http.ResponseWriter, r *http.Request, acc Access) {
	var in struct {
		Secret string `json:"secret"`
		Code   string `json:"code"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	sec := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(in.Secret), " ", ""))
	code := strings.TrimSpace(in.Code)

	a.mu.Lock()
	u := a.users[acc.User.ID]
	if u == nil {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusUnauthorized, "Unauthorized")
		return
	}
	if u.TOTPSecret != "" {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusConflict, "Two-factor authentication is already enabled")
		return
	}
	step := matchStep(sec, code, time.Now())
	if step == 0 {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "That code didn't work",
			"field": "code",
		})
		return
	}
	copyUser := *u
	copyUser.TOTPSecret = sec
	copyUser.TOTPLastStep = step
	nextUsers := maps.Clone(a.users)
	nextUsers[copyUser.ID] = &copyUser
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving MFA enrollment", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "Two-factor authentication could not be saved")
		return
	}
	a.users = nextUsers
	username := copyUser.Username
	a.mu.Unlock()

	a.event(r, "mfa.enrolled", username, "")
	respond.JSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

func (a *Auth) HandleMFARemove(w http.ResponseWriter, r *http.Request, acc Access) {
	var in struct {
		Password string `json:"password"`
	}
	if !decodeBody(w, r, &in) {
		return
	}

	a.mu.Lock()
	u := a.users[acc.User.ID]
	if u == nil {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusUnauthorized, "Unauthorized")
		return
	}
	if u.TOTPSecret == "" {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusBadRequest, "Two-factor authentication is not enabled")
		return
	}
	storedHash := u.PasswordHash
	username := u.Username
	a.mu.Unlock()

	var ok bool
	if err := a.hashed(r.Context(), func() { ok, _ = checkPassword(storedHash, in.Password) }); err != nil {
		return
	}
	if !ok {
		a.event(r, "login.failure", username, "wrong password")
		respond.JSON(w, r, http.StatusForbidden, map[string]string{
			"error": "Wrong password",
			"field": "password",
		})
		return
	}

	a.mu.Lock()
	cur := a.users[acc.User.ID]
	if cur == nil {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusUnauthorized, "Unauthorized")
		return
	}
	copyUser := *cur
	copyUser.TOTPSecret = ""
	copyUser.TOTPLastStep = 0
	nextUsers := maps.Clone(a.users)
	nextUsers[copyUser.ID] = &copyUser
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving MFA removal", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "Two-factor authentication could not be removed")
		return
	}
	a.users = nextUsers
	a.mu.Unlock()

	a.event(r, "mfa.reset", username, "")
	respond.JSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}
