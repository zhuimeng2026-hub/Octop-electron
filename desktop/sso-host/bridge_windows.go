package main

import (
	"net"
	"strconv"
	"time"
)

// The WeChat client process provides the local bridge. When the client is not
// running, the ports have no listener at all: the authorization page probes
// them exactly once and silently falls back to a QR code, so the user sees a
// QR code with no explanation of what went wrong.
//
// The host probes the bridge before opening the window and keeps waiting while
// it is down, so the user gets an explicit instruction instead of a silent
// downgrade.
//
// 14013 is the primary port. The authorization page falls back to the others,
// so an answer on any of them still counts as an open bridge.
var bridgePorts = []int{14013, 14014, 14015, 13013, 13014, 13015}

// A refused connection on this host is reported late, so the dial timeout is
// what bounds the probe.
const bridgeDialTimeout = 700 * time.Millisecond

// probeBridgePort returns the first port from ports that accepts a
// connection, or 0 when the bridge is not reachable.
func probeBridgePort(ports []int) int {
	if len(ports) == 0 {
		return 0
	}
	// The primary port answers immediately when the client is running, so the
	// normal launch path never waits on the alternates.
	if dialBridge(ports[0]) {
		return ports[0]
	}
	alternates := ports[1:]
	answers := make(chan int, len(alternates))
	for _, port := range alternates {
		go func(port int) {
			if dialBridge(port) {
				answers <- port
			}
		}(port)
	}
	deadline := time.After(bridgeDialTimeout + 100*time.Millisecond)
	for range alternates {
		select {
		case port := <-answers:
			return port
		case <-deadline:
			return 0
		}
	}
	return 0
}

func dialBridge(port int) bool {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), bridgeDialTimeout)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}
