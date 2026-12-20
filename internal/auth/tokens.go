package auth

import (
	"cmp"
	"crypto/subtle"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/storage"
)

type tokenInfo struct {
	ID      string    `json:"id"`
	Prefix  string    `json:"prefix"`
	Name    string    `json:"name"`
	Scope   string    `json:"scope"`
	Owner   string    `json:"owner,omitempty"`
	OwnerID string    `json:"owner_id,omitempty"`
	Created time.Time `json:"created"`
	Expires time.Time `json:"expires,omitzero"`
}

func (a *Auth) bearer(value string) (Access, bool) {
	rest, ok := strings.CutPrefix(value, a.cfg.App+"_")
	if !ok {
		return Access{}, false
	}
	id, _, ok := strings.Cut(rest, "_")
	if !ok || id == "" {
		return Access{}, false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	t := a.tokens[id]
	if t == nil || subtle.ConstantTimeCompare([]byte(digest(value)), []byte(t.Hash)) != 1 {
		return Access{}, false
	}
	if !t.Expires.IsZero() && time.Now().After(t.Expires) {
		return Access{}, false
	}
	u := a.users[t.OwnerID]
	if u == nil {
		return Access{}, false
	}
	tok := *t
	return Access{User: *u, Token: &tok}, true
}

func (a *Auth) tokenViewLocked(t *Token, includeOwner bool) tokenInfo {
	info := tokenInfo{
		ID:      t.ID,
		Prefix:  a.cfg.App + "_" + t.ID,
		Name:    t.Name,
		Scope:   cmp.Or(t.Scope, "all"),
		Created: t.Created,
		Expires: t.Expires,
	}
	if includeOwner {
		info.OwnerID = t.OwnerID
		if u := a.users[t.OwnerID]; u != nil {
			info.Owner = u.Username
		}
	}
	return info
}

func (a *Auth) HandleListTokens(w http.ResponseWriter, r *http.Request, acc Access) {
	a.mu.Lock()
	out := make([]tokenInfo, 0, len(a.tokens))
	for _, t := range a.tokens {
		if t.OwnerID == acc.User.ID {
			out = append(out, a.tokenViewLocked(t, false))
		}
	}
	a.mu.Unlock()

	slices.SortFunc(out, func(x, y tokenInfo) int {
		return y.Created.Compare(x.Created)
	})
	respond.JSON(w, r, http.StatusOK, out)
}

func (a *Auth) HandleCreateToken(w http.ResponseWriter, r *http.Request, acc Access) {
	if acc.User.Admin {
		respond.Error(w, r, http.StatusForbidden, "Admin accounts cannot create agent tokens")
		return
	}
	var in struct {
		Name  string `json:"name"`
		Days  int    `json:"days"`
		Scope string `json:"scope"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Name the token",
			"field": "name",
		})
		return
	}
	if in.Days < 0 {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Expiration days cannot be negative",
			"field": "days",
		})
		return
	}
	scope := cmp.Or(strings.TrimSpace(in.Scope), "all")
	if scope != "all" && scope != "read" {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Scope must be all or read",
			"field": "scope",
		})
		return
	}

	now := time.Now().UTC()
	var expires time.Time
	if in.Days > 0 {
		expires = now.Add(time.Duration(in.Days) * 24 * time.Hour)
	}

	a.mu.Lock()
	id := newID()
	for a.tokens[id] != nil {
		id = newID()
	}
	value := a.cfg.App + "_" + id + "_" + secret()
	t := &Token{
		ID:      id,
		OwnerID: acc.User.ID,
		Name:    name,
		Hash:    digest(value),
		Scope:   scope,
		Created: now,
		Expires: expires,
	}
	next := maps.Clone(a.tokens)
	next[id] = t
	if err := storage.WriteJSON(a.cfg.Dir, "tokens.json", next); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving token", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The token could not be saved")
		return
	}
	a.tokens = next
	view := a.tokenViewLocked(t, false)
	a.mu.Unlock()

	a.event(r, "token.created", acc.User.Username, name)
	respond.JSON(w, r, http.StatusCreated, struct {
		tokenInfo
		Token string `json:"token"`
	}{
		tokenInfo: view,
		Token:     value,
	})
}

func (a *Auth) HandleRevokeToken(w http.ResponseWriter, r *http.Request, acc Access) {
	id := r.PathValue("id")
	a.mu.Lock()
	t := a.tokens[id]
	if t == nil || t.OwnerID != acc.User.ID {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "Token not found")
		return
	}
	name := t.Name
	next := maps.Clone(a.tokens)
	delete(next, id)
	if err := storage.WriteJSON(a.cfg.Dir, "tokens.json", next); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving tokens on revoke", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The token could not be revoked")
		return
	}
	a.tokens = next
	a.closers.close("tok:" + id)
	a.mu.Unlock()

	a.event(r, "token.revoked", acc.User.Username, name)
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) HandleAdminListTokens(w http.ResponseWriter, r *http.Request, _ Access) {
	a.mu.Lock()
	out := make([]tokenInfo, 0, len(a.tokens))
	for _, t := range a.tokens {
		out = append(out, a.tokenViewLocked(t, true))
	}
	a.mu.Unlock()

	slices.SortFunc(out, func(x, y tokenInfo) int {
		return y.Created.Compare(x.Created)
	})
	respond.JSON(w, r, http.StatusOK, out)
}

func (a *Auth) HandleAdminRevokeToken(w http.ResponseWriter, r *http.Request, _ Access) {
	id := r.PathValue("id")
	a.mu.Lock()
	t := a.tokens[id]
	if t == nil {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "Token not found")
		return
	}
	name := t.Name
	owner := ""
	if u := a.users[t.OwnerID]; u != nil {
		owner = u.Username
	}
	next := maps.Clone(a.tokens)
	delete(next, id)
	if err := storage.WriteJSON(a.cfg.Dir, "tokens.json", next); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving tokens on admin revoke", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The token could not be revoked")
		return
	}
	a.tokens = next
	a.closers.close("tok:" + id)
	a.mu.Unlock()

	a.event(r, "token.revoked", owner, name)
	w.WriteHeader(http.StatusNoContent)
}
