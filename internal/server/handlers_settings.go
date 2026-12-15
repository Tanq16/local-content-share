package server

import (
	"log/slog"
	"net/http"

	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/settings"
)

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	respond.JSON(w, r, http.StatusOK, s.settings.Get())
}

func (s *Server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var body settings.Settings
	if !decodeJSON(w, r, maxSmallJSONBytes, &body) {
		return
	}
	updated, err := s.settings.Update(body)
	if err != nil {
		slog.Error("failed to update settings", "err", err)
		respond.Error(w, r, http.StatusBadRequest, err.Error())
		return
	}
	s.broadcast("settings")
	respond.JSON(w, r, http.StatusOK, updated)
}
