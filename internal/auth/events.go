package auth

import (
	"log/slog"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/tanq16/local-content-share/internal/respond"
)

type Event struct {
	Time     time.Time `json:"time"`
	Event    string    `json:"event"`
	User     string    `json:"user"`
	ClientIP string    `json:"client_ip"`
	Detail   string    `json:"detail,omitempty"`
}

func (a *Auth) event(r *http.Request, kind, user, detail string) {
	ip := a.clientIP(r)
	slog.Info(kind, "event", kind, "user", user, "client_ip", ip, "detail", detail)
	ev := Event{
		Time:     time.Now().UTC(),
		Event:    kind,
		User:     user,
		ClientIP: ip,
		Detail:   detail,
	}
	a.evMu.Lock()
	a.events = append(a.events, ev)
	if len(a.events) > maxEvents {
		a.events = a.events[len(a.events)-maxEvents:]
	}
	a.evMu.Unlock()
}

func (a *Auth) clientIP(r *http.Request) string {
	ap, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	peer := ap.Addr().Unmap()
	trusted := slices.ContainsFunc(a.cfg.TrustedProxies, func(p netip.Prefix) bool { return p.Contains(peer) })
	lines := r.Header.Values("X-Forwarded-For")
	if !trusted || len(lines) == 0 {
		return peer.String()
	}
	last := lines[len(lines)-1]
	if _, after, ok := strings.CutLast(last, ","); ok {
		last = after
	}
	ip, err := netip.ParseAddr(strings.TrimSpace(last))
	if err != nil {
		return peer.String()
	}
	return ip.Unmap().String()
}

func (a *Auth) HandleLog(w http.ResponseWriter, r *http.Request, _ Access) {
	a.evMu.Lock()
	out := make([]Event, len(a.events))
	copy(out, a.events)
	a.evMu.Unlock()
	slices.Reverse(out)
	respond.JSON(w, r, http.StatusOK, out)
}
