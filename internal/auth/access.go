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

type Level struct {
	name string
	perm Perm
}

var (
	Public  = Level{name: "public"}
	Account = Level{name: "account"}
)

func Authed(perm Perm) Level {
	return Level{name: "authed", perm: perm}
}

type Access struct {
	User    User
	Token   *Token
	Session string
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
	if lvl.name == "account" && acc.Token != nil {
		return acc, http.StatusForbidden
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
