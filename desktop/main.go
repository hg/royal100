package main

import (
	"bufio"
	"embed"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
)

//go:embed build
var content embed.FS

var fs = http.FS(content)

func serveStatic(writer http.ResponseWriter, request *http.Request) {
	url := "/build" + path.Clean(request.URL.Path)

	file, err := fs.Open(url)
	if err != nil {
		url = "/build/index.html"
		file, err = fs.Open(url)
	}

	if err != nil {
		http.NotFound(writer, request)
		return
	}

	headers := writer.Header()

	headers.Set("Cross-Origin-Embedder-Policy", "require-corp")
	headers.Set("Cross-Origin-Opener-Policy", "same-origin")

	contentType := mime.TypeByExtension(filepath.Ext(url))
	if contentType == "" {
		data := make([]byte, 512)
		read, err := io.ReadFull(file, data)
		if err != nil && read == 0 {
			http.Error(writer, "could not read file", http.StatusInternalServerError)
			return
		}
		contentType = http.DetectContentType(data)
	}

	headers.Set("Content-Type", contentType)

	reader := bufio.NewReader(file)

	_, err = reader.WriteTo(writer)
	if err != nil {
		log.Print("response write failed", err)
	}
}

func startServer() string {
	// The browser's saved games belong to this exact origin.
	const addr = "localhost:16810"
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("could not start the game at http://%s: %v. If the game is already running, use that address to access your saved games.", addr, err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", serveStatic)
	server := &http.Server{Addr: addr, Handler: mux}
	go func() {
		log.Fatal(server.Serve(listener))
	}()
	return addr
}

func open(url string) error {
	var cmd string
	var args []string

	switch runtime.GOOS {
	case "windows":
		cmd = "cmd"
		args = []string{"/c", "start"}
	case "darwin":
		cmd = "open"
	default:
		cmd = "xdg-open"
	}

	args = append(args, url)

	return exec.Command(cmd, args...).Start()
}

func main() {
	addr := "http://" + startServer()

	if err := open(addr); err != nil {
		log.Print("не удалось открыть браузер, перейдите на страницу самостоятельно: ", addr)
	}

	log.Print("нажмите Ctrl+C или закройте окно, чтобы завершить игру")

	select {}
}
