package main

import (
	"flag"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/charmbracelet/x/term"
	"github.com/tanq16/local-content-share/internal/drafts"
	"github.com/tanq16/local-content-share/internal/events"
	"github.com/tanq16/local-content-share/internal/links"
	"github.com/tanq16/local-content-share/internal/server"
	"github.com/tanq16/local-content-share/internal/settings"
	"github.com/tanq16/local-content-share/internal/tasks"
)

var Version = "dev-build"

func setupLogs(debug bool) {
	opts := &slog.HandlerOptions{Level: slog.LevelInfo}
	if debug {
		opts.Level = slog.LevelDebug
	}
	var handler slog.Handler = slog.NewJSONHandler(os.Stderr, opts)
	if term.IsTerminal(os.Stderr.Fd()) {
		handler = slog.NewTextHandler(os.Stderr, opts)
	}
	slog.SetDefault(slog.New(handler))
}

func main() {
	home, err := os.UserHomeDir()
	if err != nil {
		home = "."
	}
	configDir := flag.String("config", filepath.Join(home, ".config", "local-content-share"), "Directory holding settings")
	dataDir := flag.String("data", "./data", "Directory holding stored data")
	listen := flag.String("listen", "127.0.0.1:8080", "Address to listen on")
	debug := flag.Bool("debug", false, "Log at debug level")
	flag.Parse()

	setupLogs(*debug)
	slog.Info("starting", "version", Version, "config", *configDir, "data", *dataDir)

	draftStore, err := drafts.NewStore(*dataDir)
	if err != nil {
		slog.Error("failed to open drafts store", "err", err)
		os.Exit(1)
	}
	defer draftStore.Close()

	taskStore, err := tasks.NewStore(*dataDir)
	if err != nil {
		slog.Error("failed to open tasks store", "err", err)
		os.Exit(1)
	}

	linkStore, err := links.NewStore(*dataDir)
	if err != nil {
		slog.Error("failed to open links store", "err", err)
		os.Exit(1)
	}

	settingsStore, err := settings.NewStore(*configDir)
	if err != nil {
		slog.Error("failed to open settings store", "err", err)
		os.Exit(1)
	}

	srv := server.New(*listen, draftStore, taskStore, linkStore, settingsStore, events.NewHub())
	if err := srv.Setup(); err != nil {
		slog.Error("failed to set up server", "err", err)
		os.Exit(1)
	}
	if err := srv.Run(); err != nil {
		slog.Error("server stopped", "err", err)
		os.Exit(1)
	}
}
