package auth

import (
	"log/slog"
	"maps"
	"net/http"
	"runtime/debug"
	"sync"
	"time"

	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/storage"
)

const (
	sessionIdle     = 24 * time.Hour
	sessionAbsolute = 7 * 24 * time.Hour
	loginTTL        = 5 * time.Minute
	sweepInterval   = time.Minute
)

func (a *Auth) cookie(w http.ResponseWriter, suffix, value string, maxAge time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name:     a.cfg.App + suffix,
		Value:    value,
		Path:     "/",
		MaxAge:   int(maxAge / time.Second),
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

func (a *Auth) clearCookie(w http.ResponseWriter, suffix string) {
	http.SetCookie(w, &http.Cookie{
		Name:     a.cfg.App + suffix,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

func (a *Auth) session(value string) (Access, bool) {
	hash := digest(value)
	now := time.Now()
	a.mu.Lock()
	defer a.mu.Unlock()
	s := a.sessions[hash]
	if s == nil {
		return Access{}, false
	}
	u := a.users[s.UserID]
	if u == nil || now.Sub(s.LastSeen) > sessionIdle || now.Sub(s.Created) > sessionAbsolute {
		a.endSessionLocked(hash)
		return Access{}, false
	}
	s.LastSeen = now
	a.dirty = true
	return Access{User: *u, Session: hash}, true
}

func (a *Auth) Touch(acc Access) {
	if acc.Session == "" {
		return
	}
	a.mu.Lock()
	if s := a.sessions[acc.Session]; s != nil {
		s.LastSeen = time.Now()
		a.dirty = true
	}
	a.mu.Unlock()
}

func (a *Auth) startSessionLocked(w http.ResponseWriter, userID string) error {
	raw := secret()
	hash := digest(raw)
	now := time.Now()
	next := maps.Clone(a.sessions)
	next[hash] = &Session{
		UserID:   userID,
		Created:  now,
		LastSeen: now,
	}
	if err := storage.WriteJSON(a.cfg.Dir, "sessions.json", next); err != nil {
		return err
	}
	a.sessions = next
	a.dirty = false
	a.cookie(w, "_session", raw, sessionAbsolute)
	return nil
}

func (a *Auth) endSessionLocked(hash string) {
	delete(a.sessions, hash)
	a.dirty = true
	a.closers.close(hash)
}

func (a *Auth) sweepLoop() {
	defer logPanic()
	tick := time.Tick(sweepInterval)
	for {
		select {
		case <-a.stopSweep:
			return
		case <-tick:
			a.sweep()
		}
	}
}

func (a *Auth) sweep() {
	now := time.Now()
	a.mu.Lock()
	defer a.mu.Unlock()
	for hash, s := range a.sessions {
		if a.users[s.UserID] == nil || now.Sub(s.LastSeen) > sessionIdle || now.Sub(s.Created) > sessionAbsolute {
			a.endSessionLocked(hash)
		}
	}
	for hash, p := range a.logins {
		if now.After(p.expires) {
			delete(a.logins, hash)
		}
	}
	if a.dirty {
		a.saveLogged("sessions.json")
		a.dirty = false
	}
}

func (a *Auth) Track(acc Access, closeFn func()) (untrack func()) {
	key := acc.Session
	if acc.Token != nil {
		key = "tok:" + acc.Token.ID
	}
	return a.closers.add(key, closeFn)
}

type closers struct {
	mu sync.Mutex
	m  map[string]map[*func()]struct{}
}

func (c *closers) add(key string, fn func()) func() {
	p := &fn
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[string]map[*func()]struct{}{}
	}
	if c.m[key] == nil {
		c.m[key] = map[*func()]struct{}{}
	}
	c.m[key][p] = struct{}{}
	return func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		delete(c.m[key], p)
		if len(c.m[key]) == 0 {
			delete(c.m, key)
		}
	}
}

func (c *closers) close(key string) {
	c.mu.Lock()
	fns := c.m[key]
	delete(c.m, key)
	c.mu.Unlock()
	for p := range fns {
		go func() {
			defer logPanic()
			(*p)()
		}()
	}
}

func logPanic() {
	if p := recover(); p != nil {
		slog.Error("recovered from a panic", "panic", p, "stack", string(debug.Stack()))
	}
}

func (a *Auth) HandleMe(w http.ResponseWriter, r *http.Request, acc Access) {
	var perm string
	if a.cfg.DefaultSpace != "" && !acc.User.Admin {
		perm = string(a.SpacePerm(a.cfg.DefaultSpace, acc.User.ID))
	}
	respond.JSON(w, r, http.StatusOK, map[string]any{
		"id":       acc.User.ID,
		"username": acc.User.Username,
		"admin":    acc.User.Admin,
		"totp":     acc.User.TOTPSecret != "",
		"perm":     perm,
	})
}

func (a *Auth) HandleLogout(w http.ResponseWriter, r *http.Request, acc Access) {
	a.mu.Lock()
	next := maps.Clone(a.sessions)
	delete(next, acc.Session)
	if err := storage.WriteJSON(a.cfg.Dir, "sessions.json", next); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving sessions on logout", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "could not sign out")
		return
	}
	a.sessions = next
	a.dirty = false
	a.closers.close(acc.Session)
	a.mu.Unlock()
	a.clearCookie(w, "_session")
	w.WriteHeader(http.StatusNoContent)
}
