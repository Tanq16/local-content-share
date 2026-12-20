package auth

import (
	"net/http"
	"strings"
)

type Perm string

const (
	Read  Perm = "read"
	Write Perm = "write"
)

type SpaceResolver func(r *http.Request, a Access) string

type Level struct {
	name  string
	perm  Perm
	space SpaceResolver
}

var (
	Public  = Level{name: "public"}
	Account = Level{name: "account"}
	Admin   = Level{name: "admin"}
)

func Authed(perm Perm) Level {
	return Level{name: "authed", perm: perm}
}

func Need(perm Perm, resolver SpaceResolver) Level {
	return Level{name: "need", perm: perm, space: resolver}
}

func Personal(_ *http.Request, a Access) string {
	return a.User.ID
}

func PathSpace(name string) SpaceResolver {
	return func(r *http.Request, _ Access) string {
		return r.PathValue(name)
	}
}

func FixedSpace(id string) SpaceResolver {
	return func(_ *http.Request, _ Access) string {
		return id
	}
}

type Access struct {
	User    User
	Token   *Token
	Session string
	Space   string
	Perm    Perm
}

type Handler func(w http.ResponseWriter, r *http.Request, a Access)

func (a *Auth) Check(r *http.Request, lvl Level) (Access, int) {
	if lvl.name == "public" {
		return Access{}, 0
	}
	acc, ok := a.principal(r)
	if !ok {
		return Access{}, http.StatusUnauthorized
	}
	if lvl.perm == Write && acc.Token != nil && acc.Token.Scope == "read" {
		return acc, http.StatusForbidden
	}
	switch lvl.name {
	case "account":
		if acc.Token != nil {
			return acc, http.StatusForbidden
		}
	case "admin":
		if acc.Token != nil || !acc.User.Admin {
			return acc, http.StatusForbidden
		}
	case "need":
		id := lvl.space(r, acc)
		a.mu.Lock()
		var p Perm
		if sp := a.spaces[id]; sp != nil {
			p = sp.Members[acc.User.ID]
		}
		a.mu.Unlock()
		if p == "" || (lvl.perm == Write && p != Write) {
			return acc, http.StatusNotFound
		}
		acc.Space, acc.Perm = id, p
	}
	return acc, 0
}

func (a *Auth) principal(r *http.Request) (Access, bool) {
	if hdr := r.Header.Get("Authorization"); hdr != "" {
		raw, ok := strings.CutPrefix(hdr, "Bearer ")
		if !ok {
			return Access{}, false
		}
		return a.bearer(strings.TrimSpace(raw))
	}
	c, err := r.Cookie(a.cfg.App + "_session")
	if err != nil || c.Value == "" {
		return Access{}, false
	}
	return a.session(c.Value)
}
