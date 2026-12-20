package server

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/tanq16/local-content-share/internal/auth"
	"github.com/tanq16/local-content-share/internal/links"
	"github.com/tanq16/local-content-share/internal/respond"
)

func (s *Server) handleListLinks(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	respond.JSON(w, r, http.StatusOK, s.links.List())
}

func (s *Server) handleCreateLink(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	var body links.Input
	if !decodeJSON(w, r, maxSmallJSONBytes, &body) {
		return
	}
	item, err := s.links.Create(body)
	if err != nil {
		if errors.Is(err, links.ErrInvalidURL) {
			respond.JSON(w, r, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "res-url"})
			return
		}
		slog.Error("failed to create link", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to save link")
		return
	}
	s.broadcast("links")
	respond.JSON(w, r, http.StatusCreated, item)
}

func (s *Server) handleUpdateLink(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	var body links.Input
	if !decodeJSON(w, r, maxSmallJSONBytes, &body) {
		return
	}
	item, err := s.links.Update(id, body)
	if err != nil {
		switch {
		case errors.Is(err, links.ErrNotFound):
			respond.Error(w, r, http.StatusNotFound, "link not found")
		case errors.Is(err, links.ErrInvalidURL):
			respond.JSON(w, r, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "res-url"})
		default:
			slog.Error("failed to update link", "id", id, "err", err)
			respond.Error(w, r, http.StatusInternalServerError, "failed to update link")
		}
		return
	}
	s.broadcast("links")
	respond.JSON(w, r, http.StatusOK, item)
}

func (s *Server) handleDeleteLink(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	if err := s.links.Delete(id); err != nil {
		if errors.Is(err, links.ErrNotFound) {
			respond.Error(w, r, http.StatusNotFound, "link not found")
			return
		}
		slog.Error("failed to delete link", "id", id, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to delete link")
		return
	}
	s.broadcast("links")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleCheckLink(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	item, ok := s.links.Get(id)
	if !ok {
		respond.Error(w, r, http.StatusNotFound, "link not found")
		return
	}
	health := links.CheckHealth(r.Context(), item.URL)
	updated, changed, err := s.links.UpdateHealth(id, item.URL, health, time.Now().UTC())
	if err != nil {
		if errors.Is(err, links.ErrNotFound) {
			respond.Error(w, r, http.StatusNotFound, "link not found")
			return
		}
		slog.Error("failed saving link health", "id", id, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to save health check")
		return
	}
	if changed {
		s.broadcast("links")
	}
	respond.JSON(w, r, http.StatusOK, updated)
}

func (s *Server) handleExportLinks(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	respond.JSON(w, r, http.StatusOK, map[string]any{"links": s.links.List()})
}

func (s *Server) handleImportLinks(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	var raw jsontext.Value
	if !decodeJSON(w, r, maxImportJSONBytes, &raw) {
		return
	}

	var incoming []links.Link
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) > 0 && trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &incoming); err != nil {
			respond.Error(w, r, http.StatusBadRequest, "invalid links array")
			return
		}
	} else {
		var wrapper struct {
			Links []links.Link `json:"links"`
		}
		if err := json.Unmarshal(trimmed, &wrapper); err != nil {
			respond.Error(w, r, http.StatusBadRequest, "invalid links export file")
			return
		}
		incoming = wrapper.Links
	}

	count, err := s.links.Import(incoming)
	if err != nil {
		slog.Error("failed importing links", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to import links")
		return
	}
	if count > 0 {
		s.broadcast("links")
	}
	respond.JSON(w, r, http.StatusOK, map[string]int{"imported": count})
}
