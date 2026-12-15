package events

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json/v2"
	"fmt"
	"strconv"
	"strings"
	"sync"
)

const backlogLimit = 128

type Event struct {
	ID   string
	Name string
	Data []byte
}

type Hub struct {
	mu      sync.Mutex
	epoch   string
	seq     uint64
	backlog []Event
	subs    map[chan Event]struct{}
}

func NewHub() *Hub {
	var b [4]byte
	rand.Read(b[:])
	return &Hub{
		epoch:   hex.EncodeToString(b[:]),
		backlog: make([]Event, 0, backlogLimit),
		subs:    make(map[chan Event]struct{}),
	}
}

func (h *Hub) Publish(name string, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()

	h.seq++
	ev := Event{
		ID:   fmt.Sprintf("%s-%d", h.epoch, h.seq),
		Name: name,
		Data: data,
	}
	if len(h.backlog) == backlogLimit {
		copy(h.backlog, h.backlog[1:])
		h.backlog[len(h.backlog)-1] = ev
	} else {
		h.backlog = append(h.backlog, ev)
	}
	for ch := range h.subs {
		select {
		case ch <- ev:
		default:
			delete(h.subs, ch)
			close(ch)
		}
	}
}

func (h *Hub) Subscribe(after string) ([]Event, <-chan Event, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()

	ch := make(chan Event, 32)
	h.subs[ch] = struct{}{}

	var replay []Event
	if seq, ok := h.parseCursor(after); ok {
		if seq == h.seq {
			replay = nil
		} else if len(h.backlog) > 0 {
			firstSeq, _ := h.parseCursor(h.backlog[0].ID)
			if seq+1 >= firstSeq && seq < h.seq {
				start := int(seq + 1 - firstSeq)
				replay = make([]Event, len(h.backlog)-start)
				copy(replay, h.backlog[start:])
			} else {
				replay = []Event{{ID: fmt.Sprintf("%s-%d", h.epoch, h.seq), Name: "reset", Data: []byte("{}")}}
			}
		} else {
			replay = []Event{{ID: fmt.Sprintf("%s-%d", h.epoch, h.seq), Name: "reset", Data: []byte("{}")}}
		}
	} else if after != "" {
		replay = []Event{{ID: fmt.Sprintf("%s-%d", h.epoch, h.seq), Name: "reset", Data: []byte("{}")}}
	} else {
		replay = []Event{{ID: fmt.Sprintf("%s-%d", h.epoch, h.seq), Name: "ready", Data: []byte("{}")}}
	}

	stop := func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if _, ok := h.subs[ch]; ok {
			delete(h.subs, ch)
			close(ch)
		}
	}
	return replay, ch, stop
}

func (h *Hub) parseCursor(id string) (uint64, bool) {
	ep, raw, ok := strings.Cut(id, "-")
	if !ok || ep != h.epoch {
		return 0, false
	}
	n, err := strconv.ParseUint(raw, 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
}
