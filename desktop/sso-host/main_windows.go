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
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #191919; background: #ffffff; text-align: center; padding: 140px 32px; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 12px; }
  p { font-size: 14px; color: #7f7f7f; margin: 0; }
</style>
</head>
<body>
<h1>请先打开并登录 PC 微信客户端</h1>
<p>检测到本机微信桥未就绪，窗口会在微信启动后自动继续，无需重新点击。</p>
</body>
</html>`

// 占位页：微信桥已就绪、窗口已经弹出来，但后端登录页还没到的时候先显示的页面。
//
// 为什么占位页必须立刻显示：按诊断结论
// （docs/diagnostics/wechat-quick-login/sso-host-latency-2026-12-06.md §3.3、§4.6），
// 用户看到的「纯白窗口」期 = 后端首个文档到达前的等待（实测 0.4–6.8 s，
// 生产那一轮 6.8 s）。这段时间窗口本身是可见的，只是内容还是宿主给的初始 HTML。
// 初始 HTML 若是空白页，用户就只看到一个纯白窗口，无从判断是在加载还是卡死。
// 换成有文案的占位页后，这段等待期至少有明确反馈。
//
// 注意：占位页只改观感，不缩短总时长——总时长由后端首个文档何时到达决定，
// 这里的等待一分不少。
//
// 样式与 bridgeWaitingPage 保持一致（同样的字体/颜色/居中写法），不含任何外部
// 资源，也不含脚本：宿主初始页由 Wails 用 NavigateToString 加载，脚本注入靠
// Wails 的 document-start 注册（见下方 JS 选项），页面本身不需要 JS。
//
// 背景色必须显式写 #ffffff：Wails 窗口的 WebView2 默认底色是黑的，不写的话
// #191919 的标题文字落在黑底上几乎看不见（实测截图确认）。
const connectingPage = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Octop</title>
<style>
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #191919; background: #ffffff; text-align: center; padding: 140px 32px; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 12px; }
  p { font-size: 14px; color: #7f7f7f; margin: 0; }
</style>
</head>
<body>
<h1>正在连接微信登录…</h1>
<p>正在打开微信授权页面，请稍候。</p>
</body>
</html>`

// initialPage picks the HTML the window shows before the backend login
// document arrives.
//
// The WeChat bridge being down is a different situation from the bridge being
// up but the backend being slow: in the first case there is nothing to wait
// for and the user needs an instruction, so the bridge-not-ready page is
// kept. In the second case the wait is real but short-lived, so the
// connecting placeholder is shown instead of a blank window.
func initialPage(bridge int) string {
	if bridge == 0 {
		return bridgeWaitingPage
	}
	return connectingPage
}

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
	if (len(args) == 3 || len(args) == 4 && args[3] == preloadFlag) && args[0] == workerFlag {
		var gate [1]byte
		if _, err := io.ReadFull(os.Stdin, gate[:]); err != nil || gate[0] != 1 {
			os.Exit(2)
		}
		base, err := url.Parse(args[1])
		if err != nil {
			os.Exit(2)
		}
		var activate <-chan bool
		if len(args) == 4 {
			activate = readActivation(os.Stdin)
		}
		os.Exit(runWindow(base, args[2], activate))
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
	preload := flags.Bool("preload", false, "Prepare WebView2 and wait for authorization on stdin")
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
	workerArgs := []string{workerFlag, base.String(), profile}
	var activation io.Reader
	if *preload {
		workerArgs = append(workerArgs, preloadFlag)
		activation = os.Stdin
	}
	return supervise(executable, workerArgs, time.Duration(*seconds)*time.Second, os.Stderr, activation)
}

func runWindow(base *url.URL, profile string, activate <-chan bool) int {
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
	// Declared before the RawMessageHandler below: the handler closes
	// preloadReady when the preloaded login document signals "preload-ready",
	// and Go does not allow a forward reference to a later declaration.
	preloadReady := make(chan struct{})
	var preloadReadyOnce sync.Once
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
				case "preload-ready":
					if source.Path == login {
						diagnostics.Print("preload document ready")
						preloadReadyOnce.Do(func() { close(preloadReady) })
					}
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
	probe := func() int {
		port := probeBridgePort(bridgePorts)
		switch {
		case port == 0:
			diagnostics.Print("bridge_14013=DOWN")
		case port == bridgePorts[0]:
			diagnostics.Print("bridge_14013=UP")
		default:
			diagnostics.Printf("bridge_14013=DOWN bridge_port=%d", port)
		}
		return port
	}
	bridge := 0
	if activate == nil {
		bridge = probe()
	}

	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:  "Octop 微信登录",
		Width:  520,
		Height: 720,
		Hidden: activate != nil,
		// Wails registers JS at document start on its initial HTML path.
		HTML: initialPage(bridge),
		JS:   authScript + "\nrunSso(..." + string(config) + ");",
	})
	ready := make(chan struct{})
	var firstNavigation sync.Once
	window.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(_ *application.WindowEvent) {
		firstNavigation.Do(func() { close(ready) })
	})
	go func() {
		select {
		case <-ready:
		case <-stopBridgeWatch:
			return
		}
		if activate != nil {
			// Start the separate same-origin document first. When activation
			// arrives after it, this warms the WebView2 session; an immediate
			// activation takes the bounded cold path instead of waiting forever.
			diagnostics.Print("preload navigation -> backend login page")
			window.SetURL(base.String() + "/login?desktop=preload")
			var authorized bool
			select {
			case <-preloadReady:
				select {
				case authorized = <-activate:
				case <-stopBridgeWatch:
					return
				}
			case authorized = <-activate:
			case <-stopBridgeWatch:
				return
			}
			if !authorized {
				stop(failure("cancelled"))
				return
			}
			bridge = probe()
			if bridge == 0 {
				window.SetHTML(bridgeWaitingPage)
				window.Show()
			} else {
				// Replace the warm document before revealing the window so its
				// backend login markup cannot flash to the user.
				window.SetURL(base.String() + "/login?desktop=1")
				window.Show()
				return
			}
		}
		if bridge == 0 {
			// Continue on our own once the desktop WeChat client answers.
			ticker := time.NewTicker(2 * time.Second)
			defer ticker.Stop()
			for bridge == 0 {
				select {
				case <-stopBridgeWatch:
					return
				case <-ticker.C:
					bridge = probeBridgePort(bridgePorts)
				}
			}
			diagnostics.Print("bridge_14013=UP")
		}
		diagnostics.Print("navigation -> backend login page")
		window.SetURL(base.String() + "/login?desktop=1")
	}()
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
