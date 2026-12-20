package server

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/tanq16/local-content-share/internal/auth"
	"github.com/tanq16/local-content-share/internal/drafts"
	"github.com/tanq16/local-content-share/internal/respond"
)

func (s *Server) handleListDrafts(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	respond.JSON(w, r, http.StatusOK, s.drafts.List())
}

func (s *Server) handleCreateDraft(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mediaType == "multipart/form-data" {
		s.handleUploadDrafts(w, r)
		return
	}

	var body struct {
		Title     string     `json:"title"`
		Content   string     `json:"content"`
		Color     string     `json:"color"`
		Pinned    bool       `json:"pinned"`
		ExpiresAt *time.Time `json:"expiresAt"`
	}
	if !decodeJSON(w, r, maxDraftJSONBytes, &body) {
		return
	}
	item, err := s.drafts.CreateSnippet(body.Title, body.Content, body.Color, body.Pinned, body.ExpiresAt)
	if err != nil {
		if errors.Is(err, drafts.ErrEmptyContent) {
			respond.JSON(w, r, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "draft-content"})
			return
		}
		slog.Error("failed to create snippet", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to save snippet")
		return
	}
	s.broadcast("drafts")
	respond.JSON(w, r, http.StatusCreated, item)
}

func (s *Server) handleUploadDrafts(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	mr, err := r.MultipartReader()
	if err != nil {
		respond.Error(w, r, http.StatusBadRequest, "invalid multipart upload")
		return
	}

	var expiresAt *time.Time
	var expirySeen bool
	var created []drafts.Draft

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
				respond.Error(w, r, http.StatusRequestEntityTooLarge, "upload exceeds size limit")
				return
			}
			slog.Error("failed reading multipart upload", "err", err)
			respond.Error(w, r, http.StatusBadRequest, "failed to read upload")
			return
		}

		name := part.FormName()
		if name == "expiresAt" {
			raw, readErr := io.ReadAll(io.LimitReader(part, 128))
			part.Close()
			if readErr != nil {
				if _, ok := errors.AsType[*http.MaxBytesError](readErr); ok {
					respond.Error(w, r, http.StatusRequestEntityTooLarge, "upload exceeds size limit")
					return
				}
				slog.Error("failed reading expiresAt field", "err", readErr)
				respond.Error(w, r, http.StatusBadRequest, "failed to read upload")
				return
			}
			val := strings.TrimSpace(string(raw))
			if val != "" && val != "null" {
				t, err := time.Parse(time.RFC3339, val)
				if err != nil {
					respond.Error(w, r, http.StatusBadRequest, "invalid expiresAt timestamp")
					return
				}
				u := t.UTC()
				expiresAt = &u
			}
			expirySeen = true
			continue
		}

		if part.FileName() == "" && name != "files" && name != "file" {
			part.Close()
			continue
		}

		item, saveErr := s.drafts.SaveFile(part.FileName(), part, expiresAt)
		part.Close()
		if saveErr != nil {
			if len(created) > 0 {
				s.broadcast("drafts")
			}
			if _, ok := errors.AsType[*http.MaxBytesError](saveErr); ok {
				respond.Error(w, r, http.StatusRequestEntityTooLarge, "upload exceeds size limit")
				return
			}
			slog.Error("failed saving uploaded file", "err", saveErr)
			respond.Error(w, r, http.StatusInternalServerError, "failed to save file")
			return
		}
		created = append(created, item)
	}

	if len(created) == 0 {
		respond.Error(w, r, http.StatusBadRequest, "no files provided")
		return
	}

	if expirySeen && expiresAt != nil {
		for i, item := range created {
			if item.ExpiresAt == nil {
				updated, err := s.drafts.Update(item.ID, drafts.UpdatePatch{HasExpiresAt: true, ExpiresAt: expiresAt})
				if err != nil {
					slog.Error("failed applying upload expiry", "id", item.ID, "err", err)
					s.broadcast("drafts")
					respond.Error(w, r, http.StatusInternalServerError, "failed to apply upload expiration")
					return
				}
				created[i] = updated
			}
		}
	}

	s.broadcast("drafts")
	respond.JSON(w, r, http.StatusCreated, created)
}

func (s *Server) handleUpdateDraft(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	var body struct {
		Title     *string        `json:"title"`
		Content   *string        `json:"content"`
		Color     *string        `json:"color"`
		Pinned    *bool          `json:"pinned"`
		ExpiresAt jsontext.Value `json:"expiresAt"`
	}
	if !decodeJSON(w, r, maxDraftJSONBytes, &body) {
		return
	}

	patch := drafts.UpdatePatch{
		Title:   body.Title,
		Content: body.Content,
		Color:   body.Color,
		Pinned:  body.Pinned,
	}
	if len(body.ExpiresAt) > 0 {
		patch.HasExpiresAt = true
		if string(bytes.TrimSpace(body.ExpiresAt)) != "null" {
			var t time.Time
			if err := json.Unmarshal(body.ExpiresAt, &t); err != nil {
				respond.Error(w, r, http.StatusBadRequest, "invalid expiresAt timestamp")
				return
			}
			patch.ExpiresAt = &t
		}
	}

	updated, err := s.drafts.Update(id, patch)
	if err != nil {
		switch {
		case errors.Is(err, drafts.ErrNotFound):
			respond.Error(w, r, http.StatusNotFound, "draft not found")
		case errors.Is(err, drafts.ErrInvalidTitle):
			respond.JSON(w, r, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "draft-title"})
		case errors.Is(err, drafts.ErrEmptyContent):
			respond.JSON(w, r, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "draft-content"})
		default:
			slog.Error("failed to update draft", "id", id, "err", err)
			respond.Error(w, r, http.StatusInternalServerError, "failed to update draft")
		}
		return
	}
	s.broadcast("drafts")
	respond.JSON(w, r, http.StatusOK, updated)
}

func (s *Server) handleDeleteDraft(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	if err := s.drafts.Delete(id); err != nil {
		if errors.Is(err, drafts.ErrNotFound) {
			respond.Error(w, r, http.StatusNotFound, "draft not found")
			return
		}
		slog.Error("failed to delete draft", "id", id, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to delete draft")
		return
	}
	s.broadcast("drafts")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleBulkDeleteDrafts(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if !decodeJSON(w, r, maxSmallJSONBytes, &body) {
		return
	}
	deleted, err := s.drafts.BulkDelete(body.IDs)
	if err != nil {
		slog.Error("failed bulk delete", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to delete drafts")
		return
	}
	if deleted > 0 {
		s.broadcast("drafts")
	}
	respond.JSON(w, r, http.StatusOK, map[string]int{"deleted": deleted})
}

func (s *Server) handleZIPDrafts(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if !decodeJSON(w, r, maxSmallJSONBytes, &body) {
		return
	}
	if len(body.IDs) == 0 {
		respond.Error(w, r, http.StatusBadRequest, "no ids provided")
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": "shared-bundle.zip"}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	tw := &trackingWriter{w: w}
	if err := s.drafts.WriteZIP(tw, body.IDs); err != nil {
		slog.Error("failed writing zip bundle", "err", err)
		if !tw.wrote {
			w.Header().Del("Content-Disposition")
			respond.Error(w, r, http.StatusInternalServerError, "failed to build zip bundle")
		}
	}
}

type trackingWriter struct {
	w     io.Writer
	wrote bool
}

func (t *trackingWriter) Write(p []byte) (int, error) {
	t.wrote = true
	return t.w.Write(p)
}

func (s *Server) handleExportDrafts(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	respond.JSON(w, r, http.StatusOK, map[string]any{"drafts": s.drafts.ExportSnippets()})
}

func (s *Server) handleImportDrafts(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	var raw jsontext.Value
	if !decodeJSON(w, r, maxImportJSONBytes, &raw) {
		return
	}

	var incoming []drafts.Draft
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) > 0 && trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &incoming); err != nil {
			respond.Error(w, r, http.StatusBadRequest, "invalid drafts array")
			return
		}
	} else {
		var wrapper struct {
			Drafts []drafts.Draft `json:"drafts"`
		}
		if err := json.Unmarshal(trimmed, &wrapper); err != nil {
			respond.Error(w, r, http.StatusBadRequest, "invalid drafts export file")
			return
		}
		incoming = wrapper.Drafts
	}

	count, err := s.drafts.ImportSnippets(incoming)
	if err != nil {
		slog.Error("failed importing snippets", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to import snippets")
		return
	}
	if count > 0 {
		s.broadcast("drafts")
	}
	respond.JSON(w, r, http.StatusOK, map[string]int{"imported": count})
}

func (s *Server) handleServeFile(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	f, d, err := s.drafts.OpenBlob(id)
	if err != nil {
		if errors.Is(err, drafts.ErrNotFound) {
			http.NotFound(w, r)
			return
		}
		slog.Error("failed opening blob", "id", id, "err", err)
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	filename := drafts.DownloadFilename(d)
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, max-age=60")
	if d.MIME != "" {
		h.Set("Content-Type", d.MIME)
	}
	if drafts.SafeInlineMIME(d.MIME) {
		h.Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": filename}))
	} else {
		h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
	}
	http.ServeContent(w, r, filename, d.UpdatedAt, f)
}

func (s *Server) handleDownloadDraft(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	d, ok := s.drafts.Get(id)
	if !ok {
		http.NotFound(w, r)
		return
	}

	filename := drafts.DownloadFilename(d)
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")

	if d.Kind == "file" {
		f, _, err := s.drafts.OpenBlob(id)
		if err != nil {
			if errors.Is(err, drafts.ErrNotFound) {
				http.NotFound(w, r)
				return
			}
			slog.Error("failed opening blob", "id", id, "err", err)
			http.Error(w, "internal error", http.StatusInternalServerError)
			return
		}
		defer f.Close()
		if d.MIME != "" {
			h.Set("Content-Type", d.MIME)
		}
		h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
		http.ServeContent(w, r, filename, d.UpdatedAt, f)
		return
	}

	h.Set("Content-Type", "text/markdown; charset=utf-8")
	h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
	http.ServeContent(w, r, filename, d.UpdatedAt, strings.NewReader(d.Content))
}
