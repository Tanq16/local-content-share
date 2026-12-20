package drafts

import (
	"archive/zip"
	"cmp"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/tanq16/local-content-share/internal/storage"
)

const fileName = "drafts.json"

var (
	ErrNotFound     = errors.New("draft not found")
	ErrEmptyContent = errors.New("snippet content is required")
	ErrInvalidTitle = errors.New("valid title is required")
	validColors     = []string{"neutral", "mauve", "lavender", "blue", "teal", "green", "yellow", "peach", "red", "pink"}
	inlineMIMEs     = []string{
		"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif",
		"application/pdf",
		"video/mp4", "video/webm", "video/ogg",
	}
	archiveExts = []string{".zip", ".gz", ".tar", ".tgz", ".7z", ".rar", ".xz", ".bz2", ".zst"}
	codeExts    = []string{
		".conf", ".json", ".yaml", ".yml", ".toml", ".sh", ".bash", ".zsh",
		".go", ".js", ".mjs", ".ts", ".py", ".rs", ".c", ".h", ".cpp", ".java",
		".rb", ".sql", ".css", ".xml", ".ini", ".env", ".txt", ".md", ".log",
	}
)

type Draft struct {
	ID        string     `json:"id"`
	Kind      string     `json:"kind"`
	Title     string     `json:"title"`
	Color     string     `json:"color,omitempty"`
	Pinned    bool       `json:"pinned,omitzero"`
	Content   string     `json:"content,omitempty"`
	MIME      string     `json:"mime,omitempty"`
	MediaKind string     `json:"mediaKind,omitempty"`
	Src       string     `json:"src,omitempty"`
	Size      int64      `json:"size,omitzero"`
	CreatedAt time.Time  `json:"createdAt"`
	UpdatedAt time.Time  `json:"updatedAt"`
	ExpiresAt *time.Time `json:"expiresAt"`
}

type UpdatePatch struct {
	Title        *string
	Content      *string
	Color        *string
	Pinned       *bool
	HasExpiresAt bool
	ExpiresAt    *time.Time
}

type Store struct {
	dir      string
	blobsDir string
	blobs    *os.Root
	mu       sync.Mutex
	items    []Draft
}

func NewStore(dir string) (*Store, error) {
	if err := storage.EnsureDir(dir); err != nil {
		return nil, err
	}
	blobsDir := filepath.Join(dir, "blobs")
	if err := storage.EnsureDir(blobsDir); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(blobsDir)
	if err != nil {
		return nil, err
	}
	items := []Draft{}
	if _, err := storage.ReadJSON(dir, fileName, &items); err != nil {
		root.Close()
		return nil, err
	}
	if items == nil {
		items = []Draft{}
	}
	return &Store{dir: dir, blobsDir: blobsDir, blobs: root, items: items}, nil
}

func (s *Store) Close() error {
	return s.blobs.Close()
}

func (s *Store) List() []Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.items)
}

func (s *Store) Get(id string) (Draft, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := slices.IndexFunc(s.items, func(d Draft) bool { return d.ID == id })
	if idx < 0 {
		return Draft{}, false
	}
	return s.items[idx], true
}

func (s *Store) CreateSnippet(title, content, color string, pinned bool, expiresAt *time.Time) (Draft, error) {
	content = strings.TrimSpace(content)
	if content == "" {
		return Draft{}, ErrEmptyContent
	}
	now := time.Now().UTC()
	title = cmp.Or(strings.TrimSpace(title), now.Format("Jan-02 15-04"))
	if !slices.Contains(validColors, color) {
		color = "neutral"
	}

	item := Draft{
		ID:        storage.NewID("d"),
		Kind:      "snippet",
		Title:     title,
		Color:     color,
		Pinned:    pinned,
		Content:   content,
		Size:      int64(len(content)),
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: normalizeTime(expiresAt),
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	next := make([]Draft, 0, len(s.items)+1)
	next = append(next, item)
	next = append(next, s.items...)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Draft{}, err
	}
	s.items = next
	return item, nil
}

func (s *Store) SaveFile(filename string, r io.Reader, expiresAt *time.Time) (Draft, error) {
	now := time.Now().UTC()
	cleanName := sanitizeFilename(filename)
	if cleanName == "" {
		cleanName = "upload-" + now.Format("20060102-150405")
	}

	id := storage.NewID("d")
	blobName := id + ".blob"

	var headBuf [512]byte
	nHead, readErr := io.ReadFull(r, headBuf[:])
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		return Draft{}, readErr
	}
	head := headBuf[:nHead]

	tmp, err := os.CreateTemp(s.blobsDir, "upload-*")
	if err != nil {
		return Draft{}, err
	}
	tmpPath := tmp.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			os.Remove(tmpPath)
		}
	}()

	var written int64
	if len(head) > 0 {
		wn, werr := tmp.Write(head)
		written += int64(wn)
		if werr != nil {
			tmp.Close()
			return Draft{}, werr
		}
	}
	if readErr == nil {
		cn, cerr := io.Copy(tmp, r)
		written += cn
		if cerr != nil {
			tmp.Close()
			return Draft{}, cerr
		}
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return Draft{}, err
	}
	if err := tmp.Close(); err != nil {
		return Draft{}, err
	}
	if err := os.Rename(tmpPath, filepath.Join(s.blobsDir, blobName)); err != nil {
		return Draft{}, err
	}
	cleanupTmp = false

	mimeType, mediaKind := classifyFile(cleanName, head)

	var src string
	if mediaKind == "image" || mediaKind == "video" || mediaKind == "pdf" {
		src = "/files/" + id
	}

	item := Draft{
		ID:        id,
		Kind:      "file",
		Title:     cleanName,
		MIME:      mimeType,
		MediaKind: mediaKind,
		Src:       src,
		Size:      written,
		CreatedAt: now,
		UpdatedAt: now,
		ExpiresAt: normalizeTime(expiresAt),
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	next := make([]Draft, 0, len(s.items)+1)
	next = append(next, item)
	next = append(next, s.items...)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		if rmErr := s.blobs.Remove(blobName); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			slog.Warn("failed removing blob after write error", "blob", blobName, "err", rmErr)
		}
		return Draft{}, err
	}
	s.items = next
	return item, nil
}

func (s *Store) Update(id string, patch UpdatePatch) (Draft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := slices.IndexFunc(s.items, func(d Draft) bool { return d.ID == id })
	if idx < 0 {
		return Draft{}, ErrNotFound
	}
	next := slices.Clone(s.items)
	cur := next[idx]

	if patch.Title != nil {
		if cur.Kind == "file" {
			clean := sanitizeFilename(*patch.Title)
			if clean == "" {
				return Draft{}, ErrInvalidTitle
			}
			cur.Title = clean
		} else {
			trimmed := strings.TrimSpace(*patch.Title)
			if trimmed == "" {
				return Draft{}, ErrInvalidTitle
			}
			cur.Title = trimmed
		}
	}
	if patch.Content != nil && cur.Kind == "snippet" {
		trimmed := strings.TrimSpace(*patch.Content)
		if trimmed == "" {
			return Draft{}, ErrEmptyContent
		}
		cur.Content = trimmed
		cur.Size = int64(len(cur.Content))
	}
	if patch.Color != nil && slices.Contains(validColors, *patch.Color) {
		cur.Color = *patch.Color
	}
	if patch.Pinned != nil {
		cur.Pinned = *patch.Pinned
	}
	if patch.HasExpiresAt {
		cur.ExpiresAt = normalizeTime(patch.ExpiresAt)
	}
	cur.UpdatedAt = time.Now().UTC()
	next[idx] = cur

	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return Draft{}, err
	}
	s.items = next
	return cur, nil
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := slices.IndexFunc(s.items, func(d Draft) bool { return d.ID == id })
	if idx < 0 {
		return ErrNotFound
	}
	removed := s.items[idx]
	next := slices.Delete(slices.Clone(s.items), idx, idx+1)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return err
	}
	s.items = next
	if removed.Kind == "file" {
		blobName := removed.ID + ".blob"
		if err := s.blobs.Remove(blobName); err != nil && !errors.Is(err, os.ErrNotExist) {
			slog.Warn("failed removing blob", "blob", blobName, "err", err)
		}
	}
	return nil
}

func (s *Store) BulkDelete(ids []string) (int, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	idSet := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		idSet[id] = struct{}{}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	next := make([]Draft, 0, len(s.items))
	var removedBlobs []string
	for _, d := range s.items {
		if _, drop := idSet[d.ID]; drop {
			if d.Kind == "file" {
				removedBlobs = append(removedBlobs, d.ID+".blob")
			}
			continue
		}
		next = append(next, d)
	}
	deleted := len(s.items) - len(next)
	if deleted == 0 {
		return 0, nil
	}
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return 0, err
	}
	s.items = next
	for _, blobName := range removedBlobs {
		if err := s.blobs.Remove(blobName); err != nil && !errors.Is(err, os.ErrNotExist) {
			slog.Warn("failed removing blob", "blob", blobName, "err", err)
		}
	}
	return deleted, nil
}

func (s *Store) OpenBlob(id string) (*os.File, Draft, error) {
	d, ok := s.Get(id)
	if !ok || d.Kind != "file" {
		return nil, Draft{}, ErrNotFound
	}
	f, err := s.blobs.Open(d.ID + ".blob")
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, Draft{}, ErrNotFound
		}
		return nil, Draft{}, err
	}
	return f, d, nil
}

func (s *Store) ExportSnippets() []Draft {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Draft, 0)
	for _, d := range s.items {
		if d.Kind == "snippet" {
			out = append(out, d)
		}
	}
	return out
}

func (s *Store) ImportSnippets(incoming []Draft) (int, error) {
	now := time.Now().UTC()
	var cleaned []Draft
	for _, in := range incoming {
		content := strings.TrimSpace(in.Content)
		title := strings.TrimSpace(in.Title)
		if content == "" {
			continue
		}
		if title == "" {
			title = now.Format("Jan-02 15-04")
		}
		color := in.Color
		if !slices.Contains(validColors, color) {
			color = "neutral"
		}
		created := in.CreatedAt.UTC()
		if created.IsZero() {
			created = now
		}
		updated := in.UpdatedAt.UTC()
		if updated.IsZero() {
			updated = created
		}
		cleaned = append(cleaned, Draft{
			ID:        storage.NewID("d"),
			Kind:      "snippet",
			Title:     title,
			Color:     color,
			Pinned:    in.Pinned,
			Content:   content,
			Size:      int64(len(content)),
			CreatedAt: created,
			UpdatedAt: updated,
			ExpiresAt: normalizeTime(in.ExpiresAt),
		})
	}
	if len(cleaned) == 0 {
		return 0, nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	next := make([]Draft, 0, len(cleaned)+len(s.items))
	next = append(next, cleaned...)
	next = append(next, s.items...)
	if err := storage.WriteJSON(s.dir, fileName, next); err != nil {
		return 0, err
	}
	s.items = next
	return len(cleaned), nil
}

func (s *Store) WriteZIP(w io.Writer, ids []string) error {
	idSet := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		idSet[id] = struct{}{}
	}

	s.mu.Lock()
	var selected []Draft
	for _, d := range s.items {
		if _, ok := idSet[d.ID]; ok {
			selected = append(selected, d)
		}
	}
	s.mu.Unlock()

	for _, d := range selected {
		if d.Kind == "file" {
			if _, err := s.blobs.Stat(d.ID + ".blob"); err != nil {
				return err
			}
		}
	}

	zw := zip.NewWriter(w)
	used := make(map[string]struct{}, len(selected))

	for _, d := range selected {
		entryName := uniqueArchiveName(DownloadFilename(d), used)

		if d.Kind == "file" {
			f, err := s.blobs.Open(d.ID + ".blob")
			if err != nil {
				return err
			}
			ew, err := zw.Create(entryName)
			if err != nil {
				f.Close()
				return err
			}
			_, copyErr := io.Copy(ew, f)
			f.Close()
			if copyErr != nil {
				return copyErr
			}
			continue
		}

		ew, err := zw.Create(entryName)
		if err != nil {
			return err
		}
		if _, err := io.WriteString(ew, d.Content); err != nil {
			return err
		}
	}
	return zw.Close()
}

func SafeInlineMIME(mimeType string) bool {
	base, _, _ := strings.Cut(mimeType, ";")
	return slices.Contains(inlineMIMEs, strings.TrimSpace(strings.ToLower(base)))
}

func normalizeTime(t *time.Time) *time.Time {
	if t == nil || t.IsZero() {
		return nil
	}
	u := t.UTC()
	return &u
}

func DownloadFilename(d Draft) string {
	name := sanitizeFilename(d.Title)
	if name == "" {
		name = d.ID
	}
	if d.Kind == "snippet" && !strings.Contains(name, ".") {
		name += ".md"
	}
	return name
}

func sanitizeFilename(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = path.Base(strings.TrimSpace(name))
	var b strings.Builder
	for _, r := range name {
		if r >= 0x20 && r != 0x7f && r != '/' && r != '\\' {
			b.WriteRune(r)
		}
	}
	cleaned := strings.TrimSpace(b.String())
	if cleaned == "" || cleaned == "." || cleaned == ".." || cleaned == "/" {
		return ""
	}
	return cleaned
}

func uniqueArchiveName(name string, used map[string]struct{}) string {
	key := strings.ToLower(name)
	if _, exists := used[key]; !exists {
		used[key] = struct{}{}
		return name
	}
	ext := path.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for n := 2; ; n++ {
		cand := fmt.Sprintf("%s (%d)%s", stem, n, ext)
		candKey := strings.ToLower(cand)
		if _, exists := used[candKey]; !exists {
			used[candKey] = struct{}{}
			return cand
		}
	}
}

func classifyFile(name string, head []byte) (string, string) {
	detected := "application/octet-stream"
	if len(head) > 0 {
		detected, _, _ = strings.Cut(http.DetectContentType(head), ";")
		detected = strings.TrimSpace(strings.ToLower(detected))
	}
	ext := strings.ToLower(path.Ext(name))

	if SafeInlineMIME(detected) {
		switch {
		case strings.HasPrefix(detected, "image/"):
			return detected, "image"
		case strings.HasPrefix(detected, "video/"):
			return detected, "video"
		case detected == "application/pdf":
			return detected, "pdf"
		}
	}

	if detected == "application/octet-stream" {
		switch ext {
		case ".mp4", ".m4v":
			return "video/mp4", "video"
		case ".webm":
			return "video/webm", "video"
		}
	}

	if slices.Contains(archiveExts, ext) || detected == "application/zip" || detected == "application/x-gzip" {
		return detected, "archive"
	}

	if strings.HasPrefix(detected, "text/") {
		if ext == ".csv" {
			return "text/csv", "csv"
		}
		if slices.Contains(codeExts, ext) {
			return detected, "code"
		}
	}

	return detected, "file"
}
