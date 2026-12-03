package main

import (
	"net"
	"testing"
)

func TestProbeBridgePort(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	open := listener.Addr().(*net.TCPAddr).Port

	// A port that was bound and released has no listener.
	closedListener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closed := closedListener.Addr().(*net.TCPAddr).Port
	if err := closedListener.Close(); err != nil {
		t.Fatal(err)
	}

	if got := probeBridgePort([]int{open}); got != open {
		t.Fatalf("expected the listening port %d, got %d", open, got)
	}
	if got := probeBridgePort([]int{closed}); got != 0 {
		t.Fatalf("expected no bridge on a closed port, got %d", got)
	}
	if got := probeBridgePort(nil); got != 0 {
		t.Fatalf("expected no bridge without ports, got %d", got)
	}
	// The primary port wins over the alternates.
	if got := probeBridgePort([]int{open, closed}); got != open {
		t.Fatalf("expected the primary port %d, got %d", open, got)
	}
	// An alternate port is enough for the page, so it must not read as down.
	if got := probeBridgePort([]int{closed, open}); got != open {
		t.Fatalf("expected the alternate port %d, got %d", open, got)
	}
}
