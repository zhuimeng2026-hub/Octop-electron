package main

import (
	"bytes"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestResultProtocol(t *testing.T) {
	for _, out := range []result{{Type: "code", Code: "test-code"}, failure("start"), failure("exchange"), failure("timeout"), failure("cancelled")} {
		var stdout bytes.Buffer
		exit := writeResult(&stdout, out)
		wantExit := 2
		if out.Type == "code" {
			wantExit = 0
		}
		got, ok := parseResult(stdout.Bytes(), exit)
		if exit != wantExit || !ok || got != out {
			t.Fatalf("result/exit mismatch: %#v, exit %d", got, exit)
		}
		if _, ok := parseResult(stdout.Bytes(), 2-wantExit); ok {
			t.Fatal("accepted a result with a mismatched exit code")
		}
	}
	for _, line := range []string{
		"{}\n",
		`{"type":"code","code":" "}` + "\n",
		`{"type":"code","code":"` + strings.Repeat("x", 4097) + `"}` + "\n",
		`{"type":"code","code":"test-code"}`,
		`{"type":"code","code":"test-code"}` + "\n\n",
		`{"type":"code","code":"test-code"}{}` + "\n",
	} {
		if _, ok := parseResult([]byte(line), 0); ok {
			t.Fatal("accepted malformed stdout")
		}
	}
	if _, ok := parseResult([]byte("{\"type\":\"error\",\"error\":\"unknown\"}\n"), 2); ok {
		t.Fatal("accepted unknown error reason")
	}
}

func TestMissingWorker(t *testing.T) {
	var stderr bytes.Buffer
	out := supervise(filepath.Join(t.TempDir(), "missing.exe"), nil, time.Second, &stderr, nil)
	if out != failure("start") || stderr.String() != "host worker executable unavailable\n" {
		t.Fatalf("missing executable did not take preflight path: %#v, %q", out, stderr.String())
	}
}

func TestDiagnosticStream(t *testing.T) {
	var stderr bytes.Buffer
	diagnostics := diagnosticStream{out: &stderr}
	for _, part := range []string{
		"SDK URL?appid=example#code=example\n",
		"octop-",
		"sso: check-login HTTP 200, errcode 0\n",
		strings.Repeat("x", 4097),
		"octop-sso: still part of an oversized line\n",
		"octop-sso: window closed by user\n",
	} {
		_, _ = io.WriteString(&diagnostics, part)
	}
	if stderr.String() != "check-login HTTP 200, errcode 0\nwindow closed by user\n" {
		t.Fatalf("unexpected diagnostics: %q", stderr.String())
	}
}

func TestTimeoutKillsProcessTree(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pids")
	var stderr bytes.Buffer
	out := supervise(os.Args[0], []string{"-test.run=^TestWorkerProcess$", "--", "worker", pidFile}, 2*time.Second, &stderr, nil)
	if out != failure("timeout") || !strings.HasSuffix(stderr.String(), "\ntimeout after 2s\n") {
		t.Fatalf("unexpected timeout result: %#v, %q", out, stderr.String())
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal("worker never launched the descendant:", err)
	}
	pids := strings.Fields(string(raw))
	if len(pids) != 2 {
		t.Fatalf("expected worker and descendant PIDs, got %q", raw)
	}
	for _, line := range pids {
		pid, err := strconv.ParseUint(line, 10, 32)
		if err != nil {
			t.Fatal(err)
		}
		process, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
		if err == windows.ERROR_INVALID_PARAMETER {
			continue // The PID has already been released.
		}
		if err != nil {
			t.Fatal(err)
		}
		state, err := windows.WaitForSingleObject(process, 500)
		windows.CloseHandle(process)
		if err != nil || state != windows.WAIT_OBJECT_0 {
			t.Fatalf("process %d survived timeout: state=%d, error=%v", pid, state, err)
		}
	}
}

func TestWorkerProcess(t *testing.T) {
	if len(os.Args) < 5 || os.Args[2] != "--" {
		return
	}
	switch os.Args[3] {
	case "worker":
		var gate [1]byte
		if _, err := io.ReadFull(os.Stdin, gate[:]); err != nil || gate[0] != 1 {
			t.Fatal("worker did not receive start signal")
		}
		child := exec.Command(os.Args[0], "-test.run=^TestWorkerProcess$", "--", "descendant", os.Args[4])
		if err := child.Start(); err != nil {
			t.Fatal(err)
		}
		defer child.Process.Kill()
		pids := strconv.Itoa(os.Getpid()) + "\n" + strconv.Itoa(child.Process.Pid)
		if err := os.WriteFile(os.Args[4], []byte(pids), 0600); err != nil {
			t.Fatal(err)
		}
		_ = child.Wait()
	case "descendant":
		time.Sleep(30 * time.Second)
	}
}
