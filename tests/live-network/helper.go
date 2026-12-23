package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"time"
)

func main() {
	if len(os.Args) < 2 {
		log.Fatal("fixture helper requires a mode")
	}
	if os.Args[1] == "sink" {
		listener, err := net.Listen("tcp4", "0.0.0.0:19010")
		if err != nil {
			log.Fatal(err)
		}
		server := &http.Server{Handler: http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			fmt.Fprintln(writer, "fixture-"+strings.TrimPrefix(request.URL.Path, "/"))
			if request.URL.Path == "/hold" {
				writer.(http.Flusher).Flush()
				select {
				case <-request.Context().Done():
				case <-time.After(3 * time.Minute):
				}
			}
		}), ReadHeaderTimeout: 5 * time.Second}
		log.Fatal(server.Serve(listener))
	}
	if os.Args[1] == "bridge" {
		dialer := net.Dialer{Timeout: 4 * time.Second}
		socket, err := dialer.Dial("tcp4", "127.0.0.1:19090")
		if err != nil {
			log.Fatal(err)
		}
		defer socket.Close()
		go func() {
			_, _ = io.Copy(socket, os.Stdin)
			_ = socket.Close()
		}()
		_, _ = io.Copy(os.Stdout, socket)
		return
	}
	if len(os.Args) != 5 || os.Args[1] != "http" && os.Args[1] != "socks5" {
		log.Fatal("fixture probe requires a protocol, source, destination and path")
	}
	source, dest, path := os.Args[2], os.Args[3], os.Args[4]
	from, fromErr := netip.ParseAddr(source)
	to, toErr := netip.ParseAddrPort(dest)
	proxy, err := url.Parse(os.Args[1] + "://127.0.0.1:17910")
	subnet := netip.MustParsePrefix("127.8.21.0/24")
	if err != nil || fromErr != nil || toErr != nil || !subnet.Contains(from) || !subnet.Contains(to.Addr()) || (to.Port() != 19010 && to.Port() != 19011) {
		log.Fatal("invalid isolated lab address")
	}
	dialer := net.Dialer{LocalAddr: &net.TCPAddr{IP: net.ParseIP(source)}, Timeout: 5 * time.Second}
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxy), DialContext: dialer.DialContext, DisableKeepAlives: true, ResponseHeaderTimeout: 8 * time.Second}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if path == "hold" {
		go func() {
			_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
			cancel()
		}()
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+dest+"/"+path, nil)
	if err != nil {
		log.Fatal(err)
	}
	reply, err := client.Do(request)
	if err != nil {
		log.Fatal(err)
	}
	defer reply.Body.Close()
	fmt.Println(reply.StatusCode)
	_, _ = io.Copy(os.Stdout, reply.Body)
}
