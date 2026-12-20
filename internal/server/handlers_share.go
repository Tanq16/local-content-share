package server

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/tanq16/local-content-share/internal/auth"
	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/settings"
)

func (s *Server) handleShareTarget(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	mr, err := r.MultipartReader()
	if err != nil {
		respond.Error(w, r, http.StatusBadRequest, "invalid share payload")
		return
	}

	expiresAt := settings.ComputeExpiry(s.settings.Get().DefaultExpiry, time.Now().UTC())
	var title, text, sharedURL string
	var saved bool

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
				respond.Error(w, r, http.StatusRequestEntityTooLarge, "shared payload exceeds size limit")
				return
			}
			slog.Error("failed reading share target payload", "err", err)
			respond.Error(w, r, http.StatusBadRequest, "failed to read shared payload")
			return
		}

		name := part.FormName()
		if part.FileName() != "" || name == "files" {
			if _, err := s.drafts.SaveFile(part.FileName(), part, expiresAt); err != nil {
				part.Close()
				if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
					respond.Error(w, r, http.StatusRequestEntityTooLarge, "shared file exceeds size limit")
					return
				}
				slog.Error("failed saving shared file", "err", err)
				respond.Error(w, r, http.StatusInternalServerError, "failed to save shared file")
				return
			}
			part.Close()
			saved = true
			continue
		}

		raw, readErr := io.ReadAll(io.LimitReader(part, maxSmallJSONBytes))
		part.Close()
		if readErr != nil {
			if _, ok := errors.AsType[*http.MaxBytesError](readErr); ok {
				respond.Error(w, r, http.StatusRequestEntityTooLarge, "shared payload exceeds size limit")
				return
			}
			slog.Error("failed reading shared field", "field", name, "err", readErr)
			respond.Error(w, r, http.StatusBadRequest, "failed to read shared payload")
			return
		}
		val := strings.TrimSpace(string(raw))
		switch name {
		case "title":
			title = val
		case "text":
			text = val
		case "url":
			sharedURL = val
		}
	}

	var parts []string
	if text != "" {
		parts = append(parts, text)
	}
	if sharedURL != "" && !strings.Contains(text, sharedURL) {
		parts = append(parts, sharedURL)
	}
	if len(parts) > 0 {
		content := strings.Join(parts, "\n\n")
		if _, err := s.drafts.CreateSnippet(title, content, "neutral", false, expiresAt); err != nil {
			slog.Error("failed saving shared snippet", "err", err)
			respond.Error(w, r, http.StatusInternalServerError, "failed to save shared text")
			return
		}
		saved = true
	}

	if saved {
		s.broadcast("drafts")
	}
	http.Redirect(w, r, "/#/dashboard", http.StatusSeeOther)
}
