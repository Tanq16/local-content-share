package settings

import (
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/tanq16/local-content-share/internal/storage"
)

const fileName = "settings.json"

var (
	ErrInvalidExpiry = errors.New("invalid defaultExpiry")
	validExpiries    = []string{"1h", "4h", "1d", "1w", "1m", "never"}
)

type Settings struct {
	DefaultExpiry string `json:"defaultExpiry"`
}

type Store struct {
	dir     string
	mu      sync.Mutex
	current Settings
}

func NewStore(dir string) (*Store, error) {
	if err := storage.EnsureDir(dir); err != nil {
		return nil, err
	}
	cur := Settings{DefaultExpiry: "never"}
	if ok, err := storage.ReadJSON(dir, fileName, &cur); err != nil {
		return nil, err
	} else if ok && !slices.Contains(validExpiries, cur.DefaultExpiry) {
		cur.DefaultExpiry = "never"
	}
	return &Store{dir: dir, current: cur}, nil
}

func (s *Store) Get() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.current
}

func (s *Store) Update(next Settings) (Settings, error) {
	if !slices.Contains(validExpiries, next.DefaultExpiry) {
		return Settings{}, fmt.Errorf("%w: %q", ErrInvalidExpiry, next.DefaultExpiry)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Settings{}, err
	}
	s.current = next
	return s.current, nil
}

func ComputeExpiry(preset string, now time.Time) *time.Time {
	var d time.Duration
	switch preset {
	case "1h":
		d = time.Hour
	case "4h":
		d = 4 * time.Hour
	case "1d":
		d = 24 * time.Hour
	case "1w":
		d = 7 * 24 * time.Hour
	case "1m":
		d = 30 * 24 * time.Hour
	default:
		return nil
	}
	t := now.UTC().Add(d)
	return &t
}
