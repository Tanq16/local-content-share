package server

import (
	"cmp"
	"context"
	"embed"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"time"

	"github.com/tanq16/local-content-share/internal/auth"
	"github.com/tanq16/local-content-share/internal/drafts"
	"github.com/tanq16/local-content-share/internal/events"
	"github.com/tanq16/local-content-share/internal/links"
	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/settings"
	"github.com/tanq16/local-content-share/internal/tasks"
)

//go:embed static
var staticFiles embed.FS

const (
	maxSmallJSONBytes  = 64 << 10
	maxDraftJSONBytes  = 2 << 20
	maxImportJSONBytes = 8 << 20
	maxUploadBytes     = 1 << 30
	csp                = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
)

type Server struct {
	addr     string
	mux      *http.ServeMux
	assets   map[string]func() (*asset, error)
	auth     *auth.Auth
	drafts   *drafts.Store
	tasks    *tasks.Store
	links    *links.Store
	settings *settings.Store
	events   *events.Hub
}

func New(addr string, authSvc *auth.Auth, ds *drafts.Store, ts *tasks.Store, ls *links.Store, ss *settings.Store, hub *events.Hub) *Server {
	return &Server{
		addr:     addr,
		mux:      http.NewServeMux(),
		auth:     authSvc,
		drafts:   ds,
		tasks:    ts,
		links:    ls,
		settings: ss,
		events:   hub,
	}
}

func (s *Server) route(pattern string, lvl auth.Level, h auth.Handler) {
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		acc, status := s.auth.Check(r, lvl)
		if status != 0 {
			respond.Error(w, r, status, http.StatusText(status))
			return
		}
		h(w, r, acc)
	})
}

func (s *Server) Setup() error {
	staticFS, err := fs.Sub(staticFiles, "static")
	if err != nil {
		return err
	}
	if s.assets, err = loadAssets(staticFS); err != nil {
		return err
	}

	s.route("GET /static/", auth.Public, s.handleStatic)
	s.route("GET /sw.js", auth.Public, s.handleSW)
	s.route("GET /api/health", auth.Public, s.handleHealth)

	s.route("GET /api/auth/setup", auth.Public, s.auth.HandleSetupStatus)
	s.route("POST /api/auth/setup", auth.Public, s.auth.HandleSetup)
	s.route("POST /api/auth/login", auth.Public, s.auth.HandleLogin)
	s.route("POST /api/auth/login/code", auth.Public, s.auth.HandleLoginCode)

	s.route("GET /api/auth/me", auth.Account, s.auth.HandleMe)
	s.route("POST /api/auth/logout", auth.Account, s.auth.HandleLogout)
	s.route("POST /api/auth/password", auth.Account, s.auth.HandleChangePassword)
	s.route("POST /api/auth/mfa", auth.Account, s.auth.HandleMFAStart)
	s.route("PUT /api/auth/mfa", auth.Account, s.auth.HandleMFAConfirm)
	s.route("DELETE /api/auth/mfa", auth.Account, s.auth.HandleMFARemove)
	s.route("GET /api/auth/tokens", auth.Account, s.auth.HandleListTokens)
	s.route("POST /api/auth/tokens", auth.Account, s.auth.HandleCreateToken)
	s.route("DELETE /api/auth/tokens/{id}", auth.Account, s.auth.HandleRevokeToken)
	s.route("GET /api/auth/log", auth.Account, s.auth.HandleLog)

	s.route("GET /api/events", auth.Authed(auth.Read), s.handleEvents)

	s.route("GET /api/drafts", auth.Authed(auth.Read), s.handleListDrafts)
	s.route("POST /api/drafts", auth.Authed(auth.Write), s.handleCreateDraft)
	s.route("PUT /api/drafts/{id}", auth.Authed(auth.Write), s.handleUpdateDraft)
	s.route("DELETE /api/drafts/{id}", auth.Authed(auth.Write), s.handleDeleteDraft)
	s.route("POST /api/drafts/bulk-delete", auth.Authed(auth.Write), s.handleBulkDeleteDrafts)
	s.route("POST /api/drafts/zip", auth.Authed(auth.Read), s.handleZIPDrafts)
	s.route("GET /api/drafts/export", auth.Authed(auth.Read), s.handleExportDrafts)
	s.route("POST /api/drafts/import", auth.Authed(auth.Write), s.handleImportDrafts)
	s.route("GET /files/{id}", auth.Authed(auth.Read), s.handleServeFile)
	s.route("GET /download/{id}", auth.Authed(auth.Read), s.handleDownloadDraft)

	s.route("GET /api/tasks", auth.Authed(auth.Read), s.handleListTasks)
	s.route("POST /api/tasks", auth.Authed(auth.Write), s.handleCreateTask)
	s.route("PUT /api/tasks/{id}", auth.Authed(auth.Write), s.handleUpdateTask)
	s.route("DELETE /api/tasks/{id}", auth.Authed(auth.Write), s.handleDeleteTask)
	s.route("POST /api/tasks/clear-done", auth.Authed(auth.Write), s.handleClearDoneTasks)

	s.route("GET /api/links", auth.Authed(auth.Read), s.handleListLinks)
	s.route("POST /api/links", auth.Authed(auth.Write), s.handleCreateLink)
	s.route("PUT /api/links/{id}", auth.Authed(auth.Write), s.handleUpdateLink)
	s.route("DELETE /api/links/{id}", auth.Authed(auth.Write), s.handleDeleteLink)
	s.route("POST /api/links/{id}/check", auth.Authed(auth.Write), s.handleCheckLink)
	s.route("GET /api/links/export", auth.Authed(auth.Read), s.handleExportLinks)
	s.route("POST /api/links/import", auth.Authed(auth.Write), s.handleImportLinks)

	s.route("GET /api/settings", auth.Authed(auth.Read), s.handleGetSettings)
	s.route("PUT /api/settings", auth.Authed(auth.Write), s.handleUpdateSettings)

	s.route("POST /share-target", auth.Authed(auth.Write), s.handleShareTarget)

	s.route("GET /", auth.Public, s.handleIndex)
	return nil
}

func withHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) Run() error {
	slog.Info("listening", "addr", s.addr)
	srv := &http.Server{
		Addr:              s.addr,
		Handler:           withHeaders(http.NewCrossOriginProtection().Handler(s.mux)),
		ReadHeaderTimeout: 10 * time.Second,
	}
	return srv.ListenAndServe()
}

func (s *Server) broadcast(scope string) {
	s.events.Publish("change", map[string]string{"scope": scope})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	respond.JSON(w, r, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleSW(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	w.Header().Set("Content-Type", "text/javascript")
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFileFS(w, r, staticFiles, "static/sw.js")
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	data, err := staticFiles.ReadFile("static/index.html")
	if err != nil {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Write(data)
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request, acc auth.Access) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer s.auth.Track(acc, cancel)()

	after := cmp.Or(r.Header.Get("Last-Event-ID"), r.URL.Query().Get("after"))
	backlog, live, stop := s.events.Subscribe(after)
	defer stop()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	rc := http.NewResponseController(w)
	write := func(ev events.Event) {
		fmt.Fprintf(w, "id: %s\nevent: %s\ndata: %s\n\n", ev.ID, ev.Name, ev.Data)
	}
	for _, ev := range backlog {
		write(ev)
	}
	if len(backlog) == 0 {
		fmt.Fprint(w, ": connected\n\n")
	}
	if rc.Flush() != nil {
		return
	}

	heartbeat := time.Tick(15 * time.Second)
	for {
		select {
		case <-ctx.Done():
			return
		case <-heartbeat:
			fmt.Fprint(w, ": ping\n\n")
		case ev, ok := <-live:
			if !ok {
				return
			}
			write(ev)
		}
		if rc.Flush() != nil {
			return
		}
	}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, limit int64, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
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
