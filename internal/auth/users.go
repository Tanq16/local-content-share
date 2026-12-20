package auth

import (
	"cmp"
	"crypto/rand"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"

	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/storage"
)

type adminUserInfo struct {
	ID                 string `json:"id"`
	Username           string `json:"username"`
	TOTP               bool   `json:"totp"`
	MustChangePassword bool   `json:"must_change_password"`
	Locked             bool   `json:"locked"`
	FailedAttempts     int    `json:"failed_attempts"`
	Access             string `json:"access"`
}

func (a *Auth) parseAccess(raw string) (Perm, bool) {
	switch strings.TrimSpace(raw) {
	case "", "write":
		return Write, true
	case "read":
		return Read, true
	case "none":
		return "", true
	default:
		return "", false
	}
}

func (a *Auth) userViewLocked(u *User) adminUserInfo {
	var perm Perm
	if a.cfg.DefaultSpace != "" {
		if sp := a.spaces[a.cfg.DefaultSpace]; sp != nil {
			perm = sp.Members[u.ID]
		}
	}
	access := "none"
	if perm != "" {
		access = string(perm)
	}
	return adminUserInfo{
		ID:                 u.ID,
		Username:           u.Username,
		TOTP:               u.TOTPSecret != "",
		MustChangePassword: u.MustChangePassword,
		Locked:             u.Locked,
		FailedAttempts:     u.FailedAttempts,
		Access:             access,
	}
}

func (a *Auth) HandleAdminListUsers(w http.ResponseWriter, r *http.Request, _ Access) {
	a.mu.Lock()
	out := make([]adminUserInfo, 0, len(a.users))
	for _, u := range a.users {
		if u.Admin {
			continue
		}
		out = append(out, a.userViewLocked(u))
	}
	a.mu.Unlock()

	slices.SortFunc(out, func(x, y adminUserInfo) int {
		return cmp.Compare(x.Username, y.Username)
	})
	respond.JSON(w, r, http.StatusOK, out)
}

func (a *Auth) HandleAdminCreateUser(w http.ResponseWriter, r *http.Request, _ Access) {
	var in struct {
		Username string `json:"username"`
		Access   string `json:"access"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	username := strings.TrimSpace(in.Username)
	if !a.validUsername(username) {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Use 1 to 32 lowercase letters, digits, dots, underscores, or hyphens, and not a reserved name",
			"field": "username",
		})
		return
	}
	perm, ok := a.parseAccess(in.Access)
	if !ok {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Access must be write, read, or none",
			"field": "access",
		})
		return
	}

	a.mu.Lock()
	if a.findByUsernameLocked(username) != nil {
		a.mu.Unlock()
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "That username is already taken",
			"field": "username",
		})
		return
	}
	a.mu.Unlock()

	tempPassword := rand.Text()
	var hash string
	if err := a.hashed(r.Context(), func() { hash = hashPassword(tempPassword) }); err != nil {
		return
	}

	a.mu.Lock()
	if a.findByUsernameLocked(username) != nil {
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
		ID:                 id,
		Username:           username,
		PasswordHash:       hash,
		MustChangePassword: true,
	}
	nextUsers := maps.Clone(a.users)
	nextUsers[u.ID] = u

	nextSpaces := cloneSpaces(a.spaces)
	if a.cfg.DefaultSpace != "" {
		sp := nextSpaces[a.cfg.DefaultSpace]
		if sp == nil {
			sp = &Space{ID: a.cfg.DefaultSpace, Kind: "shared", Members: map[string]Perm{}}
			nextSpaces[a.cfg.DefaultSpace] = sp
		}
		if perm != "" {
			sp.Members[u.ID] = perm
		}
	}

	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving new user", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The user could not be saved")
		return
	}
	if err := storage.WriteJSON(a.cfg.Dir, "spaces.json", nextSpaces); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving space membership for new user", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "Workspace access could not be saved")
		return
	}
	a.users = nextUsers
	a.spaces = nextSpaces
	view := a.userViewLocked(u)
	a.mu.Unlock()

	a.event(r, "user.created", username, view.Access)
	respond.JSON(w, r, http.StatusCreated, struct {
		adminUserInfo
		Password string `json:"password"`
	}{
		adminUserInfo: view,
		Password:      tempPassword,
	})
}

func (a *Auth) HandleAdminSetAccess(w http.ResponseWriter, r *http.Request, _ Access) {
	id := r.PathValue("id")
	var in struct {
		Access string `json:"access"`
	}
	if !decodeBody(w, r, &in) {
		return
	}
	perm, ok := a.parseAccess(in.Access)
	if !ok {
		respond.JSON(w, r, http.StatusBadRequest, map[string]string{
			"error": "Access must be write, read, or none",
			"field": "access",
		})
		return
	}

	a.mu.Lock()
	u := a.users[id]
	if u == nil || u.Admin {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "User not found")
		return
	}
	nextSpaces := cloneSpaces(a.spaces)
	if a.cfg.DefaultSpace != "" {
		sp := nextSpaces[a.cfg.DefaultSpace]
		if sp == nil {
			sp = &Space{ID: a.cfg.DefaultSpace, Kind: "shared", Members: map[string]Perm{}}
			nextSpaces[a.cfg.DefaultSpace] = sp
		}
		if perm == "" {
			delete(sp.Members, u.ID)
		} else {
			sp.Members[u.ID] = perm
		}
	}
	if err := storage.WriteJSON(a.cfg.Dir, "spaces.json", nextSpaces); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving space membership", "user", u.Username, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "Workspace access could not be saved")
		return
	}
	a.spaces = nextSpaces
	if perm == "" {
		for h, s := range a.sessions {
			if s.UserID == u.ID {
				a.closers.close(h)
			}
		}
		for tid, t := range a.tokens {
			if t.OwnerID == u.ID {
				a.closers.close("tok:" + tid)
			}
		}
	}
	view := a.userViewLocked(u)
	a.mu.Unlock()

	respond.JSON(w, r, http.StatusOK, view)
}

func (a *Auth) HandleAdminResetPassword(w http.ResponseWriter, r *http.Request, _ Access) {
	id := r.PathValue("id")

	a.mu.Lock()
	u := a.users[id]
	if u == nil || u.Admin {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "User not found")
		return
	}
	a.mu.Unlock()

	tempPassword := rand.Text()
	var hash string
	if err := a.hashed(r.Context(), func() { hash = hashPassword(tempPassword) }); err != nil {
		return
	}

	a.mu.Lock()
	u = a.users[id]
	if u == nil || u.Admin {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "User not found")
		return
	}
	copyUser := *u
	copyUser.PasswordHash = hash
	copyUser.Locked = false
	copyUser.FailedAttempts = 0
	copyUser.MustChangePassword = true
	nextUsers := maps.Clone(a.users)
	nextUsers[copyUser.ID] = &copyUser
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving reset password", "user", copyUser.Username, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The password could not be reset")
		return
	}
	a.users = nextUsers

	var revoked []string
	nextSessions := maps.Clone(a.sessions)
	for h, s := range nextSessions {
		if s.UserID == copyUser.ID {
			delete(nextSessions, h)
			revoked = append(revoked, h)
		}
	}
	if len(revoked) > 0 {
		if err := storage.WriteJSON(a.cfg.Dir, "sessions.json", nextSessions); err != nil {
			a.mu.Unlock()
			slog.Error("failed revoking sessions on password reset", "user", copyUser.Username, "err", err)
			respond.Error(w, r, http.StatusInternalServerError, "Active sessions could not be revoked")
			return
		}
		a.sessions = nextSessions
		a.dirty = false
		for _, h := range revoked {
			a.closers.close(h)
		}
	}
	for h, p := range a.logins {
		if p.userID == copyUser.ID {
			delete(a.logins, h)
		}
	}
	username := copyUser.Username
	a.mu.Unlock()

	a.event(r, "password.reset", username, "")
	respond.JSON(w, r, http.StatusOK, map[string]string{"password": tempPassword})
}

func (a *Auth) HandleAdminResetMFA(w http.ResponseWriter, r *http.Request, _ Access) {
	id := r.PathValue("id")
	a.mu.Lock()
	u := a.users[id]
	if u == nil || u.Admin {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "User not found")
		return
	}
	copyUser := *u
	copyUser.TOTPSecret = ""
	copyUser.TOTPLastStep = 0
	nextUsers := maps.Clone(a.users)
	nextUsers[copyUser.ID] = &copyUser
	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed resetting MFA", "user", copyUser.Username, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "Two-factor authentication could not be reset")
		return
	}
	a.users = nextUsers
	username := copyUser.Username
	a.mu.Unlock()

	a.event(r, "mfa.reset", username, "by admin")
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) HandleAdminRevokeSessions(w http.ResponseWriter, r *http.Request, _ Access) {
	id := r.PathValue("id")
	a.mu.Lock()
	u := a.users[id]
	if u == nil || u.Admin {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "User not found")
		return
	}
	var revoked []string
	nextSessions := maps.Clone(a.sessions)
	for h, s := range nextSessions {
		if s.UserID == u.ID {
			delete(nextSessions, h)
			revoked = append(revoked, h)
		}
	}
	if len(revoked) > 0 {
		if err := storage.WriteJSON(a.cfg.Dir, "sessions.json", nextSessions); err != nil {
			a.mu.Unlock()
			slog.Error("failed saving sessions on admin revoke", "user", u.Username, "err", err)
			respond.Error(w, r, http.StatusInternalServerError, "Sessions could not be revoked")
			return
		}
		a.sessions = nextSessions
		a.dirty = false
		for _, h := range revoked {
			a.closers.close(h)
		}
	}
	for h, p := range a.logins {
		if p.userID == u.ID {
			delete(a.logins, h)
		}
	}
	username := u.Username
	a.mu.Unlock()

	a.event(r, "session.revoked", username, "")
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) HandleAdminDeleteUser(w http.ResponseWriter, r *http.Request, _ Access) {
	id := r.PathValue("id")
	a.mu.Lock()
	u := a.users[id]
	if u == nil || u.Admin {
		a.mu.Unlock()
		respond.Error(w, r, http.StatusNotFound, "User not found")
		return
	}
	username := u.Username

	nextUsers := maps.Clone(a.users)
	delete(nextUsers, id)

	var revokedSessions []string
	nextSessions := maps.Clone(a.sessions)
	for h, s := range nextSessions {
		if s.UserID == id {
			delete(nextSessions, h)
			revokedSessions = append(revokedSessions, h)
		}
	}

	var revokedTokens []string
	nextTokens := maps.Clone(a.tokens)
	for tid, t := range nextTokens {
		if t.OwnerID == id {
			delete(nextTokens, tid)
			revokedTokens = append(revokedTokens, tid)
		}
	}

	var deletedSpaces []string
	nextSpaces := cloneSpaces(a.spaces)
	for sid, sp := range nextSpaces {
		if _, ok := sp.Members[id]; ok {
			delete(sp.Members, id)
			if len(sp.Members) == 0 && sid != a.cfg.DefaultSpace {
				delete(nextSpaces, sid)
				deletedSpaces = append(deletedSpaces, sid)
			}
		}
	}

	if err := storage.WriteJSON(a.cfg.Dir, "users.json", nextUsers); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving users on delete", "user", username, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The user could not be deleted")
		return
	}
	if err := storage.WriteJSON(a.cfg.Dir, "sessions.json", nextSessions); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving sessions on user delete", "user", username, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The user sessions could not be removed")
		return
	}
	if err := storage.WriteJSON(a.cfg.Dir, "tokens.json", nextTokens); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving tokens on user delete", "user", username, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The user tokens could not be removed")
		return
	}
	if err := storage.WriteJSON(a.cfg.Dir, "spaces.json", nextSpaces); err != nil {
		a.mu.Unlock()
		slog.Error("failed saving spaces on user delete", "user", username, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "The user memberships could not be removed")
		return
	}

	a.users = nextUsers
	a.sessions = nextSessions
	a.tokens = nextTokens
	a.spaces = nextSpaces
	a.dirty = false
	for h, p := range a.logins {
		if p.userID == id {
			delete(a.logins, h)
		}
	}
	for _, h := range revokedSessions {
		a.closers.close(h)
	}
	for _, tid := range revokedTokens {
		a.closers.close("tok:" + tid)
	}
	a.mu.Unlock()

	if a.cfg.OnSpaceDeleted != nil {
		for _, sid := range deletedSpaces {
			a.cfg.OnSpaceDeleted(sid)
		}
	}
	a.event(r, "user.deleted", username, "")
	w.WriteHeader(http.StatusNoContent)
}
