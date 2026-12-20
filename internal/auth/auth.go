package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/storage"
)

const (
	maxAuthBodyBytes = 4 << 10
	maxEvents        = 500
	lockAt           = 10
)

var idEncoding = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)

type Config struct {
	App            string
	Name           string
	Dir            string
	Multi          bool
	DefaultSpace   string
	TrustedProxies []netip.Prefix
	OnSpaceDeleted func(id string)
}

type User struct {
	ID                 string `json:"id"`
	Username           string `json:"username"`
	PasswordHash       string `json:"password_hash"`
	Admin              bool   `json:"admin,omitzero"`
	TOTPSecret         string `json:"totp_secret,omitempty"`
	TOTPLastStep       int64  `json:"totp_last_step,omitzero"`
	MustChangePassword bool   `json:"must_change_password,omitzero"`
	FailedAttempts     int    `json:"failed_attempts,omitzero"`
	Locked             bool   `json:"locked,omitzero"`
}

type Session struct {
	UserID   string    `json:"user_id"`
	Created  time.Time `json:"created"`
	LastSeen time.Time `json:"last_seen"`
}

type Token struct {
	ID      string    `json:"id"`
	OwnerID string    `json:"owner_user_id"`
	Name    string    `json:"name"`
	Hash    string    `json:"hash"`
	Scope   string    `json:"scope"`
	Created time.Time `json:"created"`
	Expires time.Time `json:"expires,omitzero"`
}

type Space struct {
	ID      string          `json:"id"`
	Kind    string          `json:"kind"`
	Members map[string]Perm `json:"members"`
}

type Auth struct {
	cfg        Config
	mu         sync.Mutex
	users      map[string]*User
	sessions   map[string]*Session
	tokens     map[string]*Token
	spaces     map[string]*Space
	logins     map[string]*pendingLogin
	setupToken string
	dirty      bool
	hashes     chan struct{}
	closers    closers
	evMu       sync.Mutex
	events     []Event
	stopSweep  chan struct{}
	closeOnce  sync.Once
}

func ParseTrustedProxies(raw string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for part := range strings.SplitSeq(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if p, err := netip.ParsePrefix(part); err == nil {
			out = append(out, p)
			continue
		}
		addr, err := netip.ParseAddr(part)
		if err != nil {
			return nil, fmt.Errorf("invalid trusted proxy %q: %w", part, err)
		}
		out = append(out, netip.PrefixFrom(addr.Unmap(), addr.Unmap().BitLen()))
	}
	return out, nil
}

func New(cfg Config) (*Auth, error) {
	if err := storage.EnsureDir(cfg.Dir); err != nil {
		return nil, err
	}
	a := &Auth{
		cfg:       cfg,
		users:     map[string]*User{},
		sessions:  map[string]*Session{},
		tokens:    map[string]*Token{},
		spaces:    map[string]*Space{},
		logins:    map[string]*pendingLogin{},
		hashes:    make(chan struct{}, 2),
		stopSweep: make(chan struct{}),
	}
	if _, err := storage.ReadJSON(cfg.Dir, "users.json", &a.users); err != nil {
		return nil, err
	}
	if a.users == nil {
		a.users = map[string]*User{}
	}
	if _, err := storage.ReadJSON(cfg.Dir, "sessions.json", &a.sessions); err != nil {
		return nil, err
	}
	if a.sessions == nil {
		a.sessions = map[string]*Session{}
	}
	if _, err := storage.ReadJSON(cfg.Dir, "tokens.json", &a.tokens); err != nil {
		return nil, err
	}
	if a.tokens == nil {
		a.tokens = map[string]*Token{}
	}
	if cfg.Multi {
		if _, err := storage.ReadJSON(cfg.Dir, "spaces.json", &a.spaces); err != nil {
			return nil, err
		}
		if a.spaces == nil {
			a.spaces = map[string]*Space{}
		}
		for _, sp := range a.spaces {
			if sp.Members == nil {
				sp.Members = map[string]Perm{}
			}
		}
		if cfg.DefaultSpace != "" && a.spaces[cfg.DefaultSpace] == nil {
			a.spaces[cfg.DefaultSpace] = &Space{
				ID:      cfg.DefaultSpace,
				Kind:    "shared",
				Members: map[string]Perm{},
			}
			if err := storage.WriteJSON(cfg.Dir, "spaces.json", a.spaces); err != nil {
				return nil, err
			}
		}
	}
	a.openSetup()
	go a.sweepLoop()
	return a, nil
}

func (a *Auth) Close() {
	a.closeOnce.Do(func() {
		close(a.stopSweep)
	})
}

func (a *Auth) HasSpace(id string) bool {
	a.mu.Lock()
	_, ok := a.spaces[id]
	a.mu.Unlock()
	return ok
}

func (a *Auth) SpacePerm(spaceID, userID string) Perm {
	a.mu.Lock()
	defer a.mu.Unlock()
	if sp := a.spaces[spaceID]; sp != nil {
		return sp.Members[userID]
	}
	return ""
}

func (a *Auth) openSetup() {
	for _, u := range a.users {
		if u.Admin || !a.cfg.Multi {
			a.setupToken = ""
			return
		}
	}
	if a.setupToken == "" {
		a.setupToken = rand.Text()
		slog.Info("no account exists yet; open the app and enter this setup token", "setup_token", a.setupToken)
	}
}

func (a *Auth) saveLogged(name string) {
	var v any
	switch name {
	case "users.json":
		v = a.users
	case "sessions.json":
		v = a.sessions
	case "tokens.json":
		v = a.tokens
	case "spaces.json":
		v = a.spaces
	default:
		return
	}
	if err := storage.WriteJSON(a.cfg.Dir, name, v); err != nil {
		slog.Error("failed saving auth state", "file", name, "err", err)
	}
}

func cloneSpaces(src map[string]*Space) map[string]*Space {
	out := make(map[string]*Space, len(src))
	for k, sp := range src {
		cp := *sp
		cp.Members = maps.Clone(sp.Members)
		if cp.Members == nil {
			cp.Members = map[string]Perm{}
		}
		out[k] = &cp
	}
	return out
}

func digest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func secret() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func newID() string {
	var b [5]byte
	rand.Read(b[:])
	return idEncoding.EncodeToString(b[:])
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxAuthBodyBytes)
	if err := json.UnmarshalRead(r.Body, dst); err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			respond.Error(w, r, http.StatusRequestEntityTooLarge, "request body too large")
			return false
		}
		respond.Error(w, r, http.StatusBadRequest, "invalid JSON payload")
		return false
	}
	return true
}
