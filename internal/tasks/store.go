package tasks

import (
	"errors"
	"slices"
	"strings"
	"sync"

	"github.com/tanq16/local-content-share/internal/storage"
)

const fileName = "tasks.json"

var (
	ErrNotFound  = errors.New("task not found")
	ErrEmptyText = errors.New("task text is required")
)

type Task struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	Done bool   `json:"done"`
}

type Store struct {
	dir   string
	mu    sync.Mutex
	items []Task
}

func NewStore(dir string) (*Store, error) {
	if err := storage.EnsureDir(dir); err != nil {
		return nil, err
	}
	items := []Task{}
	if _, err := storage.ReadJSON(dir, fileName, &items); err != nil {
		return nil, err
	}
	if items == nil {
		items = []Task{}
	}
	return &Store{dir: dir, items: items}, nil
}

func (s *Store) List() []Task {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.items)
}

func (s *Store) Create(text string) (Task, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return Task{}, ErrEmptyText
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	task := Task{ID: storage.NewID("t"), Text: text, Done: false}
	next := make([]Task, 0, len(s.items)+1)
	next = append(next, task)
	next = append(next, s.items...)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Task{}, err
	}
	s.items = next
	return task, nil
}

func (s *Store) Update(id string, text *string, done *bool) (Task, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := slices.IndexFunc(s.items, func(t Task) bool { return t.ID == id })
	if idx < 0 {
		return Task{}, ErrNotFound
	}
	next := slices.Clone(s.items)
	if text != nil {
		trimmed := strings.TrimSpace(*text)
		if trimmed == "" {
			return Task{}, ErrEmptyText
		}
		next[idx].Text = trimmed
	}
	if done != nil {
		next[idx].Done = *done
	}
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Task{}, err
	}
	s.items = next
	return next[idx], nil
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := slices.IndexFunc(s.items, func(t Task) bool { return t.ID == id })
	if idx < 0 {
		return ErrNotFound
	}
	next := slices.Delete(slices.Clone(s.items), idx, idx+1)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return err
	}
	s.items = next
	return nil
}

func (s *Store) ClearDone() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	next := make([]Task, 0, len(s.items))
	for _, t := range s.items {
		if !t.Done {
			next = append(next, t)
		}
	}
	if len(next) == len(s.items) {
		return nil
	}
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return err
	}
	s.items = next
	return nil
}
