package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const workerFlag = "--webview-worker"
const preloadFlag = "--preload"
const diagnosticPrefix = "octop-sso: "
const preloadIdle = time.Minute

// Wails and the native runtime also write to stderr. Forward only the
// host's own, already-sanitized diagnostic lines.
type diagnosticStream struct {
	out  io.Writer
	line []byte
	drop bool
}

func (d *diagnosticStream) Write(p []byte) (int, error) {
	size := len(p)
	for len(p) > 0 {
		part, rest, complete := bytes.Cut(p, []byte("\n"))
		if len(d.line)+len(part) > 4096 {
			d.drop = true
		}
		if !d.drop {
			d.line = append(d.line, part...)
		}
		if complete {
			if message, ok := bytes.CutPrefix(d.line, []byte(diagnosticPrefix)); ok && !d.drop {
				fmt.Fprintln(d.out, string(message))
			}
			d.line = d.line[:0]
			d.drop = false
		}
		p = rest
	}
	return size, nil
}

func writeResult(w io.Writer, out result) int {
	if err := json.NewEncoder(w).Encode(out); err != nil || out.Type != "code" {
		return 2
	}
	return 0
}

func parseResult(raw []byte, exitCode int) (result, bool) {
	line, ok := bytes.CutSuffix(raw, []byte("\n"))
	if !ok || bytes.ContainsAny(line, "\r\n") {
		return result{}, false
	}
	var out result
	decoder := json.NewDecoder(bytes.NewReader(line))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&out) != nil || decoder.Decode(new(any)) != io.EOF {
		return result{}, false
	}
	switch out.Type {
	case "code":
		return out, exitCode == 0 && out.Error == "" && strings.TrimSpace(out.Code) != "" && len(out.Code) <= 4096
	case "error":
		return out, exitCode == 2 && out.Code == "" &&
			(out.Error == "start" || out.Error == "cancelled" || out.Error == "timeout" || out.Error == "exchange")
	default:
		return result{}, false
	}
}

func readActivation(input io.Reader) <-chan bool {
	ready := make(chan bool, 1)
	go func() {
		var signal [1]byte
		_, err := io.ReadFull(input, signal[:])
		ready <- err == nil && signal[0] == 1
	}()
	return ready
}

func supervise(path string, args []string, timeout time.Duration, diagnostics io.Writer, activation io.Reader) result {
	if file, err := os.Stat(path); err != nil || !file.Mode().IsRegular() {
		fmt.Fprintln(diagnostics, "host worker executable unavailable")
		return failure("start")
	}

	cmd := exec.Command(path, args...)
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &diagnosticStream{out: diagnostics}
	cmd.WaitDelay = 250 * time.Millisecond
	gate, err := cmd.StdinPipe()
	if err != nil {
		return failure("start")
	}
	defer gate.Close()
	deadline := time.Now().Add(timeout)
	if activation == nil {
		fmt.Fprintln(diagnostics, "authorization deadline", deadline.Format(time.RFC3339Nano))
	}
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(diagnostics, "could not start host worker")
		return failure("start")
	}
	// Keep the original process handle open so its PID cannot be recycled
	// while we look for browser descendants, even after the worker exits.
	pid := uint32(cmd.Process.Pid)
	const access = windows.PROCESS_QUERY_LIMITED_INFORMATION | windows.PROCESS_TERMINATE | windows.SYNCHRONIZE
	worker, err := windows.OpenProcess(access, false, pid)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		fmt.Fprintln(diagnostics, "could not open host worker process")
		return failure("start")
	}
	defer windows.CloseHandle(worker)
	started, err := processStart(worker)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return failure("start")
	}
	if _, err := gate.Write([]byte{1}); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return failure("start")
	}
	waited := make(chan error, 1)
	go func() { waited <- cmd.Wait() }()
	workerResult := func(err error) result {
		stopDescendants(pid, started)
		var exitError *exec.ExitError
		if err == nil || errors.Is(err, exec.ErrWaitDelay) || errors.As(err, &exitError) {
			if out, ok := parseResult(stdout.Bytes(), cmd.ProcessState.ExitCode()); ok {
				return out
			}
		}
		fmt.Fprintln(diagnostics, "host worker returned no valid result")
		return failure("start")
	}
	stopWorker := func(reason string) result {
		_ = windows.TerminateProcess(worker, 2)
		_, _ = windows.WaitForSingleObject(worker, 250)
		stopDescendants(pid, started)
		<-waited
		return failure(reason)
	}
	if activation != nil {
		idle := time.NewTimer(preloadIdle)
		defer idle.Stop()
		select {
		case err := <-waited:
			return workerResult(err)
		case <-idle.C:
			fmt.Fprintln(diagnostics, "preload expired before authorization")
			return stopWorker("timeout")
		case ready := <-readActivation(activation):
			if !ready {
				return stopWorker("cancelled")
			}
		}
		deadline = time.Now().Add(timeout)
		fmt.Fprintln(diagnostics, "authorization activated")
		if _, err := gate.Write([]byte{1}); err != nil {
			return stopWorker("start")
		}
		fmt.Fprintln(diagnostics, "authorization deadline", deadline.Format(time.RFC3339Nano))
	}
	_ = gate.Close()
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	select {
	case err := <-waited:
		return workerResult(err)
	case <-timer.C:
		fmt.Fprintf(diagnostics, "timeout after %ds\n", timeout/time.Second)
		return stopWorker("timeout")
	}
}

func processStart(handle windows.Handle) (int64, error) {
	var start, end, kernel, user windows.Filetime
	err := windows.GetProcessTimes(handle, &start, &end, &kernel, &user)
	return start.Nanoseconds(), err
}

func stopDescendants(root uint32, started int64) {
	// The WebView2 controller failed to initialize when its host was assigned
	// to a job before startup. Walk only this worker's descendants instead.
	cutoff := time.Now().UnixNano()
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return
	}
	defer windows.CloseHandle(snapshot)
	children := make(map[uint32][]uint32)
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err := windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		children[entry.ParentProcessID] = append(children[entry.ParentProcessID], entry.ProcessID)
	}
	seen := map[uint32]bool{root: true}
	queue := []uint32{root}
	var killed []windows.Handle
	for len(queue) > 0 {
		parent := queue[0]
		queue = queue[1:]
		for _, pid := range children[parent] {
			if seen[pid] {
				continue
			}
			seen[pid] = true
			// Keep following recorded ancestry even if an intermediate
			// process exited since the snapshot was taken.
			queue = append(queue, pid)
			handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, pid)
			if err != nil {
				continue
			}
			created, err := processStart(handle)
			if err != nil || created < started || created > cutoff {
				windows.CloseHandle(handle)
				continue
			}
			_ = windows.TerminateProcess(handle, 2)
			killed = append(killed, handle)
		}
	}
	deadline := time.Now().Add(time.Second)
	for _, handle := range killed {
		remaining := time.Until(deadline)
		if remaining > 0 {
			_, _ = windows.WaitForSingleObject(handle, uint32(remaining.Milliseconds()))
		}
		windows.CloseHandle(handle)
	}
}
