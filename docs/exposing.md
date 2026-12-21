# Exposing Over HTTPS and Reverse Proxies

Local Content Share serves plain HTTP on `-listen` and expects a reverse proxy to terminate TLS when accessed off localhost.

## Requirements

- **HTTPS off localhost**: Session cookies (`lcs_session`) set the `Secure` attribute. Browsers send them on `http://localhost`, `http://127.0.0.1`, and `https://` origins, and drop them on plain HTTP LAN IPs.
- **Root path only**: Mount Local Content Share at `/`. Subpath prefixes such as `/share/` are not supported.
- **Unbuffered streaming**: Disable response and request buffering so Server-Sent Events (`/api/events`) deliver immediately and multipart uploads stream straight to disk.
- **Upload body limit**: Raise the proxy's maximum request body size to at least `1G` to match the server's 1 GiB multipart limit.
- **Trusted proxy CIDRs**: Pass `-trusted-proxies` with your reverse proxy's address or Docker subnet so the auth event log records real client IPs from `X-Forwarded-For`.

## Caddy

Caddy disables response buffering for `text/event-stream` and streams request bodies automatically.

Public domain with automatic Let's Encrypt TLS:

```caddy
share.example.com {
    reverse_proxy 127.0.0.1:8080 {
        flush_interval -1
    }
}
```

LAN-only hostname using Caddy's local CA:

```caddy
share.home.arpa {
    tls internal
    reverse_proxy 127.0.0.1:8080 {
        flush_interval -1
    }
}
```

## Nginx

Disable both request and response buffering, keep HTTP/1.1 upstream connections clean for SSE, and raise the body limit:

```nginx
server {
    listen 443 ssl http2;
    server_name share.example.com;

    ssl_certificate     /etc/ssl/certs/share.crt;
    ssl_certificate_key /etc/ssl/private/share.key;

    client_max_body_size 1G;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

## Configuring `-trusted-proxies`

`-trusted-proxies` accepts a comma-separated list of IP addresses or CIDRs and defaults to `127.0.0.0/8,::1/128`.

When the direct peer address falls inside `-trusted-proxies`, Local Content Share reads the rightmost IP from the last `X-Forwarded-For` header. Otherwise it logs the peer address directly and ignores `X-Forwarded-For`.

In Docker Compose, pin your proxy network subnet instead of trusting all private ranges:

```yaml
services:
  local-content-share:
    image: tanq16/local-content-share:latest
    container_name: local-content-share
    user: "${PUID:-0}:${PGID:-0}" # on Linux, set PUID and PGID in .env
    restart: unless-stopped
    command:
      - "-config"
      - "/config"
      - "-data"
      - "/data"
      - "-listen"
      - "0.0.0.0:8080"
      - "-trusted-proxies"
      - "172.20.0.0/16"
    volumes:
      - ./config:/config # change as needed
      - ./data:/data # change as needed
```

## References

- Authentication, cookies, and event logging: [docs/authentication.md](authentication.md)
