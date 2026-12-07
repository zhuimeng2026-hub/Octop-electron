package main

import (
	"crypto/rand"
	_ "embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed auth.js
var authScript string

// Shown while the WeChat bridge is unreachable. The host keeps the window
// open and continues on its own once the client answers.
const bridgeWaitingPage = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Octop</title>
<style>
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #191919; text-align: center; padding: 140px 32px; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 12px; }
  p { font-size: 14px; color: #7f7f7f; margin: 0; }
</style>
</head>
<body>
<h1>请先打开并登录 PC 微信客户端</h1>
<p>检测到本机微信桥未就绪，窗口会在微信启动后自动继续，无需重新点击。</p>
</body>
</html>`

type result struct {
	Type  string `json:"type"`
	Code  string `json:"code,omitempty"`
	Error string `json:"error,omitempty"`
}

type pageMessage struct {
	result
	Nonce      string `json:"nonce"`
	HTTPStatus int    `json:"httpStatus"`
	Errcode    *int   `json:"errcode"`
	StateError bool   `json:"stateError"`
	Stage      string `json:"stage"`
	Nickname   string `json:"nickname"`
}

func failure(reason string) result {
	return result{Type: "error", Error: reason}
}

func main() {
	args := os.Args[1:]
	if len(args) == 3 && args[0] == workerFlag {
		var gate [1]byte
		if _, err := io.ReadFull(os.Stdin, gate[:]); err != nil || gate[0] != 1 {
			os.Exit(2)
		}
		base, err := url.Parse(args[1])
		if err != nil {
			os.Exit(2)
		}
		os.Exit(runWindow(base, args[2]))
	}
	os.Exit(writeResult(os.Stdout, run(args)))
}

func run(args []string) result {
	flags := flag.NewFlagSet("octop-sso-host", flag.ContinueOnError)
	// flag's parse errors may echo an arbitrary argument, including a URL.
	flags.SetOutput(io.Discard)
	backend := flags.String("backend-base", "", "Octop backend base URL")
	kind := flags.String("kind", "wechat_open", "OAuth provider kind")
	seconds := flags.Int64("timeout-seconds", 300, "Authorization timeout in seconds")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *kind != "wechat_open" ||
		*seconds <= 0 || *seconds > int64((1<<63-1)/time.Second) {
		fmt.Fprintln(os.Stderr, "Usage: octop-sso-host.exe --backend-base <url> [--kind wechat_open] [--timeout-seconds 300]")
		return failure("start")
	}
	base, err := url.Parse(strings.TrimRight(*backend, "/"))
	if err != nil || base.Hostname() == "" || base.User != nil ||
		base.RawQuery != "" || base.ForceQuery || strings.Contains(*backend, "#") ||
		(base.Scheme != "https" && !(base.Scheme == "http" && isLoopback(base.Hostname()))) {
		fmt.Fprintln(os.Stderr, "Invalid --backend-base")
		return failure("start")
	}

	profile, err := os.MkdirTemp("", "octop-sso-webview2-")
	if err != nil {
		fmt.Fprintln(os.Stderr, "Could not create WebView2 profile")
		return failure("start")
	}
	defer os.RemoveAll(profile)

	executable, err := os.Executable()
	if err != nil {
		return failure("start")
	}
	return supervise(executable, []string{workerFlag, base.String(), profile}, time.Duration(*seconds)*time.Second, os.Stderr)
}

func runWindow(base *url.URL, profile string) int {
	diagnostics := log.New(os.Stderr, diagnosticPrefix, 0)
	nonce := rand.Text()
	origin := base.Scheme + "://" + base.Host
	login := base.Path + "/login"
	complete := login + "/oidc/complete"
	config, _ := json.Marshal([]string{origin, base.EscapedPath(), "wechat_open", nonce})

	var app *application.App
	var once sync.Once
	exitCode := 2
	stopBridgeWatch := make(chan struct{})
	finish := func(value result, diagnostic string) {
		once.Do(func() {
			close(stopBridgeWatch)
			if diagnostic != "" {
				diagnostics.Print(diagnostic)
			}
			exitCode = writeResult(os.Stdout, value)
			// Bound shutdown even if Wails or WebView2 stalls while closing.
			code := exitCode
			time.AfterFunc(time.Second, func() { os.Exit(code) })
		})
	}
	stop := func(value result) {
		finish(value, "")
		app.Quit()
	}

	app = application.New(application.Options{
		Name:   "Octop SSO Host",
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Windows: application.WindowsOptions{
			WebviewUserDataPath: profile,
			AdditionalBrowserArgs: []string{
				`--host-resolver-rules="MAP localhost.weixin.qq.com 127.0.0.1"`,
				"--no-proxy-server",
			},
		},
		RawMessageHandler: func(_ application.Window, raw string, info *application.OriginInfo) {
			if info == nil || len(raw) > 32*1024 {
				return
			}
			source, err := url.Parse(info.Origin)
			if err != nil {
				return
			}
			top, err := url.Parse(info.TopOrigin)
			if err != nil || top.Scheme != source.Scheme || top.Host != source.Host || top.Path != source.Path {
				return
			}
			var message pageMessage
			if json.Unmarshal([]byte(raw), &message) != nil || message.Nonce != nonce {
				return
			}
			if source.Scheme == "https" && source.Host == "open.weixin.qq.com" && source.Path == "/connect/qrconnect" {
				switch message.Type {
				case "nav":
					diagnostics.Print("navigation open.weixin.qq.com/connect/qrconnect")
				case "check-login":
					if message.Errcode == nil {
						diagnostics.Printf("check-login HTTP %d, errcode unavailable", message.HTTPStatus)
					} else {
						diagnostics.Printf("check-login HTTP %d, errcode %d", message.HTTPStatus, *message.Errcode)
					}
				case "authorize":
					if message.Errcode == nil {
						diagnostics.Printf("authorize HTTP %d, errcode unavailable", message.HTTPStatus)
					} else {
						diagnostics.Printf("authorize HTTP %d, errcode %d", message.HTTPStatus, *message.Errcode)
					}
				case "quick-login-visible":
					nickname := "placeholder"
					if message.Nickname == "real" {
						nickname = "real"
					}
					diagnostics.Printf("quick-login button visible (nickname %s)", nickname)
				}
				return
			}
			if source.Scheme != base.Scheme || !strings.EqualFold(source.Host, base.Host) {
				return
			}
			switch message.Type {
			case "nav":
				switch source.Path {
				case login, complete, base.Path + "/api/auth/oauth/callback":
					diagnostics.Printf("navigation %s%s", base.Host, source.EscapedPath())
				}
			case "stage":
				switch message.Stage {
				case "oauth-start":
					diagnostics.Print("stage oauth-start")
				case "navigate-authorize":
					diagnostics.Print("stage navigate-authorize")
				case "navigate-wechat":
					diagnostics.Print("stage navigate-authorize host=open.weixin.qq.com path=/connect/qrconnect")
				}
			case "code":
				if source.Path == complete && strings.TrimSpace(message.Code) != "" && len(message.Code) <= 4096 {
					stop(result{Type: "code", Code: message.Code})
				} else {
					stop(failure("exchange"))
				}
			case "error":
				if message.Error == "start" && source.Path == login {
					stop(failure("start"))
				} else if message.Error == "exchange" {
					if message.StateError {
						diagnostics.Print("OAuth callback reported oidc_error=state")
					}
					stop(failure("exchange"))
				}
			}
		},
	})
	version, _ := app.Env.Info().PlatformInfo["WebView2"].(string)
	if version == "" {
		diagnostics.Print("WebView2 version unavailable")
		return writeResult(os.Stdout, failure("start"))
	}
	diagnostics.Printf("WebView2 version %s", version)

	// Probe the local bridge before opening the window. Without the client
	// running the authorization page would probe once, fail, and silently
	// degrade to a QR code.
	bridge := probeBridgePort(bridgePorts)
	switch {
	case bridge == 0:
		diagnostics.Print("bridge_14013=DOWN")
	case bridge == bridgePorts[0]:
		diagnostics.Print("bridge_14013=UP")
	default:
		diagnostics.Printf("bridge_14013=DOWN bridge_port=%d", bridge)
	}

	page := "<!doctype html><title>Octop</title>"
	if bridge == 0 {
		page = bridgeWaitingPage
	}
	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:  "Octop 微信登录",
		Width:  520,
		Height: 720,
		// Wails registers JS at document start on its initial HTML path.
		HTML: page,
		JS:   authScript + "\nrunSso(..." + string(config) + ");",
	})
	var firstNavigation sync.Once
	window.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(_ *application.WindowEvent) {
		firstNavigation.Do(func() {
			if bridge != 0 {
				diagnostics.Print("navigation -> backend login page")
				window.SetURL(base.String() + "/login?desktop=1")
			}
		})
	})
	if bridge == 0 {
		// Keep the window open and continue on our own once the client
		// answers - the user should not have to click a second time.
		go func() {
			ticker := time.NewTicker(2 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-stopBridgeWatch:
					return
				case <-ticker.C:
					if probeBridgePort(bridgePorts) == 0 {
						continue
					}
					diagnostics.Print("bridge_14013=UP")
					diagnostics.Print("navigation -> backend login page")
					window.SetURL(base.String() + "/login?desktop=1")
					return
				}
			}
		}()
	}
	window.RegisterHook(events.Common.WindowClosing, func(_ *application.WindowEvent) {
		finish(failure("cancelled"), "window closed by user")
	})
	window.OnWindowEvent(events.Common.WindowShow, func(_ *application.WindowEvent) {
		diagnostics.Printf("window shown %s", time.Now().Format(time.RFC3339Nano))
	})
	if err := app.Run(); err != nil {
		finish(failure("start"), "Could not run WebView2 window")
	}
	finish(failure("cancelled"), "")
	return exitCode
}

func isLoopback(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}
