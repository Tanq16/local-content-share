package links

import (
	"cmp"
	"errors"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tanq16/local-content-share/internal/storage"
)

const fileName = "links.json"

var (
	ErrNotFound   = errors.New("link not found")
	ErrInvalidURL = errors.New("url must use http or https with a host")
)

type Health struct {
	Status     string `json:"status"`
	StatusCode int    `json:"statusCode,omitzero"`
	Error      string `json:"error,omitempty"`
}

type Link struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	URL         string     `json:"url"`
	Description string     `json:"description,omitempty"`
	Path        []string   `json:"path"`
	Health      Health     `json:"health"`
	LastChecked *time.Time `json:"lastChecked,omitzero"`
}

type Input struct {
	Name        string   `json:"name"`
	URL         string   `json:"url"`
	Description string   `json:"description"`
	Path        []string `json:"path"`
}

type Store struct {
	dir   string
	mu    sync.Mutex
	items []Link
}

func NewStore(dir string) (*Store, error) {
	if err := storage.EnsureDir(dir); err != nil {
		return nil, err
	}
	items := []Link{}
	if _, err := storage.ReadJSON(dir, fileName, &items); err != nil {
		return nil, err
	}
	if items == nil {
		items = []Link{}
	}
	return &Store{dir: dir, items: items}, nil
}

func (s *Store) List() []Link {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.items)
}

func (s *Store) Get(id string) (Link, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := slices.IndexFunc(s.items, func(l Link) bool { return l.ID == id })
	if idx < 0 {
		return Link{}, false
	}
	return s.items[idx], true
}

func (s *Store) Create(in Input) (Link, error) {
	cleanURL, err := ValidateURL(in.URL)
	if err != nil {
		return Link{}, err
	}
	item := Link{
		ID:          storage.NewID("l"),
		Name:        cmp.Or(strings.TrimSpace(in.Name), cleanURL),
		URL:         cleanURL,
		Description: strings.TrimSpace(in.Description),
		Path:        NormalizePath(in.Path),
		Health:      Health{Status: "unknown"},
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	next := make([]Link, 0, len(s.items)+1)
	next = append(next, item)
	next = append(next, s.items...)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Link{}, err
	}
	s.items = next
	return item, nil
}

func (s *Store) Update(id string, in Input) (Link, error) {
	cleanURL, err := ValidateURL(in.URL)
	if err != nil {
		return Link{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	idx := slices.IndexFunc(s.items, func(l Link) bool { return l.ID == id })
	if idx < 0 {
		return Link{}, ErrNotFound
	}
	next := slices.Clone(s.items)
	cur := next[idx]
	urlChanged := cur.URL != cleanURL
	cur.Name = cmp.Or(strings.TrimSpace(in.Name), cleanURL)
	cur.URL = cleanURL
	cur.Description = strings.TrimSpace(in.Description)
	cur.Path = NormalizePath(in.Path)
	if urlChanged {
		cur.Health = Health{Status: "unknown"}
		cur.LastChecked = nil
	}
	next[idx] = cur

	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Link{}, err
	}
	s.items = next
	return cur, nil
}

func (s *Store) UpdateHealth(id, expectedURL string, health Health, checkedAt time.Time) (Link, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := slices.IndexFunc(s.items, func(l Link) bool { return l.ID == id })
	if idx < 0 {
		return Link{}, false, ErrNotFound
	}
	next := slices.Clone(s.items)
	cur := next[idx]
	if cur.URL != expectedURL {
		return cur, false, nil
	}
	cur.Health = health
	t := checkedAt.UTC()
	cur.LastChecked = &t
	next[idx] = cur

	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Link{}, false, err
	}
	s.items = next
	return cur, true, nil
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := slices.IndexFunc(s.items, func(l Link) bool { return l.ID == id })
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

func (s *Store) Import(incoming []Link) (int, error) {
	var cleaned []Link
	for _, in := range incoming {
		cleanURL, err := ValidateURL(in.URL)
		if err != nil {
			continue
		}
		health := in.Health
		if health.Status == "" {
			health.Status = "unknown"
		}
		cleaned = append(cleaned, Link{
			ID:          storage.NewID("l"),
			Name:        cmp.Or(strings.TrimSpace(in.Name), cleanURL),
			URL:         cleanURL,
			Description: strings.TrimSpace(in.Description),
			Path:        NormalizePath(in.Path),
			Health:      health,
			LastChecked: in.LastChecked,
		})
	}
	if len(cleaned) == 0 {
		return 0, nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	next := make([]Link, 0, len(cleaned)+len(s.items))
	next = append(next, cleaned...)
	next = append(next, s.items...)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return 0, err
	}
	s.items = next
	return len(cleaned), nil
}

func ValidateURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", ErrInvalidURL
	}
	return u.String(), nil
}

func NormalizePath(parts []string) []string {
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	if len(out) == 0 {
		return []string{"Uncategorized"}
	}
	return out
}
