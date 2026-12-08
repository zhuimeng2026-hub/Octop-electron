package main

import (
	"strings"
	"testing"
)

// The window used to open on an empty "<!doctype html><title>Octop</title>",
// so the user stared at a blank window for as long as the backend took to
// deliver its first document (0.4-6.8 s in the recorded runs). The placeholder
// must carry a visible hint instead.
func TestConnectingPlaceholderHasHint(t *testing.T) {
	for _, want := range []string{"正在连接微信登录", "正在打开微信授权页面"} {
		if !strings.Contains(connectingPage, want) {
			t.Fatalf("placeholder page is missing %q", want)
		}
	}
	// The placeholder must not be the empty title stub it replaces.
	if strings.Contains(connectingPage, "<!doctype html><title>Octop</title>") {
		t.Fatal("placeholder page is still the empty title stub")
	}
	if !strings.Contains(connectingPage, "<body>") {
		t.Fatal("placeholder page has no body content")
	}
	// No external resources and no script: the page is loaded through
	// NavigateToString and must render on its own.
	for _, forbidden := range []string{"<script", "http://", "https://", "<link"} {
		if strings.Contains(strings.ToLower(connectingPage), forbidden) {
			t.Fatalf("placeholder page must not contain %q", forbidden)
		}
	}
}

// The bridge-not-ready page must keep its own instruction; the connecting
// placeholder only applies when the bridge answered.
func TestInitialPageSelection(t *testing.T) {
	if got := initialPage(0); got != bridgeWaitingPage {
		t.Fatalf("expected the bridge-not-ready page when the bridge is down, got a different page")
	}
	if got := initialPage(bridgePorts[0]); got != connectingPage {
		t.Fatalf("expected the connecting placeholder when the bridge is up, got a different page")
	}
	if !strings.Contains(initialPage(0), "请先打开并登录 PC 微信客户端") {
		t.Fatal("the bridge-not-ready page lost its instruction")
	}
}
