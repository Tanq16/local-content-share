package server

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/tanq16/local-content-share/internal/auth"
	"github.com/tanq16/local-content-share/internal/respond"
	"github.com/tanq16/local-content-share/internal/tasks"
)

func (s *Server) handleListTasks(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	respond.JSON(w, r, http.StatusOK, s.tasks.List())
}

func (s *Server) handleCreateTask(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	var body struct {
		Text string `json:"text"`
	}
	if !decodeJSON(w, r, maxSmallJSONBytes, &body) {
		return
	}
	task, err := s.tasks.Create(body.Text)
	if err != nil {
		if errors.Is(err, tasks.ErrEmptyText) {
			respond.Error(w, r, http.StatusBadRequest, err.Error())
			return
		}
		slog.Error("failed to create task", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to save task")
		return
	}
	s.broadcast("tasks")
	respond.JSON(w, r, http.StatusCreated, task)
}

func (s *Server) handleUpdateTask(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	var body struct {
		Text *string `json:"text"`
		Done *bool   `json:"done"`
	}
	if !decodeJSON(w, r, maxSmallJSONBytes, &body) {
		return
	}
	task, err := s.tasks.Update(id, body.Text, body.Done)
	if err != nil {
		switch {
		case errors.Is(err, tasks.ErrNotFound):
			respond.Error(w, r, http.StatusNotFound, "task not found")
		case errors.Is(err, tasks.ErrEmptyText):
			respond.Error(w, r, http.StatusBadRequest, err.Error())
		default:
			slog.Error("failed to update task", "id", id, "err", err)
			respond.Error(w, r, http.StatusInternalServerError, "failed to update task")
		}
		return
	}
	s.broadcast("tasks")
	respond.JSON(w, r, http.StatusOK, task)
}

func (s *Server) handleDeleteTask(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	id := r.PathValue("id")
	if err := s.tasks.Delete(id); err != nil {
		if errors.Is(err, tasks.ErrNotFound) {
			respond.Error(w, r, http.StatusNotFound, "task not found")
			return
		}
		slog.Error("failed to delete task", "id", id, "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to delete task")
		return
	}
	s.broadcast("tasks")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleClearDoneTasks(w http.ResponseWriter, r *http.Request, _ auth.Access) {
	if err := s.tasks.ClearDone(); err != nil {
		slog.Error("failed to clear completed tasks", "err", err)
		respond.Error(w, r, http.StatusInternalServerError, "failed to clear tasks")
		return
	}
	s.broadcast("tasks")
	respond.JSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}
