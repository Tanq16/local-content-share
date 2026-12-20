package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/storage"
	"golang.org/x/crypto/argon2"
)

const (
	argonTime       = 3
	argonMemory     = 64 * 1024
	argonThreads    = 4
	argonKeyLen     = 32
	minPasswordRune = 12
)

var (
	b64           = base64.RawStdEncoding
	usernameRe    = regexp.MustCompile(`^[a-z0-9._-]{1,32}$`)
	reservedNames = []string{"root", "admin", "administrator", "user", "guest", "test"}
	dummyHash     = sync.OnceValue(func() string { return hashPassword("timing-equalization-dummy") })
)

type pendingLogin struct {
	userID   string
	expires  time.Time
	code     bool
	password bool
	tries    int
}

func hashPassword(pw string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argonMemory, argonTime, argonThreads, b64.EncodeToString(salt), b64.EncodeToString(key))
}

func checkPassword(phc, pw string) (ok, stale bool) {
	parts := strings.Split(phc, "$")
	if len(parts) != 6 || parts[1] != "argon2id" || parts[2] != fmt.Sprintf("v=%d", argon2.Version) {
		return false, false
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return false, false
	}
	salt, err := b64.DecodeString(parts[4])
	if err != nil {
		return false, false
	}
	want, err := b64.DecodeString(parts[5])
	if err != nil {
		return false, false
	}
	got := argon2.IDKey([]byte(pw), salt, t, m, p, uint32(len(want)))
	ok = subtle.ConstantTimeCompare(got, want) == 1
	return ok, m != argonMemory || t != argonTime || p != argonThreads || len(want) != argonKeyLen
}

func (a *Auth) hashed(ctx context.Context, fn func()) error {
	select {
	case a.hashes <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-a.hashes }()
	fn()
	return nil
}

func (a *Auth) validUsername(name string) bool {
	if !usernameRe.MatchString(name) {
		return false
	}
	if name == a.cfg.App || slices.Contains(reservedNames, name) {
		return false
	}
	return true
}

func (a *Auth) findByUsernameLocked(name string) *User {
	for _, u := range a.users {
		if u.Username == name {
			return u
		}
	}
	return nil
}

func (a *Auth) failed(r *http.Request, id, name, detail string) {
	a.mu.Lock()
	u := a.users[id]
	lockedNow := false
	if u != nil && a.cfg.Multi && !u.Admin && !u.Locked {
		u.FailedAttempts++
		lockedNow = u.FailedAttempts >= lockAt
		u.Locked = lockedNow
		a.saveLogged("users.json")
	}
	a.mu.Unlock()
	a.event(r, "login.failure", name, detail)
	if lockedNow {
		a.event(r, "account.locked", name, "")
	}
}

func (a *Auth) finishLoginLocked(w http.ResponseWriter, u *User) error {
	if u.FailedAttempts > 0 {
		u.FailedAttempts = 0
		a.saveLogged("users.json")
	}
	return a.startSessionLocked(w, u.ID)
}

func (a *Auth) HandleSetupStatus(w http.ResponseWriter, r *http.Request, _ Access) {
	a.mu.Lock()
	pending := a.setupToken != ""
	a.mu.Unlock()
	respond.JSON(w, r, http.StatusOK, map[string]any{
		"pending": pending,
		"multi":   a.cfg.Multi,
	})
}

func (a *Auth) HandleSetup(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Token    string `json:"token"`
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	in.Token = strings.TrimSpace(in.Token)
	in.Username = strings.TrimSpace(in.Username)

	if !a.validUsername(in.Username) {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Use 1 to 32 lowercase letters, digits, dots, underscores, or hyphens, and not a reserved name",
			"field": "username",
		})
		return
	}
	if utf8.RuneCountInString(in.Password) < minPasswordRune {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Password must be at least 12 characters",
			"field": "password",
		})
		return
	}

	a.mu.Lock()
	if a.setupToken == "" {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusForbidden, "Setup is already complete")
		return
	}
	if subtle.ConstantTimeCompare([]byte(in.Token), []byte(a.setupToken)) != 1 {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusForbidden, map[string]string{
			"error": "Invalid setup token",
			"field": "token",
		})
		return
	}
	if a.findByUsernameLocked(in.Username) != nil {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "That username is already taken",
			"field": "username",
		})
		return
	}
	a.mu.Unlock()

	var hash string
	if err := a.hashed(r.Context(), func() { hash = hashPassword(in.Password) }); err != nil {
		return
	}

	a.mu.Lock()
	if a.setupToken == "" || subtle.ConstantTimeCompare([]byte(in.Token), []byte(a.setupToken)) != 1 {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusForbidden, "Setup is already complete")
		return
	}
	if a.findByUsernameLocked(in.Username) != nil {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "That username is already taken",
			"field": "username",
		})
		return
	}
	id := newID()
	for a.users[id] != nil {
		id = newID()
	}
	u := &User{
		ID:           id,
		Username:     in.Username,
		PasswordHash: hash,
		Admin:        a.cfg.Multi,
	}
	nextUsers := maps.Clone(a.users)
	nextUsers[u.ID] = u
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving user during setup", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The account could not be saved")
		return
	}
	a.users = nextUsers
	a.setupToken = ""
	if err := a.startSessionLocked(w, u.ID); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving session during setup", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The sign-in could not be saved")
		return
	}
	a.mu.Unlock()

	a.event(r, "setup.completed", u.Username, "")
	respond.JSON(w, r, http.StatusOK, map[string]string{"next": "done"})
}

func (a *Auth) HandleLogin(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	in.Username = strings.TrimSpace(in.Username)

	a.mu.Lock()
	u := a.findByUsernameLocked(in.Username)
	var userID, storedHash string
	if u != nil {
		userID = u.ID
		storedHash = u.PasswordHash
	}
	a.mu.Unlock()

	var ok, stale bool
	err := a.hashed(r.Context(), func() {
		if storedHash == "" {
			checkPassword(dummyHash(), in.Password)
			return
		}
		ok, stale = checkPassword(storedHash, in.Password)
	})
	if err != nil {
		return
	}
	if !ok {
		detail := "wrong password"
		if storedHash == "" {
			detail = "unknown username"
		}
		a.failed(r, userID, in.Username, detail)
		respond.JSON(w, r, http.StatusUnauthorized, map[string]string{
			"error": "Wrong username or password",
			"field": "password",
		})
		return
	}

	a.mu.Lock()
	cur := a.users[userID]
	if cur == nil {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusUnauthorized, map[string]string{
			"error": "Wrong username or password",
			"field": "password",
		})
		return
	}
	if cur.Locked {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusForbidden, "This account is locked. Ask the admin to reset your password.")
		return
	}
	a.mu.Unlock()

	if stale {
		var fresh string
		if err := a.hashed(r.Context(), func() { fresh = hashPassword(in.Password) }); err == nil {
			a.mu.Lock()
			if cur := a.users[userID]; cur != nil && cur.PasswordHash == storedHash {
				c := *cur
				c.PasswordHash = fresh
				next := maps.Clone(a.users)
				next[c.ID] = &c
				if err := storage.WriteJSON(a.cfg.Dir, "users.json", next); err != nil {
					slog.Error("failed saving rehashed password", "err", err)
				} else {
					a.users = next
				}
			}
			a.mu.Unlock()
		}
	}

	a.mu.Lock()
	cur = a.users[userID]
	if cur == nil {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusUnauthorized, map[string]string{
			"error": "Wrong username or password",
			"field": "password",
		})
		return
	}
	if cur.Locked {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusForbidden, "This account is locked. Ask the admin to reset your password.")
		return
	}
	needCode := cur.TOTPSecret != ""
	needPass := cur.MustChangePassword
	if needCode || needPass {
		raw := secret()
		a.logins[digest(raw)] = &pendingLogin{
			userID:   cur.ID,
			expires:  time.Now().Add(loginTTL),
			code:     needCode,
			password: needPass,
		}
		a.mu.Unlock()
		a.cookie(w, "_login", raw, loginTTL)
		nextStep := "password"
		if needCode {
			nextStep = "code"
		}
		respond.JSON(w, r, http.StatusOK, map[string]string{"next": nextStep})
		return
	}
	username := cur.Username
	if err := a.finishLoginLocked(w, cur); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving session on login", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The sign-in could not be saved")
		return
	}
	a.mu.Unlock()

	a.event(r, "login.success", username, "")
	respond.JSON(w, r, http.StatusOK, map[string]string{"next": "done"})
}

func (a *Auth) HandleLoginCode(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Code string `json:"code"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	code := strings.TrimSpace(in.Code)

	c, err := r.Cookie(a.cfg.App + "_login")
	if err != nil || c.Value == "" {
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "Sign in again", "restart": true})
		return
	}
	hash := digest(c.Value)

	a.mu.Lock()
	p := a.logins[hash]
	if p == nil || time.Now().After(p.expires) || !p.code {
		delete(a.logins, hash)
		a.mu.Unlock()
		a.clearCookie(w, "_login")
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "Sign in again", "restart": true})
		return
	}
	u := a.users[p.userID]
	if u == nil || u.Locked {
		delete(a.logins, hash)
		a.mu.Unlock()
		a.clearCookie(w, "_login")
		if u != nil && u.Locked {
			respond.Error(w, r, http.StatusForbidden, "This account is locked. Ask the admin to reset your password.")
			return
		}
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "Sign in again", "restart": true})
		return
	}
	step, ok := acceptCode(u, code, time.Now())
	if !ok {
		p.tries++
		restart := p.tries >= codeTries
		if restart {
			delete(a.logins, hash)
		}
		id, name := u.ID, u.Username
		a.mu.Unlock()
		if restart {
			a.clearCookie(w, "_login")
		}
		a.failed(r, id, name, "wrong code")
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{
			"error":   "That code didn't work",
			"field":   "code",
			"restart": restart,
		})
		return
	}

	copyUser := *u
	copyUser.TOTPLastStep = step
	nextUsers := maps.Clone(a.users)
	nextUsers[copyUser.ID] = &copyUser
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving accepted code step", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The sign-in could not be saved")
		return
	}
	a.users = nextUsers
	p.code = false
	if p.password {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusOK, map[string]string{"next": "password"})
		return
	}
	delete(a.logins, hash)
	username := copyUser.Username
	if err := a.finishLoginLocked(w, &copyUser); err != nil {
		a.mu.Unlock()
		a.clearCookie(w, "_login")
		slog.Error("failed saving session after code step", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The sign-in could not be saved")
		return
	}
	a.mu.Unlock()

	a.clearCookie(w, "_login")
	a.event(r, "login.success", username, "")
	respond.JSON(w, r, http.StatusOK, map[string]string{"next": "done"})
}

func (a *Auth) HandleLoginPassword(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Password string `json:"password"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	if utf8.RuneCountInString(in.Password) < minPasswordRune {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Password must be at least 12 characters",
			"field": "password",
		})
		return
	}

	c, err := r.Cookie(a.cfg.App + "_login")
	if err != nil || c.Value == "" {
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "Sign in again", "restart": true})
		return
	}
	hash := digest(c.Value)

	a.mu.Lock()
	p := a.logins[hash]
	if p == nil || time.Now().After(p.expires) || p.code || !p.password {
		delete(a.logins, hash)
		a.mu.Unlock()
		a.clearCookie(w, "_login")
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "Sign in again", "restart": true})
		return
	}
	userID := p.userID
	a.mu.Unlock()

	var nextHash string
	if err := a.hashed(r.Context(), func() { nextHash = hashPassword(in.Password) }); err != nil {
		return
	}

	a.mu.Lock()
	p = a.logins[hash]
	if p == nil || time.Now().After(p.expires) || p.code || !p.password || p.userID != userID {
		delete(a.logins, hash)
		a.mu.Unlock()
		a.clearCookie(w, "_login")
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "Sign in again", "restart": true})
		return
	}
	u := a.users[userID]
	if u == nil || u.Locked {
		delete(a.logins, hash)
		a.mu.Unlock()
		a.clearCookie(w, "_login")
		if u != nil && u.Locked {
			respond.Error(w, r, http.StatusForbidden, "This account is locked. Ask the admin to reset your password.")
			return
		}
		respond.JSON(w, r, http.StatusUnauthorized, map[string]any{"error": "Sign in again", "restart": true})
		return
	}
	copyUser := *u
	copyUser.PasswordHash = nextHash
	copyUser.MustChangePassword = false
	copyUser.FailedAttempts = 0
	nextUsers := maps.Clone(a.users)
	nextUsers[copyUser.ID] = &copyUser
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving forced password change", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The password could not be saved")
		return
	}
	a.users = nextUsers
	delete(a.logins, hash)
	username := copyUser.Username
	if err := a.startSessionLocked(w, copyUser.ID); err != nil {
		a.mu.Unlock()
		a.clearCookie(w, "_login")
		slog.Error("failed saving session after password step", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The sign-in could not be saved")
		return
	}
	a.mu.Unlock()

	a.clearCookie(w, "_login")
	a.event(r, "password.changed", username, "")
	a.event(r, "login.success", username, "")
	respond.JSON(w, r, http.StatusOK, map[string]string{"next": "done"})
}

func (a *Auth) HandleChangePassword(w http.ResponseWriter, r *http.Request, acc Access) {
	var in struct {
		Current  string `json:"current"`
		Password string `json:"password"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	if utf8.RuneCountInString(in.Password) < minPasswordRune {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Password must be at least 12 characters",
			"field": "password",
		})
		return
	}

	a.mu.Lock()
	u := a.users[acc.User.ID]
	if u == nil {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusUnauthorized, "Unauthorized")
		return
	}
	storedHash := u.PasswordHash
	a.mu.Unlock()

	var ok bool
	if err := a.hashed(r.Context(), func() { ok, _ = checkPassword(storedHash, in.Current) }); err != nil {
		return
	}
	if !ok {
		a.failed(r, acc.User.ID, acc.User.Username, "wrong current password")
		respond.JSON(w, r, http.StatusForbidden, map[string]string{
			"error": "Wrong current password",
			"field": "current",
		})
		return
	}

	var nextHash string
	if err := a.hashed(r.Context(), func() { nextHash = hashPassword(in.Password) }); err != nil {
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
	copyUser.PasswordHash = nextHash
	nextUsers := maps.Clone(a.users)
	nextUsers[copyUser.ID] = &copyUser
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving updated password", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The password could not be saved")
		return
	}
	a.users = nextUsers

	var revoked []string
	nextSessions := maps.Clone(a.sessions)
	for h, s := range nextSessions {
		if s.UserID == acc.User.ID && h != acc.Session {
			delete(nextSessions, h)
			revoked = append(revoked, h)
		}
	}
	if len(revoked) > 0 {
		if err := storage.WriteJSON(a.cfg.Dir, "sessions.json", nextSessions); err != nil {
			a.mu.Unlock()
			slog.Error("failed saving sessions after password change", "err", err)
			respond.Error(w, r, http.StatusInternalServerError, "Other sessions could not be signed out")
			return
		}
		a.sessions = nextSessions
		a.dirty = false
		for _, h := range revoked {
			a.closers.close(h)
		}
	}
	a.mu.Unlock()

	a.event(r, "password.changed", acc.User.Username, "")
	respond.JSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}
