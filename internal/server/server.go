package server

import (
	"cmp"
	"embed"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"time"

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
)

type Server struct {
	addr     string
	mux      *http.ServeMux
	assets   map[string]func() (*asset, error)
	drafts   *drafts.Store
	tasks    *tasks.Store
	links    *links.Store
	settings *settings.Store
	events   *events.Hub
}

func New(addr string, ds *drafts.Store, ts *tasks.Store, ls *links.Store, ss *settings.Store, hub *events.Hub) *Server {
	return &Server{
		addr:     addr,
		mux:      http.NewServeMux(),
		drafts:   ds,
		tasks:    ts,
		links:    ls,
		settings: ss,
		events:   hub,
	}
}

func (s *Server) Setup() error {
	staticFS, err := fs.Sub(staticFiles, "static")
	if err != nil {
		return err
	}
	if s.assets, err = loadAssets(staticFS); err != nil {
		return err
	}

	s.mux.HandleFunc("GET /static/", s.handleStatic)
	s.mux.HandleFunc("GET /sw.js", s.handleSW)

	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/events", s.handleEvents)

	s.mux.HandleFunc("GET /api/drafts", s.handleListDrafts)
	s.mux.HandleFunc("POST /api/drafts", s.handleCreateDraft)
	s.mux.HandleFunc("PUT /api/drafts/{id}", s.handleUpdateDraft)
	s.mux.HandleFunc("DELETE /api/drafts/{id}", s.handleDeleteDraft)
	s.mux.HandleFunc("POST /api/drafts/bulk-delete", s.handleBulkDeleteDrafts)
	s.mux.HandleFunc("POST /api/drafts/zip", s.handleZIPDrafts)
	s.mux.HandleFunc("GET /api/drafts/export", s.handleExportDrafts)
	s.mux.HandleFunc("POST /api/drafts/import", s.handleImportDrafts)
	s.mux.HandleFunc("GET /files/{id}", s.handleServeFile)
	s.mux.HandleFunc("GET /download/{id}", s.handleDownloadDraft)

	s.mux.HandleFunc("GET /api/tasks", s.handleListTasks)
	s.mux.HandleFunc("POST /api/tasks", s.handleCreateTask)
	s.mux.HandleFunc("PUT /api/tasks/{id}", s.handleUpdateTask)
	s.mux.HandleFunc("DELETE /api/tasks/{id}", s.handleDeleteTask)
	s.mux.HandleFunc("POST /api/tasks/clear-done", s.handleClearDoneTasks)

	s.mux.HandleFunc("GET /api/links", s.handleListLinks)
	s.mux.HandleFunc("POST /api/links", s.handleCreateLink)
	s.mux.HandleFunc("PUT /api/links/{id}", s.handleUpdateLink)
	s.mux.HandleFunc("DELETE /api/links/{id}", s.handleDeleteLink)
	s.mux.HandleFunc("POST /api/links/{id}/check", s.handleCheckLink)
	s.mux.HandleFunc("GET /api/links/export", s.handleExportLinks)
	s.mux.HandleFunc("POST /api/links/import", s.handleImportLinks)

	s.mux.HandleFunc("GET /api/settings", s.handleGetSettings)
	s.mux.HandleFunc("PUT /api/settings", s.handleUpdateSettings)

	s.mux.HandleFunc("POST /share-target", s.handleShareTarget)

	s.mux.HandleFunc("GET /", s.handleIndex)
	return nil
}

func (s *Server) Run() error {
	slog.Info("listening", "addr", s.addr)
	srv := &http.Server{
		Addr:              s.addr,
		Handler:           http.NewCrossOriginProtection().Handler(s.mux),
		ReadHeaderTimeout: 10 * time.Second,
	}
	return srv.ListenAndServe()
}

func (s *Server) broadcast(scope string) {
	s.events.Publish("change", map[string]string{"scope": scope})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	respond.JSON(w, r, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleSW(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/javascript")
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFileFS(w, r, staticFiles, "static/sw.js")
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	data, err := staticFiles.ReadFile("static/index.html")
	if err != nil {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Write(data)
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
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
		case <-r.Context().Done():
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
