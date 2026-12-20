package links

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"time"
)

type probeOriginKey struct{}

var (
	errBlockedTarget = errors.New("target address is not allowed")
	baseDialer       = &net.Dialer{Timeout: 10 * time.Second}
	healthClient     = &http.Client{
		Transport: &http.Transport{
			DialContext:           safeDialContext,
			TLSHandshakeTimeout:   10 * time.Second,
			ResponseHeaderTimeout: 10 * time.Second,
			MaxIdleConns:          32,
			MaxIdleConnsPerHost:   4,
			IdleConnTimeout:       60 * time.Second,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("stopped after 5 redirects")
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return ErrInvalidURL
			}
			blockInternal, _ := req.Context().Value(probeOriginKey{}).(bool)
			if _, _, err := resolveAllowedIPs(req.Context(), req.URL.Hostname(), blockInternal); err != nil {
				return err
			}
			return nil
		},
	}
)

func isBlockedIP(ip net.IP) bool {
	return ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast()
}

func isInternalIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate() || isBlockedIP(ip)
}

func resolveAllowedIPs(ctx context.Context, host string, blockInternal bool) ([]net.IP, bool, error) {
	if ip := net.ParseIP(host); ip != nil {
		if isBlockedIP(ip) || (blockInternal && isInternalIP(ip)) {
			return nil, false, errBlockedTarget
		}
		return []net.IP{ip}, !isInternalIP(ip), nil
	}
	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, false, err
	}
	if len(addrs) == 0 {
		return nil, false, errBlockedTarget
	}
	ips := make([]net.IP, 0, len(addrs))
	allPublic := true
	for _, a := range addrs {
		if isBlockedIP(a.IP) || (blockInternal && isInternalIP(a.IP)) {
			return nil, false, errBlockedTarget
		}
		if isInternalIP(a.IP) {
			allPublic = false
		}
		ips = append(ips, a.IP)
	}
	return ips, allPublic, nil
}

func safeDialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	blockInternal, _ := ctx.Value(probeOriginKey{}).(bool)
	ips, _, err := resolveAllowedIPs(ctx, host, blockInternal)
	if err != nil {
		return nil, err
	}
	var lastErr error
	for _, ip := range ips {
		conn, dialErr := baseDialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
		if ctx.Err() != nil {
			break
		}
	}
	return nil, lastErr
}

func CheckHealth(ctx context.Context, rawURL string) Health {
	target, err := ValidateURL(rawURL)
	if err != nil {
		return Health{Status: "unhealthy", Error: err.Error()}
	}

	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	u, err := url.Parse(target)
	if err != nil {
		return Health{Status: "unhealthy", Error: err.Error()}
	}
	_, isPublic, err := resolveAllowedIPs(ctx, u.Hostname(), false)
	if err != nil {
		return Health{Status: "unhealthy", Error: err.Error()}
	}
	ctx = context.WithValue(ctx, probeOriginKey{}, isPublic)

	status, err := probe(ctx, http.MethodHead, target)
	if err == nil && (status == http.StatusMethodNotAllowed || status == http.StatusNotImplemented) {
		status, err = probe(ctx, http.MethodGet, target)
	}
	if err != nil {
		return Health{Status: "unhealthy", Error: err.Error()}
	}
	if status >= 200 && status < 400 {
		return Health{Status: "healthy", StatusCode: status}
	}
	return Health{Status: "unhealthy", StatusCode: status, Error: fmt.Sprintf("HTTP %d", status)}
}

func probe(ctx context.Context, method, target string) (int, error) {
	req, err := http.NewRequestWithContext(ctx, method, target, nil)
	if err != nil {
		return 0, err
	}
	resp, err := healthClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode, nil
}
